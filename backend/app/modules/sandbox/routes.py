from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response, status

from app.core.config import Settings, get_settings
from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth.dependencies import (
    enforce_auth_rate_limit,
    request_context_from_request,
    require_verified_user,
    set_session_cookie,
)
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.sandbox import users as sandbox_users
from app.modules.sandbox.schemas import SandboxStatusResponse, SandboxSwitchUserRequest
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
        users=await sandbox_users.list_sandbox_users(db),
    )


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
    set_session_cookie(response, raw_session_token=created.raw_session_token, settings=settings)
