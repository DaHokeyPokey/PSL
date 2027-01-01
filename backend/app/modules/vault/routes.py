from __future__ import annotations

import uuid
from typing import Annotated, NoReturn

from fastapi import APIRouter, Depends, Path, Query, Request

from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth.dependencies import (
    request_context_from_request,
    require_permission,
)
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.seasons.shared import MAX_WEEK_NUMBER
from app.modules.vault import services as card_pool_services
from app.modules.vault.schemas import (
    CardPoolBreakdownEnvelope,
    CardPoolEntryEnvelope,
    CardPoolEntryUpdateRequest,
    CardPoolFinishChangeEnvelope,
    CardPoolFinishChangeRequest,
    CardPoolResponse,
    CommissionerWeeklyAdjustmentRequest,
    WeeklyAddReopeningsEnvelope,
    WeeklyAddReopenRequest,
    WeeklyIntakeAllowanceEnvelope,
    WeeklyIntakeEnvelope,
    WeeklySubmissionEnvelope,
    WeeklySubmissionRequest,
    WeeklySubmissionSaveEnvelope,
)

router = APIRouter(prefix="/seasons", tags=["card-pools"])


def _raise_api_error(exc: card_pool_services.CardPoolServiceError) -> NoReturn:
    raise ApiError(
        status_code=exc.status_code,
        code=exc.code,
        message=exc.message,
    ) from exc


@router.put("/{season_id}/card-pool/entries", response_model=CardPoolEntryEnvelope)
async def update_card_pool_entry(
    season_id: uuid.UUID,
    payload: CardPoolEntryUpdateRequest,
    request: Request,
    # Every player holds season_vault.write: a removed commissioner is a player here (#902, #585).
    context: AuthenticatedSessionContext = Depends(require_permission("season_settings.write")),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> CardPoolEntryEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await card_pool_services.update_card_pool_entry(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            owner_user_id=payload.owner_user_id,
            card_printing_id=payload.card_printing_id,
            finish=payload.finish,
            quantity=payload.quantity,
            expected_quantity=payload.expected_quantity,
            request_id=request_context.request_id,
        )
    except card_pool_services.CardPoolServiceError as exc:
        _raise_api_error(exc)
    return CardPoolEntryEnvelope.from_result(result)


@router.post(
    "/{season_id}/card-pool/finish-changes",
    response_model=CardPoolFinishChangeEnvelope,
)
async def change_card_pool_finish(
    season_id: uuid.UUID,
    payload: CardPoolFinishChangeRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_vault.write")),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> CardPoolFinishChangeEnvelope:
    request_context = request_context_from_request(request)
    try:
        from_result, to_result = await card_pool_services.change_card_pool_finish(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            card_printing_id=payload.card_printing_id,
            from_finish=payload.from_finish,
            to_finish=payload.to_finish,
            quantity=payload.quantity,
            request_id=request_context.request_id,
        )
    except card_pool_services.CardPoolServiceError as exc:
        _raise_api_error(exc)
    return CardPoolFinishChangeEnvelope.from_results(from_result, to_result)


@router.get(
    "/{season_id}/card-pool/weekly-intake/allowance",
    response_model=WeeklyIntakeAllowanceEnvelope,
)
async def get_weekly_intake_allowance(
    season_id: uuid.UUID,
    week_number: Annotated[int, Query(ge=1, le=MAX_WEEK_NUMBER)],
    context: AuthenticatedSessionContext = Depends(require_permission("season_vault.read")),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> WeeklyIntakeAllowanceEnvelope:
    try:
        result = await card_pool_services.get_weekly_intake_allowance(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            week_number=week_number,
        )
    except card_pool_services.CardPoolServiceError as exc:
        _raise_api_error(exc)
    return WeeklyIntakeAllowanceEnvelope.from_result(result)


@router.get(
    "/{season_id}/card-pool/weekly-submission",
    response_model=WeeklySubmissionEnvelope,
)
async def get_weekly_submission(
    season_id: uuid.UUID,
    week_number: Annotated[int, Query(ge=1, le=MAX_WEEK_NUMBER)],
    context: AuthenticatedSessionContext = Depends(require_permission("season_vault.read")),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> WeeklySubmissionEnvelope:
    try:
        result = await card_pool_services.get_weekly_submission(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            week_number=week_number,
        )
    except card_pool_services.CardPoolServiceError as exc:
        _raise_api_error(exc)
    return WeeklySubmissionEnvelope.from_result(result)


@router.put(
    "/{season_id}/card-pool/weekly-submission",
    response_model=WeeklySubmissionSaveEnvelope,
)
async def upsert_weekly_submission(
    season_id: uuid.UUID,
    payload: WeeklySubmissionRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("season_vault.write")),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> WeeklySubmissionSaveEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await card_pool_services.upsert_weekly_submission(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            week_number=payload.week_number,
            items=[
                {
                    "card_printing_id": item.card_printing_id,
                    "finish": item.finish,
                    "quantity": item.quantity,
                }
                for item in payload.items
            ],
            version=payload.version,
            request_id=request_context.request_id,
        )
    except card_pool_services.CardPoolServiceError as exc:
        _raise_api_error(exc)
    return WeeklySubmissionSaveEnvelope.from_result(result)


@router.post("/{season_id}/card-pool/weekly-adjustments", response_model=WeeklyIntakeEnvelope)
async def record_commissioner_weekly_adjustment(
    season_id: uuid.UUID,
    payload: CommissionerWeeklyAdjustmentRequest,
    request: Request,
    # Every player holds season_vault.write: a removed commissioner is a player here (#902, #585).
    context: AuthenticatedSessionContext = Depends(require_permission("season_settings.write")),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> WeeklyIntakeEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await card_pool_services.record_commissioner_weekly_adjustment(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            owner_user_id=payload.owner_user_id,
            week_number=payload.week_number,
            card_printing_id=payload.card_printing_id,
            finish=payload.finish,
            quantity_delta=payload.quantity_delta,
            request_id=request_context.request_id,
        )
    except card_pool_services.CardPoolServiceError as exc:
        _raise_api_error(exc)
    return WeeklyIntakeEnvelope.from_result(result)


@router.get("/{season_id}/card-pool/weekly-reopenings", response_model=WeeklyAddReopeningsEnvelope)
async def list_weekly_add_reopenings(
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID | None = None,
    # Every player holds season_vault.write: a removed commissioner is a player here (#902, #585).
    context: AuthenticatedSessionContext = Depends(require_permission("season_settings.write")),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> WeeklyAddReopeningsEnvelope:
    try:
        result = await card_pool_services.list_weekly_add_reopenings(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            owner_user_id=owner_user_id,
        )
    except card_pool_services.CardPoolServiceError as exc:
        _raise_api_error(exc)
    return WeeklyAddReopeningsEnvelope.from_result(result)


@router.post("/{season_id}/card-pool/weekly-reopenings", response_model=WeeklyAddReopeningsEnvelope)
async def reopen_weekly_add_week(
    season_id: uuid.UUID,
    payload: WeeklyAddReopenRequest,
    request: Request,
    # Every player holds season_vault.write: a removed commissioner is a player here (#902, #585).
    context: AuthenticatedSessionContext = Depends(require_permission("season_settings.write")),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> WeeklyAddReopeningsEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await card_pool_services.reopen_weekly_add_week(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            owner_user_id=payload.owner_user_id,
            week_number=payload.week_number,
            request_id=request_context.request_id,
        )
    except card_pool_services.CardPoolServiceError as exc:
        _raise_api_error(exc)
    return WeeklyAddReopeningsEnvelope.from_result(result)


@router.delete(
    "/{season_id}/card-pool/weekly-reopenings/{owner_user_id}/{week_number}",
    response_model=WeeklyAddReopeningsEnvelope,
)
async def close_weekly_add_week(
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    week_number: Annotated[int, Path(ge=1, le=MAX_WEEK_NUMBER)],
    request: Request,
    # Every player holds season_vault.write: a removed commissioner is a player here (#902, #585).
    context: AuthenticatedSessionContext = Depends(require_permission("season_settings.write")),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> WeeklyAddReopeningsEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await card_pool_services.close_weekly_add_week(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            owner_user_id=owner_user_id,
            week_number=week_number,
            request_id=request_context.request_id,
        )
    except card_pool_services.CardPoolServiceError as exc:
        _raise_api_error(exc)
    return WeeklyAddReopeningsEnvelope.from_result(result)


@router.get("/{season_id}/card-pool/breakdown", response_model=CardPoolBreakdownEnvelope)
async def list_card_pool_breakdown(
    season_id: uuid.UUID,
    # A round number: each pool as of that week's Weekly Add. Without it, today's pools.
    week: Annotated[int | None, Query(ge=1, le=MAX_WEEK_NUMBER)] = None,
    context: AuthenticatedSessionContext = Depends(require_permission("season_vault.read")),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> CardPoolBreakdownEnvelope:
    # The same permission and service checks as the card-pool read below, for every owner.
    try:
        rows = await card_pool_services.list_card_pool_breakdown(
            db,
            season_id=season_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            week=week,
        )
    except card_pool_services.CardPoolServiceError as exc:
        _raise_api_error(exc)
    return CardPoolBreakdownEnvelope.from_rows(rows)


@router.get("/{season_id}/card-pools/{owner_user_id}", response_model=CardPoolResponse)
async def list_card_pool(
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    # A round number: the pool as of that week, as the breakdown counts it. Without it, today's.
    week: Annotated[int | None, Query(ge=1, le=MAX_WEEK_NUMBER)] = None,
    context: AuthenticatedSessionContext = Depends(require_permission("season_vault.read")),
    db: card_pool_services.CardPoolDbSession = Depends(get_db_session),
) -> CardPoolResponse:
    try:
        page = await card_pool_services.list_card_pool(
            db,
            season_id=season_id,
            owner_user_id=owner_user_id,
            actor_user_id=context.user.id,
            actor_global_roles=context.global_roles,
            limit=limit,
            offset=offset,
            week=week,
        )
    except card_pool_services.CardPoolServiceError as exc:
        _raise_api_error(exc)
    return CardPoolResponse.from_page(page)


__all__ = ["router"]
