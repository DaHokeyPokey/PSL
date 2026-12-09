from __future__ import annotations

import asyncio
import uuid
from collections.abc import Iterator
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app import main as app_main
from app.core.config import Settings
from app.db.session import get_db_session
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.dependencies import get_current_auth_context, require_verified_user
from app.modules.auth.models import UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import CardPrinting
from app.modules.decks.models import SeasonDeck
from app.modules.decks.services import SeasonDeckValidationError, save_season_deck_cards
from app.modules.sandbox import services as sandbox_services
from app.modules.sandbox import week_adds
from app.modules.sandbox.complete_week import (
    CompleteWeekOutcome,
    OpenMatch,
    SandboxSeasonNotFoundError,
    SandboxWeekNotAvailableError,
    complete_week,
)
from app.modules.seasons.models import (
    SeasonAdditionalSet,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffBracketStatus,
    SeasonResultSubmission,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.results import MatchResultScore, submit_match_result
from app.modules.users.models import User, UserStatus
from app.modules.vault.models import ProfileVaultEntry, SeasonCardPoolEntry
from tests.support.sandbox_fakes import FakeClockDb
from tests.support.season_api_fixtures import (
    _create_cancel_cleanup_sqlite_tables,
    _season,
    _set_record,
)
from tests.test_sandbox_users import SyncBackedSession
from tests.test_sandbox_week_results import SQLITE_MODELS as RESULT_MODELS
from tests.test_sandbox_week_results import _four_player_bracket

SQLITE_MODELS = (*RESULT_MODELS, SeasonAdditionalSet, ProfileVaultEntry)
NEW_YORK = ZoneInfo("America/New_York")
VERIFIED_AT = datetime(2026, 5, 25, 12, 0, tzinfo=UTC)
COMMISSIONER = uuid.UUID(int=99)
TESTER = uuid.UUID(int=1)
PLAYERS = [uuid.UUID(int=number) for number in range(1, 9)]
SEASON_START = date(2026, 6, 1)  # a Monday
SEASON_END = date(2026, 7, 16)  # the Thursday of week 7
PLAYOFF_START = date(2026, 7, 27)
PLAYOFF_END = date(2026, 8, 9)
SEASON_CAP = 9 * 14
COMPLETE_WEEK_PATH = "/api/v1/sandbox/seasons/{season_id}/complete-week"


def _midday(day: date) -> datetime:
    return datetime.combine(day, time(12), tzinfo=NEW_YORK)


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
        yield session
    engine.dispose()


@pytest.fixture
def jumps(monkeypatch: pytest.MonkeyPatch) -> list[date]:
    # The real clock move needs PostgreSQL; this one records the target and commits.
    targets: list[date] = []

    async def set_clock_offset(
        db: Any, *, target_date: date, actor_user_id: uuid.UUID, request_id: str | None
    ) -> timedelta:
        targets.append(target_date)
        await db.commit()
        return timedelta(0)

    monkeypatch.setattr(sandbox_services, "set_clock_offset", set_clock_offset)
    return targets


@pytest.fixture(autouse=True)
def clock_db(monkeypatch: pytest.MonkeyPatch) -> FakeClockDb:
    # The sandbox clock middleware reads this fake instead of the configured database.
    clock = FakeClockDb()

    async def load_clock_offset() -> timedelta:
        return await sandbox_services.read_clock_offset(clock)

    monkeypatch.setattr(sandbox_services, "load_clock_offset", load_clock_offset)
    return clock


def _add(db: Session, *rows: object) -> None:
    # The models declare no relationship(), so each layer is flushed before rows that reference it.
    db.add_all(rows)
    db.flush()


def _user(user_id: uuid.UUID, **overrides: object) -> User:
    values: dict[str, object] = {
        "id": user_id,
        "email": f"user-{user_id.int}@example.com",
        "username": f"user-{user_id.int:02}",
        "display_name": f"User {user_id.int}",
        "password_hash": "$argon2id$hash",
        "status": UserStatus.ACTIVE,
        "email_verified_at": VERIFIED_AT,
    }
    values.update(overrides)
    return User(**values)


def _regular_world(db: Session) -> SimpleNamespace:
    """Seven weekly rounds of a round robin between eight players, nothing reported yet."""
    card_set = _set_record(code="cwk")
    season = _season(
        card_set.id,
        COMMISSIONER,
        status=SeasonStatus.ACTIVE,
        season_start_date=SEASON_START,
        season_end_date=SEASON_END,
        playoff_start_date=PLAYOFF_START,
        playoff_end_date=PLAYOFF_END,
        include_commissioner_as_member=False,
        season_pack_count=SEASON_CAP // 14,
    )
    printings = [
        CardPrinting(
            id=uuid.uuid4(),
            scryfall_id=uuid.uuid4(),
            set_id=card_set.id,
            name=f"Card {number}",
            search_name=f"card {number}",
            collector_number=str(number),
            type_line="Creature",
            finishes=["nonfoil"],
            color_identity=[],
            is_allowed_for_beta=True,
        )
        for number in range(12)
    ]
    participants = {
        user_id: SeasonParticipant(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=user_id,
            role=(
                SeasonParticipantRole.COMMISSIONER
                if user_id == COMMISSIONER
                else SeasonParticipantRole.MEMBER
            ),
            status=SeasonParticipantStatus.ACTIVE,
            joined_via="invite",
        )
        for user_id in (COMMISSIONER, *PLAYERS)
    }
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    rounds = {
        week: SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            round_number=week,
            label=f"Week {week}",
            round_start_date=SEASON_START + timedelta(weeks=week - 1),
        )
        for week in range(1, 8)
    }
    matches: dict[int, list[SeasonMatch]] = {}
    order = list(PLAYERS)
    for week, round_record in rounds.items():
        matches[week] = [
            SeasonMatch(
                id=uuid.uuid4(),
                season_id=season.id,
                schedule_id=schedule.id,
                round_id=round_record.id,
                status=SeasonMatchStatus.SCHEDULED,
                is_bye=False,
                player_one_participant_id=participants[order[index]].id,
                player_two_participant_id=participants[order[7 - index]].id,
                player_one_user_id=order[index],
                player_two_user_id=order[7 - index],
            )
            for index in range(4)
        ]
        # The circle method: the first player stays, the others rotate.
        order = [order[0], order[-1], *order[1:-1]]
    _add(db, card_set, *(_user(user_id) for user_id in (COMMISSIONER, *PLAYERS)))
    _add(db, season, *printings)
    _add(db, *participants.values(), schedule)
    _add(db, *rounds.values())
    _add(db, *(match for week_matches in matches.values() for match in week_matches))
    db.commit()
    return SimpleNamespace(season=season, schedule=schedule, rounds=rounds, matches=matches)


def _complete(
    db: Session,
    season_id: uuid.UUID,
    *,
    now: datetime,
    actor_user_id: uuid.UUID = COMMISSIONER,
    include_current_user: bool = False,
) -> CompleteWeekOutcome:
    return asyncio.run(
        complete_week(
            SyncBackedSession(db),
            season_id=season_id,
            actor_user_id=actor_user_id,
            include_current_user=include_current_user,
            request_id="req-complete-week",
            now=now,
        )
    )


def _result(db: Session, match_id: uuid.UUID) -> SeasonMatchResult | None:
    statement = select(SeasonMatchResult).where(SeasonMatchResult.match_id == match_id)
    return db.scalars(statement).first()


def _submissions(db: Session, match_id: uuid.UUID) -> list[SeasonResultSubmission]:
    statement = select(SeasonResultSubmission).where(SeasonResultSubmission.match_id == match_id)
    return list(db.scalars(statement))


def _score(row: SeasonResultSubmission | SeasonMatchResult) -> tuple[Any, ...]:
    return (row.winner_user_id, row.player_one_game_wins, row.player_two_game_wins)


def _report_own_side(db: Session, match: SeasonMatch, user_id: uuid.UUID) -> SeasonResultSubmission:
    """The player reports their own side by hand before "Complete this week"."""
    # Agreed for the season's first day, so it has started by midday (#583).
    match.agreed_match_date = SEASON_START
    asyncio.run(
        submit_match_result(
            SyncBackedSession(db),
            season_id=match.season_id,
            match_id=match.id,
            actor_user_id=user_id,
            actor_global_roles=(),
            score=MatchResultScore(
                winner_user_id=user_id,
                player_one_game_wins=2 if user_id == match.player_one_user_id else 1,
                player_two_game_wins=2 if user_id == match.player_two_user_id else 1,
            ),
            now=_midday(SEASON_START),
        )
    )
    [submission] = _submissions(db, match.id)
    return submission


def _pool_totals(db: Session) -> dict[uuid.UUID, int]:
    rows = db.execute(
        select(SeasonCardPoolEntry.user_id, func.sum(SeasonCardPoolEntry.quantity)).group_by(
            SeasonCardPoolEntry.user_id
        )
    ).all()
    return {user_id: int(total) for user_id, total in rows}


def _week_audits(db: Session) -> list[AuditLog]:
    statement = select(AuditLog).where(AuditLog.action == "sandbox.week_completed")
    return list(db.scalars(statement))


def _previous_allowance(db: Session, matches: list[SeasonMatch], user_id: uuid.UUID) -> int:
    [match] = [m for m in matches if user_id in (m.player_one_user_id, m.player_two_user_id)]
    result = _result(db, match.id)
    assert result is not None
    return 14 if result.winner_user_id == user_id else 28


def test_seven_weeks_each_confirm_the_week_and_allowances_follow_the_previous_round(
    db: Session,
    jumps: list[date],
) -> None:
    world = _regular_world(db)
    pool = dict.fromkeys(PLAYERS, 0)
    capped_adds = 0
    now = _midday(SEASON_START)

    for week in range(1, 8):
        # The commissioner is not a member here, so "include me" changes nothing.
        outcome = _complete(db, world.season.id, now=now)

        assert outcome.phase == "regular_season"
        assert outcome.week_completed == week
        assert outcome.open_matches == ()
        for match in world.matches[week]:
            result = _result(db, match.id)
            assert result is not None
            assert result.status is SeasonMatchResultStatus.CONFIRMED
        assert [player.user_id for player in outcome.players] == PLAYERS
        for player in outcome.players:
            allowance = (
                84
                if week == 1
                else _previous_allowance(db, world.matches[week - 1], player.user_id)
            )
            expected = min(allowance, SEASON_CAP - pool[player.user_id])
            capped_adds += expected < allowance
            assert (
                player.cards_added,
                player.remaining_allowance,
                player.deck_card_count,
                player.matches_reported,
                player.errors,
            ) == (expected, 0, 40, 1, ())
            pool[player.user_id] += expected
        assert _pool_totals(db) == pool
        expected_jump = (
            SEASON_START + timedelta(weeks=week) if week < 7 else SEASON_END + timedelta(days=1)
        )
        assert jumps[-1] == expected_jump == outcome.sandbox_date
        assert outcome.clock_advanced is True
        now = _midday(jumps[-1])

    # Every player reached the season cap, and the cap cut some weeks' adds short.
    assert set(pool.values()) == {SEASON_CAP}
    assert capped_adds > 0
    assert len(_week_audits(db)) == 7
    # The adds, deck and result rows each step wrote carry the call's request id.
    assert {row.request_id for row in db.scalars(select(AuditLog))} == {"req-complete-week"}
    with pytest.raises(SandboxWeekNotAvailableError) as error:
        _complete(db, world.season.id, now=now)
    assert error.value.next_step == (
        "Generate and publish the playoff bracket, then jump to Playoffs start."
    )


def test_the_caller_is_left_alone_unless_included(db: Session, jumps: list[date]) -> None:
    world = _regular_world(db)
    [own_match] = [
        match
        for match in world.matches[1]
        if TESTER in (match.player_one_user_id, match.player_two_user_id)
    ]
    # The caller's own side is already in; the opponent's side is not.
    own_side = _report_own_side(db, own_match, TESTER)

    outcome = _complete(db, world.season.id, now=_midday(SEASON_START), actor_user_id=TESTER)

    opponent = own_match.player_two_user_id
    players = {player.user_id: player for player in outcome.players}
    assert set(players) == set(PLAYERS) - {TESTER}
    assert players[opponent].matches_reported == 0
    assert players[opponent].cards_added == 84
    assert outcome.open_matches == (OpenMatch(match_id=own_match.id, reason="excluded_player"),)
    assert _result(db, own_match.id).status is SeasonMatchResultStatus.PENDING  # type: ignore[union-attr]
    assert [(side.id, _score(side)) for side in _submissions(db, own_match.id)] == [
        (own_side.id, _score(own_side))
    ]
    assert TESTER not in _pool_totals(db)
    assert db.scalars(select(SeasonDeck).where(SeasonDeck.user_id == TESTER)).all() == []
    for match in world.matches[1]:
        if match is not own_match:
            assert _result(db, match.id).status is SeasonMatchResultStatus.CONFIRMED  # type: ignore[union-attr]

    [audit] = _week_audits(db)
    assert audit.actor_user_id == TESTER
    assert audit.season_id == world.season.id
    assert audit.resource_id == world.season.id
    assert audit.request_id == "req-complete-week"
    assert audit.metadata_json["week_completed"] == 1
    assert audit.metadata_json["new_sandbox_date"] == "2026-06-08"
    assert audit.metadata_json["include_current_user"] is False
    assert audit.metadata_json["open_match_count"] == 1
    assert {
        entry["user_id"]: (entry["cards_added"], entry["matches_reported"])
        for entry in cast(list[dict[str, Any]], audit.metadata_json["players"])
    } == {
        str(user_id): (84, 0 if user_id == opponent else 1) for user_id in set(PLAYERS) - {TESTER}
    }

    included = _complete(
        db,
        world.season.id,
        now=_midday(SEASON_START),
        actor_user_id=TESTER,
        include_current_user=True,
    )

    assert TESTER in {player.user_id for player in included.players}
    own_result = _result(db, own_match.id)
    assert own_result is not None
    assert own_result.status is SeasonMatchResultStatus.CONFIRMED
    assert _score(own_result) == _score(own_side)
    assert own_side.id in {side.id for side in _submissions(db, own_match.id)}
    assert _pool_totals(db)[TESTER] == 84


def _publish_bracket(db: Session, season_id: uuid.UUID) -> None:
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season_id,
        kind=SeasonScheduleKind.PLAYOFF,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    _add(db, schedule)
    _add(
        db,
        SeasonPlayoffBracket(
            id=uuid.uuid4(),
            season_id=season_id,
            schedule_id=schedule.id,
            status=SeasonPlayoffBracketStatus.PUBLISHED,
            size=4,
            generated_at=VERIFIED_AT,
            generated_by_user_id=COMMISSIONER,
        ),
    )
    db.commit()


@pytest.mark.parametrize(
    ("today", "bracket_published", "next_step"),
    [
        pytest.param(
            SEASON_START - timedelta(days=3), False, "Jump to Season start.", id="scheduled"
        ),
        pytest.param(
            SEASON_END + timedelta(days=2),
            False,
            "Generate and publish the playoff bracket, then jump to Playoffs start.",
            id="pre-playoffs",
        ),
        pytest.param(
            SEASON_END + timedelta(days=2),
            True,
            "Jump to Playoffs start.",
            id="pre-playoffs-bracket-published",
        ),
        pytest.param(
            PLAYOFF_START + timedelta(days=1),
            False,
            "Generate and publish the playoff bracket, then jump to Playoffs start.",
            id="playoffs-without-a-bracket",
        ),
        pytest.param(
            PLAYOFF_END + timedelta(days=1), False, "Archive the season.", id="archive-ready"
        ),
    ],
)
def test_phases_without_a_week_to_complete_name_the_next_step_and_change_nothing(
    db: Session,
    jumps: list[date],
    today: date,
    bracket_published: bool,
    next_step: str,
) -> None:
    world = _regular_world(db)
    if bracket_published:
        _publish_bracket(db, world.season.id)

    with pytest.raises(SandboxWeekNotAvailableError) as error:
        _complete(db, world.season.id, now=_midday(today))

    assert error.value.next_step == next_step
    assert jumps == []
    assert _pool_totals(db) == {}
    assert _week_audits(db) == []


@pytest.mark.parametrize("missing", ["unpublished-schedule", "no-round-this-week"])
def test_a_regular_week_without_a_published_round_names_the_schedule_step_and_changes_nothing(
    db: Session,
    jumps: list[date],
    missing: str,
) -> None:
    world = _regular_world(db)
    if missing == "unpublished-schedule":
        world.schedule.status = SeasonScheduleStatus.DRAFT
    else:
        world.rounds[1].round_number = 8
        world.rounds[1].round_start_date = None
    db.commit()

    with pytest.raises(SandboxWeekNotAvailableError) as error:
        _complete(db, world.season.id, now=_midday(SEASON_START))

    assert error.value.next_step == (
        "Generate and publish the regular-season schedule, then complete this week."
    )
    assert jumps == []
    assert _pool_totals(db) == {}
    assert db.scalars(select(SeasonDeck)).all() == []
    assert db.scalars(select(SeasonMatchResult)).all() == []
    assert _week_audits(db) == []


def test_a_settled_week_still_completes_and_moves_the_clock(
    db: Session,
    jumps: list[date],
) -> None:
    world = _regular_world(db)
    _complete(db, world.season.id, now=_midday(SEASON_START))

    again = _complete(db, world.season.id, now=_midday(SEASON_START))

    assert again.week_completed == 1
    assert again.clock_advanced is True
    assert again.open_matches == ()
    assert {
        (player.cards_added, player.matches_reported, player.errors) for player in again.players
    } == {(0, 0, ())}
    assert jumps == [date(2026, 6, 8), date(2026, 6, 8)]


def test_players_short_of_cards_for_a_deck_play_without_one_and_the_clock_moves(
    db: Session,
    jumps: list[date],
) -> None:
    world = _regular_world(db)
    # Twelve names at three copies each cannot fill a 40-card deck: not_enough_cards.
    world.season.max_copies_per_card = 3
    db.commit()

    outcome = _complete(db, world.season.id, now=_midday(SEASON_START))

    assert {
        (player.deck_card_count, player.matches_reported, player.errors)
        for player in outcome.players
    } == {(None, 1, ("not_enough_cards",))}
    assert outcome.open_matches == ()
    for match in world.matches[1]:
        assert _result(db, match.id).status is SeasonMatchResultStatus.CONFIRMED  # type: ignore[union-attr]
        assert [side.season_deck_id for side in _submissions(db, match.id)] == [None, None]
    assert db.scalars(select(SeasonDeck)).all() == []
    assert outcome.clock_advanced is True
    assert jumps == [date(2026, 6, 8)]
    [audit] = _week_audits(db)
    assert audit.outcome == AuditOutcome.SUCCEEDED


def test_a_late_failure_still_records_the_call_once_and_raises(
    db: Session,
    jumps: list[date],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _regular_world(db)

    async def failing_report(*_args: object, **_kwargs: object) -> object:
        raise RuntimeError("late failure")

    monkeypatch.setattr("app.modules.sandbox.complete_week.report_week_results", failing_report)

    with pytest.raises(RuntimeError, match="late failure"):
        _complete(db, world.season.id, now=_midday(SEASON_START))

    # The adds and decks committed before the failure stay; the clock does not move.
    assert _pool_totals(db) == dict.fromkeys(PLAYERS, 84)
    assert jumps == []
    [audit] = _week_audits(db)
    assert audit.outcome == AuditOutcome.FAILED
    assert audit.request_id == "req-complete-week"
    assert audit.metadata_json["week_completed"] == 1
    assert audit.metadata_json["clock_advanced"] is False
    assert {row.request_id for row in db.scalars(select(AuditLog))} == {"req-complete-week"}


def test_a_failed_recovery_audit_keeps_the_original_error(
    db: Session,
    jumps: list[date],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    world = _regular_world(db)

    async def failing_report(*_args: object, **_kwargs: object) -> object:
        raise RuntimeError("late failure")

    async def failing_audit(audit_db: Any, **kwargs: Any) -> None:
        # The row is half written when the audit fails.
        await write_audit_event(audit_db, **kwargs)
        raise RuntimeError("audit failure")

    monkeypatch.setattr("app.modules.sandbox.complete_week.report_week_results", failing_report)
    monkeypatch.setattr("app.modules.sandbox.complete_week.write_audit_event", failing_audit)

    with pytest.raises(RuntimeError, match="late failure"):
        _complete(db, world.season.id, now=_midday(SEASON_START))

    # The half-written recovery row is rolled back and the failure is logged.
    assert jumps == []
    assert _week_audits(db) == []
    assert "RuntimeError" in caplog.text


def test_each_playoff_call_plays_the_ready_round_then_jumps_to_the_next_round(
    db: Session,
    jumps: list[date],
) -> None:
    world = _four_player_bracket(db)
    db.commit()

    semifinals = _complete(db, world.season.id, now=_midday(date(2026, 9, 2)))

    assert semifinals.phase == "playoffs"
    assert semifinals.week_completed is None
    assert semifinals.playoffs_finalized is False
    assert all(
        _result(db, match.id).status is SeasonMatchResultStatus.CONFIRMED  # type: ignore[union-attr]
        for match in world.semifinal_matches
    )
    assert {player.user_id: player.matches_reported for player in semifinals.players} == {
        seed.user_id: 1 for seed in world.seeds
    }
    assert semifinals.players[0].remaining_allowance is None
    assert semifinals.players[0].deck_card_count is None
    # The final's round date.
    assert jumps == [date(2026, 9, 8)] == [semifinals.sandbox_date]

    finals = _complete(db, world.season.id, now=_midday(date(2026, 9, 8)))

    assert finals.playoffs_finalized is True
    assert world.bracket.status is SeasonPlayoffBracketStatus.FINALIZED
    # The day after the playoffs end: archive-ready.
    assert jumps[-1] == date(2026, 9, 15) == finals.sandbox_date
    # The result and finalize rows carry the call's request id too.
    assert {row.request_id for row in db.scalars(select(AuditLog))} == {"req-complete-week"}


def test_an_unknown_season_is_not_found(db: Session, jumps: list[date]) -> None:
    with pytest.raises(SandboxSeasonNotFoundError):
        _complete(db, uuid.uuid4(), now=_midday(SEASON_START))

    assert jumps == []


def _app(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    *,
    sandbox_enabled: bool = True,
) -> FastAPI:
    settings = Settings(environment="test", sandbox_enabled=sandbox_enabled)
    monkeypatch.setattr(app_main, "get_settings", lambda: settings)
    return app_main.create_app(frontend_dist=tmp_path / "missing")


def _context(user: User) -> AuthenticatedSessionContext:
    session = UserSession(
        id=uuid.uuid4(),
        user_id=user.id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
    )
    return AuthenticatedSessionContext(user=user, global_roles=(), session=session)


def _post(app: FastAPI, season_id: uuid.UUID, **kwargs: Any) -> Any:
    return TestClient(app).post(
        COMPLETE_WEEK_PATH.format(season_id=season_id),
        json={"include_current_user": False},
        **kwargs,
    )


def test_the_endpoint_does_not_exist_with_the_sandbox_off(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    app = _app(monkeypatch, tmp_path, sandbox_enabled=False)
    app.dependency_overrides[require_verified_user] = lambda: _context(_user(TESTER))

    response = _post(app, uuid.uuid4())

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_signed_out_callers_get_401(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    app = _app(monkeypatch, tmp_path)
    app.dependency_overrides[get_db_session] = lambda: object()

    response = _post(app, uuid.uuid4())

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthenticated"


def test_unverified_callers_get_403(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    app = _app(monkeypatch, tmp_path)
    app.dependency_overrides[get_db_session] = lambda: object()
    unverified = _context(_user(TESTER, email_verified_at=None))
    app.dependency_overrides[get_current_auth_context] = lambda: unverified

    response = _post(app, uuid.uuid4())

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "email_verification_required"


def _signed_in_app(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, db: Session, *, now: datetime
) -> FastAPI:
    app = _app(monkeypatch, tmp_path)
    app.dependency_overrides[get_db_session] = lambda: SyncBackedSession(db)
    app.dependency_overrides[require_verified_user] = lambda: _context(_user(TESTER))
    # The sandbox clock would put the request at this time.
    monkeypatch.setattr("app.core.security.real_utc_now", lambda: now)
    return app


def test_an_unknown_season_gets_404(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
    jumps: list[date],
) -> None:
    app = _signed_in_app(monkeypatch, tmp_path, db, now=_midday(SEASON_START))

    response = _post(app, uuid.uuid4())

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "season_not_found"


@pytest.mark.parametrize(
    ("today", "next_step"),
    [
        pytest.param(SEASON_START - timedelta(days=1), "Jump to Season start.", id="scheduled"),
        pytest.param(
            PLAYOFF_START + timedelta(days=1),
            "Generate and publish the playoff bracket, then jump to Playoffs start.",
            id="playoffs-without-a-bracket",
        ),
    ],
)
def test_a_phase_without_a_week_gets_409_with_the_next_step(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
    jumps: list[date],
    today: date,
    next_step: str,
) -> None:
    world = _regular_world(db)
    app = _signed_in_app(monkeypatch, tmp_path, db, now=_midday(today))

    response = _post(app, world.season.id)

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "sandbox_week_not_available"
    assert response.json()["error"]["message"] == next_step
    assert jumps == []
    assert _week_audits(db) == []


def test_completing_a_week_returns_each_player_and_the_new_date(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
    jumps: list[date],
) -> None:
    world = _regular_world(db)
    app = _signed_in_app(monkeypatch, tmp_path, db, now=_midday(SEASON_START).astimezone(UTC))
    [own_match] = [
        match
        for match in world.matches[1]
        if TESTER in (match.player_one_user_id, match.player_two_user_id)
    ]

    response = _post(app, world.season.id, headers={"X-Request-ID": "req-complete-week-api"})

    assert response.status_code == 200
    body = response.json()
    assert body["phase"] == "regular_season"
    assert body["week_completed"] == 1
    assert body["sandbox_date"] == "2026-06-08"
    assert body["playoffs_finalized"] is False
    assert body["open_matches"] == [
        {"match_id": str(own_match.id), "reason": "excluded_player", "error_code": None}
    ]
    assert body["players"][0] == {
        "user_id": str(PLAYERS[1]),
        "username": "user-02",
        "cards_added": 84,
        "remaining_allowance": 0,
        "deck_card_count": 40,
        "matches_reported": 1 if PLAYERS[1] != own_match.player_two_user_id else 0,
        "errors": [],
    }
    assert len(body["players"]) == 7
    assert body["clock_advanced"] is True
    assert jumps == [date(2026, 6, 8)]
    [audit] = _week_audits(db)
    assert audit.request_id == "req-complete-week-api"
    assert audit.actor_user_id == TESTER
    assert audit.outcome == AuditOutcome.SUCCEEDED
    assert audit.metadata_json["clock_advanced"] is True


def test_a_failed_deck_save_holds_the_clock_and_a_retry_completes_the_same_week(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    db: Session,
    jumps: list[date],
) -> None:
    world = _regular_world(db)
    app = _signed_in_app(monkeypatch, tmp_path, db, now=_midday(SEASON_START).astimezone(UTC))
    partial = world.matches[1][1]
    reporter, failing = partial.player_one_user_id, partial.player_two_user_id
    assert TESTER not in (reporter, failing)
    # A side from before the call: the helper would mirror it for the opponent.
    reporter_side = _report_own_side(db, partial, reporter)

    async def failing_save(*args: Any, actor_user_id: uuid.UUID, **kwargs: Any) -> Any:
        if actor_user_id == failing:
            raise SeasonDeckValidationError(code="card_printing_not_available", message="Gone.")
        return await save_season_deck_cards(*args, actor_user_id=actor_user_id, **kwargs)

    monkeypatch.setattr(week_adds, "save_season_deck_cards", failing_save)
    response = _post(app, world.season.id)

    assert response.status_code == 200
    held = response.json()
    assert (held["week_completed"], held["clock_advanced"], held["sandbox_date"]) == (
        1,
        False,
        "2026-06-01",
    )
    assert jumps == []
    assert {
        "match_id": str(partial.id),
        "reason": "no_sandbox_deck",
        "error_code": "card_printing_not_available",
    } in held["open_matches"]
    [failing_player] = [item for item in held["players"] if item["user_id"] == str(failing)]
    assert failing_player["errors"] == ["card_printing_not_available"]
    assert failing_player["deck_card_count"] is None
    assert failing_player["matches_reported"] == 0
    # No side was submitted without the player's saved deck.
    assert _result(db, partial.id).status is SeasonMatchResultStatus.PENDING  # type: ignore[union-attr]
    assert [side.id for side in _submissions(db, partial.id)] == [reporter_side.id]
    [held_audit] = _week_audits(db)
    assert held_audit.outcome == AuditOutcome.FAILED
    assert held_audit.metadata_json["clock_advanced"] is False

    monkeypatch.setattr(week_adds, "save_season_deck_cards", save_season_deck_cards)
    retried = _post(app, world.season.id).json()

    # The same week again: the adds, the created deck and the stored side are reused.
    [deck_id] = db.scalars(select(SeasonDeck.id).where(SeasonDeck.user_id == failing)).all()
    assert (retried["week_completed"], retried["clock_advanced"], retried["sandbox_date"]) == (
        1,
        True,
        "2026-06-08",
    )
    assert jumps == [date(2026, 6, 8)]
    assert {item["cards_added"] for item in retried["players"]} == {0}
    assert {
        item["user_id"]: item["matches_reported"]
        for item in retried["players"]
        if item["matches_reported"]
    } == {str(failing): 1}
    assert _pool_totals(db) == {user_id: 84 for user_id in PLAYERS if user_id != TESTER}
    sides = {side.user_id: side for side in _submissions(db, partial.id)}
    assert sides[reporter].id == reporter_side.id
    assert sides[failing].season_deck_id == deck_id
    assert _score(sides[failing]) == _score(reporter_side)
    assert _result(db, partial.id).status is SeasonMatchResultStatus.CONFIRMED  # type: ignore[union-attr]
    assert [audit.outcome for audit in _week_audits(db)] == [
        AuditOutcome.FAILED,
        AuditOutcome.SUCCEEDED,
    ]
