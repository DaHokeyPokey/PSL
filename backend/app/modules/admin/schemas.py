from __future__ import annotations

import uuid
from datetime import datetime
from typing import Self

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.modules.auth.models import ModulePermission, Role
from app.modules.cards.models import ScryfallSyncRun, ScryfallSyncRunStatus


class AdminPermissionResponse(BaseModel):
    id: uuid.UUID
    module_name: str
    action: str
    permission_key: str
    display_name: str
    description: str | None
    is_wildcard: bool
    is_admin_only: bool
    is_assignable: bool

    @classmethod
    def from_permission(cls, permission: ModulePermission) -> Self:
        return cls(
            id=permission.id,
            module_name=permission.module_name,
            action=permission.action,
            permission_key=permission.permission_key,
            display_name=permission.display_name,
            description=permission.description,
            is_wildcard=permission.is_wildcard,
            is_admin_only=permission.is_admin_only,
            is_assignable=permission.is_assignable,
        )


class AdminRoleResponse(BaseModel):
    id: uuid.UUID
    slug: str
    display_name: str
    description: str | None
    is_protected: bool
    is_system: bool
    is_default: bool
    is_admin_role: bool
    deleted_at: datetime | None
    permissions: list[str]

    @classmethod
    def from_role(cls, *, role: Role, permissions: tuple[str, ...] = ()) -> Self:
        return cls(
            id=role.id,
            slug=role.slug,
            display_name=role.display_name,
            description=role.description,
            is_protected=role.is_protected,
            is_system=role.is_system,
            is_default=role.is_default,
            is_admin_role=role.is_admin_role,
            deleted_at=role.deleted_at,
            permissions=list(permissions),
        )


class AdminRoleEnvelope(BaseModel):
    role: AdminRoleResponse


class AdminRbacRolesResponse(BaseModel):
    roles: list[AdminRoleResponse]


class AdminRbacPermissionsResponse(BaseModel):
    permissions: list[AdminPermissionResponse]


class AdminCreateRoleRequest(BaseModel):
    slug: str = Field(min_length=1, max_length=80)
    display_name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=500)

    @field_validator("slug", "display_name")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Value is required.")
        return normalized

    @field_validator("description")
    @classmethod
    def strip_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        return normalized or None


class AdminRolePermissionRequest(BaseModel):
    permission_key: str = Field(min_length=1, max_length=160)

    @field_validator("permission_key")
    @classmethod
    def strip_permission_key(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Permission key is required.")
        return normalized


class AdminUserRoleRequest(BaseModel):
    role_slug: str = Field(min_length=1, max_length=80)

    @field_validator("role_slug")
    @classmethod
    def strip_role_slug(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Role slug is required.")
        return normalized


class AdminUserRolesResponse(BaseModel):
    user_id: uuid.UUID
    roles: list[str]


class AdminScryfallSyncRunResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    status: ScryfallSyncRunStatus
    started_at: datetime
    finished_at: datetime | None
    sets_seen_count: int
    sets_upserted_count: int
    sets_failed_count: int
    cards_seen_count: int
    cards_upserted_count: int
    cards_failed_count: int
    safe_error_summary: str | None

    @classmethod
    def from_run(cls, sync_run: ScryfallSyncRun) -> Self:
        return cls(
            id=sync_run.id,
            status=sync_run.status,
            started_at=sync_run.started_at,
            finished_at=sync_run.finished_at,
            sets_seen_count=sync_run.sets_seen_count,
            sets_upserted_count=sync_run.sets_upserted_count,
            sets_failed_count=sync_run.sets_failed_count,
            cards_seen_count=sync_run.cards_seen_count,
            cards_upserted_count=sync_run.cards_upserted_count,
            cards_failed_count=sync_run.cards_failed_count,
            safe_error_summary=sync_run.safe_error_summary,
        )


class AdminScryfallSyncStatusResponse(BaseModel):
    is_running: bool
    latest_run: AdminScryfallSyncRunResponse | None


class AdminScryfallSyncRunEnvelope(BaseModel):
    run: AdminScryfallSyncRunResponse


__all__ = [
    "AdminCreateRoleRequest",
    "AdminPermissionResponse",
    "AdminRbacPermissionsResponse",
    "AdminRbacRolesResponse",
    "AdminRoleEnvelope",
    "AdminRolePermissionRequest",
    "AdminRoleResponse",
    "AdminScryfallSyncRunEnvelope",
    "AdminScryfallSyncRunResponse",
    "AdminScryfallSyncStatusResponse",
    "AdminUserRoleRequest",
    "AdminUserRolesResponse",
]
