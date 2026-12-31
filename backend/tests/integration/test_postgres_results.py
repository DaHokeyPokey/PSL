"""PostgreSQL coverage of the one-entry match result flow (#498).

One player enters the result; the other confirms or disputes it, and an unanswered entry
confirms itself at its deadline. Covers the migration that labels each submission, and the
row locks and queries the services and the auto-confirm pass run on a real schema.

test_postgres.py drops the schema when its module finishes, so this module migrates it
again first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
import inspect
import subprocess
import sys
from collections import Counter
from collections.abc import Callable, Coroutine, Iterator
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine
from sqlalchemy.pool import QueuePool

from app.core.clock import real_utc_now
from app.db import session as db_session
from app.jobs import result_auto_confirm as result_auto_confirm_job
from app.modules.audit.models import AuditLog
from app.modules.auth import rbac
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks import services as deck_services
from app.modules.decks.models import SeasonDeckCard
from app.modules.profile import dashboard as profile_dashboard
from app.modules.profile.schemas import ProfileDeckSpotlightResponse
from app.modules.sandbox import services as sandbox_services
from app.modules.seasons import results as result_services
from app.modules.seasons import schedules as schedule_services
from app.modules.seasons.models import (
    Notification,
    NotificationType,
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffBracketStatus,
    SeasonPlayoffMatch,
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonResultSubmissionKind,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.schemas import MatchResultResponse
from app.modules.seasons.shared import BUSINESS_TIMEZONE
from app.modules.users.models import User, UserStatus
from app.modules.vault import services as vault_services
from tests.integration.test_postgres import (
    BACKEND_ROOT,
    _alembic_head,
    _drop_test_schema,
    _run_alembic,
    _set_later_columns,
    _test_schema,
)
from tests.support.season_api_fixtures import _season_deck

pytestmark = pytest.mark.integration

_RESULT_FLOW_REVISION = "20261204_0040"
_BEFORE_RESULT_FLOW_REVISION = "20261204_0039"


@pytest.fixture(scope="module")
def integration_loop() -> Iterator[asyncio.AbstractEventLoop]:
    loop = asyncio.new_event_loop()
    try:
        yield loop
    finally:
        loop.run_until_complete(loop.shutdown_asyncgens())
        loop.close()


@pytest.fixture(scope="module")
def postgres_engine(
    integration_loop: asyncio.AbstractEventLoop,
) -> Iterator[AsyncEngine]:
    schema = _test_schema()
    migrated = _run_alembic("upgrade", "head")
    assert migrated.returncode == 0, migrated.stderr
    db_session.get_engine.cache_clear()
    db_session.get_sessionmaker.cache_clear()
    engine = db_session.get_engine()
    try:
        yield engine
    finally:
        try:
            integration_loop.run_until_complete(_drop_test_schema(engine, schema))
        finally:
            integration_loop.run_until_complete(engine.dispose())
            db_session.get_engine.cache_clear()
            db_session.get_sessionmaker.cache_clear()


def _user(name: str) -> User:
    user_id = uuid4()
    return User(
        id=user_id,
        email=f"results-{user_id}@example.test",
        username=f"{name}_{user_id.hex[:12]}",
        display_name=name,
        password_hash="integration-only",
        status=UserStatus.ACTIVE,
    )


def _participant(
    season: Season,
    user: User,
    role: SeasonParticipantRole = SeasonParticipantRole.MEMBER,
) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid4(),
        season_id=season.id,
        user_id=user.id,
        role=role,
        status=SeasonParticipantStatus.ACTIVE,
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )


def _world(match_count: int = 1) -> SimpleNamespace:
    """A season in its first week: two players with `match_count` open matches, a third member
    and a commissioner who doesn't play. Week 1 starts Monday 2026-06-01, so it ends at
    midnight New York time on 2026-06-08 (04:00 UTC)."""
    commissioner, ann, bea, cal = _user("Cora"), _user("Ann"), _user("Bea"), _user("Cal")
    season = Season(
        id=uuid4(),
        name=f"Results {uuid4().hex[:12]}",
        status=SeasonStatus.ACTIVE,
        created_by_user_id=commissioner.id,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 23),
        playoff_start_date=date(2026, 9, 1),
        playoff_end_date=date(2026, 9, 14),
        participant_limit=8,
    )
    seats = {
        "commissioner": _participant(season, commissioner, SeasonParticipantRole.COMMISSIONER),
        "ann": _participant(season, ann),
        "bea": _participant(season, bea),
        "cal": _participant(season, cal),
    }
    schedule = SeasonSchedule(
        id=uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    week_one = SeasonScheduleRound(
        id=uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Round 1",
        round_start_date=date(2026, 6, 1),
    )
    matches = [
        SeasonMatch(
            id=uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            round_id=week_one.id,
            status=SeasonMatchStatus.SCHEDULED,
            is_bye=False,
            player_one_participant_id=seats["ann"].id,
            player_two_participant_id=seats["bea"].id,
            player_one_user_id=ann.id,
            player_two_user_id=bea.id,
            # Agreed for 12:00 AM New York on the first day, so a result can go in (#583). A
            # time, not only a date: the agreed-date downgrade refuses a date without one.
            agreed_match_date=date(2026, 6, 1),
            agreed_match_time_at=datetime(2026, 6, 1, 4, 0, tzinfo=UTC),
        )
        for _ in range(match_count)
    ]
    return SimpleNamespace(
        commissioner=commissioner,
        ann=ann,
        bea=bea,
        cal=cal,
        season=season,
        seats=seats,
        schedule=schedule,
        week_one=week_one,
        matches=matches,
    )


async def _seed(world: SimpleNamespace, *extra_groups: list[Any]) -> None:
    sessionmaker = db_session.get_sessionmaker()
    async with sessionmaker.begin() as session:
        # One flush per group, so each row's foreign keys exist before it lands.
        for group in (
            [world.commissioner, world.ann, world.bea, world.cal],
            [world.season],
            [*world.seats.values(), world.schedule],
            [world.week_one],
            world.matches,
            *extra_groups,
        ):
            session.add_all(group)
            await session.flush()
        # The account holds the Commissioner role, whose keys the manager notices need (#902).
        await rbac.ensure_user_role(
            session,
            user_id=world.commissioner.id,
            role_slug=rbac.COMMISSIONER_ROLE_SLUG,
            reason="integration test commissioner",
            audit=False,
        )


def _result(
    match: SeasonMatch,
    status: SeasonMatchResultStatus,
    *,
    winner: UUID | None = None,
    games: tuple[int, int] | None = None,
) -> SeasonMatchResult:
    return SeasonMatchResult(
        id=uuid4(),
        season_id=match.season_id,
        schedule_id=match.schedule_id,
        match_id=match.id,
        status=status,
        attempt_number=1,
        winner_user_id=winner,
        player_one_game_wins=games[0] if games else None,
        player_two_game_wins=games[1] if games else None,
    )


_INSERT_OLD_SUBMISSION = text(
    """
    INSERT INTO season_result_submissions (
        id, season_id, schedule_id, match_id, user_id, attempt_number,
        winner_user_id, player_one_game_wins, player_two_game_wins, submitted_at
    )
    VALUES (
        :id, :season_id, :schedule_id, :match_id, :user_id, 1,
        :winner_user_id, :player_one_game_wins, :player_two_game_wins, :submitted_at
    )
    """
)


def _old_submission(
    match: SeasonMatch,
    user: User,
    *,
    winner: User,
    games: tuple[int, int],
    day: int,
) -> dict[str, Any]:
    # A row as the two-entry flow stored it: no kind, always a score.
    return {
        "id": uuid4(),
        "season_id": match.season_id,
        "schedule_id": match.schedule_id,
        "match_id": match.id,
        "user_id": user.id,
        "winner_user_id": winner.id,
        "player_one_game_wins": games[0],
        "player_two_game_wins": games[1],
        "submitted_at": datetime(2026, 6, day, 20, 0, tzinfo=UTC),
    }


async def _submission_rows(engine: AsyncEngine, season_id: UUID) -> dict[UUID, dict[str, Any]]:
    # SELECT * changes shape with each migration, and pooled connections cache its old plan.
    await engine.dispose()
    async with engine.connect() as connection:
        rows = await connection.execute(
            text("SELECT * FROM season_result_submissions WHERE season_id = :season_id"),
            {"season_id": season_id},
        )
        return {row["id"]: dict(row) for row in rows.mappings()}


async def _submission_check(engine: AsyncEngine) -> str:
    async with engine.connect() as connection:
        definition = await connection.scalar(
            text(
                "SELECT pg_get_constraintdef(oid) FROM pg_constraint"
                " WHERE conname = 'season_result_submissions_score_ck'"
            )
        )
        return str(definition)


def test_result_flow_migration_labels_each_submission_and_the_downgrade_drops_disputes(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Existing rows are labeled: a pending result's row is the entry; a confirmed result's
    # later row that matches the earlier one is the confirmation; both rows of a dispute, of a
    # result the commissioner settled and of a forfeit stay entries. The downgrade deletes
    # every dispute row, open or settled, then restores the two-entry columns; nothing else.
    world = _world(match_count=5)
    pending, agreed, disputed, settled, forfeited = world.matches
    ann, bea = world.ann, world.bea
    rows = {
        "pending": _old_submission(pending, ann, winner=ann, games=(2, 1), day=2),
        "agreed_first": _old_submission(agreed, bea, winner=ann, games=(2, 0), day=2),
        "agreed_second": _old_submission(agreed, ann, winner=ann, games=(2, 0), day=3),
        "disputed_ann": _old_submission(disputed, ann, winner=ann, games=(2, 0), day=2),
        "disputed_bea": _old_submission(disputed, bea, winner=bea, games=(0, 2), day=3),
        "settled_ann": _old_submission(settled, ann, winner=ann, games=(2, 1), day=2),
        "settled_bea": _old_submission(settled, bea, winner=ann, games=(2, 0), day=3),
        "forfeit_ann": _old_submission(forfeited, ann, winner=bea, games=(0, 2), day=2),
        "forfeit_bea": _old_submission(forfeited, bea, winner=bea, games=(0, 2), day=3),
    }
    results = [
        _result(pending, SeasonMatchResultStatus.PENDING),
        _result(agreed, SeasonMatchResultStatus.CONFIRMED, winner=ann.id, games=(2, 0)),
        _result(disputed, SeasonMatchResultStatus.DISPUTED),
        _result(settled, SeasonMatchResultStatus.CONFIRMED, winner=ann.id, games=(2, 0)),
        _result(forfeited, SeasonMatchResultStatus.FORFEIT, winner=bea.id, games=(0, 2)),
    ]

    downgraded = _run_alembic("downgrade", _BEFORE_RESULT_FLOW_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr

    async def seed_old_rows() -> None:
        await _seed(world, results)
        async with db_session.get_sessionmaker().begin() as session:
            for row in rows.values():
                await session.execute(_INSERT_OLD_SUBMISSION, row)

    sessionmaker = db_session.get_sessionmaker()
    try:
        integration_loop.run_until_complete(_set_later_columns(sessionmaker, add=True))
        integration_loop.run_until_complete(seed_old_rows())
    finally:
        integration_loop.run_until_complete(_set_later_columns(sessionmaker, add=False))
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr

    stored = integration_loop.run_until_complete(_submission_rows(postgres_engine, world.season.id))
    kinds = {name: stored[row["id"]]["kind"] for name, row in rows.items()}
    assert kinds == {
        "pending": "entry",
        "agreed_first": "entry",
        "agreed_second": "confirm",
        "disputed_ann": "entry",
        "disputed_bea": "entry",
        "settled_ann": "entry",
        "settled_bea": "entry",
        "forfeit_ann": "entry",
        "forfeit_bea": "entry",
    }
    # An old row's version is when it was submitted.
    assert all(row["updated_at"] == row["submitted_at"] for row in stored.values())

    # A dispute row keeps no score; an entry or a confirmation always has one. Bea disputes
    # Ann's pending entry (an open dispute), and her row in the settled match becomes a dispute
    # row too (a dispute the commissioner settled).
    async def add_disputes() -> None:
        async with db_session.get_sessionmaker().begin() as session:
            await session.execute(
                text("DELETE FROM season_result_submissions WHERE id = :id"),
                {"id": rows["settled_bea"]["id"]},
            )
            for match in (pending, settled):
                await session.execute(
                    text(
                        """
                        INSERT INTO season_result_submissions (
                            id, season_id, schedule_id, match_id, user_id, attempt_number,
                            kind, note, submitted_at, updated_at
                        )
                        VALUES (
                            :id, :season_id, :schedule_id, :match_id, :user_id, 1,
                            'dispute', 'Not what happened.', now(), now()
                        )
                        """
                    ),
                    {
                        "id": uuid4(),
                        "season_id": match.season_id,
                        "schedule_id": match.schedule_id,
                        "match_id": match.id,
                        "user_id": bea.id,
                    },
                )

    integration_loop.run_until_complete(add_disputes())
    with pytest.raises(Exception, match="season_result_submissions_score_ck"):
        integration_loop.run_until_complete(_insert_scoreless_entry(world))
    assert "dispute" in integration_loop.run_until_complete(_submission_check(postgres_engine))

    downgraded = _run_alembic("downgrade", _BEFORE_RESULT_FLOW_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        after_downgrade = integration_loop.run_until_complete(
            _submission_rows(postgres_engine, world.season.id)
        )
        # Every dispute row is gone; every other row is kept, with its score.
        expected_ids = {row["id"] for name, row in rows.items() if name != "settled_bea"}
        assert set(after_downgrade) == expected_ids
        assert all(
            "kind" not in row and "updated_at" not in row for row in after_downgrade.values()
        )
        assert "dispute" not in integration_loop.run_until_complete(
            _submission_check(postgres_engine)
        )
    finally:
        rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr
    relabeled = integration_loop.run_until_complete(
        _submission_rows(postgres_engine, world.season.id)
    )
    assert relabeled[rows["agreed_second"]["id"]]["kind"] == "confirm"


async def _insert_scoreless_entry(world: SimpleNamespace) -> None:
    match = world.matches[1]
    async with db_session.get_sessionmaker().begin() as session:
        await session.execute(
            text(
                """
                INSERT INTO season_result_submissions (
                    id, season_id, schedule_id, match_id, user_id, attempt_number,
                    kind, submitted_at, updated_at
                )
                VALUES (:id, :season_id, :schedule_id, :match_id, :user_id, 2, 'entry', now(), now())
                """
            ),
            {
                "id": uuid4(),
                "season_id": match.season_id,
                "schedule_id": match.schedule_id,
                "match_id": match.id,
                "user_id": world.cal.id,
            },
        )


def test_result_flow_migration_adds_the_entered_notification_type_and_keeps_it_on_downgrade(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # The type is added in its own committed step; the downgrade keeps the value (PostgreSQL
    # can't drop one) but turns its rows into system ones, so older code reads every inbox.
    # Upgrading again moves them back by their titles.
    user = _user("Dee")

    async def seed() -> list[UUID]:
        async with db_session.get_sessionmaker().begin() as session:
            session.add(user)
            await session.flush()
            ids = []
            for title in ("Match result entered", "Match result edited", "Match result withdrawn"):
                row_id = uuid4()
                ids.append(row_id)
                await session.execute(
                    text(
                        "INSERT INTO notifications (id, user_id, type, title)"
                        " VALUES (:id, :user_id, 'match_result_entered', :title)"
                    ),
                    {"id": row_id, "user_id": user.id, "title": title},
                )
            return ids

    async def types() -> set[str]:
        async with postgres_engine.connect() as connection:
            rows = await connection.execute(
                text("SELECT type::text FROM notifications WHERE user_id = :user_id"),
                {"user_id": user.id},
            )
            return {kind for (kind,) in rows}

    integration_loop.run_until_complete(seed())
    downgraded = _run_alembic("downgrade", _BEFORE_RESULT_FLOW_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        assert integration_loop.run_until_complete(types()) == {"system"}
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert integration_loop.run_until_complete(types()) == {"match_result_entered"}


# The one-entry flow on a real schema (#498).

WEEK_ONE_ENDS = datetime(2026, 6, 8, 4, 0, tzinfo=UTC)
DURING_WEEK_ONE = datetime(2026, 6, 2, 16, 0, tzinfo=UTC)
# A player's last moment to change or answer the entry: from the deadline on, it has
# confirmed itself, whenever the pass runs (#638).
JUST_BEFORE_WEEK_ONE_ENDS = WEEK_ONE_ENDS - timedelta(seconds=1)


def _ann_wins(world: SimpleNamespace) -> result_services.MatchResultScore:
    return result_services.MatchResultScore(
        winner_user_id=world.ann.id, player_one_game_wins=2, player_two_game_wins=1
    )


def _bea_wins(world: SimpleNamespace) -> result_services.MatchResultScore:
    return result_services.MatchResultScore(
        winner_user_id=world.bea.id, player_one_game_wins=0, player_two_game_wins=2
    )


def _with_decks(world: SimpleNamespace) -> list[list[Any]]:
    """A deck of one card for Ann and for Bea, as row groups for _seed."""
    card_set = ScryfallSet(
        id=uuid4(),
        scryfall_id=uuid4(),
        code=f"r{uuid4().hex[:7]}",
        name="Results Set",
        set_type="expansion",
    )
    card = CardPrinting(
        id=uuid4(),
        scryfall_id=uuid4(),
        set_id=card_set.id,
        name="Lightning Bolt",
        search_name="lightning bolt",
        collector_number="141",
        type_line="Instant",
        finishes=["nonfoil"],
        color_identity=["R"],
    )
    world.ann_deck = _season_deck(season_id=world.season.id, user_id=world.ann.id, name="Ann Red")
    world.bea_deck = _season_deck(season_id=world.season.id, user_id=world.bea.id, name="Bea Blue")
    deck_cards = [
        SeasonDeckCard(id=uuid4(), season_deck_id=deck.id, card_printing_id=card.id)
        for deck in (world.ann_deck, world.bea_deck)
    ]
    return [[card_set], [card, world.ann_deck, world.bea_deck], deck_cards]


async def _act(action: Any, **kwargs: Any) -> Any:
    async with db_session.get_sessionmaker()() as db:
        return await action(db, **kwargs)


def _player(world: SimpleNamespace, user: User, match: SeasonMatch | None = None) -> dict[str, Any]:
    return {
        "season_id": world.season.id,
        "match_id": (match or world.matches[0]).id,
        "actor_user_id": user.id,
        "actor_global_roles": (),
    }


async def _notifications(season_id: UUID) -> list[Notification]:
    async with db_session.get_sessionmaker()() as db:
        rows = await db.execute(
            select(Notification)
            .where(Notification.season_id == season_id)
            .order_by(Notification.created_at, Notification.user_id)
        )
        return list(rows.scalars().all())


async def _audits(match_id: UUID) -> list[AuditLog]:
    async with db_session.get_sessionmaker()() as db:
        rows = await db.execute(
            select(AuditLog).where(AuditLog.resource_id == match_id).order_by(AuditLog.created_at)
        )
        return list(rows.scalars().all())


async def _snapshot_deck_ids(submission_id: UUID) -> list[UUID | None]:
    async with db_session.get_sessionmaker()() as db:
        rows = await db.execute(
            select(SeasonResultSubmissionDeckCard.season_deck_id).where(
                SeasonResultSubmissionDeckCard.submission_id == submission_id
            )
        )
        return list(rows.scalars().all())


async def _stored_result(match_id: UUID) -> SeasonMatchResult:
    async with db_session.get_sessionmaker()() as db:
        rows = await db.execute(
            select(SeasonMatchResult).where(SeasonMatchResult.match_id == match_id)
        )
        return rows.scalars().one()


def test_one_player_enters_the_result_and_the_other_player_sees_it_without_the_deck(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    run(_seed(world, *_with_decks(world)))

    entered = run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            note="Close one.",
            season_deck_id=world.ann_deck.id,
            request_id="enter-1",
            now=DURING_WEEK_ONE,
        )
    )
    entry = entered.visible_submissions[0]
    assert entered.result.status is SeasonMatchResultStatus.PENDING
    assert (entry.kind, entry.user_id, entry.note) == (
        SeasonResultSubmissionKind.ENTRY,
        world.ann.id,
        "Close one.",
    )
    assert entry.updated_at == DURING_WEEK_ONE
    # Unanswered, it confirms at the end of its week: midnight New York time.
    assert entered.auto_confirm_at == WEEK_ONE_ENDS
    assert run(_snapshot_deck_ids(entry.id)) == [world.ann_deck.id]

    # Bea sees the entry and its deadline, but not Ann's deck.
    seen_by_bea = MatchResultResponse.from_context(
        run(_act(result_services.get_match_result_context, **_player(world, world.bea)))
    )
    assert seen_by_bea.auto_confirm_at == WEEK_ONE_ENDS
    [bea_view] = seen_by_bea.submissions
    assert (bea_view.kind, bea_view.user_id, bea_view.winner_user_id, bea_view.note) == (
        "entry",
        world.ann.id,
        world.ann.id,
        "Close one.",
    )
    assert (bea_view.player_one_game_wins, bea_view.player_two_game_wins) == (2, 1)
    # Not even the deck's id, which a name seen on an earlier confirmed result would give away;
    # only that Ann chose one (AID-400).
    assert (bea_view.season_deck_id, bea_view.season_deck_name, bea_view.submitted_deck) == (
        None,
        None,
        None,
    )
    assert bea_view.has_deck is True
    assert bea_view.updated_at == DURING_WEEK_ONE
    # Ann's own entry keeps its deck, which Edit fills in.
    [ann_view] = MatchResultResponse.from_context(
        run(_act(result_services.get_match_result_context, **_player(world, world.ann)))
    ).submissions
    assert (ann_view.season_deck_id, ann_view.season_deck_name) == (world.ann_deck.id, "Ann Red")
    assert ann_view.submitted_deck is not None
    # Another member sees nothing of a pending result.
    seen_by_cal = MatchResultResponse.from_context(
        run(_act(result_services.get_match_result_context, **_player(world, world.cal)))
    )
    assert (seen_by_cal.submissions, seen_by_cal.auto_confirm_at) == ([], None)

    # Bea hears about it, with the deadline in her time zone. The entry is the match's first, so
    # it opens both players' Week 1 Weekly Add (#527): Ann hears that too.
    notices = {notice.user_id: notice for notice in run(_notifications(world.season.id))}
    assert set(notices) == {world.ann.id, world.bea.id}
    notice = notices[world.bea.id]
    assert (notice.type, notice.title, notice.actor_user_id) == (
        NotificationType.MATCH_RESULT_ENTERED,
        "Match result entered",
        world.ann.id,
    )
    assert notice.body == (
        "Ann entered the result of your Week 1 match vs Ann: Ann won 2-1. "
        "Confirm or dispute it by Mon, Jun 8, 12:00 AM EDT. Your Week 1 Weekly Add is open."
    )
    assert notices[world.ann.id].body == (
        "You entered the result of your Week 1 match vs Bea: Ann won 2-1."
        " Your Week 1 Weekly Add is open."
    )
    assert [audit.action for audit in run(_audits(world.matches[0].id))] == ["match.result_submit"]

    # One entry per match, whoever tries next.
    for user in (world.bea, world.ann):
        with pytest.raises(result_services.ResultConflictError) as refused:
            run(
                _act(
                    result_services.submit_match_result,
                    **_player(world, user),
                    score=_bea_wins(world),
                    now=DURING_WEEK_ONE,
                )
            )
        assert (refused.value.status_code, refused.value.code) == (409, "result_already_entered")


def test_the_entering_player_edits_or_withdraws_until_the_other_player_answers(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    run(_seed(world, *_with_decks(world)))
    # Entered after its week ended: the other player has 48 hours.
    entered_late = datetime(2026, 6, 9, 12, 0, tzinfo=UTC)
    entered = run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            season_deck_id=world.ann_deck.id,
            now=entered_late,
        )
    )
    entry_id = entered.visible_submissions[0].id
    assert entered.auto_confirm_at == datetime(2026, 6, 11, 12, 0, tzinfo=UTC)

    # Only the entering player edits or withdraws it.
    for action, extra in (
        (result_services.edit_match_result, {"score": _bea_wins(world)}),
        (result_services.withdraw_match_result, {}),
    ):
        with pytest.raises(result_services.ResultForbiddenError):
            run(_act(action, **_player(world, world.bea), entry_version=entered_late, **extra))

    edited_at = datetime(2026, 6, 10, 12, 0, tzinfo=UTC)
    edited = run(
        _act(
            result_services.edit_match_result,
            **_player(world, world.ann),
            entry_version=entered_late,
            score=_bea_wins(world),
            note="I misread the score.",
            season_deck_id=None,
            request_id="edit-1",
            now=edited_at,
        )
    )
    [entry] = edited.visible_submissions
    assert (entry.id, entry.winner_user_id, entry.player_two_game_wins, entry.note) == (
        entry_id,
        world.bea.id,
        2,
        "I misread the score.",
    )
    # The edit replaces the deck snapshot and moves the late entry's deadline.
    assert (entry.season_deck_id, entry.updated_at) == (None, edited_at)
    assert run(_snapshot_deck_ids(entry_id)) == []
    assert edited.auto_confirm_at == datetime(2026, 6, 12, 12, 0, tzinfo=UTC)

    # Bea answering the version she saw before the edit is refused.
    with pytest.raises(result_services.ResultConflictError) as stale:
        run(
            _act(
                result_services.confirm_match_result,
                **_player(world, world.bea),
                entry_version=entered_late,
            )
        )
    assert stale.value.code == "result_entry_changed"

    run(
        _act(
            result_services.withdraw_match_result,
            **_player(world, world.ann),
            entry_version=edited_at,
            request_id="w-1",
            now=edited_at,
        )
    )
    after = run(_act(result_services.get_match_result_context, **_player(world, world.bea)))
    assert after.result.status is SeasonMatchResultStatus.PENDING
    assert (after.visible_submissions, after.auto_confirm_at) == ((), None)
    assert run(_snapshot_deck_ids(entry_id)) == []
    # Nothing is left to edit, withdraw or answer.
    for action, extra in (
        (result_services.edit_match_result, {"score": _ann_wins(world)}),
        (result_services.withdraw_match_result, {}),
    ):
        with pytest.raises(result_services.ResultConflictError):
            run(_act(action, **_player(world, world.ann), entry_version=edited_at, **extra))
    with pytest.raises(result_services.ResultConflictError):
        run(
            _act(
                result_services.dispute_match_result,
                **_player(world, world.bea),
                entry_version=edited_at,
            )
        )

    # Bea hears about each change; Ann only that her entry opened her Week 1 Weekly Add (#527).
    all_notices = run(_notifications(world.season.id))
    assert [(notice.type, notice.title) for notice in all_notices if notice.user_id == world.ann.id] == [
        (NotificationType.MATCH_RESULT_ENTERED, "Match result entered")
    ]
    notices = [notice for notice in all_notices if notice.user_id == world.bea.id]
    assert [(notice.type, notice.title) for notice in notices] == [
        (NotificationType.MATCH_RESULT_ENTERED, "Match result entered"),
        (NotificationType.MATCH_RESULT_ENTERED, "Match result edited"),
        (NotificationType.MATCH_RESULT_ENTERED, "Match result withdrawn"),
    ]
    assert notices[1].body == (
        "Ann edited the result of your Week 1 match vs Ann: Bea won 2-0. "
        "Confirm or dispute it by Fri, Jun 12, 8:00 AM EDT."
    )
    assert notices[2].body == "Ann withdrew the result they entered for your Week 1 match vs Ann."
    audits = run(_audits(world.matches[0].id))
    assert [(audit.action, audit.actor_user_id) for audit in audits] == [
        ("match.result_submit", world.ann.id),
        ("match.result_edit", world.ann.id),
        ("match.result_withdraw", world.ann.id),
    ]

    # With the entry gone, either player may enter the result again.
    again = run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.bea),
            score=_bea_wins(world),
            now=edited_at,
        )
    )
    assert again.visible_submissions[0].user_id == world.bea.id


@pytest.mark.parametrize("since", ["corrected", "re_entered"])
@pytest.mark.parametrize("action", ["edit", "withdraw"])
def test_an_older_tab_can_not_edit_or_withdraw_a_newer_entry(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    action: str,
    since: str,
) -> None:
    # Ann corrects her entry in one tab, or withdraws and enters it again; her other tab still
    # shows the first one (#811).
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    run(_seed(world, *_with_decks(world)))
    ann = _player(world, world.ann)
    run(
        _act(
            result_services.submit_match_result,
            **ann,
            score=_ann_wins(world),
            now=DURING_WEEK_ONE,
        )
    )
    changed_at = DURING_WEEK_ONE + timedelta(hours=1)
    newer = {
        "score": _bea_wins(world),
        "note": "Corrected.",
        "season_deck_id": world.ann_deck.id,
        "now": changed_at,
    }
    if since == "corrected":
        changed = run(
            _act(result_services.edit_match_result, **ann, entry_version=DURING_WEEK_ONE, **newer)
        )
    else:
        run(
            _act(
                result_services.withdraw_match_result,
                **ann,
                entry_version=DURING_WEEK_ONE,
                now=changed_at,
            )
        )
        changed = run(_act(result_services.submit_match_result, **ann, **newer))
    [entry] = changed.visible_submissions

    write, extra = {
        "edit": (result_services.edit_match_result, {"score": _ann_wins(world)}),
        "withdraw": (result_services.withdraw_match_result, {}),
    }[action]
    later = changed_at + timedelta(hours=1)

    def side_effects() -> tuple[list[str], list[str]]:
        return (
            [audit.action for audit in run(_audits(world.matches[0].id))],
            sorted(notice.title for notice in run(_notifications(world.season.id))),
        )

    before = side_effects()
    with pytest.raises(result_services.ResultConflictError) as stale:
        run(_act(write, **ann, entry_version=DURING_WEEK_ONE, now=later, **extra))
    assert (stale.value.status_code, stale.value.code) == (409, "result_entry_changed")

    # The newer score, note and deck stay, with nothing logged and nobody told.
    [kept] = run(_act(result_services.get_match_result_context, **ann)).visible_submissions
    assert (kept.id, kept.updated_at, kept.note) == (entry.id, changed_at, "Corrected.")
    assert (kept.winner_user_id, kept.player_two_game_wins) == (world.bea.id, 2)
    assert kept.season_deck_id == world.ann_deck.id
    assert run(_snapshot_deck_ids(entry.id)) == [world.ann_deck.id]
    assert side_effects() == before

    # Once the tab shows the newer entry, the same step works.
    done = run(_act(write, **ann, entry_version=entry.updated_at, now=later, **extra))
    assert [
        (submission.winner_user_id, submission.updated_at)
        for submission in done.visible_submissions
    ] == ([(world.ann.id, later)] if action == "edit" else [])


def test_confirming_the_entry_as_seen_confirms_it_with_the_confirmers_deck(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    run(_seed(world, *_with_decks(world)))
    entered = run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            season_deck_id=world.ann_deck.id,
            now=DURING_WEEK_ONE,
        )
    )
    version = entered.visible_submissions[0].updated_at
    # The entering player can't confirm their own entry.
    with pytest.raises(result_services.ResultForbiddenError):
        run(
            _act(
                result_services.confirm_match_result,
                **_player(world, world.ann),
                entry_version=version,
            )
        )

    confirmed_at = datetime(2026, 6, 3, 16, 0, tzinfo=UTC)
    confirmed = run(
        _act(
            result_services.confirm_match_result,
            **_player(world, world.bea),
            entry_version=version,
            season_deck_id=world.bea_deck.id,
            request_id="confirm-1",
            now=confirmed_at,
        )
    )
    result = confirmed.result
    assert result.status is SeasonMatchResultStatus.CONFIRMED
    assert (result.winner_user_id, result.player_one_game_wins, result.player_two_game_wins) == (
        world.ann.id,
        2,
        1,
    )
    assert (result.resolution_source, result.resolved_by_user_id) == ("player_confirm", None)
    entry, confirmation = confirmed.all_submissions
    assert (confirmation.kind, confirmation.user_id, confirmation.season_deck_id) == (
        SeasonResultSubmissionKind.CONFIRM,
        world.bea.id,
        world.bea_deck.id,
    )
    assert (confirmation.winner_user_id, confirmation.player_one_game_wins) == (world.ann.id, 2)
    assert run(_snapshot_deck_ids(confirmation.id)) == [world.bea_deck.id]

    # Today's confirmation: Ann and the commissioner hear it; the standings count it. Ann's
    # entry already opened both players' Week 1 Weekly Add (#527), so the confirmation doesn't.
    notices = [
        n for n in run(_notifications(world.season.id)) if n.title == "Match result confirmed"
    ]
    assert {(notice.user_id, notice.type) for notice in notices} == {
        (world.ann.id, NotificationType.MATCH_RESULT),
        (world.commissioner.id, NotificationType.MATCH_RESULT),
    }
    assert next(n.body for n in notices if n.user_id == world.ann.id) == (
        "The result of your Week 1 match vs Bea is confirmed: Ann won 2-1."
    )
    assert [(audit.action, audit.actor_user_id) for audit in run(_audits(world.matches[0].id))] == [
        ("match.result_submit", world.ann.id),
        ("match.result_confirm", world.bea.id),
    ]
    standings = run(
        _act(
            result_services.get_regular_season_standings,
            season_id=world.season.id,
            actor_user_id=world.cal.id,
            actor_global_roles=(),
        )
    )
    assert {row.user.id: row.match_record for row in standings}[world.ann.id] == "1-0"

    # Once confirmed, every member sees both decks.
    seen_by_cal = run(_act(result_services.get_match_result_context, **_player(world, world.cal)))
    assert set(seen_by_cal.submitted_deck_cards) == {entry.id, confirmation.id}


@pytest.mark.parametrize(
    ("note", "with_deck"),
    [(None, False), ("He conceded game three.", True)],
)
def test_a_dispute_records_the_other_side_and_the_commissioner_picks_the_entry(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    note: str | None,
    with_deck: bool,
) -> None:
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    run(_seed(world, *_with_decks(world)))
    entered = run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            season_deck_id=world.ann_deck.id,
            now=DURING_WEEK_ONE,
        )
    )
    entry = entered.visible_submissions[0]
    with pytest.raises(result_services.ResultConflictError):
        run(
            _act(
                result_services.dispute_match_result,
                **_player(world, world.bea),
                entry_version=datetime(2026, 6, 1, tzinfo=UTC),
            )
        )

    disputed = run(
        _act(
            result_services.dispute_match_result,
            **_player(world, world.bea),
            entry_version=entry.updated_at,
            note=note,
            season_deck_id=world.bea_deck.id if with_deck else None,
            now=datetime(2026, 6, 3, 16, 0, tzinfo=UTC),
        )
    )
    assert disputed.result.status is SeasonMatchResultStatus.DISPUTED
    dispute = disputed.all_submissions[1]
    assert (dispute.kind, dispute.user_id, dispute.note) == (
        SeasonResultSubmissionKind.DISPUTE,
        world.bea.id,
        note,
    )
    assert (dispute.winner_user_id, dispute.player_one_game_wins) == (None, None)
    assert run(_snapshot_deck_ids(dispute.id)) == ([world.bea_deck.id] if with_deck else [])

    notices = run(_notifications(world.season.id))
    assert {
        (notice.user_id, notice.type)
        for notice in notices
        if notice.title == "Match result dispute"
    } == {
        (world.ann.id, NotificationType.MATCH_DISPUTE),
        (world.commissioner.id, NotificationType.MATCH_DISPUTE),
    }
    assert [(audit.action, audit.actor_user_id) for audit in run(_audits(world.matches[0].id))] == [
        ("match.result_submit", world.ann.id),
        ("dispute.create", world.bea.id),
    ]
    # Bea sees her own deck only; the commissioner sees both.
    seen_by_bea = run(_act(result_services.get_match_result_context, **_player(world, world.bea)))
    assert set(seen_by_bea.submitted_deck_cards) == {dispute.id}
    commissioner = _player(world, world.commissioner)
    # Both decks show to the season's commissioner holding matches.write (#902).
    seen_by_commissioner = run(
        _act(
            result_services.get_match_result_context,
            **commissioner,
            actor_permissions=("matches.write",),
        )
    )
    assert set(seen_by_commissioner.submitted_deck_cards) == {entry.id, dispute.id}
    bea_deck_id = world.bea_deck.id if with_deck else None

    def decks(context: Any) -> dict[UUID, tuple[UUID | None, bool]]:
        return {
            submission.id: (submission.season_deck_id, submission.has_deck)
            for submission in MatchResultResponse.from_context(context).submissions
        }

    # In a dispute neither player sees the other's deck id, only whether they chose a deck
    # (AID-400); the commissioner sees both.
    assert decks(seen_by_bea) == {entry.id: (None, True), dispute.id: (bea_deck_id, with_deck)}
    seen_by_ann = run(_act(result_services.get_match_result_context, **_player(world, world.ann)))
    assert decks(seen_by_ann) == {
        entry.id: (world.ann_deck.id, True),
        dispute.id: (None, with_deck),
    }
    assert decks(seen_by_commissioner) == {
        entry.id: (world.ann_deck.id, True),
        dispute.id: (bea_deck_id, with_deck),
    }

    # The dispute row has no score, so it is never the result to pick.
    with pytest.raises(result_services.ResultValidationError) as no_score:
        run(_act(result_services.resolve_match_result, **commissioner, submission_id=dispute.id))
    assert no_score.value.blockers == ("dispute_has_no_score",)
    settled = run(
        _act(result_services.resolve_match_result, **commissioner, submission_id=entry.id)
    )
    assert (settled.result.status, settled.result.resolution_source) == (
        SeasonMatchResultStatus.CONFIRMED,
        "submission_chosen",
    )
    assert settled.result.winner_user_id == world.ann.id

    # Settled, both decks show to every member and count in each player's deck stats.
    seen_by_cal = run(_act(result_services.get_match_result_context, **_player(world, world.cal)))
    assert set(seen_by_cal.submitted_deck_cards) == {entry.id, dispute.id}

    async def bea_deck_matches() -> int:
        async with db_session.get_sessionmaker()() as db:
            matches = await deck_services._load_season_deck_matches(
                db, user_id=world.bea.id, deck_ids=[world.bea_deck.id]
            )
            return len(matches.get(world.bea_deck.id, []))

    assert run(bea_deck_matches()) == (1 if with_deck else 0)


def test_an_unanswered_entry_confirms_itself_once_at_its_deadline(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world(match_count=5)
    run(_seed(world))
    due, late, answered, disputed, raced = world.matches
    for match, entered_at in (
        (due, DURING_WEEK_ONE),
        (late, datetime(2026, 6, 9, 12, 0, tzinfo=UTC)),
        (answered, DURING_WEEK_ONE),
        (disputed, DURING_WEEK_ONE),
        (raced, DURING_WEEK_ONE),
    ):
        run(
            _act(
                result_services.submit_match_result,
                **_player(world, world.ann, match),
                score=_ann_wins(world),
                now=entered_at,
            )
        )
    for match, action in (
        (answered, result_services.confirm_match_result),
        (disputed, result_services.dispute_match_result),
    ):
        run(
            _act(
                action,
                **_player(world, world.bea, match),
                entry_version=DURING_WEEK_ONE,
                now=datetime(2026, 6, 3, 16, 0, tzinfo=UTC),
            )
        )

    def statuses() -> dict[UUID, SeasonMatchResultStatus]:
        return {match.id: run(_stored_result(match.id)).status for match in world.matches}

    def auto_confirm_audits(match: SeasonMatch) -> list[AuditLog]:
        return [
            audit for audit in run(_audits(match.id)) if audit.action == "match.result_auto_confirm"
        ]

    pending = SeasonMatchResultStatus.PENDING
    confirmed = SeasonMatchResultStatus.CONFIRMED
    run(_act(result_services.auto_confirm_due_results, now=WEEK_ONE_ENDS - timedelta(seconds=1)))
    assert statuses()[due.id] is pending

    # A second session holds the raced result: the pass skips it rather than wait.
    async def pass_while_held() -> None:
        async with db_session.get_sessionmaker()() as holder:
            await holder.execute(
                select(SeasonMatchResult)
                .where(SeasonMatchResult.match_id == raced.id)
                .with_for_update()
            )
            await _act(result_services.auto_confirm_due_results, now=WEEK_ONE_ENDS)
            await holder.rollback()

    run(pass_while_held())
    assert statuses() == {
        due.id: confirmed,
        late.id: pending,
        answered.id: confirmed,
        disputed.id: SeasonMatchResultStatus.DISPUTED,
        raced.id: pending,
    }
    stored_due = run(_stored_result(due.id))
    assert (stored_due.resolution_source, stored_due.resolved_by_user_id) == (
        "deadline_confirm",
        None,
    )
    assert (stored_due.winner_user_id, stored_due.player_one_game_wins) == (world.ann.id, 2)
    [audit] = auto_confirm_audits(due)
    assert audit.actor_user_id is None
    assert audit.metadata_json == {
        "match_id": str(due.id),
        "attempt_number": 1,
        "reason": "deadline",
    }
    assert auto_confirm_audits(answered) == []
    # Both players and the commissioner hear that it confirmed automatically.
    notices = [
        notice
        for notice in run(_notifications(world.season.id))
        if notice.title == "Match result confirmed" and notice.resource_id == due.id
    ]
    assert {notice.user_id for notice in notices} == {
        world.ann.id,
        world.bea.id,
        world.commissioner.id,
    }
    # The entry opened the Weekly Adds already (#527).
    assert next(n.body for n in notices if n.user_id == world.bea.id) == (
        "The result of your Week 1 match vs Ann confirmed automatically: Ann won 2-1."
    )

    # Two passes at once confirm the raced entry once.
    async def two_passes() -> None:
        await asyncio.gather(
            _act(result_services.auto_confirm_due_results, now=WEEK_ONE_ENDS),
            _act(result_services.auto_confirm_due_results, now=WEEK_ONE_ENDS),
        )

    run(two_passes())
    assert statuses()[raced.id] is confirmed
    assert len(auto_confirm_audits(raced)) == 1
    assert len(auto_confirm_audits(due)) == 1

    # The late entry, edited, waits 48 hours from the edit, not from the entry.
    edited_at = datetime(2026, 6, 10, 12, 0, tzinfo=UTC)
    run(
        _act(
            result_services.edit_match_result,
            **_player(world, world.ann, late),
            entry_version=datetime(2026, 6, 9, 12, 0, tzinfo=UTC),
            score=_bea_wins(world),
            now=edited_at,
        )
    )
    run(_act(result_services.auto_confirm_due_results, now=datetime(2026, 6, 11, 13, tzinfo=UTC)))
    assert statuses()[late.id] is pending
    run(_act(result_services.auto_confirm_due_results, now=edited_at + timedelta(hours=48)))
    stored_late = run(_stored_result(late.id))
    assert (stored_late.status, stored_late.winner_user_id) == (confirmed, world.bea.id)


def test_a_dispute_after_the_deadline_finds_the_entry_confirmed_and_the_pass_leaves_it(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Between the deadline and the next pass, a Dispute confirms the entry as the pass would
    # (#638); the pass then finds nothing left to confirm.
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    run(_seed(world))
    match = world.matches[0]
    run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            now=DURING_WEEK_ONE,
        )
    )
    late = WEEK_ONE_ENDS + timedelta(minutes=4)

    answered = run(
        _act(
            result_services.dispute_match_result,
            **_player(world, world.bea),
            entry_version=DURING_WEEK_ONE,
            note="Too late to count.",
            now=late,
        )
    )

    def stored() -> tuple[object, ...]:
        result = run(_stored_result(match.id))
        return (
            result.status,
            result.resolution_source,
            result.resolved_by_user_id,
            result.resolved_at,
            result.winner_user_id,
            run(_stored_kinds(match.id)),
            [audit.action for audit in run(_audits(match.id))],
            Counter(notice.title for notice in run(_notifications(world.season.id))),
        )

    assert answered.result.status is SeasonMatchResultStatus.CONFIRMED
    after_the_dispute = stored()
    # Only Ann's entry is stored: no dispute and no deck. All three hear it confirmed itself.
    assert after_the_dispute == (
        SeasonMatchResultStatus.CONFIRMED,
        "deadline_confirm",
        None,
        late,
        world.ann.id,
        [(SeasonResultSubmissionKind.ENTRY, world.ann.id)],
        ["match.result_submit", "match.result_auto_confirm"],
        Counter({"Match result entered": 2, "Match result confirmed": 3}),
    )

    run(_act(result_services.auto_confirm_due_results, now=late + timedelta(minutes=1)))
    assert stored() == after_the_dispute


def test_the_auto_confirm_pass_follows_the_sandbox_clock(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del postgres_engine
    run = integration_loop.run_until_complete
    # A week that starts today, so its entry isn't due by the real clock.
    world = _world()
    world.week_one.round_start_date = real_utc_now().astimezone(ZoneInfo(BUSINESS_TIMEZONE)).date()
    run(_seed(world))
    run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            now=real_utc_now(),
        )
    )
    monkeypatch.setattr(result_auto_confirm_job, "sandbox_is_enabled", lambda _settings: True)

    run(result_auto_confirm_job.run_result_auto_confirm_pass())
    assert run(_stored_result(world.matches[0].id)).status is SeasonMatchResultStatus.PENDING

    run(
        _act(sandbox_services.set_clock_offset, advance_days=8, actor_user_id=None, request_id=None)
    )
    try:
        run(result_auto_confirm_job.run_result_auto_confirm_pass())
    finally:
        run(_act(sandbox_services.set_clock_offset, actor_user_id=None, request_id=None))
    stored = run(_stored_result(world.matches[0].id))
    assert (stored.status, stored.resolution_source) == (
        SeasonMatchResultStatus.CONFIRMED,
        "deadline_confirm",
    )
    # The confirmation is stamped with the sandbox's time, not the real one.
    assert cast(datetime, stored.resolved_at) > real_utc_now() + timedelta(days=7)


async def _archive(season_id: UUID) -> None:
    """Leaves the season as archiving does; archive_season itself is tested with the lifecycle."""
    archived_at = datetime(2026, 9, 20, 12, 0, tzinfo=UTC)
    async with db_session.get_sessionmaker().begin() as session:
        await session.execute(
            update(Season)
            .where(Season.id == season_id)
            .values(
                status=SeasonStatus.ARCHIVED,
                archived_at=archived_at,
                regular_season_finalized_at=archived_at,
            )
        )


def _on_a_bracket(world: SimpleNamespace) -> list[list[Any]]:
    """Row groups for _seed that put the world's first match on a playoff bracket, as every
    playoff match is: its result writes refuse a match no bracket row points at (#540)."""
    bracket = SeasonPlayoffBracket(
        id=uuid4(),
        season_id=world.season.id,
        schedule_id=world.schedule.id,
        status=SeasonPlayoffBracketStatus.PUBLISHED,
        size=4,
        generated_at=DURING_WEEK_ONE,
        generated_by_user_id=world.commissioner.id,
    )
    slot = SeasonPlayoffMatch(
        id=uuid4(),
        bracket_id=bracket.id,
        schedule_id=world.schedule.id,
        round_number=1,
        match_number=1,
        label="Final",
        bracket_stage="championship",
        match_id=world.matches[0].id,
    )
    return [[bracket], [slot]]


@pytest.mark.parametrize("kind", [SeasonScheduleKind.REGULAR_SEASON, SeasonScheduleKind.PLAYOFF])
def test_an_archived_seasons_unanswered_entry_never_confirms(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    caplog: pytest.LogCaptureFixture,
    kind: SeasonScheduleKind,
) -> None:
    # An archived season is frozen (#533): the pass leaves its entries out, so it neither
    # confirms an unanswered playoff final (moving the bracket) nor retries a regular-season
    # entry every 5 minutes. Another season's due entry still confirms.
    del postgres_engine
    run = integration_loop.run_until_complete
    archived, active = _world(), _world()
    archived.schedule.kind = kind
    for world in (archived, active):
        is_playoff = world.schedule.kind is SeasonScheduleKind.PLAYOFF
        run(_seed(world, *(_on_a_bracket(world) if is_playoff else [])))
        run(
            _act(
                result_services.submit_match_result,
                **_player(world, world.ann),
                score=_ann_wins(world),
                now=DURING_WEEK_ONE,
            )
        )
    run(_archive(archived.season.id))

    with caplog.at_level("INFO", logger=result_services.__name__):
        run(_act(result_services.auto_confirm_due_results, now=WEEK_ONE_ENDS))

    frozen, confirmed = archived.matches[0], active.matches[0]
    assert run(_stored_result(frozen.id)).status is SeasonMatchResultStatus.PENDING
    assert [audit.action for audit in run(_audits(frozen.id))] == ["match.result_submit"]
    assert str(frozen.id) not in caplog.text
    assert run(_stored_result(confirmed.id)).status is SeasonMatchResultStatus.CONFIRMED


def test_a_database_error_on_one_entry_skips_only_that_entry(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # #547: a database error halfway through one confirmation rolls back that entry only. The
    # pass goes on in the same session, and the next entry, in the same season, confirms.
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world(match_count=2)
    run(_seed(world))
    for match in world.matches:
        run(
            _act(
                result_services.submit_match_result,
                **_player(world, world.ann, match),
                score=_ann_wins(world),
                now=DURING_WEEK_ONE,
            )
        )
    # The pass takes entries in match id order, so the failing one comes first.
    failing, later = sorted(world.matches, key=lambda match: match.id)
    write_audit = result_services._write_result_audit

    async def audit_or_fail(db: Any, **kwargs: Any) -> Any:
        if kwargs["match"].id == failing.id:
            # After the result's change is flushed.
            await db.execute(text("SELECT 1 / 0"))
        return await write_audit(db, **kwargs)

    monkeypatch.setattr(result_services, "_write_result_audit", audit_or_fail)
    with caplog.at_level("INFO", logger=result_services.__name__):
        run(_act(result_services.auto_confirm_due_results, now=WEEK_ONE_ENDS))

    stored_failing = run(_stored_result(failing.id))
    assert (stored_failing.status, stored_failing.resolved_at) == (
        SeasonMatchResultStatus.PENDING,
        None,
    )
    assert [audit.action for audit in run(_audits(failing.id))] == ["match.result_submit"]
    assert run(_stored_result(later.id)).status is SeasonMatchResultStatus.CONFIRMED
    assert f"Auto-confirm failed for match {failing.id}: " in caplog.text
    assert "division by zero" not in caplog.text


def test_a_catch_up_regular_season_result_is_entered_and_confirmed_silently(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    world.season.catch_up = True
    run(_seed(world))
    entered = run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            now=DURING_WEEK_ONE,
        )
    )
    assert entered.auto_confirm_at == WEEK_ONE_ENDS
    confirmed = run(
        _act(
            result_services.confirm_match_result,
            **_player(world, world.bea),
            entry_version=entered.visible_submissions[0].updated_at,
            now=DURING_WEEK_ONE,
        )
    )
    assert confirmed.result.status is SeasonMatchResultStatus.CONFIRMED
    assert run(_notifications(world.season.id)) == []


def test_the_schedule_shows_an_entered_result_as_awaiting_confirmation(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world(match_count=2)
    run(_seed(world))
    entered, untouched = world.matches

    def summaries() -> dict[UUID, tuple[str, str, UUID | None, int | None]]:
        schedule = run(
            _act(
                schedule_services.get_schedule,
                season_id=world.season.id,
                actor_user_id=world.cal.id,
                actor_global_roles=(),
            )
        )
        return {
            row.match.id: (
                row.result_summary.status,
                row.result_summary.display_text,
                row.result_summary.winner_user_id,
                row.result_summary.player_one_game_wins,
            )
            for row in schedule.matches
            if row.result_summary is not None
        }

    run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann, entered),
            score=_ann_wins(world),
            now=DURING_WEEK_ONE,
        )
    )
    # Every member sees that a result waits for confirmation, but not the score.
    assert summaries() == {
        entered.id: ("entered", "Awaiting confirmation", None, None),
        untouched.id: ("tbd", "TBD", None, None),
    }

    run(
        _act(
            result_services.withdraw_match_result,
            **_player(world, world.ann, entered),
            entry_version=DURING_WEEK_ONE,
            now=DURING_WEEK_ONE,
        )
    )
    assert summaries()[entered.id] == ("tbd", "TBD", None, None)


# Competing writes (#498): every result write locks the season, match and result rows first, so
# a write that starts while another holds them waits, then reads what the other committed.


def _hold_the_next_write(
    monkeypatch: pytest.MonkeyPatch, match: SeasonMatch
) -> tuple[asyncio.Event, asyncio.Event]:
    """Pauses the next write of this match's result at its audit row, with its change flushed
    and its row locks held, until the returned release event is set. Returns (reached, release).
    Only this match: the deadline pass also confirms other tests' due entries."""
    reached, release = asyncio.Event(), asyncio.Event()
    write_audit = result_services._write_result_audit

    async def held(*args: Any, **kwargs: Any) -> Any:
        if kwargs["match"].id == match.id and not reached.is_set():
            reached.set()
            await release.wait()
        return await write_audit(*args, **kwargs)

    monkeypatch.setattr(result_services, "_write_result_audit", held)
    return reached, release


def _count_playoff_advances(monkeypatch: pytest.MonkeyPatch) -> list[UUID]:
    """The matches each confirmation took to the playoff advancement step."""
    advanced: list[UUID] = []
    advance = result_services._advance_playoff_if_needed

    async def counted(db: Any, **kwargs: Any) -> Any:
        advanced.append(kwargs["match"].id)
        return await advance(db, **kwargs)

    monkeypatch.setattr(result_services, "_advance_playoff_if_needed", counted)
    return advanced


async def _waiting_on_a_lock_or_done(task: asyncio.Task[Any]) -> None:
    async with db_session.get_sessionmaker()() as observer:
        for _ in range(200):
            if task.done():
                return
            waiting = await observer.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() AND wait_event_type = 'Lock'"
                )
            )
            # A new transaction is needed for a fresh view of pg_stat_activity.
            await observer.rollback()
            if waiting:
                return
            await asyncio.sleep(0.05)
    pytest.fail("The second write neither waited on a row lock nor finished.")


_HOLD_TIMEOUT = 30.0


async def _race(
    first: Coroutine[Any, Any, Any],
    second: Coroutine[Any, Any, Any],
    held: tuple[asyncio.Event, asyncio.Event],
) -> tuple[Any, Any]:
    """Runs `first` until it holds its row locks, starts `second`, and lets `first` commit once
    `second` waits on them. Returns each outcome: its value, or the error that refused it."""
    reached, release = held
    tasks = [asyncio.create_task(first)]
    try:
        await asyncio.wait_for(reached.wait(), timeout=_HOLD_TIMEOUT)
        tasks.append(asyncio.create_task(second))
        await _waiting_on_a_lock_or_done(tasks[1])
    except BaseException:
        # Ends both writes before the error leaves, so no task, session or lock outlives the
        # race on the module's shared loop.
        release.set()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if len(tasks) == 1:
            second.close()
        raise
    release.set()
    first_outcome, second_outcome = await asyncio.gather(*tasks, return_exceptions=True)
    return first_outcome, second_outcome


async def _stored_kinds(match_id: UUID) -> list[tuple[SeasonResultSubmissionKind, UUID]]:
    async with db_session.get_sessionmaker()() as db:
        rows = await db.execute(
            select(SeasonResultSubmission.kind, SeasonResultSubmission.user_id)
            .where(SeasonResultSubmission.match_id == match_id)
            .order_by(SeasonResultSubmission.submitted_at)
        )
        return [(kind, user_id) for kind, user_id in rows.all()]


async def _stuck_write() -> None:
    """A write that opens its session and never reaches the hold."""
    async with db_session.get_sessionmaker()() as db:
        await db.execute(text("SELECT 1"))
        await asyncio.Event().wait()


@pytest.mark.parametrize("failure", ["hold_timeout", "lock_observer"])
def test_a_failed_race_leaves_no_write_or_session_behind(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    failure: str,
) -> None:
    # The loop is shared by the whole module, so a write a failed race left behind would run
    # into later tests and hide this failure.
    run = integration_loop.run_until_complete
    world = _world()
    run(_seed(world))
    held = _hold_the_next_write(monkeypatch, world.matches[0])
    second = _act(
        result_services.submit_match_result,
        **_player(world, world.bea),
        score=_bea_wins(world),
        now=DURING_WEEK_ONE,
    )
    this_module = sys.modules[__name__]
    first: Coroutine[Any, Any, Any]
    injected: type[Exception]
    if failure == "hold_timeout":
        monkeypatch.setattr(this_module, "_HOLD_TIMEOUT", 0.5)
        first, injected = _stuck_write(), TimeoutError
    else:
        observe = _waiting_on_a_lock_or_done

        async def observe_then_fail(task: asyncio.Task[Any]) -> None:
            await observe(task)
            raise RuntimeError("injected lock-observer failure")

        monkeypatch.setattr(this_module, "_waiting_on_a_lock_or_done", observe_then_fail)
        first = _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            now=DURING_WEEK_ONE,
        )
        injected = RuntimeError

    with pytest.raises(injected):
        run(_race(first, second, held))

    assert asyncio.all_tasks(integration_loop) == set()
    assert inspect.getcoroutinestate(second) == inspect.CORO_CLOSED
    pool = postgres_engine.pool
    assert isinstance(pool, QueuePool)
    assert pool.checkedout() == 0


@pytest.mark.parametrize("after_a_withdraw", [False, True], ids=["first_entry", "after_withdraw"])
def test_two_players_entering_the_result_at_once_store_one_entry(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    after_a_withdraw: bool,
) -> None:
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    run(_seed(world))
    match = world.matches[0]
    earlier_audits: list[str] = []
    earlier_notices: dict[str, int] = {}
    if after_a_withdraw:
        # The result row exists now, so only the row locks keep a second entry out.
        run(
            _act(
                result_services.submit_match_result,
                **_player(world, world.ann),
                score=_ann_wins(world),
                now=DURING_WEEK_ONE,
            )
        )
        run(
            _act(
                result_services.withdraw_match_result,
                **_player(world, world.ann),
                entry_version=DURING_WEEK_ONE,
                now=DURING_WEEK_ONE,
            )
        )
        earlier_audits = ["match.result_submit", "match.result_withdraw"]
        # Each entry opens both players' Week 1 Weekly Add (#527), so both hear about it.
        earlier_notices = {"Match result entered": 2, "Match result withdrawn": 1}

    ann_entry, bea_entry = run(
        _race(
            _act(
                result_services.submit_match_result,
                **_player(world, world.ann),
                score=_ann_wins(world),
                now=DURING_WEEK_ONE,
            ),
            _act(
                result_services.submit_match_result,
                **_player(world, world.bea),
                score=_bea_wins(world),
                now=DURING_WEEK_ONE,
            ),
            _hold_the_next_write(monkeypatch, match),
        )
    )

    assert not isinstance(ann_entry, BaseException)
    assert isinstance(bea_entry, result_services.ResultConflictError)
    assert (bea_entry.status_code, bea_entry.code) == (409, "result_already_entered")
    assert run(_stored_kinds(match.id)) == [(SeasonResultSubmissionKind.ENTRY, world.ann.id)]
    assert [audit.action for audit in run(_audits(match.id))] == [
        *earlier_audits,
        "match.result_submit",
    ]
    notices = Counter(notice.title for notice in run(_notifications(world.season.id)))
    assert notices == Counter(earlier_notices) + Counter({"Match result entered": 2})


def _rival_write(world: SimpleNamespace, rival: str) -> Coroutine[Any, Any, Any]:
    """The write that competes with Bea's Confirm: Ann's edit or withdrawal, Bea's Dispute in
    another tab, or the deadline pass."""
    if rival == "edit":
        return _act(
            result_services.edit_match_result,
            **_player(world, world.ann),
            entry_version=DURING_WEEK_ONE,
            score=_bea_wins(world),
            now=JUST_BEFORE_WEEK_ONE_ENDS,
        )
    if rival == "withdraw":
        return _act(
            result_services.withdraw_match_result,
            **_player(world, world.ann),
            entry_version=DURING_WEEK_ONE,
            now=JUST_BEFORE_WEEK_ONE_ENDS,
        )
    if rival == "dispute":
        return _act(
            result_services.dispute_match_result,
            **_player(world, world.bea),
            entry_version=DURING_WEEK_ONE,
            now=JUST_BEFORE_WEEK_ONE_ENDS,
        )
    return _act(result_services.auto_confirm_due_results, now=WEEK_ONE_ENDS)


_ENTRY = SeasonResultSubmissionKind.ENTRY
# What the winning write leaves: the result's status, the stored submissions, its audit action
# and its notifications by title.
_CONFIRM_OUTCOME = (
    SeasonMatchResultStatus.CONFIRMED,
    [_ENTRY, SeasonResultSubmissionKind.CONFIRM],
    "match.result_confirm",
    {"Match result confirmed": 2},
)
_RIVAL_OUTCOMES = {
    "edit": (
        SeasonMatchResultStatus.PENDING,
        [_ENTRY],
        "match.result_edit",
        {"Match result edited": 1},
    ),
    "withdraw": (
        SeasonMatchResultStatus.PENDING,
        [],
        "match.result_withdraw",
        {"Match result withdrawn": 1},
    ),
    "dispute": (
        SeasonMatchResultStatus.DISPUTED,
        [_ENTRY, SeasonResultSubmissionKind.DISPUTE],
        "dispute.create",
        {"Match result dispute": 2},
    ),
    "auto_confirm": (
        SeasonMatchResultStatus.CONFIRMED,
        [_ENTRY],
        "match.result_auto_confirm",
        {"Match result confirmed": 3},
    ),
}


def _assert_one_outcome(
    run: Callable[[Coroutine[Any, Any, Any]], Any],
    world: SimpleNamespace,
    advanced: list[UUID],
    outcome: tuple[SeasonMatchResultStatus, list[SeasonResultSubmissionKind], str, dict[str, int]],
) -> None:
    """Ann's entry on the world's match plus only the winning write's change."""
    match = world.matches[0]
    status, kinds, audit_action, notices = outcome
    assert run(_stored_result(match.id)).status is status
    assert [kind for kind, _user_id in run(_stored_kinds(match.id))] == kinds
    assert [audit.action for audit in run(_audits(match.id))] == [
        "match.result_submit",
        audit_action,
    ]
    # Ann's entry told both players (#527).
    assert Counter(notice.title for notice in run(_notifications(world.season.id))) == Counter(
        {"Match result entered": 2, **notices}
    )
    # Only a confirmation reaches the playoff advancement step, and only once. The deadline pass
    # also confirms other tests' due entries, so count this match only.
    assert advanced.count(match.id) == (1 if status is SeasonMatchResultStatus.CONFIRMED else 0)


@pytest.mark.parametrize("rival_first", [False, True], ids=["confirm_first", "rival_first"])
@pytest.mark.parametrize("rival", sorted(_RIVAL_OUTCOMES))
def test_a_confirmation_and_a_competing_write_end_in_one_outcome(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    rival: str,
    rival_first: bool,
) -> None:
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    run(_seed(world))
    match = world.matches[0]
    run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            now=DURING_WEEK_ONE,
        )
    )
    advanced = _count_playoff_advances(monkeypatch)
    confirm = _act(
        result_services.confirm_match_result,
        **_player(world, world.bea),
        entry_version=DURING_WEEK_ONE,
        now=JUST_BEFORE_WEEK_ONE_ENDS,
    )
    held = _hold_the_next_write(monkeypatch, match)

    if rival_first:
        winner, loser = run(_race(_rival_write(world, rival), confirm, held))
    else:
        winner, loser = run(_race(confirm, _rival_write(world, rival), held))

    assert not isinstance(winner, BaseException)
    if rival == "auto_confirm" and not rival_first:
        # The pass skips a result another write holds rather than wait. The checks below show
        # it left this one alone; its count includes other tests' due entries.
        assert not isinstance(loser, BaseException)
    else:
        # The write that waited reads the committed outcome, and the page reloads it.
        assert isinstance(loser, result_services.ResultConflictError)
        assert (loser.status_code, loser.code) == (409, "result_entry_changed")
    _assert_one_outcome(
        run, world, advanced, _RIVAL_OUTCOMES[rival] if rival_first else _CONFIRM_OUTCOME
    )


def test_a_withdrawal_that_waited_for_an_edit_in_another_tab_is_refused(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Both tabs showed the same entry (#811): the withdrawal checks its version only once it
    # holds the locks, so it finds the edit.
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    run(_seed(world))
    run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            now=DURING_WEEK_ONE,
        )
    )
    advanced = _count_playoff_advances(monkeypatch)
    held = _hold_the_next_write(monkeypatch, world.matches[0])

    edited, withdrawn = run(
        _race(_rival_write(world, "edit"), _rival_write(world, "withdraw"), held)
    )

    assert not isinstance(edited, BaseException)
    assert isinstance(withdrawn, result_services.ResultConflictError)
    assert (withdrawn.status_code, withdrawn.code) == (409, "result_entry_changed")
    _assert_one_outcome(run, world, advanced, _RIVAL_OUTCOMES["edit"])


@pytest.mark.parametrize("withdrawal_first", [True, False], ids=["withdraw_first", "pass_first"])
def test_a_withdrawal_and_the_deadline_pass_end_in_one_outcome(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    withdrawal_first: bool,
) -> None:
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    run(_seed(world))
    run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            now=DURING_WEEK_ONE,
        )
    )
    advanced = _count_playoff_advances(monkeypatch)
    withdrawal, deadline_pass = _rival_write(world, "withdraw"), _rival_write(world, "auto_confirm")
    held = _hold_the_next_write(monkeypatch, world.matches[0])

    if withdrawal_first:
        withdrawn, passed = run(_race(withdrawal, deadline_pass, held))
        # The pass skips the result the withdrawal holds; once that commits, a pass finds no
        # entry left to settle. Its count includes other tests' due entries.
        assert not isinstance(passed, BaseException)
        run(_act(result_services.auto_confirm_due_results, now=WEEK_ONE_ENDS))
        assert not isinstance(withdrawn, BaseException)
    else:
        passed, withdrawn = run(_race(deadline_pass, withdrawal, held))
        assert not isinstance(passed, BaseException)
        # The withdrawal waited, then found the entry confirmed.
        assert isinstance(withdrawn, result_services.ResultConflictError)
        assert (withdrawn.status_code, withdrawn.code) == (409, "result_entry_changed")
    _assert_one_outcome(
        run, world, advanced, _RIVAL_OUTCOMES["withdraw" if withdrawal_first else "auto_confirm"]
    )


# Deleting a season deck its results used (#511, D-144).


async def _deck_links(user_id: UUID) -> list[tuple[UUID | None, str | None]]:
    async with db_session.get_sessionmaker()() as db:
        rows = await db.execute(
            select(SeasonResultSubmission.season_deck_id, SeasonResultSubmission.season_deck_name)
            .where(SeasonResultSubmission.user_id == user_id)
            .order_by(SeasonResultSubmission.submitted_at)
        )
        return [(deck_id, name) for deck_id, name in rows.all()]


async def _recorded_deck_ids(user_id: UUID) -> list[UUID | None]:
    async with db_session.get_sessionmaker()() as db:
        rows = await db.execute(
            select(SeasonResultSubmission.recorded_season_deck_id)
            .where(SeasonResultSubmission.user_id == user_id)
            .order_by(SeasonResultSubmission.submitted_at)
        )
        return list(rows.scalars())


def _records(run: Callable[[Any], Any], world: SimpleNamespace) -> dict[UUID, str]:
    standings = run(
        _act(
            result_services.get_regular_season_standings,
            season_id=world.season.id,
            actor_user_id=world.cal.id,
            actor_global_roles=(),
        )
    )
    return {row.user.id: row.match_record for row in standings}


def _enter_and_confirm(run: Callable[[Any], Any], world: SimpleNamespace) -> tuple[Any, Any]:
    """Ann enters both matches with her deck; Bea confirms the first with hers."""
    entries = [
        run(
            _act(
                result_services.submit_match_result,
                **_player(world, world.ann, match),
                score=_ann_wins(world),
                season_deck_id=world.ann_deck.id,
                now=DURING_WEEK_ONE,
            )
        ).visible_submissions[0]
        for match in world.matches
    ]
    confirmed = run(
        _act(
            result_services.confirm_match_result,
            **_player(world, world.bea),
            entry_version=entries[0].updated_at,
            season_deck_id=world.bea_deck.id,
            now=datetime(2026, 6, 3, 16, 0, tzinfo=UTC),
        )
    )
    return entries, confirmed.all_submissions[1]


async def _history(world: SimpleNamespace) -> dict[str, Any]:
    """What Ann's profile and the card pop-up show of her matches; the deck spotlight aside."""
    async with db_session.get_sessionmaker()() as db:
        dashboard = await profile_dashboard.build_profile_dashboard(db, user_id=world.ann.id)
        season = await db.get(Season, world.season.id)
        assert season is not None
        progress = await profile_dashboard.build_season_progress(
            db, user_id=world.ann.id, season=season
        )
        usage = await deck_services.get_season_card_usage(
            db, season_id=world.season.id, actor_user_id=world.ann.id, card_name="Lightning Bolt"
        )
    return {
        "recent_matches": [
            (row.record.match_id, row.deck_name) for row in dashboard.recent_matches
        ],
        "insights": dashboard.insights,
        "season_progress": [(row.match_id, row.deck_name) for row in progress.matches],
        "card_record": usage.record,
    }


async def _spotlight(world: SimpleNamespace) -> dict[str, Any] | None:
    """Ann's profile deck spotlight, as the API shows it."""
    async with db_session.get_sessionmaker()() as db:
        dashboard = await profile_dashboard.build_profile_dashboard(db, user_id=world.ann.id)
    spotlight = dashboard.deck_spotlight
    if spotlight is None:
        return None
    return ProfileDeckSpotlightResponse.from_spotlight(spotlight).model_dump(mode="json")


def _ann_submitted_deck(run: Callable[[Any], Any], world: SimpleNamespace) -> Any:
    """Ann's submitted deck on the confirmed match, as the match page shows it to Cal."""
    context = run(_act(result_services.get_match_result_context, **_player(world, world.cal)))
    submissions = MatchResultResponse.from_context(context).model_dump(mode="json")["submissions"]
    [ann_side] = [side for side in submissions if side["user_id"] == str(world.ann.id)]
    return ann_side["submitted_deck"]


def test_deleting_a_deck_its_results_used_keeps_each_results_stored_deck(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Ann's deck is on a confirmed result and on a submitted one. Deleting it clears both
    # results' links to it; each keeps the name and cards it stored, and no record moves. Her
    # history still shows the confirmed match under the stored name (D-146, AID-412), the match
    # page still shows the deck it stored (D-145), and it can still be her spotlight (AID-413).
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world(match_count=2)
    run(_seed(world, *_with_decks(world)))
    entries, confirmation = _enter_and_confirm(run, world)
    records_before = _records(run, world)
    history_before = run(_history(world))
    confirmed_match = world.matches[0].id
    assert (confirmed_match, "Ann Red") in history_before["recent_matches"]
    assert (confirmed_match, "Ann Red") in history_before["season_progress"]
    assert history_before["card_record"].match_wins == 1
    deck_before = _ann_submitted_deck(run, world)
    assert (deck_before["season_deck_id"], deck_before["current_deck_name"]) == (
        str(world.ann_deck.id),
        "Ann Red",
    )
    assert [card["card_name"] for card in deck_before["cards"]] == ["Lightning Bolt"]
    spotlight_before = run(_spotlight(world))
    assert spotlight_before is not None
    assert (spotlight_before["deck_id"], spotlight_before["name"]) == (
        str(world.ann_deck.id),
        "Ann Red",
    )
    assert spotlight_before["color_identity"] == ["R"]

    run(
        _act(
            deck_services.delete_season_deck,
            season_id=world.season.id,
            actor_user_id=world.ann.id,
            deck_id=world.ann_deck.id,
            request_id="delete-deck-1",
        )
    )

    assert [(audit.action, audit.actor_user_id) for audit in run(_audits(world.ann_deck.id))] == [
        ("deck.delete", world.ann.id)
    ]
    assert run(_deck_links(world.ann.id)) == [(None, "Ann Red"), (None, "Ann Red")]
    for entry in entries:
        assert run(_snapshot_deck_ids(entry.id)) == [None]
    # Bea's deck and its link are untouched.
    assert run(_deck_links(world.bea.id)) == [(world.bea_deck.id, "Bea Blue")]
    assert run(_snapshot_deck_ids(confirmation.id)) == [world.bea_deck.id]

    assert _records(run, world) == records_before
    assert records_before[world.ann.id] == "1-0"
    assert run(_history(world)) == history_before
    # The stored name and cards stay; only the link to the live deck and its name now go.
    assert _ann_submitted_deck(run, world) == {
        **deck_before,
        "season_deck_id": None,
        "current_deck_name": None,
    }
    # Still the most played deck, by its stored name; no live cards are left to sum up.
    assert run(_spotlight(world)) == {
        **spotlight_before,
        "deck_id": None,
        "representative_card": None,
        "color_identity": [],
    }
    ann_decks = run(
        _act(
            deck_services.list_season_decks,
            season_id=world.season.id,
            owner_user_id=world.ann.id,
            actor_user_id=world.ann.id,
        )
    )
    assert ann_decks == []
    [bea_deck] = run(
        _act(
            deck_services.list_season_decks,
            season_id=world.season.id,
            owner_user_id=world.bea.id,
            actor_user_id=world.bea.id,
        )
    )
    assert (bea_deck.stats.match_wins, bea_deck.stats.match_losses) == (0, 1)

    # An edit of the pending entry that names no deck keeps the deck it stored (AID-415).
    run(
        _act(
            result_services.edit_match_result,
            **_player(world, world.ann, world.matches[1]),
            entry_version=entries[1].updated_at,
            score=_ann_wins(world),
            note="Edited.",
            now=datetime(2026, 6, 4, 16, 0, tzinfo=UTC),
        )
    )
    assert run(_snapshot_deck_ids(entries[1].id)) == [None]
    assert run(_deck_links(world.ann.id)) == [(None, "Ann Red"), (None, "Ann Red")]


def test_an_edit_keeps_a_deleted_decks_stored_deck_until_another_deck_is_picked(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # No #511 change loses stored data (D-146, AID-415): an edit that names no deck keeps the
    # name and cards of the entry's deleted deck; picking a live deck replaces them as before.
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    groups = _with_decks(world)
    spare = _season_deck(season_id=world.season.id, user_id=world.ann.id, name="Ann Green")
    groups[1].append(spare)
    groups[2].append(
        SeasonDeckCard(id=uuid4(), season_deck_id=spare.id, card_printing_id=groups[1][0].id)
    )
    run(_seed(world, *groups))
    [entry] = run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            season_deck_id=world.ann_deck.id,
            now=DURING_WEEK_ONE,
        )
    ).visible_submissions
    run(
        _act(
            deck_services.delete_season_deck,
            season_id=world.season.id,
            actor_user_id=world.ann.id,
            deck_id=world.ann_deck.id,
        )
    )

    edited_at = datetime(2026, 6, 3, 16, 0, tzinfo=UTC)
    [kept] = run(
        _act(
            result_services.edit_match_result,
            **_player(world, world.ann),
            entry_version=DURING_WEEK_ONE,
            score=_bea_wins(world),
            note="Bea won.",
            now=edited_at,
        )
    ).visible_submissions
    assert (kept.winner_user_id, kept.note, kept.updated_at) == (
        world.bea.id,
        "Bea won.",
        edited_at,
    )
    assert (kept.season_deck_id, kept.recorded_season_deck_id, kept.season_deck_name) == (
        None,
        world.ann_deck.id,
        "Ann Red",
    )
    assert run(_snapshot_deck_ids(entry.id)) == [None]

    [switched] = run(
        _act(
            result_services.edit_match_result,
            **_player(world, world.ann),
            entry_version=edited_at,
            score=_bea_wins(world),
            season_deck_id=spare.id,
            now=edited_at + timedelta(hours=1),
        )
    ).visible_submissions
    assert (
        switched.season_deck_id,
        switched.recorded_season_deck_id,
        switched.season_deck_name,
    ) == (spare.id, spare.id, "Ann Green")
    assert run(_snapshot_deck_ids(entry.id)) == [spare.id]


_DECK_LINK_REVISION = "20261205_0041"
_BEFORE_DECK_LINK_REVISION = "20261204_0040"
_LINKS_BLOCK_A_DELETE = {
    "season_result_submissions": ("a", False),
    "season_result_submission_deck_cards": ("a", True),
}
_LINKS_CLEAR_ON_DELETE = {
    "season_result_submissions": ("n", False),
    "season_result_submission_deck_cards": ("n", False),
}


async def _deck_link_rules(engine: AsyncEngine) -> dict[str, tuple[str, bool]]:
    """Each result table's link to a season deck: its ON DELETE rule ('a' no action, 'n' set
    null) and whether the column is required."""
    await engine.dispose()
    async with engine.connect() as connection:
        rows = await connection.execute(
            text(
                """
                SELECT link_table.relname, link.confdeltype::text, deck_column.attnotnull
                FROM pg_constraint AS link
                JOIN pg_class AS link_table ON link_table.oid = link.conrelid
                JOIN pg_class AS deck_table ON deck_table.oid = link.confrelid
                JOIN pg_attribute AS deck_column
                  ON deck_column.attrelid = link.conrelid AND deck_column.attnum = ANY (link.conkey)
                WHERE link.contype = 'f'
                  AND deck_table.relname = 'season_decks'
                  AND link_table.relnamespace = current_schema()::regnamespace
                  AND link_table.relname IN (
                      'season_result_submissions', 'season_result_submission_deck_cards'
                  )
                """
            )
        )
        return {table: (rule, required) for table, rule, required in rows.all()}


async def _forget_deleted_decks() -> None:
    # Other tests here delete decks, and the downgrade refuses while their cards or the deck ids
    # their results recorded remain.
    async with db_session.get_sessionmaker().begin() as session:
        await session.execute(
            text("DELETE FROM season_result_submission_deck_cards WHERE season_deck_id IS NULL")
        )
        await session.execute(
            text(
                "UPDATE season_result_submissions SET recorded_season_deck_id = NULL "
                "WHERE season_deck_id IS NULL"
            )
        )


def test_the_deck_link_migration_clears_links_on_delete_and_its_downgrade_keeps_every_snapshot(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # On a database with results, the upgrade lets a deck go: each result's link to it turns
    # null, and the deck id each result recorded, filled in from its link, stays (D-149). With
    # no deleted deck's cards the downgrade restores the old links; once a snapshot card has
    # lost its deck, it refuses rather than lose that card (D-146).
    run = integration_loop.run_until_complete
    world = _world(match_count=2)
    run(_seed(world, *_with_decks(world)))
    entries, confirmation = _enter_and_confirm(run, world)
    run(_forget_deleted_decks())
    run(postgres_engine.dispose())
    downgraded = _run_alembic("downgrade", _BEFORE_DECK_LINK_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        assert run(_deck_link_rules(postgres_engine)) == _LINKS_BLOCK_A_DELETE
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert run(_deck_link_rules(postgres_engine)) == _LINKS_CLEAR_ON_DELETE
    # The downgrade dropped the recorded ids; the upgrade fills them in from each link.
    assert run(_recorded_deck_ids(world.ann.id)) == [world.ann_deck.id, world.ann_deck.id]
    assert run(_recorded_deck_ids(world.bea.id)) == [world.bea_deck.id]

    run(
        _act(
            deck_services.delete_season_deck,
            season_id=world.season.id,
            actor_user_id=world.ann.id,
            deck_id=world.ann_deck.id,
        )
    )
    assert run(_deck_links(world.ann.id)) == [(None, "Ann Red"), (None, "Ann Red")]
    # The delete clears the link only, never the recorded id.
    assert run(_recorded_deck_ids(world.ann.id)) == [world.ann_deck.id, world.ann_deck.id]

    refused = _run_alembic("downgrade", _BEFORE_DECK_LINK_REVISION)
    try:
        assert refused.returncode != 0
        assert "Restore a database backup taken before 20261205_0041" in refused.stderr
        # Nothing changed: the revision, the links and every snapshot card are as they were.
        assert _alembic_head() in _run_alembic("current").stdout
        assert run(_deck_link_rules(postgres_engine)) == _LINKS_CLEAR_ON_DELETE
        for entry in entries:
            assert run(_snapshot_deck_ids(entry.id)) == [None]
        assert run(_deck_links(world.ann.id)) == [(None, "Ann Red"), (None, "Ann Red")]
        assert run(_snapshot_deck_ids(confirmation.id)) == [world.bea_deck.id]
    finally:
        rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr


def test_the_deck_link_downgrade_refuses_while_a_deleted_decks_result_remains(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # An empty deck leaves no snapshot card, yet its result recorded the deck's id. With the deck
    # deleted, dropping that id would lose it, so the downgrade refuses (D-146, AID-423).
    run = integration_loop.run_until_complete
    world = _world()
    groups = _with_decks(world)
    empty = _season_deck(season_id=world.season.id, user_id=world.ann.id, name="Ann Empty")
    groups[1].append(empty)
    run(_seed(world, *groups))
    [entry] = run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            season_deck_id=empty.id,
            now=DURING_WEEK_ONE,
        )
    ).visible_submissions
    run(_forget_deleted_decks())
    run(
        _act(
            deck_services.delete_season_deck,
            season_id=world.season.id,
            actor_user_id=world.ann.id,
            deck_id=empty.id,
        )
    )
    assert run(_snapshot_deck_ids(entry.id)) == []
    run(postgres_engine.dispose())

    refused = _run_alembic("downgrade", _BEFORE_DECK_LINK_REVISION)
    try:
        assert refused.returncode != 0
        assert "Restore a database backup taken before 20261205_0041" in refused.stderr
        # Nothing changed: the revision, the link and the recorded id are as they were.
        assert _alembic_head() in _run_alembic("current").stdout
        assert run(_deck_links(world.ann.id)) == [(None, "Ann Empty")]
        assert run(_recorded_deck_ids(world.ann.id)) == [empty.id]
    finally:
        rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr


def test_the_deck_link_downgrade_waits_for_a_deck_delete_then_refuses(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # A deck delete still open when the downgrade starts. Had the guard run before the downgrade
    # locked the deck and result tables, it would miss the delete and, once the delete committed,
    # drop the deck id the result recorded (#526, AID-431). The downgrade must wait for the
    # delete, then see it and refuse (D-146).
    run = integration_loop.run_until_complete
    world = _world()
    groups = _with_decks(world)
    racing = _season_deck(season_id=world.season.id, user_id=world.ann.id, name="Ann Racing")
    groups[1].append(racing)
    run(_seed(world, *groups))
    run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            season_deck_id=racing.id,
            now=DURING_WEEK_ONE,
        )
    )
    run(_forget_deleted_decks())
    run(postgres_engine.dispose())

    async def delete_blocks_the_downgrade(writer_pid: int) -> bool:
        # A fresh connection each time, for a fresh view of pg_stat_activity.
        async with postgres_engine.connect() as observer:
            blocked = await observer.scalar(
                text(
                    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity "
                    "WHERE :writer_pid = ANY (pg_blocking_pids(pid)))"
                ),
                {"writer_pid": writer_pid},
            )
            return bool(blocked)

    async def downgrade_during_a_deck_delete() -> tuple[int, str]:
        migration: subprocess.Popen[str] | None = None
        try:
            async with postgres_engine.connect() as writer:
                async with writer.begin():
                    writer_pid = await writer.scalar(text("SELECT pg_backend_pid()"))
                    await writer.execute(
                        text("DELETE FROM season_decks WHERE id = :deck_id"),
                        {"deck_id": racing.id},
                    )
                    migration = subprocess.Popen(
                        [sys.executable, "-m", "alembic", "downgrade", _BEFORE_DECK_LINK_REVISION],
                        cwd=BACKEND_ROOT,
                        stdout=subprocess.PIPE,
                        stderr=subprocess.PIPE,
                        text=True,
                    )
                    # Until the downgrade waits for the delete, or finishes without waiting.
                    for _ in range(600):
                        if migration.poll() is not None or await delete_blocks_the_downgrade(
                            writer_pid
                        ):
                            break
                        await asyncio.sleep(0.05)
                    else:
                        pytest.fail(
                            "The downgrade neither waited for the deck delete nor finished."
                        )
                # The delete commits here, while the downgrade waits.
            _, stderr = migration.communicate(timeout=120)
            return migration.returncode, stderr
        finally:
            # A downgrade still running would race the cleanup's restore of head (AID-440).
            if migration is not None:
                if migration.poll() is None:
                    migration.kill()
                migration.communicate()

    # From 0041 itself: a downgrade from head runs 0042's first, in the same transaction, and
    # 0042's lock on season_decks would hold the delete off for 0041 as well.
    stepped = _run_alembic("downgrade", _DECK_LINK_REVISION)
    try:
        assert stepped.returncode == 0, stepped.stderr
        returncode, stderr = run(downgrade_during_a_deck_delete())
        assert returncode != 0, stderr
        assert f"Restore a database backup taken before {_DECK_LINK_REVISION}" in stderr
        # Nothing changed: the revision, the link and the recorded id are as they were.
        assert _DECK_LINK_REVISION in _run_alembic("current").stdout
        assert run(_deck_links(world.ann.id)) == [(None, "Ann Racing")]
        assert run(_recorded_deck_ids(world.ann.id)) == [racing.id]
    finally:
        rerun = _run_alembic("upgrade", "head")
        run(postgres_engine.dispose())
    assert rerun.returncode == 0, rerun.stderr


@pytest.mark.parametrize(
    "status",
    [SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.DISPUTED],
    ids=["settled", "disputed"],
)
def test_a_result_with_two_legacy_entries_counts_once_in_postgres(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    status: SeasonMatchResultStatus,
) -> None:
    # Before migration 0040 a match's conflicting entries both stayed entries. The result counts
    # once, from the earliest (submitted_at, then id), as results.py reads it (#527 review R1):
    # here Bea's, which has the higher uuid, so only PostgreSQL's timestamp order picks it.
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    world.season.initial_pack_count = 1
    world.season.season_pack_count = 16
    [match] = world.matches
    low_id, high_id = sorted((uuid4(), uuid4()))
    entered_at = datetime(2026, 6, 2, 16, tzinfo=UTC)
    entries = [
        SeasonResultSubmission(
            id=entry_id,
            season_id=match.season_id,
            schedule_id=match.schedule_id,
            match_id=match.id,
            user_id=user.id,
            attempt_number=1,
            kind=SeasonResultSubmissionKind.ENTRY,
            winner_user_id=user.id,
            player_one_game_wins=2 if user is world.ann else 0,
            player_two_game_wins=0 if user is world.ann else 2,
            submitted_at=submitted_at,
        )
        for entry_id, user, submitted_at in (
            (high_id, world.bea, entered_at),
            (low_id, world.ann, entered_at + timedelta(hours=1)),
        )
    ]
    settled_by_bea = status is SeasonMatchResultStatus.CONFIRMED
    result = _result(
        match,
        status,
        winner=world.bea.id if settled_by_bea else None,
        games=(0, 2) if settled_by_bea else None,
    )
    run(_seed(world, [result], entries))

    async def read() -> tuple[dict[UUID, int], int]:
        async with db_session.get_sessionmaker()() as db:
            packs = await vault_services.load_packs_earned(
                db, season=world.season, owner_user_ids=[world.ann.id, world.bea.id]
            )
            rows = await db.execute(vault_services._player_matches(world.season.id, (world.ann.id,)))
            return packs, sum(1 for row in rows.all() if row[2] == match.id)

    packs, match_rows = run(read())

    # Bea won: 1 pack for her, 2 for Ann's loss, on top of the initial pack, once each.
    assert packs == {world.ann.id: 3, world.bea.id: 2}
    assert match_rows == 1


@pytest.mark.parametrize("undo", ["withdraw", "reset", "cancel"])
def test_correcting_a_playoff_result_keeps_the_next_matchs_undone_entry_in_postgres(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    undo: str,
) -> None:
    # Ann beat Bea in a semifinal, entered the final against Cal, and that entry was undone.
    # Correcting the semifinal to Bea now succeeds (#540): the old final stays, cancelled and
    # off the bracket, with its rows on their foreign keys, and a new final pairs Bea with Cal
    # (D-158).
    del postgres_engine
    run = integration_loop.run_until_complete
    world = _world()
    world.schedule.kind = SeasonScheduleKind.PLAYOFF
    semifinal = world.matches[0]
    semifinal.status = SeasonMatchStatus.COMPLETED
    final_round = SeasonScheduleRound(
        id=uuid4(),
        schedule_id=world.schedule.id,
        round_number=2,
        label="Final",
        round_start_date=date(2026, 6, 8),
    )
    final = SeasonMatch(
        id=uuid4(),
        season_id=world.season.id,
        schedule_id=world.schedule.id,
        round_id=final_round.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=world.seats["ann"].id,
        player_two_participant_id=world.seats["cal"].id,
        player_one_user_id=world.ann.id,
        player_two_user_id=world.cal.id,
        # Started before Ann enters it, like the world's matches (#583).
        agreed_match_date=date(2026, 6, 1),
        agreed_match_time_at=datetime(2026, 6, 1, 4, 0, tzinfo=UTC),
    )
    bracket = SeasonPlayoffBracket(
        id=uuid4(),
        season_id=world.season.id,
        schedule_id=world.schedule.id,
        status=SeasonPlayoffBracketStatus.PUBLISHED,
        size=4,
        generated_at=DURING_WEEK_ONE,
        generated_by_user_id=world.commissioner.id,
    )
    final_slot = SeasonPlayoffMatch(
        id=uuid4(),
        bracket_id=bracket.id,
        schedule_id=world.schedule.id,
        round_id=final_round.id,
        round_number=2,
        match_number=3,
        label="Final",
        bracket_stage="championship",
        match_id=final.id,
        player_one_participant_id=world.seats["ann"].id,
        player_one_user_id=world.ann.id,
        player_two_participant_id=world.seats["cal"].id,
        player_two_user_id=world.cal.id,
        winner_place=1,
        loser_place=2,
    )
    semifinal_slot = SeasonPlayoffMatch(
        id=uuid4(),
        bracket_id=bracket.id,
        schedule_id=world.schedule.id,
        round_id=world.week_one.id,
        round_number=1,
        match_number=1,
        label="Semifinal 1",
        bracket_stage="championship",
        match_id=semifinal.id,
        player_one_participant_id=world.seats["ann"].id,
        player_one_user_id=world.ann.id,
        player_two_participant_id=world.seats["bea"].id,
        player_two_user_id=world.bea.id,
        winner_user_id=world.ann.id,
        loser_user_id=world.bea.id,
        winner_to_match_id=final_slot.id,
        winner_to_slot="player_one",
    )
    semifinal_result = _result(
        semifinal, SeasonMatchResultStatus.CONFIRMED, winner=world.ann.id, games=(2, 1)
    )
    run(
        _seed(
            world,
            [final_round],
            [final, semifinal_result, bracket],
            [final_slot],
            [semifinal_slot],
        )
    )
    run(
        _act(
            result_services.submit_match_result,
            **_player(world, world.ann, final),
            score=_ann_wins(world),
            now=DURING_WEEK_ONE,
        )
    )
    undo_action, actor, extra = {
        "withdraw": (
            result_services.withdraw_match_result,
            world.ann,
            {"entry_version": DURING_WEEK_ONE},
        ),
        "reset": (result_services.reset_match_result, world.commissioner, {}),
        "cancel": (result_services.cancel_match, world.commissioner, {}),
    }[undo]
    run(_act(undo_action, **_player(world, actor, final), now=DURING_WEEK_ONE, **extra))

    run(
        _act(
            result_services.resolve_match_result,
            **_player(world, world.commissioner, semifinal),
            score=_bea_wins(world),
        )
    )
    # The kept final takes no more result writes, so the reads below find it unchanged.
    for write, fields in (
        (result_services.reset_match_result, {}),
        (result_services.resolve_match_result, {"score": _ann_wins(world)}),
        (result_services.forfeit_match, {"winner_user_id": world.ann.id}),
    ):
        with pytest.raises(result_services.ResultValidationError) as refused:
            run(_act(write, **_player(world, world.commissioner, final), **fields))
        assert refused.value.code == "playoff_result_locked"

    async def read() -> tuple[SeasonMatch | None, SeasonMatch | None, list[int]]:
        async with db_session.get_sessionmaker()() as db:
            slot = await db.get(SeasonPlayoffMatch, final_slot.id)
            assert slot is not None and slot.match_id is not None
            entries = await db.execute(
                select(SeasonResultSubmission.attempt_number).where(
                    SeasonResultSubmission.match_id == final.id
                )
            )
            return (
                await db.get(SeasonMatch, final.id),
                await db.get(SeasonMatch, slot.match_id),
                list(entries.scalars().all()),
            )

    old_final, new_final, entry_attempts = run(read())
    assert old_final is not None and old_final.status is SeasonMatchStatus.CANCELLED
    assert run(_stored_result(final.id)).status is SeasonMatchResultStatus.CANCELLED
    # A withdrawal deleted the entry itself; a reset or cancel keeps it.
    assert entry_attempts == ([] if undo == "withdraw" else [1])
    assert new_final is not None and new_final.id != final.id
    assert (new_final.player_one_user_id, new_final.player_two_user_id) == (
        world.bea.id,
        world.cal.id,
    )
