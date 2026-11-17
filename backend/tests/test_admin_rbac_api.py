from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import utc_now
from app.db.session import get_db_session
from app.main import app
from app.modules.admin import routes as admin_routes
from app.modules.admin import services as admin_services
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.dependencies import get_email_sender, require_verified_user
from app.modules.auth.email import EmailPreview
from app.modules.auth.models import (
    AccountActionToken,
    AccountActionTokenType,
    GlobalRole,
    ModulePermission,
    Role,
    RolePermission,
    UserRole,
)
from app.modules.auth.services import AuthenticatedSessionContext, AuthRequestContext
from app.modules.users.models import User, UserStatus


class FakeDb:
    def __init__(self) -> None:
        self.commit_count = 0
        self.rollback_count = 0

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


class CapturingEmailSender:
    def __init__(self) -> None:
        self.sent: list[EmailPreview] = []

    async def send_account_action_email(self, preview: EmailPreview) -> None:
        self.sent.append(preview)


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

    def scalar_one(self) -> object:
        return self._values[0]

    def all(self) -> list[object]:
        return self._values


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


class CapturingCountSession:
    def __init__(self) -> None:
        self.statements: list[object] = []

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.statements.append(statement)
        return FakeExecuteResult([0])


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
    system: bool = False,
) -> Role:
    return Role(
        id=uuid.uuid4(),
        slug=slug,
        display_name=slug.replace("_", " ").title(),
        description="Role description.",
        is_protected=protected,
        is_system=system,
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


def test_midseason_import_preview_requires_admin_and_returns_safe_summary() -> None:
    files = {
        "season": (
            "season.csv",
            b"name,slug,base_set_code,season_start_date,week_start_day,business_timezone,participant_limit,deck_minimum_size,initial_pack_count,additional_pack_count,max_copies_per_card,playoff_slots,card_pool_as_of_week\nSynthetic League,synthetic-league,fdn,2026-01-03,saturday,America/New_York,2,40,6,1,,2,1\n",
            "text/csv",
        ),
        "season_sets": (
            "season_sets.csv",
            b"additional_set_code,display_order\ndsk,1\n",
            "text/csv",
        ),
        "players": (
            "players.csv",
            b"player_key,email,display_name\np1,alpha@example.test,Alpha\np2,,Beta\n",
            "text/csv",
        ),
        "matches": (
            "matches.csv",
            b"match_key,week_number,player_one_key,player_two_key,player_one_game_wins,player_two_game_wins\nm1,1,p1,p2,2,1\n",
            "text/csv",
        ),
    }
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    client = TestClient(app)

    assert client.post("/api/v1/admin/midseason-import/preview", files=files).status_code == 403

    app.dependency_overrides[require_verified_user] = lambda: make_context(
        roles=(GlobalRole.ADMIN,)
    )
    oversized_response = client.post(
        "/api/v1/admin/midseason-import/preview",
        content=b"x" * 4_100_001,
        headers={"Content-Type": "multipart/form-data; boundary=oversized"},
    )
    response = client.post("/api/v1/admin/midseason-import/preview", files=files)

    assert oversized_response.status_code == 413
    assert response.status_code == 200
    assert response.json()["is_valid"] is True
    assert response.json()["aggregates"]["player_count"] == 2
    assert len(response.json()["digest"]) == 64


def test_midseason_import_status_requires_admin_and_returns_safe_progress(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    import_id = uuid.uuid4()
    season_id = uuid.uuid4()
    timestamp = datetime(2026, 7, 11, tzinfo=UTC)

    async def fake_load_status(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs == {"import_id": import_id}
        return SimpleNamespace(
            import_id=import_id,
            season_id=season_id,
            season_name="Synthetic League",
            status="awaiting_pools",
            player_count=1,
            pool_uploaded_count=0,
            pool_pending_count=1,
            can_finalize=False,
            players=(
                SimpleNamespace(
                    import_player_id=uuid.uuid4(),
                    participant_id=uuid.uuid4(),
                    player_key="p1",
                    display_name="Alpha",
                    is_placeholder=True,
                    is_mapped=False,
                    pool_uploaded=False,
                    pool_uploaded_at=None,
                ),
            ),
            created_at=timestamp,
            finalized_at=None,
        )

    monkeypatch.setattr(admin_routes, "load_main_import_status", fake_load_status, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    client = TestClient(app)

    assert client.get(f"/api/v1/admin/midseason-import/{import_id}/status").status_code == 403

    app.dependency_overrides[require_verified_user] = lambda: actor
    response = client.get(f"/api/v1/admin/midseason-import/{import_id}/status")

    assert response.status_code == 200
    assert response.json()["season_name"] == "Synthetic League"
    assert response.json()["pool_pending_count"] == 1
    assert response.json()["players"][0]["is_placeholder"] is True
    assert "source_digest" not in response.json()
    assert "placeholder_user_id" not in response.json()["players"][0]


def test_midseason_import_apply_requires_admin_and_confirms_digest(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    parsed_files = object()
    import_id = uuid.uuid4()
    season_id = uuid.uuid4()

    monkeypatch.setattr(
        admin_routes,
        "parse_multipart_import_files",
        lambda *args: parsed_files,
    )

    async def fake_apply(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs["files"] is parsed_files
        assert kwargs["expected_digest"] == "a" * 64
        assert kwargs["actor_user_id"] == actor.user.id
        assert kwargs["request_id"] == "import-request"
        return SimpleNamespace(import_id=import_id, season_id=season_id)

    monkeypatch.setattr(admin_routes, "apply_main_import", fake_apply, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    client = TestClient(app)
    headers = {"X-Import-Digest": "a" * 64, "X-Request-ID": "import-request"}

    assert client.post("/api/v1/admin/midseason-import/apply", headers=headers).status_code == 403

    app.dependency_overrides[require_verified_user] = lambda: actor
    response = client.post("/api/v1/admin/midseason-import/apply", headers=headers)

    assert response.status_code == 201
    assert response.json() == {
        "import_id": str(import_id),
        "season_id": str(season_id),
        "status": "awaiting_pools",
    }


def test_midseason_import_pool_preview_and_apply_require_admin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    import_player_id = uuid.uuid4()
    content = b"set_code,collector_number,quantity\nfdn,1,4\n"
    digest = "b" * 64

    async def fake_preview(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs == {"import_player_id": import_player_id, "content": content}
        return SimpleNamespace(
            digest=digest,
            is_valid=True,
            quantities={"card-id": 4},
            diff={"added": 1, "changed": 0, "removed": 0},
            errors=(),
        )

    async def fake_replace(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs["import_player_id"] == import_player_id
        assert kwargs["content"] == content
        assert kwargs["expected_digest"] == digest
        assert kwargs["actor_user_id"] == actor.user.id
        assert kwargs["request_id"] == "pool-request"
        return SimpleNamespace(
            digest=digest,
            diff={"added": 1, "changed": 0, "removed": 0},
            idempotent=False,
        )

    monkeypatch.setattr(admin_routes, "preview_imported_pool", fake_preview, raising=False)
    monkeypatch.setattr(admin_routes, "replace_imported_pool", fake_replace, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    client = TestClient(app)
    preview_path = f"/api/v1/admin/midseason-import/players/{import_player_id}/pool/preview"
    apply_path = f"/api/v1/admin/midseason-import/players/{import_player_id}/pool/apply"

    assert client.post(preview_path, content=content).status_code == 403
    assert client.post(apply_path, content=content, headers={"X-Import-Digest": digest}).status_code == 403

    app.dependency_overrides[require_verified_user] = lambda: actor
    oversized_response = client.post(preview_path, content=b"x" * 1_000_001)
    preview_response = client.post(preview_path, content=content)
    apply_response = client.post(
        apply_path,
        content=content,
        headers={"X-Import-Digest": digest, "X-Request-ID": "pool-request"},
    )

    assert oversized_response.status_code == 413
    assert preview_response.status_code == 200
    assert preview_response.json()["diff"] == {"added": 1, "changed": 0, "removed": 0}
    assert apply_response.status_code == 200
    assert apply_response.json()["idempotent"] is False


def test_midseason_import_placeholder_mapping_requires_confirmation_and_admin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    import_player_id = uuid.uuid4()
    target_user_id = uuid.uuid4()

    async def fake_map(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs["import_player_id"] == import_player_id
        assert kwargs["target_user_id"] == target_user_id
        assert kwargs["actor_user_id"] == actor.user.id
        assert kwargs["request_id"] == "mapping-request"
        return SimpleNamespace(
            import_player_id=import_player_id,
            target_user_id=target_user_id,
            idempotent=False,
        )

    monkeypatch.setattr(admin_routes, "map_imported_placeholder", fake_map, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    client = TestClient(app)
    path = f"/api/v1/admin/midseason-import/players/{import_player_id}/map"
    payload = {"target_user_id": str(target_user_id), "confirmed": True}

    assert client.post(path, json=payload).status_code == 403

    app.dependency_overrides[require_verified_user] = lambda: actor
    assert client.post(
        path,
        json={"target_user_id": str(target_user_id), "confirmed": False},
    ).status_code == 422
    response = client.post(
        path,
        json=payload,
        headers={"X-Request-ID": "mapping-request"},
    )

    assert response.status_code == 200
    assert response.json() == {
        "import_player_id": str(import_player_id),
        "target_user_id": str(target_user_id),
        "idempotent": False,
    }


def test_midseason_import_finalize_requires_confirmation_and_admin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    import_id = uuid.uuid4()
    season_id = uuid.uuid4()

    async def fake_finalize(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs["import_id"] == import_id
        assert kwargs["actor_user_id"] == actor.user.id
        assert kwargs["request_id"] == "finalize-request"
        return SimpleNamespace(import_id=import_id, season_id=season_id, idempotent=False)

    monkeypatch.setattr(admin_routes, "finalize_main_import", fake_finalize, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    client = TestClient(app)
    path = f"/api/v1/admin/midseason-import/{import_id}/finalize"

    assert client.post(path, json={"confirmed": True}).status_code == 403

    app.dependency_overrides[require_verified_user] = lambda: actor
    assert client.post(path, json={"confirmed": False}).status_code == 422
    response = client.post(
        path,
        json={"confirmed": True},
        headers={"X-Request-ID": "finalize-request"},
    )

    assert response.status_code == 200
    assert response.json() == {
        "import_id": str(import_id),
        "season_id": str(season_id),
        "idempotent": False,
    }


def test_midseason_import_discard_requires_confirmation_and_admin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    import_id = uuid.uuid4()
    season_id = uuid.uuid4()

    async def fake_discard(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs["import_id"] == import_id
        assert kwargs["actor_user_id"] == actor.user.id
        assert kwargs["request_id"] == "discard-request"
        return SimpleNamespace(import_id=import_id, season_id=season_id)

    monkeypatch.setattr(admin_routes, "discard_main_import", fake_discard, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    client = TestClient(app)
    path = f"/api/v1/admin/midseason-import/{import_id}/discard"

    assert client.post(path, json={"confirmed": True}).status_code == 403

    app.dependency_overrides[require_verified_user] = lambda: actor
    assert client.post(path, json={"confirmed": False}).status_code == 422
    response = client.post(
        path,
        json={"confirmed": True},
        headers={"X-Request-ID": "discard-request"},
    )

    assert response.status_code == 200
    assert response.json() == {
        "import_id": str(import_id),
        "season_id": str(season_id),
    }


def test_admin_account_invite_sends_signup_link(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    sender = CapturingEmailSender()
    preview = EmailPreview(
        recipient_email="new-player@example.test",
        purpose=AccountActionTokenType.EMAIL_VERIFICATION,
        subject="Join PSL",
        action_url="http://localhost:5173/signup?token=signup-invite-token",
        expires_at=datetime(2026, 5, 30, 13, 0, tzinfo=UTC),
    )

    async def fake_create_account_invite(*args: object, **kwargs: object) -> EmailPreview:
        assert args == (fake_db,)
        assert kwargs["actor_user_id"] == actor.user.id
        assert kwargs["email"] == "New-Player@Example.Test"
        assert kwargs["invitation_base_url"] == "http://localhost:5173"
        assert kwargs["commit"] is False
        request_context = cast(AuthRequestContext, kwargs["request_context"])
        assert request_context.request_id == "invite-request"
        return preview

    monkeypatch.setattr(admin_services, "create_account_invite", fake_create_account_invite)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: actor
    app.dependency_overrides[get_email_sender] = lambda: sender
    client = TestClient(app)

    response = client.post(
        "/api/v1/admin/account-invites",
        headers={"X-Request-ID": "invite-request"},
        json={"email": "New-Player@Example.Test"},
    )

    assert response.status_code == 202
    assert response.json() == {
        "email": "new-player@example.test",
        "expires_at": "2026-05-30T13:00:00Z",
        "message": "Signup invite sent.",
    }
    assert sender.sent == [preview]
    assert "signup-invite-token" not in response.text


def test_create_account_invite_creates_placeholder_with_policy_valid_password(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = FakeSession([[]])

    async def fake_create_token(*args: object, **kwargs: object) -> SimpleNamespace:
        return SimpleNamespace(
            raw_token="signup-invite-token",
            token=SimpleNamespace(expires_at=datetime(2026, 5, 30, 13, 0, tzinfo=UTC)),
        )

    async def fake_audit(*args: object, **kwargs: object) -> None:
        pass

    monkeypatch.setattr(admin_services, "create_account_action_token", fake_create_token)
    monkeypatch.setattr(admin_services, "_write_account_invite_audit", fake_audit)

    preview = asyncio.run(
        admin_services.create_account_invite(
            cast(admin_services.AdminDbSession, session),
            actor_user_id=uuid.uuid4(),
            email="new-player@example.test",
            invitation_base_url="http://localhost:5173",
        )
    )

    assert preview.action_url == "http://localhost:5173/signup#token=signup-invite-token"
    assert len(session.added) == 1
    assert isinstance(session.added[0], User)
    assert session.added[0].password_hash.startswith("$argon2id$")
    assert session.commit_count == 1
    assert session.rollback_count == 0


def test_create_account_invite_commit_false_does_not_commit_existing_verified_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user(verified=True)
    session = FakeSession([[user]])

    async def fake_audit(*args: object, **kwargs: object) -> None:
        pass

    monkeypatch.setattr(admin_services, "_write_account_invite_audit", fake_audit)

    with pytest.raises(admin_services.AccountInviteUnavailableError):
        asyncio.run(
            admin_services.create_account_invite(
                cast(admin_services.AdminDbSession, session),
                actor_user_id=uuid.uuid4(),
                email=user.email,
                invitation_base_url="http://localhost:5173",
                commit=False,
            )
        )

    assert session.commit_count == 0
    assert session.rollback_count == 1


def test_create_account_invite_link_lasts_seven_days(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = FakeSession([[], []])

    async def fake_audit(*args: object, **kwargs: object) -> None:
        pass

    monkeypatch.setattr(admin_services, "_write_account_invite_audit", fake_audit)
    before = utc_now()

    asyncio.run(
        admin_services.create_account_invite(
            cast(admin_services.AdminDbSession, session),
            actor_user_id=uuid.uuid4(),
            email="friend@example.test",
            invitation_base_url="http://localhost:5173",
        )
    )

    token = next(item for item in session.added if isinstance(item, AccountActionToken))
    assert before + timedelta(days=7) <= token.expires_at <= utc_now() + timedelta(days=7)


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


def test_list_admin_members_route_returns_safe_member_summaries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    member = make_user()
    invitee = make_user(active=False, verified=False)
    invitee.username = "invite_0123456789abcdef"
    invitee.display_name = None
    invitee.email = "invitee@example.com"

    async def fake_list_admin_members(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs == {"limit": 25, "offset": 0, "query": "player"}
        return SimpleNamespace(
            results=(
                SimpleNamespace(
                    user=member,
                    roles=("member", "scorekeeper"),
                    effective_permissions=("season_vault.read", "results.write"),
                ),
                SimpleNamespace(user=invitee, roles=(), effective_permissions=()),
            ),
            limit=25,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(admin_services, "list_admin_members", fake_list_admin_members)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: actor
    client = TestClient(app)

    response = client.get("/api/v1/admin/members?query=player")

    assert response.status_code == 200
    assert response.json() == {
        "items": [
            {
                "id": str(member.id),
                "username": "player",
                "display_name": "Player",
                "status": "active",
                "email_verified": True,
                "pending_invite": False,
                "invite_email": None,
                "last_login_at": None,
                "created_at": None,
                "roles": ["member", "scorekeeper"],
                "effective_permissions": ["season_vault.read", "results.write"],
            },
            {
                "id": str(invitee.id),
                "username": "invite_0123456789abcdef",
                "display_name": None,
                "status": "pending_verification",
                "email_verified": False,
                "pending_invite": True,
                "invite_email": "invitee@example.com",
                "last_login_at": None,
                "created_at": None,
                "roles": [],
                "effective_permissions": [],
            },
        ],
        "pagination": {"limit": 25, "offset": 0, "has_more": False},
    }
    assert "player@example.com" not in response.text
    assert "password_hash" not in response.text


def test_admin_account_invite_delete_route_removes_pending_invite(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    invitee_id = uuid.uuid4()
    calls: list[dict[str, object]] = []

    async def fake_delete_account_invite(*args: object, **kwargs: object) -> None:
        assert args == (fake_db,)
        calls.append(kwargs)

    monkeypatch.setattr(admin_services, "delete_account_invite", fake_delete_account_invite)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: actor
    client = TestClient(app)

    response = client.delete(
        f"/api/v1/admin/account-invites/{invitee_id}",
        headers={"X-Request-ID": "delete-invite-request"},
    )

    assert response.status_code == 204
    assert len(calls) == 1
    assert calls[0]["actor_user_id"] == actor.user.id
    assert calls[0]["user_id"] == invitee_id
    assert cast(AuthRequestContext, calls[0]["request_context"]).request_id == "delete-invite-request"


def test_admin_account_invite_delete_route_requires_admin() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    client = TestClient(app)

    response = client.delete(f"/api/v1/admin/account-invites/{uuid.uuid4()}")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "admin_required"


def test_admin_member_role_assignment_routes_return_updated_roles(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    user_id = uuid.uuid4()
    calls: list[tuple[str, str]] = []

    async def fake_grant_user_role(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs["actor_user_id"] == actor.user.id
        assert kwargs["user_id"] == user_id
        assert kwargs["role_slug"] == "scorekeeper"
        assert kwargs["request_id"] == "member-role-request"
        calls.append(("grant", kwargs["role_slug"]))
        return SimpleNamespace(user_id=user_id, roles=("member", "scorekeeper"))

    async def fake_revoke_user_role(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs["actor_user_id"] == actor.user.id
        assert kwargs["user_id"] == user_id
        assert kwargs["role_slug"] == "scorekeeper"
        assert kwargs["request_id"] == "member-role-request"
        calls.append(("revoke", kwargs["role_slug"]))
        return SimpleNamespace(user_id=user_id, roles=("member",))

    monkeypatch.setattr(admin_services, "grant_user_role", fake_grant_user_role)
    monkeypatch.setattr(admin_services, "revoke_user_role", fake_revoke_user_role)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: actor
    client = TestClient(app)

    grant_response = client.post(
        f"/api/v1/admin/members/{user_id}/roles",
        headers={"X-Request-ID": "member-role-request"},
        json={"role_slug": "scorekeeper"},
    )
    revoke_response = client.delete(
        f"/api/v1/admin/members/{user_id}/roles/scorekeeper",
        headers={"X-Request-ID": "member-role-request"},
    )

    assert grant_response.status_code == 200
    assert grant_response.json() == {
        "user_id": str(user_id),
        "roles": ["member", "scorekeeper"],
    }
    assert revoke_response.status_code == 200
    assert revoke_response.json() == {"user_id": str(user_id), "roles": ["member"]}
    assert calls == [("grant", "scorekeeper"), ("revoke", "scorekeeper")]


def test_list_admin_audit_logs_route_returns_redacted_feed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))
    audit_log = AuditLog(
        id=uuid.uuid4(),
        action="role.user_role_grant",
        outcome="succeeded",
        actor_user_id=actor.user.id,
        resource_type="user",
        resource_id=uuid.uuid4(),
        request_id="audit-request",
        metadata_json={"role": "scorekeeper", "token": "[REDACTED]"},
        created_at=datetime(2026, 7, 4, 12, 0, tzinfo=UTC),
    )

    async def fake_list_admin_audit_logs(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs["limit"] == 25
        assert kwargs["offset"] == 0
        assert kwargs["outcome"] == "succeeded"
        assert kwargs["query"] == "role"
        return SimpleNamespace(results=(audit_log,), limit=25, offset=0, has_more=False)

    monkeypatch.setattr(admin_services, "list_admin_audit_logs", fake_list_admin_audit_logs)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: actor
    client = TestClient(app)

    response = client.get("/api/v1/admin/audit-logs?outcome=succeeded&query=role")

    assert response.status_code == 200
    assert response.json()["items"] == [
        {
            "id": str(audit_log.id),
            "action": "role.user_role_grant",
            "outcome": "succeeded",
            "actor_user_id": str(actor.user.id),
            "resource_type": "user",
            "resource_id": str(audit_log.resource_id),
            "season_id": None,
            "request_id": "audit-request",
            "metadata": {"role": "scorekeeper", "token": "[REDACTED]"},
            "created_at": "2026-07-04T12:00:00Z",
        }
    ]
    assert "ip_hash" not in response.text
    assert "user_agent_hash" not in response.text


def test_admin_health_route_returns_safe_operational_summary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = make_context(roles=(GlobalRole.ADMIN,))

    async def fake_load_admin_health(*args: object) -> object:
        assert args == (fake_db,)
        return SimpleNamespace(
            overall_status="healthy",
            database_status="healthy",
            connection_status="connected",
            recent_error_count=0,
            recent_warning_count=1,
            last_checked_at=datetime(2026, 7, 4, 12, 0, tzinfo=UTC),
            latest_sync_status="succeeded",
            latest_sync_finished_at=datetime(2026, 7, 4, 11, 0, tzinfo=UTC),
        )

    monkeypatch.setattr(admin_services, "load_admin_health", fake_load_admin_health)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: actor
    client = TestClient(app)

    response = client.get("/api/v1/admin/health")

    assert response.status_code == 200
    assert response.json() == {
        "overall_status": "healthy",
        "database_status": "healthy",
        "connection_status": "connected",
        "recent_error_count": 0,
        "recent_warning_count": 1,
        "last_checked_at": "2026-07-04T12:00:00Z",
        "latest_sync_status": "succeeded",
        "latest_sync_finished_at": "2026-07-04T11:00:00Z",
    }
    assert "database_url" not in response.text
    assert "password" not in response.text


def test_admin_health_error_count_excludes_failed_login_audit_events() -> None:
    db = CapturingCountSession()

    count = asyncio.run(
        admin_services._count_recent_audit_outcomes(
            cast(AsyncSession, db),
            outcome=AuditOutcome.FAILED,
            excluded_actions=("auth.login",),
            window_start=datetime(2026, 7, 3, 12, 0, tzinfo=UTC),
        )
    )

    assert count == 0
    assert len(db.statements) == 1
    statement = cast(Any, db.statements[0])
    compiled = statement.compile(compile_kwargs={"literal_binds": True})
    assert "audit_logs.outcome = 'failed'" in str(compiled)
    assert "audit_logs.action NOT IN ('auth.login')" in str(compiled)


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


def test_delete_role_blocks_built_in_role_that_is_not_protected() -> None:
    commissioner_role = make_role(slug="commissioner", system=True)
    db = FakeSession(execute_results=[[commissioner_role]])

    with pytest.raises(admin_services.AdminRbacServiceError) as exc_info:
        asyncio.run(
            admin_services.delete_role(
                cast(AsyncSession, db),
                actor_user_id=uuid.uuid4(),
                role_slug="commissioner",
                request_id=None,
            )
        )

    assert exc_info.value.code == "protected_role"
    assert commissioner_role.deleted_at is None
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
    db = FakeSession(
        execute_results=[
            [role],
            [permission],
            [role_permission],
            [(role.id, "audit.read"), (role.id, "results.write")],
        ]
    )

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
    assert view.permissions == ("audit.read", "results.write")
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
    db = FakeSession(
        execute_results=[
            [role],
            [permission],
            [role_permission],
            [(role.id, "audit.read")],
        ]
    )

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
    assert view.permissions == ("audit.read",)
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
    grant_db = FakeSession(execute_results=[[user], [role], [], ["commissioner", "scorekeeper"]])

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
    assert granted_view.roles == ("commissioner", "scorekeeper")
    assert user_role.user_id == user.id
    assert user_role.role_id == role.id
    assert grant_audit.action == "role.user_role_grant"
    assert grant_audit.resource_id == user.id
    assert grant_audit.metadata_json == {
        "role": "commissioner",
        "previously_revoked": False,
    }
    assert grant_db.commit_count == 1

    revoke_db = FakeSession(execute_results=[[user], [role], [user_role], ["scorekeeper"]])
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
    assert revoked_view.roles == ("scorekeeper",)
    assert user_role.revoked_at is not None
    assert user_role.revoked_by_user_id == actor_user_id
    assert revoke_audit.action == "role.user_role_revoke"
    assert revoke_audit.resource_id == user.id
    assert revoke_audit.metadata_json == {"role": "commissioner"}
    assert revoke_db.commit_count == 1
