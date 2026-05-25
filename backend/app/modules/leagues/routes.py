from __future__ import annotations

import uuid
from typing import Annotated, NoReturn

from fastapi import APIRouter, Depends, Query, Request, status

from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth.dependencies import request_context_from_request, require_verified_user
from app.modules.auth.models import GlobalRole
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.leagues import services as league_services
from app.modules.leagues.schemas import (
    LeagueCreateRequest,
    LeagueEnvelope,
    LeagueSearchResponse,
    LeagueSettingsRequest,
)

router = APIRouter(prefix="/leagues", tags=["leagues"])


def _normalize_query(query: str) -> str:
    normalized = query.strip()
    if not normalized:
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="validation_error",
            message="Request validation failed.",
        )
    return normalized


def _raise_api_error(exc: league_services.LeagueServiceError) -> NoReturn:
    raise ApiError(
        status_code=exc.status_code,
        code=exc.code,
        message=exc.message,
    ) from exc


@router.post("", response_model=LeagueEnvelope, status_code=status.HTTP_201_CREATED)
async def create_league(
    payload: LeagueCreateRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> LeagueEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await league_services.create_league(
            db,
            actor_user_id=context.user.id,
            name=payload.name,
            description=payload.description,
            selected_set_id=payload.selected_set_id,
            season_start_date=payload.season_start_date,
            season_end_date=payload.season_end_date,
            playoff_start_date=payload.playoff_start_date,
            playoff_end_date=payload.playoff_end_date,
            playoff_slots=payload.playoff_slots,
            league_size_limit=payload.league_size_limit,
            deck_minimum_size=payload.deck_minimum_size,
            max_copies_per_card=payload.max_copies_per_card,
            visibility=payload.visibility,
            week_start_day=payload.week_start_day,
            request_id=request_context.request_id,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)
    return LeagueEnvelope.from_result(result.detail)


@router.get("/search", response_model=LeagueSearchResponse)
async def search_leagues(
    q: Annotated[str, Query(min_length=1, max_length=120)],
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> LeagueSearchResponse:
    page = await league_services.search_leagues(
        db,
        actor_user_id=context.user.id,
        query=_normalize_query(q),
        limit=limit,
        offset=offset,
    )
    return LeagueSearchResponse.from_page(page)


@router.get("/{league_id}", response_model=LeagueEnvelope)
async def get_league(
    league_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> LeagueEnvelope:
    try:
        result = await league_services.get_league_detail(
            db,
            league_id=league_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)
    return LeagueEnvelope.from_result(result)


@router.put("/{league_id}/settings", response_model=LeagueEnvelope)
async def update_league_settings(
    league_id: uuid.UUID,
    payload: LeagueSettingsRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> LeagueEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await league_services.update_league_settings(
            db,
            league_id=league_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            selected_set_id=payload.selected_set_id,
            season_start_date=payload.season_start_date,
            week_start_day=payload.week_start_day,
            season_end_date=payload.season_end_date,
            playoff_start_date=payload.playoff_start_date,
            playoff_end_date=payload.playoff_end_date,
            playoff_slots=payload.playoff_slots,
            league_size_limit=payload.league_size_limit,
            deck_minimum_size=payload.deck_minimum_size,
            max_copies_per_card=payload.max_copies_per_card,
            visibility=payload.visibility,
            request_id=request_context.request_id,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)
    return LeagueEnvelope.from_result(result)


__all__ = ["router"]
