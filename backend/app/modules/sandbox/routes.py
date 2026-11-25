from __future__ import annotations

from fastapi import APIRouter, Depends, Request, status

from app.core.clock import clock_offset
from app.core.errors import ApiError, request_id_from_request
from app.db.session import get_db_session
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.sandbox import services as sandbox_services
from app.modules.sandbox.schemas import (
    SandboxClockResponse,
    SandboxClockUpdateRequest,
    SandboxStatusResponse,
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
