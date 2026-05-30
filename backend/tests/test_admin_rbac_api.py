from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import cast

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db_session
from app.main import app
from app.modules.admin import services as admin_services
from app.modules.audit.models import AuditLog
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole, ModulePermission, Role, RolePermission, UserRole
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.users.models import User, UserStatus


class FakeDb:
    pass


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
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        del statement
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    yield
    app.dependency_overrides.clear()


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


def make_context(*, roles: tuple[GlobalRole, ...] = ()) -> AuthenticatedSessionContext:
    return AuthenticatedSessionContext(user=make_user(), global_roles=roles)


def make_role(
    *,
    slug: str = "scorekeeper",
    protected: bool = False,
    admin: bool = False,
) -> Role:
    return Role(
        id=uuid.uuid4(),
        slug=slug,
        display_name=slug.replace("_", " ").title(),
        description="Role description.",
        is_protected=protected,
        is_system=False,
        is_default=False,
        is_admin_role=admin,
    )


def make_permission(
    *,
    key: str = "results.write",
    wildcard: bool = False,
    admin_only: bool = False,
    assignable: bool = True,
) -> ModulePermission:
    module_name, _, action = key.partition(".")
    return ModulePermission(
        id=uuid.uuid4(),
        module_name=module_name,
        action=action,
        permission_key=key,
        display_name=key.replace("_", " ").replace(".", " ").title(),
        description="Permission description.",
        is_wildcard=wildcard,
        is_admin_only=admin_only,
        is_assignable=assignable,
    )


def test_admin_rbac_roles_requires_admin_role() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    client = TestClient(app)

    response = client.get("/api/v1/admin/rbac/roles")

    assert response.status_code == 403
    assert response.json() == {
        "error": {
            "code": "admin_required",
            "message": "Admin access required.",
        }
    }


def test_create_custom_role_route_returns_safe_role(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    created_role = make_role(slug="scorekeeper")

    async def fake_create_custom_role(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs["actor_user_id"] == actor.user.id
        assert kwargs["slug"] == "Score Keeper"
        assert kwargs["display_name"] == "Score Keeper"
        assert kwargs["description"] == "Can enter match results."
        assert kwargs["request_id"] == "rbac-request"
        return SimpleNamespace(role=created_role, permissions=())

    monkeypatch.setattr(admin_services, "create_custom_role", fake_create_custom_role)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: actor
    client = TestClient(app)

    response = client.post(
        "/api/v1/admin/rbac/roles",
        headers={"X-Request-ID": "rbac-request"},
        json={
            "slug": "Score Keeper",
            "display_name": "Score Keeper",
            "description": "Can enter match results.",
        },
    )

    assert response.status_code == 201
    assert response.json() == {
        "role": {
            "id": str(created_role.id),
            "slug": "scorekeeper",
            "display_name": "Scorekeeper",
            "description": "Role description.",
            "is_protected": False,
            "is_system": False,
            "is_default": False,
            "is_admin_role": False,
            "deleted_at": None,
            "permissions": [],
        }
    }


def test_list_permissions_route_returns_safe_catalog(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    permission = make_permission(key="results.write")

    async def fake_list_permissions(*args: object) -> tuple[ModulePermission, ...]:
        assert args == (fake_db,)
        return (permission,)

    monkeypatch.setattr(admin_services, "list_permissions", fake_list_permissions)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: actor
    client = TestClient(app)

    response = client.get("/api/v1/admin/rbac/permissions")

    assert response.status_code == 200
    assert response.json() == {
        "permissions": [
            {
                "id": str(permission.id),
                "module_name": "results",
                "action": "write",
                "permission_key": "results.write",
                "display_name": "Results Write",
                "description": "Permission description.",
                "is_wildcard": False,
                "is_admin_only": False,
                "is_assignable": True,
            }
        ]
    }


def test_list_roles_route_returns_role_permission_assignments(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    role = make_role(slug="scorekeeper")

    async def fake_list_role_views(*args: object) -> tuple[object, ...]:
        assert args == (fake_db,)
        return (SimpleNamespace(role=role, permissions=("results.write",)),)

    monkeypatch.setattr(admin_services, "list_role_views", fake_list_role_views)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: actor
    client = TestClient(app)

    response = client.get("/api/v1/admin/rbac/roles")

    assert response.status_code == 200
    assert response.json()["roles"] == [
        {
            "id": str(role.id),
            "slug": "scorekeeper",
            "display_name": "Scorekeeper",
            "description": "Role description.",
            "is_protected": False,
            "is_system": False,
            "is_default": False,
            "is_admin_role": False,
            "deleted_at": None,
            "permissions": ["results.write"],
        }
    ]


def test_create_custom_role_normalizes_slug_and_audits() -> None:
    actor_user_id = uuid.uuid4()
    db = FakeSession(execute_results=[[]])

    view = asyncio.run(
        admin_services.create_custom_role(
            cast(AsyncSession, db),
            actor_user_id=actor_user_id,
            slug=" Score Keeper ",
            display_name=" Score Keeper ",
            description=" Can enter match results. ",
            request_id="request-123",
        )
    )

    role = next(item for item in db.added if isinstance(item, Role))
    audit_log = next(item for item in db.added if isinstance(item, AuditLog))
    assert view.role is role
    assert view.permissions == ()
    assert role.slug == "score_keeper"
    assert role.display_name == "Score Keeper"
    assert role.description == "Can enter match results."
    assert role.created_by_user_id == actor_user_id
    assert audit_log.action == "role.create"
    assert audit_log.actor_user_id == actor_user_id
    assert audit_log.request_id == "request-123"
    assert audit_log.metadata_json == {
        "role": "score_keeper",
        "display_name": "Score Keeper",
    }
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_delete_role_soft_deletes_custom_role_and_audits() -> None:
    actor_user_id = uuid.uuid4()
    role = make_role(slug="scorekeeper")
    db = FakeSession(execute_results=[[role]])

    asyncio.run(
        admin_services.delete_role(
            cast(AsyncSession, db),
            actor_user_id=actor_user_id,
            role_slug="scorekeeper",
            request_id="request-123",
        )
    )

    audit_log = next(item for item in db.added if isinstance(item, AuditLog))
    assert role.deleted_at is not None
    assert role.updated_by_user_id == actor_user_id
    assert audit_log.action == "role.delete"
    assert audit_log.actor_user_id == actor_user_id
    assert audit_log.resource_id == role.id
    assert audit_log.metadata_json == {"role": "scorekeeper"}
    assert db.commit_count == 1


def test_delete_role_blocks_protected_role() -> None:
    protected_role = make_role(slug="member", protected=True)
    db = FakeSession(execute_results=[[protected_role]])

    with pytest.raises(admin_services.AdminRbacServiceError) as exc_info:
        asyncio.run(
            admin_services.delete_role(
                cast(AsyncSession, db),
                actor_user_id=uuid.uuid4(),
                role_slug="member",
                request_id=None,
            )
        )

    assert exc_info.value.status_code == 403
    assert exc_info.value.code == "protected_role"
    assert db.added == []
    assert db.commit_count == 0


def test_grant_role_permission_blocks_wildcard_and_admin_only_permissions() -> None:
    role = make_role()
    wildcard = make_permission(
        key="season_settings.*",
        wildcard=True,
        assignable=False,
    )
    db = FakeSession(execute_results=[[role], [wildcard]])

    with pytest.raises(admin_services.AdminRbacServiceError) as exc_info:
        asyncio.run(
            admin_services.grant_role_permission(
                cast(AsyncSession, db),
                actor_user_id=uuid.uuid4(),
                role_slug="scorekeeper",
                permission_key="season_settings.*",
                request_id=None,
            )
        )

    assert exc_info.value.status_code == 422
    assert exc_info.value.code == "permission_not_assignable"
    assert db.added == []
    assert db.commit_count == 0

    admin_only = make_permission(
        key="scryfall_sync.write",
        admin_only=True,
        assignable=False,
    )
    db = FakeSession(execute_results=[[role], [admin_only]])

    with pytest.raises(admin_services.AdminRbacServiceError) as exc_info:
        asyncio.run(
            admin_services.grant_role_permission(
                cast(AsyncSession, db),
                actor_user_id=uuid.uuid4(),
                role_slug="scorekeeper",
                permission_key="scryfall_sync.write",
                request_id=None,
            )
        )

    assert exc_info.value.code == "permission_not_assignable"
    assert db.added == []
    assert db.commit_count == 0


def test_grant_role_permission_restores_revoked_assignment_and_audits() -> None:
    actor_user_id = uuid.uuid4()
    role = make_role()
    permission = make_permission()
    role_permission = RolePermission(
        id=uuid.uuid4(),
        role_id=role.id,
        permission_id=permission.id,
        granted_at=datetime(2026, 5, 1, 12, 0, tzinfo=UTC),
        revoked_at=datetime(2026, 5, 2, 12, 0, tzinfo=UTC),
        revoked_by_user_id=uuid.uuid4(),
    )
    db = FakeSession(execute_results=[[role], [permission], [role_permission]])

    view = asyncio.run(
        admin_services.grant_role_permission(
            cast(AsyncSession, db),
            actor_user_id=actor_user_id,
            role_slug="scorekeeper",
            permission_key="results.write",
            request_id="request-123",
        )
    )

    audit_log = next(item for item in db.added if isinstance(item, AuditLog))
    assert view.role is role
    assert view.permissions == ("results.write",)
    assert role_permission.revoked_at is None
    assert role_permission.revoked_by_user_id is None
    assert role_permission.granted_by_user_id == actor_user_id
    assert audit_log.action == "role.permission_grant"
    assert audit_log.resource_id == role.id
    assert audit_log.metadata_json == {
        "role": "scorekeeper",
        "permission": "results.write",
        "previously_revoked": True,
    }
    assert db.commit_count == 1


def test_revoke_role_permission_blocks_protected_admin_role() -> None:
    admin_role = make_role(slug="admin", protected=True, admin=True)
    db = FakeSession(execute_results=[[admin_role]])

    with pytest.raises(admin_services.AdminRbacServiceError) as exc_info:
        asyncio.run(
            admin_services.revoke_role_permission(
                cast(AsyncSession, db),
                actor_user_id=uuid.uuid4(),
                role_slug="admin",
                permission_key="results.write",
                request_id=None,
            )
        )

    assert exc_info.value.status_code == 403
    assert exc_info.value.code == "protected_admin_role"
    assert db.commit_count == 0


def test_revoke_role_permission_marks_assignment_revoked_and_audits() -> None:
    actor_user_id = uuid.uuid4()
    role = make_role(slug="member", protected=True)
    permission = make_permission(key="results.write")
    role_permission = RolePermission(
        id=uuid.uuid4(),
        role_id=role.id,
        permission_id=permission.id,
        granted_at=datetime(2026, 5, 1, 12, 0, tzinfo=UTC),
    )
    db = FakeSession(execute_results=[[role], [permission], [role_permission]])

    view = asyncio.run(
        admin_services.revoke_role_permission(
            cast(AsyncSession, db),
            actor_user_id=actor_user_id,
            role_slug="member",
            permission_key="results.write",
            request_id="request-123",
        )
    )

    audit_log = next(item for item in db.added if isinstance(item, AuditLog))
    assert view.role is role
    assert view.permissions == ()
    assert role_permission.revoked_at is not None
    assert role_permission.revoked_by_user_id == actor_user_id
    assert audit_log.action == "role.permission_revoke"
    assert audit_log.resource_id == role.id
    assert audit_log.metadata_json == {
        "role": "member",
        "permission": "results.write",
    }
    assert db.commit_count == 1


def test_grant_user_role_blocks_protected_roles() -> None:
    user = make_user()
    protected_role = make_role(slug="member", protected=True)
    db = FakeSession(execute_results=[[user], [protected_role]])

    with pytest.raises(admin_services.AdminRbacServiceError) as exc_info:
        asyncio.run(
            admin_services.grant_user_role(
                cast(AsyncSession, db),
                actor_user_id=uuid.uuid4(),
                user_id=user.id,
                role_slug="member",
                request_id=None,
            )
        )

    assert exc_info.value.status_code == 403
    assert exc_info.value.code == "protected_user_role"
    assert db.added == []
    assert db.commit_count == 0


def test_grant_and_revoke_user_role_mutations_are_audited() -> None:
    actor_user_id = uuid.uuid4()
    user = make_user()
    role = make_role(slug="commissioner")
    grant_db = FakeSession(execute_results=[[user], [role], []])

    granted_view = asyncio.run(
        admin_services.grant_user_role(
            cast(AsyncSession, grant_db),
            actor_user_id=actor_user_id,
            user_id=user.id,
            role_slug="commissioner",
            request_id="request-123",
        )
    )

    user_role = next(item for item in grant_db.added if isinstance(item, UserRole))
    grant_audit = next(item for item in grant_db.added if isinstance(item, AuditLog))
    assert granted_view.user_id == user.id
    assert granted_view.roles == ("commissioner",)
    assert user_role.user_id == user.id
    assert user_role.role_id == role.id
    assert grant_audit.action == "role.user_role_grant"
    assert grant_audit.resource_id == user.id
    assert grant_audit.metadata_json == {
        "role": "commissioner",
        "previously_revoked": False,
    }
    assert grant_db.commit_count == 1

    revoke_db = FakeSession(execute_results=[[user], [role], [user_role]])
    revoked_view = asyncio.run(
        admin_services.revoke_user_role(
            cast(AsyncSession, revoke_db),
            actor_user_id=actor_user_id,
            user_id=user.id,
            role_slug="commissioner",
            request_id="request-456",
        )
    )

    revoke_audit = next(item for item in revoke_db.added if isinstance(item, AuditLog))
    assert revoked_view.user_id == user.id
    assert revoked_view.roles == ()
    assert user_role.revoked_at is not None
    assert user_role.revoked_by_user_id == actor_user_id
    assert revoke_audit.action == "role.user_role_revoke"
    assert revoke_audit.resource_id == user.id
    assert revoke_audit.metadata_json == {"role": "commissioner"}
    assert revoke_db.commit_count == 1
