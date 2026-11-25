from __future__ import annotations

from fastapi import APIRouter, Depends

from app.db.session import get_db_session
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.sandbox.schemas import SandboxStatusResponse
from app.modules.sandbox.seasons import list_season_summaries
from app.modules.seasons.shared import SeasonDbSession

# Mounted by create_app only when PSL_SANDBOX_ENABLED is on in a local environment.
router = APIRouter(prefix="/sandbox", tags=["sandbox"])


@router.get("/status", response_model=SandboxStatusResponse)
async def get_sandbox_status(
    context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: SeasonDbSession = Depends(get_db_session),
) -> SandboxStatusResponse:
    return SandboxStatusResponse(
        enabled=True,
        current_user_id=context.user.id,
        seasons=await list_season_summaries(db),
    )
