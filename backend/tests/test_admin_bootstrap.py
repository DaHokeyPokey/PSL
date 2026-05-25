from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.cli import admin as admin_cli
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.models import GlobalRole, UserGlobalRole
from app.modules.auth.services import (
    AdminBootstrapResult,
    AdminBootstrapUserNotFoundError,
    grant_admin_role_by_identifier,
)
from app.modules.users.models import User, UserStatus


class FakeScalarResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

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


def test_grant_admin_role_by_identifier_creates_role_and_audit_event() -> None:
    user = make_user()
    db = FakeSession(execute_results=[[user], []])

    result = asyncio.run(
        grant_admin_role_by_identifier(cast(AsyncSession, db), identifier="Admin@Example.com")
    )

    created_roles = [item for item in db.added if isinstance(item, UserGlobalRole)]
    assert len(created_roles) == 1
    role = created_roles[0]
    assert role.user_id == user.id
    assert role.role is GlobalRole.ADMIN
    assert role.revoked_at is None
    assert result == AdminBootstrapResult(user=user, granted=True)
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


def test_grant_admin_role_by_identifier_is_idempotent_for_active_admin() -> None:
    user = make_user()
    existing_role = UserGlobalRole(
        id=uuid.uuid4(),
        user_id=user.id,
        role=GlobalRole.ADMIN,
        granted_at=datetime(2026, 5, 24, 12, 0, tzinfo=UTC),
    )
    db = FakeSession(execute_results=[[user], [existing_role]])

    result = asyncio.run(grant_admin_role_by_identifier(cast(AsyncSession, db), identifier="admin"))

    created_roles = [item for item in db.added if isinstance(item, UserGlobalRole)]
    assert created_roles == []
    assert result == AdminBootstrapResult(user=user, granted=False)

    audit_log = added_audit_log(db)
    assert audit_log.outcome is AuditOutcome.SUCCEEDED
    assert audit_log.metadata_json["already_granted"] is True
    assert audit_log.metadata_json["identifier_type"] == "username"


def test_grant_admin_role_by_identifier_reactivates_revoked_admin_role() -> None:
    user = make_user()
    existing_role = UserGlobalRole(
        id=uuid.uuid4(),
        user_id=user.id,
        role=GlobalRole.ADMIN,
        granted_at=datetime(2026, 5, 24, 12, 0, tzinfo=UTC),
        revoked_at=datetime(2026, 5, 24, 13, 0, tzinfo=UTC),
    )
    db = FakeSession(execute_results=[[user], [existing_role]])

    result = asyncio.run(grant_admin_role_by_identifier(cast(AsyncSession, db), identifier="admin"))

    assert existing_role.revoked_at is None
    assert result == AdminBootstrapResult(user=user, granted=True)
    assert added_audit_log(db).metadata_json["already_granted"] is False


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
