from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from datetime import UTC, date, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Boolean, Date, DateTime, Integer, create_engine, event, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PostgreSQLUUID
from sqlalchemy.engine import Engine
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole, UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import ScryfallSet
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, SeasonDeck, SeasonDeckCard
from app.modules.seasons import lifecycle as season_lifecycle
from app.modules.seasons import schedules as schedule_services
from app.modules.seasons import services as season_services
from app.modules.seasons import shared as season_shared
from app.modules.seasons.models import (
    Notification,
    Season,
    SeasonAdditionalSet,
    SeasonFinalSnapshot,
    SeasonHistoryEvent,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffMatch,
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    SeasonWeeklySnapshot,
    WeekDay,
)
from app.modules.seasons.services import (
    CommissionerDashboardMemberResult,
    CommissionerDashboardResult,
    CommissionerSeasonFocusResult,
    CreatedSeasonResult,
    SeasonDetailResult,
    SeasonInviteMutationResult,
    SeasonLifecycleState,
    SeasonParticipantResult,
    SeasonParticipantsPage,
    SeasonParticipationCapabilities,
    create_season,
)
from app.modules.users.models import User, UserStatus
from app.modules.vault.models import SeasonCardPoolEntry


@compiles(PostgreSQLUUID, "sqlite")
def _compile_postgresql_uuid_for_sqlite(
    type_: Any,
    compiler: Any,
    **kwargs: Any,
) -> str:
    del type_, compiler, kwargs
    return "CHAR(32)"


@compiles(JSONB, "sqlite")
def _compile_jsonb_for_sqlite(
    type_: JSONB,
    compiler: Any,
    **kwargs: Any,
) -> str:
    del type_, compiler, kwargs
    return "TEXT"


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

    def all(self) -> list[object]:
        return self._values

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self._values)


class FakeSeasonSession:
    def __init__(self, execute_results: list[list[object]]) -> None:
        self.execute_results = execute_results
        self.executed_statements: list[object] = []
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.executed_statements.append(statement)
        if self.execute_results:
            return FakeExecuteResult(self.execute_results.pop(0))
        return FakeExecuteResult([])

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


class SQLiteSeasonSession:
    def __init__(self, session: Session) -> None:
        self.session = session
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: Any) -> Any:
        return self.session.execute(statement)

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1
        self.session.commit()

    async def rollback(self) -> None:
        self.rollback_count += 1
        self.session.rollback()


SQLITE_CANCEL_MODELS: tuple[Any, ...] = (
    Season,
    SeasonParticipant,
    SeasonInvite,
    Notification,
    SeasonSchedule,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonMatch,
    SeasonResultSubmission,
    SeasonMatchResult,
    SeasonPlayoffBracket,
    SeasonPlayoffSeed,
    SeasonPlayoffMatch,
    SeasonDeck,
    SeasonDeckCard,
    SeasonCardPoolEntry,
    SeasonFinalSnapshot,
    SeasonWeeklySnapshot,
    SeasonHistoryEvent,
    AuditLog,
)


def _sqlite_column_type(column_type: object) -> str:
    if isinstance(column_type, Integer):
        return "INTEGER"
    if isinstance(column_type, Boolean):
        return "BOOLEAN"
    if isinstance(column_type, DateTime):
        return "DATETIME"
    if isinstance(column_type, Date):
        return "DATE"
    if isinstance(column_type, PostgreSQLUUID):
        return "CHAR(32)"
    return "TEXT"


def _quoted_identifier(identifier: str) -> str:
    return f'"{identifier}"'


def _create_cancel_cleanup_sqlite_tables(session: Session) -> None:
    table_names = {model.__table__.name for model in SQLITE_CANCEL_MODELS}
    for model in SQLITE_CANCEL_MODELS:
        table = model.__table__
        column_definitions = []
        for column in table.columns:
            column_definition = (
                f"{_quoted_identifier(column.name)} {_sqlite_column_type(column.type)}"
            )
            if column.primary_key:
                column_definition = f"{column_definition} PRIMARY KEY"
            column_definitions.append(column_definition)

        foreign_key_definitions = []
        for column in table.columns:
            for foreign_key in column.foreign_keys:
                remote_column = foreign_key.column
                remote_table = remote_column.table.name
                if remote_table in table_names:
                    foreign_key_definitions.append(
                        "FOREIGN KEY "
                        f"({_quoted_identifier(column.name)}) "
                        f"REFERENCES {_quoted_identifier(remote_table)} "
                        f"({_quoted_identifier(remote_column.name)})"
                    )

        definitions = ", ".join([*column_definitions, *foreign_key_definitions])
        session.execute(text(f"CREATE TABLE {_quoted_identifier(table.name)} ({definitions})"))


def _cancel_cleanup_engine() -> Engine:
    engine = create_engine("sqlite:///:memory:")

    @event.listens_for(engine, "connect")
    def _enable_foreign_keys(dbapi_connection: Any, connection_record: Any) -> None:
        del connection_record
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    return engine


def _uuid_sql(value: uuid.UUID) -> str:
    return value.hex


def _insert_sqlite_row(session: Session, table_name: str, **values: object) -> None:
    columns = ", ".join(_quoted_identifier(column) for column in values)
    placeholders = ", ".join(f":{column}" for column in values)
    session.execute(
        text(
            f"INSERT INTO {_quoted_identifier(table_name)} ({columns}) "
            f"VALUES ({placeholders})"
        ),
        values,
    )


def _sqlite_ids(session: Session, table_name: str) -> set[str]:
    return {
        str(row_id)
        for row_id in session.execute(
            text(f"SELECT id FROM {_quoted_identifier(table_name)}")
        ).scalars()
    }


def _sqlite_scalar(session: Session, query: str, **params: object) -> object:
    return session.execute(text(query), params).scalar_one()


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    yield
    app.dependency_overrides.clear()


def _user(**overrides: object) -> User:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "email": "player@example.com",
        "username": "player",
        "display_name": "Player",
        "password_hash": "$argon2id$hash",
        "status": UserStatus.ACTIVE,
        "email_verified_at": datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    }
    values.update(overrides)
    return User(**values)


def _verified_context(
    *,
    roles: tuple[GlobalRole, ...] = (),
    permissions: tuple[str, ...] = (),
    user: User | None = None,
) -> AuthenticatedSessionContext:
    context_user = user or _user()
    session = UserSession(
        id=uuid.uuid4(),
        user_id=context_user.id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
    )
    return AuthenticatedSessionContext(
        user=context_user,
        global_roles=roles,
        permissions=permissions,
        session=session,
    )


def _set_record(**overrides: object) -> ScryfallSet:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "scryfall_id": uuid.uuid4(),
        "code": "tst",
        "name": "Test Set",
        "set_type": "expansion",
        "released_at": date(2026, 5, 24),
        "card_count": 280,
        "digital": False,
        "is_allowed_for_beta": True,
    }
    values.update(overrides)
    return ScryfallSet(**values)


def _season(set_id: uuid.UUID, creator_id: uuid.UUID, **overrides: object) -> Season:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "name": "Season One",
        "status": SeasonStatus.DRAFT,
        "created_by_user_id": creator_id,
        "selected_set_id": set_id,
        "secondary_selected_set_id": None,
        "season_start_date": date(2026, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "business_timezone": "America/New_York",
        "season_end_date": date(2026, 8, 31),
        "playoff_start_date": date(2026, 9, 7),
        "playoff_end_date": date(2026, 9, 14),
        "playoff_slots": 4,
        "participant_limit": 8,
        "include_commissioner_as_member": True,
        "deck_minimum_size": 40,
        "initial_pack_count": 6,
        "season_pack_count": 15,
        "secondary_season_pack_count": 0,
        "max_copies_per_card": None,
    }
    values.update(overrides)
    return Season(**values)


def _season_deck(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    name: str = "Season Deck",
    sort_order: int = 0,
) -> SeasonDeck:
    return SeasonDeck(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        name=name,
        sort_order=sort_order,
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
    )


def test_draft_season_detail_is_hidden_from_regular_member() -> None:
    member = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, uuid.uuid4(), status=SeasonStatus.DRAFT)
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=member.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="midseason_import",
    )
    db = FakeSeasonSession([[season], [participant]])

    with pytest.raises(season_services.SeasonNotFoundError):
        asyncio.run(
            season_services.get_season_detail(
                db,
                season_id=season.id,
                actor_user_id=member.id,
            )
        )


def test_season_create_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.post("/api/v1/seasons", json={})

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
        }
    }


def test_legacy_league_routes_are_not_exposed() -> None:
    client = TestClient(app)

    response = client.get("/api/v1/leagues/search", params={"q": "Season"})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_create_season_defaults_return_next_week_start_when_no_reserved_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(season_lifecycle, "_business_today", lambda now=None: date(2026, 6, 26))
    fake_db = FakeSeasonSession([[]])
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_settings.write",)
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/defaults/create")

    assert response.status_code == 200
    assert response.json() == {
        "season_start_date": "2026-06-27",
        "week_start_day": "saturday",
    }


def test_create_season_defaults_skip_reserved_lifecycle_windows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(season_lifecycle, "_business_today", lambda now=None: date(2026, 6, 26))
    commissioner = _user(username="commissioner")
    set_record = _set_record()
    reserved_season = _season(
        set_record.id,
        commissioner.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 27),
        season_end_date=date(2026, 8, 29),
        playoff_start_date=date(2026, 9, 5),
        playoff_end_date=date(2026, 9, 12),
    )
    fake_db = FakeSeasonSession([[reserved_season]])
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_settings.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/defaults/create")

    assert response.status_code == 200
    assert response.json()["season_start_date"] == "2026-09-26"


def test_season_create_requires_settings_write_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.post("/api/v1/seasons", json={})

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


def test_season_create_returns_participant_detail_and_safe_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    admin = _user(username="admin")
    set_record = _set_record()
    season = _season(set_record.id, admin.id, include_commissioner_as_member=False)
    calls: list[dict[str, object]] = []

    async def fake_create_season(*args: object, **kwargs: object) -> CreatedSeasonResult:
        calls.append({"args": args, **kwargs})
        return CreatedSeasonResult(
            detail=SeasonDetailResult(
                season=season,
                selected_set=set_record,
                active_participant_count=0,
                pending_invite_count=0,
                current_user_role=SeasonParticipantRole.COMMISSIONER,
                user_is_participant=True,
                user_has_pending_invite=False,
                lifecycle=SeasonLifecycleState(
                    status=SeasonStatus.DRAFT,
                    phase="draft",
                    can_publish=True,
                    publish_blockers=(),
                    can_archive=False,
                    auto_archive_due_at=None,
                ),
            )
        )

    monkeypatch.setattr(season_services, "create_season", fake_create_season)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("season_settings.write",),
        user=admin,
    )
    client = TestClient(app)

    response = client.post(
        "/api/v1/seasons",
        json={
            "name": " Season One ",
            "selected_set_id": str(set_record.id),
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "initial_pack_count": 6,
            "season_pack_count": 15,
            "include_commissioner_as_member": False,
        },
    )

    assert response.status_code == 201
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["actor_user_id"] == admin.id
    assert calls[0]["name"] == "Season One"
    assert calls[0]["week_start_day"] is WeekDay.SATURDAY
    assert calls[0]["business_timezone"] == "America/New_York"
    assert calls[0]["initial_pack_count"] == 6
    assert calls[0]["season_pack_count"] == 15
    assert calls[0]["secondary_selected_set_id"] is None
    assert calls[0]["secondary_season_pack_count"] == 0
    assert calls[0]["include_commissioner_as_member"] is False
    assert response.json() == {
        "season": {
            "id": str(season.id),
            "name": "Season One",
            "status": "draft",
            "selected_set": {
                "id": str(set_record.id),
                "code": "tst",
                "name": "Test Set",
            },
            "selected_set_id": str(set_record.id),
            "secondary_selected_set": None,
            "secondary_selected_set_id": None,
            "additional_selected_set_ids": [],
            "additional_selected_sets": [],
            "season_start_date": "2026-06-01",
            "week_start_day": "saturday",
            "business_timezone": "America/New_York",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "initial_pack_count": 6,
            "season_pack_count": 15,
            "secondary_season_pack_count": 0,
            "include_commissioner_as_member": False,
            "max_copies_per_card": None,
            "active_participant_count": 0,
            "pending_invite_count": 0,
            "current_user_role": "commissioner",
            "user_is_participant": True,
            "user_has_pending_invite": False,
            "lifecycle_phase": "draft",
            "can_publish": True,
            "publish_blockers": [],
            "can_archive": False,
            "auto_archive_due_at": None,
        }
    }
    assert "token" not in response.text
    assert "password" not in response.text


def test_season_create_contract_omits_removed_public_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    admin = _user(username="admin")
    set_record = _set_record()
    season = _season(set_record.id, admin.id)
    calls: list[dict[str, object]] = []

    async def fake_create_season(*args: object, **kwargs: object) -> CreatedSeasonResult:
        calls.append({"args": args, **kwargs})
        return CreatedSeasonResult(
            detail=SeasonDetailResult(
                season=season,
                selected_set=set_record,
                active_participant_count=0,
                pending_invite_count=0,
                current_user_role=SeasonParticipantRole.COMMISSIONER,
                user_is_participant=True,
                user_has_pending_invite=False,
                lifecycle=SeasonLifecycleState(
                    status=SeasonStatus.DRAFT,
                    phase="draft",
                    can_publish=True,
                    publish_blockers=(),
                    can_archive=False,
                    auto_archive_due_at=None,
                ),
            )
        )

    monkeypatch.setattr(season_services, "create_season", fake_create_season)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("season_settings.write",),
        user=admin,
    )
    client = TestClient(app)

    response = client.post(
        "/api/v1/seasons",
        json={
            "name": " Season One ",
            "selected_set_id": str(set_record.id),
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "initial_pack_count": 6,
            "season_pack_count": 15,
        },
    )

    assert response.status_code == 201
    assert "description" not in calls[0]
    assert "visibility" not in calls[0]
    assert "join_policy" not in calls[0]
    assert "description" not in response.json()["season"]
    assert "visibility" not in response.json()["season"]
    assert "join_policy" not in response.json()["season"]


def test_season_create_contract_includes_secondary_set_pack_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    admin = _user(username="admin")
    primary_set = _set_record(code="pri", name="Primary Set")
    secondary_set = _set_record(code="sec", name="Secondary Set")
    season = _season(
        primary_set.id,
        admin.id,
        secondary_selected_set_id=secondary_set.id,
        secondary_season_pack_count=4,
    )
    calls: list[dict[str, object]] = []

    async def fake_create_season(*args: object, **kwargs: object) -> CreatedSeasonResult:
        calls.append({"args": args, **kwargs})
        return CreatedSeasonResult(
            detail=SeasonDetailResult(
                season=season,
                selected_set=primary_set,
                secondary_selected_set=secondary_set,
                active_participant_count=0,
                pending_invite_count=0,
                current_user_role=SeasonParticipantRole.COMMISSIONER,
                user_is_participant=True,
                user_has_pending_invite=False,
                lifecycle=SeasonLifecycleState(
                    status=SeasonStatus.DRAFT,
                    phase="draft",
                    can_publish=True,
                    publish_blockers=(),
                    can_archive=False,
                    auto_archive_due_at=None,
                ),
            )
        )

    monkeypatch.setattr(season_services, "create_season", fake_create_season)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("season_settings.write",),
        user=admin,
    )
    client = TestClient(app)

    response = client.post(
        "/api/v1/seasons",
        json={
            "name": " Season One ",
            "selected_set_id": str(primary_set.id),
            "secondary_selected_set_id": str(secondary_set.id),
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "initial_pack_count": 6,
            "season_pack_count": 15,
            "secondary_season_pack_count": 4,
        },
    )

    assert response.status_code == 201
    assert calls[0]["selected_set_id"] == primary_set.id
    assert calls[0]["secondary_selected_set_id"] == secondary_set.id
    assert calls[0]["secondary_season_pack_count"] == 4
    assert response.json()["season"]["selected_set_id"] == str(primary_set.id)
    assert response.json()["season"]["secondary_selected_set_id"] == str(secondary_set.id)
    assert response.json()["season"]["secondary_selected_set"] == {
        "id": str(secondary_set.id),
        "code": "sec",
        "name": "Secondary Set",
    }
    assert response.json()["season"]["secondary_season_pack_count"] == 4


def test_season_create_contract_round_trips_ordered_additional_sets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    admin = _user(username="admin")
    primary_set = _set_record(code="pri", name="Primary Set")
    first_additional_set = _set_record(code="one", name="First Additional Set")
    second_additional_set = _set_record(code="two", name="Second Additional Set")
    season = _season(
        primary_set.id,
        admin.id,
        secondary_selected_set_id=first_additional_set.id,
    )
    calls: list[dict[str, object]] = []

    async def fake_create_season(*args: object, **kwargs: object) -> CreatedSeasonResult:
        calls.append({"args": args, **kwargs})
        return CreatedSeasonResult(
            detail=SeasonDetailResult(
                season=season,
                selected_set=primary_set,
                secondary_selected_set=first_additional_set,
                additional_selected_sets=(first_additional_set, second_additional_set),
                active_participant_count=0,
                pending_invite_count=0,
                current_user_role=SeasonParticipantRole.COMMISSIONER,
                user_is_participant=True,
                user_has_pending_invite=False,
                lifecycle=SeasonLifecycleState(
                    status=SeasonStatus.DRAFT,
                    phase="draft",
                    can_publish=True,
                    publish_blockers=(),
                    can_archive=False,
                    auto_archive_due_at=None,
                ),
            )
        )

    monkeypatch.setattr(season_services, "create_season", fake_create_season)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("season_settings.write",),
        user=admin,
    )
    client = TestClient(app)

    response = client.post(
        "/api/v1/seasons",
        json={
            "name": "Season One",
            "selected_set_id": str(primary_set.id),
            "additional_selected_set_ids": [
                str(first_additional_set.id),
                str(second_additional_set.id),
            ],
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "initial_pack_count": 6,
            "season_pack_count": 15,
        },
    )

    assert response.status_code == 201
    assert calls[0]["additional_selected_set_ids"] == [
        first_additional_set.id,
        second_additional_set.id,
    ]
    assert response.json()["season"]["additional_selected_set_ids"] == [
        str(first_additional_set.id),
        str(second_additional_set.id),
    ]
    assert response.json()["season"]["additional_selected_sets"] == [
        {
            "id": str(first_additional_set.id),
            "code": "one",
            "name": "First Additional Set",
        },
        {
            "id": str(second_additional_set.id),
            "code": "two",
            "name": "Second Additional Set",
        },
    ]


def test_update_season_settings_passes_all_additional_sets_to_service(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    primary_set = _set_record(code="pri", name="Primary Set")
    first_additional_set = _set_record(code="one", name="First Additional Set")
    second_additional_set = _set_record(code="two", name="Second Additional Set")
    season = _season(
        primary_set.id,
        commissioner.id,
        secondary_selected_set_id=first_additional_set.id,
    )
    calls: list[dict[str, object]] = []

    async def fake_update_season_settings(*args: object, **kwargs: object) -> SeasonDetailResult:
        calls.append({"args": args, **kwargs})
        return SeasonDetailResult(
            season=season,
            selected_set=primary_set,
            secondary_selected_set=first_additional_set,
            additional_selected_sets=(first_additional_set, second_additional_set),
            active_participant_count=1,
            pending_invite_count=0,
            current_user_role=SeasonParticipantRole.COMMISSIONER,
            user_is_participant=True,
            user_has_pending_invite=False,
            lifecycle=SeasonLifecycleState(
                status=SeasonStatus.DRAFT,
                phase="draft",
                can_publish=True,
                publish_blockers=(),
                can_archive=False,
                auto_archive_due_at=None,
            ),
        )

    monkeypatch.setattr(season_services, "update_season_settings", fake_update_season_settings)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.put(
        f"/api/v1/seasons/{season.id}/settings",
        json={
            "selected_set_id": str(primary_set.id),
            "additional_selected_set_ids": [
                str(first_additional_set.id),
                str(second_additional_set.id),
            ],
            "participant_limit": 10,
        },
    )

    assert response.status_code == 200
    assert calls[0]["additional_selected_set_ids"] == [
        first_additional_set.id,
        second_additional_set.id,
    ]


def test_commissioner_draft_list_returns_scoped_drafts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id, status=SeasonStatus.DRAFT)
    detail = SeasonDetailResult(
        season=season,
        selected_set=set_record,
        active_participant_count=1,
        pending_invite_count=0,
        current_user_role=SeasonParticipantRole.COMMISSIONER,
        user_is_participant=True,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.DRAFT,
            phase="draft",
            can_publish=False,
            publish_blockers=("regular_season_end_date_required",),
            can_archive=False,
            auto_archive_due_at=None,
        ),
    )
    calls: list[dict[str, object]] = []

    async def fake_list_commissioner_draft_seasons(
        *args: object,
        **kwargs: object,
    ) -> season_services.SeasonDraftPage:
        calls.append({"args": args, **kwargs})
        return season_services.SeasonDraftPage(
            results=[detail],
            limit=25,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(
        season_services,
        "list_commissioner_draft_seasons",
        fake_list_commissioner_draft_seasons,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_settings.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/drafts")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
            "limit": 25,
            "offset": 0,
        }
    ]
    assert response.json()["items"][0]["id"] == str(season.id)
    assert response.json()["items"][0]["status"] == "draft"
    assert response.json()["items"][0]["initial_pack_count"] == 6
    assert response.json()["items"][0]["season_pack_count"] == 15


def test_commissioner_upcoming_list_returns_scoped_scheduled_future_seasons(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        name="Upcoming Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 7, 4),
        season_end_date=date(2026, 8, 29),
    )
    detail = SeasonDetailResult(
        season=season,
        selected_set=set_record,
        active_participant_count=1,
        pending_invite_count=0,
        current_user_role=SeasonParticipantRole.COMMISSIONER,
        user_is_participant=True,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.SCHEDULED,
            phase="scheduled",
            can_publish=False,
            publish_blockers=("season_already_published",),
            can_archive=False,
            auto_archive_due_at=None,
        ),
    )
    calls: list[dict[str, object]] = []

    async def fake_list_commissioner_upcoming_seasons(
        *args: object,
        **kwargs: object,
    ) -> season_services.SeasonListPage:
        calls.append({"args": args, **kwargs})
        return season_services.SeasonListPage(
            results=[detail],
            limit=25,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(
        season_services,
        "list_commissioner_upcoming_seasons",
        fake_list_commissioner_upcoming_seasons,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_overview.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/commissioner/upcoming?limit=25&offset=0")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
            "limit": 25,
            "offset": 0,
        }
    ]
    assert response.json()["items"][0]["id"] == str(season.id)
    assert response.json()["items"][0]["status"] == "scheduled"
    assert response.json()["items"][0]["active_participant_count"] == 1


def test_commissioner_can_delete_own_draft_season(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    season_id = uuid.uuid4()
    calls: list[dict[str, object]] = []

    async def fake_delete_draft_season(*args: object, **kwargs: object) -> None:
        calls.append({"args": args, **kwargs})

    monkeypatch.setattr(
        season_services,
        "delete_draft_season",
        fake_delete_draft_season,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_settings.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.delete(f"/api/v1/seasons/{season_id}/draft")

    assert response.status_code == 204
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
            "request_id": None,
            "season_id": season_id,
        }
    ]


def test_commissioner_can_cancel_own_upcoming_season(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    season_id = uuid.uuid4()
    calls: list[dict[str, object]] = []

    async def fake_cancel_upcoming_season(*args: object, **kwargs: object) -> None:
        calls.append({"args": args, **kwargs})

    monkeypatch.setattr(
        season_services,
        "cancel_upcoming_season",
        fake_cancel_upcoming_season,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_lifecycle.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{season_id}/cancel")

    assert response.status_code == 204
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
            "request_id": None,
            "season_id": season_id,
        }
    ]


def test_commissioner_focus_returns_season_for_current_commissioner(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 6),
    )
    detail = SeasonDetailResult(
        season=season,
        selected_set=set_record,
        active_participant_count=2,
        pending_invite_count=1,
        current_user_role=SeasonParticipantRole.COMMISSIONER,
        user_is_participant=True,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.SCHEDULED,
            phase="scheduled",
            can_publish=False,
            publish_blockers=("season_already_published",),
            can_archive=False,
            auto_archive_due_at=None,
        ),
    )
    calls: list[dict[str, object]] = []

    async def fake_get_commissioner_season_focus(*args: object, **kwargs: object) -> (
        CommissionerSeasonFocusResult
    ):
        calls.append({"args": args, **kwargs})
        return CommissionerSeasonFocusResult(focus="upcoming", detail=detail)

    monkeypatch.setattr(
        season_services,
        "get_commissioner_season_focus",
        fake_get_commissioner_season_focus,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_overview.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/commissioner-focus")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
        }
    ]
    assert response.json()["focus"] == "upcoming"
    assert response.json()["season"]["id"] == str(season.id)
    assert response.json()["season"]["current_user_role"] == "commissioner"


def test_commissioner_focus_passes_admin_flag_for_admin_users(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    admin = _user(username="psl_admin")
    set_record = _set_record()
    season = _season(
        set_record.id,
        admin.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 6),
    )
    detail = SeasonDetailResult(
        season=season,
        selected_set=set_record,
        active_participant_count=2,
        pending_invite_count=1,
        current_user_role=None,
        user_is_participant=False,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.SCHEDULED,
            phase="scheduled",
            can_publish=False,
            publish_blockers=("season_already_published",),
            can_archive=False,
            auto_archive_due_at=None,
        ),
    )
    calls: list[dict[str, object]] = []

    async def fake_get_commissioner_season_focus(*args: object, **kwargs: object) -> (
        CommissionerSeasonFocusResult
    ):
        calls.append({"args": args, **kwargs})
        return CommissionerSeasonFocusResult(focus="upcoming", detail=detail)

    monkeypatch.setattr(
        season_services,
        "get_commissioner_season_focus",
        fake_get_commissioner_season_focus,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("season_overview.write",),
        user=admin,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/commissioner-focus")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": True,
            "actor_user_id": admin.id,
        }
    ]
    assert response.json()["focus"] == "upcoming"
    assert response.json()["season"]["id"] == str(season.id)
    assert response.json()["season"]["current_user_role"] is None


def test_commissioner_dashboard_returns_current_summary_and_member_cards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    member = _user(username="embermage", display_name="Ember Mage")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 6, 6),
    )
    detail = SeasonDetailResult(
        season=season,
        selected_set=set_record,
        active_participant_count=2,
        pending_invite_count=0,
        current_user_role=SeasonParticipantRole.COMMISSIONER,
        user_is_participant=True,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.ACTIVE,
            phase="regular_season",
            can_publish=False,
            publish_blockers=("season_already_published",),
            can_archive=False,
            auto_archive_due_at=None,
        ),
    )
    calls: list[dict[str, object]] = []

    async def fake_get_commissioner_dashboard(*args: object, **kwargs: object) -> (
        CommissionerDashboardResult
    ):
        calls.append({"args": args, **kwargs})
        return CommissionerDashboardResult(
            focus="current",
            detail=detail,
            current_week_label="Week 3",
            members=(
                CommissionerDashboardMemberResult(
                    user=commissioner,
                    position=1,
                    match_record="2-0",
                    total_card_pool_count=52,
                ),
                CommissionerDashboardMemberResult(
                    user=member,
                    position=2,
                    match_record="1-1",
                    total_card_pool_count=48,
                ),
            ),
        )

    monkeypatch.setattr(
        season_services,
        "get_commissioner_dashboard",
        fake_get_commissioner_dashboard,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_overview.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/commissioner/dashboard")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
        }
    ]
    body = response.json()
    assert body["focus"] == "current"
    assert body["season"]["id"] == str(season.id)
    assert body["current_week_label"] == "Week 3"
    assert body["members"] == [
        {
            "user": {
                "id": str(commissioner.id),
                "username": "commish",
                "display_name": "Player",
            },
            "position": 1,
            "match_record": "2-0",
            "total_card_pool_count": 52,
        },
        {
            "user": {
                "id": str(member.id),
                "username": "embermage",
                "display_name": "Ember Mage",
            },
            "position": 2,
            "match_record": "1-1",
            "total_card_pool_count": 48,
        },
    ]


def test_commissioner_focus_selects_current_before_upcoming(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    current_season = _season(
        set_record.id,
        actor.id,
        name="Current Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 5, 1),
        season_end_date=date(2026, 6, 30),
    )
    upcoming_season = _season(
        set_record.id,
        actor.id,
        name="Upcoming Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 6),
        season_end_date=date(2026, 8, 29),
    )
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=current_season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    db = FakeSeasonSession(
        execute_results=[
            [upcoming_season, current_season],
            [set_record],
            [participant],
            [],
            [],
        ]
    )
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 5, 31, 12, 0, tzinfo=UTC),
    )

    result = asyncio.run(
        season_services.get_commissioner_season_focus(
            db,
            actor_user_id=actor.id,
        )
    )

    assert result.focus == "current"
    assert result.detail is not None
    assert result.detail.season is current_season
    assert result.detail.current_user_role is SeasonParticipantRole.COMMISSIONER


def test_commissioner_focus_selects_completed_buffer_before_upcoming(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    completed_season = _season(
        set_record.id,
        actor.id,
        name="Completed Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 5, 1),
        season_end_date=date(2026, 5, 28),
        playoff_start_date=date(2026, 5, 29),
        playoff_end_date=date(2026, 6, 4),
    )
    upcoming_season = _season(
        set_record.id,
        actor.id,
        name="Upcoming Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 7, 4),
        season_end_date=date(2026, 8, 29),
    )
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=completed_season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    db = FakeSeasonSession(
        execute_results=[
            [upcoming_season, completed_season],
            [set_record],
            [participant],
            [],
            [],
        ]
    )
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 6, 12, 0, tzinfo=UTC),
    )

    result = asyncio.run(
        season_services.get_commissioner_season_focus(
            db,
            actor_user_id=actor.id,
        )
    )

    assert result.focus == "latest_completed"
    assert result.detail is not None
    assert result.detail.season is completed_season


def test_commissioner_dashboard_current_includes_week_standings_and_pool_counts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commissioner = _user(username="commish")
    member = _user(username="embermage", display_name="Ember Mage")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        name="Current Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 31),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    member_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=member.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite_acceptance",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    round_one = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Week 1",
        round_start_date=date(2026, 6, 6),
    )
    round_two = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=2,
        label="Week 2",
        round_start_date=date(2026, 6, 13),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_one.id,
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_participant_id=commissioner_participant.id,
        player_two_participant_id=member_participant.id,
        player_one_user_id=commissioner.id,
        player_two_user_id=member.id,
    )
    match_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=commissioner.id,
        player_one_game_wins=2,
        player_two_game_wins=1,
    )
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [schedule],
            [set_record],
            [commissioner_participant, member_participant],
            [],
            [],
            [(commissioner_participant, commissioner), (member_participant, member)],
            [round_one, round_two],
            [match],
            [match_result],
            [(commissioner.id, 52), (member.id, 48)],
        ]
    )
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 15, 12, 0, tzinfo=UTC),
    )

    result = asyncio.run(
        season_services.get_commissioner_dashboard(
            db,
            actor_user_id=commissioner.id,
        )
    )

    assert result.focus == "current"
    assert result.current_week_label == "Week 2"
    assert result.detail is not None
    assert result.detail.season is season
    assert [
        (
            member.user.username,
            member.position,
            member.match_record,
            member.total_card_pool_count,
        )
        for member in result.members
    ] == [
        ("commish", 1, "1-0", 52),
        ("embermage", 2, "0-1", 48),
    ]


def test_commissioner_dashboard_auto_publishes_current_draft_schedule(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commissioner = _user(username="commish")
    member = _user(username="embermage", display_name="Ember Mage")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        name="Current Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 31),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    member_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=member.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite_acceptance",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    draft_schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.DRAFT,
        version=1,
    )
    round_one = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=draft_schedule.id,
        round_number=1,
        label="Week 1",
        round_start_date=date(2026, 6, 6),
    )
    round_two = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=draft_schedule.id,
        round_number=2,
        label="Week 2",
        round_start_date=date(2026, 6, 13),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=draft_schedule.id,
        round_id=round_one.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=commissioner_participant.id,
        player_two_participant_id=member_participant.id,
        player_one_user_id=commissioner.id,
        player_two_user_id=member.id,
    )
    class DashboardAutoPublishSession(FakeSeasonSession):
        async def execute(self, statement: object) -> FakeExecuteResult:
            self.executed_statements.append(statement)
            statement_text = str(statement)
            if "FROM seasons" in statement_text:
                return FakeExecuteResult([season])
            if "FROM scryfall_sets" in statement_text:
                return FakeExecuteResult([set_record])
            if "FROM season_participants JOIN users" in statement_text:
                return FakeExecuteResult(
                    [(commissioner_participant, commissioner), (member_participant, member)]
                )
            if "FROM season_participants" in statement_text:
                return FakeExecuteResult([commissioner_participant, member_participant])
            if "FROM season_invites" in statement_text:
                return FakeExecuteResult([])
            if "FROM season_schedules" in statement_text:
                return FakeExecuteResult([])
            if "FROM season_schedule_rounds" in statement_text:
                return FakeExecuteResult([round_one, round_two])
            if "FROM season_matches" in statement_text:
                return FakeExecuteResult([match])
            if "FROM season_match_results" in statement_text:
                return FakeExecuteResult([])
            if "FROM season_card_pool_entries" in statement_text:
                return FakeExecuteResult([(commissioner.id, 52), (member.id, 48)])
            return FakeExecuteResult([])

    db = DashboardAutoPublishSession(execute_results=[])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 15, 12, 0, tzinfo=UTC),
    )
    publish_calls: list[dict[str, object]] = []

    async def fake_publish_schedule(*args: object, **kwargs: object) -> object:
        publish_calls.append(kwargs)
        draft_schedule.status = SeasonScheduleStatus.PUBLISHED
        draft_schedule.published_at = datetime(2026, 6, 15, 12, 0, tzinfo=UTC)

        class Result:
            schedule = draft_schedule

        return Result()

    monkeypatch.setattr(schedule_services, "publish_schedule", fake_publish_schedule)

    result = asyncio.run(
        season_services.get_commissioner_dashboard(
            db,
            actor_user_id=commissioner.id,
        )
    )

    assert publish_calls == [
        {
            "season_id": season.id,
            "actor_user_id": commissioner.id,
            "actor_global_roles": (),
            "request_id": None,
        }
    ]
    assert draft_schedule.status is SeasonScheduleStatus.PUBLISHED
    assert result.focus == "current"
    assert result.current_week_label == "Week 2"
    assert [member.match_record for member in result.members] == ["0-0", "0-0"]


def test_commissioner_focus_selects_season_for_admin_without_commissioner_participation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    admin = _user(username="psl_admin")
    commissioner = _user(username="commish")
    set_record = _set_record()
    current_season = _season(
        set_record.id,
        commissioner.id,
        name="Current Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 5, 1),
        season_end_date=date(2026, 6, 30),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=current_season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    db = FakeSeasonSession(
        execute_results=[
            [current_season],
            [set_record],
            [],
            [],
            [],
        ]
    )
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 5, 31, 12, 0, tzinfo=UTC),
    )

    result = asyncio.run(
        season_services.get_commissioner_season_focus(
            db,
            actor_user_id=admin.id,
            actor_is_admin=True,
        )
    )

    assert commissioner_participant.role is SeasonParticipantRole.COMMISSIONER
    assert result.focus == "current"
    assert result.detail is not None
    assert result.detail.season is current_season
    assert result.detail.current_user_role is None


def test_list_participants_returns_capabilities_pending_items_and_actions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    member = _user(username="member", display_name="Member")
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id)
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=member.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite_acceptance",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=member.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:invite",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    calls: list[dict[str, object]] = []

    async def fake_list_participants(*args: object, **kwargs: object) -> SeasonParticipantsPage:
        calls.append({"args": args, **kwargs})
        return SeasonParticipantsPage(
            results=[
                SeasonParticipantResult(
                    participant=participant,
                    user=member,
                    available_actions=("remove",),
                )
            ],
            pending_invites=[
                SeasonInviteMutationResult(
                    invite=invite,
                    season=season,
                    invitee=member,
                    actor=commissioner,
                )
            ],
            capabilities=SeasonParticipationCapabilities(
                can_invite_users=True,
                can_remove_participants=True,
            ),
            limit=50,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(season_services, "list_season_participants", fake_list_participants)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=commissioner)
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{season.id}/participants")

    assert response.status_code == 200
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season.id
    assert response.json() == {
        "items": [
            {
                "id": str(participant.id),
                "user": {
                    "id": str(member.id),
                    "username": "member",
                    "display_name": "Member",
                },
                "role": "member",
                "status": "active",
                "joined_via": "invite_acceptance",
                "joined_at": "2026-05-25T12:00:00Z",
                "removed_at": None,
                "available_actions": ["remove"],
            }
        ],
        "pending_invites": [
            {
                "id": str(invite.id),
                "season_id": str(season.id),
                "invitee": {
                    "id": str(member.id),
                    "username": "member",
                    "display_name": "Member",
                },
                "invited_by": {
                    "id": str(commissioner.id),
                    "username": "commish",
                    "display_name": "Player",
                },
                "status": "pending",
                "expires_at": "2026-06-01T12:00:00Z",
                "sent_at": "2026-05-25T12:00:00Z",
                "resent_at": None,
                "accepted_at": None,
                "declined_at": None,
                "canceled_at": None,
                "available_actions": [],
            }
        ],
        "capabilities": {
            "can_invite_users": True,
            "can_remove_participants": True,
        },
        "pagination": {"limit": 50, "offset": 0, "has_more": False},
    }
    assert "token" not in response.text


def test_commissioner_invite_search_returns_username_only_candidates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    member = _user(username="embermage", email="ember@example.test", display_name="Ember Mage")
    declined_member = _user(
        username="declinedmage",
        email="declined@example.test",
        display_name="Declined Mage",
    )
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id, status=SeasonStatus.SCHEDULED)
    declined_invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=declined_member.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:declined",
        status=SeasonInviteStatus.DECLINED,
        expires_at=datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        declined_at=datetime(2026, 5, 26, 12, 0, tzinfo=UTC),
    )
    calls: list[dict[str, object]] = []

    async def fake_search_season_invite_candidates(
        *args: object,
        **kwargs: object,
    ) -> season_services.SeasonInviteCandidatePage:
        calls.append({"args": args, **kwargs})
        return season_services.SeasonInviteCandidatePage(
            results=[
                season_services.SeasonInviteCandidateResult(
                    user=member,
                    invite_status="inviteable",
                    can_invite=True,
                ),
                season_services.SeasonInviteCandidateResult(
                    user=declined_member,
                    invite=declined_invite,
                    invite_status="declined",
                    can_invite=True,
                ),
            ],
            limit=25,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(
        season_services,
        "search_season_invite_candidates",
        fake_search_season_invite_candidates,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_invites.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{season.id}/invites/search?q=ember&limit=25&offset=0")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
            "limit": 25,
            "offset": 0,
            "query": "ember",
            "season_id": season.id,
        }
    ]
    assert response.json() == {
        "items": [
            {
                "user_id": str(member.id),
                "username": "embermage",
                "invite_id": None,
                "invite_status": "inviteable",
                "can_invite": True,
            },
            {
                "user_id": str(declined_member.id),
                "username": "declinedmage",
                "invite_id": str(declined_invite.id),
                "invite_status": "declined",
                "can_invite": True,
            },
        ],
        "pagination": {"limit": 25, "offset": 0, "has_more": False},
    }
    assert "ember@example.test" not in response.text
    assert "Ember Mage" not in response.text


def test_invite_candidate_search_does_not_match_email_substrings() -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        actor.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    db = FakeSeasonSession(execute_results=[[season], [commissioner_participant], []])

    asyncio.run(
        season_services.search_season_invite_candidates(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_is_admin=False,
            query="example.test",
            limit=25,
            offset=0,
        )
    )

    user_search_predicate = str(db.executed_statements[2]).split("WHERE ", maxsplit=1)[1]
    assert "users.email" not in user_search_predicate
    assert "users.username" in user_search_predicate
    assert "users.display_name" in user_search_predicate


def test_commissioner_cancel_invite_marks_pending_invite_canceled() -> None:
    actor = _user(username="commish")
    invitee = _user(username="member")
    set_record = _set_record()
    season = _season(
        set_record.id,
        actor.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=actor.id,
        token_hash="sha256:invite",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [commissioner_participant],
            [invite],
            [invitee],
            [actor],
        ]
    )
    timestamp = datetime(2026, 6, 25, 13, 0, tzinfo=UTC)

    result = asyncio.run(
        season_services.cancel_season_invite(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_is_admin=False,
            invite_id=invite.id,
            request_id="request-123",
            now=timestamp,
        )
    )

    audit_events = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.invite is invite
    assert result.invitee is invitee
    assert result.actor is actor
    assert invite.status is SeasonInviteStatus.CANCELED
    assert invite.canceled_at == timestamp
    assert invite.canceled_by_user_id == actor.id
    assert audit_events[0].action == "invite.cancel"
    assert db.commit_count == 1


def test_current_user_accepts_invite_by_id_without_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id, status=SeasonStatus.SCHEDULED)
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:invite",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    calls: list[dict[str, object]] = []

    async def fake_accept_current_user_season_invite(
        *args: object,
        **kwargs: object,
    ) -> SeasonInviteMutationResult:
        calls.append({"args": args, **kwargs})
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=commissioner,
        )

    monkeypatch.setattr(
        season_services,
        "accept_current_user_season_invite",
        fake_accept_current_user_season_invite,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=invitee)
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/invites/{invite.id}/accept",
        headers={"x-request-id": "request-123"},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_user_id": invitee.id,
            "invite_id": invite.id,
            "request_id": "request-123",
        }
    ]
    assert response.json()["invite"]["id"] == str(invite.id)
    assert "token" not in response.text


def test_current_user_invite_id_accept_adds_member_and_decline_notifies_commissioner() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    accepted_invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:accepted",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    accept_db = FakeSeasonSession(
        execute_results=[
            [accepted_invite],
            [season],
            [],
            [invitee],
            [commissioner],
            [],
        ]
    )
    accepted_at = datetime(2026, 6, 25, 13, 0, tzinfo=UTC)

    accepted_result = asyncio.run(
        season_services.accept_current_user_season_invite(
            accept_db,
            actor_user_id=invitee.id,
            invite_id=accepted_invite.id,
            request_id="request-accept",
            now=accepted_at,
        )
    )

    created_participants = [
        item for item in accept_db.added if isinstance(item, SeasonParticipant)
    ]
    accept_audit_events = [item for item in accept_db.added if isinstance(item, AuditLog)]
    assert accepted_result.invite is accepted_invite
    assert accepted_invite.status is SeasonInviteStatus.ACCEPTED
    assert accepted_invite.accepted_at == accepted_at
    assert created_participants[0].user_id == invitee.id
    assert created_participants[0].role is SeasonParticipantRole.MEMBER
    assert accept_audit_events[0].action == "invite.accept"
    assert accept_db.commit_count == 1

    declined_invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:declined",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    decline_db = FakeSeasonSession(
        execute_results=[
            [declined_invite],
            [season],
            [invitee],
            [commissioner],
            [commissioner_participant],
        ]
    )
    declined_at = datetime(2026, 6, 25, 14, 0, tzinfo=UTC)

    declined_result = asyncio.run(
        season_services.decline_current_user_season_invite(
            decline_db,
            actor_user_id=invitee.id,
            invite_id=declined_invite.id,
            request_id="request-decline",
            now=declined_at,
        )
    )

    notifications = [item for item in decline_db.added if isinstance(item, Notification)]
    decline_audit_events = [item for item in decline_db.added if isinstance(item, AuditLog)]
    assert declined_result.invite is declined_invite
    assert declined_invite.status is SeasonInviteStatus.DECLINED
    assert declined_invite.declined_at == declined_at
    assert notifications[0].user_id == commissioner.id
    assert notifications[0].metadata_json == {"invite_id": str(declined_invite.id)}
    assert decline_audit_events[0].action == "invite.decline"
    assert decline_db.commit_count == 1


def test_commissioner_cancel_upcoming_season_deletes_scheduled_season_and_releases_members(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    timestamp = datetime(2026, 6, 25, 13, 0, tzinfo=UTC)
    monkeypatch.setattr(season_shared, "utc_now", lambda: timestamp)

    actor_id = uuid.uuid4()
    target_season_id = uuid.uuid4()
    other_season_id = uuid.uuid4()
    target_participant_id = uuid.uuid4()
    other_participant_id = uuid.uuid4()
    target_schedule_id = uuid.uuid4()
    other_schedule_id = uuid.uuid4()
    target_round_id = uuid.uuid4()
    other_round_id = uuid.uuid4()
    target_match_id = uuid.uuid4()
    other_match_id = uuid.uuid4()
    target_bracket_id = uuid.uuid4()
    other_bracket_id = uuid.uuid4()
    target_deck_id = uuid.uuid4()
    other_deck_id = uuid.uuid4()
    target_audit_id = uuid.uuid4()
    other_audit_id = uuid.uuid4()

    deleted_rows = {
        "seasons": target_season_id,
        "season_participants": target_participant_id,
        "season_invites": uuid.uuid4(),
        "notifications": uuid.uuid4(),
        "season_schedules": target_schedule_id,
        "season_schedule_participants": uuid.uuid4(),
        "season_schedule_rounds": target_round_id,
        "season_matches": target_match_id,
        "season_result_submissions": uuid.uuid4(),
        "season_match_results": uuid.uuid4(),
        "season_playoff_brackets": target_bracket_id,
        "season_playoff_seeds": uuid.uuid4(),
        "season_playoff_matches": uuid.uuid4(),
        "season_decks": target_deck_id,
        "season_deck_cards": uuid.uuid4(),
        "season_card_pool_entries": uuid.uuid4(),
        "season_final_snapshots": uuid.uuid4(),
        "season_weekly_snapshots": uuid.uuid4(),
        "season_history_events": uuid.uuid4(),
    }
    remaining_rows = {
        "seasons": other_season_id,
        "season_participants": other_participant_id,
        "season_invites": uuid.uuid4(),
        "notifications": uuid.uuid4(),
        "season_schedules": other_schedule_id,
        "season_schedule_participants": uuid.uuid4(),
        "season_schedule_rounds": other_round_id,
        "season_matches": other_match_id,
        "season_result_submissions": uuid.uuid4(),
        "season_match_results": uuid.uuid4(),
        "season_playoff_brackets": other_bracket_id,
        "season_playoff_seeds": uuid.uuid4(),
        "season_playoff_matches": uuid.uuid4(),
        "season_decks": other_deck_id,
        "season_deck_cards": uuid.uuid4(),
        "season_card_pool_entries": uuid.uuid4(),
        "season_final_snapshots": uuid.uuid4(),
        "season_weekly_snapshots": uuid.uuid4(),
        "season_history_events": uuid.uuid4(),
    }

    engine = _cancel_cleanup_engine()
    with Session(engine) as sqlite_session:
        _create_cancel_cleanup_sqlite_tables(sqlite_session)
        for season_id, name in (
            (target_season_id, "Target Season"),
            (other_season_id, "Other Season"),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "seasons",
                id=_uuid_sql(season_id),
                name=name,
                slug=name.lower().replace(" ", "-"),
                status=SeasonStatus.SCHEDULED.value,
                created_by_user_id=_uuid_sql(actor_id),
                season_start_date="2099-06-01",
                week_start_day=WeekDay.SATURDAY.value,
                business_timezone="America/New_York",
                season_end_date="2099-08-31",
                playoff_start_date="2099-09-07",
                playoff_end_date="2099-09-14",
                playoff_slots=4,
                participant_limit=8,
                include_commissioner_as_member=True,
                deck_minimum_size=40,
                initial_pack_count=6,
                season_pack_count=15,
                secondary_season_pack_count=0,
            )

        for participant_id, season_id in (
            (target_participant_id, target_season_id),
            (other_participant_id, other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_participants",
                id=_uuid_sql(participant_id),
                season_id=_uuid_sql(season_id),
                user_id=_uuid_sql(actor_id),
                role=SeasonParticipantRole.COMMISSIONER.value,
                status=SeasonParticipantStatus.ACTIVE.value,
                joined_via="commissioner_action",
            )

        for row_id, season_id in (
            (deleted_rows["season_invites"], target_season_id),
            (remaining_rows["season_invites"], other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_invites",
                id=_uuid_sql(row_id),
                season_id=_uuid_sql(season_id),
            )
        for row_id, season_id in (
            (deleted_rows["notifications"], target_season_id),
            (remaining_rows["notifications"], other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "notifications",
                id=_uuid_sql(row_id),
                season_id=_uuid_sql(season_id),
            )
        for schedule_id, season_id in (
            (target_schedule_id, target_season_id),
            (other_schedule_id, other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_schedules",
                id=_uuid_sql(schedule_id),
                season_id=_uuid_sql(season_id),
            )
        for row_id, schedule_id, participant_id in (
            (
                deleted_rows["season_schedule_participants"],
                target_schedule_id,
                target_participant_id,
            ),
            (
                remaining_rows["season_schedule_participants"],
                other_schedule_id,
                other_participant_id,
            ),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_schedule_participants",
                id=_uuid_sql(row_id),
                schedule_id=_uuid_sql(schedule_id),
                season_participant_id=_uuid_sql(participant_id),
            )
        for round_id, schedule_id in (
            (target_round_id, target_schedule_id),
            (other_round_id, other_schedule_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_schedule_rounds",
                id=_uuid_sql(round_id),
                schedule_id=_uuid_sql(schedule_id),
            )
        for match_id, season_id, schedule_id, round_id in (
            (target_match_id, target_season_id, target_schedule_id, target_round_id),
            (other_match_id, other_season_id, other_schedule_id, other_round_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_matches",
                id=_uuid_sql(match_id),
                season_id=_uuid_sql(season_id),
                schedule_id=_uuid_sql(schedule_id),
                round_id=_uuid_sql(round_id),
            )
        for table_name in ("season_result_submissions", "season_match_results"):
            for row_id, season_id, schedule_id, match_id in (
                (
                    deleted_rows[table_name],
                    target_season_id,
                    target_schedule_id,
                    target_match_id,
                ),
                (
                    remaining_rows[table_name],
                    other_season_id,
                    other_schedule_id,
                    other_match_id,
                ),
            ):
                _insert_sqlite_row(
                    sqlite_session,
                    table_name,
                    id=_uuid_sql(row_id),
                    season_id=_uuid_sql(season_id),
                    schedule_id=_uuid_sql(schedule_id),
                    match_id=_uuid_sql(match_id),
                )
        for bracket_id, season_id, schedule_id in (
            (target_bracket_id, target_season_id, target_schedule_id),
            (other_bracket_id, other_season_id, other_schedule_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_playoff_brackets",
                id=_uuid_sql(bracket_id),
                season_id=_uuid_sql(season_id),
                schedule_id=_uuid_sql(schedule_id),
            )
        for table_name in ("season_playoff_seeds", "season_playoff_matches"):
            for row_id, bracket_id in (
                (deleted_rows[table_name], target_bracket_id),
                (remaining_rows[table_name], other_bracket_id),
            ):
                _insert_sqlite_row(
                    sqlite_session,
                    table_name,
                    id=_uuid_sql(row_id),
                    bracket_id=_uuid_sql(bracket_id),
                )
        for deck_id, season_id in (
            (target_deck_id, target_season_id),
            (other_deck_id, other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_decks",
                id=_uuid_sql(deck_id),
                season_id=_uuid_sql(season_id),
            )
        for row_id, deck_id in (
            (deleted_rows["season_deck_cards"], target_deck_id),
            (remaining_rows["season_deck_cards"], other_deck_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "season_deck_cards",
                id=_uuid_sql(row_id),
                season_deck_id=_uuid_sql(deck_id),
            )
        for table_name in (
            "season_card_pool_entries",
            "season_final_snapshots",
            "season_weekly_snapshots",
            "season_history_events",
        ):
            for row_id, season_id in (
                (deleted_rows[table_name], target_season_id),
                (remaining_rows[table_name], other_season_id),
            ):
                _insert_sqlite_row(
                    sqlite_session,
                    table_name,
                    id=_uuid_sql(row_id),
                    season_id=_uuid_sql(season_id),
                )
        for audit_id, season_id in (
            (target_audit_id, target_season_id),
            (other_audit_id, other_season_id),
        ):
            _insert_sqlite_row(
                sqlite_session,
                "audit_logs",
                id=_uuid_sql(audit_id),
                season_id=_uuid_sql(season_id),
            )
        sqlite_session.commit()

        db = SQLiteSeasonSession(sqlite_session)
        asyncio.run(
            season_services.cancel_upcoming_season(
                db,
                season_id=target_season_id,
                actor_user_id=actor_id,
                actor_is_admin=False,
                request_id="request-123",
            )
        )

        audit_events = [item for item in db.added if isinstance(item, AuditLog)]
        assert audit_events[0].action == "season.cancel"
        assert audit_events[0].season_id is None
        assert audit_events[0].metadata_json == {
            "season_name": "Target Season",
            "previous_status": "scheduled",
            "previous_phase": "scheduled",
        }
        for table_name, row_id in deleted_rows.items():
            assert _uuid_sql(row_id) not in _sqlite_ids(sqlite_session, table_name), table_name
        for table_name, row_id in remaining_rows.items():
            assert _uuid_sql(row_id) in _sqlite_ids(sqlite_session, table_name), table_name
        assert (
            _sqlite_scalar(
                sqlite_session,
                'SELECT season_id FROM "audit_logs" WHERE id = :id',
                id=_uuid_sql(target_audit_id),
            )
            is None
        )
        assert _sqlite_scalar(
            sqlite_session,
            'SELECT season_id FROM "audit_logs" WHERE id = :id',
            id=_uuid_sql(other_audit_id),
        ) == _uuid_sql(other_season_id)
        assert db.commit_count == 1
        assert db.rollback_count == 0


def test_commissioner_can_cancel_current_active_season(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        actor.id,
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 31),
        playoff_start_date=date(2026, 9, 7),
        playoff_end_date=date(2026, 9, 14),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    db = FakeSeasonSession(execute_results=[[season], [commissioner_participant]])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
    )

    asyncio.run(
        season_services.cancel_upcoming_season(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_is_admin=False,
            request_id="request-123",
        )
    )

    audit_events = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_events[0].action == "season.cancel"
    assert audit_events[0].season_id is None
    assert audit_events[0].metadata_json == {
        "season_name": season.name,
        "previous_status": "active",
        "previous_phase": "regular_season",
    }
    assert db.commit_count == 1
    assert db.rollback_count == 0


@pytest.mark.parametrize(
    "status",
    [SeasonStatus.DRAFT, SeasonStatus.COMPLETED, SeasonStatus.ARCHIVED],
)
def test_commissioner_cancel_upcoming_season_rejects_non_scheduled_statuses(
    status: SeasonStatus,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        actor.id,
        status=status,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    db = FakeSeasonSession(execute_results=[[season], [commissioner_participant]])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
    )

    with pytest.raises(season_services.SeasonValidationError) as error:
        asyncio.run(
            season_services.cancel_upcoming_season(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_is_admin=False,
                request_id="request-123",
            )
        )

    assert error.value.code == "season_cancel_not_allowed"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_commissioner_cancel_upcoming_season_rejects_non_commissioner_member(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(
        set_record.id,
        uuid.uuid4(),
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    member_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite",
    )
    db = FakeSeasonSession(execute_results=[[season], [member_participant]])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
    )

    with pytest.raises(season_services.SeasonForbiddenError):
        asyncio.run(
            season_services.cancel_upcoming_season(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_is_admin=False,
                request_id="request-123",
            )
        )

    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_commissioner_cancel_upcoming_season_rejects_permission_user_without_membership(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="othercommish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        uuid.uuid4(),
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    db = FakeSeasonSession(execute_results=[[season], []])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
    )

    with pytest.raises(season_services.SeasonNotFoundError):
        asyncio.run(
            season_services.cancel_upcoming_season(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_is_admin=False,
                request_id="request-123",
            )
        )

    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_admin_can_cancel_upcoming_season_without_season_membership(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    admin = _user(username="admin")
    set_record = _set_record()
    season = _season(
        set_record.id,
        uuid.uuid4(),
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    db = FakeSeasonSession(execute_results=[[season], []])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
    )

    asyncio.run(
        season_services.cancel_upcoming_season(
            db,
            season_id=season.id,
            actor_user_id=admin.id,
            actor_is_admin=True,
            request_id="request-123",
        )
    )

    audit_events = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_events[0].action == "season.cancel"
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_commissioner_cancel_invite_route_returns_canceled_invite(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    invitee = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id, status=SeasonStatus.SCHEDULED)
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:invite",
        status=SeasonInviteStatus.CANCELED,
        expires_at=datetime(2026, 7, 1, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
        canceled_at=datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
        canceled_by_user_id=commissioner.id,
    )
    calls: list[dict[str, object]] = []

    async def fake_cancel_season_invite(
        *args: object,
        **kwargs: object,
    ) -> SeasonInviteMutationResult:
        calls.append({"args": args, **kwargs})
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=commissioner,
        )

    monkeypatch.setattr(
        season_services,
        "cancel_season_invite",
        fake_cancel_season_invite,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_invites.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{season.id}/invites/{invite.id}/cancel")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
            "invite_id": invite.id,
            "request_id": None,
            "season_id": season.id,
        }
    ]
    assert response.json()["invite"]["status"] == "canceled"
    assert response.json()["invite"]["canceled_at"] == "2026-06-25T13:00:00Z"
    assert "token" not in response.text


def test_create_season_adds_creator_commissioner_participant_and_audit_event() -> None:
    actor = _user()
    set_record = _set_record()
    db = FakeSeasonSession(execute_results=[[], [set_record]])

    result = asyncio.run(
        create_season(
            db,
            actor_user_id=actor.id,
            name="Season One",
            selected_set_id=set_record.id,
            secondary_selected_set_id=None,
            season_start_date=date(2099, 6, 1),
            season_end_date=date(2099, 8, 31),
            playoff_start_date=None,
            playoff_end_date=None,
            playoff_slots=4,
            participant_limit=8,
            deck_minimum_size=40,
            initial_pack_count=6,
            season_pack_count=15,
            secondary_season_pack_count=0,
            max_copies_per_card=None,
            week_start_day=WeekDay.SATURDAY,
            business_timezone="America/New_York",
            request_id="request-123",
        )
    )

    created_seasons = [item for item in db.added if isinstance(item, Season)]
    participants = [item for item in db.added if isinstance(item, SeasonParticipant)]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.detail.season is created_seasons[0]
    assert result.detail.selected_set is set_record
    assert result.detail.current_user_role is SeasonParticipantRole.COMMISSIONER
    assert created_seasons[0].initial_pack_count == 6
    assert created_seasons[0].season_pack_count == 15
    assert participants[0].season_id == created_seasons[0].id
    assert participants[0].user_id == actor.id
    assert participants[0].role is SeasonParticipantRole.COMMISSIONER
    assert participants[0].status is SeasonParticipantStatus.ACTIVE
    assert participants[0].joined_via == "commissioner_action"
    assert audit_logs[0].action == "season.create"
    assert audit_logs[0].outcome is AuditOutcome.SUCCEEDED
    assert audit_logs[0].season_id == created_seasons[0].id
    assert audit_logs[0].request_id == "request-123"
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_create_season_persists_ordered_additional_sets() -> None:
    actor = _user()
    base_set = _set_record(code="base")
    first_set = _set_record(code="one")
    second_set = _set_record(code="two")
    db = FakeSeasonSession(execute_results=[[], [base_set], [first_set], [second_set]])

    result = asyncio.run(
        create_season(
            db,
            actor_user_id=actor.id,
            name="Season One",
            selected_set_id=base_set.id,
            secondary_selected_set_id=first_set.id,
            additional_selected_set_ids=[first_set.id, second_set.id],
            season_start_date=date(2099, 6, 1),
            season_end_date=date(2099, 8, 31),
            playoff_start_date=None,
            playoff_end_date=None,
            playoff_slots=4,
            participant_limit=8,
            deck_minimum_size=40,
            initial_pack_count=6,
            season_pack_count=15,
            secondary_season_pack_count=0,
            max_copies_per_card=None,
            week_start_day=WeekDay.SATURDAY,
            business_timezone="America/New_York",
        )
    )

    rows = [item for item in db.added if isinstance(item, SeasonAdditionalSet)]
    assert [(row.set_id, row.position) for row in rows] == [
        (first_set.id, 0),
        (second_set.id, 1),
    ]
    assert result.detail.additional_selected_sets == (first_set, second_set)


def test_create_season_can_exclude_commissioner_from_member_count() -> None:
    actor = _user()
    set_record = _set_record()
    db = FakeSeasonSession(execute_results=[[], [set_record]])

    result = asyncio.run(
        create_season(
            db,
            actor_user_id=actor.id,
            name="Season One",
            selected_set_id=set_record.id,
            secondary_selected_set_id=None,
            season_start_date=date(2099, 6, 1),
            season_end_date=date(2099, 8, 31),
            playoff_start_date=None,
            playoff_end_date=None,
            playoff_slots=4,
            participant_limit=8,
            deck_minimum_size=40,
            initial_pack_count=6,
            season_pack_count=15,
            secondary_season_pack_count=0,
            max_copies_per_card=None,
            week_start_day=WeekDay.SATURDAY,
            business_timezone="America/New_York",
            include_commissioner_as_member=False,
            request_id="request-123",
        )
    )

    created_seasons = [item for item in db.added if isinstance(item, Season)]
    participants = [item for item in db.added if isinstance(item, SeasonParticipant)]
    assert created_seasons[0].include_commissioner_as_member is False
    assert len(participants) == 1
    assert participants[0].season_id == created_seasons[0].id
    assert participants[0].role is SeasonParticipantRole.COMMISSIONER
    assert result.detail.current_user_role is SeasonParticipantRole.COMMISSIONER
    assert result.detail.user_is_participant is True
    assert result.detail.active_participant_count == 0


def test_send_invite_excludes_commissioner_from_member_capacity_when_flag_disabled() -> None:
    actor = _user(username="commish")
    invitee = _user(username="member")
    set_record = _set_record()
    season = _season(
        set_record.id,
        actor.id,
        participant_limit=1,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    season.include_commissioner_as_member = False
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [commissioner_participant],
            [invitee],
            [actor],
            [],
            [],
            [commissioner_participant],
            [],
        ]
    )

    result = asyncio.run(
        season_services.send_season_invite(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_is_admin=False,
            invitee_user_id=invitee.id,
            invite_base_url="https://app.example.test/season-invites",
            request_id="request-123",
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    invites = [item for item in db.added if isinstance(item, SeasonInvite)]
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert result.invitee is invitee
    assert result.actor is actor
    assert invites[0].season_id == season.id
    assert notifications[0].metadata_json == {
        "invited_by_display_name": "Player",
        "invited_by_username": "commish",
        "season_name": "Season One",
    }
    assert db.commit_count == 1


def test_create_season_rejects_initial_pack_count_above_season_pack_count() -> None:
    actor = _user()
    db = FakeSeasonSession(execute_results=[])

    with pytest.raises(season_services.SeasonValidationError) as error:
        asyncio.run(
            create_season(
                db,
                actor_user_id=actor.id,
                name="Season One",
                selected_set_id=None,
                secondary_selected_set_id=None,
                season_start_date=None,
                season_end_date=None,
                playoff_start_date=None,
                playoff_end_date=None,
                playoff_slots=4,
                participant_limit=8,
                deck_minimum_size=40,
                initial_pack_count=16,
                season_pack_count=15,
                secondary_season_pack_count=0,
                max_copies_per_card=None,
                week_start_day=WeekDay.SATURDAY,
                business_timezone="America/New_York",
            )
        )

    assert error.value.code == "invalid_pack_counts"
    assert db.rollback_count == 1


def test_create_season_rejects_start_date_before_business_today(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user()
    db = FakeSeasonSession(execute_results=[[]])
    monkeypatch.setattr(season_shared, "_business_today", lambda now=None: date(2026, 6, 25))

    with pytest.raises(season_services.SeasonValidationError) as error:
        asyncio.run(
            create_season(
                db,
                actor_user_id=actor.id,
                name="Season One",
                selected_set_id=None,
                secondary_selected_set_id=None,
                season_start_date=date(2026, 6, 24),
                season_end_date=date(2026, 8, 31),
                playoff_start_date=date(2026, 9, 7),
                playoff_end_date=date(2026, 9, 14),
                playoff_slots=4,
                participant_limit=8,
                deck_minimum_size=40,
                initial_pack_count=6,
                season_pack_count=15,
                secondary_season_pack_count=0,
                max_copies_per_card=None,
                week_start_day=WeekDay.SATURDAY,
                business_timezone="America/New_York",
            )
        )

    assert error.value.code == "season_start_date_in_past"
    assert db.rollback_count == 1


def test_create_season_rejects_overlapping_draft_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user()
    set_record = _set_record()
    existing_draft = _season(
        set_record.id,
        actor.id,
        name="Existing Draft",
        status=SeasonStatus.DRAFT,
        season_start_date=date(2026, 7, 1),
        season_end_date=date(2026, 8, 1),
        playoff_start_date=date(2026, 8, 8),
        playoff_end_date=date(2026, 8, 15),
    )
    db = FakeSeasonSession(execute_results=[[], [existing_draft]])
    monkeypatch.setattr(season_shared, "_business_today", lambda now=None: date(2026, 6, 25))

    with pytest.raises(season_services.SeasonConflictError) as error:
        asyncio.run(
            create_season(
                db,
                actor_user_id=actor.id,
                name="New Draft",
                selected_set_id=None,
                secondary_selected_set_id=None,
                season_start_date=date(2026, 7, 15),
                season_end_date=date(2026, 9, 1),
                playoff_start_date=date(2026, 9, 8),
                playoff_end_date=date(2026, 9, 15),
                playoff_slots=4,
                participant_limit=8,
                deck_minimum_size=40,
                initial_pack_count=6,
                season_pack_count=15,
                secondary_season_pack_count=0,
                max_copies_per_card=None,
                week_start_day=WeekDay.SATURDAY,
                business_timezone="America/New_York",
            )
        )

    assert error.value.code == "season_lifecycle_conflict"
    assert db.rollback_count == 1


def test_create_season_deck_route_uses_current_user_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    deck = _season_deck(season_id=season.id, user_id=actor.id, name="Season Build")
    calls: list[dict[str, object]] = []

    async def fake_create_season_deck(
        *args: object,
        **kwargs: object,
    ) -> deck_services.SeasonDeckResult:
        calls.append({"args": args, **kwargs})
        return deck_services.SeasonDeckResult(
            deck=deck,
            season=season,
            card_count=0,
            minimum_legal_card_count=season.deck_minimum_size,
            max_copies_per_card=season.max_copies_per_card,
        )

    monkeypatch.setattr(
        deck_services,
        "create_season_deck",
        fake_create_season_deck,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{season.id}/decks",
        json={"name": "Season Build"},
    )

    assert response.status_code == 201
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "name": "Season Build",
            "request_id": None,
        }
    ]
    assert response.json()["deck"]["id"] == str(deck.id)
    assert response.json()["deck"]["minimum_legal_card_count"] == 40


def test_export_season_deck_route_returns_profile_deck_summary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    season_deck = _season_deck(season_id=season.id, user_id=actor.id, name="Season Build")
    exported_profile = deck_services.ProfileDeckResult(
        deck=ProfileDeck(
            id=uuid.uuid4(),
            user_id=actor.id,
            name="Season Build",
            minimum_legal_card_count=season.deck_minimum_size,
            sort_order=0,
            created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
            updated_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
        ),
        card_count=12,
    )
    calls: list[dict[str, object]] = []

    async def fake_export(*args: object, **kwargs: object) -> deck_services.ProfileDeckResult:
        calls.append({"args": args, **kwargs})
        return exported_profile

    monkeypatch.setattr(
        deck_services,
        "export_season_deck_to_profile",
        fake_export,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{season.id}/decks/{season_deck.id}/export")

    assert response.status_code == 201
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "deck_id": season_deck.id,
            "request_id": None,
        }
    ]
    assert response.json()["deck"]["name"] == "Season Build"
    assert response.json()["deck"]["card_count"] == 12
