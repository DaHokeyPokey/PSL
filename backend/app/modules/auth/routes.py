from __future__ import annotations

from typing import NoReturn

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth import services as auth_services
from app.modules.auth.dependencies import (
    AuthRateLimiter,
    delete_session_cookie,
    enforce_auth_rate_limit,
    enforce_login_identifier_rate_limit,
    get_auth_rate_limiter,
    get_current_auth_context,
    get_email_sender,
    get_optional_session_token,
    request_context_from_request,
    require_verified_user,
    set_session_cookie,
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


async def _send_account_email(email_sender: EmailSender, preview: EmailPreview) -> None:
    try:
        await email_sender.send_account_action_email(preview)
    except EmailDeliveryError as exc:
        raise ApiError(
            status_code=status.HTTP_502_BAD_GATEWAY,
            code="email_send_failed",
            message="Email delivery failed.",
        ) from exc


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
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
    email_sender: EmailSender = Depends(get_email_sender),
) -> MessageResponse:
    try:
        preview = await auth_services.request_password_reset(
            db,
            email=payload.email,
            reset_base_url=settings.frontend_base_url,
            request_context=request_context_from_request(request, settings=settings),
            commit=False,
        )
    except auth_services.AuthServiceError as exc:
        _raise_api_error(exc)

    try:
        if preview is not None:
            await _send_account_email(email_sender, preview)
    except ApiError:
        await db.rollback()
        return MessageResponse(message="If an account exists, reset instructions were sent.")
    await db.commit()

    return MessageResponse(message="If an account exists, reset instructions were sent.")


@router.post(
    "/password-reset/confirm",
    response_model=MessageResponse,
    dependencies=[Depends(enforce_auth_rate_limit)],
)
async def confirm_password_reset(
    payload: PasswordResetConfirmRequest,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> MessageResponse:
    try:
        await auth_services.reset_password_with_token(
            db,
            raw_token=payload.token,
            password=payload.password,
            request_context=request_context_from_request(request, settings=settings),
        )
    except auth_services.AuthServiceError as exc:
        _raise_api_error(exc)

    return MessageResponse(message="Password reset.")


@router.post(
    "/password-change",
    response_model=MessageResponse,
    dependencies=[Depends(enforce_auth_rate_limit)],
)
async def change_password(
    payload: PasswordChangeRequest,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
    context: auth_services.AuthenticatedSessionContext = Depends(require_verified_user),
) -> MessageResponse:
    try:
        await auth_services.change_password(
            db,
            user_id=context.user.id,
            current_password=payload.current_password,
            new_password=payload.new_password,
            request_context=request_context_from_request(request, settings=settings),
        )
    except auth_services.AuthServiceError as exc:
        _raise_api_error(exc)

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
        payload.identifier, settings=settings, limiter=limiter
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
