from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import ANY

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.core.security import utc_now
from app.db.session import get_db_session
from app.main import app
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
from app.modules.cards.models import ScryfallSyncRun
from app.modules.users.models import User, UserStatus
from tests.support.real_world import PLAYERS
from tests.support.season_api_fixtures import (
    SQLiteSeasonSession,
    _cancel_cleanup_engine,
    _create_cancel_cleanup_sqlite_tables,
)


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


class LostInsertRaceSession(FakeSession):
    """Another request inserted the same row first, so this session's insert hits the unique key."""

    async def flush(self) -> None:
        await super().flush()
        raise IntegrityError("INSERT", {}, Exception("duplicate key value"))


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
            "request_id": ANY,
        }
    }


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/preview"),
        ("POST", "/apply"),
        ("GET", "/{id}/status"),
        ("POST", "/{id}/discard"),
        ("POST", "/{id}/finalize"),
        ("POST", "/players/{id}/map"),
        ("POST", "/players/{id}/pool/preview"),
        ("POST", "/players/{id}/pool/apply"),
    ],
)
def test_removed_midseason_import_routes_are_not_found_for_admin(method: str, path: str) -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(
        roles=(GlobalRole.ADMIN,)
    )
    client = TestClient(app, raise_server_exceptions=False)
    url = "/api/v1/admin/midseason-import" + path.format(id=uuid.uuid4())

    response = client.request(method, url, json={"confirmed": True})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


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
    assert preview.subject == "You're invited to PSL"
    # A new address has no profile timezone, so the email shows Eastern time.
    assert preview.recipient_timezone is None
    assert len(session.added) == 1
    assert isinstance(session.added[0], User)
    assert session.added[0].password_hash.startswith("$argon2id$")
    assert session.commit_count == 1
    assert session.rollback_count == 0


def test_admin_account_invite_route_refusal_for_verified_email_keeps_failed_audit_row() -> None:
    # The route passes commit=False; the refusal's audit row must still be committed (#542).
    user = make_user(verified=True)
    committed: list[list[object]] = []

    class CommitRecordingSession(FakeSession):
        async def commit(self) -> None:
            await super().commit()
            committed.append(list(self.added))

    session = CommitRecordingSession([[user]])
    sender = CapturingEmailSender()
    app.dependency_overrides[get_db_session] = lambda: session
    app.dependency_overrides[require_verified_user] = lambda: make_context(
        roles=(GlobalRole.ADMIN,)
    )
    app.dependency_overrides[get_email_sender] = lambda: sender

    response = TestClient(app).post("/api/v1/admin/account-invites", json={"email": user.email})

    assert response.status_code == 409
    assert len(committed) == 1
    # The audit row is the only row written: no placeholder user, no signup token.
    [audit_log] = committed[0]
    assert session.added == [audit_log]
    assert isinstance(audit_log, AuditLog)
    assert (audit_log.action, audit_log.outcome, audit_log.resource_id) == (
        "admin.account_invite",
        AuditOutcome.FAILED,
        user.id,
    )
    assert audit_log.metadata_json == {"reason": "existing_verified_account"}
    assert sender.sent == []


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
        view = admin_services.AdminAuditLogView(audit_log=audit_log, actor_username="player")
        return SimpleNamespace(results=(view,), limit=25, offset=0, has_more=False)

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
            "actor_username": "player",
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


def _sqlite_admin_db(models: tuple[Any, ...], rows: list[object]) -> SQLiteSeasonSession:
    session = Session(_cancel_cleanup_engine())
    _create_cancel_cleanup_sqlite_tables(session, models=models)
    session.add_all(rows)
    session.commit()
    return SQLiteSeasonSession(session)


def _search_user(username: str, display_name: str) -> User:
    user = make_user()
    user.username = username
    user.display_name = display_name
    return user


@pytest.mark.parametrize(
    ("query", "expected_usernames"),
    [("_", ["bob_smith"]), ("%", ["carol"]), ("ali", ["alice"])],
)
def test_list_admin_members_matches_percent_and_underscore_as_typed(
    query: str,
    expected_usernames: list[str],
) -> None:
    db = _sqlite_admin_db(
        (User, Role, UserRole, ModulePermission, RolePermission),
        [
            _search_user("alice", "Alice"),
            _search_user("bob_smith", "Bob Smith"),
            _search_user("carol", "Carol 100%"),
        ],
    )

    page = asyncio.run(admin_services.list_admin_members(db, query=query, limit=25, offset=0))

    assert [view.user.username for view in page.results] == expected_usernames


@pytest.mark.parametrize(
    ("username", "display_name"),
    [
        pytest.param(
            username,
            display_name,
            marks=pytest.mark.xfail(
                strict=True,
                reason="#973: the Admin member search casefolds the query but lowercases in SQL",
            )
            if "ß" in display_name
            else [],
        )
        for username, display_name in PLAYERS
    ],
)
def test_list_admin_members_finds_a_real_world_display_name_as_typed(
    username: str, display_name: str
) -> None:
    db = _sqlite_admin_db(
        (User, Role, UserRole, ModulePermission, RolePermission),
        [_search_user(*player) for player in PLAYERS],
    )

    page = asyncio.run(
        admin_services.list_admin_members(db, query=display_name, limit=25, offset=0)
    )

    assert [view.user.username for view in page.results] == [username]


@pytest.mark.parametrize(
    ("query", "expected_actions"),
    [
        ("_", {"card_pool.update_quantity"}),
        ("%", {"role.revoke"}),
        ("card_pool", {"card_pool.update_quantity"}),
        ("ROLE", {"role.grant", "role.revoke"}),
    ],
)
def test_list_admin_audit_logs_matches_percent_and_underscore_as_typed(
    query: str,
    expected_actions: set[str],
) -> None:
    db = _sqlite_admin_db(
        (AuditLog, User),
        [
            AuditLog(
                id=uuid.uuid4(),
                action=action,
                outcome=AuditOutcome.SUCCEEDED,
                resource_type=resource_type,
                request_id=request_id,
                metadata_json={},
                created_at=datetime(2026, 7, 4, 12, minute, tzinfo=UTC),
            )
            for minute, (action, resource_type, request_id) in enumerate(
                [
                    ("card_pool.update_quantity", "season", "req-a"),
                    ("card-pool.import", "season", "req-b"),
                    ("role.grant", "user", "req-c"),
                    ("role.revoke", "user", "req-100%"),
                ]
            )
        ],
    )

    page = asyncio.run(
        admin_services.list_admin_audit_logs(db, outcome=None, query=query, limit=25, offset=0)
    )

    assert {view.audit_log.action for view in page.results} == expected_actions


@pytest.mark.parametrize(
    "query",
    [
        "REQ-STRA",
        pytest.param(
            "req-Straße",
            marks=pytest.mark.xfail(
                strict=True,
                reason="#973: the Admin log search casefolds the query but lowercases in SQL",
            ),
        ),
    ],
)
def test_list_admin_audit_logs_finds_a_real_world_request_id_as_typed(query: str) -> None:
    db = _sqlite_admin_db(
        (AuditLog, User),
        [
            AuditLog(
                id=uuid.uuid4(),
                action=action,
                outcome=AuditOutcome.SUCCEEDED,
                resource_type="season",
                request_id=request_id,
                metadata_json={},
                created_at=datetime(2026, 7, 4, 12, minute, tzinfo=UTC),
            )
            for minute, (action, request_id) in enumerate(
                [("role.grant", "req-Straße"), ("role.revoke", "req-other")]
            )
        ],
    )

    page = asyncio.run(
        admin_services.list_admin_audit_logs(db, outcome=None, query=query, limit=25, offset=0)
    )

    assert [view.audit_log.action for view in page.results] == ["role.grant"]


def test_list_admin_audit_logs_requires_admin() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    client = TestClient(app)

    response = client.get("/api/v1/admin/audit-logs")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "admin_required"


def test_list_admin_audit_logs_names_each_entrys_actor_in_one_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def account(username: str, status: UserStatus = UserStatus.ACTIVE) -> User:
        user = _search_user(username, f"{username} display")
        user.email = f"{username}@example.com"
        user.status = status
        return user

    active = account("riker")
    disabled = account("lore", UserStatus.DISABLED)
    # A username that only looks like an invite's: its account is verified.
    lookalike = account("invite_only")
    pending = account("invite_0123456789ab", UserStatus.PENDING_VERIFICATION)
    pending.email_verified_at = None
    db = _sqlite_admin_db((AuditLog, User), [active, disabled, lookalike, pending])
    # Newest first; two entries share an actor, one has none.
    db.session.add_all(
        AuditLog(
            id=uuid.uuid4(),
            action=f"action.{index}",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor.id if actor is not None else None,
            metadata_json={},
            created_at=datetime(2026, 7, 4, 12, 30 - index, tzinfo=UTC),
        )
        for index, actor in enumerate([active, None, disabled, active, lookalike, pending])
    )
    db.session.commit()
    reads = 0
    execute = db.execute

    async def counted_execute(statement: Any) -> Any:
        nonlocal reads
        reads += 1
        return await execute(statement)

    monkeypatch.setattr(db, "execute", counted_execute)

    def listed(offset: int) -> Any:
        return asyncio.run(
            admin_services.list_admin_audit_logs(
                db, outcome=None, query=None, limit=5, offset=offset
            )
        )

    page = listed(0)

    assert [(view.audit_log.action, view.actor_username) for view in page.results] == [
        ("action.0", "riker"),
        ("action.1", None),
        ("action.2", "lore"),
        ("action.3", "riker"),
        ("action.4", "invite_only"),
    ]
    assert page.has_more
    assert reads == 1

    # An invite nobody accepted has only a random username, which names no one.
    [last] = listed(5).results
    assert (last.audit_log.action, last.actor_username) == ("action.5", None)
    assert last.audit_log.actor_user_id == pending.id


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


def _admin_health_with_one_failure(action: str, reason: str | None) -> Any:
    db = _sqlite_admin_db(
        (AuditLog, ScryfallSyncRun),
        [
            AuditLog(
                id=uuid.uuid4(),
                action=action,
                outcome=AuditOutcome.FAILED,
                metadata_json={} if reason is None else {"reason": reason},
                created_at=utc_now() - timedelta(minutes=5),
            )
        ],
    )
    return asyncio.run(admin_services.load_admin_health(db))


@pytest.mark.parametrize(
    ("action", "reason"),
    [
        ("auth.login", "invalid_credentials"),
        ("auth.password_change", "invalid_credentials"),
        ("auth.password_change", "policy_failed"),
        ("auth.password_reset", "invalid_or_expired"),
        ("auth.password_reset", "signup_invite_requires_registration"),
        ("auth.password_reset", "policy_failed"),
        ("auth.register", "invalid_or_expired_invite"),
        ("auth.register", "invalid_invite_user"),
        ("auth.register", "policy_failed"),
        ("auth.register", "duplicate_credentials"),
        ("auth.email_verification", "invalid_or_expired"),
        ("auth.email_verification", "signup_invite_requires_registration"),
        ("admin.account_invite", "existing_verified_account"),
        ("admin.account_invite_delete", "invite_in_use"),
        ("admin.bootstrap_role_grant", "user_not_found"),
        # A player's own refusals: bad input or a stale page (#634).
        ("user.profile_vault_save", "invalid_quantity"),
        ("user.profile_vault_save", "duplicate_profile_vault_card"),
        ("user.profile_vault_save", "profile_vault_stale"),
        ("user.profile_vault_save", "import_vault_quantity_exceeded"),
        ("user.profile_vault_save", "card_printing_not_available"),
        ("user.profile_vault_save", "finish_not_available"),
        ("user.profile_vault_import", "import_row_limit_exceeded"),
        ("user.profile_vault_import", "import_no_rows"),
        ("user.profile_vault_import", "import_invalid_quantity"),
        ("user.profile_vault_import", "import_printing_not_available"),
        ("user.profile_vault_import", "import_vault_quantity_exceeded"),
        # A pool write added one of its rows after the import read the Vault (#639).
        ("user.profile_vault_import", "profile_vault_stale"),
        ("deck.save", "profile_deck_not_found"),
        ("deck.save", "collection_cards_from_vault"),
        ("deck.save", "duplicate_profile_deck_selected_card"),
        ("deck.save", "profile_deck_stale"),
        ("deck.save", "unknown_profile_deck_selected_card"),
        ("deck.save", "profile_deck_selected_card_mismatch"),
        ("deck.save", "card_printing_not_available"),
        ("deck.save", "import_row_limit_exceeded"),
        ("deck.save", "import_no_rows"),
        ("deck.save", "import_section_not_supported"),
        ("deck.save", "import_invalid_quantity"),
        ("deck.save", "import_deck_too_large"),
        ("deck.save", "import_printing_not_available"),
        ("deck.save", "invalid_profile_deck_name"),
        ("deck.save", "invalid_minimum_legal_card_count"),
        ("deck.save", "profile_deck_name_exists"),
        ("deck.save", "season_deck_not_found"),
        ("deck.save", "duplicate_season_deck_selected_card"),
        ("deck.save", "season_deck_stale"),
        ("deck.save", "unknown_season_deck_selected_card"),
        ("deck.save", "season_deck_selected_card_mismatch"),
        ("deck.save", "card_not_in_selected_set"),
        ("card_pool.update_quantity", "card_pool_player_edit_not_allowed"),
    ],
)
def test_admin_health_does_not_count_a_user_mistake_as_an_error(action: str, reason: str) -> None:
    # A wrong password or an expired link is the user's mistake, not a system fault (#422).
    view = _admin_health_with_one_failure(action, reason)

    assert (view.recent_error_count, view.overall_status) == (0, "healthy")


@pytest.mark.parametrize(
    ("action", "reason"),
    [
        ("auth.password_reset.email_failed", None),
        ("auth.password_reset", "missing_user"),
        ("auth.email_verification", "missing_user"),
        # Only the exact action and reason pair is a user mistake.
        ("admin.account_invite_delete", "user_not_found"),
        ("admin.bootstrap_role_grant", "invite_in_use"),
        # A server failure or a missing account still counts (#634).
        ("user.profile_vault_import", "import_commit_failed"),
        ("user.profile_vault_import", "profile_not_found"),
        ("user.profile_vault_save", "profile_not_found"),
    ],
)
def test_admin_health_counts_a_system_failure_as_an_error(action: str, reason: str | None) -> None:
    view = _admin_health_with_one_failure(action, reason)

    assert (view.recent_error_count, view.overall_status) == (1, "degraded")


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


# Two admins (or one double-click) racing the same insert: the loser gets the action's own
# answer, not "Internal server error" (#420).


def test_create_account_invite_that_loses_an_insert_race_returns_conflict() -> None:
    session = LostInsertRaceSession([[]])

    with pytest.raises(admin_services.AccountInviteUnavailableError) as exc_info:
        asyncio.run(
            admin_services.create_account_invite(
                cast(admin_services.AdminDbSession, session),
                actor_user_id=uuid.uuid4(),
                email="new-player@example.test",
                invitation_base_url="http://localhost:5173",
                commit=False,
            )
        )

    assert exc_info.value.status_code == 409
    assert session.rollback_count == 1
    assert session.commit_count == 0
    assert not any(isinstance(item, AccountActionToken | AuditLog) for item in session.added)


def test_create_custom_role_that_loses_an_insert_race_returns_conflict() -> None:
    db = LostInsertRaceSession(execute_results=[[]])

    with pytest.raises(admin_services.RoleAlreadyExistsError) as exc_info:
        asyncio.run(
            admin_services.create_custom_role(
                cast(AsyncSession, db),
                actor_user_id=uuid.uuid4(),
                slug="scorekeeper",
                display_name="Scorekeeper",
                description=None,
                request_id=None,
            )
        )

    assert exc_info.value.status_code == 409
    assert db.rollback_count == 1
    assert db.commit_count == 0
    assert not any(isinstance(item, AuditLog) for item in db.added)


def test_grant_role_permission_that_loses_an_insert_race_returns_the_current_grants() -> None:
    # A repeat grant changes nothing and answers with the role's grants; so does the loser.
    role = make_role()
    permission = make_permission(key="results.write")
    db = LostInsertRaceSession(
        execute_results=[[role], [permission], [], [role], [(role.id, "results.write")]]
    )

    view = asyncio.run(
        admin_services.grant_role_permission(
            cast(AsyncSession, db),
            actor_user_id=uuid.uuid4(),
            role_slug="scorekeeper",
            permission_key="results.write",
            request_id=None,
        )
    )

    assert view.role is role
    assert view.permissions == ("results.write",)
    assert db.rollback_count == 1
    assert db.commit_count == 0
    assert not any(isinstance(item, AuditLog) for item in db.added)


def test_grant_user_role_that_loses_an_insert_race_returns_the_current_roles() -> None:
    # A repeat grant changes nothing and answers with the member's roles; so does the loser.
    user = make_user()
    role = make_role(slug="commissioner")
    db = LostInsertRaceSession(execute_results=[[user], [role], [], ["commissioner"]])

    view = asyncio.run(
        admin_services.grant_user_role(
            cast(AsyncSession, db),
            actor_user_id=uuid.uuid4(),
            user_id=user.id,
            role_slug="commissioner",
            request_id=None,
        )
    )

    assert view.user_id == user.id
    assert view.roles == ("commissioner",)
    assert db.rollback_count == 1
    assert db.commit_count == 0
    assert not any(isinstance(item, AuditLog) for item in db.added)


@pytest.mark.parametrize(
    ("path", "service"),
    [("members", "list_admin_members"), ("audit-logs", "list_admin_audit_logs")],
)
def test_admin_list_routes_cap_the_offset(
    monkeypatch: pytest.MonkeyPatch, path: str, service: str
) -> None:
    # A huge offset was bound as an INTEGER and returned 500 (#450), so it is capped
    # at 10,000 like the other list endpoints.
    async def fake_list(*args: object, **kwargs: Any) -> object:
        return SimpleNamespace(
            results=(), limit=kwargs["limit"], offset=kwargs["offset"], has_more=False
        )

    monkeypatch.setattr(admin_services, service, fake_list)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(
        roles=(GlobalRole.ADMIN,)
    )
    client = TestClient(app)

    over = client.get(f"/api/v1/admin/{path}", params={"offset": 10_001})
    at_limit = client.get(f"/api/v1/admin/{path}", params={"offset": 10_000})

    assert over.status_code == 422
    assert over.json()["error"]["details"][0]["loc"] == ["query", "offset"]
    assert at_limit.status_code == 200
    assert at_limit.json()["pagination"]["offset"] == 10_000


@pytest.mark.parametrize(
    ("path", "service"),
    [("members", "list_admin_members"), ("audit-logs", "list_admin_audit_logs")],
)
def test_admin_list_routes_refuse_a_nul_in_the_search(
    monkeypatch: pytest.MonkeyPatch, path: str, service: str
) -> None:
    # PostgreSQL refuses NUL in text, so the search answered 500 (#635).
    calls: list[dict[str, Any]] = []

    async def fake_list(*args: object, **kwargs: Any) -> object:
        calls.append(kwargs)
        return SimpleNamespace(
            results=(), limit=kwargs["limit"], offset=kwargs["offset"], has_more=False
        )

    monkeypatch.setattr(admin_services, service, fake_list)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(
        roles=(GlobalRole.ADMIN,)
    )

    response = TestClient(app).get(f"/api/v1/admin/{path}", params={"query": "pla\x00yer"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_text_nul"
    assert calls == []


def test_a_nul_in_a_role_slug_path_is_refused_but_an_encoded_percent_is_not(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # PostgreSQL refuses NUL in text, so a NUL in a text path parameter answered 500 (#635).
    deleted: list[object] = []

    async def fake_delete_role(*args: object, **kwargs: Any) -> None:
        deleted.append(kwargs["role_slug"])

    monkeypatch.setattr(admin_services, "delete_role", fake_delete_role)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(
        roles=(GlobalRole.ADMIN,)
    )
    client = TestClient(app)

    refused = client.delete("/api/v1/admin/rbac/roles/judge%00")
    # "%2500" is the text "%00", not a NUL.
    kept = client.delete("/api/v1/admin/rbac/roles/judge%2500")

    assert refused.status_code == 422
    assert refused.json()["error"]["code"] == "invalid_text_nul"
    assert kept.status_code == 204
    # Only the kept request reached the service; TestClient decodes the path twice, so its
    # slug arrives as "judge\x00" here and "judge%00" under a real server.
    assert len(deleted) == 1
