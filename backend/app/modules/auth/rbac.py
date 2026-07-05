from __future__ import annotations

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol, cast

from sqlalchemy import select

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole, ModulePermission, Role, RolePermission, UserRole
from app.modules.users.models import User, UserStatus

ADMIN_ROLE_SLUG = GlobalRole.ADMIN.value
COMMISSIONER_ROLE_SLUG = "commissioner"
MEMBER_ROLE_SLUG = "member"
PERMISSION_ACTIONS = ("read", "write", "*")
ADMIN_ONLY_MODULES = frozenset(
    {
        "audit",
        "role_management",
        "scryfall_sync",
        "site_health",
        "user_management",
    }
)


@dataclass(frozen=True, kw_only=True)
class BuiltInRoleDefinition:
    slug: str
    display_name: str
    description: str
    is_protected: bool = False
    is_default: bool = False
    is_admin_role: bool = False


@dataclass(frozen=True, kw_only=True)
class ModulePermissionDefinition:
    module_name: str
    description: str
    is_admin_only: bool = False


@dataclass(frozen=True, kw_only=True)
class UserRbacState:
    roles: tuple[str, ...]
    permissions: tuple[str, ...]


@dataclass(frozen=True, kw_only=True)
class CatalogSyncResult:
    roles_created: int = 0
    permissions_created: int = 0
    role_permissions_created: int = 0
    role_permissions_restored: int = 0
    member_roles_backfilled: int = 0


class RbacDbSession(Protocol):
    def add(self, value: object) -> None:
        pass

    async def execute(self, statement: Any) -> Any:
        pass

    async def flush(self) -> None:
        pass


BUILT_IN_ROLES: tuple[BuiltInRoleDefinition, ...] = (
    BuiltInRoleDefinition(
        slug=ADMIN_ROLE_SLUG,
        display_name="Admin",
        description="Protected recovery role with all catalog permissions.",
        is_protected=True,
        is_admin_role=True,
    ),
    BuiltInRoleDefinition(
        slug=MEMBER_ROLE_SLUG,
        display_name="Member",
        description="Protected default role for active verified users.",
        is_protected=True,
        is_default=True,
    ),
    BuiltInRoleDefinition(
        slug=COMMISSIONER_ROLE_SLUG,
        display_name="Commissioner",
        description="Global season-management role assigned by Admin.",
    ),
)

INITIAL_MODULES: tuple[ModulePermissionDefinition, ...] = (
    ModulePermissionDefinition(
        module_name="user_dashboard",
        description="User dashboard access.",
    ),
    ModulePermissionDefinition(
        module_name="profile_vault",
        description="Profile vault access.",
    ),
    ModulePermissionDefinition(
        module_name="season_vault",
        description="Season vault access.",
    ),
    ModulePermissionDefinition(
        module_name="profile_decks",
        description="Profile deck access.",
    ),
    ModulePermissionDefinition(
        module_name="season_decks",
        description="Season deck access.",
    ),
    ModulePermissionDefinition(
        module_name="season_overview",
        description="Season overview access.",
    ),
    ModulePermissionDefinition(
        module_name="season_settings",
        description="Season settings access.",
    ),
    ModulePermissionDefinition(
        module_name="season_lifecycle",
        description="Season lifecycle access.",
    ),
    ModulePermissionDefinition(
        module_name="season_invites",
        description="Season invite access.",
    ),
    ModulePermissionDefinition(module_name="schedule", description="Schedule access."),
    ModulePermissionDefinition(module_name="matches", description="Match access."),
    ModulePermissionDefinition(module_name="results", description="Result access."),
    ModulePermissionDefinition(module_name="playoffs", description="Playoff access."),
    ModulePermissionDefinition(module_name="standings", description="Standings access."),
    ModulePermissionDefinition(
        module_name="scryfall_sync",
        description="Scryfall sync administration.",
        is_admin_only=True,
    ),
    ModulePermissionDefinition(
        module_name="user_management",
        description="User management administration.",
        is_admin_only=True,
    ),
    ModulePermissionDefinition(
        module_name="role_management",
        description="Role and permission administration.",
        is_admin_only=True,
    ),
    ModulePermissionDefinition(
        module_name="audit",
        description="Audit log administration.",
        is_admin_only=True,
    ),
    ModulePermissionDefinition(
        module_name="site_health",
        description="Site health administration.",
        is_admin_only=True,
    ),
)

MEMBER_BASELINE_PERMISSIONS = frozenset(
    {
        "matches.read",
        "playoffs.read",
        "profile_decks.read",
        "profile_decks.write",
        "profile_vault.read",
        "profile_vault.write",
        "results.read",
        "results.write",
        "schedule.read",
        "season_decks.read",
        "season_decks.write",
        "season_invites.read",
        "season_overview.read",
        "season_vault.read",
        "season_vault.write",
        "standings.read",
        "user_dashboard.read",
    }
)

COMMISSIONER_BASELINE_PERMISSIONS = frozenset(
    {
        "matches.write",
        "playoffs.write",
        "results.write",
        "schedule.write",
        "season_decks.read",
        "season_invites.write",
        "season_lifecycle.write",
        "season_overview.write",
        "season_settings.write",
        "season_vault.read",
        "season_vault.write",
        "standings.read",
    }
)


def normalize_role_slug(value: str) -> str:
    return value.strip().casefold().replace("-", "_").replace(" ", "_")


def normalize_permission_key(value: str) -> str:
    return value.strip().casefold().replace("-", "_").replace(" ", "_")


def permission_matches(held_permission: str, required_permission: str) -> bool:
    held = normalize_permission_key(held_permission)
    required = normalize_permission_key(required_permission)
    if held == required:
        return True
    if held == f"{ADMIN_ROLE_SLUG}.*":
        return True

    module_name, separator, action = required.partition(".")
    if not separator or not module_name or not action:
        return False

    if held == f"{module_name}.*":
        return True
    return action == "read" and held == f"{module_name}.write"


def has_permission(permissions: Iterable[str], required_permission: str) -> bool:
    return any(
        permission_matches(held_permission, required_permission)
        for held_permission in permissions
    )


def global_roles_from_role_slugs(role_slugs: Iterable[str]) -> tuple[GlobalRole, ...]:
    roles: list[GlobalRole] = []
    for role_slug in role_slugs:
        try:
            roles.append(GlobalRole(role_slug))
        except ValueError:
            continue
    return tuple(roles)


def _permission_display_name(module_name: str, action: str) -> str:
    module_label = module_name.replace("_", " ").title()
    action_label = "All" if action == "*" else action.title()
    return f"{module_label} {action_label}"


def _permission_key(module_name: str, action: str) -> str:
    return f"{module_name}.{action}"


async def _load_role_by_slug(
    db: RbacDbSession,
    *,
    role_slug: str,
) -> Role | None:
    result = await db.execute(select(Role).where(Role.slug == normalize_role_slug(role_slug)))
    return cast(Role | None, result.scalars().first())


async def _load_user_role(
    db: RbacDbSession,
    *,
    user_id: uuid.UUID,
    role_id: uuid.UUID,
) -> UserRole | None:
    result = await db.execute(
        select(UserRole).where(
            UserRole.user_id == user_id,
            UserRole.role_id == role_id,
        )
    )
    return cast(UserRole | None, result.scalars().first())


async def load_user_rbac_state(
    db: RbacDbSession,
    *,
    user_id: uuid.UUID,
) -> UserRbacState:
    roles_result = await db.execute(
        select(Role).join(UserRole, UserRole.role_id == Role.id).where(
            UserRole.user_id == user_id,
            UserRole.revoked_at.is_(None),
            Role.deleted_at.is_(None),
        )
    )
    role_slugs = tuple(sorted({role.slug for role in roles_result.scalars().all()}))

    permissions_result = await db.execute(
        select(ModulePermission.permission_key)
        .join(RolePermission, RolePermission.permission_id == ModulePermission.id)
        .join(Role, Role.id == RolePermission.role_id)
        .join(UserRole, UserRole.role_id == Role.id)
        .where(
            UserRole.user_id == user_id,
            UserRole.revoked_at.is_(None),
            RolePermission.revoked_at.is_(None),
            Role.deleted_at.is_(None),
        )
    )
    permissions = tuple(sorted(set(permissions_result.scalars().all())))
    return UserRbacState(roles=role_slugs, permissions=permissions)


async def ensure_user_role(
    db: RbacDbSession,
    *,
    user_id: uuid.UUID,
    role_slug: str,
    actor_user_id: uuid.UUID | None = None,
    reason: str,
    audit: bool,
    allow_catalog_sync: bool = True,
    now: datetime | None = None,
) -> bool:
    normalized_role_slug = normalize_role_slug(role_slug)
    role = await _load_role_by_slug(db, role_slug=normalized_role_slug)
    if role is None and allow_catalog_sync:
        await sync_rbac_catalog(db, include_member_backfill=False)
        role = await _load_role_by_slug(db, role_slug=normalized_role_slug)
    if role is None:
        raise RuntimeError(f"Missing RBAC role: {normalized_role_slug}")

    timestamp = now or utc_now()
    user_role = await _load_user_role(db, user_id=user_id, role_id=role.id)
    changed = False
    if user_role is None:
        db.add(
            UserRole(
                id=uuid.uuid4(),
                user_id=user_id,
                role_id=role.id,
                granted_by_user_id=actor_user_id,
                granted_at=timestamp,
            )
        )
        changed = True
    elif user_role.revoked_at is not None:
        user_role.revoked_at = None
        user_role.revoked_by_user_id = None
        user_role.granted_by_user_id = actor_user_id
        user_role.granted_at = timestamp
        changed = True

    if changed:
        await db.flush()
        if audit:
            await write_audit_event(
                db,
                action="role.user_role_grant",
                outcome=AuditOutcome.SUCCEEDED,
                actor_user_id=actor_user_id,
                resource_type="user",
                resource_id=user_id,
                metadata={"reason": reason, "role": normalized_role_slug},
            )
    return changed


async def ensure_member_role_for_verified_user(
    db: RbacDbSession,
    *,
    user: User,
    reason: str,
    audit: bool,
) -> bool:
    if user.status is not UserStatus.ACTIVE or user.email_verified_at is None:
        return False
    return await ensure_user_role(
        db,
        user_id=user.id,
        role_slug=MEMBER_ROLE_SLUG,
        actor_user_id=user.id,
        reason=reason,
        audit=audit,
    )


async def _sync_roles(db: RbacDbSession) -> tuple[dict[str, Role], int]:
    role_slugs = [role.slug for role in BUILT_IN_ROLES]
    result = await db.execute(select(Role).where(Role.slug.in_(role_slugs)))
    roles_by_slug = {role.slug: role for role in result.scalars().all()}
    created = 0

    for role_definition in BUILT_IN_ROLES:
        role = roles_by_slug.get(role_definition.slug)
        if role is None:
            role = Role(
                id=uuid.uuid4(),
                slug=role_definition.slug,
                display_name=role_definition.display_name,
                description=role_definition.description,
                is_protected=role_definition.is_protected,
                is_system=True,
                is_default=role_definition.is_default,
                is_admin_role=role_definition.is_admin_role,
            )
            db.add(role)
            roles_by_slug[role.slug] = role
            created += 1
            continue

        role.display_name = role_definition.display_name
        role.description = role_definition.description
        role.is_protected = role_definition.is_protected
        role.is_system = True
        role.is_default = role_definition.is_default
        role.is_admin_role = role_definition.is_admin_role
        role.deleted_at = None

    await db.flush()
    return roles_by_slug, created


async def _sync_permissions(db: RbacDbSession) -> tuple[dict[str, ModulePermission], int]:
    permission_keys = [
        _permission_key(module.module_name, action)
        for module in INITIAL_MODULES
        for action in PERMISSION_ACTIONS
    ]
    result = await db.execute(
        select(ModulePermission).where(ModulePermission.permission_key.in_(permission_keys))
    )
    permissions_by_key = {
        permission.permission_key: permission
        for permission in result.scalars().all()
    }
    created = 0

    for module in INITIAL_MODULES:
        for action in PERMISSION_ACTIONS:
            permission_key = _permission_key(module.module_name, action)
            is_wildcard = action == "*"
            permission = permissions_by_key.get(permission_key)
            if permission is None:
                permission = ModulePermission(
                    id=uuid.uuid4(),
                    module_name=module.module_name,
                    action=action,
                    permission_key=permission_key,
                    display_name=_permission_display_name(module.module_name, action),
                    description=module.description,
                    is_wildcard=is_wildcard,
                    is_admin_only=module.is_admin_only,
                    is_assignable=not is_wildcard and not module.is_admin_only,
                )
                db.add(permission)
                permissions_by_key[permission_key] = permission
                created += 1
                continue

            permission.display_name = _permission_display_name(module.module_name, action)
            permission.description = module.description
            permission.is_wildcard = is_wildcard
            permission.is_admin_only = module.is_admin_only
            permission.is_assignable = not is_wildcard and not module.is_admin_only

    await db.flush()
    return permissions_by_key, created


async def _sync_role_permissions(
    db: RbacDbSession,
    *,
    role: Role,
    permissions_by_key: dict[str, ModulePermission],
    permission_keys: Iterable[str],
    restore_revoked: bool,
) -> tuple[int, int]:
    target_permissions = [
        permissions_by_key[permission_key]
        for permission_key in sorted(set(permission_keys))
        if permission_key in permissions_by_key
    ]
    if not target_permissions:
        return 0, 0

    result = await db.execute(
        select(RolePermission).where(
            RolePermission.role_id == role.id,
            RolePermission.permission_id.in_(
                [permission.id for permission in target_permissions]
            ),
        )
    )
    existing_by_permission_id = {
        role_permission.permission_id: role_permission
        for role_permission in result.scalars().all()
    }
    created = 0
    restored = 0
    timestamp = utc_now()

    for permission in target_permissions:
        role_permission = existing_by_permission_id.get(permission.id)
        if role_permission is None:
            db.add(
                RolePermission(
                    id=uuid.uuid4(),
                    role_id=role.id,
                    permission_id=permission.id,
                    granted_at=timestamp,
                )
            )
            created += 1
        elif restore_revoked and role_permission.revoked_at is not None:
            role_permission.revoked_at = None
            role_permission.revoked_by_user_id = None
            role_permission.granted_at = timestamp
            restored += 1

    await db.flush()
    return created, restored


async def backfill_member_roles_for_verified_users(db: RbacDbSession) -> int:
    result = await db.execute(
        select(User).where(
            User.status == UserStatus.ACTIVE,
            User.email_verified_at.is_not(None),
        )
    )
    users = result.scalars().all()
    backfilled = 0
    for user in users:
        granted = await ensure_user_role(
            db,
            user_id=user.id,
            role_slug=MEMBER_ROLE_SLUG,
            actor_user_id=None,
            reason="rbac_catalog_sync_backfill",
            audit=True,
            allow_catalog_sync=False,
        )
        if granted:
            backfilled += 1
    return backfilled


async def sync_rbac_catalog(
    db: RbacDbSession,
    *,
    include_member_backfill: bool = True,
) -> CatalogSyncResult:
    roles_by_slug, roles_created = await _sync_roles(db)
    permissions_by_key, permissions_created = await _sync_permissions(db)

    admin_wildcards = {
        permission.permission_key
        for permission in permissions_by_key.values()
        if permission.is_wildcard
    }
    admin_created, admin_restored = await _sync_role_permissions(
        db,
        role=roles_by_slug[ADMIN_ROLE_SLUG],
        permissions_by_key=permissions_by_key,
        permission_keys=admin_wildcards,
        restore_revoked=True,
    )
    member_created, member_restored = await _sync_role_permissions(
        db,
        role=roles_by_slug[MEMBER_ROLE_SLUG],
        permissions_by_key=permissions_by_key,
        permission_keys=MEMBER_BASELINE_PERMISSIONS,
        restore_revoked=False,
    )
    commissioner_created, commissioner_restored = await _sync_role_permissions(
        db,
        role=roles_by_slug[COMMISSIONER_ROLE_SLUG],
        permissions_by_key=permissions_by_key,
        permission_keys=COMMISSIONER_BASELINE_PERMISSIONS,
        restore_revoked=False,
    )
    member_roles_backfilled = (
        await backfill_member_roles_for_verified_users(db)
        if include_member_backfill
        else 0
    )

    return CatalogSyncResult(
        roles_created=roles_created,
        permissions_created=permissions_created,
        role_permissions_created=admin_created + member_created + commissioner_created,
        role_permissions_restored=admin_restored + member_restored + commissioner_restored,
        member_roles_backfilled=member_roles_backfilled,
    )


__all__ = [
    "ADMIN_ROLE_SLUG",
    "COMMISSIONER_BASELINE_PERMISSIONS",
    "COMMISSIONER_ROLE_SLUG",
    "CatalogSyncResult",
    "MEMBER_BASELINE_PERMISSIONS",
    "MEMBER_ROLE_SLUG",
    "ModulePermissionDefinition",
    "UserRbacState",
    "backfill_member_roles_for_verified_users",
    "ensure_member_role_for_verified_user",
    "ensure_user_role",
    "global_roles_from_role_slugs",
    "has_permission",
    "load_user_rbac_state",
    "normalize_permission_key",
    "normalize_role_slug",
    "permission_matches",
    "sync_rbac_catalog",
]
