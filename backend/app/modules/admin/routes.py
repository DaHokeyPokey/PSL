from __future__ import annotations

from fastapi import APIRouter, Depends, status

from app.core.errors import ApiError
from app.db.session import get_db_session
from app.jobs.scryfall_sync import run_scryfall_sync_job
from app.modules.admin import services as admin_services
from app.modules.admin.schemas import (
    AdminScryfallSyncRunEnvelope,
    AdminScryfallSyncRunResponse,
    AdminScryfallSyncStatusResponse,
)
from app.modules.auth.dependencies import require_admin_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.scryfall_sync import ScryfallSyncAlreadyRunningError


router = APIRouter(prefix="/admin", tags=["admin"])


@router.get("/scryfall-sync")
async def get_scryfall_sync_status(
    _context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminScryfallSyncStatusResponse:
    latest_run = await admin_services.load_latest_scryfall_sync_run(db)
    return AdminScryfallSyncStatusResponse(
        is_running=admin_services.scryfall_sync_is_running(),
        latest_run=(
            AdminScryfallSyncRunResponse.from_run(latest_run)
            if latest_run is not None
            else None
        ),
    )


@router.post("/scryfall-sync")
async def trigger_scryfall_sync(
    context: AuthenticatedSessionContext = Depends(require_admin_user),
) -> AdminScryfallSyncRunEnvelope:
    try:
        sync_run = await run_scryfall_sync_job(started_by_user_id=context.user.id)
    except ScryfallSyncAlreadyRunningError as exc:
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="scryfall_sync_already_running",
            message="A Scryfall sync is already running.",
        ) from exc

    return AdminScryfallSyncRunEnvelope(
        run=AdminScryfallSyncRunResponse.from_run(sync_run),
    )


__all__ = ["router"]
