from __future__ import annotations

from typing import NoReturn

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth import services as auth_services
from app.modules.auth.dependencies import (
    delete_session_cookie,
    get_current_auth_context,
    get_email_sender,
    get_optional_session_token,
    request_context_from_request,
    set_session_cookie,
)
from app.modules.auth.email import EmailSender
from app.modules.auth.schemas import (
    AuthUserEnvelope,
    AuthUserResponse,
    LoginRequest,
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


@router.post(
    "/register",
    response_model=RegisterResponse,
    status_code=status.HTTP_201_CREATED,
)
async def register(
    payload: RegisterRequest,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
    email_sender: EmailSender = Depends(get_email_sender),
) -> RegisterResponse:
    try:
        result = await auth_services.register_user(
            db,
            email=payload.email,
            username=payload.username,
            display_name=payload.display_name,
            password=payload.password,
            verification_base_url=settings.frontend_base_url,
            request_context=request_context_from_request(request),
        )
    except auth_services.AuthServiceError as exc:
        _raise_api_error(exc)

    await email_sender.send_account_action_email(result.email_preview)
    return RegisterResponse(
        user=AuthUserResponse.from_user(
            user=result.user,
            roles=result.roles,
            permissions=result.permissions,
            global_roles=result.global_roles,
        )
    )


@router.post("/verify-email", response_model=AuthUserEnvelope)
async def verify_email(
    payload: VerifyEmailRequest,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
) -> AuthUserEnvelope:
    try:
        result = await auth_services.verify_email(
            db,
            raw_token=payload.token,
            request_context=request_context_from_request(request),
        )
    except auth_services.AuthServiceError as exc:
        _raise_api_error(exc)

    return _user_envelope(result)


@router.post("/login", response_model=AuthUserEnvelope)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> AuthUserEnvelope:
    try:
        result = await auth_services.login_user(
            db,
            identifier=payload.identifier,
            password=payload.password,
            request_context=request_context_from_request(request),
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
            request_context=request_context_from_request(request),
        )
    delete_session_cookie(response, settings=settings)


@router.get("/me", response_model=AuthUserEnvelope)
async def me(
    context: auth_services.AuthenticatedSessionContext = Depends(get_current_auth_context),
) -> AuthUserEnvelope:
    return _user_envelope(context)
