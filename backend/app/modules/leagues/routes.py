from __future__ import annotations

import uuid
from typing import Annotated, NoReturn

from fastapi import APIRouter, Depends, Query, Request, status

from app.core.config import Settings, get_settings
from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth.dependencies import (
    get_email_sender,
    request_context_from_request,
    require_verified_user,
)
from app.modules.auth.email import EmailSender
from app.modules.auth.models import GlobalRole
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards import services as card_services
from app.modules.cards.schemas import CardSearchResponse
from app.modules.leagues import services as league_services
from app.modules.leagues.models import NotificationStatus
from app.modules.leagues.schemas import (
    LeagueCreateRequest,
    LeagueEnvelope,
    LeagueInviteCreateRequest,
    LeagueInviteEnvelope,
    LeagueInviteTokenRequest,
    LeagueMembersResponse,
    LeagueSearchResponse,
    LeagueSettingsRequest,
    NotificationEnvelope,
    NotificationsResponse,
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


def _raise_card_api_error(exc: card_services.SelectedSetBrowseServiceError) -> NoReturn:
    raise ApiError(
        status_code=exc.status_code,
        code=exc.code,
        message=exc.message,
    ) from exc


def _invite_base_url(settings: Settings) -> str:
    return f"{settings.frontend_base_url.rstrip('/')}/league-invites"


def _notification_status_filter(raw_status: str) -> NotificationStatus | None:
    normalized = raw_status.strip().casefold()
    if normalized == "all":
        return None
    try:
        return NotificationStatus(normalized)
    except ValueError as exc:
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="validation_error",
            message="Request validation failed.",
        ) from exc


def _normalize_optional_query(query: str | None) -> str | None:
    if query is None:
        return None
    normalized = query.strip()
    return normalized or None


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


@router.get("/{league_id}/selected-set/cards", response_model=CardSearchResponse)
async def search_selected_set_cards(
    league_id: uuid.UUID,
    q: Annotated[str | None, Query(max_length=120)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: card_services.SearchDbSession = Depends(get_db_session),
) -> CardSearchResponse:
    try:
        page = await card_services.search_selected_set_cards(
            db,
            season_id=league_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            query=_normalize_optional_query(q),
            limit=limit,
            offset=offset,
        )
    except card_services.SelectedSetBrowseServiceError as exc:
        _raise_card_api_error(exc)
    return CardSearchResponse.from_page(page)


@router.post("/invites/accept", response_model=LeagueInviteEnvelope)
async def accept_league_invite(
    payload: LeagueInviteTokenRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> LeagueInviteEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await league_services.accept_league_invite(
            db,
            actor_user_id=context.user.id,
            raw_invite_token=payload.token,
            request_id=request_context.request_id,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)
    return LeagueInviteEnvelope.from_result(result)


@router.post("/invites/decline", response_model=LeagueInviteEnvelope)
async def decline_league_invite(
    payload: LeagueInviteTokenRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> LeagueInviteEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await league_services.decline_league_invite(
            db,
            actor_user_id=context.user.id,
            raw_invite_token=payload.token,
            request_id=request_context.request_id,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)
    return LeagueInviteEnvelope.from_result(result)


@router.get("/notifications", response_model=NotificationsResponse)
async def list_notifications(
    status_filter: Annotated[str, Query(alias="status", max_length=20)] = "unread",
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> NotificationsResponse:
    page = await league_services.list_notifications(
        db,
        actor_user_id=context.user.id,
        status_filter=_notification_status_filter(status_filter),
        limit=limit,
        offset=offset,
    )
    return NotificationsResponse.from_page(page)


@router.post("/notifications/{notification_id}/read", response_model=NotificationEnvelope)
async def mark_notification_read(
    notification_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> NotificationEnvelope:
    try:
        notification = await league_services.mark_notification_read(
            db,
            notification_id=notification_id,
            actor_user_id=context.user.id,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)
    return NotificationEnvelope.from_notification(notification)


@router.post("/notifications/{notification_id}/archive", response_model=NotificationEnvelope)
async def archive_notification(
    notification_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> NotificationEnvelope:
    try:
        notification = await league_services.archive_notification(
            db,
            notification_id=notification_id,
            actor_user_id=context.user.id,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)
    return NotificationEnvelope.from_notification(notification)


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


@router.get("/{league_id}/members", response_model=LeagueMembersResponse)
async def list_league_members(
    league_id: uuid.UUID,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> LeagueMembersResponse:
    try:
        page = await league_services.list_league_members(
            db,
            league_id=league_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            limit=limit,
            offset=offset,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)
    return LeagueMembersResponse.from_page(page)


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


@router.delete("/{league_id}/members/{member_user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_league_member(
    league_id: uuid.UUID,
    member_user_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> None:
    request_context = request_context_from_request(request)
    try:
        await league_services.remove_league_member(
            db,
            league_id=league_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            member_user_id=member_user_id,
            request_id=request_context.request_id,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)


@router.post(
    "/{league_id}/invites",
    response_model=LeagueInviteEnvelope,
    status_code=status.HTTP_201_CREATED,
)
async def send_league_invite(
    league_id: uuid.UUID,
    payload: LeagueInviteCreateRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
    email_sender: EmailSender = Depends(get_email_sender),
) -> LeagueInviteEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await league_services.send_league_invite(
            db,
            league_id=league_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            invitee_user_id=payload.invitee_user_id,
            invite_base_url=_invite_base_url(settings),
            request_id=request_context.request_id,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)
    if result.email_preview is not None:
        await email_sender.send_league_invite_email(result.email_preview)
    return LeagueInviteEnvelope.from_result(result)


@router.post("/{league_id}/invites/{invite_id}/resend", response_model=LeagueInviteEnvelope)
async def resend_league_invite(
    league_id: uuid.UUID,
    invite_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
    email_sender: EmailSender = Depends(get_email_sender),
) -> LeagueInviteEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await league_services.resend_league_invite(
            db,
            league_id=league_id,
            invite_id=invite_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            invite_base_url=_invite_base_url(settings),
            request_id=request_context.request_id,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)
    if result.email_preview is not None:
        await email_sender.send_league_invite_email(result.email_preview)
    return LeagueInviteEnvelope.from_result(result)


@router.post("/{league_id}/invites/{invite_id}/cancel", response_model=LeagueInviteEnvelope)
async def cancel_league_invite(
    league_id: uuid.UUID,
    invite_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: league_services.LeagueDbSession = Depends(get_db_session),
) -> LeagueInviteEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await league_services.cancel_league_invite(
            db,
            league_id=league_id,
            invite_id=invite_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            request_id=request_context.request_id,
        )
    except league_services.LeagueServiceError as exc:
        _raise_api_error(exc)
    return LeagueInviteEnvelope.from_result(result)


__all__ = ["router"]
