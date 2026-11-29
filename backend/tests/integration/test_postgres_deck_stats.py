"""PostgreSQL coverage of season deck stats (#253, AID-125) and a deck's match list (#257).

Seeds a season with published regular-season and playoff schedules, results in the states
that matter and submissions naming decks, then lists the decks and loads one deck's detail
through the service, so the shared matches query runs on a real schema.

test_postgres.py drops the schema when its module finishes, so this module migrates it
again first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import session as db_session
from app.modules.decks import services as deck_services
from app.modules.decks.models import SeasonDeck
from app.modules.decks.schemas import SeasonDeckDetailEnvelope, SeasonDeckListEnvelope
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonResultSubmission,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.users.models import User, UserStatus
from tests.integration.test_postgres import _drop_test_schema, _run_alembic, _test_schema

pytestmark = pytest.mark.integration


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


def _user() -> User:
    user_id = uuid4()
    return User(
        id=user_id,
        email=f"deck-stats-{user_id}@example.test",
        username=f"stats_{user_id.hex[:20]}",
        password_hash="integration-only",
        status=UserStatus.ACTIVE,
    )


def _participant(
    season: Season,
    user: User,
    status: SeasonParticipantStatus = SeasonParticipantStatus.ACTIVE,
) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid4(),
        season_id=season.id,
        user_id=user.id,
        role=SeasonParticipantRole.MEMBER,
        status=status,
        joined_at=datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
    )


def _match(
    round_record: SeasonScheduleRound,
    season: Season,
    player_one: SeasonParticipant,
    player_two: SeasonParticipant,
    status: SeasonMatchStatus = SeasonMatchStatus.COMPLETED,
) -> SeasonMatch:
    return SeasonMatch(
        id=uuid4(),
        season_id=season.id,
        schedule_id=round_record.schedule_id,
        round_id=round_record.id,
        status=status,
        is_bye=False,
        player_one_participant_id=player_one.id,
        player_two_participant_id=player_two.id,
        player_one_user_id=player_one.user_id,
        player_two_user_id=player_two.user_id,
    )


def _result(
    match: SeasonMatch,
    status: SeasonMatchResultStatus,
    *,
    winner: UUID | None = None,
    games: tuple[int, int] | None = None,
    attempt: int = 1,
) -> SeasonMatchResult:
    return SeasonMatchResult(
        id=uuid4(),
        season_id=match.season_id,
        schedule_id=match.schedule_id,
        match_id=match.id,
        status=status,
        attempt_number=attempt,
        winner_user_id=winner,
        player_one_game_wins=games[0] if games else None,
        player_two_game_wins=games[1] if games else None,
        resolved_at=datetime(2026, 7, 12, 12, 0, tzinfo=UTC) if winner else None,
    )


def _submission(
    match: SeasonMatch,
    user: User,
    deck: SeasonDeck | None,
    *,
    winner: UUID,
    games: tuple[int, int],
    submitted_at: datetime,
    attempt: int = 1,
) -> SeasonResultSubmission:
    return SeasonResultSubmission(
        id=uuid4(),
        season_id=match.season_id,
        schedule_id=match.schedule_id,
        match_id=match.id,
        user_id=user.id,
        attempt_number=attempt,
        winner_user_id=winner,
        player_one_game_wins=games[0],
        player_two_game_wins=games[1],
        season_deck_id=deck.id if deck else None,
        season_deck_name=deck.name if deck else None,
        submitted_at=submitted_at,
    )


def test_season_deck_stats_count_what_standings_count_in_postgres(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    owner, rival, other, leaver = _user(), _user(), _user(), _user()
    # The match list names opponents by display name, falling back to the username.
    rival.display_name = "Rival"
    season = Season(
        id=uuid4(),
        name=f"Deck Stats {uuid4().hex[:12]}",
        status=SeasonStatus.ACTIVE,
        created_by_user_id=owner.id,
        season_start_date=date(2026, 6, 13),
        season_end_date=date(2026, 7, 4),
        playoff_start_date=date(2026, 7, 11),
        playoff_end_date=date(2026, 7, 18),
        participant_limit=8,
    )
    me, rival_seat, other_seat = (
        _participant(season, owner),
        _participant(season, rival),
        _participant(season, other),
    )
    leaver_seat = _participant(season, leaver, SeasonParticipantStatus.REMOVED)
    regular, playoff = (
        SeasonSchedule(
            id=uuid4(),
            season_id=season.id,
            kind=kind,
            status=SeasonScheduleStatus.PUBLISHED,
            version=1,
        )
        for kind in (SeasonScheduleKind.REGULAR_SEASON, SeasonScheduleKind.PLAYOFF)
    )
    main = SeasonDeck(id=uuid4(), season_id=season.id, user_id=owner.id, name="Main", sort_order=0)
    spare = SeasonDeck(
        id=uuid4(), season_id=season.id, user_id=owner.id, name="Spare", sort_order=1
    )
    week_one, week_two, week_three, week_four = (
        SeasonScheduleRound(
            id=uuid4(),
            schedule_id=regular.id,
            round_number=number,
            label=f"Week {number}",
        )
        for number in (1, 2, 3, 4)
    )
    final = SeasonScheduleRound(id=uuid4(), schedule_id=playoff.id, round_number=1, label="Final")

    win = _match(week_one, season, me, rival_seat)
    loss = _match(week_two, season, other_seat, me)
    forfeit = _match(week_three, season, me, rival_seat, SeasonMatchStatus.FORFEIT)
    pending = _match(week_four, season, me, other_seat, SeasonMatchStatus.SCHEDULED)
    against_leaver = _match(week_one, season, me, leaver_seat)
    rival_only = _match(week_two, season, me, rival_seat)
    playoff_final = _match(final, season, me, rival_seat)
    results = [
        _result(win, SeasonMatchResultStatus.CONFIRMED, winner=owner.id, games=(2, 1)),
        _result(loss, SeasonMatchResultStatus.CONFIRMED, winner=other.id, games=(2, 0)),
        _result(forfeit, SeasonMatchResultStatus.FORFEIT, winner=owner.id, games=(2, 0)),
        _result(pending, SeasonMatchResultStatus.PENDING),
        _result(against_leaver, SeasonMatchResultStatus.CONFIRMED, winner=owner.id, games=(2, 0)),
        _result(rival_only, SeasonMatchResultStatus.CONFIRMED, winner=rival.id, games=(0, 2)),
        # Reset once, so attempt 2 is the resolved one.
        _result(
            playoff_final,
            SeasonMatchResultStatus.CONFIRMED,
            winner=owner.id,
            games=(2, 0),
            attempt=2,
        ),
    ]
    submissions = [
        _submission(
            win,
            owner,
            main,
            winner=owner.id,
            games=(2, 1),
            submitted_at=datetime(2026, 6, 13, 20, 0, tzinfo=UTC),
        ),
        _submission(
            loss,
            owner,
            main,
            winner=other.id,
            games=(2, 0),
            submitted_at=datetime(2026, 6, 20, 20, 0, tzinfo=UTC),
        ),
        _submission(
            forfeit,
            owner,
            main,
            winner=owner.id,
            games=(2, 0),
            submitted_at=datetime(2026, 6, 27, 20, 0, tzinfo=UTC),
        ),
        _submission(
            pending,
            owner,
            main,
            winner=owner.id,
            games=(2, 0),
            submitted_at=datetime(2026, 7, 4, 20, 0, tzinfo=UTC),
        ),
        _submission(
            against_leaver,
            owner,
            main,
            winner=owner.id,
            games=(2, 0),
            submitted_at=datetime(2026, 6, 14, 20, 0, tzinfo=UTC),
        ),
        # Only the opponent reported this one, so it counts toward none of the owner's decks.
        _submission(
            rival_only,
            rival,
            None,
            winner=rival.id,
            games=(0, 2),
            submitted_at=datetime(2026, 6, 21, 20, 0, tzinfo=UTC),
        ),
        _submission(
            playoff_final,
            owner,
            spare,
            winner=owner.id,
            games=(2, 0),
            submitted_at=datetime(2026, 7, 10, 20, 0, tzinfo=UTC),
        ),
        _submission(
            playoff_final,
            owner,
            main,
            winner=owner.id,
            games=(2, 0),
            submitted_at=datetime(2026, 7, 11, 20, 0, tzinfo=UTC),
            attempt=2,
        ),
    ]

    async def check_stats() -> None:
        sessionmaker = db_session.get_sessionmaker()
        async with sessionmaker.begin() as session:
            # One flush per group, so each row's foreign keys exist before it lands.
            for group in (
                [owner, rival, other, leaver],
                [season],
                [me, rival_seat, other_seat, leaver_seat, regular, playoff, main, spare],
                [week_one, week_two, week_three, week_four, final],
                [win, loss, forfeit, pending, against_leaver, rival_only, playoff_final],
                [*results, *submissions],
            ):
                session.add_all(group)
                await session.flush()

        async with sessionmaker() as session:
            decks = await deck_services.list_season_decks(
                session,
                season_id=season.id,
                owner_user_id=owner.id,
                actor_user_id=owner.id,
            )
            main_detail = await deck_services.get_season_deck(
                session,
                season_id=season.id,
                owner_user_id=owner.id,
                actor_user_id=owner.id,
                deck_id=main.id,
            )

        listed = SeasonDeckListEnvelope.from_results(decks).model_dump(mode="json")["decks"]
        assert [deck["name"] for deck in listed] == ["Main", "Spare"]
        # Main: the week 1 win, the week 2 loss and the playoff final; the forfeit, the pending
        # result and the match against the removed player are left out.
        assert listed[0]["stats"] == {
            "matches_played": 3,
            "match_wins": 2,
            "match_losses": 1,
            "game_wins": 4,
            "game_losses": 3,
            "match_win_rate": "67%",
            "game_win_rate": "57%",
            "last_played_at": "2026-07-11T20:00:00Z",
        }
        # Spare was named only for the attempt the reset replaced.
        assert listed[1]["stats"] == {
            "matches_played": 0,
            "match_wins": 0,
            "match_losses": 0,
            "game_wins": 0,
            "game_losses": 0,
            "match_win_rate": None,
            "game_win_rate": None,
            "last_played_at": None,
        }

        # Main's detail lists the same three matches, in week order with the playoff final
        # after the regular season even though both are round 1.
        detail = SeasonDeckDetailEnvelope.from_result(main_detail).model_dump(mode="json")["deck"]
        assert detail["matches"] == [
            {
                "match_id": str(win.id),
                "week_number": 1,
                "is_playoff": False,
                "opponent_display_name": "Rival",
                "won": True,
                "game_wins": 2,
                "game_losses": 1,
                "played_at": "2026-06-13T20:00:00Z",
            },
            {
                "match_id": str(loss.id),
                "week_number": 2,
                "is_playoff": False,
                "opponent_display_name": other.username,
                "won": False,
                "game_wins": 0,
                "game_losses": 2,
                "played_at": "2026-06-20T20:00:00Z",
            },
            {
                "match_id": str(playoff_final.id),
                "week_number": 1,
                "is_playoff": True,
                "opponent_display_name": "Rival",
                "won": True,
                "game_wins": 2,
                "game_losses": 0,
                "played_at": "2026-07-11T20:00:00Z",
            },
        ]
        assert detail["stats"] == listed[0]["stats"]

    integration_loop.run_until_complete(check_stats())
