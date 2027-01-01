from __future__ import annotations

import uuid
from collections.abc import Generator
from dataclasses import replace
from datetime import UTC, date, datetime
from typing import Any

import pytest
from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    Integer,
    UniqueConstraint,
    create_engine,
    event,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PostgreSQLUUID
from sqlalchemy.engine import Engine
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session

from app.main import app
from app.modules.audit.models import AuditLog
from app.modules.auth import rbac
from app.modules.auth.models import GlobalRole, UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import ScryfallSet
from app.modules.decks.models import SeasonDeck, SeasonDeckCard
from app.modules.seasons.models import (
    Notification,
    Season,
    SeasonFinalSnapshot,
    SeasonHistoryEvent,
    SeasonInvite,
    SeasonMatch,
    SeasonMatchResult,
    SeasonParticipant,
    SeasonPlayoffBracket,
    SeasonPlayoffMatch,
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonRulesVersion,
    SeasonSchedule,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonStatus,
    SeasonWeeklySnapshot,
    WeekDay,
)
from app.modules.users.models import User, UserStatus
from app.modules.vault.models import (
    SeasonCardPoolEntry,
    SeasonCardPoolWeeklyIntakeEntry,
    SeasonWeeklyAddReopening,
)
from app.modules.vault.profile_vault import PROFILE_VAULT_KEY_CONSTRAINT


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

# The largest pool and Pre-Week 1 totals behind the lowest pack counts (#459). The fake sessions
# answer them with no cards saved, outside the queued results.
LARGEST_PACK_TOTAL_SQL = "SELECT max(anon_1.cards)"
# A published regular schedule's last round, checked when a settings save moves the season dates
# (#587). The fake sessions answer that there is no published schedule, outside the queue.
PUBLISHED_SCHEDULE_LAST_ROUND_SQL = "SELECT max(season_schedule_rounds.round_number)"
# The lock the season overlap check takes before it reads the other seasons (#814). The fake
# sessions answer it outside the queue.
SEASON_WINDOW_LOCK_SQL = "SELECT pg_advisory_xact_lock("
# Whether a season's play has started, behind Cancel season and its can_cancel (#910). The fake
# sessions answer it outside the queue, from play_started.
SEASON_PLAY_STARTED_SQL = "SELECT (EXISTS (SELECT * \nFROM season_result_submissions"

class FakeSeasonSession:
    play_started = False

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
        if str(statement).startswith(LARGEST_PACK_TOTAL_SQL):
            return FakeExecuteResult([0])
        if str(statement).startswith(SEASON_PLAY_STARTED_SQL):
            return FakeExecuteResult([self.play_started])
        if str(statement).startswith((PUBLISHED_SCHEDULE_LAST_ROUND_SQL, SEASON_WINDOW_LOCK_SQL)):
            return FakeExecuteResult([])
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
    SeasonCardPoolWeeklyIntakeEntry,
    SeasonWeeklyAddReopening,
    SeasonFinalSnapshot,
    SeasonWeeklySnapshot,
    SeasonHistoryEvent,
    SeasonRulesVersion,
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

def _create_cancel_cleanup_sqlite_tables(
    session: Session,
    models: tuple[Any, ...] = SQLITE_CANCEL_MODELS,
) -> None:
    table_names = {model.__table__.name for model in models}
    for model in models:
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

        # The Vault's unique key too: its row inserts name it in ON CONFLICT (#639). Not every
        # unique key: tests here seed rows the others would refuse, such as one email twice.
        unique_definitions = [
            f"UNIQUE ({', '.join(_quoted_identifier(column.name) for column in constraint.columns)})"
            for constraint in table.constraints
            if isinstance(constraint, UniqueConstraint)
            and constraint.name == PROFILE_VAULT_KEY_CONSTRAINT
        ]

        definitions = ", ".join(
            [*column_definitions, *unique_definitions, *foreign_key_definitions]
        )
        session.execute(text(f"CREATE TABLE {_quoted_identifier(table.name)} ({definitions})"))

def _cancel_cleanup_engine() -> Engine:
    engine = create_engine("sqlite:///:memory:")

    @event.listens_for(engine, "connect")
    def _enable_foreign_keys(dbapi_connection: Any, connection_record: Any) -> None:
        del connection_record
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()
        add_sqlite_split_part(dbapi_connection)
        # The season overlap check's lock (#814): these tests run one writer at a time.
        dbapi_connection.create_function("pg_advisory_xact_lock", 1, lambda _key: None)

    return engine

def add_sqlite_split_part(dbapi_connection: Any) -> None:
    """Give a SQLite connection PostgreSQL's split_part, which import resolution uses (#591)."""

    def split_part(value: str | None, delimiter: str, field: int) -> str | None:
        # PostgreSQL returns '' for a field past the last one.
        return None if value is None else [*value.split(delimiter), *[""] * field][field - 1]

    dbapi_connection.create_function("split_part", 3, split_part, deterministic=True)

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

# Who calls a commissioner's route: their account roles and keys, and whether its key lets them
# through. A season commissioner whose Commissioner role was removed keeps only the member keys:
# a plain player in every season (#585, #902).
SEASON_MANAGERS: dict[str, tuple[tuple[str, ...], frozenset[str], bool]] = {
    "removed commissioner": ((rbac.MEMBER_ROLE_SLUG,), rbac.MEMBER_BASELINE_PERMISSIONS, False),
    "commissioner": (
        (rbac.MEMBER_ROLE_SLUG, rbac.COMMISSIONER_ROLE_SLUG),
        rbac.MEMBER_BASELINE_PERMISSIONS | rbac.COMMISSIONER_BASELINE_PERMISSIONS,
        True,
    ),
    "admin": ((rbac.ADMIN_ROLE_SLUG,), frozenset(), True),
}

def _season_manager_context(
    manager: str, *, user: User | None = None
) -> AuthenticatedSessionContext:
    roles, permissions, _ = SEASON_MANAGERS[manager]
    return replace(
        _verified_context(permissions=tuple(sorted(permissions)), user=user), roles=roles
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
        # The settings version a page loads (#909).
        "updated_at": datetime(2026, 5, 25, 12, 0, 0, 123456, tzinfo=UTC),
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

