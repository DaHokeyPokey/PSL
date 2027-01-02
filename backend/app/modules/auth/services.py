from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from urllib.parse import quote

from sqlalchemy import func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth import rbac
from app.modules.auth.email import (
    EmailPreview,
    EmailSender,
    LocalEmailPreviewSender,
    build_email_verification_preview,
    build_password_reset_preview,
)
from app.modules.auth.models import (
    AccountActionTokenType,
    GlobalRole,
    UserSession,
)
from app.modules.auth.passwords import (
    MAX_PASSWORD_LENGTH,
    MIN_PASSWORD_LENGTH,
    MISSING_USER_PASSWORD_HASH,
    PasswordValidationError,
    PasswordValidationResult,
    check_password_strength,
    hash_password,
    password_hash_needs_rehash,
    run_password_work,
    validate_password,
    verify_password,
)
from app.modules.auth.sessions import (
    CreatedUserSession,
    build_user_session,
    create_user_session,
    find_active_user_session,
    revoke_all_user_sessions,
    revoke_user_session,
    session_token_hash,
)
from app.modules.auth.tokens import (
    CreatedAccountActionToken,
    account_action_token_hash,
    build_account_action_token,
    create_account_action_token,
    find_active_account_action_token,
    mark_account_action_token_used,
)
from app.modules.users.models import User, UserStatus

type AuthErrorDetails = dict[str, object] | list[dict[str, object]] | None

PUBLIC_USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9]+$")
PUBLIC_USERNAME_MIN_LENGTH = 6
PUBLIC_USERNAME_MAX_LENGTH = 15
RESERVED_USERNAME_SUBSTRINGS = ("admin", "commissioner")
INVITE_PLACEHOLDER_USERNAME_PREFIX = "invite_"


def is_invite_placeholder_username(username: str) -> bool:
    return username.startswith(INVITE_PLACEHOLDER_USERNAME_PREFIX)


@dataclass(frozen=True, kw_only=True)
class AuthRequestContext:
    request_id: str | None = None
    ip_address: str | None = None
    user_agent: str | None = None


@dataclass(frozen=True, kw_only=True)
class AuthenticatedUserContext:
    user: User
    roles: tuple[str, ...] = ()
    permissions: tuple[str, ...] = ()
    global_roles: tuple[GlobalRole, ...] = ()

    def __post_init__(self) -> None:
        if not self.roles and self.global_roles:
            object.__setattr__(
                self,
                "roles",
                tuple(role.value for role in self.global_roles),
            )
        if not self.global_roles and self.roles:
            object.__setattr__(
                self,
                "global_roles",
                rbac.global_roles_from_role_slugs(self.roles),
            )


@dataclass(frozen=True, kw_only=True)
class AuthenticatedSessionContext(AuthenticatedUserContext):
    session: UserSession | None = None


@dataclass(frozen=True, kw_only=True)
class RegistrationResult(AuthenticatedUserContext):
    email_preview: EmailPreview | None = None


@dataclass(frozen=True, kw_only=True)
class LoginResult(AuthenticatedSessionContext):
    raw_session_token: str = field(repr=False, default="")
    session_expires_at: datetime | None = None


@dataclass(frozen=True, kw_only=True)
class AdminBootstrapResult:
    user: User
    granted: bool


class AuthServiceError(Exception):
    def __init__(
        self,
        *,
        status_code: int,
        code: str,
        message: str,
        details: AuthErrorDetails = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


class RegistrationFailedError(AuthServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=400,
            code="registration_failed",
            message="Unable to register with those credentials.",
        )


# What a password refusal says for each policy reason from check_password_strength.
_PASSWORD_POLICY_MESSAGES = {
    "password_blank": "Enter a password.",
    "password_too_short": f"Use at least {MIN_PASSWORD_LENGTH} characters.",
    "password_too_long": f"Use {MAX_PASSWORD_LENGTH} characters or fewer.",
    "password_common": "This password is too common. Choose one that's harder to guess.",
    "password_repeated_pattern": "Don't repeat one character 8 times in a row.",
    "password_sequential_pattern": "Don't use a run like 12345678 or abcdefgh.",
    "password_contains_account_context": "Don't put your username, email or name in your password.",
}


class PasswordPolicyFailedError(AuthServiceError):
    def __init__(self, errors: tuple[str, ...]) -> None:
        super().__init__(
            status_code=422,
            code="password_policy_failed",
            # The forms show this message, so it names each reason (#563).
            message=" ".join(_PASSWORD_POLICY_MESSAGES[error] for error in errors),
            details={"policy_error_codes": list(errors)},
        )


class InvalidCredentialsError(AuthServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=401,
            code="invalid_credentials",
            message="Invalid email/username or password.",
        )


class InvalidAccountActionTokenError(AuthServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=400,
            code="invalid_or_expired_token",
            message="Invalid or expired token.",
        )


class AccountDisabledError(AuthServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=403,
            code="account_disabled",
            message="Account disabled.",
        )


class AdminBootstrapUserNotFoundError(Exception):
    def __init__(self) -> None:
        super().__init__("No user found for that identifier.")


def normalize_email(value: str) -> str:
    return value.strip().casefold()


def normalize_username(value: str) -> str:
    return value.strip()


def canonicalize_username(value: str) -> str:
    return normalize_username(value).casefold()


def validate_public_username(value: str) -> str:
    normalized = normalize_username(value)
    canonical = normalized.casefold()
    if (
        len(normalized) < PUBLIC_USERNAME_MIN_LENGTH
        or len(normalized) > PUBLIC_USERNAME_MAX_LENGTH
    ):
        raise ValueError("Username must be between 6 and 15 characters.")
    if not PUBLIC_USERNAME_PATTERN.fullmatch(normalized):
        raise ValueError("Username must use letters and numbers only.")
    if any(token in canonical for token in RESERVED_USERNAME_SUBSTRINGS):
        raise ValueError("Username contains a reserved term.")
    return normalized


def normalize_display_name(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    return normalized or None


def _verification_action_url(*, base_url: str, raw_token: str) -> str:
    return f"{base_url.rstrip('/')}/verify-email#token={quote(raw_token, safe='')}"


def _password_reset_action_url(*, base_url: str, raw_token: str) -> str:
    return f"{base_url.rstrip('/')}/reset-password#token={quote(raw_token, safe='')}"


async def _load_rbac_state(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
) -> rbac.UserRbacState:
    return await rbac.load_user_rbac_state(db, user_id=user_id)


async def _load_user_by_identifier(
    db: AsyncSession,
    *,
    identifier: str,
) -> User | None:
    normalized = (
        normalize_email(identifier)
        if "@" in identifier
        else canonicalize_username(identifier)
    )
    statement = (
        select(User).where(User.email == normalized)
        if "@" in normalized
        else select(User).where(func.lower(User.username) == normalized)
    )
    result = await db.execute(statement)
    return result.scalars().first()


async def user_id_and_password_hash_for_login_identifier(
    db: AsyncSession,
    *,
    identifier: str,
) -> tuple[uuid.UUID, str] | None:
    """The ID and stored password hash of the account a sign-in identifier names, found
    the way login_user finds it (#387, #423)."""
    user = await _load_user_by_identifier(db, identifier=identifier)
    return (user.id, user.password_hash) if user is not None else None


async def _registration_conflicts(
    db: AsyncSession,
    *,
    email: str,
    canonical_username: str,
) -> bool:
    result = await db.execute(
        select(User.id).where(
            or_(User.email == email, func.lower(User.username) == canonical_username)
        )
    )
    return result.scalars().first() is not None


async def _username_conflicts(
    db: AsyncSession,
    *,
    canonical_username: str,
    exclude_user_id: uuid.UUID,
) -> bool:
    result = await db.execute(
        select(User.id).where(
            func.lower(User.username) == canonical_username,
            User.id != exclude_user_id,
        )
    )
    return result.scalars().first() is not None


async def _load_user_by_id(db: AsyncSession, *, user_id: uuid.UUID) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id))
    return result.scalars().first()


async def _write_auth_audit(
    db: AsyncSession,
    *,
    action: str,
    outcome: AuditOutcome,
    context: AuthRequestContext | None,
    actor_user_id: uuid.UUID | None = None,
    resource_id: uuid.UUID | None = None,
    metadata: dict[str, object] | None = None,
) -> None:
    await write_audit_event(
        db,
        action=action,
        outcome=outcome,
        actor_user_id=actor_user_id,
        resource_type="user" if resource_id is not None else None,
        resource_id=resource_id,
        request_id=context.request_id if context else None,
        ip_address=context.ip_address if context else None,
        user_agent=context.user_agent if context else None,
        metadata=metadata,
    )


async def _write_admin_bootstrap_audit(
    db: AsyncSession,
    *,
    outcome: AuditOutcome,
    identifier_type: str,
    user_id: uuid.UUID | None = None,
    already_granted: bool | None = None,
    reason: str | None = None,
) -> None:
    metadata: dict[str, object] = {
        "identifier_type": identifier_type,
        "role": rbac.ADMIN_ROLE_SLUG,
    }
    if already_granted is not None:
        metadata["already_granted"] = already_granted
    if reason is not None:
        metadata["reason"] = reason

    await write_audit_event(
        db,
        action="admin.bootstrap_role_grant",
        outcome=outcome,
        resource_type="user" if user_id is not None else None,
        resource_id=user_id,
        metadata=metadata,
    )


async def grant_admin_role_by_identifier(
    db: AsyncSession,
    *,
    identifier: str,
) -> AdminBootstrapResult:
    identifier_type = "email" if "@" in identifier.strip() else "username"

    try:
        user = await _load_user_by_identifier(db, identifier=identifier)
        if user is None:
            await _write_admin_bootstrap_audit(
                db,
                outcome=AuditOutcome.FAILED,
                identifier_type=identifier_type,
                reason="user_not_found",
            )
            await db.commit()
            raise AdminBootstrapUserNotFoundError()

        await rbac.sync_rbac_catalog(db)
        granted = await rbac.ensure_user_role(
            db,
            user_id=user.id,
            role_slug=rbac.ADMIN_ROLE_SLUG,
            actor_user_id=None,
            reason="admin_bootstrap",
            audit=False,
        )
        already_granted = not granted

        await _write_admin_bootstrap_audit(
            db,
            outcome=AuditOutcome.SUCCEEDED,
            identifier_type=identifier_type,
            user_id=user.id,
            already_granted=already_granted,
        )
        await db.commit()
        return AdminBootstrapResult(user=user, granted=granted)
    except AdminBootstrapUserNotFoundError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def register_user(
    db: AsyncSession,
    *,
    username: str,
    password: str,
    invite_token: str,
    verification_base_url: str,
    request_context: AuthRequestContext | None = None,
) -> RegistrationResult:
    del verification_base_url
    normalized_username = validate_public_username(username)
    canonical_username = canonicalize_username(normalized_username)
    normalized_display_name = None

    try:
        token = await find_active_account_action_token(
            db,
            raw_token=invite_token,
            token_type=AccountActionTokenType.EMAIL_VERIFICATION,
        )
        if token is None:
            await _write_auth_audit(
                db,
                action="auth.register",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                metadata={"reason": "invalid_or_expired_invite"},
            )
            await db.commit()
            raise InvalidAccountActionTokenError()

        user = await _load_user_by_id(db, user_id=token.user_id)
        if user is None or user.email_verified_at is not None:
            await _write_auth_audit(
                db,
                action="auth.register",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                metadata={"reason": "invalid_invite_user"},
            )
            await db.commit()
            raise InvalidAccountActionTokenError()

        if user.status is UserStatus.DISABLED:
            await _write_auth_audit(
                db,
                action="auth.register",
                outcome=AuditOutcome.DENIED,
                context=request_context,
                actor_user_id=user.id,
                resource_id=user.id,
                metadata={"reason": "account_disabled"},
            )
            await db.commit()
            raise AccountDisabledError()

        try:
            validate_password(
                password,
                email=user.email,
                username=normalized_username,
                display_name=normalized_display_name,
            )
        except PasswordValidationError as exc:
            await _write_auth_audit(
                db,
                action="auth.register",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                metadata={
                    "reason": "policy_failed",
                    "policy_error_codes": list(exc.errors),
                },
            )
            await db.commit()
            raise PasswordPolicyFailedError(exc.errors) from exc

        if await _username_conflicts(
            db,
            canonical_username=canonical_username,
            exclude_user_id=user.id,
        ):
            await _write_auth_audit(
                db,
                action="auth.register",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                metadata={"reason": "duplicate_credentials"},
            )
            await db.commit()
            raise RegistrationFailedError()

        timestamp = utc_now()
        user.username = normalized_username
        user.display_name = normalized_display_name
        user.password_hash = await run_password_work(
            hash_password,
            password,
            email=user.email,
            username=normalized_username,
            display_name=normalized_display_name,
        )
        user.status = UserStatus.ACTIVE
        user.email_verified_at = timestamp
        await mark_account_action_token_used(db, token, now=timestamp)
        await rbac.ensure_member_role_for_verified_user(
            db,
            user=user,
            reason="account_invite_signup",
            audit=True,
        )
        rbac_state = await _load_rbac_state(db, user_id=user.id)

        await _write_auth_audit(
            db,
            action="auth.register",
            outcome=AuditOutcome.SUCCEEDED,
            context=request_context,
            actor_user_id=user.id,
            resource_id=user.id,
            metadata={"signup_mode": "invite"},
        )
        await db.commit()
        return RegistrationResult(
            user=user,
            roles=rbac_state.roles,
            permissions=rbac_state.permissions,
            email_preview=None,
        )
    except IntegrityError as exc:
        await db.rollback()
        await _write_auth_audit(
            db,
            action="auth.register",
            outcome=AuditOutcome.FAILED,
            context=request_context,
            metadata={"reason": "duplicate_credentials"},
        )
        await db.commit()
        raise RegistrationFailedError() from exc
    except AuthServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def verify_email(
    db: AsyncSession,
    *,
    raw_token: str,
    request_context: AuthRequestContext | None = None,
) -> AuthenticatedUserContext:
    try:
        token = await find_active_account_action_token(
            db,
            raw_token=raw_token,
            token_type=AccountActionTokenType.EMAIL_VERIFICATION,
        )
        if token is None:
            await _write_auth_audit(
                db,
                action="auth.email_verification",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                metadata={"reason": "invalid_or_expired"},
            )
            await db.commit()
            raise InvalidAccountActionTokenError()

        user = await _load_user_by_id(db, user_id=token.user_id)
        if user is None:
            await _write_auth_audit(
                db,
                action="auth.email_verification",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                metadata={"reason": "missing_user"},
            )
            await db.commit()
            raise InvalidAccountActionTokenError()

        if user.status is UserStatus.DISABLED:
            await _write_auth_audit(
                db,
                action="auth.email_verification",
                outcome=AuditOutcome.DENIED,
                context=request_context,
                actor_user_id=user.id,
                resource_id=user.id,
                metadata={"reason": "account_disabled"},
            )
            await db.commit()
            raise AccountDisabledError()

        if is_invite_placeholder_username(user.username):
            # No actor_user_id: an audit row naming the placeholder would block deleting the invite.
            await _write_auth_audit(
                db,
                action="auth.email_verification",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                resource_id=user.id,
                metadata={"reason": "signup_invite_requires_registration"},
            )
            await db.commit()
            raise InvalidAccountActionTokenError()

        timestamp = utc_now()
        user.email_verified_at = timestamp
        user.status = UserStatus.ACTIVE
        await mark_account_action_token_used(db, token, now=timestamp)
        await rbac.ensure_member_role_for_verified_user(
            db,
            user=user,
            reason="email_verification",
            audit=True,
        )
        rbac_state = await _load_rbac_state(db, user_id=user.id)
        await _write_auth_audit(
            db,
            action="auth.email_verification",
            outcome=AuditOutcome.SUCCEEDED,
            context=request_context,
            actor_user_id=user.id,
            resource_id=user.id,
        )
        await db.commit()
        return AuthenticatedUserContext(
            user=user,
            roles=rbac_state.roles,
            permissions=rbac_state.permissions,
        )
    except AuthServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def request_password_reset(
    db: AsyncSession,
    *,
    email: str,
    reset_base_url: str,
    request_context: AuthRequestContext | None = None,
    commit: bool = True,
) -> EmailPreview | None:
    normalized_email = normalize_email(email)
    try:
        user = await _load_user_by_identifier(db, identifier=normalized_email)
        # An invite placeholder is not an account yet; an audit row naming it would block deleting the invite.
        if (
            user is None
            or user.status is UserStatus.DISABLED
            or is_invite_placeholder_username(user.username)
        ):
            await _write_auth_audit(
                db,
                action="auth.password_reset_request",
                outcome=AuditOutcome.SUCCEEDED,
                context=request_context,
                metadata={"account_matched": False},
            )
            if commit:
                await db.commit()
            return None

        created_token = await create_account_action_token(
            db,
            user_id=user.id,
            token_type=AccountActionTokenType.PASSWORD_RESET,
            sent_to_email=normalized_email,
        )
        preview = build_password_reset_preview(
            recipient_email=normalized_email,
            action_url=_password_reset_action_url(
                base_url=reset_base_url,
                raw_token=created_token.raw_token,
            ),
            expires_at=created_token.token.expires_at,
            recipient_timezone=user.timezone,
        )
        await _write_auth_audit(
            db,
            action="auth.password_reset_request",
            outcome=AuditOutcome.SUCCEEDED,
            context=request_context,
            actor_user_id=user.id,
            resource_id=user.id,
            metadata={"account_matched": True},
        )
        if commit:
            await db.commit()
        return preview
    except Exception:
        await db.rollback()
        raise


async def record_password_reset_email_failure(
    db: AsyncSession,
    *,
    request_context: AuthRequestContext | None = None,
) -> None:
    # No PII: the request id ties this row to the request's own audit row.
    await _write_auth_audit(
        db,
        action="auth.password_reset.email_failed",
        outcome=AuditOutcome.FAILED,
        context=request_context,
    )
    await db.commit()


async def reset_password_with_token(
    db: AsyncSession,
    *,
    raw_token: str,
    password: str,
    request_context: AuthRequestContext | None = None,
) -> tuple[uuid.UUID, str]:
    """Reset the password; returns the account's ID and new password hash."""
    try:
        token = await find_active_account_action_token(
            db,
            raw_token=raw_token,
            token_type=AccountActionTokenType.PASSWORD_RESET,
        )
        if token is None:
            await _write_auth_audit(
                db,
                action="auth.password_reset",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                metadata={"reason": "invalid_or_expired"},
            )
            await db.commit()
            raise InvalidAccountActionTokenError()

        user = await _load_user_by_id(db, user_id=token.user_id)
        if user is None:
            await _write_auth_audit(
                db,
                action="auth.password_reset",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                metadata={"reason": "missing_user"},
            )
            await db.commit()
            raise InvalidAccountActionTokenError()

        if is_invite_placeholder_username(user.username):
            # No actor_user_id: an audit row naming the placeholder would block deleting the invite.
            await _write_auth_audit(
                db,
                action="auth.password_reset",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                resource_id=user.id,
                metadata={"reason": "signup_invite_requires_registration"},
            )
            await db.commit()
            raise InvalidAccountActionTokenError()

        if user.status is UserStatus.DISABLED:
            await _write_auth_audit(
                db,
                action="auth.password_reset",
                outcome=AuditOutcome.DENIED,
                context=request_context,
                actor_user_id=user.id,
                resource_id=user.id,
                metadata={"reason": "account_disabled"},
            )
            await db.commit()
            raise AccountDisabledError()

        try:
            validate_password(
                password,
                email=user.email,
                username=user.username,
                display_name=user.display_name,
            )
        except PasswordValidationError as exc:
            await _write_auth_audit(
                db,
                action="auth.password_reset",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                actor_user_id=user.id,
                resource_id=user.id,
                metadata={
                    "reason": "policy_failed",
                    "policy_error_codes": list(exc.errors),
                },
            )
            await db.commit()
            raise PasswordPolicyFailedError(exc.errors) from exc

        timestamp = utc_now()
        user.password_hash = await run_password_work(
            hash_password,
            password,
            email=user.email,
            username=user.username,
            display_name=user.display_name,
        )
        await mark_account_action_token_used(db, token, now=timestamp)
        await revoke_all_user_sessions(db, user_id=user.id, now=timestamp)
        await _write_auth_audit(
            db,
            action="auth.password_reset",
            outcome=AuditOutcome.SUCCEEDED,
            context=request_context,
            actor_user_id=user.id,
            resource_id=user.id,
        )
        await db.commit()
        return user.id, user.password_hash
    except AuthServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def _reject_invalid_password_change(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    user: User | None,
    context: AuthRequestContext | None,
) -> InvalidCredentialsError:
    await _write_auth_audit(
        db,
        action="auth.password_change",
        outcome=AuditOutcome.FAILED,
        context=context,
        # A foreign key to users: naming a missing account would fail the audit write.
        actor_user_id=user.id if user is not None else None,
        resource_id=user_id,
        metadata={"reason": "invalid_credentials"},
    )
    await db.commit()
    return InvalidCredentialsError()


async def _reject_disabled_password_change(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    context: AuthRequestContext | None,
) -> AccountDisabledError:
    await _write_auth_audit(
        db,
        action="auth.password_change",
        outcome=AuditOutcome.DENIED,
        context=context,
        actor_user_id=user_id,
        resource_id=user_id,
        metadata={"reason": "account_disabled"},
    )
    await db.commit()
    return AccountDisabledError()


async def change_password(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    current_password: str,
    new_password: str,
    request_context: AuthRequestContext | None = None,
) -> str:
    """Change the password; returns the new password hash."""
    try:
        user = await _load_user_by_id(db, user_id=user_id)
        # Give the connection back before the password work, as login_user does (#389).
        await db.commit()
        if user is None:
            raise await _reject_invalid_password_change(
                db, user_id=user_id, user=user, context=request_context
            )

        verified_hash = user.password_hash
        if not await run_password_work(verify_password, verified_hash, current_password):
            raise await _reject_invalid_password_change(
                db, user_id=user_id, user=user, context=request_context
            )

        if user.status is UserStatus.DISABLED:
            raise await _reject_disabled_password_change(
                db, user_id=user_id, context=request_context
            )

        try:
            validate_password(
                new_password,
                email=user.email,
                username=user.username,
                display_name=user.display_name,
            )
        except PasswordValidationError as exc:
            await _write_auth_audit(
                db,
                action="auth.password_change",
                outcome=AuditOutcome.FAILED,
                context=request_context,
                actor_user_id=user.id,
                resource_id=user.id,
                metadata={
                    "reason": "policy_failed",
                    "policy_error_codes": list(exc.errors),
                },
            )
            await db.commit()
            raise PasswordPolicyFailedError(exc.errors) from exc

        new_password_hash = await run_password_work(
            hash_password,
            new_password,
            email=user.email,
            username=user.username,
            display_name=user.display_name,
        )

        # The account may have changed during the password work (#808): reload it under the row
        # lock login_user takes, held until the commit, so a competing change waits here, then
        # finds the hash it verified replaced and is refused as a wrong password.
        user = (
            (
                await db.execute(
                    select(User)
                    .where(User.id == user_id)
                    .with_for_update(key_share=True)
                    .execution_options(populate_existing=True)
                )
            )
            .scalars()
            .first()
        )
        if user is None or user.password_hash != verified_hash:
            raise await _reject_invalid_password_change(
                db, user_id=user_id, user=user, context=request_context
            )

        if user.status is UserStatus.DISABLED:
            raise await _reject_disabled_password_change(
                db, user_id=user_id, context=request_context
            )

        user.password_hash = new_password_hash
        await revoke_all_user_sessions(db, user_id=user.id)
        await _write_auth_audit(
            db,
            action="auth.password_change",
            outcome=AuditOutcome.SUCCEEDED,
            context=request_context,
            actor_user_id=user.id,
            resource_id=user.id,
        )
        await db.commit()
        return new_password_hash
    except AuthServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def _reject_invalid_login(
    db: AsyncSession,
    *,
    context: AuthRequestContext | None,
) -> InvalidCredentialsError:
    await _write_auth_audit(
        db,
        action="auth.login",
        outcome=AuditOutcome.FAILED,
        context=context,
        metadata={"reason": "invalid_credentials"},
    )
    await db.commit()
    return InvalidCredentialsError()


async def login_user(
    db: AsyncSession,
    *,
    identifier: str,
    password: str,
    request_context: AuthRequestContext | None = None,
) -> LoginResult:
    try:
        user = await _load_user_by_identifier(db, identifier=identifier)
        # Give the connection back before the password check, so a sign-in waiting for a hash
        # slot holds none (#389). Commit, not rollback: expire_on_commit=False keeps `user`.
        await db.commit()
        if user is None:
            await run_password_work(verify_password, MISSING_USER_PASSWORD_HASH, password)
            raise await _reject_invalid_login(db, context=request_context)

        verified_hash = user.password_hash
        if not await run_password_work(verify_password, verified_hash, password):
            raise await _reject_invalid_login(db, context=request_context)

        new_password_hash: str | None = None
        if user.status is not UserStatus.DISABLED and password_hash_needs_rehash(verified_hash):
            try:
                new_password_hash = await run_password_work(
                    hash_password,
                    password,
                    email=user.email,
                    username=user.username,
                    display_name=user.display_name,
                )
            except PasswordValidationError:
                pass

        # The account may have changed during the password check (AID-280): reload it, and
        # treat a replaced password as a wrong one. The row lock (key_share=True renders FOR
        # NO KEY UPDATE, as the last_login_at UPDATE takes) holds until the session commits,
        # so a password change waits and then revokes it (AID-281). No hashing while held.
        user = (
            (
                await db.execute(
                    select(User)
                    .where(User.id == user.id)
                    .with_for_update(key_share=True)
                    .execution_options(populate_existing=True)
                )
            )
            .scalars()
            .first()
        )
        if user is None or user.password_hash != verified_hash:
            raise await _reject_invalid_login(db, context=request_context)

        if user.status is UserStatus.DISABLED:
            await _write_auth_audit(
                db,
                action="auth.login",
                outcome=AuditOutcome.DENIED,
                context=request_context,
                actor_user_id=user.id,
                resource_id=user.id,
                metadata={"reason": "account_disabled"},
            )
            await db.commit()
            raise AccountDisabledError()

        if new_password_hash is not None:
            # Never over a hash that changed after the recheck.
            await db.execute(
                update(User)
                .where(User.id == user.id, User.password_hash == verified_hash)
                .values(password_hash=new_password_hash)
            )

        created_session = await create_user_session(
            db,
            user_id=user.id,
            ip_address=request_context.ip_address if request_context else None,
            user_agent=request_context.user_agent if request_context else None,
        )
        user.last_login_at = utc_now()
        await rbac.ensure_member_role_for_verified_user(
            db,
            user=user,
            reason="login_repair",
            audit=True,
        )
        rbac_state = await _load_rbac_state(db, user_id=user.id)
        await _write_auth_audit(
            db,
            action="auth.login",
            outcome=AuditOutcome.SUCCEEDED,
            context=request_context,
            actor_user_id=user.id,
            resource_id=user.id,
        )
        await db.commit()
        return LoginResult(
            user=user,
            roles=rbac_state.roles,
            permissions=rbac_state.permissions,
            session=created_session.session,
            raw_session_token=created_session.raw_session_token,
            session_expires_at=created_session.session.expires_at,
        )
    except AuthServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def logout_user_session(
    db: AsyncSession,
    *,
    raw_session_token: str,
    request_context: AuthRequestContext | None = None,
) -> bool:
    try:
        session = await find_active_user_session(
            db,
            raw_session_token=raw_session_token,
        )
        if session is None:
            return False

        await revoke_user_session(db, session)
        await _write_auth_audit(
            db,
            action="auth.logout",
            outcome=AuditOutcome.SUCCEEDED,
            context=request_context,
            actor_user_id=session.user_id,
            resource_id=session.user_id,
        )
        await db.commit()
        return True
    except Exception:
        await db.rollback()
        raise


async def get_authenticated_user_for_session(
    db: AsyncSession,
    *,
    raw_session_token: str,
) -> AuthenticatedSessionContext | None:
    session = await find_active_user_session(
        db,
        raw_session_token=raw_session_token,
    )
    if session is None:
        return None

    user = await _load_user_by_id(db, user_id=session.user_id)
    if user is None:
        return None

    rbac_state = await _load_rbac_state(db, user_id=user.id)
    return AuthenticatedSessionContext(
        user=user,
        roles=rbac_state.roles,
        permissions=rbac_state.permissions,
        session=session,
    )


__all__ = [
    "AccountDisabledError",
    "AdminBootstrapResult",
    "AdminBootstrapUserNotFoundError",
    "CreatedAccountActionToken",
    "CreatedUserSession",
    "EmailPreview",
    "EmailSender",
    "LocalEmailPreviewSender",
    "PasswordValidationError",
    "PasswordPolicyFailedError",
    "PasswordValidationResult",
    "RegistrationFailedError",
    "RegistrationResult",
    "AuthRequestContext",
    "AuthServiceError",
    "AuthenticatedSessionContext",
    "AuthenticatedUserContext",
    "InvalidAccountActionTokenError",
    "InvalidCredentialsError",
    "LoginResult",
    "account_action_token_hash",
    "build_account_action_token",
    "build_email_verification_preview",
    "build_password_reset_preview",
    "build_user_session",
    "canonicalize_username",
    "check_password_strength",
    "create_account_action_token",
    "create_user_session",
    "find_active_account_action_token",
    "find_active_user_session",
    "get_authenticated_user_for_session",
    "grant_admin_role_by_identifier",
    "hash_password",
    "record_password_reset_email_failure",
    "request_password_reset",
    "reset_password_with_token",
    "change_password",
    "login_user",
    "mark_account_action_token_used",
    "normalize_display_name",
    "normalize_email",
    "normalize_username",
    "password_hash_needs_rehash",
    "register_user",
    "revoke_all_user_sessions",
    "revoke_user_session",
    "session_token_hash",
    "validate_password",
    "validate_public_username",
    "verify_email",
    "verify_password",
    "logout_user_session",
]

