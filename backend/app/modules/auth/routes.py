from __future__ import annotations

import logging
from typing import NoReturn

from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.errors import ApiError
from app.db.session import get_db_session, get_sessionmaker
from app.modules.auth import services as auth_services
from app.modules.auth.dependencies import (
    AuthRateLimiter,
    delete_session_cookie,
    enforce_auth_rate_limit,
    enforce_login_identifier_rate_limit,
    enforce_password_change_rate_limit,
    get_auth_rate_limiter,
    get_current_auth_context,
    get_email_sender,
    get_optional_session_token,
    password_reset_email_allowed,
    request_context_from_request,
    require_verified_user,
    set_session_cookie,
    set_trusted_browser_cookie,
)
from app.modules.auth.email import EmailDeliveryError, EmailPreview, EmailSender
from app.modules.auth.schemas import (
    AuthUserEnvelope,
    AuthUserResponse,
    LoginRequest,
    MessageResponse,
    PasswordChangeRequest,
    PasswordResetConfirmRequest,
    PasswordResetRequest,
    RegisterRequest,
    RegisterResponse,
    VerifyEmailRequest,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["auth"])


def _user_envelope(
    result: auth_services.AuthenticatedUserContext,
) -> AuthUserEnvelope:
    return AuthUserEnvelope(
        user=AuthUserResponse.from_user(
            user=result.user,
            roles=result.roles,
            permissions=result.permissions,
            global_roles=result.global_roles,
        )
    )


def _raise_api_error(exc: auth_services.AuthServiceError) -> NoReturn:
    raise ApiError(
        status_code=exc.status_code,
        code=exc.code,
        message=exc.message,
        details=exc.details,
    ) from exc


async def _send_password_reset_email(
    email_sender: EmailSender,
    preview: EmailPreview,
    request_context: auth_services.AuthRequestContext,
) -> None:
    try:
        await email_sender.send_account_action_email(preview)
    except EmailDeliveryError:
        # The reply has gone out, so the request's session is gone; audit through a new one.
        logger.warning("Password reset email delivery failed.")
        async with get_sessionmaker()() as db:
            await auth_services.record_password_reset_email_failure(
                db, request_context=request_context
            )


@router.post(
    "/register",
    response_model=RegisterResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(enforce_auth_rate_limit)],
)
async def register(
    payload: RegisterRequest,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> RegisterResponse:
    try:
        result = await auth_services.register_user(
            db,
            username=payload.username,
            password=payload.password,
            invite_token=payload.invite_token,
            verification_base_url=settings.frontend_base_url,
            request_context=request_context_from_request(request, settings=settings),
        )
    except auth_services.AuthServiceError as exc:
        _raise_api_error(exc)

    return RegisterResponse(
        user=AuthUserResponse.from_user(
            user=result.user,
            roles=result.roles,
            permissions=result.permissions,
            global_roles=result.global_roles,
        )
    )


@router.post(
    "/verify-email",
    response_model=AuthUserEnvelope,
    dependencies=[Depends(enforce_auth_rate_limit)],
)
async def verify_email(
    payload: VerifyEmailRequest,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> AuthUserEnvelope:
    try:
        result = await auth_services.verify_email(
            db,
            raw_token=payload.token,
            request_context=request_context_from_request(request, settings=settings),
        )
    except auth_services.AuthServiceError as exc:
        _raise_api_error(exc)

    return _user_envelope(result)


@router.post(
    "/password-reset/request",
    response_model=MessageResponse,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(enforce_auth_rate_limit)],
)
async def request_password_reset(
    payload: PasswordResetRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
    email_sender: EmailSender = Depends(get_email_sender),
    limiter: AuthRateLimiter = Depends(get_auth_rate_limiter),
) -> MessageResponse:
    reply = MessageResponse(message="If an account exists, reset instructions were sent.")
    # Over the per-email limit the reply is the same, but no link is made, revoked or sent.
    if not await password_reset_email_allowed(payload.email, settings=settings, limiter=limiter):
        return reply
    request_context = request_context_from_request(request, settings=settings)
    try:
        preview = await auth_services.request_password_reset(
            db,
            email=payload.email,
            reset_base_url=settings.frontend_base_url,
            request_context=request_context,
        )
    except auth_services.AuthServiceError as exc:
        _raise_api_error(exc)

    # Sending after the reply keeps a real account's reply as fast as an unknown email's.
    if preview is not None:
        background_tasks.add_task(_send_password_reset_email, email_sender, preview, request_context)
    return reply


@router.post(
    "/password-reset/confirm",
    response_model=MessageResponse,
    dependencies=[Depends(enforce_auth_rate_limit)],
)
async def confirm_password_reset(
    payload: PasswordResetConfirmRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> MessageResponse:
    try:
        user_id, password_hash = await auth_services.reset_password_with_token(
            db,
            raw_token=payload.token,
            password=payload.password,
            request_context=request_context_from_request(request, settings=settings),
        )
    except auth_services.AuthServiceError as exc:
        _raise_api_error(exc)

    # The new password ended every trusted-browser cookie (#423); this browser gets a fresh one.
    set_trusted_browser_cookie(
        response, user_id=user_id, password_hash=password_hash, settings=settings
    )
    return MessageResponse(message="Password reset.")


@router.post(
    "/password-change",
    response_model=MessageResponse,
    dependencies=[Depends(enforce_auth_rate_limit)],
)
async def change_password(
    payload: PasswordChangeRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
    context: auth_services.AuthenticatedSessionContext = Depends(require_verified_user),
    limiter: AuthRateLimiter = Depends(get_auth_rate_limiter),
) -> MessageResponse:
    await enforce_password_change_rate_limit(
        context.user.id, db=db, settings=settings, limiter=limiter
    )
    try:
        password_hash = await auth_services.change_password(
            db,
            user_id=context.user.id,
            current_password=payload.current_password,
            new_password=payload.new_password,
            request_context=request_context_from_request(request, settings=settings),
        )
    except auth_services.AuthServiceError as exc:
        _raise_api_error(exc)

    # The new password ended every trusted-browser cookie (#423); this browser gets a fresh one.
    set_trusted_browser_cookie(
        response, user_id=context.user.id, password_hash=password_hash, settings=settings
    )
    return MessageResponse(message="Password changed.")


@router.post(
    "/login",
    response_model=AuthUserEnvelope,
    dependencies=[Depends(enforce_auth_rate_limit)],
)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
    limiter: AuthRateLimiter = Depends(get_auth_rate_limiter),
) -> AuthUserEnvelope:
    await enforce_login_identifier_rate_limit(
        payload.identifier, request=request, db=db, settings=settings, limiter=limiter
    )
    try:
        result = await auth_services.login_user(
            db,
            identifier=payload.identifier,
            password=payload.password,
            request_context=request_context_from_request(request, settings=settings),
        )
    except auth_services.AuthServiceError as exc:
        _raise_api_error(exc)

    set_session_cookie(
        response,
        raw_session_token=result.raw_session_token,
        settings=settings,
    )
    set_trusted_browser_cookie(
        response,
        user_id=result.user.id,
        password_hash=result.user.password_hash,
        settings=settings,
    )
    return _user_envelope(result)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> None:
    raw_session_token = get_optional_session_token(request, settings)
    if raw_session_token is not None:
        await auth_services.logout_user_session(
            db,
            raw_session_token=raw_session_token,
            request_context=request_context_from_request(request, settings=settings),
        )
    delete_session_cookie(response, settings=settings)


@router.get("/me", response_model=AuthUserEnvelope)
async def me(
    context: auth_services.AuthenticatedSessionContext = Depends(get_current_auth_context),
) -> AuthUserEnvelope:
    return _user_envelope(context)
