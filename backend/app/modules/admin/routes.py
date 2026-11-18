from __future__ import annotations

import uuid
from typing import Annotated, NoReturn

from fastapi import APIRouter, BackgroundTasks, Depends, Query, Request, Response, status

from app.core.config import Settings, get_settings
from app.core.errors import ApiError
from app.db.session import get_db_session
from app.jobs.scryfall_sync import run_scheduled_scryfall_sync
from app.modules.admin import services as admin_services
from app.modules.admin.midseason_import import (
    MAX_FILE_BYTES,
    ImportDbSession,
    ImportReadDbSession,
    MainImportNotFoundError,
    MainImportValidationError,
    apply_main_import,
    discard_main_import,
    finalize_main_import,
    load_main_import_status,
    map_imported_placeholder,
    parse_multipart_import_files,
    preview_imported_pool,
    preview_main_import,
    replace_imported_pool,
)
from app.modules.admin.schemas import (
    AdminAccountInviteRequest,
    AdminAccountInviteResponse,
    AdminAuditLogListResponse,
    AdminAuditLogResponse,
    AdminConfirmedActionRequest,
    AdminCreateRoleRequest,
    AdminHealthResponse,
    AdminMemberListResponse,
    AdminMemberResponse,
    AdminPaginationResponse,
    AdminPermissionResponse,
    AdminPlaceholderMappingRequest,
    AdminRbacPermissionsResponse,
    AdminRbacRolesResponse,
    AdminRoleEnvelope,
    AdminRolePermissionRequest,
    AdminRoleResponse,
    AdminScryfallSyncRunResponse,
    AdminScryfallSyncStatusResponse,
    AdminUserRoleRequest,
    AdminUserRolesResponse,
)
from app.modules.auth.dependencies import (
    get_email_sender,
    request_context_from_request,
    require_admin_user,
)
from app.modules.auth.email import EmailDeliveryError, EmailPreview, EmailSender
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.scryfall_sync import ScryfallSyncLockUnavailableError

router = APIRouter(prefix="/admin", tags=["admin"])


def _raise_rbac_api_error(exc: admin_services.AdminRbacServiceError) -> NoReturn:
    raise ApiError(status_code=exc.status_code, code=exc.code, message=exc.message) from exc


async def _send_account_email(email_sender: EmailSender, preview: EmailPreview) -> None:
    try:
        await email_sender.send_account_action_email(preview)
    except EmailDeliveryError as exc:
        raise ApiError(
            status_code=status.HTTP_502_BAD_GATEWAY,
            code="email_send_failed",
            message="Email delivery failed.",
        ) from exc


def _normalized_query(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    return normalized or None


@router.get("/rbac/roles")
async def list_rbac_roles(
    _context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminRbacRolesResponse:
    role_views = await admin_services.list_role_views(db)
    return AdminRbacRolesResponse(
        roles=[
            AdminRoleResponse.from_role(role=view.role, permissions=view.permissions)
            for view in role_views
        ],
    )


@router.get("/rbac/permissions")
async def list_rbac_permissions(
    _context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminRbacPermissionsResponse:
    permissions = await admin_services.list_permissions(db)
    return AdminRbacPermissionsResponse(
        permissions=[
            AdminPermissionResponse.from_permission(permission)
            for permission in permissions
        ],
    )


@router.post("/rbac/roles", status_code=status.HTTP_201_CREATED)
async def create_rbac_role(
    payload: AdminCreateRoleRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminRoleEnvelope:
    request_context = request_context_from_request(request)
    try:
        view = await admin_services.create_custom_role(
            db,
            actor_user_id=context.user.id,
            slug=payload.slug,
            display_name=payload.display_name,
            description=payload.description,
            request_id=request_context.request_id,
        )
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    return AdminRoleEnvelope(
        role=AdminRoleResponse.from_role(role=view.role, permissions=view.permissions)
    )


@router.delete("/rbac/roles/{role_slug}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_rbac_role(
    role_slug: str,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> Response:
    request_context = request_context_from_request(request)
    try:
        await admin_services.delete_role(
            db,
            actor_user_id=context.user.id,
            role_slug=role_slug,
            request_id=request_context.request_id,
        )
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/rbac/roles/{role_slug}/permissions")
async def grant_rbac_role_permission(
    role_slug: str,
    payload: AdminRolePermissionRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminRoleEnvelope:
    request_context = request_context_from_request(request)
    try:
        view = await admin_services.grant_role_permission(
            db,
            actor_user_id=context.user.id,
            role_slug=role_slug,
            permission_key=payload.permission_key,
            request_id=request_context.request_id,
        )
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    return AdminRoleEnvelope(
        role=AdminRoleResponse.from_role(role=view.role, permissions=view.permissions)
    )


@router.delete("/rbac/roles/{role_slug}/permissions/{permission_key}")
async def revoke_rbac_role_permission(
    role_slug: str,
    permission_key: str,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminRoleEnvelope:
    request_context = request_context_from_request(request)
    try:
        view = await admin_services.revoke_role_permission(
            db,
            actor_user_id=context.user.id,
            role_slug=role_slug,
            permission_key=permission_key,
            request_id=request_context.request_id,
        )
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    return AdminRoleEnvelope(
        role=AdminRoleResponse.from_role(role=view.role, permissions=view.permissions)
    )


@router.get("/rbac/users/{user_id}/roles")
async def list_rbac_user_roles(
    user_id: uuid.UUID,
    _context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminUserRolesResponse:
    try:
        view = await admin_services.list_user_roles(db, user_id=user_id)
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    return AdminUserRolesResponse(user_id=view.user_id, roles=list(view.roles))


@router.post("/rbac/users/{user_id}/roles")
async def grant_rbac_user_role(
    user_id: uuid.UUID,
    payload: AdminUserRoleRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminUserRolesResponse:
    request_context = request_context_from_request(request)
    try:
        view = await admin_services.grant_user_role(
            db,
            actor_user_id=context.user.id,
            user_id=user_id,
            role_slug=payload.role_slug,
            request_id=request_context.request_id,
        )
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    return AdminUserRolesResponse(user_id=view.user_id, roles=list(view.roles))


@router.delete("/rbac/users/{user_id}/roles/{role_slug}")
async def revoke_rbac_user_role(
    user_id: uuid.UUID,
    role_slug: str,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminUserRolesResponse:
    request_context = request_context_from_request(request)
    try:
        view = await admin_services.revoke_user_role(
            db,
            actor_user_id=context.user.id,
            user_id=user_id,
            role_slug=role_slug,
            request_id=request_context.request_id,
        )
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    return AdminUserRolesResponse(user_id=view.user_id, roles=list(view.roles))


@router.post("/account-invites", status_code=status.HTTP_202_ACCEPTED)
async def create_admin_account_invite(
    payload: AdminAccountInviteRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
    email_sender: EmailSender = Depends(get_email_sender),
) -> AdminAccountInviteResponse:
    request_context = request_context_from_request(request)
    try:
        preview = await admin_services.create_account_invite(
            db,
            actor_user_id=context.user.id,
            email=payload.email,
            invitation_base_url=settings.frontend_base_url,
            request_context=request_context,
            commit=False,
        )
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    try:
        await _send_account_email(email_sender, preview)
    except ApiError:
        await db.rollback()
        raise
    await db.commit()
    return AdminAccountInviteResponse(email=preview.recipient_email, expires_at=preview.expires_at)


@router.delete("/account-invites/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_admin_account_invite(
    user_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> Response:
    request_context = request_context_from_request(request)
    try:
        await admin_services.delete_account_invite(
            db,
            actor_user_id=context.user.id,
            user_id=user_id,
            request_context=request_context,
        )
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/members")
async def list_admin_members(
    query: Annotated[str | None, Query(max_length=120)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
    _context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminMemberListResponse:
    page = await admin_services.list_admin_members(
        db,
        query=_normalized_query(query),
        limit=limit,
        offset=offset,
    )
    return AdminMemberListResponse(
        items=[
            AdminMemberResponse.from_member_view(
                user=view.user,
                roles=view.roles,
                effective_permissions=view.effective_permissions,
            )
            for view in page.results
        ],
        pagination=AdminPaginationResponse(
            limit=page.limit,
            offset=page.offset,
            has_more=page.has_more,
        ),
    )


@router.post("/members/{user_id}/roles")
async def grant_admin_member_role(
    user_id: uuid.UUID,
    payload: AdminUserRoleRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminUserRolesResponse:
    request_context = request_context_from_request(request)
    try:
        view = await admin_services.grant_user_role(
            db,
            actor_user_id=context.user.id,
            user_id=user_id,
            role_slug=payload.role_slug,
            request_id=request_context.request_id,
        )
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    return AdminUserRolesResponse(user_id=view.user_id, roles=list(view.roles))


@router.delete("/members/{user_id}/roles/{role_slug}")
async def revoke_admin_member_role(
    user_id: uuid.UUID,
    role_slug: str,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminUserRolesResponse:
    request_context = request_context_from_request(request)
    try:
        view = await admin_services.revoke_user_role(
            db,
            actor_user_id=context.user.id,
            user_id=user_id,
            role_slug=role_slug,
            request_id=request_context.request_id,
        )
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    return AdminUserRolesResponse(user_id=view.user_id, roles=list(view.roles))


@router.get("/audit-logs")
async def list_admin_audit_logs(
    outcome: Annotated[str | None, Query(max_length=40)] = None,
    query: Annotated[str | None, Query(max_length=160)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
    _context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminAuditLogListResponse:
    try:
        page = await admin_services.list_admin_audit_logs(
            db,
            outcome=_normalized_query(outcome),
            query=_normalized_query(query),
            limit=limit,
            offset=offset,
        )
    except admin_services.AdminRbacServiceError as exc:
        _raise_rbac_api_error(exc)
    return AdminAuditLogListResponse(
        items=[AdminAuditLogResponse.from_audit_log(audit_log) for audit_log in page.results],
        pagination=AdminPaginationResponse(
            limit=page.limit,
            offset=page.offset,
            has_more=page.has_more,
        ),
    )


@router.get("/health")
async def load_admin_health(
    _context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
) -> AdminHealthResponse:
    health = await admin_services.load_admin_health(db)
    return AdminHealthResponse(
        overall_status=health.overall_status,
        database_status=health.database_status,
        connection_status=health.connection_status,
        recent_error_count=health.recent_error_count,
        recent_warning_count=health.recent_warning_count,
        last_checked_at=health.last_checked_at,
        latest_sync_status=health.latest_sync_status,
        latest_sync_finished_at=health.latest_sync_finished_at,
    )


@router.get("/scryfall-sync")
async def get_scryfall_sync_status(
    _context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: admin_services.AdminDbSession = Depends(get_db_session),
    settings: Settings = Depends(get_settings),
) -> AdminScryfallSyncStatusResponse:
    latest_run = await admin_services.load_latest_scryfall_sync_run(db)
    try:
        is_running = await admin_services.scryfall_sync_is_running()
    except ScryfallSyncLockUnavailableError as exc:
        raise ApiError(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            code="scryfall_sync_lock_unavailable",
            message="Scryfall sync lock is unavailable.",
        ) from exc

    return AdminScryfallSyncStatusResponse(
        is_running=is_running,
        sync_mode=settings.scryfall_sync_mode,
        latest_run=(
            AdminScryfallSyncRunResponse.from_run(latest_run)
            if latest_run is not None
            else None
        ),
    )


@router.post("/scryfall-sync", status_code=status.HTTP_202_ACCEPTED)
async def trigger_scryfall_sync(
    background_tasks: BackgroundTasks,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
) -> Response:
    try:
        is_running = await admin_services.scryfall_sync_is_running()
    except ScryfallSyncLockUnavailableError as exc:
        raise ApiError(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            code="scryfall_sync_lock_unavailable",
            message="Scryfall sync lock is unavailable.",
        ) from exc
    if is_running:
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code="scryfall_sync_already_running",
            message="A Scryfall sync is already running.",
        )

    # The import takes minutes, past Cloudflare's 100 s request limit, so it runs after the reply.
    # The sync lock still guards it: a second click that wins the race is skipped and logged.
    background_tasks.add_task(run_scheduled_scryfall_sync, started_by_user_id=context.user.id)
    return Response(status_code=status.HTTP_202_ACCEPTED)


async def _read_bounded_body(
    request: Request,
    *,
    limit: int,
    message: str,
) -> bytes:
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > limit:
            raise ApiError(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                code="import_file_too_large",
                message=message,
            )
    return bytes(body)


async def _read_bounded_pool_body(request: Request) -> bytes:
    return await _read_bounded_body(
        request,
        limit=MAX_FILE_BYTES,
        message="Card pool file exceeds size limit.",
    )


async def _read_bounded_main_import_body(request: Request) -> bytes:
    return await _read_bounded_body(
        request,
        limit=(MAX_FILE_BYTES * 4) + 100_000,
        message="Import request exceeds size limit.",
    )


@router.post("/midseason-import/preview")
async def preview_midseason_import(
    request: Request,
    _context: AuthenticatedSessionContext = Depends(require_admin_user),
) -> dict[str, object]:
    try:
        files = parse_multipart_import_files(
            request.headers.get("content-type", ""),
            await _read_bounded_main_import_body(request),
        )
    except ValueError as exc:
        raise ApiError(
            status_code=status.HTTP_400_BAD_REQUEST,
            code="invalid_import_upload",
            message=str(exc),
        ) from exc
    preview = preview_main_import(files)
    return {
        "digest": preview.digest,
        "is_valid": preview.is_valid,
        "aggregates": preview.aggregates,
        "errors": [
            {
                "file": error.file,
                "row": error.row,
                "code": error.code,
                "message": error.message,
            }
            for error in preview.errors
        ],
    }


@router.post("/midseason-import/{import_id}/discard")
async def discard_midseason_import(
    import_id: uuid.UUID,
    _payload: AdminConfirmedActionRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: ImportDbSession = Depends(get_db_session),
) -> dict[str, object]:
    try:
        result = await discard_main_import(
            db,
            import_id=import_id,
            actor_user_id=context.user.id,
            request_id=request_context_from_request(request).request_id,
        )
    except MainImportNotFoundError as exc:
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="midseason_import_not_found",
            message="Midseason import not found.",
        ) from exc
    except MainImportValidationError as exc:
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code=exc.code,
            message=str(exc),
        ) from exc
    return {"import_id": result.import_id, "season_id": result.season_id}


@router.post("/midseason-import/{import_id}/finalize")
async def finalize_midseason_import(
    import_id: uuid.UUID,
    _payload: AdminConfirmedActionRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: ImportDbSession = Depends(get_db_session),
) -> dict[str, object]:
    try:
        result = await finalize_main_import(
            db,
            import_id=import_id,
            actor_user_id=context.user.id,
            request_id=request_context_from_request(request).request_id,
        )
    except MainImportNotFoundError as exc:
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="midseason_import_not_found",
            message="Midseason import not found.",
        ) from exc
    except MainImportValidationError as exc:
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code=exc.code,
            message=str(exc),
        ) from exc
    return {
        "import_id": result.import_id,
        "season_id": result.season_id,
        "idempotent": result.idempotent,
    }


@router.post("/midseason-import/players/{import_player_id}/map")
async def map_midseason_import_placeholder(
    import_player_id: uuid.UUID,
    payload: AdminPlaceholderMappingRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: ImportDbSession = Depends(get_db_session),
) -> dict[str, object]:
    try:
        result = await map_imported_placeholder(
            db,
            import_player_id=import_player_id,
            target_user_id=payload.target_user_id,
            actor_user_id=context.user.id,
            request_id=request_context_from_request(request).request_id,
        )
    except MainImportNotFoundError as exc:
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="midseason_import_player_not_found",
            message="Midseason import player not found.",
        ) from exc
    except MainImportValidationError as exc:
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code=exc.code,
            message=str(exc),
        ) from exc
    return {
        "import_player_id": result.import_player_id,
        "target_user_id": result.target_user_id,
        "idempotent": result.idempotent,
    }


@router.post("/midseason-import/players/{import_player_id}/pool/preview")
async def preview_midseason_import_pool(
    import_player_id: uuid.UUID,
    request: Request,
    _context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: ImportReadDbSession = Depends(get_db_session),
) -> dict[str, object]:
    try:
        preview = await preview_imported_pool(
            db,
            import_player_id=import_player_id,
            content=await _read_bounded_pool_body(request),
        )
    except MainImportNotFoundError as exc:
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="midseason_import_player_not_found",
            message="Midseason import player not found.",
        ) from exc
    except MainImportValidationError as exc:
        raise ApiError(
            status_code=status.HTTP_409_CONFLICT,
            code=exc.code,
            message=str(exc),
        ) from exc
    return {
        "digest": preview.digest,
        "is_valid": preview.is_valid,
        "diff": preview.diff,
        "total_quantity": sum(preview.quantities.values()),
        "errors": [
            {
                "file": error.file,
                "row": error.row,
                "code": error.code,
                "message": error.message,
            }
            for error in preview.errors
        ],
    }


@router.post("/midseason-import/players/{import_player_id}/pool/apply")
async def apply_midseason_import_pool(
    import_player_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: ImportDbSession = Depends(get_db_session),
) -> dict[str, object]:
    expected_digest = request.headers.get("x-import-digest", "").casefold()
    if len(expected_digest) != 64 or any(
        character not in "0123456789abcdef" for character in expected_digest
    ):
        raise ApiError(
            status_code=status.HTTP_400_BAD_REQUEST,
            code="invalid_import_digest",
            message="Valid import preview digest is required.",
        )
    try:
        result = await replace_imported_pool(
            db,
            import_player_id=import_player_id,
            content=await _read_bounded_pool_body(request),
            expected_digest=expected_digest,
            actor_user_id=context.user.id,
            request_id=request_context_from_request(request).request_id,
        )
    except MainImportNotFoundError as exc:
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="midseason_import_player_not_found",
            message="Midseason import player not found.",
        ) from exc
    except MainImportValidationError as exc:
        conflict_codes = {
            "import_digest_mismatch",
            "import_finalized",
            "import_player_conflict",
            "pool_import_conflict",
        }
        raise ApiError(
            status_code=(
                status.HTTP_409_CONFLICT
                if exc.code in conflict_codes
                else status.HTTP_400_BAD_REQUEST
            ),
            code=exc.code,
            message=str(exc),
        ) from exc
    return {
        "digest": result.digest,
        "diff": result.diff,
        "idempotent": result.idempotent,
    }


@router.post("/midseason-import/apply", status_code=status.HTTP_201_CREATED)
async def apply_midseason_import(
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: ImportDbSession = Depends(get_db_session),
) -> dict[str, object]:
    expected_digest = request.headers.get("x-import-digest", "").casefold()
    if len(expected_digest) != 64 or any(
        character not in "0123456789abcdef" for character in expected_digest
    ):
        raise ApiError(
            status_code=status.HTTP_400_BAD_REQUEST,
            code="invalid_import_digest",
            message="Valid import preview digest is required.",
        )
    try:
        files = parse_multipart_import_files(
            request.headers.get("content-type", ""),
            await _read_bounded_main_import_body(request),
        )
        result = await apply_main_import(
            db,
            files=files,
            expected_digest=expected_digest,
            actor_user_id=context.user.id,
            request_id=request_context_from_request(request).request_id,
        )
    except ValueError as exc:
        if isinstance(exc, MainImportValidationError):
            conflict_codes = {
                "duplicate_import",
                "import_conflict",
                "import_digest_mismatch",
                "player_identity_conflict",
                "season_conflict",
            }
            error_status = (
                status.HTTP_409_CONFLICT
                if exc.code in conflict_codes
                else status.HTTP_400_BAD_REQUEST
            )
            code = exc.code
            message = str(exc)
        else:
            error_status = status.HTTP_400_BAD_REQUEST
            code = "invalid_import_upload"
            message = str(exc)
        raise ApiError(status_code=error_status, code=code, message=message) from exc
    return {
        "import_id": result.import_id,
        "season_id": result.season_id,
        "status": "awaiting_pools",
    }


@router.get("/midseason-import/{import_id}/status")
async def get_midseason_import_status(
    import_id: uuid.UUID,
    _context: AuthenticatedSessionContext = Depends(require_admin_user),
    db: ImportReadDbSession = Depends(get_db_session),
) -> dict[str, object]:
    try:
        import_status = await load_main_import_status(db, import_id=import_id)
    except MainImportNotFoundError as exc:
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="midseason_import_not_found",
            message="Midseason import not found.",
        ) from exc
    return {
        "import_id": import_status.import_id,
        "season_id": import_status.season_id,
        "season_name": import_status.season_name,
        "status": import_status.status,
        "player_count": import_status.player_count,
        "pool_uploaded_count": import_status.pool_uploaded_count,
        "pool_pending_count": import_status.pool_pending_count,
        "can_finalize": import_status.can_finalize,
        "players": [
            {
                "import_player_id": player.import_player_id,
                "participant_id": player.participant_id,
                "player_key": player.player_key,
                "display_name": player.display_name,
                "is_placeholder": player.is_placeholder,
                "is_mapped": player.is_mapped,
                "pool_uploaded": player.pool_uploaded,
                "pool_uploaded_at": player.pool_uploaded_at,
            }
            for player in import_status.players
        ],
        "created_at": import_status.created_at,
        "finalized_at": import_status.finalized_at,
    }


__all__ = ["router"]
