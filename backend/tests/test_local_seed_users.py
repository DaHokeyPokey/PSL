from __future__ import annotations

import asyncio
import getpass as getpass_module
import uuid
from collections.abc import Sequence
from datetime import date, datetime
from typing import cast

import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.cli import admin as admin_cli
from app.core.config import Settings
from app.modules.auth import rbac as auth_rbac
from app.modules.cards.models import ScryfallSet
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonParticipant,
    SeasonSchedule,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.users.models import User, UserStatus

PROMPTED_PASSWORD_SENTINEL = "-".join(("prompted", "seed", "value"))


class FakeScalarResult:
    def __init__(self, values: Sequence[object]) -> None:
        self._values = list(values)

    def all(self) -> list[object]:
        return self._values

    def first(self) -> object | None:
        return self._values[0] if self._values else None


class FakeExecuteResult:
    def __init__(self, values: Sequence[object]) -> None:
        self._values = list(values)

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self._values)


class FakeSession:
    def __init__(self, execute_results: list[Sequence[object]]) -> None:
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


def make_user(
    *,
    email: str = "psl_admin@example.test",
    username: str = "psl_admin",
    display_name: str = "Old Name",
    status: UserStatus = UserStatus.PENDING_VERIFICATION,
    email_verified_at: datetime | None = None,
) -> User:
    return User(
        id=uuid.uuid4(),
        email=email,
        username=username,
        display_name=display_name,
        password_hash="old-hash",
        status=status,
        email_verified_at=email_verified_at,
    )


def make_scryfall_set() -> ScryfallSet:
    return ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code="tst",
        mtgo_code=None,
        arena_code=None,
        name="Test Set",
        set_type="expansion",
        released_at=date(2026, 1, 1),
        card_count=300,
        digital=False,
        icon_svg_uri=None,
        scryfall_uri=None,
        search_uri=None,
        is_allowed_for_beta=True,
    )


def patch_seed_dependencies(
    monkeypatch: pytest.MonkeyPatch,
) -> list[tuple[uuid.UUID, str, bool, bool]]:
    role_calls: list[tuple[uuid.UUID, str, bool, bool]] = []

    async def fake_sync_catalog(db: object, *, include_member_backfill: bool = True) -> None:
        del db
        assert include_member_backfill is False

    async def fake_ensure_user_role(db: object, **kwargs: object) -> bool:
        del db
        assert kwargs["reason"] == "local_seed_users"
        assert kwargs["audit"] is True
        assert kwargs["allow_catalog_sync"] is False
        assert kwargs["actor_user_id"] is None
        role_calls.append(
            (
                cast(uuid.UUID, kwargs["user_id"]),
                cast(str, kwargs["role_slug"]),
                cast(bool, kwargs["audit"]),
                cast(bool, kwargs["allow_catalog_sync"]),
            )
        )
        return True

    def fake_hash_password(
        password: str,
        *,
        email: str | None = None,
        username: str | None = None,
        display_name: str | None = None,
    ) -> str:
        assert password == PROMPTED_PASSWORD_SENTINEL
        assert email is not None
        assert username is not None
        assert display_name is not None
        return f"hashed-for-{username}"

    monkeypatch.setattr(auth_rbac, "sync_rbac_catalog", fake_sync_catalog)
    monkeypatch.setattr(auth_rbac, "ensure_user_role", fake_ensure_user_role)
    monkeypatch.setattr(admin_cli, "hash_password", fake_hash_password)
    return role_calls


def test_seed_local_users_creates_active_verified_users_and_expected_roles(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    role_calls = patch_seed_dependencies(monkeypatch)
    db = FakeSession(execute_results=[[] for _ in admin_cli.LOCAL_SEED_USER_SPECS])

    result = asyncio.run(
        admin_cli.seed_local_users(
            cast(AsyncSession, db),
            password=PROMPTED_PASSWORD_SENTINEL,
        )
    )

    assert result == admin_cli.LocalSeedUsersResult(
        users_created=12,
        users_updated=0,
        role_assignments_added=14,
    )
    assert db.commit_count == 1
    assert db.rollback_count == 0

    created_users = [item for item in db.added if isinstance(item, User)]
    assert len(created_users) == 12
    users_by_username = {user.username: user for user in created_users}
    assert set(users_by_username) == {
        "psl_admin",
        "psl_commissioner",
        *{f"psl_member_{index:02d}" for index in range(1, 11)},
    }
    assert users_by_username["psl_admin"].email == "psl_admin@example.test"
    assert users_by_username["psl_commissioner"].display_name == "PSL Test Commissioner"
    assert all(user.status is UserStatus.ACTIVE for user in created_users)
    assert all(user.email_verified_at is not None for user in created_users)
    assert all(PROMPTED_PASSWORD_SENTINEL not in user.password_hash for user in created_users)

    role_slugs_by_username = {
        username: {
            role_slug
            for user_id, role_slug, _audit, _allow_catalog_sync in role_calls
            if user_id == user.id
        }
        for username, user in users_by_username.items()
    }
    assert role_slugs_by_username["psl_admin"] == {"admin", "member"}
    assert role_slugs_by_username["psl_commissioner"] == {"commissioner", "member"}
    assert role_slugs_by_username["psl_member_01"] == {"member"}


def test_seed_local_users_reconciles_matching_seed_accounts_without_role_removal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    role_calls = patch_seed_dependencies(monkeypatch)
    existing_admin = make_user()
    db = FakeSession(
        execute_results=[
            [existing_admin],
            *([] for _ in admin_cli.LOCAL_SEED_USER_SPECS[1:]),
        ]
    )

    result = asyncio.run(
        admin_cli.seed_local_users(
            cast(AsyncSession, db),
            password=PROMPTED_PASSWORD_SENTINEL,
        )
    )

    assert result.users_created == 11
    assert result.users_updated == 1
    assert result.role_assignments_added == 14
    assert existing_admin.display_name == "PSL Test Admin"
    assert existing_admin.password_hash == "hashed-for-psl_admin"
    assert existing_admin.status is UserStatus.ACTIVE
    assert existing_admin.email_verified_at is not None
    roles_for_existing_admin = [
        role_slug
        for user_id, role_slug, _audit, _allow_catalog_sync in role_calls
        if user_id == existing_admin.id
    ]
    assert roles_for_existing_admin == ["admin", "member"]


def test_seed_local_users_fails_safely_on_split_email_username_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    patch_seed_dependencies(monkeypatch)
    email_match = make_user(email="psl_admin@example.test", username="different_user")
    username_match = make_user(email="different@example.test", username="psl_admin")
    db = FakeSession(execute_results=[[email_match, username_match]])

    with pytest.raises(admin_cli.LocalSeedUserConflictError):
        asyncio.run(
            admin_cli.seed_local_users(
                cast(AsyncSession, db),
                password=PROMPTED_PASSWORD_SENTINEL,
            )
        )

    assert db.commit_count == 0
    assert db.rollback_count == 1
    assert db.added == []


def test_seed_local_users_cli_requires_confirmation_before_prompt_or_db(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def fail_prompt(prompt: str) -> str:
        raise AssertionError(f"unexpected prompt: {prompt}")

    monkeypatch.setattr(admin_cli, "get_settings", lambda: Settings(environment="local"))
    monkeypatch.setattr(getpass_module, "getpass", fail_prompt)
    monkeypatch.setattr(
        admin_cli,
        "get_sessionmaker",
        lambda: (_ for _ in ()).throw(AssertionError("unexpected database access")),
    )

    exit_code = admin_cli.main(["seed-local-users"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "--confirm-local-seed" in captured.err
    assert captured.out == ""


def test_seed_local_users_cli_rejects_non_local_environment_before_prompt(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def fail_prompt(prompt: str) -> str:
        raise AssertionError(f"unexpected prompt: {prompt}")

    monkeypatch.setattr(
        admin_cli,
        "get_settings",
        lambda: Settings(
            environment="production",
            audit_correlation_key=SecretStr("test-" + "audit-correlation-key"),
        ),
    )
    monkeypatch.setattr(getpass_module, "getpass", fail_prompt)

    exit_code = admin_cli.main(["seed-local-users", "--confirm-local-seed"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "local, development, or test" in captured.err
    assert captured.out == ""


def test_seed_local_users_cli_prompts_once_and_does_not_echo_password(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake_db = object()
    prompts: list[str] = []
    seen: dict[str, object] = {}

    def fake_prompt(prompt: str) -> str:
        prompts.append(prompt)
        return PROMPTED_PASSWORD_SENTINEL

    async def fake_seed_local_users(db: object, *, password: str) -> admin_cli.LocalSeedUsersResult:
        seen["db"] = db
        seen["password"] = password
        return admin_cli.LocalSeedUsersResult(
            users_created=12,
            users_updated=0,
            role_assignments_added=14,
        )

    monkeypatch.setattr(admin_cli, "get_settings", lambda: Settings(environment="development"))
    monkeypatch.setattr(getpass_module, "getpass", fake_prompt)
    monkeypatch.setattr(admin_cli, "get_sessionmaker", lambda: FakeSessionmaker(fake_db))
    monkeypatch.setattr(admin_cli, "seed_local_users", fake_seed_local_users)

    exit_code = admin_cli.main(["seed-local-users", "--confirm-local-seed"])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert prompts == ["Shared local seed password: "]
    assert seen == {"db": fake_db, "password": PROMPTED_PASSWORD_SENTINEL}
    assert "Local seed users ready." in captured.out
    assert PROMPTED_PASSWORD_SENTINEL not in captured.out + captured.err


def test_seed_local_active_season_creates_published_in_progress_schedule_from_seed_users() -> None:
    seeded_users = [
        make_user(username="psl_commissioner", email="psl_commissioner@example.test"),
        *[
            make_user(
                username=f"psl_member_{index:02d}",
                email=f"psl_member_{index:02d}@example.test",
            )
            for index in range(1, 9)
        ],
    ]
    synced_set = make_scryfall_set()
    db = FakeSession(
        execute_results=[
            [],  # No existing active seed season.
            seeded_users,
            [synced_set],
        ]
    )

    result = asyncio.run(admin_cli.seed_local_active_season(cast(AsyncSession, db)))

    assert result == admin_cli.LocalSeedActiveSeasonResult(
        season_created=True,
        fallback_set_created=False,
        participant_count=9,
        match_count=45,
        completed_result_count=2,
    )
    assert db.commit_count == 1
    assert db.rollback_count == 0

    seasons = [item for item in db.added if isinstance(item, Season)]
    assert len(seasons) == 1
    season = seasons[0]
    assert season.name == admin_cli.LOCAL_ACTIVE_SEASON_NAME
    assert season.slug == admin_cli.LOCAL_ACTIVE_SEASON_SLUG
    assert season.status is SeasonStatus.ACTIVE
    assert season.selected_set_id == synced_set.id
    # A season starts on its week start day (#600).
    assert season.season_start_date is not None
    assert season.season_start_date.strftime("%A").lower() == season.week_start_day

    participants = [item for item in db.added if isinstance(item, SeasonParticipant)]
    assert len(participants) == 9

    schedules = [item for item in db.added if isinstance(item, SeasonSchedule)]
    assert len(schedules) == 1
    assert schedules[0].status is SeasonScheduleStatus.PUBLISHED

    matches = [item for item in db.added if isinstance(item, SeasonMatch)]
    assert len(matches) == 45
    assert len([match for match in matches if not match.is_bye]) == 36
    assert len([match for match in matches if match.is_bye]) == 9
    assert len([match for match in matches if match.status.value == "completed"]) == 2

    results = [item for item in db.added if isinstance(item, SeasonMatchResult)]
    assert len(results) == 2


def test_seed_local_active_season_cli_requires_confirmation_before_db(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(admin_cli, "get_settings", lambda: Settings(environment="local"))
    monkeypatch.setattr(
        admin_cli,
        "get_sessionmaker",
        lambda: (_ for _ in ()).throw(AssertionError("unexpected database access")),
    )

    exit_code = admin_cli.main(["seed-local-active-season"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "--confirm-local-seed" in captured.err
    assert captured.out == ""
