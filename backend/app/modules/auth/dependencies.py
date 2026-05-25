from __future__ import annotations

from fastapi import Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth import services as auth_services
from app.modules.auth.email import EmailSender, LocalEmailPreviewSender
from app.modules.auth.models import GlobalRole
from app.modules.auth.sessions import SESSION_TTL
from app.modules.users.models import UserStatus

LOCAL_COOKIE_ENVIRONMENTS = frozenset({"local", "development", "test"})


def get_email_sender(settings: Settings = Depends(get_settings)) -> EmailSender:
    if settings.environment.casefold() not in LOCAL_COOKIE_ENVIRONMENTS:
        raise ApiError(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            code="email_sender_unavailable",
            message="Email delivery is not configured.",
        )
    return LocalEmailPreviewSender()


def request_context_from_request(request: Request) -> auth_services.AuthRequestContext:
    return auth_services.AuthRequestContext(
        request_id=request.headers.get("x-request-id"),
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
            request_context=request_context_from_request(request),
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
    if GlobalRole.ADMIN not in context.global_roles:
        raise ApiError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="admin_required",
            message="Admin access required.",
        )
    return context
