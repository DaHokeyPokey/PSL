from __future__ import annotations

import uuid
from typing import NoReturn

from fastapi import APIRouter, Depends, Request, Response, status

from app.core.errors import ApiError
from app.db.session import get_db_session
from app.jobs.scryfall_sync import run_scryfall_sync_job
from app.modules.admin import services as admin_services
from app.modules.admin.schemas import (
    AdminCreateRoleRequest,
    AdminPermissionResponse,
    AdminRbacPermissionsResponse,
    AdminRbacRolesResponse,
    AdminRoleEnvelope,
    AdminRolePermissionRequest,
    AdminRoleResponse,
    AdminScryfallSyncRunEnvelope,
    AdminScryfallSyncRunResponse,
    AdminScryfallSyncStatusResponse,
    AdminUserRoleRequest,
    AdminUserRolesResponse,
)
from app.modules.auth.dependencies import request_context_from_request, require_admin_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.scryfall_sync import ScryfallSyncAlreadyRunningError

router = APIRouter(prefix="/admin", tags=["admin"])


def _raise_rbac_api_error(exc: admin_services.AdminRbacServiceError) -> NoReturn:
    raise ApiError(status_code=exc.status_code, code=exc.code, message=exc.message) from exc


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
