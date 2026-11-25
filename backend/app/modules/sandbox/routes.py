from __future__ import annotations

import uuid
from dataclasses import asdict

from fastapi import APIRouter, Depends, Request, Response, status

from app.core.clock import clock_offset
from app.core.config import Settings, get_settings
from app.core.errors import ApiError, request_id_from_request
from app.db.session import get_db_session
from app.modules.auth.dependencies import (
    enforce_auth_rate_limit,
    request_context_from_request,
    require_verified_user,
    set_session_cookie,
)
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.sandbox import services as sandbox_services
from app.modules.sandbox import users as sandbox_users
from app.modules.sandbox.complete_week import (
    SandboxSeasonNotFoundError,
    SandboxWeekNotAvailableError,
    complete_week,
)
from app.modules.sandbox.schemas import (
    SandboxClockResponse,
    SandboxClockUpdateRequest,
    SandboxCompleteWeekRequest,
    SandboxCompleteWeekResponse,
    SandboxStatusResponse,
    SandboxSwitchUserRequest,
)
from app.modules.sandbox.seasons import list_season_summaries
from app.modules.seasons.shared import SeasonDbSession

# Mounted by create_app only when PSL_SANDBOX_ENABLED is on in a local environment.
router = APIRouter(prefix="/sandbox", tags=["sandbox"])


def _current_clock() -> SandboxClockResponse:
    return SandboxClockResponse.from_state(sandbox_services.describe_clock(clock_offset.get()))


@router.get("/status", response_model=SandboxStatusResponse)
async def get_sandbox_status(
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: SeasonDbSession = Depends(get_db_session),
) -> SandboxStatusResponse:
    return SandboxStatusResponse(
        enabled=True,
        current_user_id=context.user.id,
        clock=_current_clock(),
        seasons=await list_season_summaries(db),
        users=await sandbox_users.list_sandbox_users(db),
    )


@router.put("/clock", response_model=SandboxClockResponse)
async def set_sandbox_clock(
    payload: SandboxClockUpdateRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: sandbox_services.SandboxDbSession = Depends(get_db_session),
) -> SandboxClockResponse:
    try:
        offset = await sandbox_services.set_clock_offset(
            db,
            advance_days=payload.advance_days,
            target_date=payload.target_date,
            target_now=payload.target_now,
            actor_user_id=context.user.id,
            request_id=request_id_from_request(request),
        )
    except sandbox_services.SandboxClockOutOfRangeError as exc:
        raise ApiError(
            status_code=status.HTTP_400_BAD_REQUEST,
            code="sandbox_clock_out_of_range",
            message="The sandbox clock can move at most 10 years from real time.",
        ) from exc
    # The rest of this request, including the response, already runs on the new time.
    clock_offset.set(offset)
    return _current_clock()


@router.post(
    "/switch-user",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(enforce_auth_rate_limit)],
)
async def switch_user(
    payload: SandboxSwitchUserRequest,
    request: Request,
    response: Response,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: SeasonDbSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> None:
    try:
        created = await sandbox_users.switch_user(
            db,
            caller=context,
            target_user_id=payload.user_id,
            request_context=request_context_from_request(request, settings=settings),
        )
    except sandbox_users.SandboxUserNotFoundError as exc:
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="sandbox_user_not_found",
            message="User not found.",
        ) from exc
    except sandbox_users.SandboxSessionClaimLostError as exc:
        # Same answer as any revoked or expired session.
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="unauthenticated",
            message="Authentication required.",
        ) from exc
    # Only reached after the switch committed.
    set_session_cookie(response, raw_session_token=created.raw_session_token, settings=settings)


@router.post(
    "/seasons/{season_id}/complete-week",
    response_model=SandboxCompleteWeekResponse,
)
async def complete_sandbox_week(
    season_id: uuid.UUID,
    payload: SandboxCompleteWeekRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: SeasonDbSession = Depends(get_db_session),
) -> SandboxCompleteWeekResponse:
    # Read first: a failed step rolls the shared session back and expires the loaded user.
    actor_user_id = context.user.id
    try:
        outcome = await complete_week(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
            include_current_user=payload.include_current_user,
            request_id=request_id_from_request(request),
        )
    except SandboxSeasonNotFoundError as exc:
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="season_not_found",
            message="Season not found.",
        ) from exc
    except SandboxWeekNotAvailableError as exc:
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="sandbox_week_not_available",
            message=exc.next_step,
        ) from exc
    return SandboxCompleteWeekResponse.model_validate(asdict(outcome))
