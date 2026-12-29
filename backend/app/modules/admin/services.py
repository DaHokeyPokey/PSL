from __future__ import annotations

import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Protocol, cast
from urllib.parse import quote

from fastapi import status
from sqlalchemy import and_, delete, func, or_, select, text
from sqlalchemy.exc import IntegrityError

from app.core.security import utc_now
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth import rbac
from app.modules.auth.email import EmailPreview, build_signup_invite_preview
from app.modules.auth.models import (
    AccountActionToken,
    AccountActionTokenType,
    ModulePermission,
    Role,
    RolePermission,
    UserRole,
)
from app.modules.auth.passwords import hash_password, run_password_work
from app.modules.auth.services import (
    INVITE_PLACEHOLDER_USERNAME_PREFIX,
    AuthRequestContext,
    is_invite_placeholder_username,
    normalize_email,
)
from app.modules.auth.tokens import ACCOUNT_INVITE_TOKEN_TTL, create_account_action_token
from app.modules.cards.models import ScryfallSyncRun
from app.modules.cards.scryfall_sync import scryfall_sync_is_running
from app.modules.users.models import User, UserStatus


class AdminReadDbSession(Protocol):
    async def execute(self, statement: Any) -> Any:
        pass


class AdminDbSession(AdminReadDbSession, Protocol):
    def add(self, value: object) -> None:
        pass

    async def flush(self) -> None:
        pass

    async def commit(self) -> None:
        pass

    async def rollback(self) -> None:
        pass


@dataclass(frozen=True, kw_only=True)
class AdminRoleView:
    role: Role
    permissions: tuple[str, ...] = ()


@dataclass(frozen=True, kw_only=True)
class AdminUserRolesView:
    user_id: uuid.UUID
    roles: tuple[str, ...] = ()


@dataclass(frozen=True, kw_only=True)
class AdminMemberView:
    user: User
    roles: tuple[str, ...] = ()
    effective_permissions: tuple[str, ...] = ()


@dataclass(frozen=True, kw_only=True)
class AdminMemberPage:
    results: tuple[AdminMemberView, ...]
    limit: int
    offset: int
    has_more: bool


@dataclass(frozen=True, kw_only=True)
class AdminAuditLogView:
    audit_log: AuditLog
    # None for an entry with no actor, and for an unaccepted invite, whose username is random.
    actor_username: str | None = None


@dataclass(frozen=True, kw_only=True)
class AdminAuditLogPage:
    results: tuple[AdminAuditLogView, ...]
    limit: int
    offset: int
    has_more: bool


@dataclass(frozen=True, kw_only=True)
class AdminHealthView:
    overall_status: str
    database_status: str
    connection_status: str
    recent_error_count: int
    recent_warning_count: int
    last_checked_at: datetime
    latest_sync_status: str | None
    latest_sync_finished_at: datetime | None


class AdminRbacServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class RoleNotFoundError(AdminRbacServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_404_NOT_FOUND,
            code="role_not_found",
            message="Role not found.",
        )


class RoleAlreadyExistsError(AdminRbacServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_409_CONFLICT,
            code="role_already_exists",
            message="Role already exists.",
        )


class PermissionNotFoundError(AdminRbacServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_404_NOT_FOUND,
            code="permission_not_found",
            message="Permission not found.",
        )


class PermissionNotAssignableError(AdminRbacServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="permission_not_assignable",
            message="This permission can't be granted from the Admin page.",
        )


class ProtectedAdminRoleError(AdminRbacServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_403_FORBIDDEN,
            code="protected_admin_role",
            message="Protected Admin role permissions cannot be changed this way.",
        )


class ProtectedRoleError(AdminRbacServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_403_FORBIDDEN,
            code="protected_role",
            message="Protected roles cannot be removed.",
        )


class ProtectedUserRoleError(AdminRbacServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_403_FORBIDDEN,
            code="protected_user_role",
            message="Protected user roles cannot be assigned or revoked through Admin APIs.",
        )


class UserNotFoundError(AdminRbacServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_404_NOT_FOUND,
            code="user_not_found",
            message="User not found.",
        )


class AccountInviteUnavailableError(AdminRbacServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_409_CONFLICT,
            code="account_invite_unavailable",
            message="An account already exists for that email address.",
        )


class AccountInviteNotFoundError(AdminRbacServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_404_NOT_FOUND,
            code="account_invite_not_found",
            message="Pending signup invite not found.",
        )


class AccountInviteInUseError(AdminRbacServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_409_CONFLICT,
            code="account_invite_in_use",
            message="This invite is linked to other records and cannot be deleted.",
        )


class AdminRbacValidationError(AdminRbacServiceError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code=code,
            message=message,
        )


def _normalize_role_slug_or_raise(value: str) -> str:
    normalized = rbac.normalize_role_slug(value)
    if not normalized:
        raise AdminRbacValidationError(
            code="role_slug_required",
            message="Enter the role's short name.",
        )
    if len(normalized) > 80:
        raise AdminRbacValidationError(
            code="role_slug_too_long",
            message="The role's short name must be 80 characters or fewer.",
        )
    return normalized


def _normalize_permission_key_or_raise(value: str) -> str:
    normalized = rbac.normalize_permission_key(value)
    if not normalized:
        raise AdminRbacValidationError(
            code="permission_key_required",
            message="Choose a permission.",
        )
    return normalized


def _normalize_display_name_or_raise(value: str) -> str:
    normalized = value.strip()
    if not normalized:
        raise AdminRbacValidationError(
            code="role_display_name_required",
            message="Role display name is required.",
        )
    if len(normalized) > 120:
        raise AdminRbacValidationError(
            code="role_display_name_too_long",
            message="Role display name is too long.",
        )
    return normalized


def _normalize_optional_description(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    return normalized or None


def _signup_invite_action_url(*, base_url: str, raw_token: str) -> str:
    return f"{base_url.rstrip('/')}/signup#token={quote(raw_token, safe='')}"


def _placeholder_invite_username() -> str:
    return f"{INVITE_PLACEHOLDER_USERNAME_PREFIX}{uuid.uuid4().hex[:12]}"


def _placeholder_invite_password() -> str:
    return f"{uuid.uuid4().hex[:12]}!1"


async def _load_user_by_email(db: AdminDbSession, *, email: str) -> User | None:
    result = await db.execute(select(User).where(User.email == email))
    return cast(User | None, result.scalars().first())


async def _write_account_invite_audit(
    db: AdminDbSession,
    *,
    actor_user_id: uuid.UUID,
    outcome: AuditOutcome,
    request_context: AuthRequestContext | None,
    resource_id: uuid.UUID | None = None,
    reason: str | None = None,
    action: str = "admin.account_invite",
) -> None:
    metadata: dict[str, object] = {}
    if reason is not None:
        metadata["reason"] = reason
    await write_audit_event(
        db,
        action=action,
        outcome=outcome,
        actor_user_id=actor_user_id,
        resource_type="user" if resource_id is not None else None,
        resource_id=resource_id,
        request_id=request_context.request_id if request_context else None,
        ip_address=request_context.ip_address if request_context else None,
        user_agent=request_context.user_agent if request_context else None,
        metadata=metadata,
    )


async def _load_role_by_slug(
    db: AdminDbSession,
    *,
    role_slug: str,
    include_deleted: bool = False,
) -> Role | None:
    statement = select(Role).where(Role.slug == _normalize_role_slug_or_raise(role_slug))
    if not include_deleted:
        statement = statement.where(Role.deleted_at.is_(None))
    result = await db.execute(statement)
    return cast(Role | None, result.scalars().first())


async def _load_permission_by_key(
    db: AdminDbSession,
    *,
    permission_key: str,
) -> ModulePermission | None:
    result = await db.execute(
        select(ModulePermission).where(
            ModulePermission.permission_key
            == _normalize_permission_key_or_raise(permission_key)
        )
    )
    return cast(ModulePermission | None, result.scalars().first())


async def _load_role_permission(
    db: AdminDbSession,
    *,
    role_id: uuid.UUID,
    permission_id: uuid.UUID,
) -> RolePermission | None:
    result = await db.execute(
        select(RolePermission).where(
            RolePermission.role_id == role_id,
            RolePermission.permission_id == permission_id,
        )
    )
    return cast(RolePermission | None, result.scalars().first())


async def _load_user(
    db: AdminDbSession,
    *,
    user_id: uuid.UUID,
) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id))
    return cast(User | None, result.scalars().first())


async def _load_user_role(
    db: AdminDbSession,
    *,
    user_id: uuid.UUID,
    role_id: uuid.UUID,
) -> UserRole | None:
    result = await db.execute(
        select(UserRole).where(
            UserRole.user_id == user_id,
            UserRole.role_id == role_id,
        )
    )
    return cast(UserRole | None, result.scalars().first())


def _role_is_protected_for_user_assignment(role: Role) -> bool:
    return (
        role.is_protected
        or role.is_admin_role
        or role.slug in {rbac.ADMIN_ROLE_SLUG, rbac.MEMBER_ROLE_SLUG}
    )


def _permission_is_assignable(permission: ModulePermission) -> bool:
    return (
        permission.is_assignable
        and not permission.is_wildcard
        and not permission.is_admin_only
    )


async def create_account_invite(
    db: AdminDbSession,
    *,
    actor_user_id: uuid.UUID,
    email: str,
    invitation_base_url: str,
    request_context: AuthRequestContext | None = None,
    commit: bool = True,
) -> EmailPreview:
    normalized_email = normalize_email(email)
    try:
        user = await _load_user_by_email(db, email=normalized_email)
        if user is not None and user.email_verified_at is not None:
            await _write_account_invite_audit(
                db,
                actor_user_id=actor_user_id,
                outcome=AuditOutcome.FAILED,
                request_context=request_context,
                resource_id=user.id,
                reason="existing_verified_account",
            )
            # Committed even when commit=False: nothing else is written yet, and the rollback below
            # would otherwise drop the refusal's audit row (#542).
            await db.commit()
            raise AccountInviteUnavailableError()

        if user is None:
            placeholder_username = _placeholder_invite_username()
            user = User(
                id=uuid.uuid4(),
                email=normalized_email,
                username=placeholder_username,
                display_name=None,
                password_hash=await run_password_work(
                    hash_password, _placeholder_invite_password()
                ),
                status=UserStatus.PENDING_VERIFICATION,
            )
            db.add(user)
            try:
                await db.flush()
            except IntegrityError:
                # A concurrent invite made this account first (users_email_uq); rolled back below.
                raise AccountInviteUnavailableError() from None

        created_token = await create_account_action_token(
            db,
            user_id=user.id,
            token_type=AccountActionTokenType.EMAIL_VERIFICATION,
            sent_to_email=normalized_email,
            ttl=ACCOUNT_INVITE_TOKEN_TTL,
        )
        preview = build_signup_invite_preview(
            recipient_email=normalized_email,
            action_url=_signup_invite_action_url(
                base_url=invitation_base_url,
                raw_token=created_token.raw_token,
            ),
            expires_at=created_token.token.expires_at,
            # A new address has no account yet, so this is null and the email shows Eastern time.
            recipient_timezone=user.timezone,
        )
        await _write_account_invite_audit(
            db,
            actor_user_id=actor_user_id,
            outcome=AuditOutcome.SUCCEEDED,
            request_context=request_context,
            resource_id=user.id,
        )
        if commit:
            await db.commit()
        return preview
    except AdminRbacServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


def is_pending_account_invite(user: User) -> bool:
    return is_invite_placeholder_username(user.username) and user.email_verified_at is None


async def delete_account_invite(
    db: AdminDbSession,
    *,
    actor_user_id: uuid.UUID,
    user_id: uuid.UUID,
    request_context: AuthRequestContext | None = None,
) -> None:
    try:
        # Tokens before the account, the order signup and re-invite use, so they cannot deadlock.
        await db.execute(
            select(AccountActionToken.id)
            .where(AccountActionToken.user_id == user_id)
            .with_for_update()
        )
        result = await db.execute(select(User).where(User.id == user_id).with_for_update())
        user = cast(User | None, result.scalars().first())
        if user is None or not is_pending_account_invite(user):
            raise AccountInviteNotFoundError()

        try:
            await db.execute(
                delete(AccountActionToken).where(AccountActionToken.user_id == user_id)
            )
            await db.execute(delete(User).where(User.id == user_id))
        except IntegrityError:
            # Other rows still point at the account (a role, a season invite, an audit entry
            # it made). Those are kept, so the account stays too.
            await db.rollback()
            await _write_account_invite_audit(
                db,
                action="admin.account_invite_delete",
                actor_user_id=actor_user_id,
                outcome=AuditOutcome.FAILED,
                request_context=request_context,
                resource_id=user_id,
                reason="invite_in_use",
            )
            await db.commit()
            raise AccountInviteInUseError() from None

        await _write_account_invite_audit(
            db,
            action="admin.account_invite_delete",
            actor_user_id=actor_user_id,
            outcome=AuditOutcome.SUCCEEDED,
            request_context=request_context,
            resource_id=user_id,
        )
        await db.commit()
    except Exception:
        await db.rollback()
        raise


async def list_permissions(db: AdminDbSession) -> tuple[ModulePermission, ...]:
    result = await db.execute(
        select(ModulePermission).order_by(
            ModulePermission.module_name.asc(),
            ModulePermission.action.asc(),
        )
    )
    return tuple(cast(list[ModulePermission], result.scalars().all()))


async def _permission_keys_by_role_id(
    db: AdminDbSession,
    *,
    role_ids: list[uuid.UUID],
) -> dict[uuid.UUID, tuple[str, ...]]:
    if not role_ids:
        return {}
    result = await db.execute(
        select(RolePermission.role_id, ModulePermission.permission_key)
        .join(ModulePermission, ModulePermission.id == RolePermission.permission_id)
        .where(
            RolePermission.role_id.in_(role_ids),
            RolePermission.revoked_at.is_(None),
        )
        .order_by(ModulePermission.permission_key.asc())
    )
    permissions_by_role: dict[uuid.UUID, list[str]] = {role_id: [] for role_id in role_ids}
    for row in result.all():
        permissions_by_role[cast(uuid.UUID, row[0])].append(cast(str, row[1]))
    return {
        role_id: tuple(permission_keys)
        for role_id, permission_keys in permissions_by_role.items()
    }


async def _role_view(db: AdminDbSession, role: Role) -> AdminRoleView:
    permissions_by_role = await _permission_keys_by_role_id(db, role_ids=[role.id])
    return AdminRoleView(role=role, permissions=permissions_by_role.get(role.id, ()))


async def list_role_views(db: AdminDbSession) -> tuple[AdminRoleView, ...]:
    result = await db.execute(
        select(Role).where(Role.deleted_at.is_(None)).order_by(Role.slug.asc())
    )
    roles = tuple(cast(list[Role], result.scalars().all()))
    permissions_by_role = await _permission_keys_by_role_id(
        db,
        role_ids=[role.id for role in roles],
    )
    return tuple(
        AdminRoleView(role=role, permissions=permissions_by_role.get(role.id, ()))
        for role in roles
    )


async def create_custom_role(
    db: AdminDbSession,
    *,
    actor_user_id: uuid.UUID,
    slug: str,
    display_name: str,
    description: str | None,
    request_id: str | None,
) -> AdminRoleView:
    normalized_slug = _normalize_role_slug_or_raise(slug)
    normalized_display_name = _normalize_display_name_or_raise(display_name)
    normalized_description = _normalize_optional_description(description)

    existing_role = await _load_role_by_slug(
        db,
        role_slug=normalized_slug,
        include_deleted=True,
    )
    if existing_role is not None:
        raise RoleAlreadyExistsError()

    role = Role(
        id=uuid.uuid4(),
        slug=normalized_slug,
        display_name=normalized_display_name,
        description=normalized_description,
        is_protected=False,
        is_system=False,
        is_default=False,
        is_admin_role=False,
        created_by_user_id=actor_user_id,
        updated_by_user_id=actor_user_id,
    )
    db.add(role)
    try:
        await db.flush()
    except IntegrityError:
        # A concurrent request created this slug first (roles_slug_uq).
        await db.rollback()
        raise RoleAlreadyExistsError() from None
    await write_audit_event(
        db,
        action="role.create",
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=actor_user_id,
        resource_type="role",
        resource_id=role.id,
        request_id=request_id,
        metadata={"role": normalized_slug, "display_name": normalized_display_name},
    )
    await db.commit()
    return AdminRoleView(role=role, permissions=())


async def delete_role(
    db: AdminDbSession,
    *,
    actor_user_id: uuid.UUID,
    role_slug: str,
    request_id: str | None,
) -> None:
    role = await _load_role_by_slug(db, role_slug=role_slug)
    if role is None:
        raise RoleNotFoundError()
    if role.is_protected or role.is_system:
        raise ProtectedRoleError()

    role.deleted_at = utc_now()
    role.updated_by_user_id = actor_user_id
    await db.flush()
    await write_audit_event(
        db,
        action="role.delete",
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=actor_user_id,
        resource_type="role",
        resource_id=role.id,
        request_id=request_id,
        metadata={"role": role.slug},
    )
    await db.commit()


async def grant_role_permission(
    db: AdminDbSession,
    *,
    actor_user_id: uuid.UUID,
    role_slug: str,
    permission_key: str,
    request_id: str | None,
) -> AdminRoleView:
    role = await _load_role_by_slug(db, role_slug=role_slug)
    if role is None:
        raise RoleNotFoundError()
    permission = await _load_permission_by_key(db, permission_key=permission_key)
    if permission is None:
        raise PermissionNotFoundError()
    if not _permission_is_assignable(permission):
        raise PermissionNotAssignableError()

    role_permission = await _load_role_permission(
        db,
        role_id=role.id,
        permission_id=permission.id,
    )
    previously_revoked = False
    changed = False
    timestamp = utc_now()
    if role_permission is None:
        role_permission = RolePermission(
            id=uuid.uuid4(),
            role_id=role.id,
            permission_id=permission.id,
            granted_by_user_id=actor_user_id,
            granted_at=timestamp,
        )
        db.add(role_permission)
        changed = True
    elif role_permission.revoked_at is not None:
        previously_revoked = True
        role_permission.revoked_at = None
        role_permission.revoked_by_user_id = None
        role_permission.granted_by_user_id = actor_user_id
        role_permission.granted_at = timestamp
        changed = True

    if changed:
        try:
            await db.flush()
        except IntegrityError:
            # A concurrent grant inserted it first (role_permissions_role_permission_uq). A
            # repeat grant changes nothing and returns the role, so this does too.
            await db.rollback()
            role = await _load_role_by_slug(db, role_slug=role_slug)
            if role is None:
                raise RoleNotFoundError() from None
            return await _role_view(db, role)
        await write_audit_event(
            db,
            action="role.permission_grant",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="role",
            resource_id=role.id,
            request_id=request_id,
            metadata={
                "role": role.slug,
                "permission": permission.permission_key,
                "previously_revoked": previously_revoked,
            },
        )
        await db.commit()

    return await _role_view(db, role)


async def revoke_role_permission(
    db: AdminDbSession,
    *,
    actor_user_id: uuid.UUID,
    role_slug: str,
    permission_key: str,
    request_id: str | None,
) -> AdminRoleView:
    role = await _load_role_by_slug(db, role_slug=role_slug)
    if role is None:
        raise RoleNotFoundError()
    if role.is_admin_role or role.slug == rbac.ADMIN_ROLE_SLUG:
        raise ProtectedAdminRoleError()

    permission = await _load_permission_by_key(db, permission_key=permission_key)
    if permission is None:
        raise PermissionNotFoundError()
    role_permission = await _load_role_permission(
        db,
        role_id=role.id,
        permission_id=permission.id,
    )
    if role_permission is None or role_permission.revoked_at is not None:
        return await _role_view(db, role)

    role_permission.revoked_at = utc_now()
    role_permission.revoked_by_user_id = actor_user_id
    await db.flush()
    await write_audit_event(
        db,
        action="role.permission_revoke",
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=actor_user_id,
        resource_type="role",
        resource_id=role.id,
        request_id=request_id,
        metadata={"role": role.slug, "permission": permission.permission_key},
    )
    await db.commit()
    return await _role_view(db, role)


async def _role_slugs_by_user_id(db: AdminDbSession, *, user_id: uuid.UUID) -> tuple[str, ...]:
    result = await db.execute(
        select(Role.slug)
        .join(UserRole, UserRole.role_id == Role.id)
        .where(
            UserRole.user_id == user_id,
            UserRole.revoked_at.is_(None),
            Role.deleted_at.is_(None),
        )
        .order_by(Role.slug.asc())
    )
    return tuple(sorted(set(result.scalars().all())))


async def list_user_roles(
    db: AdminDbSession,
    *,
    user_id: uuid.UUID,
) -> AdminUserRolesView:
    user = await _load_user(db, user_id=user_id)
    if user is None:
        raise UserNotFoundError()
    return AdminUserRolesView(
        user_id=user.id,
        roles=await _role_slugs_by_user_id(db, user_id=user.id),
    )


async def _load_listed_rbac_states(
    db: AdminDbSession, *, user_ids: list[uuid.UUID]
) -> dict[uuid.UUID, rbac.UserRbacState]:
    """The listed users' roles and permissions, read as rbac.load_user_rbac_state reads one
    user's. Only shown: requests are checked with that function."""
    if not user_ids:
        return {}
    roles_result = await db.execute(
        select(UserRole.user_id, Role.slug)
        .join(Role, UserRole.role_id == Role.id)
        .where(
            UserRole.user_id.in_(user_ids),
            UserRole.revoked_at.is_(None),
            Role.deleted_at.is_(None),
        )
    )
    roles: dict[uuid.UUID, set[str]] = defaultdict(set)
    for user_id, slug in roles_result.all():
        roles[user_id].add(slug)

    permissions_result = await db.execute(
        select(UserRole.user_id, ModulePermission.permission_key)
        .join(Role, UserRole.role_id == Role.id)
        .join(RolePermission, RolePermission.role_id == Role.id)
        .join(ModulePermission, RolePermission.permission_id == ModulePermission.id)
        .where(
            UserRole.user_id.in_(user_ids),
            UserRole.revoked_at.is_(None),
            RolePermission.revoked_at.is_(None),
            Role.deleted_at.is_(None),
        )
    )
    permissions: dict[uuid.UUID, set[str]] = defaultdict(set)
    for user_id, permission_key in permissions_result.all():
        permissions[user_id].add(permission_key)

    return {
        user_id: rbac.UserRbacState(
            roles=tuple(sorted(roles[user_id])), permissions=tuple(sorted(permissions[user_id]))
        )
        for user_id in user_ids
    }


async def list_admin_members(
    db: AdminDbSession,
    *,
    query: str | None,
    limit: int,
    offset: int,
) -> AdminMemberPage:
    normalized_query = (query or "").strip().casefold()
    statement = select(User).order_by(User.username.asc(), User.id.asc())
    if normalized_query:
        statement = statement.where(
            or_(
                func.lower(User.username).contains(normalized_query, autoescape=True),
                func.lower(User.display_name).contains(normalized_query, autoescape=True),
                # Same rule as is_pending_account_invite: only pending invite emails are searchable.
                and_(
                    User.username.startswith(
                        INVITE_PLACEHOLDER_USERNAME_PREFIX, autoescape=True
                    ),
                    User.email_verified_at.is_(None),
                    func.lower(User.email).contains(normalized_query, autoescape=True),
                ),
            )
        )
    result = await db.execute(statement.offset(offset).limit(limit + 1))
    users = tuple(cast(list[User], result.scalars().all()))
    visible_users = users[:limit]

    states = await _load_listed_rbac_states(db, user_ids=[user.id for user in visible_users])

    return AdminMemberPage(
        results=tuple(
            AdminMemberView(
                user=user,
                roles=states[user.id].roles,
                effective_permissions=states[user.id].permissions,
            )
            for user in visible_users
        ),
        limit=limit,
        offset=offset,
        has_more=len(users) > limit,
    )


async def grant_user_role(
    db: AdminDbSession,
    *,
    actor_user_id: uuid.UUID,
    user_id: uuid.UUID,
    role_slug: str,
    request_id: str | None,
) -> AdminUserRolesView:
    user = await _load_user(db, user_id=user_id)
    if user is None:
        raise UserNotFoundError()
    role = await _load_role_by_slug(db, role_slug=role_slug)
    if role is None:
        raise RoleNotFoundError()
    if _role_is_protected_for_user_assignment(role):
        raise ProtectedUserRoleError()

    user_role = await _load_user_role(db, user_id=user.id, role_id=role.id)
    previously_revoked = False
    changed = False
    timestamp = utc_now()
    if user_role is None:
        user_role = UserRole(
            id=uuid.uuid4(),
            user_id=user.id,
            role_id=role.id,
            granted_by_user_id=actor_user_id,
            granted_at=timestamp,
        )
        db.add(user_role)
        changed = True
    elif user_role.revoked_at is not None:
        previously_revoked = True
        user_role.revoked_at = None
        user_role.revoked_by_user_id = None
        user_role.granted_by_user_id = actor_user_id
        user_role.granted_at = timestamp
        changed = True

    if changed:
        try:
            await db.flush()
        except IntegrityError:
            # A concurrent grant inserted it first (user_roles_user_role_uq). A repeat grant
            # changes nothing and returns the member's roles, so this does too.
            await db.rollback()
            return AdminUserRolesView(
                user_id=user_id,
                roles=await _role_slugs_by_user_id(db, user_id=user_id),
            )
        await write_audit_event(
            db,
            action="role.user_role_grant",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="user",
            resource_id=user.id,
            request_id=request_id,
            metadata={"role": role.slug, "previously_revoked": previously_revoked},
        )
        await db.commit()

    return AdminUserRolesView(
        user_id=user.id,
        roles=await _role_slugs_by_user_id(db, user_id=user.id),
    )


async def revoke_user_role(
    db: AdminDbSession,
    *,
    actor_user_id: uuid.UUID,
    user_id: uuid.UUID,
    role_slug: str,
    request_id: str | None,
) -> AdminUserRolesView:
    user = await _load_user(db, user_id=user_id)
    if user is None:
        raise UserNotFoundError()
    role = await _load_role_by_slug(db, role_slug=role_slug)
    if role is None:
        raise RoleNotFoundError()
    if _role_is_protected_for_user_assignment(role):
        raise ProtectedUserRoleError()

    user_role = await _load_user_role(db, user_id=user.id, role_id=role.id)
    if user_role is None or user_role.revoked_at is not None:
        return AdminUserRolesView(
            user_id=user.id,
            roles=await _role_slugs_by_user_id(db, user_id=user.id),
        )

    user_role.revoked_at = utc_now()
    user_role.revoked_by_user_id = actor_user_id
    await db.flush()
    await write_audit_event(
        db,
        action="role.user_role_revoke",
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=actor_user_id,
        resource_type="user",
        resource_id=user.id,
        request_id=request_id,
        metadata={"role": role.slug},
    )
    await db.commit()
    return AdminUserRolesView(
        user_id=user.id,
        roles=await _role_slugs_by_user_id(db, user_id=user.id),
    )


async def list_admin_audit_logs(
    db: AdminDbSession,
    *,
    outcome: str | None,
    query: str | None,
    limit: int,
    offset: int,
) -> AdminAuditLogPage:
    statement = (
        select(AuditLog, User)
        .outerjoin(User, AuditLog.actor_user_id == User.id)
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
    )
    if outcome:
        try:
            normalized_outcome = AuditOutcome(outcome.strip().casefold())
        except ValueError as exc:
            raise AdminRbacValidationError(
                code="invalid_audit_outcome",
                message="Pick an outcome to filter by: succeeded, failed or denied.",
            ) from exc
        statement = statement.where(AuditLog.outcome == normalized_outcome)
    normalized_query = (query or "").strip().casefold()
    if normalized_query:
        statement = statement.where(
            or_(
                func.lower(AuditLog.action).contains(normalized_query, autoescape=True),
                func.lower(AuditLog.resource_type).contains(normalized_query, autoescape=True),
                func.lower(AuditLog.request_id).contains(normalized_query, autoescape=True),
            )
        )
    result = await db.execute(statement.offset(offset).limit(limit + 1))
    rows = cast(list[tuple[AuditLog, User | None]], result.all())
    return AdminAuditLogPage(
        results=tuple(
            AdminAuditLogView(
                audit_log=audit_log,
                actor_username=(
                    actor.username
                    if actor is not None and not is_pending_account_invite(actor)
                    else None
                ),
            )
            for audit_log, actor in rows[:limit]
        ),
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
    )


# Failed audit rows a user's own mistake causes, by action and reason (#422, AID-320): a wrong
# password, a bad, expired or used link, a weak password, an invite for a registered email,
# deleting an invite whose account is in use, a bootstrap grant for an unknown user (#542).
# Admin health counts only failures that mean the system misbehaved; anything else still counts.
_USER_MISTAKE_FAILURES: tuple[tuple[str, str], ...] = (
    ("auth.password_change", "invalid_credentials"),
    ("auth.password_change", "policy_failed"),
    ("auth.password_reset", "invalid_or_expired"),
    ("auth.password_reset", "signup_invite_requires_registration"),
    ("auth.password_reset", "policy_failed"),
    ("auth.register", "invalid_or_expired_invite"),
    ("auth.register", "invalid_invite_user"),
    ("auth.register", "policy_failed"),
    ("auth.register", "duplicate_credentials"),
    ("auth.email_verification", "invalid_or_expired"),
    ("auth.email_verification", "signup_invite_requires_registration"),
    ("admin.account_invite", "existing_verified_account"),
    ("admin.account_invite_delete", "invite_in_use"),
    ("admin.bootstrap_role_grant", "user_not_found"),
    # A player's own refusals (#634): bad input, a stale page or tab (or a Vault row a pool write
    # added meanwhile, #639), a deck rule, a pool edit outside the Weekly Add. A missing account
    # (profile_not_found) and import_commit_failed still count.
    ("user.profile_vault_save", "invalid_quantity"),
    ("user.profile_vault_save", "duplicate_profile_vault_card"),
    ("user.profile_vault_save", "profile_vault_stale"),
    ("user.profile_vault_save", "import_vault_quantity_exceeded"),
    ("user.profile_vault_save", "card_printing_not_available"),
    ("user.profile_vault_save", "finish_not_available"),
    ("user.profile_vault_import", "import_row_limit_exceeded"),
    ("user.profile_vault_import", "import_no_rows"),
    ("user.profile_vault_import", "import_invalid_quantity"),
    ("user.profile_vault_import", "import_printing_not_available"),
    ("user.profile_vault_import", "import_vault_quantity_exceeded"),
    ("user.profile_vault_import", "profile_vault_stale"),
    ("deck.save", "profile_deck_not_found"),
    ("deck.save", "collection_cards_from_vault"),
    ("deck.save", "duplicate_profile_deck_selected_card"),
    ("deck.save", "profile_deck_stale"),
    ("deck.save", "unknown_profile_deck_selected_card"),
    ("deck.save", "profile_deck_selected_card_mismatch"),
    ("deck.save", "card_printing_not_available"),
    ("deck.save", "import_row_limit_exceeded"),
    ("deck.save", "import_no_rows"),
    ("deck.save", "import_section_not_supported"),
    ("deck.save", "import_invalid_quantity"),
    ("deck.save", "import_deck_too_large"),
    ("deck.save", "import_printing_not_available"),
    ("deck.save", "invalid_profile_deck_name"),
    ("deck.save", "invalid_minimum_legal_card_count"),
    ("deck.save", "profile_deck_name_exists"),
    ("deck.save", "season_deck_not_found"),
    ("deck.save", "duplicate_season_deck_selected_card"),
    ("deck.save", "season_deck_stale"),
    ("deck.save", "unknown_season_deck_selected_card"),
    ("deck.save", "season_deck_selected_card_mismatch"),
    ("deck.save", "card_not_in_selected_set"),
    ("card_pool.update_quantity", "card_pool_player_edit_not_allowed"),
)


async def load_admin_health(db: AdminReadDbSession) -> AdminHealthView:
    last_checked_at = utc_now()
    try:
        await db.execute(text("SELECT 1"))
    except Exception:
        return AdminHealthView(
            overall_status="unhealthy",
            database_status="unhealthy",
            connection_status="unavailable",
            recent_error_count=0,
            recent_warning_count=0,
            last_checked_at=last_checked_at,
            latest_sync_status=None,
            latest_sync_finished_at=None,
        )

    window_start = last_checked_at - timedelta(hours=24)
    error_count = await _count_recent_audit_outcomes(
        db,
        outcome=AuditOutcome.FAILED,
        excluded_actions=("auth.login",),
        excluded_action_reasons=_USER_MISTAKE_FAILURES,
        window_start=window_start,
    )
    warning_count = await _count_recent_audit_outcomes(
        db,
        outcome=AuditOutcome.DENIED,
        window_start=window_start,
    )
    latest_sync = await load_latest_scryfall_sync_run(db)
    overall_status = "healthy" if error_count == 0 else "degraded"
    return AdminHealthView(
        overall_status=overall_status,
        database_status="healthy",
        connection_status="connected",
        recent_error_count=error_count,
        recent_warning_count=warning_count,
        last_checked_at=last_checked_at,
        latest_sync_status=latest_sync.status.value if latest_sync is not None else None,
        latest_sync_finished_at=latest_sync.finished_at if latest_sync is not None else None,
    )


async def _count_recent_audit_outcomes(
    db: AdminReadDbSession,
    *,
    outcome: AuditOutcome,
    excluded_actions: tuple[str, ...] = (),
    excluded_action_reasons: tuple[tuple[str, str], ...] = (),
    window_start: datetime,
) -> int:
    statement = select(func.count(AuditLog.id)).where(
        AuditLog.outcome == outcome,
        AuditLog.created_at >= window_start,
    )
    if excluded_actions:
        statement = statement.where(AuditLog.action.not_in(excluded_actions))
    if excluded_action_reasons:
        # Coalesced, so a row with no reason is compared, not dropped as NULL.
        reason = func.coalesce(AuditLog.metadata_json["reason"].as_string(), "")
        statement = statement.where(
            ~or_(
                *(
                    and_(AuditLog.action == action, reason == excluded_reason)
                    for action, excluded_reason in excluded_action_reasons
                )
            )
        )
    result = await db.execute(statement)
    return int(result.scalar_one())


async def load_latest_scryfall_sync_run(db: AdminReadDbSession) -> ScryfallSyncRun | None:
    result = await db.execute(
        select(ScryfallSyncRun)
        .order_by(ScryfallSyncRun.started_at.desc(), ScryfallSyncRun.id.desc())
        .limit(1)
    )
    return cast(ScryfallSyncRun | None, result.scalars().first())


__all__ = [
    "AdminDbSession",
    "AdminAuditLogPage",
    "AdminAuditLogView",
    "AdminHealthView",
    "AdminMemberPage",
    "AdminMemberView",
    "AdminReadDbSession",
    "AdminRbacServiceError",
    "AdminRoleView",
    "AdminUserRolesView",
    "create_custom_role",
    "delete_account_invite",
    "delete_role",
    "grant_role_permission",
    "grant_user_role",
    "is_pending_account_invite",
    "list_admin_audit_logs",
    "list_admin_members",
    "list_permissions",
    "list_role_views",
    "list_user_roles",
    "load_admin_health",
    "load_latest_scryfall_sync_run",
    "revoke_role_permission",
    "revoke_user_role",
    "scryfall_sync_is_running",
]
