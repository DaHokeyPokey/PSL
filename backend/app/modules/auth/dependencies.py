from __future__ import annotations

import hmac
import uuid
from collections.abc import Awaitable, Callable
from typing import Protocol

from fastapi import Depends, Request, Response, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.errors import ApiError, request_id_from_request
from app.core.security import (
    generate_urlsafe_token,
    hash_correlation_value,
    hash_shared_correlation_value,
)
from app.db.session import get_db_session, get_engine
from app.modules.auth import rbac
from app.modules.auth import services as auth_services
from app.modules.auth.email import EmailSender, LocalEmailPreviewSender, ResendEmailSender
from app.modules.auth.sessions import SESSION_TTL
from app.modules.users.models import UserStatus

LOCAL_COOKIE_ENVIRONMENTS = frozenset({"local", "development", "test"})
_AUTH_RATE_LIMIT_SCOPES = {
    "/auth/login": "auth.login",
    "/auth/register": "auth.register",
    "/auth/verify-email": "auth.email_verification",
    "/auth/password-reset/request": "auth.password_reset_request",
    "/auth/password-reset/confirm": "auth.password_reset_confirm",
    "/auth/password-change": "auth.password_change",
    "/sandbox/switch-user": "auth.sandbox_switch_user",
}
# Sign-in attempts per account name from any address (#338); fixed in code, not settings.
_LOGIN_IDENTIFIER_RATE_LIMIT_SCOPE = "auth.login_identifier"
LOGIN_IDENTIFIER_RATE_LIMIT_MAX_ATTEMPTS = 10
_LOGIN_IDENTIFIER_RATE_LIMIT_WINDOW_SECONDS = 15 * 60
# Password-change tries per account from any address (#903), right or wrong, with the same budget.
_PASSWORD_CHANGE_USER_RATE_LIMIT_SCOPE = "auth.password_change_user"
# Reset requests per email address from any address (#536): 3 per 15 minutes; fixed in code.
# No daily cap (#631, D-188): anyone who knows the email could spend it and block the reset.
_PASSWORD_RESET_EMAIL_RATE_LIMIT_SCOPE = "auth.password_reset_email"
_PASSWORD_RESET_EMAIL_RATE_LIMIT_MAX_ATTEMPTS = 3
_PASSWORD_RESET_EMAIL_RATE_LIMIT_WINDOW_SECONDS = 15 * 60
# A browser that signed in to an account gets its own count of sign-ins to that account, with
# the same budget, so guessing the account name can't lock the player's browser out (#387).
TRUSTED_BROWSER_COOKIE_NAME = "psl_trusted_browser"
_TRUSTED_BROWSER_RATE_LIMIT_SCOPE = "auth.login_trusted_browser"
_TRUSTED_BROWSER_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60
_AUTH_RATE_LIMIT_CLEANUP_STATEMENT = text(
    """
    DELETE FROM auth_rate_limit_counters
    WHERE expires_at <= CURRENT_TIMESTAMP
    """
)
_AUTH_RATE_LIMIT_INCREMENT_STATEMENT = text(
    """
    INSERT INTO auth_rate_limit_counters (
        scope,
        client_key_hash,
        attempt_count,
        window_started_at,
        expires_at
    )
    VALUES (
        :scope,
        :client_key_hash,
        1,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
            + CAST(:window_seconds AS double precision) * INTERVAL '1 second'
    )
    ON CONFLICT (scope, client_key_hash) DO UPDATE
    SET
        attempt_count = CASE
            WHEN auth_rate_limit_counters.expires_at <= CURRENT_TIMESTAMP THEN 1
            WHEN auth_rate_limit_counters.attempt_count < :max_attempts
                THEN auth_rate_limit_counters.attempt_count + 1
            ELSE :max_attempts + 1
        END,
        window_started_at = CASE
            WHEN auth_rate_limit_counters.expires_at <= CURRENT_TIMESTAMP
                THEN CURRENT_TIMESTAMP
            ELSE auth_rate_limit_counters.window_started_at
        END,
        expires_at = CASE
            WHEN auth_rate_limit_counters.expires_at <= CURRENT_TIMESTAMP
                THEN CURRENT_TIMESTAMP
                    + CAST(:window_seconds AS double precision) * INTERVAL '1 second'
            ELSE auth_rate_limit_counters.expires_at
        END
    RETURNING (
        attempt_count <= :max_attempts
        AND expires_at > CURRENT_TIMESTAMP
    ) AS allowed
    """
)


class AuthRateLimiterUnavailableError(RuntimeError):
    pass


class AuthRateLimiter(Protocol):
    async def enforce(self, request: Request, *, settings: Settings) -> None:
        ...

    async def enforce_login_identifier(self, identifier: str, *, settings: Settings) -> None:
        ...

    async def enforce_trusted_browser_login(self, nonce: str, *, settings: Settings) -> None:
        ...

    async def enforce_password_change(self, user_id: uuid.UUID, *, settings: Settings) -> None:
        ...

    async def allow_password_reset_email(self, email: str, *, settings: Settings) -> bool:
        ...


class PostgresAuthRateLimiter:
    async def enforce(self, request: Request, *, settings: Settings) -> None:
        await _enforce_auth_rate_limit(request, settings=settings)

    async def enforce_login_identifier(self, identifier: str, *, settings: Settings) -> None:
        await _enforce_login_identifier_rate_limit(identifier, settings=settings)

    async def enforce_trusted_browser_login(self, nonce: str, *, settings: Settings) -> None:
        await _spend_sign_in_attempt(
            _TRUSTED_BROWSER_RATE_LIMIT_SCOPE,
            rate_limit_client_key(
                nonce,
                purpose=f"{_TRUSTED_BROWSER_RATE_LIMIT_SCOPE}-rate-limit-nonce",
                settings=settings,
            ),
        )

    async def enforce_password_change(self, user_id: uuid.UUID, *, settings: Settings) -> None:
        await _spend_sign_in_attempt(
            _PASSWORD_CHANGE_USER_RATE_LIMIT_SCOPE,
            rate_limit_client_key(
                str(user_id),
                purpose=f"{_PASSWORD_CHANGE_USER_RATE_LIMIT_SCOPE}-rate-limit-user",
                settings=settings,
            ),
        )

    async def allow_password_reset_email(self, email: str, *, settings: Settings) -> bool:
        return await _spend_password_reset_email(email, settings=settings)


def get_auth_rate_limiter() -> AuthRateLimiter:
    return PostgresAuthRateLimiter()


def get_email_sender(settings: Settings = Depends(get_settings)) -> EmailSender:
    provider = settings.email_provider.strip().casefold()
    if provider == "local" and settings.environment.strip().casefold() in LOCAL_COOKIE_ENVIRONMENTS:
        return LocalEmailPreviewSender()
    if provider == "resend" and settings.resend_api_key and settings.email_from:
        return ResendEmailSender(
            api_key=settings.resend_api_key,
            from_email=settings.email_from,
            reply_to=settings.email_reply_to,
        )
    raise ApiError(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        code="email_sender_unavailable",
        message="Email delivery is not configured.",
    )


def _rate_limit_scope(path: str) -> str | None:
    for suffix, scope in _AUTH_RATE_LIMIT_SCOPES.items():
        if path.endswith(suffix):
            return scope
    return None


def rate_limit_client_key(value: str | None, *, purpose: str, settings: Settings) -> str:
    """The HMAC of a client value (an IP, a user ID) that keys a shared rate-limit counter.

    Raw values are never stored. Outside local and test environments every worker must
    hash with the shared key; without it the limiter is unavailable.
    """
    if settings.auth_rate_limit_key:
        client_hash = hash_shared_correlation_value(
            value,
            purpose=purpose,
            key=settings.auth_rate_limit_key,
        )
    elif settings.environment.strip().casefold() in LOCAL_COOKIE_ENVIRONMENTS:
        client_hash = hash_correlation_value(value, purpose=purpose)
    else:
        raise AuthRateLimiterUnavailableError()
    return client_hash or "unknown-client"


def _auth_rate_limit_key(
    request: Request,
    *,
    scope: str,
    settings: Settings,
) -> tuple[str, str]:
    client_ip = request.client.host if request.client else None
    return (
        scope,
        rate_limit_client_key(client_ip, purpose=f"{scope}-rate-limit-ip", settings=settings),
    )


async def consume_rate_limit(
    *,
    scope: str,
    client_key_hash: str,
    max_attempts: int,
    window_seconds: float,
) -> bool:
    """Count one request in the shared PostgreSQL fixed-window counter; False once over.

    The auth and import limiters (#115) share it. Raises AuthRateLimiterUnavailableError
    when the counter cannot be used, so callers fail closed.
    """
    try:
        async with get_engine().begin() as connection:
            # ponytail: indexed cleanup sweep fits low-volume auth and import traffic; add a
            # scheduled bounded janitor if counter volume grows.
            await connection.execute(_AUTH_RATE_LIMIT_CLEANUP_STATEMENT)
            result = await connection.execute(
                _AUTH_RATE_LIMIT_INCREMENT_STATEMENT,
                {
                    "scope": scope,
                    "client_key_hash": client_key_hash,
                    "max_attempts": max_attempts,
                    "window_seconds": window_seconds,
                },
            )
            return bool(result.scalar_one())
    except Exception as exc:
        raise AuthRateLimiterUnavailableError() from exc


async def _enforce_auth_rate_limit(
    request: Request,
    settings: Settings | None = None,
) -> None:
    scope = _rate_limit_scope(request.url.path)
    if scope is None:
        return

    settings = settings or get_settings()
    try:
        scope, client_key_hash = _auth_rate_limit_key(
            request,
            scope=scope,
            settings=settings,
        )
        allowed = await consume_rate_limit(
            scope=scope,
            client_key_hash=client_key_hash,
            max_attempts=settings.auth_rate_limit_max_attempts,
            window_seconds=settings.auth_rate_limit_window_seconds,
        )
    except AuthRateLimiterUnavailableError:
        raise
    except Exception as exc:
        raise AuthRateLimiterUnavailableError() from exc

    if not allowed:
        raise _rate_limit_exceeded_error()


async def _enforce_login_identifier_rate_limit(identifier: str, *, settings: Settings) -> None:
    """Spend one sign-in attempt for this account name, whichever address sends it.

    The key is the HMAC of the identifier LoginRequest has already normalised the way
    login_user looks it up, so real and unknown accounts are counted alike.
    """
    await _spend_sign_in_attempt(*login_identifier_rate_limit_key(identifier, settings=settings))


def login_identifier_rate_limit_key(identifier: str, *, settings: Settings) -> tuple[str, str]:
    """The (scope, client key hash) of one normalised account name's shared sign-in count."""
    return (
        _LOGIN_IDENTIFIER_RATE_LIMIT_SCOPE,
        rate_limit_client_key(
            identifier,
            purpose=f"{_LOGIN_IDENTIFIER_RATE_LIMIT_SCOPE}-rate-limit-identifier",
            settings=settings,
        ),
    )


async def _spend_sign_in_attempt(scope: str, client_key_hash: str) -> None:
    allowed = await consume_rate_limit(
        scope=scope,
        client_key_hash=client_key_hash,
        max_attempts=LOGIN_IDENTIFIER_RATE_LIMIT_MAX_ATTEMPTS,
        window_seconds=_LOGIN_IDENTIFIER_RATE_LIMIT_WINDOW_SECONDS,
    )
    if not allowed:
        raise _rate_limit_exceeded_error()


async def _spend_password_reset_email(email: str, *, settings: Settings) -> bool:
    """Spend one reset request for this email, whichever address sends it; False once over.

    The key is the HMAC of the email PasswordResetRequest has already normalised the way
    request_password_reset looks it up, so real and unknown emails are counted alike.
    """
    return await consume_rate_limit(
        scope=_PASSWORD_RESET_EMAIL_RATE_LIMIT_SCOPE,
        client_key_hash=rate_limit_client_key(
            email,
            purpose=f"{_PASSWORD_RESET_EMAIL_RATE_LIMIT_SCOPE}-rate-limit-email",
            settings=settings,
        ),
        max_attempts=_PASSWORD_RESET_EMAIL_RATE_LIMIT_MAX_ATTEMPTS,
        window_seconds=_PASSWORD_RESET_EMAIL_RATE_LIMIT_WINDOW_SECONDS,
    )


def _rate_limit_exceeded_error() -> ApiError:
    return ApiError(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        code="rate_limit_exceeded",
        message="Too many requests. Please try again later.",
    )


def _auth_rate_limiter_unavailable_error() -> ApiError:
    return ApiError(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        code="auth_rate_limiter_unavailable",
        message="Authentication is temporarily unavailable.",
    )


async def enforce_auth_rate_limit(
    request: Request,
    settings: Settings = Depends(get_settings),
    limiter: AuthRateLimiter = Depends(get_auth_rate_limiter),
) -> None:
    try:
        await limiter.enforce(request, settings=settings)
    except AuthRateLimiterUnavailableError as exc:
        raise _auth_rate_limiter_unavailable_error() from exc


async def enforce_login_identifier_rate_limit(
    identifier: str,
    *,
    request: Request,
    db: AsyncSession,
    settings: Settings,
    limiter: AuthRateLimiter,
) -> None:
    """The login route's second limit (#338): call it before the password is checked.

    A browser holding a valid trusted-browser cookie for the account the identifier names
    spends from that cookie's own count instead (#387), never falling back to the shared one.
    """
    try:
        nonce = await _trusted_browser_nonce(request, identifier, db=db, settings=settings)
        if nonce is None:
            await limiter.enforce_login_identifier(identifier, settings=settings)
        else:
            await limiter.enforce_trusted_browser_login(nonce, settings=settings)
    except AuthRateLimiterUnavailableError as exc:
        raise _auth_rate_limiter_unavailable_error() from exc


async def enforce_password_change_rate_limit(
    user_id: uuid.UUID,
    *,
    db: AsyncSession,
    settings: Settings,
    limiter: AuthRateLimiter,
) -> None:
    """The password-change route's second limit (#903): call it before the current password
    is checked, so a stolen session can't keep guessing it from new addresses."""
    # End auth's read transaction first, so a request never holds two pool connections.
    await db.commit()
    try:
        await limiter.enforce_password_change(user_id, settings=settings)
    except AuthRateLimiterUnavailableError as exc:
        raise _auth_rate_limiter_unavailable_error() from exc


async def password_reset_email_allowed(
    email: str, *, settings: Settings, limiter: AuthRateLimiter
) -> bool:
    """The reset route's second limit (#536): call it before the service makes a new link.

    False once this email is over its limit; an unavailable limiter fails closed with 503.
    """
    try:
        return await limiter.allow_password_reset_email(email, settings=settings)
    except AuthRateLimiterUnavailableError as exc:
        raise _auth_rate_limiter_unavailable_error() from exc


def _trusted_browser_signature(
    user_id: str, nonce: str, password_hash: str, *, settings: Settings
) -> str:
    # The rate limiter's key and local fallback under their own purpose: no key, no cookie.
    # The stored hash is signed, never sent: a password change or reset ends the cookie (#423).
    return rate_limit_client_key(
        f"{user_id}.{nonce}.{password_hash}",
        purpose=f"{_TRUSTED_BROWSER_RATE_LIMIT_SCOPE}-cookie",
        settings=settings,
    )


async def _trusted_browser_nonce(
    request: Request,
    identifier: str,
    *,
    db: AsyncSession,
    settings: Settings,
) -> str | None:
    """The nonce of a valid trusted-browser cookie for the account `identifier` names,
    signed since that account's last password change or reset."""
    user_id, _, rest = request.cookies.get(TRUSTED_BROWSER_COOKIE_NAME, "").partition(".")
    nonce, _, signature = rest.partition(".")
    if not (user_id and nonce and signature):
        return None
    # One extra query, only for a well-formed cookie. End its read transaction before the
    # limiter counts, so a request never holds two pool connections (as imports do).
    account = await auth_services.user_id_and_password_hash_for_login_identifier(
        db, identifier=identifier
    )
    await db.commit()
    if account is None:
        return None
    account_id, password_hash = account
    if str(account_id) != user_id:
        return None
    expected = _trusted_browser_signature(user_id, nonce, password_hash, settings=settings)
    return nonce if hmac.compare_digest(signature.encode(), expected.encode()) else None


def set_trusted_browser_cookie(
    response: Response,
    *,
    user_id: uuid.UUID,
    password_hash: str,
    settings: Settings,
) -> None:
    """Set or renew, with a fresh nonce, the cookie behind this browser's own sign-in count."""
    nonce = generate_urlsafe_token()
    try:
        signature = _trusted_browser_signature(
            str(user_id), nonce, password_hash, settings=settings
        )
    except AuthRateLimiterUnavailableError:
        # Only without a key outside local environments, where the web app no longer starts (#904).
        # Kept so a missing key never fails a sign-in: no cookie, and the sign-in succeeds (D-086).
        return
    response.set_cookie(
        key=TRUSTED_BROWSER_COOKIE_NAME,
        value=f"{user_id}.{nonce}.{signature}",
        max_age=_TRUSTED_BROWSER_COOKIE_MAX_AGE_SECONDS,
        httponly=True,
        secure=session_cookie_is_secure(settings),
        samesite="strict",
        path=f"{settings.api_v1_prefix}/auth",
    )


def request_context_from_request(
    request: Request,
    *,
    settings: Settings | None = None,
) -> auth_services.AuthRequestContext:
    del settings
    return auth_services.AuthRequestContext(
        request_id=request_id_from_request(request),
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent"),
    )


def session_cookie_is_secure(settings: Settings) -> bool:
    return settings.environment.strip().casefold() not in LOCAL_COOKIE_ENVIRONMENTS


def set_session_cookie(
    response: Response,
    *,
    raw_session_token: str,
    settings: Settings,
) -> None:
    response.set_cookie(
        key=settings.session_cookie_name,
        value=raw_session_token,
        max_age=int(SESSION_TTL.total_seconds()),
        httponly=True,
        secure=session_cookie_is_secure(settings),
        samesite="lax",
        path="/",
    )


def delete_session_cookie(response: Response, *, settings: Settings) -> None:
    response.delete_cookie(
        key=settings.session_cookie_name,
        path="/",
        secure=session_cookie_is_secure(settings),
        httponly=True,
        samesite="lax",
    )


def _session_cookie_clearing_headers(settings: Settings) -> dict[str, str]:
    """The Set-Cookie that delete_session_cookie builds, for a refusal raised as an ApiError."""
    scratch = Response()
    delete_session_cookie(scratch, settings=settings)
    return {"set-cookie": scratch.headers["set-cookie"]}


def get_optional_session_token(request: Request, settings: Settings) -> str | None:
    token = request.cookies.get(settings.session_cookie_name)
    if token is None or not token.strip():
        return None
    return token


async def get_current_auth_context(
    request: Request,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> auth_services.AuthenticatedSessionContext:
    raw_session_token = get_optional_session_token(request, settings)
    if raw_session_token is None:
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="unauthenticated",
            message="Authentication required.",
        )

    context = await auth_services.get_authenticated_user_for_session(
        db,
        raw_session_token=raw_session_token,
    )
    if context is None:
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="unauthenticated",
            message="Authentication required.",
            headers=_session_cookie_clearing_headers(settings),
        )

    if context.user.status is UserStatus.DISABLED:
        await auth_services.logout_user_session(
            db,
            raw_session_token=raw_session_token,
            request_context=request_context_from_request(request, settings=settings),
        )
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="account_disabled",
            message="Account disabled.",
            headers=_session_cookie_clearing_headers(settings),
        )

    return context


async def require_verified_user(
    context: auth_services.AuthenticatedSessionContext = Depends(get_current_auth_context),
) -> auth_services.AuthenticatedSessionContext:
    if context.user.status is not UserStatus.ACTIVE or context.user.email_verified_at is None:
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="email_verification_required",
            message="Email verification required.",
        )
    return context


async def require_admin_user(
    context: auth_services.AuthenticatedSessionContext = Depends(require_verified_user),
) -> auth_services.AuthenticatedSessionContext:
    if rbac.ADMIN_ROLE_SLUG not in context.roles:
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="admin_required",
            message="Admin access required.",
        )
    return context


def require_permission(
    permission_key: str,
) -> Callable[..., Awaitable[auth_services.AuthenticatedSessionContext]]:
    async def _require_permission(
        context: auth_services.AuthenticatedSessionContext = Depends(require_verified_user),
    ) -> auth_services.AuthenticatedSessionContext:
        if rbac.ADMIN_ROLE_SLUG in context.roles:
            return context
        if not rbac.has_permission(context.permissions, permission_key):
            raise ApiError(
                status_code=status.HTTP_403_FORBIDDEN,
                code="permission_required",
                message="Permission required.",
            )
        return context

    return _require_permission
