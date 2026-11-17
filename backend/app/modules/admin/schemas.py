from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.modules.admin.services import is_pending_account_invite
from app.modules.audit.models import AuditLog
from app.modules.auth.models import ModulePermission, Role
from app.modules.cards.models import ScryfallSyncRun, ScryfallSyncRunStatus
from app.modules.users.models import User

EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class AdminAccountInviteRequest(BaseModel):
    email: str = Field(min_length=3, max_length=320)

    @field_validator("email")
    @classmethod
    def strip_email(cls, value: str) -> str:
        normalized = value.strip()
        if not EMAIL_PATTERN.fullmatch(normalized.casefold()):
            raise ValueError("Enter a valid email address.")
        return normalized


class AdminConfirmedActionRequest(BaseModel):
    confirmed: Literal[True]


class AdminPlaceholderMappingRequest(BaseModel):
    target_user_id: uuid.UUID
    confirmed: Literal[True]


class AdminAccountInviteResponse(BaseModel):
    email: str
    expires_at: datetime
    message: str = "Signup invite sent."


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


class AdminPaginationResponse(BaseModel):
    limit: int
    offset: int
    has_more: bool


class AdminMemberResponse(BaseModel):
    id: uuid.UUID
    username: str
    display_name: str | None
    status: str
    email_verified: bool
    pending_invite: bool
    # Only pending invites carry their email; the random invite_ username names nobody.
    invite_email: str | None
    last_login_at: datetime | None
    created_at: datetime | None
    roles: list[str]
    effective_permissions: list[str]

    @classmethod
    def from_member_view(
        cls,
        *,
        user: User,
        roles: tuple[str, ...],
        effective_permissions: tuple[str, ...],
    ) -> Self:
        pending_invite = is_pending_account_invite(user)
        return cls(
            id=user.id,
            username=user.username,
            display_name=user.display_name,
            status=user.status.value,
            email_verified=user.email_verified_at is not None,
            pending_invite=pending_invite,
            invite_email=user.email if pending_invite else None,
            last_login_at=user.last_login_at,
            created_at=getattr(user, "created_at", None),
            roles=list(roles),
            effective_permissions=list(effective_permissions),
        )


class AdminMemberListResponse(BaseModel):
    items: list[AdminMemberResponse]
    pagination: AdminPaginationResponse


class AdminAuditLogResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    action: str
    outcome: str
    actor_user_id: uuid.UUID | None
    resource_type: str | None
    resource_id: uuid.UUID | None
    season_id: uuid.UUID | None
    request_id: str | None
    metadata: dict[str, object]
    created_at: datetime

    @classmethod
    def from_audit_log(cls, audit_log: AuditLog) -> Self:
        return cls(
            id=audit_log.id,
            action=audit_log.action,
            outcome=(
                audit_log.outcome.value
                if hasattr(audit_log.outcome, "value")
                else str(audit_log.outcome)
            ),
            actor_user_id=audit_log.actor_user_id,
            resource_type=audit_log.resource_type,
            resource_id=audit_log.resource_id,
            season_id=audit_log.season_id,
            request_id=audit_log.request_id,
            metadata=dict(audit_log.metadata_json),
            created_at=audit_log.created_at,
        )


class AdminAuditLogListResponse(BaseModel):
    items: list[AdminAuditLogResponse]
    pagination: AdminPaginationResponse


class AdminHealthResponse(BaseModel):
    overall_status: str
    database_status: str
    connection_status: str
    recent_error_count: int
    recent_warning_count: int
    last_checked_at: datetime
    latest_sync_status: str | None
    latest_sync_finished_at: datetime | None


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
    sync_mode: str
    latest_run: AdminScryfallSyncRunResponse | None


__all__ = [
    "AdminAuditLogListResponse",
    "AdminAuditLogResponse",
    "AdminConfirmedActionRequest",
    "AdminCreateRoleRequest",
    "AdminHealthResponse",
    "AdminMemberListResponse",
    "AdminMemberResponse",
    "AdminPaginationResponse",
    "AdminPlaceholderMappingRequest",
    "AdminPermissionResponse",
    "AdminRbacPermissionsResponse",
    "AdminRbacRolesResponse",
    "AdminRoleEnvelope",
    "AdminRolePermissionRequest",
    "AdminRoleResponse",
    "AdminScryfallSyncRunResponse",
    "AdminScryfallSyncStatusResponse",
    "AdminUserRoleRequest",
    "AdminUserRolesResponse",
]
