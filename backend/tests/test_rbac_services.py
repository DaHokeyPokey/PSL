from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.audit.models import AuditLog
from app.modules.auth import rbac
from app.modules.auth.models import ModulePermission, Role, RolePermission, UserRole
from app.modules.users.models import User, UserStatus


class FakeScalarResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values

    def first(self) -> object | None:
        return self._values[0] if self._values else None


class FakeExecuteResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self._values)


class FakeSession:
    def __init__(self, execute_results: list[list[object]]) -> None:
        self.execute_results = execute_results
        self.added: list[object] = []
        self.flush_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        del statement
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1


def make_user(*, active: bool = True, verified: bool = True) -> User:
    return User(
        id=uuid.uuid4(),
        email="player@example.com",
        username="player",
        display_name="Player",
        password_hash="$argon2id$hash",
        status=UserStatus.ACTIVE if active else UserStatus.PENDING_VERIFICATION,
        email_verified_at=datetime(2026, 5, 30, 12, 0, tzinfo=UTC) if verified else None,
    )


def test_permission_matching_supports_exact_write_read_module_wildcard_and_admin_wildcard() -> None:
    assert rbac.has_permission(["season_settings.write"], "season_settings.read")
    assert rbac.has_permission(["season_settings.*"], "season_settings.write")
    assert rbac.has_permission(["season_settings.read"], "season_settings.read")
    assert rbac.has_permission(["admin.*"], "season_settings.write")
    assert rbac.has_permission(["admin.*"], "schedule.read")
    assert rbac.has_permission(["admin.*"], "standings.write")

    assert not rbac.has_permission(["season_settings.read"], "season_settings.write")
    assert not rbac.has_permission(["*"], "season_settings.write")
    assert not rbac.has_permission(["season_settings.write"], "season_lifecycle.read")


def test_sync_rbac_catalog_creates_roles_permissions_and_role_boundaries() -> None:
    db = FakeSession(execute_results=[[], [], [], [], [], []])

    result = asyncio.run(rbac.sync_rbac_catalog(cast(AsyncSession, db)))

    assert result.roles_created == 3
    assert result.permissions_created == 57
    assert result.role_permissions_created == 48
    assert result.member_roles_backfilled == 0

    roles = {item.slug: item for item in db.added if isinstance(item, Role)}
    permissions = {
        item.id: item
        for item in db.added
        if isinstance(item, ModulePermission)
    }
    grants = [item for item in db.added if isinstance(item, RolePermission)]
    grant_keys_by_role = {
        role_slug: {
            permissions[grant.permission_id].permission_key
            for grant in grants
            if grant.role_id == role.id
        }
        for role_slug, role in roles.items()
    }

    assert roles["admin"].is_protected is True
    assert roles["member"].is_protected is True
    assert roles["commissioner"].is_protected is False
    assert "season_settings.*" in grant_keys_by_role["admin"]
    assert "season_settings.read" not in grant_keys_by_role["member"]
    assert "season_settings.write" in grant_keys_by_role["commissioner"]
    assert "season_vault.write" in grant_keys_by_role["commissioner"]
    assert all(not key.endswith(".*") for key in grant_keys_by_role["member"])
    assert all(not key.endswith(".*") for key in grant_keys_by_role["commissioner"])
    assert "scryfall_sync.write" not in grant_keys_by_role["commissioner"]


def test_ensure_user_role_creates_role_assignment_and_audit_event() -> None:
    role = Role(
        id=uuid.uuid4(),
        slug="member",
        display_name="Member",
        is_protected=True,
        is_system=True,
        is_default=True,
        is_admin_role=False,
    )
    user_id = uuid.uuid4()
    db = FakeSession(execute_results=[[role], []])

    changed = asyncio.run(
        rbac.ensure_user_role(
            cast(AsyncSession, db),
            user_id=user_id,
            role_slug="member",
            actor_user_id=user_id,
            reason="email_verification",
            audit=True,
        )
    )

    assert changed is True
    created_roles = [item for item in db.added if isinstance(item, UserRole)]
    assert len(created_roles) == 1
    assert created_roles[0].user_id == user_id
    assert created_roles[0].role_id == role.id
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert len(audit_logs) == 1
    assert audit_logs[0].action == "role.user_role_grant"
    assert audit_logs[0].metadata_json == {
        "reason": "email_verification",
        "role": "member",
    }


def test_load_user_rbac_state_returns_roles_and_effective_permissions() -> None:
    user_id = uuid.uuid4()
    admin_role = Role(
        id=uuid.uuid4(),
        slug="admin",
        display_name="Admin",
        is_protected=True,
        is_system=True,
        is_default=False,
        is_admin_role=True,
    )
    member_role = Role(
        id=uuid.uuid4(),
        slug="member",
        display_name="Member",
        is_protected=True,
        is_system=True,
        is_default=True,
        is_admin_role=False,
    )
    db = FakeSession(
        execute_results=[
            [member_role, admin_role],
            ["season_vault.read", "season_vault.read", "season_settings.*"],
        ]
    )

    state = asyncio.run(rbac.load_user_rbac_state(cast(AsyncSession, db), user_id=user_id))

    assert state.roles == ("admin", "member")
    assert state.permissions == ("season_settings.*", "season_vault.read")


def test_member_role_is_not_granted_before_email_verification() -> None:
    db = FakeSession(execute_results=[])
    user = make_user(active=False, verified=False)

    changed = asyncio.run(
        rbac.ensure_member_role_for_verified_user(
            cast(AsyncSession, db),
            user=user,
            reason="email_verification",
            audit=True,
        )
    )

    assert changed is False
    assert db.added == []
