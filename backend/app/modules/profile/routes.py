from __future__ import annotations

import uuid
from typing import NoReturn

from fastapi import APIRouter, Depends, Request, status
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth.dependencies import (
    request_context_from_request,
    require_permission,
    require_verified_user,
)
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.profile import services as profile_services
from app.modules.profile.schemas import (
    ProfileDeckRecordResponse,
    ProfileEnvelope,
    ProfileSeasonDecksEnvelope,
    ProfileSeasonDetailEnvelope,
    ProfileSeasonDetailResponse,
    ProfileUpdateRequest,
    ProfileVaultEnvelope,
    ProfileVaultSaveRequest,
)

router = APIRouter(prefix="/profile", tags=["profile"])


def _raise_api_error(exc: profile_services.ProfileServiceError) -> NoReturn:
    raise ApiError(
        status_code=exc.status_code,
        code=exc.code,
        message=exc.message,
        details=exc.details,
    ) from exc


async def _read_avatar_body(request: Request) -> bytes:
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > profile_services.PROFILE_AVATAR_MAX_BYTES:
            raise ApiError(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                code="avatar_too_large",
                message="Profile image must be 5 MB or smaller.",
            )
        chunks.append(chunk)
    return b"".join(chunks)


@router.get("/me", response_model=ProfileEnvelope)
async def get_profile(
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> ProfileEnvelope:
    try:
        view = await profile_services.get_profile(
            db,
            user_id=context.user.id,
            actor_global_roles=context.global_roles,
            settings=settings,
        )
    except profile_services.ProfileServiceError as exc:
        _raise_api_error(exc)
    return ProfileEnvelope.from_view(view)


# The Season tab (#707): /me's check, and only a season the player is an active member of (D-268).
@router.get("/me/seasons/{season_id}", response_model=ProfileSeasonDetailEnvelope)
async def get_profile_season(
    season_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: AsyncSession = Depends(get_db_session),
) -> ProfileSeasonDetailEnvelope:
    try:
        detail = await profile_services.get_profile_season(
            db,
            user_id=context.user.id,
            season_id=season_id,
        )
    except profile_services.ProfileServiceError as exc:
        _raise_api_error(exc)
    return ProfileSeasonDetailEnvelope(season=ProfileSeasonDetailResponse.from_detail(detail))


# The Decks tab (#707): season deck records need the season deck read, as they do elsewhere (D-268).
@router.get("/me/season-decks", response_model=ProfileSeasonDecksEnvelope)
async def get_profile_season_decks(
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.read")),
    db: AsyncSession = Depends(get_db_session),
) -> ProfileSeasonDecksEnvelope:
    decks = await profile_services.get_profile_season_decks(db, user_id=context.user.id)
    return ProfileSeasonDecksEnvelope(
        decks=[ProfileDeckRecordResponse.from_record(deck) for deck in decks]
    )


@router.get("/me/vault", response_model=ProfileVaultEnvelope)
async def get_profile_vault(
    context: AuthenticatedSessionContext = Depends(require_permission("profile_vault.read")),
    db: AsyncSession = Depends(get_db_session),
) -> ProfileVaultEnvelope:
    try:
        result = await profile_services.get_profile_vault(
            db,
            user_id=context.user.id,
        )
    except profile_services.ProfileServiceError as exc:
        _raise_api_error(exc)
    return ProfileVaultEnvelope.from_result(result)


@router.put("/me/vault", response_model=ProfileVaultEnvelope)
async def save_profile_vault(
    payload: ProfileVaultSaveRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("profile_vault.write")),
    db: AsyncSession = Depends(get_db_session),
) -> ProfileVaultEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await profile_services.save_profile_vault(
            db,
            user_id=context.user.id,
            items=[item.to_service_item() for item in payload.items],
            vault_version=payload.vault_version,
            request_id=request_context.request_id,
        )
    except profile_services.ProfileServiceError as exc:
        _raise_api_error(exc)
    return ProfileVaultEnvelope.from_result(result)


@router.patch("/me", response_model=ProfileEnvelope)
async def update_profile(
    payload: ProfileUpdateRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> ProfileEnvelope:
    request_context = request_context_from_request(request)
    try:
        view = await profile_services.update_profile(
            db,
            user_id=context.user.id,
            settings=settings,
            username=payload.username,
            selected_title_id=payload.selected_title_id,
            update_username="username" in payload.model_fields_set,
            update_selected_title="selected_title_id" in payload.model_fields_set,
            timezone=payload.timezone,
            update_timezone="timezone" in payload.model_fields_set,
            price_currency=payload.price_currency,
            request_id=request_context.request_id,
            actor_global_roles=context.global_roles,
        )
    except profile_services.ProfileServiceError as exc:
        _raise_api_error(exc)
    return ProfileEnvelope.from_view(view)


@router.put("/me/avatar", response_model=ProfileEnvelope)
async def upload_avatar(
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> ProfileEnvelope:
    request_context = request_context_from_request(request)
    try:
        view = await profile_services.upload_avatar(
            db,
            user_id=context.user.id,
            settings=settings,
            data=await _read_avatar_body(request),
            declared_content_type=request.headers.get("content-type"),
            request_id=request_context.request_id,
            actor_global_roles=context.global_roles,
        )
    except profile_services.ProfileServiceError as exc:
        _raise_api_error(exc)
    return ProfileEnvelope.from_view(view)


@router.delete("/me/avatar", response_model=ProfileEnvelope)
async def remove_avatar(
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> ProfileEnvelope:
    request_context = request_context_from_request(request)
    try:
        view = await profile_services.remove_avatar(
            db,
            user_id=context.user.id,
            settings=settings,
            request_id=request_context.request_id,
            actor_global_roles=context.global_roles,
        )
    except profile_services.ProfileServiceError as exc:
        _raise_api_error(exc)
    return ProfileEnvelope.from_view(view)


@router.get("/me/avatar")
async def get_avatar(
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    try:
        path, content_type = await profile_services.get_avatar_file(
            db,
            user_id=context.user.id,
            settings=settings,
        )
    except profile_services.ProfileServiceError as exc:
        _raise_api_error(exc)
    return FileResponse(path, media_type=content_type, headers={"Cache-Control": "no-store"})


__all__ = ["router"]
