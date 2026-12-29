"""PostgreSQL coverage of the profile dashboard (#260): streak, recent matches, season history,
league insights and the deck spotlight across two seasons.

Seeds two finalized seasons with regular-season and playoff matches, a forfeit, a pending
result and a match against a removed player, then loads the profile through the service, so
the dashboard's cross-season queries run on a real schema. It also counts the dashboard's
queries for a two-season player and a one-season player: they must match.

Like test_postgres_deck_stats.py, this module migrates the schema first and drops it when it
finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, date, datetime
from typing import Any
from uuid import uuid4

import pytest
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import Settings
from app.db import session as db_session
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, SeasonDeck, SeasonDeckCard
from app.modules.profile import dashboard as profile_dashboard
from app.modules.profile import services as profile_services
from app.modules.profile.schemas import ProfileEnvelope
from app.modules.seasons.models import (
    Season,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffBracketStatus,
    SeasonPlayoffSeed,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from tests.integration.test_postgres import _drop_test_schema, _run_alembic, _test_schema
from tests.integration.test_postgres_deck_stats import (
    _match,
    _participant,
    _result,
    _snapshot,
    _submission,
    _user,
)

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


def _season(name: str, owner_id: Any, start: date, end: date, set_id: Any = None) -> Season:
    return Season(
        id=uuid4(),
        name=f"{name} {uuid4().hex[:8]}",
        status=SeasonStatus.COMPLETED,
        created_by_user_id=owner_id,
        selected_set_id=set_id,
        season_start_date=start,
        season_end_date=end,
        participant_limit=8,
        regular_season_finalized_at=datetime.combine(end, datetime.min.time(), tzinfo=UTC),
    )


def _schedules(season: Season) -> tuple[SeasonSchedule, SeasonSchedule]:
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
    return regular, playoff


def _weeks(schedule: SeasonSchedule, count: int) -> list[SeasonScheduleRound]:
    return [
        SeasonScheduleRound(
            id=uuid4(),
            schedule_id=schedule.id,
            round_number=number,
            label=f"Week {number}",
        )
        for number in range(1, count + 1)
    ]


def test_profile_dashboard_counts_resolved_results_across_seasons_in_postgres(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    owner, rival, other, leaver = _user(), _user(), _user(), _user()
    rival.display_name = "Rival"
    card_set = ScryfallSet(
        id=uuid4(),
        scryfall_id=uuid4(),
        code=f"p{uuid4().hex[:8]}",
        name="Profile Set",
        set_type="expansion",
    )
    bolt, counterspell = (
        CardPrinting(
            id=uuid4(),
            scryfall_id=uuid4(),
            set_id=card_set.id,
            name=name,
            search_name=name.casefold(),
            collector_number=number,
            color_identity=colors,
        )
        for name, number, colors in (("Lightning Bolt", "1", ["R"]), ("Counterspell", "2", ["U"]))
    )

    spring = _season("Spring", owner.id, date(2026, 3, 7), date(2026, 4, 4), card_set.id)
    me, rival_seat, other_seat = (
        _participant(spring, owner),
        _participant(spring, rival),
        _participant(spring, other),
    )
    leaver_seat = _participant(spring, leaver, SeasonParticipantStatus.REMOVED)
    spring_regular, spring_playoff = _schedules(spring)
    week_one, week_two, week_three = _weeks(spring_regular, 3)
    final = SeasonScheduleRound(
        id=uuid4(), schedule_id=spring_playoff.id, round_number=1, label="Final"
    )
    main = SeasonDeck(id=uuid4(), season_id=spring.id, user_id=owner.id, name="Main", sort_order=0)
    other_deck = SeasonDeck(
        id=uuid4(), season_id=spring.id, user_id=other.id, name="Other Deck", sort_order=0
    )

    summer = _season("Summer", owner.id, date(2026, 6, 6), date(2026, 7, 4))
    summer_me, summer_rival = _participant(summer, owner), _participant(summer, rival)
    summer_regular, _ = _schedules(summer)
    summer_one, summer_two = _weeks(summer_regular, 2)
    summer_deck = SeasonDeck(
        id=uuid4(), season_id=summer.id, user_id=owner.id, name="Summer Deck", sort_order=0
    )

    win = _match(week_one, spring, me, rival_seat)
    loss = _match(week_two, spring, other_seat, me)
    forfeit = _match(week_three, spring, me, rival_seat, SeasonMatchStatus.FORFEIT)
    against_leaver = _match(week_one, spring, me, leaver_seat)
    rival_beats_other = _match(week_two, spring, rival_seat, other_seat)
    pending = _match(week_three, spring, me, other_seat, SeasonMatchStatus.SCHEDULED)
    playoff_final = _match(final, spring, me, rival_seat)
    summer_loss_one = _match(summer_one, summer, summer_me, summer_rival)
    summer_loss_two = _match(summer_two, summer, summer_me, summer_rival)
    matches = [
        win,
        loss,
        forfeit,
        against_leaver,
        rival_beats_other,
        pending,
        playoff_final,
        summer_loss_one,
        summer_loss_two,
    ]
    confirmed = SeasonMatchResultStatus.CONFIRMED
    results = [
        _result(win, confirmed, winner=owner.id, games=(2, 1)),
        _result(loss, confirmed, winner=other.id, games=(2, 0)),
        # Standings count a forfeit, so the record and streak do; deck stats do not.
        _result(forfeit, SeasonMatchResultStatus.FORFEIT, winner=owner.id, games=(2, 0)),
        # The removed player's matches count nowhere.
        _result(against_leaver, confirmed, winner=owner.id, games=(2, 0)),
        _result(rival_beats_other, confirmed, winner=rival.id, games=(2, 0)),
        _result(pending, SeasonMatchResultStatus.PENDING),
        _result(playoff_final, confirmed, winner=owner.id, games=(2, 0)),
        _result(summer_loss_one, confirmed, winner=rival.id, games=(0, 2)),
        _result(summer_loss_two, confirmed, winner=rival.id, games=(1, 2)),
    ]

    def played(day: int, month: int = 3) -> datetime:
        return datetime(2026, month, day, 20, 0, tzinfo=UTC)

    win_submission = _submission(
        win, owner, main, winner=owner.id, games=(2, 1), submitted_at=played(7)
    )
    loss_submission = _submission(
        loss, owner, main, winner=other.id, games=(2, 0), submitted_at=played(14)
    )
    other_submission = _submission(
        loss, other, other_deck, winner=other.id, games=(2, 0), submitted_at=played(14)
    )
    forfeit_submission = _submission(
        forfeit, owner, main, winner=owner.id, games=(2, 0), submitted_at=played(21)
    )
    leaver_submission = _submission(
        against_leaver, owner, main, winner=owner.id, games=(2, 0), submitted_at=played(8)
    )
    final_submission = _submission(
        playoff_final, owner, main, winner=owner.id, games=(2, 0), submitted_at=played(11, 4)
    )
    summer_one_submission = _submission(
        summer_loss_one,
        owner,
        summer_deck,
        winner=rival.id,
        games=(0, 2),
        submitted_at=played(6, 6),
    )
    summer_two_submission = _submission(
        summer_loss_two,
        owner,
        summer_deck,
        winner=rival.id,
        games=(1, 2),
        submitted_at=played(13, 6),
    )
    submissions = [
        win_submission,
        loss_submission,
        other_submission,
        forfeit_submission,
        leaver_submission,
        final_submission,
        summer_one_submission,
        summer_two_submission,
    ]
    # Red three times, blue three times: the tie goes to blue, first in WUBRG order.
    snapshots = [
        _snapshot(submission, card, card_set)
        for submission, card in (
            (win_submission, bolt),
            (loss_submission, bolt),
            (forfeit_submission, bolt),
            (leaver_submission, bolt),
            (final_submission, bolt),
            (final_submission, counterspell),
            (summer_one_submission, counterspell),
            (summer_two_submission, counterspell),
        )
    ]
    bracket = SeasonPlayoffBracket(
        id=uuid4(),
        season_id=spring.id,
        schedule_id=spring_playoff.id,
        status=SeasonPlayoffBracketStatus.FINALIZED,
        size=2,
        generated_at=played(5, 4),
        generated_by_user_id=owner.id,
        finalized_at=played(12, 4),
    )
    seeds = [
        SeasonPlayoffSeed(
            id=uuid4(),
            bracket_id=bracket.id,
            seed_number=number,
            season_participant_id=seat.id,
            user_id=seat.user_id,
            final_place=number,
            final_label=label,
        )
        for number, seat, label in ((1, me, "Champion"), (2, rival_seat, "Runner-up"))
    ]
    profile_decks = [
        ProfileDeck(
            id=uuid4(),
            user_id=owner.id,
            name=name,
            minimum_legal_card_count=60,
            sort_order=index,
        )
        for index, name in enumerate(("Profile One", "Profile Two"))
    ]

    async def check_dashboard() -> None:
        sessionmaker = db_session.get_sessionmaker()
        async with sessionmaker.begin() as session:
            # One flush per group, so each row's foreign keys exist before it lands.
            for group in (
                [owner, rival, other, leaver, card_set],
                [spring, summer, bolt, counterspell, *profile_decks],
                [
                    me,
                    rival_seat,
                    other_seat,
                    leaver_seat,
                    summer_me,
                    summer_rival,
                    spring_regular,
                    spring_playoff,
                    summer_regular,
                    main,
                    other_deck,
                    summer_deck,
                ],
                [
                    week_one,
                    week_two,
                    week_three,
                    final,
                    summer_one,
                    summer_two,
                    SeasonDeckCard(id=uuid4(), season_deck_id=main.id, card_printing_id=bolt.id),
                ],
                [*matches, bracket],
                [*results, *seeds],
                submissions,
                snapshots,
            ):
                session.add_all(group)
                await session.flush()

        # Renamed after its results (#466), which keep the name they were submitted with.
        async with sessionmaker() as session:
            renamed = await deck_services.rename_season_deck(
                session,
                season_id=summer.id,
                actor_user_id=owner.id,
                deck_id=summer_deck.id,
                name=" Summer Control ",
            )
        assert (renamed.deck.name, renamed.stats.matches_played) == ("Summer Control", 2)

        async with sessionmaker() as session:
            view = await profile_services.get_profile(
                session,
                user_id=owner.id,
                settings=Settings(),
            )

        profile = ProfileEnvelope.from_view(view).model_dump(mode="json")["profile"]
        # Playoffs and the forfeit count; the pending result and the removed player do not.
        assert profile["streak"] == {
            "recent_results": ["W", "L", "W", "W", "L", "L"],
            "current_streak_result": "L",
            "current_streak": 2,
            "best_win_streak": 2,
            "worst_losing_streak": 2,
        }

        def recent(
            match: Any,
            season: Season,
            round_label: str,
            opponent: str,
            won: bool,
            games: tuple[int, int],
            deck_name: str | None,
            *,
            is_playoff: bool = False,
            is_forfeit: bool = False,
            renamed_to: str | None = None,
        ) -> dict[str, object]:
            return {
                "match_id": str(match.id),
                "season_id": str(season.id),
                "season_name": season.name,
                "round_label": round_label,
                "is_playoff": is_playoff,
                "opponent_display_name": opponent,
                "won": won,
                "is_forfeit": is_forfeit,
                "game_wins": games[0],
                "game_losses": games[1],
                "deck_name": deck_name,
                "current_deck_name": renamed_to or deck_name,
            }

        assert profile["recent_matches"] == [
            recent(
                summer_loss_two,
                summer,
                "Week 2",
                "Rival",
                False,
                (1, 2),
                "Summer Deck",
                renamed_to="Summer Control",
            ),
            recent(
                summer_loss_one,
                summer,
                "Week 1",
                "Rival",
                False,
                (0, 2),
                "Summer Deck",
                renamed_to="Summer Control",
            ),
            recent(playoff_final, spring, "Final", "Rival", True, (2, 0), "Main", is_playoff=True),
            # A forfeit names no deck.
            recent(forfeit, spring, "Week 3", "Rival", True, (2, 0), None, is_forfeit=True),
            recent(loss, spring, "Week 2", other.username, False, (0, 2), "Main"),
        ]
        assert profile["season_history"] == [
            {
                "season_id": str(spring.id),
                "season_name": spring.name,
                "set_name": "Profile Set",
                "set_code": card_set.code,
                "finish": "1st of 3",
                # The forfeit's match counts, its games do not.
                "match_wins": 3,
                "match_losses": 1,
                "game_wins": 4,
                "game_losses": 3,
                "match_win_rate": "75%",
                "game_win_rate": "57%",
                "playoff_result": "Champion",
            },
            {
                "season_id": str(summer.id),
                "season_name": summer.name,
                "set_name": None,
                "set_code": None,
                "finish": "2nd of 2",
                "match_wins": 0,
                "match_losses": 2,
                "game_wins": 1,
                "game_losses": 4,
                "match_win_rate": "0%",
                "game_win_rate": "20%",
                "playoff_result": None,
            },
        ]
        # Colors and sweeps leave out the forfeit and the removed player's match: five matches.
        assert profile["league_insights"] == {
            "most_played_color": "U",
            "most_played_color_matches": 3,
            "toughest_opponent": {
                "user_id": str(rival.id),
                "display_name": "Rival",
                "wins": 3,
                "losses": 2,
            },
            "sweep_rate": "20%",
            "sweeps": 1,
            "sweep_matches": 5,
        }
        spotlight = profile["deck_spotlight"]
        assert (spotlight["deck_id"], spotlight["name"], spotlight["season_name"]) == (
            str(main.id),
            "Main",
            spring.name,
        )
        assert spotlight["representative_card"]["name"] == "Lightning Bolt"
        assert spotlight["color_identity"] == ["R"]
        assert spotlight["stats"] == {
            "matches_played": 3,
            "match_wins": 2,
            "match_losses": 1,
            "game_wins": 4,
            "game_losses": 3,
            "match_win_rate": "67%",
            "game_win_rate": "57%",
            "last_played_at": "2026-04-11T20:00:00Z",
        }
        assert profile["vault_summary"]["decks_created"] == 2
        # The career league stats count the playoff Final too (D-131): spring's win, forfeit and
        # Final, the last two in a row, and spring's loss and summer's two.
        assert (
            profile["league_stats"]["career_wins"],
            profile["league_stats"]["career_losses"],
            profile["league_stats"]["most_wins_in_a_season"],
            profile["league_stats"]["longest_win_streak"],
        ) == (3, 3, 3, 2)

        # Two seasons and six counted matches run the same queries as one season and two.
        statements: list[str] = []

        def record_statement(*args: Any) -> None:
            statements.append(args[2])

        query_counts = []
        event.listen(postgres_engine.sync_engine, "before_cursor_execute", record_statement)
        try:
            for user in (owner, other):
                statements.clear()
                async with sessionmaker() as session:
                    await profile_dashboard.build_profile_dashboard(session, user_id=user.id)
                query_counts.append(len(statements))
        finally:
            event.remove(postgres_engine.sync_engine, "before_cursor_execute", record_statement)
        # Records, deck matches, deck colors, spotlight art and five for the season history.
        assert query_counts == [9, 9]

    integration_loop.run_until_complete(check_dashboard())
