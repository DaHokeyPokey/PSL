from __future__ import annotations

import time
from collections.abc import Awaitable, Callable
from threading import Lock

from fastapi import Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.errors import ApiError, request_id_from_request
from app.core.security import hash_correlation_value
from app.db.session import get_db_session
from app.modules.auth import rbac
from app.modules.auth import services as auth_services
from app.modules.auth.email import EmailSender, LocalEmailPreviewSender, ResendEmailSender
from app.modules.auth.sessions import SESSION_TTL
from app.modules.users.models import UserStatus

LOCAL_COOKIE_ENVIRONMENTS = frozenset({"local", "development", "test"})
AUTH_RATE_LIMIT_MAX_ATTEMPTS = 10
AUTH_RATE_LIMIT_WINDOW_SECONDS = 60.0
AUTH_RATE_LIMIT_MAX_KEYS = 2048
_AUTH_RATE_LIMIT_ATTEMPTS: dict[tuple[str, str], list[float]] = {}
_AUTH_RATE_LIMIT_LOCK = Lock()
_AUTH_RATE_LIMIT_SCOPES = {
    "/auth/login": "auth.login",
    "/auth/register": "auth.register",
    "/auth/verify-email": "auth.email_verification",
    "/auth/password-reset/request": "auth.password_reset_request",
    "/auth/password-reset/confirm": "auth.password_reset_confirm",
    "/auth/password-change": "auth.password_change",
}


def get_email_sender(settings: Settings = Depends(get_settings)) -> EmailSender:
    provider = settings.email_provider.strip().casefold()
    if provider == "local" and settings.environment.casefold() in LOCAL_COOKIE_ENVIRONMENTS:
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


def _auth_rate_limit_key(request: Request, *, scope: str) -> tuple[str, str]:
    client_ip = request.client.host if request.client else None
    client_hash = hash_correlation_value(
        client_ip,
        purpose=f"{scope}-rate-limit-ip",
    )
    return (scope, client_hash or "unknown-client")


def _prune_stale_auth_rate_limit_attempts(*, cutoff: float) -> None:
    for key, attempts in list(_AUTH_RATE_LIMIT_ATTEMPTS.items()):
        fresh_attempts = [attempt for attempt in attempts if attempt >= cutoff]
        if fresh_attempts:
            _AUTH_RATE_LIMIT_ATTEMPTS[key] = fresh_attempts
        else:
            del _AUTH_RATE_LIMIT_ATTEMPTS[key]


def _enforce_auth_rate_limit(request: Request, settings: Settings | None = None) -> None:
    scope = _rate_limit_scope(request.url.path)
    if scope is None:
        return

    settings = settings or get_settings()
    now = time.monotonic()
    cutoff = now - settings.auth_rate_limit_window_seconds
    key = _auth_rate_limit_key(request, scope=scope)

    with _AUTH_RATE_LIMIT_LOCK:
        if len(_AUTH_RATE_LIMIT_ATTEMPTS) >= settings.auth_rate_limit_max_keys:
            _prune_stale_auth_rate_limit_attempts(cutoff=cutoff)
            if (
                key not in _AUTH_RATE_LIMIT_ATTEMPTS
                and len(_AUTH_RATE_LIMIT_ATTEMPTS) >= settings.auth_rate_limit_max_keys
            ):
                raise ApiError(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    code="rate_limit_exceeded",
                    message="Too many requests. Please try again later.",
                )

        attempts = [
            attempt
            for attempt in _AUTH_RATE_LIMIT_ATTEMPTS.get(key, [])
            if attempt >= cutoff
        ]

        if len(attempts) < settings.auth_rate_limit_max_attempts:
            attempts.append(now)
            _AUTH_RATE_LIMIT_ATTEMPTS[key] = attempts
            return

        _AUTH_RATE_LIMIT_ATTEMPTS[key] = attempts

    raise ApiError(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        code="rate_limit_exceeded",
        message="Too many requests. Please try again later.",
    )


def request_context_from_request(
    request: Request,
    *,
    settings: Settings | None = None,
) -> auth_services.AuthRequestContext:
    _enforce_auth_rate_limit(request, settings=settings)
    return auth_services.AuthRequestContext(
        request_id=request_id_from_request(request),
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent"),
    )


def session_cookie_is_secure(settings: Settings) -> bool:
    return settings.environment.casefold() not in LOCAL_COOKIE_ENVIRONMENTS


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


def get_optional_session_token(request: Request, settings: Settings) -> str | None:
    token = request.cookies.get(settings.session_cookie_name)
    if token is None or not token.strip():
        return None
    return token


async def get_current_auth_context(
    request: Request,
    response: Response,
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
        delete_session_cookie(response, settings=settings)
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="unauthenticated",
            message="Authentication required.",
        )

    if context.user.status is UserStatus.DISABLED:
        await auth_services.logout_user_session(
            db,
            raw_session_token=raw_session_token,
            request_context=request_context_from_request(request, settings=settings),
        )
        delete_session_cookie(response, settings=settings)
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="account_disabled",
            message="Account disabled.",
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
