from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.cli import admin as admin_cli
from app.core.config import Settings
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth import dependencies as auth_dependencies
from app.modules.auth import rbac as auth_rbac
from app.modules.auth.services import (
    AdminBootstrapResult,
    AdminBootstrapUserNotFoundError,
    grant_admin_role_by_identifier,
)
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


class FakeSessionContext:
    def __init__(self, db: object) -> None:
        self.db = db

    async def __aenter__(self) -> object:
        return self.db

    async def __aexit__(self, *args: object) -> None:
        return None


class FakeSessionmaker:
    def __init__(self, db: object) -> None:
        self.db = db

    def __call__(self) -> FakeSessionContext:
        return FakeSessionContext(self.db)


def make_user() -> User:
    return User(
        id=uuid.uuid4(),
        email="admin@example.com",
        username="admin",
        display_name="Admin",
        password_hash="$argon2id$hash",
        status=UserStatus.ACTIVE,
        email_verified_at=datetime(2026, 5, 24, 12, 0, tzinfo=UTC),
    )


def added_audit_log(db: FakeSession) -> AuditLog:
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert len(audit_logs) == 1
    return audit_logs[0]


def test_grant_admin_role_by_identifier_syncs_catalog_before_granting_role_and_audit_event(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    db = FakeSession(execute_results=[[user]])
    calls: list[str] = []

    async def fake_sync(db_arg: object) -> None:
        assert db_arg is db
        calls.append("sync")

    async def fake_ensure(db_arg: object, **kwargs: object) -> bool:
        assert db_arg is db
        assert calls == ["sync"]
        assert kwargs["user_id"] == user.id
        assert kwargs["role_slug"] == "admin"
        assert kwargs["reason"] == "admin_bootstrap"
        assert kwargs["audit"] is False
        calls.append("grant")
        return True

    monkeypatch.setattr(auth_rbac, "sync_rbac_catalog", fake_sync)
    monkeypatch.setattr(auth_rbac, "ensure_user_role", fake_ensure)

    result = asyncio.run(
        grant_admin_role_by_identifier(cast(AsyncSession, db), identifier="Admin@Example.com")
    )

    assert result == AdminBootstrapResult(user=user, granted=True)
    assert calls == ["sync", "grant"]
    assert db.commit_count == 1
    assert db.rollback_count == 0

    audit_log = added_audit_log(db)
    assert audit_log.action == "admin.bootstrap_role_grant"
    assert audit_log.outcome is AuditOutcome.SUCCEEDED
    assert audit_log.resource_type == "user"
    assert audit_log.resource_id == user.id
    assert audit_log.metadata_json == {
        "already_granted": False,
        "identifier_type": "email",
        "role": "admin",
    }


def test_grant_admin_role_by_identifier_is_idempotent_for_existing_admin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    db = FakeSession(execute_results=[[user]])

    async def fake_sync(db_arg: object) -> None:
        assert db_arg is db

    async def fake_ensure(db_arg: object, **kwargs: object) -> bool:
        assert db_arg is db
        assert kwargs["role_slug"] == "admin"
        return False

    monkeypatch.setattr(auth_rbac, "sync_rbac_catalog", fake_sync)
    monkeypatch.setattr(auth_rbac, "ensure_user_role", fake_ensure)

    result = asyncio.run(grant_admin_role_by_identifier(cast(AsyncSession, db), identifier="admin"))

    assert result == AdminBootstrapResult(user=user, granted=False)
    audit_log = added_audit_log(db)
    assert audit_log.outcome is AuditOutcome.SUCCEEDED
    assert audit_log.metadata_json["already_granted"] is True
    assert audit_log.metadata_json["identifier_type"] == "username"


def test_grant_admin_role_by_identifier_audits_missing_user_without_identifier() -> None:
    db = FakeSession(execute_results=[[]])

    with pytest.raises(AdminBootstrapUserNotFoundError):
        asyncio.run(
            grant_admin_role_by_identifier(
                cast(AsyncSession, db),
                identifier="missing@example.com",
            )
        )

    assert db.commit_count == 1
    assert db.rollback_count == 1
    audit_log = added_audit_log(db)
    assert audit_log.action == "admin.bootstrap_role_grant"
    assert audit_log.outcome is AuditOutcome.FAILED
    assert audit_log.resource_id is None
    assert audit_log.metadata_json == {
        "identifier_type": "email",
        "reason": "user_not_found",
        "role": "admin",
    }
    assert "missing@example.com" not in str(audit_log.metadata_json)


def test_admin_cli_grants_role_with_safe_output(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake_db = object()
    seen: dict[str, object] = {}
    user = make_user()

    async def fake_grant(db: object, *, identifier: str) -> AdminBootstrapResult:
        seen["db"] = db
        seen["identifier"] = identifier
        return AdminBootstrapResult(user=user, granted=True)

    monkeypatch.setattr(admin_cli, "get_sessionmaker", lambda: FakeSessionmaker(fake_db))
    monkeypatch.setattr(admin_cli, "grant_admin_role_by_identifier", fake_grant)

    exit_code = admin_cli.main(["grant-admin", "--identifier", "Admin@Example.com"])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert seen == {"db": fake_db, "identifier": "Admin@Example.com"}
    assert "Admin role granted." in captured.out
    assert "Admin@Example.com" not in captured.out
    assert captured.err == ""


def test_admin_cli_handles_missing_user_without_echoing_identifier(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    async def fake_grant(db: object, *, identifier: str) -> AdminBootstrapResult:
        del db, identifier
        raise AdminBootstrapUserNotFoundError()

    monkeypatch.setattr(admin_cli, "get_sessionmaker", lambda: FakeSessionmaker(object()))
    monkeypatch.setattr(admin_cli, "grant_admin_role_by_identifier", fake_grant)

    exit_code = admin_cli.main(["grant-admin", "--identifier", "missing@example.com"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "No user found for that identifier." in captured.err
    assert "missing@example.com" not in captured.out + captured.err


class DeletingSession(FakeSession):
    """Records the statements it runs; each one returns `rows` deleted rows."""

    def __init__(self, rows: list[tuple[int]]) -> None:
        super().__init__(execute_results=[])
        self.rows = rows
        self.statements: list[Any] = []

    async def execute(self, statement: object) -> Any:
        self.statements.append(statement)
        return SimpleNamespace(first=lambda: self.rows[0] if self.rows else None)


@pytest.mark.parametrize(
    ("rows", "message"),
    [([(3,)], "Sign-in count cleared."), ([], "No sign-in count to clear.")],
    ids=["counted", "not-counted"],
)
def test_admin_cli_clears_one_identifiers_sign_in_count_with_safe_output(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    rows: list[tuple[int]],
    message: str,
) -> None:
    settings = Settings(environment="test", auth_rate_limit_key="unit-test-auth-rate-limit-key")
    db = DeletingSession(rows)
    monkeypatch.setattr(admin_cli, "get_sessionmaker", lambda: FakeSessionmaker(db))
    monkeypatch.setattr(admin_cli, "get_settings", lambda: settings)

    exit_code = admin_cli.main(["clear-login-limit", "--identifier", "  Alice "])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert captured.out.strip() == message
    assert "alice" not in (captured.out + captured.err).casefold()
    [statement] = db.statements
    assert statement.is_delete
    assert statement.table.name == "auth_rate_limit_counters"
    assert set(statement.compile().params.values()) == {
        "auth.login_identifier",
        auth_dependencies.rate_limit_client_key(
            "alice",
            purpose="auth.login_identifier-rate-limit-identifier",
            settings=settings,
        ),
    }
    assert db.commit_count == 1
    audit_log = added_audit_log(db)
    assert audit_log.action == "admin.login_rate_limit_clear"
    assert audit_log.outcome is AuditOutcome.SUCCEEDED
    assert audit_log.metadata_json == {"identifier_type": "username", "cleared": bool(rows)}


def test_admin_cli_needs_the_shared_rate_limit_key_to_clear_a_sign_in_count(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    db = DeletingSession([(3,)])
    monkeypatch.setattr(admin_cli, "get_sessionmaker", lambda: FakeSessionmaker(db))
    settings = Settings(environment="local", auth_rate_limit_key=None)
    monkeypatch.setattr(admin_cli, "get_settings", lambda: settings)

    exit_code = admin_cli.main(["clear-login-limit", "--identifier", "alice@example.com"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "PSL_AUTH_RATE_LIMIT_KEY" in captured.err
    assert "alice@example.com" not in captured.out + captured.err
    assert db.statements == []


def test_bootstrap_admin_from_env_creates_verified_admin_user(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    db = FakeSession(execute_results=[[]])
    calls: list[str] = []

    async def fake_sync(db_arg: object) -> None:
        assert db_arg is db
        calls.append("sync")

    async def fake_active_admin_exists(db_arg: object) -> bool:
        assert db_arg is db
        calls.append("admin-check")
        return False

    async def fake_ensure(db_arg: object, **kwargs: object) -> bool:
        assert db_arg is db
        assert kwargs["role_slug"] == "admin"
        calls.append("grant-admin")
        return True

    monkeypatch.setattr(admin_cli, "get_sessionmaker", lambda: FakeSessionmaker(db))
    monkeypatch.setattr(auth_rbac, "sync_rbac_catalog", fake_sync)
    monkeypatch.setattr(admin_cli, "_active_admin_exists", fake_active_admin_exists)
    monkeypatch.setattr(auth_rbac, "ensure_user_role", fake_ensure)
    monkeypatch.setattr(
        admin_cli,
        "get_settings",
        lambda: SimpleNamespace(
            bootstrap_admin_display_name="League Owner",
            bootstrap_admin_email="owner@example.com",
            bootstrap_admin_password="Passw0rd!",
            bootstrap_admin_username="owner",
        ),
    )

    exit_code = admin_cli.main(["bootstrap-admin-from-env"])

    captured = capsys.readouterr()
    created_users = [item for item in db.added if isinstance(item, User)]
    assert exit_code == 0
    assert len(created_users) == 1
    assert created_users[0].email == "owner@example.com"
    assert created_users[0].username == "owner"
    assert created_users[0].display_name == "League Owner"
    assert created_users[0].email_verified_at is not None
    assert created_users[0].status is UserStatus.ACTIVE
    assert calls == ["sync", "admin-check", "grant-admin"]
    assert db.commit_count == 1
    assert "Bootstrap admin ready." in captured.out
    assert "owner@example.com" not in captured.out + captured.err


def test_bootstrap_admin_from_env_skips_user_when_active_admin_exists(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    db = FakeSession(execute_results=[])
    calls: list[str] = []

    async def fake_sync(db_arg: object) -> None:
        assert db_arg is db
        calls.append("sync")

    async def fake_active_admin_exists(db_arg: object) -> bool:
        assert db_arg is db
        calls.append("admin-check")
        return True

    monkeypatch.setattr(admin_cli, "get_sessionmaker", lambda: FakeSessionmaker(db))
    monkeypatch.setattr(auth_rbac, "sync_rbac_catalog", fake_sync)
    monkeypatch.setattr(admin_cli, "_active_admin_exists", fake_active_admin_exists, raising=False)
    monkeypatch.setattr(
        admin_cli,
        "get_settings",
        lambda: SimpleNamespace(
            bootstrap_admin_display_name="League Owner",
            bootstrap_admin_email="owner@example.com",
            bootstrap_admin_password="Passw0rd!",
            bootstrap_admin_username="owner",
        ),
    )

    exit_code = admin_cli.main(["bootstrap-admin-from-env"])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert calls == ["sync", "admin-check"]
    assert db.added == []
    assert db.flush_count == 0
    assert db.commit_count == 1
    assert "Admin already exists" in captured.out
    assert "owner@example.com" not in captured.out + captured.err



def test_bootstrap_admin_from_env_requires_all_env_values(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(
        admin_cli,
        "get_settings",
        lambda: SimpleNamespace(
            bootstrap_admin_display_name=None,
            bootstrap_admin_email="owner@example.com",
            bootstrap_admin_password=None,
            bootstrap_admin_username="owner",
        ),
    )

    exit_code = admin_cli.main(["bootstrap-admin-from-env"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "Bootstrap admin environment variables are required." in captured.err
