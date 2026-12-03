from __future__ import annotations

import asyncio
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from unittest.mock import ANY

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app import main as app_main
from app.core.config import Settings, get_settings
from app.db.session import get_db_session
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.audit.service import AuditWriteError
from app.modules.auth.dependencies import get_auth_rate_limiter, require_verified_user
from app.modules.auth.models import ModulePermission, Role, RolePermission, UserRole, UserSession
from app.modules.auth.rbac import ADMIN_ROLE_SLUG, COMMISSIONER_ROLE_SLUG, MEMBER_ROLE_SLUG
from app.modules.auth.services import (
    AuthenticatedSessionContext,
    get_authenticated_user_for_session,
)
from app.modules.auth.sessions import build_user_session
from app.modules.sandbox import services as sandbox_services
from app.modules.sandbox import users as sandbox_users
from app.modules.sandbox.users import list_sandbox_users
from app.modules.users.models import User, UserStatus
from tests.support.sandbox_fakes import FakeClockDb
from tests.support.season_api_fixtures import (
    SQLITE_CANCEL_MODELS,
    _create_cancel_cleanup_sqlite_tables,
)
from tests.test_auth_api import FakeAuthRateLimiter

STATUS_PATH = "/api/v1/sandbox/status"
SWITCH_USER_PATH = "/api/v1/sandbox/switch-user"
ME_PATH = "/api/v1/auth/me"
TRUSTED_ORIGIN = {"Origin": "http://testserver"}
VERIFIED_AT = datetime(2026, 5, 25, 12, 0, tzinfo=UTC)
# The status route also reads seasons, so the season tables come along (AuditLog included).
SQLITE_MODELS = (
    *SQLITE_CANCEL_MODELS,
    User,
    Role,
    ModulePermission,
    RolePermission,
    UserRole,
    UserSession,
)
SANDBOX_ON = Settings(environment="test", sandbox_enabled=True)


class SyncBackedSession:
    """Runs the app's async session calls against a real in-memory SQLite session."""

    def __init__(self, session: Session) -> None:
        self.session = session

    def add(self, value: object) -> None:
        self.session.add(value)

    async def execute(self, statement: Any) -> Any:
        return self.session.execute(statement)

    async def flush(self) -> None:
        self.session.flush()

    async def commit(self) -> None:
        self.session.commit()

    async def rollback(self) -> None:
        self.session.rollback()


@pytest.fixture(autouse=True)
def clock_db(monkeypatch: pytest.MonkeyPatch) -> FakeClockDb:
    # The sandbox clock middleware reads this fake instead of the configured database
    # (same fake as test_sandbox_api.py).
    clock = FakeClockDb()

    async def load_clock_offset() -> timedelta:
        return await sandbox_services.read_clock_offset(clock)

    monkeypatch.setattr(sandbox_services, "load_clock_offset", load_clock_offset)
    return clock


@pytest.fixture
def db() -> Iterator[Session]:
    # StaticPool keeps one connection, so the TestClient thread sees the same in-memory DB.
    engine = create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    )
    # SQLite reads datetimes back naive. Keeping every flushed row alive and unexpired means
    # later queries return the same objects, with the timezone-aware datetimes the app expects.
    with Session(engine, expire_on_commit=False) as session:
        kept: list[object] = []
        event.listen(session, "pending_to_persistent", lambda _session, row: kept.append(row))
        _create_cancel_cleanup_sqlite_tables(session, SQLITE_MODELS)
        session.add_all(
            Role(id=uuid.uuid4(), slug=slug, display_name=slug.title())
            for slug in (ADMIN_ROLE_SLUG, COMMISSIONER_ROLE_SLUG, MEMBER_ROLE_SLUG)
        )
        session.flush()
        yield session
    engine.dispose()


def _add_user(db: Session, username: str, **overrides: object) -> User:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "email": f"{username}@example.com",
        "username": username,
        "display_name": username.title(),
        "password_hash": "$argon2id$hash",
        "status": UserStatus.ACTIVE,
        "email_verified_at": VERIFIED_AT,
    }
    values.update(overrides)
    user = User(**values)
    db.add(user)
    db.flush()
    return user


def _grant(db: Session, user: User, slug: str, *, revoked: bool = False) -> None:
    role = db.execute(select(Role).where(Role.slug == slug)).scalar_one()
    db.add(
        UserRole(
            id=uuid.uuid4(),
            user_id=user.id,
            role_id=role.id,
            granted_at=VERIFIED_AT,
            revoked_at=VERIFIED_AT if revoked else None,
        )
    )
    db.flush()


def _sign_in(db: Session, user: User) -> str:
    created = build_user_session(user_id=user.id)
    db.add(created.session)
    db.flush()
    return created.raw_session_token


def _build_app(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
    settings: Settings = SANDBOX_ON,
    limiter: FakeAuthRateLimiter | None = None,
) -> FastAPI:
    monkeypatch.setattr(app_main, "get_settings", lambda: settings)
    sandbox_app = app_main.create_app(frontend_dist=tmp_path / "missing")
    sandbox_app.dependency_overrides[get_settings] = lambda: settings
    sandbox_app.dependency_overrides[get_db_session] = lambda: SyncBackedSession(db)
    # The real limiter writes counters through the app's database engine; tests never touch it.
    fake_limiter = limiter or FakeAuthRateLimiter()
    sandbox_app.dependency_overrides[get_auth_rate_limiter] = lambda: fake_limiter
    return sandbox_app


def _client(app: FastAPI, session_token: str | None) -> TestClient:
    client = TestClient(app)
    if session_token is not None:
        client.cookies.set(SANDBOX_ON.session_cookie_name, session_token)
    return client


def _authenticate(db: Session, token: str) -> AuthenticatedSessionContext:
    # What get_current_auth_context loads for the request, before the switch runs.
    context = asyncio.run(
        get_authenticated_user_for_session(
            cast(AsyncSession, SyncBackedSession(db)), raw_session_token=token
        )
    )
    assert context is not None
    return context


def _switch_audit_events(db: Session) -> list[AuditLog]:
    return list(
        db.execute(select(AuditLog).where(AuditLog.action == "auth.sandbox_switch_user"))
        .scalars()
        .all()
    )


def _session_count(db: Session) -> int:
    return db.execute(select(func.count()).select_from(UserSession)).scalar_one()


def test_status_lists_active_verified_users_by_username_with_their_roles(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
) -> None:
    carol = _add_user(db, "carol", display_name=None)
    alice = _add_user(db, "alice")
    bob = _add_user(db, "bob")
    _add_user(db, "dave", status=UserStatus.DISABLED)
    _add_user(db, "erin", email_verified_at=None)
    _add_user(db, "frank", status=UserStatus.PENDING_VERIFICATION, email_verified_at=None)
    _grant(db, alice, ADMIN_ROLE_SLUG)
    _grant(db, carol, MEMBER_ROLE_SLUG)
    _grant(db, carol, COMMISSIONER_ROLE_SLUG)
    _grant(db, carol, ADMIN_ROLE_SLUG, revoked=True)
    token = _sign_in(db, alice)

    response = _client(_build_app(monkeypatch, tmp_path, db), token).get(STATUS_PATH)

    assert response.status_code == 200
    assert response.json()["users"] == [
        {
            "id": str(alice.id),
            "username": "alice",
            "display_name": "Alice",
            "role_slugs": [ADMIN_ROLE_SLUG],
        },
        {"id": str(bob.id), "username": "bob", "display_name": "Bob", "role_slugs": []},
        {
            "id": str(carol.id),
            "username": "carol",
            "display_name": None,
            "role_slugs": [COMMISSIONER_ROLE_SLUG, MEMBER_ROLE_SLUG],
        },
    ]


def test_status_users_section_is_capped_at_200(db: Session) -> None:
    for index in range(201):
        _add_user(db, f"user{index:03d}")

    users = asyncio.run(list_sandbox_users(SyncBackedSession(db)))

    assert len(users) == 200
    assert (users[0].username, users[-1].username) == ("user000", "user199")


def test_switch_user_signs_in_as_target_and_revokes_previous_session(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
) -> None:
    alice = _add_user(db, "alice")
    bob = _add_user(db, "bob")
    old_token = _sign_in(db, alice)
    app = _build_app(monkeypatch, tmp_path, db)

    response = _client(app, old_token).post(
        SWITCH_USER_PATH, json={"user_id": str(bob.id)}, headers=TRUSTED_ORIGIN
    )

    assert response.status_code == 204
    # Committed, not just flushed: a real request session drops uncommitted work.
    assert not db.in_transaction()
    new_token = response.cookies.get(SANDBOX_ON.session_cookie_name)
    assert new_token and new_token != old_token
    assert "httponly" in response.headers["set-cookie"].lower()
    me = _client(app, new_token).get(ME_PATH)
    assert me.status_code == 200
    assert me.json()["user"]["id"] == str(bob.id)
    # ensure_member_role_for_verified_user ran for the target, as login does.
    assert MEMBER_ROLE_SLUG in me.json()["user"]["roles"]
    old_me = _client(app, old_token).get(ME_PATH)
    assert old_me.status_code == 401


def test_switch_user_writes_audit_event(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
) -> None:
    alice = _add_user(db, "alice")
    bob = _add_user(db, "bob")
    token = _sign_in(db, alice)

    response = _client(_build_app(monkeypatch, tmp_path, db), token).post(
        SWITCH_USER_PATH, json={"user_id": str(bob.id)}, headers=TRUSTED_ORIGIN
    )

    assert response.status_code == 204
    # Exactly one replacement session and one success audit for the source session.
    assert _session_count(db) == 2
    [event] = _switch_audit_events(db)
    assert event.outcome == AuditOutcome.SUCCEEDED
    assert event.actor_user_id == alice.id
    assert (event.resource_type, event.resource_id) == ("user", bob.id)


@pytest.mark.parametrize(
    "target_overrides",
    [
        None,
        {"status": UserStatus.DISABLED},
        {"email_verified_at": None},
        {"status": UserStatus.PENDING_VERIFICATION, "email_verified_at": None},
    ],
    ids=["unknown", "disabled", "unverified", "pending"],
)
def test_switch_user_refuses_unknown_disabled_and_unverified_targets(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
    target_overrides: dict[str, object] | None,
) -> None:
    alice = _add_user(db, "alice")
    target_id = (
        uuid.uuid4() if target_overrides is None else _add_user(db, "bob", **target_overrides).id
    )
    token = _sign_in(db, alice)
    app = _build_app(monkeypatch, tmp_path, db)

    response = _client(app, token).post(
        SWITCH_USER_PATH, json={"user_id": str(target_id)}, headers=TRUSTED_ORIGIN
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "sandbox_user_not_found"
    assert "set-cookie" not in response.headers
    assert _session_count(db) == 1
    assert _switch_audit_events(db) == []
    me = _client(app, token).get(ME_PATH)
    assert me.status_code == 200
    assert me.json()["user"]["id"] == str(alice.id)


def test_switch_user_without_trusted_origin_is_refused_by_csrf_check(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
) -> None:
    alice = _add_user(db, "alice")
    bob = _add_user(db, "bob")
    token = _sign_in(db, alice)
    app = _build_app(monkeypatch, tmp_path, db)

    response = _client(app, token).post(SWITCH_USER_PATH, json={"user_id": str(bob.id)})

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "csrf_origin_forbidden"
    assert _session_count(db) == 1
    assert _client(app, token).get(ME_PATH).json()["user"]["id"] == str(alice.id)


def test_switch_user_requires_a_signed_in_user(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
) -> None:
    bob = _add_user(db, "bob")

    response = _client(_build_app(monkeypatch, tmp_path, db), None).post(
        SWITCH_USER_PATH, json={"user_id": str(bob.id)}, headers=TRUSTED_ORIGIN
    )

    assert response.status_code == 401
    assert _session_count(db) == 0


def test_switch_user_does_not_exist_when_sandbox_is_off(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
) -> None:
    alice = _add_user(db, "alice")
    bob = _add_user(db, "bob")
    token = _sign_in(db, alice)
    app = _build_app(monkeypatch, tmp_path, db, Settings(environment="test", sandbox_enabled=False))

    response = _client(app, token).post(
        SWITCH_USER_PATH, json={"user_id": str(bob.id)}, headers=TRUSTED_ORIGIN
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"
    assert _session_count(db) == 1


def test_switch_user_is_rate_limited_under_its_own_scope(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
) -> None:
    alice = _add_user(db, "alice")
    token = _sign_in(db, alice)
    limiter = FakeAuthRateLimiter()
    client = _client(_build_app(monkeypatch, tmp_path, db, limiter=limiter), token)
    unknown_target = {"user_id": str(uuid.uuid4())}
    max_attempts = SANDBOX_ON.auth_rate_limit_max_attempts

    statuses = [
        client.post(SWITCH_USER_PATH, json=unknown_target, headers=TRUSTED_ORIGIN).status_code
        for _ in range(max_attempts)
    ]
    response = client.post(SWITCH_USER_PATH, json=unknown_target, headers=TRUSTED_ORIGIN)

    assert statuses == [404] * max_attempts
    assert response.status_code == 429
    assert response.json() == {
        "error": {
            "code": "rate_limit_exceeded",
            "message": "Too many requests. Please try again later.",
            "request_id": ANY,
        }
    }
    assert limiter.attempts == {("auth.sandbox_switch_user", "testclient"): max_attempts}


def test_switch_user_keeps_the_sandbox_clock(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
    clock_db: FakeClockDb,
) -> None:
    three_days = int(timedelta(days=3).total_seconds())
    clock_db.offset_seconds = three_days
    alice = _add_user(db, "alice")
    bob = _add_user(db, "bob")
    app = _build_app(monkeypatch, tmp_path, db)

    response = _client(app, _sign_in(db, alice)).post(
        SWITCH_USER_PATH, json={"user_id": str(bob.id)}, headers=TRUSTED_ORIGIN
    )

    assert response.status_code == 204
    new_token = response.cookies.get(SANDBOX_ON.session_cookie_name)
    status = _client(app, new_token).get(STATUS_PATH).json()
    assert status["current_user_id"] == str(bob.id)
    assert status["clock"]["offset_seconds"] == three_days


def test_switch_user_refuses_a_source_session_revoked_after_auth_loaded_it(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
) -> None:
    alice = _add_user(db, "alice")
    bob = _add_user(db, "bob")
    context = _authenticate(db, _sign_in(db, alice))
    assert context.session is not None
    # Another request revokes the session and commits after this one authenticated, so the
    # loaded session object still looks active.
    db.execute(
        update(UserSession)
        .where(UserSession.id == context.session.id)
        .values(revoked_at=VERIFIED_AT)
        .execution_options(synchronize_session=False)
    )
    db.commit()
    app = _build_app(monkeypatch, tmp_path, db)
    app.dependency_overrides[require_verified_user] = lambda: context

    response = _client(app, None).post(
        SWITCH_USER_PATH, json={"user_id": str(bob.id)}, headers=TRUSTED_ORIGIN
    )

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthenticated"
    assert "set-cookie" not in response.headers
    assert _session_count(db) == 1
    assert _switch_audit_events(db) == []


def test_overlapping_switches_from_one_session_commit_one_replacement(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
) -> None:
    alice = _add_user(db, "alice")
    bob = _add_user(db, "bob")
    context = _authenticate(db, _sign_in(db, alice))
    db.commit()
    app = _build_app(monkeypatch, tmp_path, db)
    # Both requests passed auth with the same session before either one switched.
    app.dependency_overrides[require_verified_user] = lambda: context

    responses = [
        _client(app, None).post(
            SWITCH_USER_PATH, json={"user_id": str(bob.id)}, headers=TRUSTED_ORIGIN
        )
        for _ in range(2)
    ]

    assert [response.status_code for response in responses] == [204, 401]
    assert "set-cookie" not in responses[1].headers
    assert _session_count(db) == 2
    [event] = _switch_audit_events(db)
    assert event.actor_user_id == alice.id


def test_switch_user_rolls_everything_back_when_the_audit_write_fails(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
) -> None:
    alice = _add_user(db, "alice")
    bob = _add_user(db, "bob")
    token = _sign_in(db, alice)
    db.commit()

    async def failing_audit(*args: object, **kwargs: object) -> None:
        raise AuditWriteError("Audit event could not be written.")

    monkeypatch.setattr(sandbox_users, "write_audit_event", failing_audit)
    app = _build_app(monkeypatch, tmp_path, db)

    with pytest.raises(AuditWriteError):
        _client(app, token).post(
            SWITCH_USER_PATH, json={"user_id": str(bob.id)}, headers=TRUSTED_ORIGIN
        )

    # Column reads only: the rollback expired the loaded rows, and SQLite reads them back naive.
    assert _session_count(db) == 1
    assert db.execute(select(UserSession.revoked_at)).scalar_one() is None
    assert db.execute(select(func.count()).select_from(UserRole)).scalar_one() == 0
