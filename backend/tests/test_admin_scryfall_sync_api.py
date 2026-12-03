from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from datetime import UTC, datetime
from typing import Literal
from unittest.mock import ANY

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings, get_settings
from app.db.session import get_db_session
from app.main import app
from app.modules.admin import routes as admin_routes
from app.modules.admin import services as admin_services
from app.modules.admin.services import load_latest_scryfall_sync_run
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole, UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import ScryfallSyncRun, ScryfallSyncRunStatus
from app.modules.cards.scryfall_sync import ScryfallSyncLockUnavailableError
from app.modules.users.models import User, UserStatus


class FakeDb:
    pass


class FakeScalarResult:
    def __init__(self, value: object | None) -> None:
        self.value = value

    def first(self) -> object | None:
        return self.value


class FakeExecuteResult:
    def __init__(self, value: object | None) -> None:
        self.value = value

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self.value)


class FakeAdminSession:
    def __init__(self, value: object | None) -> None:
        self.value = value
        self.statements: list[object] = []

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.statements.append(statement)
        return FakeExecuteResult(self.value)


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    yield
    app.dependency_overrides.clear()


def test_admin_scryfall_sync_status_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.get("/api/v1/admin/scryfall-sync")

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
            "request_id": ANY,
        }
    }


def _verified_context(*, roles: tuple[GlobalRole, ...] = ()) -> AuthenticatedSessionContext:
    user = User(
        id=uuid.uuid4(),
        email="admin@example.com",
        username="admin",
        display_name="Admin",
        password_hash="$argon2id$hash",
        status=UserStatus.ACTIVE,
        email_verified_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    session = UserSession(
        id=uuid.uuid4(),
        user_id=user.id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
    )
    return AuthenticatedSessionContext(user=user, global_roles=roles, session=session)


async def _sync_lock_is_not_running() -> bool:
    return False


def _sync_run(**overrides: object) -> ScryfallSyncRun:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "status": ScryfallSyncRunStatus.SUCCEEDED,
        "started_by_user_id": uuid.uuid4(),
        "started_at": datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        "finished_at": datetime(2026, 5, 25, 12, 2, tzinfo=UTC),
        "sets_seen_count": 2,
        "sets_upserted_count": 2,
        "sets_failed_count": 0,
        "cards_seen_count": 5,
        "cards_upserted_count": 4,
        "cards_failed_count": 1,
        "safe_error_summary": "Some Scryfall records could not be imported.",
        "metadata_json": {"source": "scryfall", "unsafe_provider_payload": "hidden"},
    }
    values.update(overrides)
    return ScryfallSyncRun(**values)


def test_admin_scryfall_sync_status_requires_admin_role() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/admin/scryfall-sync")

    assert response.status_code == 403
    assert response.json() == {
        "error": {
            "code": "admin_required",
            "message": "Admin access required.",
            "request_id": ANY,
        }
    }


def test_admin_scryfall_sync_status_returns_latest_safe_run(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    latest_run = _sync_run()

    async def fake_load_latest_scryfall_sync_run(db: object) -> ScryfallSyncRun:
        assert db is fake_db
        return latest_run

    monkeypatch.setattr(
        admin_services,
        "load_latest_scryfall_sync_run",
        fake_load_latest_scryfall_sync_run,
    )
    monkeypatch.setattr(admin_services, "scryfall_sync_is_running", _sync_lock_is_not_running)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,)
    )
    client = TestClient(app)

    response = client.get("/api/v1/admin/scryfall-sync")

    assert response.status_code == 200
    body = response.json()
    assert body["is_running"] is False
    assert body["latest_run"]["id"] == str(latest_run.id)
    assert body["latest_run"]["status"] == "succeeded"
    assert body["latest_run"]["sets_seen_count"] == 2
    assert body["latest_run"]["cards_failed_count"] == 1
    assert body["latest_run"]["safe_error_summary"] == (
        "Some Scryfall records could not be imported."
    )
    assert "unsafe_provider_payload" not in response.text
    assert "metadata_json" not in response.text


def test_admin_scryfall_sync_status_reports_lock_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_load_latest_scryfall_sync_run(db: object) -> None:
        return None

    async def fake_scryfall_sync_is_running() -> bool:
        raise ScryfallSyncLockUnavailableError()

    monkeypatch.setattr(
        admin_services,
        "load_latest_scryfall_sync_run",
        fake_load_latest_scryfall_sync_run,
    )
    monkeypatch.setattr(
        admin_services,
        "scryfall_sync_is_running",
        fake_scryfall_sync_is_running,
    )
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,)
    )
    client = TestClient(app)

    response = client.get("/api/v1/admin/scryfall-sync")

    assert response.status_code == 503
    assert response.json() == {
        "error": {
            "code": "scryfall_sync_lock_unavailable",
            "message": "Scryfall sync lock is unavailable.",
            "request_id": ANY,
        }
    }


@pytest.mark.parametrize("sync_mode", ["manual", "worker"])
def test_admin_scryfall_sync_status_includes_mode(
    monkeypatch: pytest.MonkeyPatch,
    sync_mode: Literal["manual", "worker"],
) -> None:
    async def fake_load_latest_scryfall_sync_run(db: object) -> None:
        return None

    monkeypatch.setattr(
        admin_services,
        "load_latest_scryfall_sync_run",
        fake_load_latest_scryfall_sync_run,
    )
    monkeypatch.setattr(admin_services, "scryfall_sync_is_running", _sync_lock_is_not_running)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[get_settings] = lambda: Settings(scryfall_sync_mode=sync_mode)
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,)
    )
    client = TestClient(app)

    response = client.get("/api/v1/admin/scryfall-sync")

    assert response.status_code == 200
    assert response.json()["sync_mode"] == sync_mode


def test_admin_scryfall_sync_manual_trigger_starts_run_in_background(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    admin_context = _verified_context(roles=(GlobalRole.ADMIN,))
    calls: list[uuid.UUID | None] = []

    async def fake_run_scheduled_scryfall_sync(
        *,
        started_by_user_id: uuid.UUID | None = None,
    ) -> None:
        calls.append(started_by_user_id)

    monkeypatch.setattr(admin_services, "scryfall_sync_is_running", _sync_lock_is_not_running)
    monkeypatch.setattr(
        admin_routes,
        "run_scheduled_scryfall_sync",
        fake_run_scheduled_scryfall_sync,
    )
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: admin_context
    client = TestClient(app)

    response = client.post("/api/v1/admin/scryfall-sync")

    # A full import takes minutes, longer than Cloudflare keeps a request open, so it runs after the reply.
    assert response.status_code == 202
    assert response.content == b""
    assert calls == [admin_context.user.id]


def test_admin_scryfall_sync_manual_trigger_reports_conflict_when_running(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[uuid.UUID | None] = []

    async def sync_lock_is_running() -> bool:
        return True

    async def fake_run_scheduled_scryfall_sync(
        *,
        started_by_user_id: uuid.UUID | None = None,
    ) -> None:
        calls.append(started_by_user_id)

    monkeypatch.setattr(admin_services, "scryfall_sync_is_running", sync_lock_is_running)
    monkeypatch.setattr(
        admin_routes,
        "run_scheduled_scryfall_sync",
        fake_run_scheduled_scryfall_sync,
    )
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,)
    )
    client = TestClient(app)

    response = client.post("/api/v1/admin/scryfall-sync")

    assert response.status_code == 409
    assert response.json() == {
        "error": {
            "code": "scryfall_sync_already_running",
            "message": "A Scryfall sync is already running.",
            "request_id": ANY,
        }
    }
    assert calls == []


def test_admin_scryfall_sync_manual_trigger_reports_lock_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def sync_lock_is_unavailable() -> bool:
        raise ScryfallSyncLockUnavailableError()

    monkeypatch.setattr(admin_services, "scryfall_sync_is_running", sync_lock_is_unavailable)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,)
    )
    client = TestClient(app)

    response = client.post("/api/v1/admin/scryfall-sync")

    assert response.status_code == 503
    assert response.json() == {
        "error": {
            "code": "scryfall_sync_lock_unavailable",
            "message": "Scryfall sync lock is unavailable.",
            "request_id": ANY,
        }
    }


def test_load_latest_scryfall_sync_run_returns_first_result() -> None:
    sync_run = _sync_run()
    db = FakeAdminSession(sync_run)

    result = asyncio.run(load_latest_scryfall_sync_run(db))

    assert result is sync_run
    assert len(db.statements) == 1
