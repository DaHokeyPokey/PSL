from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import Column, Integer, MetaData, Table, create_engine
from starlette.types import Message, Receive, Scope, Send

from app.core import security
from app.core.clock import clock_offset
from app.db.base import Base
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.models import UserSession
from app.modules.auth.sessions import build_user_session, is_user_session_active
from app.modules.sandbox import services as sandbox_services
from app.modules.sandbox.middleware import SandboxClockMiddleware
from app.modules.sandbox.models import SandboxBase, SandboxClock, include_in_alembic_autogenerate
from app.modules.seasons.models import (
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
)
from app.modules.vault import services as card_pool_services
from tests.support.sandbox_fakes import FakeClockDb
from tests.support.season_api_fixtures import FakeSeasonSession, _season, _set_record, _user

FIXED_REAL_NOW = datetime(2026, 11, 24, 15, 30, tzinfo=UTC)
DAY = 24 * 60 * 60
NEW_YORK = ZoneInfo("America/New_York")


@pytest.fixture
def fixed_real_now(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sandbox_services, "real_utc_now", lambda: FIXED_REAL_NOW)


def _set_clock(db: FakeClockDb, **choice: object) -> timedelta:
    return asyncio.run(
        sandbox_services.set_clock_offset(
            db,
            actor_user_id=None,
            request_id=None,
            **choice,  # type: ignore[arg-type]
        )
    )


def _offset_seconds_to(sandbox_now: datetime) -> int:
    """The stored offset that puts the sandbox clock at sandbox_now while real time is fixed."""
    return int((sandbox_now - FIXED_REAL_NOW).total_seconds())


def _session(*, expires_at: datetime) -> UserSession:
    return UserSession(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        session_token_hash="sha256:session",
        expires_at=expires_at,
    )


def test_utc_now_is_real_time_while_no_offset_is_set(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(security, "real_utc_now", lambda: FIXED_REAL_NOW)

    assert clock_offset.get() == timedelta(0)
    assert security.utc_now() == FIXED_REAL_NOW


def test_utc_now_adds_the_clock_offset_of_the_current_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(security, "real_utc_now", lambda: FIXED_REAL_NOW)

    token = clock_offset.set(timedelta(days=3))
    try:
        assert security.utc_now() == FIXED_REAL_NOW + timedelta(days=3)
    finally:
        clock_offset.reset(token)

    assert security.utc_now() == FIXED_REAL_NOW


def _run_middleware(
    monkeypatch: pytest.MonkeyPatch,
    *,
    path: str,
    load_clock_offset: Callable[[], Awaitable[timedelta]],
) -> dict[str, timedelta]:
    seen: dict[str, timedelta] = {}

    async def downstream_app(scope: Scope, receive: Receive, send: Send) -> None:
        seen["inside"] = clock_offset.get()

    async def receive() -> Message:
        return {"type": "http.request"}

    async def send(message: Message) -> None:
        pass

    async def run() -> None:
        middleware = SandboxClockMiddleware(downstream_app, api_prefix="/api/v1")
        await middleware({"type": "http", "path": path}, receive, send)
        seen["after"] = clock_offset.get()

    monkeypatch.setattr(sandbox_services, "load_clock_offset", load_clock_offset)
    asyncio.run(run())
    return seen


def test_middleware_applies_the_stored_offset_inside_an_api_request_and_resets_it_after(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def stored_offset() -> timedelta:
        return timedelta(days=4)

    seen = _run_middleware(monkeypatch, path="/api/v1/seasons", load_clock_offset=stored_offset)

    assert seen == {"inside": timedelta(days=4), "after": timedelta(0)}


def test_middleware_leaves_non_api_requests_on_real_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def unexpected_read() -> timedelta:
        raise AssertionError("the clock is read only for API requests")

    seen = _run_middleware(monkeypatch, path="/healthz", load_clock_offset=unexpected_read)

    assert seen == {"inside": timedelta(0), "after": timedelta(0)}


def test_middleware_uses_real_time_with_a_warning_when_the_clock_cannot_be_read(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def broken_read() -> timedelta:
        raise ConnectionError("database unavailable")

    with caplog.at_level(logging.WARNING):
        seen = _run_middleware(monkeypatch, path="/api/v1/seasons", load_clock_offset=broken_read)

    assert seen == {"inside": timedelta(0), "after": timedelta(0)}
    assert "Sandbox clock could not be read" in caplog.text


def test_sandbox_clock_table_stays_out_of_alembic_metadata() -> None:
    assert "sandbox_clock" not in Base.metadata.tables
    assert SandboxClock.metadata is not Base.metadata


def _autogenerate_diffs(*, include_name: Callable[..., bool] | None) -> list[object]:
    engine = create_engine("sqlite:///:memory:")
    with engine.connect() as connection:
        app_metadata = MetaData()
        Table("app_table", app_metadata, Column("id", Integer, primary_key=True))
        app_metadata.create_all(connection)
        SandboxBase.metadata.create_all(connection)
        opts = {"include_name": include_name} if include_name is not None else {}
        migration_context = MigrationContext.configure(connection, opts=opts)
        return list(compare_metadata(migration_context, app_metadata))


def test_alembic_autogenerate_ignores_an_existing_sandbox_clock_table() -> None:
    # Without the filter, a database the sandbox has used would get a drop_table proposal.
    assert [diff[0] for diff in _autogenerate_diffs(include_name=None)] == ["remove_table"]  # type: ignore[index]
    assert _autogenerate_diffs(include_name=include_in_alembic_autogenerate) == []
    assert include_in_alembic_autogenerate("app_table", "table", {}) is True


def test_alembic_env_uses_the_sandbox_filter_in_every_configure_call() -> None:
    env_source = (Path(__file__).parents[1] / "app/db/migrations/env.py").read_text(
        encoding="utf-8"
    )

    assert "from app.modules.sandbox.models import include_in_alembic_autogenerate" in env_source
    assert env_source.count("context.configure(") == 2
    assert env_source.count("include_name=include_in_alembic_autogenerate,") == 2


def test_reading_the_clock_creates_its_table_on_demand_in_the_search_path_schema() -> None:
    db = FakeClockDb()

    offset = asyncio.run(sandbox_services.read_clock_offset(db))

    assert offset == timedelta(0)
    create_table = db.compiled_sql()[0]
    # No schema prefix: the table lands in the connection's search_path schema.
    assert create_table.startswith("CREATE TABLE IF NOT EXISTS sandbox_clock (")
    assert "id SMALLINT NOT NULL" in create_table
    assert "offset_seconds BIGINT NOT NULL" in create_table
    assert "updated_at TIMESTAMP WITH TIME ZONE NOT NULL" in create_table
    assert "PRIMARY KEY (id)" in create_table


def test_reading_the_clock_returns_the_stored_offset() -> None:
    db = FakeClockDb(offset_seconds=90_000)

    assert asyncio.run(sandbox_services.read_clock_offset(db)) == timedelta(seconds=90_000)


@pytest.mark.usefixtures("fixed_real_now")
def test_advance_days_moves_relative_to_the_current_sandbox_time() -> None:
    db = FakeClockDb(offset_seconds=2 * DAY)

    assert _set_clock(db, advance_days=7) == timedelta(days=9)
    assert db.offset_seconds == 9 * DAY
    assert _set_clock(db, advance_days=-10) == timedelta(days=-1)
    assert db.offset_seconds == -DAY


@pytest.mark.usefixtures("fixed_real_now")
@pytest.mark.parametrize(
    ("start", "advance_days", "expected"),
    [
        # 14 Mar 2027 (spring forward) is 23 hours long.
        (datetime(2027, 3, 13, 23, 30), 1, datetime(2027, 3, 14, 23, 30)),
        (datetime(2027, 3, 14, 0, 30), 1, datetime(2027, 3, 15, 0, 30)),
        (datetime(2027, 3, 15, 0, 30), -1, datetime(2027, 3, 14, 0, 30)),
        # 7 Nov 2027 (fall back) is 25 hours long.
        (datetime(2027, 11, 7, 0, 30), 1, datetime(2027, 11, 8, 0, 30)),
        (datetime(2027, 11, 6, 23, 30), 1, datetime(2027, 11, 7, 23, 30)),
        (datetime(2027, 11, 7, 23, 30), -1, datetime(2027, 11, 6, 23, 30)),
        # +7 days lands on the same weekday a week later.
        (datetime(2027, 3, 10, 23, 30), 7, datetime(2027, 3, 17, 23, 30)),
        (datetime(2027, 11, 3, 0, 30), 7, datetime(2027, 11, 10, 0, 30)),
    ],
)
def test_advance_days_moves_by_new_york_calendar_days_across_clock_changes(
    start: datetime, advance_days: int, expected: datetime
) -> None:
    db = FakeClockDb(offset_seconds=_offset_seconds_to(start.replace(tzinfo=NEW_YORK)))

    sandbox_now = (FIXED_REAL_NOW + _set_clock(db, advance_days=advance_days)).astimezone(NEW_YORK)

    assert sandbox_now.replace(tzinfo=None) == expected
    assert sandbox_now.weekday() == (start.weekday() + advance_days) % 7


@pytest.mark.usefixtures("fixed_real_now")
@pytest.mark.parametrize(
    ("start", "advance_days"),
    [
        (datetime(2027, 3, 13, 2, 30, tzinfo=NEW_YORK), 1),
        (datetime(2027, 3, 15, 2, 30, tzinfo=NEW_YORK), -1),
        (datetime(2027, 3, 7, 2, 30, tzinfo=NEW_YORK), 7),
    ],
)
def test_advance_days_into_the_skipped_hour_lands_where_the_gap_ends(
    start: datetime, advance_days: int
) -> None:
    db = FakeClockDb(offset_seconds=_offset_seconds_to(start))

    offset = _set_clock(db, advance_days=advance_days)

    # 14 Mar 2027 02:30 New York never happens: the clock jumps from 02:00 EST to 03:00 EDT.
    assert FIXED_REAL_NOW + offset == datetime(2027, 3, 14, 7, 0, tzinfo=UTC)
    assert (FIXED_REAL_NOW + offset).astimezone(NEW_YORK).replace(tzinfo=None) == datetime(
        2027, 3, 14, 3, 0
    )


@pytest.mark.usefixtures("fixed_real_now")
@pytest.mark.parametrize(
    ("start", "advance_days"),
    [
        (datetime(2027, 11, 6, 1, 30, tzinfo=NEW_YORK), 1),
        (datetime(2027, 11, 8, 1, 30, tzinfo=NEW_YORK), -1),
        (datetime(2027, 10, 31, 1, 30, tzinfo=NEW_YORK), 7),
    ],
)
def test_advance_days_into_the_repeated_hour_takes_its_first_occurrence(
    start: datetime, advance_days: int
) -> None:
    db = FakeClockDb(offset_seconds=_offset_seconds_to(start))

    offset = _set_clock(db, advance_days=advance_days)

    # 7 Nov 2027 01:30 New York happens twice: first in EDT (05:30 UTC), then in EST.
    assert FIXED_REAL_NOW + offset == datetime(2027, 11, 7, 5, 30, tzinfo=UTC)


def test_a_day_into_the_skipped_hour_keeps_the_real_clock_fraction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_now = datetime(2027, 3, 13, 7, 30, 0, 500_000, tzinfo=UTC)  # 02:30:00.5 EST
    monkeypatch.setattr(sandbox_services, "real_utc_now", lambda: real_now)
    db = FakeClockDb(offset_seconds=0)

    _set_clock(db, advance_days=1)

    # The offset is stored in whole seconds: a lost fraction would read back 01:59:59.5 EST.
    stored = asyncio.run(sandbox_services.read_clock_offset(db))
    assert real_now + stored == datetime(2027, 3, 14, 7, 0, 0, 500_000, tzinfo=UTC)


def test_zero_days_leaves_the_clock_in_the_second_occurrence_of_a_repeated_hour(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 06:30 UTC is the second 01:30 New York on 7 Nov 2027 (EST).
    monkeypatch.setattr(
        sandbox_services, "real_utc_now", lambda: datetime(2027, 11, 7, 6, 30, tzinfo=UTC)
    )
    db = FakeClockDb(offset_seconds=0)

    assert _set_clock(db, advance_days=0) == timedelta(0)
    assert db.offset_seconds == 0


@pytest.mark.usefixtures("fixed_real_now")
def test_target_date_moves_to_midday_in_new_york() -> None:
    db = FakeClockDb(offset_seconds=DAY)

    offset = _set_clock(db, target_date=date(2027, 1, 16))

    assert FIXED_REAL_NOW + offset == datetime(2027, 1, 16, 12, 0, tzinfo=NEW_YORK)
    assert db.offset_seconds == int(offset.total_seconds())


@pytest.mark.usefixtures("fixed_real_now")
def test_target_now_moves_to_that_exact_instant() -> None:
    target = datetime(2027, 3, 1, 9, 15, tzinfo=timezone(timedelta(hours=-5)))
    db = FakeClockDb()

    offset = _set_clock(db, target_now=target)

    assert FIXED_REAL_NOW + offset == target


def test_no_target_resets_the_clock_to_real_time() -> None:
    db = FakeClockDb(offset_seconds=5 * DAY)

    assert _set_clock(db) == timedelta(0)
    assert db.offset_seconds == 0


@pytest.mark.usefixtures("fixed_real_now")
@pytest.mark.parametrize(
    "choice",
    [
        {"advance_days": 3654},
        {"advance_days": -3654},
        {"advance_days": 10**12},
        {"target_date": date(2040, 1, 1)},
        {"target_now": datetime(2010, 1, 1, tzinfo=UTC)},
    ],
)
def test_offsets_beyond_ten_years_are_rejected_without_writing(choice: dict[str, object]) -> None:
    db = FakeClockDb(offset_seconds=0)

    with pytest.raises(sandbox_services.SandboxClockOutOfRangeError):
        _set_clock(db, **choice)

    assert db.offset_seconds == 0
    assert db.added == []
    assert db.commit_count == 0


@pytest.mark.usefixtures("fixed_real_now")
def test_ten_years_is_the_furthest_allowed_jump() -> None:
    assert _set_clock(FakeClockDb(), advance_days=3653) == timedelta(days=3653)


@pytest.mark.usefixtures("fixed_real_now")
def test_forward_move_extends_every_non_revoked_session_by_the_same_amount() -> None:
    sessions = [
        _session(expires_at=FIXED_REAL_NOW + timedelta(days=1)),
        _session(expires_at=FIXED_REAL_NOW + timedelta(days=10)),
    ]
    db = FakeClockDb(offset_seconds=DAY, sessions=sessions)

    _set_clock(db, advance_days=30)

    assert [session.expires_at for session in sessions] == [
        FIXED_REAL_NOW + timedelta(days=31),
        FIXED_REAL_NOW + timedelta(days=40),
    ]
    session_query = next(sql for sql in db.compiled_sql() if "FROM user_sessions" in sql)
    assert "WHERE user_sessions.revoked_at IS NULL" in session_query


@pytest.mark.usefixtures("fixed_real_now")
@pytest.mark.parametrize(
    ("start", "real_time_moved"),
    [
        (datetime(2027, 3, 13, 12, 0, tzinfo=NEW_YORK), timedelta(hours=23)),
        (datetime(2027, 11, 6, 12, 0, tzinfo=NEW_YORK), timedelta(hours=25)),
    ],
)
def test_a_day_across_a_clock_change_extends_sessions_by_the_real_time_moved(
    start: datetime, real_time_moved: timedelta
) -> None:
    session = _session(expires_at=FIXED_REAL_NOW + timedelta(days=1))
    db = FakeClockDb(offset_seconds=_offset_seconds_to(start), sessions=[session])

    _set_clock(db, advance_days=1)

    assert session.expires_at == FIXED_REAL_NOW + timedelta(days=1) + real_time_moved


def test_backward_moves_and_resets_leave_sessions_alone() -> None:
    sessions = [_session(expires_at=FIXED_REAL_NOW + timedelta(days=1))]
    db = FakeClockDb(offset_seconds=5 * DAY, sessions=sessions)

    _set_clock(db, advance_days=-2)
    _set_clock(db)

    assert sessions[0].expires_at == FIXED_REAL_NOW + timedelta(days=1)
    assert not any("user_sessions" in sql for sql in db.compiled_sql())


@pytest.mark.usefixtures("fixed_real_now")
def test_setting_the_clock_writes_an_audit_event_with_old_and_new_offsets() -> None:
    actor_user_id = uuid.uuid4()
    db = FakeClockDb(offset_seconds=DAY)

    asyncio.run(
        sandbox_services.set_clock_offset(
            db,
            advance_days=2,
            actor_user_id=actor_user_id,
            request_id="req-sandbox-clock",
        )
    )

    [audit_log] = [value for value in db.added if isinstance(value, AuditLog)]
    assert audit_log.action == "admin.sandbox_clock_set"
    assert audit_log.outcome is AuditOutcome.SUCCEEDED
    assert audit_log.actor_user_id == actor_user_id
    assert audit_log.request_id == "req-sandbox-clock"
    assert audit_log.metadata_json == {
        "old_offset_seconds": DAY,
        "new_offset_seconds": 3 * DAY,
    }
    assert db.commit_count == 1


def _transaction_step(event: str) -> str:
    steps = (
        ("execute SELECT pg_advisory_xact_lock(", "lock"),
        ("execute CREATE TABLE IF NOT EXISTS sandbox_clock", "create table"),
        ("execute SELECT sandbox_clock.offset_seconds", "read offset"),
        ("execute SELECT user_sessions.", "read sessions"),
        ("execute INSERT INTO sandbox_clock", "upsert"),
        ("add AuditLog", "audit"),
        ("commit", "commit"),
    )
    return next((step for prefix, step in steps if event.startswith(prefix)), event)


@pytest.mark.usefixtures("fixed_real_now")
def test_a_clock_move_is_serialized_from_the_offset_read_to_one_commit() -> None:
    session = _session(expires_at=FIXED_REAL_NOW + timedelta(days=1))
    # No stored row yet: the lock must not depend on the row existing.
    db = FakeClockDb(sessions=[session])

    _set_clock(db, advance_days=30)

    assert [_transaction_step(event) for event in db.events] == [
        "lock",
        "create table",
        "read offset",
        "read sessions",
        "upsert",
        "audit",
        "commit",
    ]
    lock_params = db.executed[0].compile().params
    assert lock_params == {"lock_key": sandbox_services.SANDBOX_CLOCK_LOCK_KEY}
    assert db.expires_at_on_commit == [FIXED_REAL_NOW + timedelta(days=31)]
    # Sessions already loaded by the request's auth check are re-read under the lock.
    session_query = db.executed[3]
    assert session_query.get_execution_options().get("populate_existing") is True


def test_a_session_created_before_a_30_day_jump_is_still_valid_afterwards() -> None:
    created = build_user_session(user_id=uuid.uuid4())
    not_extended = build_user_session(user_id=uuid.uuid4()).session
    db = FakeClockDb(sessions=[created.session])

    offset = _set_clock(db, advance_days=30)

    token = clock_offset.set(offset)
    try:
        assert is_user_session_active(created.session)
        # Without the extension a 14-day session would have expired.
        assert not is_user_session_active(not_extended)
    finally:
        clock_offset.reset(token)


def test_weekly_intake_closes_after_a_jump_past_the_week_end() -> None:
    member = _user()
    today = datetime.now(NEW_YORK).date()
    # Week 1 ends 7 days after the season start, so it is still open in real time.
    season = _season(
        _set_record().id,
        member.id,
        status=SeasonStatus.ACTIVE,
        season_start_date=today - timedelta(days=3),
    )
    card_pool_services._ensure_player_weekly_intake_window_open(
        season=season,
        rounds=card_pool_services._PlayerRounds(),
        week_number=1,
        timestamp=security.utc_now(),
    )
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=member.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite_acceptance",
    )
    # The season, the membership, then the player's rounds: none.
    db = FakeSeasonSession([[season], [participant], []])

    token = clock_offset.set(timedelta(days=10))
    try:
        with pytest.raises(card_pool_services.CardPoolValidationError) as exc_info:
            asyncio.run(
                card_pool_services.upsert_weekly_submission(
                    db,
                    season_id=season.id,
                    actor_user_id=member.id,
                    week_number=1,
                    items=[],
                    version=card_pool_services.weekly_submission_version({}),
                )
            )
    finally:
        clock_offset.reset(token)

    assert exc_info.value.code == "weekly_intake_window_closed"


def test_a_jump_does_not_lock_a_week_whose_next_match_has_not_started() -> None:
    # Week 1 (stored week 2) opened with the round 1 result. The round 2 match has no agreed date
    # or result yet, so a jump far past its round's dates leaves the week open (#527).
    today = datetime.now(NEW_YORK).date()
    season = _season(
        _set_record().id,
        uuid.uuid4(),
        status=SeasonStatus.ACTIVE,
        season_start_date=today - timedelta(days=10),
    )
    rounds = card_pool_services._PlayerRounds(
        results=frozenset({1}),
        matches=frozenset({1, 2}),
        starts={2: card_pool_services._MatchStart()},
    )

    token = clock_offset.set(timedelta(days=60))
    try:
        card_pool_services._ensure_player_weekly_intake_window_open(
            season=season, rounds=rounds, week_number=2, timestamp=security.utc_now()
        )
    finally:
        clock_offset.reset(token)
