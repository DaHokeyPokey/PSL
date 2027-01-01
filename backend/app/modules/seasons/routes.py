from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, NoReturn

from fastapi import APIRouter, Depends, Query, Request, status
from fastapi.responses import FileResponse

from app.core.config import Settings, get_settings
from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth.dependencies import (
    get_email_sender,
    request_context_from_request,
    require_permission,
    require_verified_user,
)
from app.modules.auth.email import EmailDeliveryError, EmailSender, SeasonInviteEmailPreview
from app.modules.auth.models import GlobalRole
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards import services as card_services
from app.modules.cards.schemas import CardSearchResponse
from app.modules.decks import services as deck_services
from app.modules.decks.schemas import (
    CreateSeasonDeckRequest,
    DeckOwnershipCheckRequest,
    DeckOwnershipCheckResponse,
    ProfileDeckEnvelope,
    ReorderSeasonDecksRequest,
    SaveSeasonDeckCardsRequest,
    SeasonCardUsageEnvelope,
    SeasonDeckDetailEnvelope,
    SeasonDeckEnvelope,
    SeasonDeckListEnvelope,
    UpdateDeckRequest,
)
from app.modules.seasons import playoffs as playoff_services
from app.modules.seasons import results as result_services
from app.modules.seasons import schedules as schedule_services
from app.modules.seasons import services as season_services
from app.modules.seasons import snapshots as snapshot_services
from app.modules.seasons.models import NotificationStatus
from app.modules.seasons.schemas import (
    ENTRY_VERSION_DESCRIPTION,
    CommissionerDashboardResponse,
    CommissionerSeasonFocusResponse,
    MatchResultEnvelope,
    MatchResultReadEnvelope,
    NotificationEnvelope,
    NotificationsResponse,
    PlayoffBracketEnvelope,
    PlayoffGenerateRequest,
    PlayoffPublishRequest,
    PlayoffSeedAdjustmentRequest,
    RegularSeasonSnapshotEnvelope,
    ResultConfirmRequest,
    ResultDisputeRequest,
    ResultEditRequest,
    ResultForfeitRequest,
    ResultResolutionRequest,
    ResultSubmissionRequest,
    ScheduleAgreedMatchTimeRequest,
    ScheduleDraftGenerationRequest,
    ScheduleDraftReplaceRequest,
    ScheduleEnvelope,
    ScheduleMainTableRequest,
    ScheduleMatchEnvelope,
    SchedulePublishedMatchEditRequest,
    ScheduleValidationEnvelope,
    SeasonCatchUpResponse,
    SeasonCreateDefaultsResponse,
    SeasonCreateRequest,
    SeasonDraftListResponse,
    SeasonEnvelope,
    SeasonInviteCandidateSearchResponse,
    SeasonInviteCreateRequest,
    SeasonInviteEnvelope,
    SeasonInviteLookupEnvelope,
    SeasonInviteTokenRequest,
    SeasonListResponse,
    SeasonParticipantsResponse,
    SeasonRulesCopySourceResponse,
    SeasonRulesCopySourcesResponse,
    SeasonRulesResponse,
    SeasonRulesUpdateRequest,
    SeasonRulesVersionDetailResponse,
    SeasonRulesVersionResponse,
    SeasonRulesVersionsResponse,
    SeasonUpdateRequest,
    StandingsResponse,
)
from app.modules.seasons.shared import MAX_WEEK_NUMBER

router = APIRouter(prefix="/seasons", tags=["seasons"])


def _normalize_optional_query(query: str | None) -> str | None:
    if query is None:
        return None
    normalized = query.strip()
    return normalized or None


def _raise_api_error(exc: season_services.SeasonServiceError) -> NoReturn:
    raise ApiError(status_code=exc.status_code, code=exc.code, message=exc.message) from exc


async def _send_season_invite_email(
    email_sender: EmailSender,
    preview: SeasonInviteEmailPreview,
) -> None:
    try:
        await email_sender.send_season_invite_email(preview)
    except EmailDeliveryError as exc:
        raise ApiError(
            status_code=status.HTTP_502_BAD_GATEWAY,
            code="email_send_failed",
            message="Email delivery failed.",
        ) from exc


def _raise_card_api_error(exc: card_services.SelectedSetBrowseServiceError) -> NoReturn:
    raise ApiError(status_code=exc.status_code, code=exc.code, message=exc.message) from exc


def _raise_schedule_api_error(exc: schedule_services.ScheduleServiceError) -> NoReturn:
    raise ApiError(status_code=exc.status_code, code=exc.code, message=exc.message) from exc


def _raise_result_api_error(exc: result_services.ResultServiceError) -> NoReturn:
    raise ApiError(status_code=exc.status_code, code=exc.code, message=exc.message) from exc


def _raise_snapshot_api_error(exc: snapshot_services.SnapshotServiceError) -> NoReturn:
    raise ApiError(status_code=exc.status_code, code=exc.code, message=exc.message) from exc


def _raise_playoff_api_error(exc: playoff_services.PlayoffServiceError) -> NoReturn:
    raise ApiError(status_code=exc.status_code, code=exc.code, message=exc.message) from exc


def _raise_deck_api_error(exc: deck_services.SeasonDeckServiceError) -> NoReturn:
    raise ApiError(status_code=exc.status_code, code=exc.code, message=exc.message) from exc


def _invite_base_url(settings: Settings) -> str:
    return f"{settings.frontend_base_url.rstrip('/')}/season-invites"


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


@router.post("", response_model=SeasonEnvelope, status_code=status.HTTP_201_CREATED)
async def create_season(
    payload: SeasonCreateRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_settings.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await season_services.create_season(
            db,
            actor_user_id=context.user.id,
            name=payload.name,
            selected_set_id=payload.selected_set_id,
            secondary_selected_set_id=payload.secondary_selected_set_id,
            additional_selected_set_ids=payload.additional_selected_set_ids,
            season_start_date=payload.season_start_date,
            season_end_date=payload.season_end_date,
            playoff_start_date=payload.playoff_start_date,
            playoff_end_date=payload.playoff_end_date,
            playoff_slots=payload.playoff_slots,
            participant_limit=payload.participant_limit,
            include_commissioner_as_member=payload.include_commissioner_as_member,
            deck_minimum_size=payload.deck_minimum_size,
            initial_pack_count=payload.initial_pack_count,
            season_pack_count=payload.season_pack_count,
            secondary_season_pack_count=payload.secondary_season_pack_count,
            max_copies_per_card=payload.max_copies_per_card,
            week_start_day=payload.week_start_day,
            business_timezone=payload.business_timezone,
            rules_text=payload.rules_text,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonEnvelope.from_result(result.detail)


@router.get("/defaults/create", response_model=SeasonCreateDefaultsResponse)
async def get_create_season_defaults(
    context: AuthenticatedSessionContext = Depends(require_permission("season_settings.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonCreateDefaultsResponse:
    del context
    try:
        result = await season_services.get_create_season_defaults(db)
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonCreateDefaultsResponse.from_result(result)


@router.get("/commissioner-focus", response_model=CommissionerSeasonFocusResponse)
async def get_commissioner_season_focus(
    context: AuthenticatedSessionContext = Depends(require_permission("season_overview.read")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> CommissionerSeasonFocusResponse:
    try:
        result = await season_services.get_commissioner_season_focus(
            db,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            actor_permissions=context.permissions,
            actor_user_id=context.user.id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return CommissionerSeasonFocusResponse.from_result(result)


@router.get("/commissioner/dashboard", response_model=CommissionerDashboardResponse)
async def get_commissioner_dashboard(
    context: AuthenticatedSessionContext = Depends(require_permission("season_overview.read")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> CommissionerDashboardResponse:
    try:
        result = await season_services.get_commissioner_dashboard(
            db,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            actor_permissions=context.permissions,
            actor_user_id=context.user.id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return CommissionerDashboardResponse.from_result(result)


@router.get("/commissioner/upcoming", response_model=SeasonListResponse)
async def list_commissioner_upcoming_seasons(
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    context: AuthenticatedSessionContext = Depends(require_permission("season_overview.read")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonListResponse:
    try:
        page = await season_services.list_commissioner_upcoming_seasons(
            db,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            actor_permissions=context.permissions,
            actor_user_id=context.user.id,
            limit=limit,
            offset=offset,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonListResponse.from_page(page)


@router.get("/drafts", response_model=SeasonDraftListResponse)
async def list_commissioner_draft_seasons(
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    context: AuthenticatedSessionContext = Depends(require_permission("season_settings.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonDraftListResponse:
    try:
        page = await season_services.list_commissioner_draft_seasons(
            db,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            actor_user_id=context.user.id,
            limit=limit,
            offset=offset,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonDraftListResponse.from_page(page)


@router.delete("/{season_id}/draft", status_code=status.HTTP_204_NO_CONTENT)
async def delete_draft_season(
    season_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_settings.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> None:
    request_context = request_context_from_request(request)
    try:
        await season_services.delete_draft_season(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)


@router.get("/{season_id}/selected-set/cards", response_model=CardSearchResponse)
async def search_selected_set_cards(
    season_id: uuid.UUID,
    q: Annotated[str | None, Query(max_length=120)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: card_services.SearchDbSession = Depends(get_db_session),
) -> CardSearchResponse:
    try:
        page = await card_services.search_selected_set_cards(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            query=_normalize_optional_query(q),
            limit=limit,
            offset=offset,
        )
    except card_services.SelectedSetBrowseServiceError as exc:
        _raise_card_api_error(exc)
    return CardSearchResponse.from_page(page)


@router.post("/invites/lookup", response_model=SeasonInviteLookupEnvelope)
async def lookup_season_invite(
    payload: SeasonInviteTokenRequest,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonInviteLookupEnvelope:
    # The token stays in the body, as for accept and decline. Read-only (#751, #754).
    try:
        result = await season_services.lookup_season_invite(
            db,
            actor_user_id=context.user.id,
            raw_invite_token=payload.token,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonInviteLookupEnvelope.from_result(result)


@router.post("/invites/accept", response_model=SeasonInviteEnvelope)
async def accept_season_invite(
    payload: SeasonInviteTokenRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonInviteEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await season_services.accept_season_invite(
            db,
            actor_user_id=context.user.id,
            raw_invite_token=payload.token,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonInviteEnvelope.from_result(result)


@router.post("/invites/decline", response_model=SeasonInviteEnvelope)
async def decline_season_invite(
    payload: SeasonInviteTokenRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonInviteEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await season_services.decline_season_invite(
            db,
            actor_user_id=context.user.id,
            raw_invite_token=payload.token,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonInviteEnvelope.from_result(result)


@router.post("/invites/{invite_id}/accept", response_model=SeasonInviteEnvelope)
async def accept_current_user_season_invite(
    invite_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonInviteEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await season_services.accept_current_user_season_invite(
            db,
            actor_user_id=context.user.id,
            invite_id=invite_id,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonInviteEnvelope.from_result(result)


@router.post("/invites/{invite_id}/decline", response_model=SeasonInviteEnvelope)
async def decline_current_user_season_invite(
    invite_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonInviteEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await season_services.decline_current_user_season_invite(
            db,
            actor_user_id=context.user.id,
            invite_id=invite_id,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonInviteEnvelope.from_result(result)


@router.get("/notifications", response_model=NotificationsResponse)
async def list_notifications(
    status_filter: Annotated[str, Query(alias="status", max_length=20)] = "unread",
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> NotificationsResponse:
    page = await season_services.list_notifications(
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
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> NotificationEnvelope:
    try:
        notification = await season_services.mark_notification_read(
            db,
            notification_id=notification_id,
            actor_user_id=context.user.id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return NotificationEnvelope.from_notification(notification)


@router.post("/notifications/{notification_id}/archive", response_model=NotificationEnvelope)
async def archive_notification(
    notification_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> NotificationEnvelope:
    try:
        notification = await season_services.archive_notification(
            db,
            notification_id=notification_id,
            actor_user_id=context.user.id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return NotificationEnvelope.from_notification(notification)


# Registered before the /{season_id} routes so "rules" is never read as a season id.
@router.get("/rules/copy-sources", response_model=SeasonRulesCopySourcesResponse)
async def list_season_rules_copy_sources(
    exclude_season_id: uuid.UUID | None = None,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonRulesCopySourcesResponse:
    sources = await season_services.list_season_rules_copy_sources(
        db,
        actor_user_id=context.user.id,
        actor_is_admin=GlobalRole.ADMIN in context.global_roles,
        actor_permissions=context.permissions,
        exclude_season_id=exclude_season_id,
    )
    return SeasonRulesCopySourcesResponse(
        items=[SeasonRulesCopySourceResponse.from_result(source) for source in sources]
    )


@router.get("/{season_id}", response_model=SeasonEnvelope)
async def get_season(
    season_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonEnvelope:
    try:
        result = await season_services.get_season_detail(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonEnvelope.from_result(result)


@router.post(
    "/{season_id}/decks",
    response_model=SeasonDeckEnvelope,
    status_code=status.HTTP_201_CREATED,
)
async def create_season_deck(
    season_id: uuid.UUID,
    payload: CreateSeasonDeckRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.write")),
    db: deck_services.DeckDbSession = Depends(get_db_session),
) -> SeasonDeckEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await deck_services.create_season_deck(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            name=payload.name,
            request_id=request_context.request_id,
        )
    except deck_services.SeasonDeckServiceError as exc:
        _raise_deck_api_error(exc)
    return SeasonDeckEnvelope.from_result(result)


@router.put("/{season_id}/decks/reorder", response_model=SeasonDeckListEnvelope)
async def reorder_season_decks(
    season_id: uuid.UUID,
    payload: ReorderSeasonDecksRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.write")),
    db: deck_services.DeckDbSession = Depends(get_db_session),
) -> SeasonDeckListEnvelope:
    request_context = request_context_from_request(request)
    try:
        results = await deck_services.reorder_season_decks(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            deck_ids=payload.deck_ids,
            request_id=request_context.request_id,
        )
    except deck_services.SeasonDeckServiceError as exc:
        _raise_deck_api_error(exc)
    return SeasonDeckListEnvelope.from_results(results)


# Saves nothing; it takes the deck save's permission and member check, and reads only the
# caller's own pool, because only the deck builder asks (#495).
@router.post("/{season_id}/decks/ownership-check", response_model=DeckOwnershipCheckResponse)
async def check_season_deck_ownership(
    season_id: uuid.UUID,
    payload: DeckOwnershipCheckRequest,
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.write")),
    db: deck_services.DeckDbSession = Depends(get_db_session),
) -> DeckOwnershipCheckResponse:
    try:
        result = await deck_services.check_season_deck_ownership(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            quantities=payload.to_quantities(),
        )
    except deck_services.SeasonDeckServiceError as exc:
        _raise_deck_api_error(exc)
    return DeckOwnershipCheckResponse.from_result(result)


@router.get("/{season_id}/decks/{owner_user_id}", response_model=SeasonDeckListEnvelope)
async def list_season_decks(
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.read")),
    db: deck_services.DeckDbSession = Depends(get_db_session),
) -> SeasonDeckListEnvelope:
    try:
        results = await deck_services.list_season_decks(
            db,
            season_id=season_id,
            owner_user_id=owner_user_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
        )
    except deck_services.SeasonDeckServiceError as exc:
        _raise_deck_api_error(exc)
    return SeasonDeckListEnvelope.from_results(results)


@router.get(
    "/{season_id}/decks/{owner_user_id}/{deck_id}",
    response_model=SeasonDeckDetailEnvelope,
)
async def get_season_deck(
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.read")),
    db: deck_services.DeckDbSession = Depends(get_db_session),
) -> SeasonDeckDetailEnvelope:
    try:
        result = await deck_services.get_season_deck(
            db,
            season_id=season_id,
            owner_user_id=owner_user_id,
            actor_user_id=context.user.id,
            deck_id=deck_id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
        )
    except deck_services.SeasonDeckServiceError as exc:
        _raise_deck_api_error(exc)
    return SeasonDeckDetailEnvelope.from_result(result)


# Not under /decks, where /{season_id}/decks/{owner_user_id} would read the word as a user id.
@router.get("/{season_id}/card-usage", response_model=SeasonCardUsageEnvelope)
async def get_season_card_usage(
    season_id: uuid.UUID,
    name: Annotated[str, Query(min_length=1, max_length=255)],
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.read")),
    db: deck_services.DeckDbSession = Depends(get_db_session),
) -> SeasonCardUsageEnvelope:
    try:
        result = await deck_services.get_season_card_usage(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            card_name=name,
        )
    except deck_services.SeasonDeckServiceError as exc:
        _raise_deck_api_error(exc)
    return SeasonCardUsageEnvelope.from_result(result)


@router.put("/{season_id}/decks/{deck_id}/cards", response_model=SeasonDeckDetailEnvelope)
async def save_season_deck_cards(
    season_id: uuid.UUID,
    deck_id: uuid.UUID,
    payload: SaveSeasonDeckCardsRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.write")),
    db: deck_services.DeckDbSession = Depends(get_db_session),
) -> SeasonDeckDetailEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await deck_services.save_season_deck_cards(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            deck_id=deck_id,
            cards=[card.to_service_card() for card in payload.cards],
            version=payload.version,
            request_id=request_context.request_id,
        )
    except deck_services.SeasonDeckServiceError as exc:
        _raise_deck_api_error(exc)
    return SeasonDeckDetailEnvelope.from_result(result)


@router.patch("/{season_id}/decks/{deck_id}", response_model=SeasonDeckEnvelope)
async def update_season_deck(
    season_id: uuid.UUID,
    deck_id: uuid.UUID,
    payload: UpdateDeckRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.write")),
    db: deck_services.DeckDbSession = Depends(get_db_session),
) -> SeasonDeckEnvelope:
    """Renames the deck (#466) or chooses its cover (#467): one change per request."""
    request_context = request_context_from_request(request)
    try:
        if payload.name is not None:
            result = await deck_services.rename_season_deck(
                db,
                season_id=season_id,
                actor_user_id=context.user.id,
                deck_id=deck_id,
                name=payload.name,
                request_id=request_context.request_id,
            )
        else:
            result = await deck_services.set_season_deck_cover(
                db,
                season_id=season_id,
                actor_user_id=context.user.id,
                deck_id=deck_id,
                cover_card_printing_id=payload.cover_card_printing_id,
                request_id=request_context.request_id,
            )
    except deck_services.SeasonDeckServiceError as exc:
        _raise_deck_api_error(exc)
    return SeasonDeckEnvelope.from_result(result)


@router.post(
    "/{season_id}/decks/{deck_id}/copy",
    response_model=SeasonDeckEnvelope,
    status_code=status.HTTP_201_CREATED,
)
async def copy_season_deck(
    season_id: uuid.UUID,
    deck_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.write")),
    db: deck_services.DeckDbSession = Depends(get_db_session),
) -> SeasonDeckEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await deck_services.copy_season_deck(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            deck_id=deck_id,
            request_id=request_context.request_id,
        )
    except deck_services.SeasonDeckServiceError as exc:
        _raise_deck_api_error(exc)
    return SeasonDeckEnvelope.from_result(result)


@router.post(
    "/{season_id}/decks/{deck_id}/export",
    response_model=ProfileDeckEnvelope,
    status_code=status.HTTP_201_CREATED,
)
async def export_season_deck(
    season_id: uuid.UUID,
    deck_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.write")),
    db: deck_services.DeckDbSession = Depends(get_db_session),
) -> ProfileDeckEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await deck_services.export_season_deck_to_profile(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            deck_id=deck_id,
            request_id=request_context.request_id,
        )
    except deck_services.SeasonDeckServiceError as exc:
        _raise_deck_api_error(exc)
    return ProfileDeckEnvelope.from_result(result)


@router.delete("/{season_id}/decks/{deck_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_season_deck(
    season_id: uuid.UUID,
    deck_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_decks.write")),
    db: deck_services.DeckDbSession = Depends(get_db_session),
) -> None:
    request_context = request_context_from_request(request)
    try:
        await deck_services.delete_season_deck(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            deck_id=deck_id,
            request_id=request_context.request_id,
        )
    except deck_services.SeasonDeckServiceError as exc:
        _raise_deck_api_error(exc)


@router.get("/{season_id}/participants", response_model=SeasonParticipantsResponse)
async def list_season_participants(
    season_id: uuid.UUID,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonParticipantsResponse:
    try:
        page = await season_services.list_season_participants(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
            limit=limit,
            offset=offset,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonParticipantsResponse.from_page(page)


@router.get(
    "/{season_id}/members/{user_id}/avatar",
    response_class=FileResponse,
    responses={
        200: {
            "description": "The player's profile picture.",
            "content": {
                media_type: {"schema": {"type": "string", "format": "binary"}}
                for media_type in ("image/png", "image/jpeg", "image/webp")
            },
        }
    },
)
async def get_season_member_avatar(
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    try:
        path, content_type = await season_services.get_season_member_avatar_file(
            db,
            season_id=season_id,
            user_id=user_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
            settings=settings,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    # The URL's version changes with each new picture, so a short private cache is safe. A browser
    # cache is shared by every account signed in to it, so Vary: Cookie keeps it per account.
    return FileResponse(
        path,
        media_type=content_type,
        headers={"Cache-Control": "private, max-age=300", "Vary": "Cookie"},
    )


@router.get("/{season_id}/invites/search", response_model=SeasonInviteCandidateSearchResponse)
async def search_season_invite_candidates(
    season_id: uuid.UUID,
    q: Annotated[str | None, Query(max_length=120)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    context: AuthenticatedSessionContext = Depends(require_permission("season_invites.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonInviteCandidateSearchResponse:
    try:
        page = await season_services.search_season_invite_candidates(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            actor_permissions=context.permissions,
            query=_normalize_optional_query(q),
            limit=limit,
            offset=offset,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonInviteCandidateSearchResponse.from_page(page)


@router.get("/{season_id}/schedule", response_model=ScheduleEnvelope)
async def get_schedule(
    season_id: uuid.UUID,
    view: Annotated[str, Query(pattern="^(published|draft)$")] = "published",
    context: AuthenticatedSessionContext = Depends(require_permission("schedule.read")),
    db: schedule_services.ScheduleDbSession = Depends(get_db_session),
) -> ScheduleEnvelope:
    try:
        result = await schedule_services.get_schedule(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
            include_draft=view == "draft",
        )
    except schedule_services.ScheduleServiceError as exc:
        _raise_schedule_api_error(exc)
    return ScheduleEnvelope.from_result(result)


@router.put("/{season_id}/schedule/draft", response_model=ScheduleEnvelope)
async def replace_draft_schedule(
    season_id: uuid.UUID,
    payload: ScheduleDraftReplaceRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("schedule.write")),
    db: schedule_services.ScheduleDbSession = Depends(get_db_session),
) -> ScheduleEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await schedule_services.replace_manual_draft_schedule(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            matches=tuple(match.to_draft() for match in payload.matches),
            byes=tuple(
                schedule_services.ScheduleByeDraft(
                    round_number=bye.round_number,
                    user_id=bye.user_id,
                )
                for bye in payload.byes
            ),
            replace_existing=payload.replace_existing,
            request_id=request_context.request_id,
        )
    except schedule_services.ScheduleServiceError as exc:
        _raise_schedule_api_error(exc)
    return ScheduleEnvelope.from_result(result)


@router.post(
    "/{season_id}/schedule/draft/generate",
    response_model=ScheduleEnvelope,
    status_code=status.HTTP_201_CREATED,
)
async def generate_draft_schedule(
    season_id: uuid.UUID,
    payload: ScheduleDraftGenerationRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("schedule.write")),
    db: schedule_services.ScheduleDbSession = Depends(get_db_session),
) -> ScheduleEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await schedule_services.generate_draft_schedule(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            replace_existing=payload.replace_existing,
            request_id=request_context.request_id,
        )
    except schedule_services.ScheduleServiceError as exc:
        _raise_schedule_api_error(exc)
    return ScheduleEnvelope.from_result(result)


@router.post(
    "/{season_id}/schedule/draft/shuffle",
    response_model=ScheduleEnvelope,
    status_code=status.HTTP_201_CREATED,
)
async def shuffle_draft_schedule(
    season_id: uuid.UUID,
    payload: ScheduleDraftGenerationRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("schedule.write")),
    db: schedule_services.ScheduleDbSession = Depends(get_db_session),
) -> ScheduleEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await schedule_services.shuffle_draft_schedule(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            replace_existing=payload.replace_existing,
            request_id=request_context.request_id,
        )
    except schedule_services.ScheduleServiceError as exc:
        _raise_schedule_api_error(exc)
    return ScheduleEnvelope.from_result(result)


@router.get("/{season_id}/schedule/draft/validation", response_model=ScheduleValidationEnvelope)
async def validate_draft_schedule(
    season_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_permission("schedule.write")),
    db: schedule_services.ScheduleDbSession = Depends(get_db_session),
) -> ScheduleValidationEnvelope:
    try:
        result = await schedule_services.validate_draft_schedule(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
        )
    except schedule_services.ScheduleServiceError as exc:
        _raise_schedule_api_error(exc)
    return ScheduleValidationEnvelope.from_result(result)


@router.post("/{season_id}/schedule/publish", response_model=ScheduleEnvelope)
async def publish_schedule(
    season_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("schedule.write")),
    db: schedule_services.ScheduleDbSession = Depends(get_db_session),
) -> ScheduleEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await schedule_services.publish_schedule(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            request_id=request_context.request_id,
        )
    except schedule_services.ScheduleServiceError as exc:
        _raise_schedule_api_error(exc)
    return ScheduleEnvelope.from_result(result)


@router.put("/{season_id}/schedule/matches/{match_id}", response_model=ScheduleMatchEnvelope)
async def edit_published_match(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    payload: SchedulePublishedMatchEditRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("schedule.write")),
    db: schedule_services.ScheduleDbSession = Depends(get_db_session),
) -> ScheduleMatchEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await schedule_services.edit_published_match(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            round_number=payload.round_number,
            player_one_user_id=payload.player_one_user_id,
            player_two_user_id=payload.player_two_user_id,
            request_id=request_context.request_id,
        )
    except schedule_services.ScheduleServiceError as exc:
        _raise_schedule_api_error(exc)
    return ScheduleMatchEnvelope.from_result(result)


@router.put(
    "/{season_id}/schedule/matches/{match_id}/main-table",
    response_model=ScheduleMatchEnvelope,
)
async def set_main_table_match(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    payload: ScheduleMainTableRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("schedule.write")),
    db: schedule_services.ScheduleDbSession = Depends(get_db_session),
) -> ScheduleMatchEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await schedule_services.set_main_table_match(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            is_main_table=payload.is_main_table,
            request_id=request_context.request_id,
        )
    except schedule_services.ScheduleServiceError as exc:
        _raise_schedule_api_error(exc)
    return ScheduleMatchEnvelope.from_result(result)


@router.put(
    "/{season_id}/schedule/matches/{match_id}/agreed-time",
    response_model=ScheduleMatchEnvelope,
)
async def set_agreed_match_time(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    payload: ScheduleAgreedMatchTimeRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("schedule.read")),
    db: schedule_services.ScheduleDbSession = Depends(get_db_session),
) -> ScheduleMatchEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await schedule_services.set_agreed_match_time(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            agreed_match_date=payload.agreed_match_date,
            agreed_match_time_at=payload.agreed_match_time_at,
            request_id=request_context.request_id,
        )
    except schedule_services.ScheduleServiceError as exc:
        _raise_schedule_api_error(exc)
    return ScheduleMatchEnvelope.from_result(result)


@router.post(
    "/{season_id}/matches/{match_id}/result",
    response_model=MatchResultEnvelope,
    status_code=status.HTTP_201_CREATED,
)
async def submit_match_result(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    payload: ResultSubmissionRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("results.write")),
    db: result_services.ResultDbSession = Depends(get_db_session),
) -> MatchResultEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await result_services.submit_match_result(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
            score=payload.to_score(),
            note=payload.note,
            season_deck_id=payload.season_deck_id,
            request_id=request_context.request_id,
        )
    except result_services.ResultServiceError as exc:
        _raise_result_api_error(exc)
    return MatchResultEnvelope.from_context(result)


@router.patch(
    "/{season_id}/matches/{match_id}/result",
    response_model=MatchResultEnvelope,
)
async def edit_match_result(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    payload: ResultEditRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("results.write")),
    db: result_services.ResultDbSession = Depends(get_db_session),
) -> MatchResultEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await result_services.edit_match_result(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
            entry_version=payload.entry_version,
            score=payload.to_score(),
            note=payload.note,
            season_deck_id=payload.season_deck_id,
            request_id=request_context.request_id,
        )
    except result_services.ResultServiceError as exc:
        _raise_result_api_error(exc)
    return MatchResultEnvelope.from_context(result)


@router.delete(
    "/{season_id}/matches/{match_id}/result",
    response_model=MatchResultEnvelope,
)
async def withdraw_match_result(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    entry_version: Annotated[datetime, Query(description=ENTRY_VERSION_DESCRIPTION)],
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("results.write")),
    db: result_services.ResultDbSession = Depends(get_db_session),
) -> MatchResultEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await result_services.withdraw_match_result(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
            entry_version=entry_version,
            request_id=request_context.request_id,
        )
    except result_services.ResultServiceError as exc:
        _raise_result_api_error(exc)
    return MatchResultEnvelope.from_context(result)


@router.post(
    "/{season_id}/matches/{match_id}/result/confirm",
    response_model=MatchResultEnvelope,
)
async def confirm_match_result(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    payload: ResultConfirmRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("results.write")),
    db: result_services.ResultDbSession = Depends(get_db_session),
) -> MatchResultEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await result_services.confirm_match_result(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
            entry_version=payload.entry_version,
            season_deck_id=payload.season_deck_id,
            request_id=request_context.request_id,
        )
    except result_services.ResultServiceError as exc:
        _raise_result_api_error(exc)
    return MatchResultEnvelope.from_context(result)


@router.post(
    "/{season_id}/matches/{match_id}/result/dispute",
    response_model=MatchResultEnvelope,
)
async def dispute_match_result(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    payload: ResultDisputeRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("results.write")),
    db: result_services.ResultDbSession = Depends(get_db_session),
) -> MatchResultEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await result_services.dispute_match_result(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
            entry_version=payload.entry_version,
            note=payload.note,
            season_deck_id=payload.season_deck_id,
            request_id=request_context.request_id,
        )
    except result_services.ResultServiceError as exc:
        _raise_result_api_error(exc)
    return MatchResultEnvelope.from_context(result)


@router.get(
    "/{season_id}/matches/{match_id}/result",
    response_model=MatchResultReadEnvelope,
)
async def get_match_result(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_permission("results.read")),
    db: result_services.ResultDbSession = Depends(get_db_session),
) -> MatchResultReadEnvelope:
    try:
        view = await result_services.get_match_result_view(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
        )
    except result_services.ResultServiceError as exc:
        _raise_result_api_error(exc)
    return MatchResultReadEnvelope.from_view(view)


@router.post(
    "/{season_id}/matches/{match_id}/result/resolve",
    response_model=MatchResultEnvelope,
)
async def resolve_match_result(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    payload: ResultResolutionRequest,
    request: Request,
    # Every member holds results.write: a removed commissioner is a player here (#902, #585).
    context: AuthenticatedSessionContext = Depends(require_permission("matches.write")),
    db: result_services.ResultDbSession = Depends(get_db_session),
) -> MatchResultEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await result_services.resolve_match_result(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            submission_id=payload.submission_id,
            score=payload.to_score(),
            request_id=request_context.request_id,
        )
    except result_services.ResultServiceError as exc:
        _raise_result_api_error(exc)
    return MatchResultEnvelope.from_context(result)


@router.post(
    "/{season_id}/matches/{match_id}/result/reset",
    response_model=MatchResultEnvelope,
)
async def reset_match_result(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    request: Request,
    # Every member holds results.write: a removed commissioner is a player here (#902, #585).
    context: AuthenticatedSessionContext = Depends(require_permission("matches.write")),
    db: result_services.ResultDbSession = Depends(get_db_session),
) -> MatchResultEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await result_services.reset_match_result(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            request_id=request_context.request_id,
        )
    except result_services.ResultServiceError as exc:
        _raise_result_api_error(exc)
    return MatchResultEnvelope.from_context(result)


@router.post(
    "/{season_id}/matches/{match_id}/result/forfeit",
    response_model=MatchResultEnvelope,
)
async def forfeit_match(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    payload: ResultForfeitRequest,
    request: Request,
    # Every member holds results.write: a removed commissioner is a player here (#902, #585).
    context: AuthenticatedSessionContext = Depends(require_permission("matches.write")),
    db: result_services.ResultDbSession = Depends(get_db_session),
) -> MatchResultEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await result_services.forfeit_match(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            winner_user_id=payload.winner_user_id,
            request_id=request_context.request_id,
        )
    except result_services.ResultServiceError as exc:
        _raise_result_api_error(exc)
    return MatchResultEnvelope.from_context(result)


@router.post(
    "/{season_id}/matches/{match_id}/result/cancel",
    response_model=MatchResultEnvelope,
)
async def cancel_match(
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    request: Request,
    # Every member holds results.write: a removed commissioner is a player here (#902, #585).
    context: AuthenticatedSessionContext = Depends(require_permission("matches.write")),
    db: result_services.ResultDbSession = Depends(get_db_session),
) -> MatchResultEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await result_services.cancel_match(
            db,
            season_id=season_id,
            match_id=match_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            request_id=request_context.request_id,
        )
    except result_services.ResultServiceError as exc:
        _raise_result_api_error(exc)
    return MatchResultEnvelope.from_context(result)


@router.get("/{season_id}/standings", response_model=StandingsResponse)
async def list_standings(
    season_id: uuid.UUID,
    week: Annotated[int | None, Query(ge=1, le=MAX_WEEK_NUMBER)] = None,
    context: AuthenticatedSessionContext = Depends(require_permission("standings.read")),
    db: result_services.ResultDbSession = Depends(get_db_session),
) -> StandingsResponse:
    if week is not None:
        try:
            snapshot_rows = await snapshot_services.get_weekly_snapshot_standings(
                db,
                season_id=season_id,
                week_number=week,
                actor_user_id=context.user.id,
                actor_global_roles=context.global_roles,
            )
        except snapshot_services.SnapshotServiceError as exc:
            _raise_snapshot_api_error(exc)
        return StandingsResponse.from_snapshot_rows(snapshot_rows, season_id=season_id)
    try:
        rows = await result_services.get_regular_season_standings(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
        )
    except result_services.ResultServiceError as exc:
        _raise_result_api_error(exc)
    return StandingsResponse.from_rows(rows, season_id=season_id)


@router.get("/{season_id}/playoffs", response_model=PlayoffBracketEnvelope)
async def get_playoff_bracket(
    season_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_permission("playoffs.read")),
    db: playoff_services.PlayoffDbSession = Depends(get_db_session),
) -> PlayoffBracketEnvelope:
    try:
        result = await playoff_services.get_playoff_bracket(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
        )
    except playoff_services.PlayoffServiceError as exc:
        _raise_playoff_api_error(exc)
    return PlayoffBracketEnvelope.from_result(result)


@router.get("/{season_id}/playoffs/{playoff_id}", response_model=PlayoffBracketEnvelope)
async def get_playoff_bracket_by_id(
    season_id: uuid.UUID,
    playoff_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_permission("playoffs.read")),
    db: playoff_services.PlayoffDbSession = Depends(get_db_session),
) -> PlayoffBracketEnvelope:
    try:
        result = await playoff_services.get_playoff_bracket_by_id(
            db,
            season_id=season_id,
            playoff_id=playoff_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
        )
    except playoff_services.PlayoffServiceError as exc:
        _raise_playoff_api_error(exc)
    return PlayoffBracketEnvelope.from_result(result)


@router.get(
    "/{season_id}/playoffs/{playoff_id}/regular-season",
    response_model=RegularSeasonSnapshotEnvelope,
)
async def get_regular_season_snapshot_for_playoff(
    season_id: uuid.UUID,
    playoff_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_permission("playoffs.read")),
    db: playoff_services.PlayoffDbSession = Depends(get_db_session),
) -> RegularSeasonSnapshotEnvelope:
    try:
        snapshot = await playoff_services.get_regular_season_snapshot_for_playoff(
            db,
            season_id=season_id,
            playoff_id=playoff_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            actor_permissions=context.permissions,
        )
    except playoff_services.PlayoffServiceError as exc:
        _raise_playoff_api_error(exc)
    return RegularSeasonSnapshotEnvelope.from_snapshot(snapshot)


@router.post(
    "/{season_id}/playoffs/generate",
    response_model=PlayoffBracketEnvelope,
    status_code=status.HTTP_201_CREATED,
)
async def generate_playoff_bracket(
    season_id: uuid.UUID,
    payload: PlayoffGenerateRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("playoffs.write")),
    db: playoff_services.PlayoffDbSession = Depends(get_db_session),
) -> PlayoffBracketEnvelope:
    del payload
    try:
        result = await playoff_services.generate_playoff_bracket(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            request_id=request_context_from_request(request).request_id,
        )
    except playoff_services.PlayoffServiceError as exc:
        _raise_playoff_api_error(exc)
    return PlayoffBracketEnvelope.from_result(result)


@router.put("/{season_id}/playoffs/draft/seeds", response_model=PlayoffBracketEnvelope)
async def adjust_draft_playoff_seeds(
    season_id: uuid.UUID,
    payload: PlayoffSeedAdjustmentRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("playoffs.write")),
    db: playoff_services.PlayoffDbSession = Depends(get_db_session),
) -> PlayoffBracketEnvelope:
    try:
        result = await playoff_services.adjust_draft_playoff_seeds(
            db,
            season_id=season_id,
            seed_user_ids=tuple(payload.seed_user_ids),
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            request_id=request_context_from_request(request).request_id,
        )
    except playoff_services.PlayoffServiceError as exc:
        _raise_playoff_api_error(exc)
    return PlayoffBracketEnvelope.from_result(result)


@router.post("/{season_id}/playoffs/publish", response_model=PlayoffBracketEnvelope)
async def publish_playoff_bracket(
    season_id: uuid.UUID,
    request: Request,
    # No body checks the seed order, as keep_seed_order false does.
    payload: PlayoffPublishRequest | None = None,
    context: AuthenticatedSessionContext = Depends(require_permission("playoffs.write")),
    db: playoff_services.PlayoffDbSession = Depends(get_db_session),
) -> PlayoffBracketEnvelope:
    try:
        result = await playoff_services.publish_playoff_bracket(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            request_id=request_context_from_request(request).request_id,
            keep_seed_order=payload is not None and payload.keep_seed_order,
        )
    except playoff_services.PlayoffServiceError as exc:
        _raise_playoff_api_error(exc)
    except snapshot_services.SnapshotServiceError as exc:
        # Approval saves the regular-season standings; a refusal there is a 422, not a 500.
        _raise_snapshot_api_error(exc)
    return PlayoffBracketEnvelope.from_result(result)


@router.post("/{season_id}/playoffs/finalize", response_model=PlayoffBracketEnvelope)
async def finalize_playoff_bracket(
    season_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_lifecycle.write")),
    db: playoff_services.PlayoffDbSession = Depends(get_db_session),
) -> PlayoffBracketEnvelope:
    try:
        result = await playoff_services.finalize_playoff_bracket(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            request_id=request_context_from_request(request).request_id,
        )
    except playoff_services.PlayoffServiceError as exc:
        _raise_playoff_api_error(exc)
    return PlayoffBracketEnvelope.from_result(result)


@router.post("/{season_id}/playoffs/reopen", response_model=PlayoffBracketEnvelope)
async def reopen_playoff_bracket(
    season_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_lifecycle.write")),
    db: playoff_services.PlayoffDbSession = Depends(get_db_session),
) -> PlayoffBracketEnvelope:
    try:
        result = await playoff_services.reopen_playoff_bracket(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            request_id=request_context_from_request(request).request_id,
        )
    except playoff_services.PlayoffServiceError as exc:
        _raise_playoff_api_error(exc)
    return PlayoffBracketEnvelope.from_result(result)


@router.put("/{season_id}/settings", response_model=SeasonEnvelope)
async def update_season_settings(
    season_id: uuid.UUID,
    payload: SeasonUpdateRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_settings.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await season_services.update_season_settings(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            settings_version=payload.settings_version,
            selected_set_id=payload.selected_set_id,
            secondary_selected_set_id=payload.secondary_selected_set_id,
            additional_selected_set_ids=payload.additional_selected_set_ids,
            name=payload.name,
            season_start_date=payload.season_start_date,
            week_start_day=payload.week_start_day,
            business_timezone=payload.business_timezone,
            season_end_date=payload.season_end_date,
            playoff_start_date=payload.playoff_start_date,
            playoff_end_date=payload.playoff_end_date,
            playoff_slots=payload.playoff_slots,
            participant_limit=payload.participant_limit,
            include_commissioner_as_member=payload.include_commissioner_as_member,
            deck_minimum_size=payload.deck_minimum_size,
            initial_pack_count=payload.initial_pack_count,
            season_pack_count=payload.season_pack_count,
            secondary_season_pack_count=payload.secondary_season_pack_count,
            max_copies_per_card=payload.max_copies_per_card,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonEnvelope.from_result(result)


@router.put("/{season_id}/rules", response_model=SeasonRulesResponse)
async def update_season_rules(
    season_id: uuid.UUID,
    payload: SeasonRulesUpdateRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_settings.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonRulesResponse:
    request_context = request_context_from_request(request)
    try:
        rules = await season_services.save_season_rules(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            rules_text=payload.rules_text,
            rules_version=payload.rules_version,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonRulesResponse.from_state(rules)


@router.get("/{season_id}/rules/versions", response_model=SeasonRulesVersionsResponse)
async def list_season_rules_versions(
    season_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonRulesVersionsResponse:
    try:
        versions = await season_services.list_season_rules_versions(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            actor_permissions=context.permissions,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonRulesVersionsResponse(
        items=[SeasonRulesVersionResponse.from_result(version) for version in versions]
    )


@router.get(
    "/{season_id}/rules/versions/{version_id}",
    response_model=SeasonRulesVersionDetailResponse,
)
async def get_season_rules_version(
    season_id: uuid.UUID,
    version_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonRulesVersionDetailResponse:
    try:
        version = await season_services.get_season_rules_version(
            db,
            season_id=season_id,
            version_id=version_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            actor_permissions=context.permissions,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonRulesVersionDetailResponse.from_result(version)


@router.post("/{season_id}/publish", response_model=SeasonEnvelope)
async def publish_season(
    season_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_lifecycle.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await season_services.publish_season(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonEnvelope.from_result(result)


@router.post("/{season_id}/archive", response_model=SeasonEnvelope)
async def archive_season(
    season_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_lifecycle.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await season_services.archive_season(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonEnvelope.from_result(result)


@router.get("/{season_id}/catch-up", response_model=SeasonCatchUpResponse)
async def get_catch_up_status(
    season_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_permission("season_lifecycle.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonCatchUpResponse:
    try:
        result = await season_services.get_catch_up_status(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonCatchUpResponse.from_result(result)


@router.post("/{season_id}/catch-up/finish", response_model=SeasonEnvelope)
async def finish_catch_up(
    season_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_lifecycle.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await season_services.finish_catch_up(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonEnvelope.from_result(result)


@router.post("/{season_id}/cancel", status_code=status.HTTP_204_NO_CONTENT)
async def cancel_upcoming_season(
    season_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_lifecycle.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> None:
    request_context = request_context_from_request(request)
    try:
        await season_services.cancel_upcoming_season(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)


@router.delete(
    "/{season_id}/participants/{participant_user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def remove_season_participant(
    season_id: uuid.UUID,
    participant_user_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_invites.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> None:
    request_context = request_context_from_request(request)
    try:
        await season_services.remove_season_participant(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            participant_user_id=participant_user_id,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)


@router.post(
    "/{season_id}/invites",
    response_model=SeasonInviteEnvelope,
    status_code=status.HTTP_201_CREATED,
)
async def send_season_invite(
    season_id: uuid.UUID,
    payload: SeasonInviteCreateRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_invites.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
    email_sender: EmailSender = Depends(get_email_sender),
) -> SeasonInviteEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await season_services.send_season_invite(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            invitee_user_id=payload.invitee_user_id,
            invite_base_url=_invite_base_url(settings),
            request_id=request_context.request_id,
            commit=False,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    try:
        if result.email_preview is not None:
            await _send_season_invite_email(email_sender, result.email_preview)
    except ApiError:
        await db.rollback()
        raise
    await db.commit()
    return SeasonInviteEnvelope.from_result(result)


@router.post(
    "/{season_id}/invites/{invite_id}/cancel",
    response_model=SeasonInviteEnvelope,
)
async def cancel_season_invite(
    season_id: uuid.UUID,
    invite_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_invites.write")),
    db: season_services.SeasonDbSession = Depends(get_db_session),
) -> SeasonInviteEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await season_services.cancel_season_invite(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_is_admin=GlobalRole.ADMIN in context.global_roles,
            invite_id=invite_id,
            request_id=request_context.request_id,
        )
    except season_services.SeasonServiceError as exc:
        _raise_api_error(exc)
    return SeasonInviteEnvelope.from_result(result)


__all__ = ["router"]
