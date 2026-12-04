"""PostgreSQL coverage of season deck stats (#253, AID-125), a deck's match list (#257) and the
card pop-up's deck usage and card record (#258).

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
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, ProfileDeckCard, SeasonDeck, SeasonDeckCard
from app.modules.decks.schemas import (
    ProfileDeckCardUsageEnvelope,
    SeasonCardUsageEnvelope,
    SeasonDeckDetailEnvelope,
    SeasonDeckListEnvelope,
)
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
    SeasonResultSubmissionDeckCard,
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
        # Main: the week 1 win, the week 2 loss and the week 3 forfeit, which plays no games, as
        # the profile Record counts them (AID-370); the playoff final, the pending result and the
        # match against the removed player are left out.
        assert listed[0]["stats"] == {
            "matches_played": 3,
            "match_wins": 2,
            "match_losses": 1,
            "game_wins": 2,
            "game_losses": 3,
            "match_win_rate": "67%",
            "game_win_rate": "40%",
            "last_played_at": "2026-06-27T20:00:00Z",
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

        # Main's detail lists the same three matches, in week order.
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
                "match_id": str(forfeit.id),
                "week_number": 3,
                "is_playoff": False,
                "opponent_display_name": "Rival",
                "won": True,
                "game_wins": 0,
                "game_losses": 0,
                "played_at": "2026-06-27T20:00:00Z",
            },
        ]
        assert detail["stats"] == listed[0]["stats"]

    integration_loop.run_until_complete(check_stats())


def _snapshot(
    submission: SeasonResultSubmission,
    card: CardPrinting,
    card_set: ScryfallSet,
) -> SeasonResultSubmissionDeckCard:
    assert submission.season_deck_id is not None
    return SeasonResultSubmissionDeckCard(
        id=uuid4(),
        season_id=submission.season_id,
        schedule_id=submission.schedule_id,
        match_id=submission.match_id,
        submission_id=submission.id,
        season_deck_id=submission.season_deck_id,
        card_printing_id=card.id,
        card_name=card.name,
        set_code=card_set.code,
        collector_number=card.collector_number,
    )


def test_card_usage_counts_matches_where_the_card_was_in_the_submitted_deck_in_postgres(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    owner, rival = _user(), _user()
    season = Season(
        id=uuid4(),
        name=f"Card Usage {uuid4().hex[:12]}",
        status=SeasonStatus.ACTIVE,
        created_by_user_id=owner.id,
        season_start_date=date(2026, 6, 13),
        season_end_date=date(2026, 7, 4),
        playoff_start_date=date(2026, 7, 11),
        playoff_end_date=date(2026, 7, 18),
        participant_limit=8,
    )
    me, rival_seat = _participant(season, owner), _participant(season, rival)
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
    card_set = ScryfallSet(
        id=uuid4(),
        scryfall_id=uuid4(),
        code=f"u{uuid4().hex[:8]}",
        name="Card Usage Set",
        set_type="expansion",
    )
    bolt, bolt_reprint, shock = (
        CardPrinting(
            id=uuid4(),
            scryfall_id=uuid4(),
            set_id=card_set.id,
            name=name,
            search_name=name.casefold(),
            collector_number=number,
        )
        for name, number in (("Lightning Bolt", "1"), ("Lightning Bolt", "2"), ("Shock", "3"))
    )
    main = SeasonDeck(id=uuid4(), season_id=season.id, user_id=owner.id, name="Main", sort_order=0)
    spare = SeasonDeck(
        id=uuid4(), season_id=season.id, user_id=owner.id, name="Spare", sort_order=1
    )
    rival_deck = SeasonDeck(
        id=uuid4(), season_id=season.id, user_id=rival.id, name="Rival Burn", sort_order=0
    )
    burn, aggro, control, rival_profile = (
        ProfileDeck(
            id=uuid4(),
            user_id=user.id,
            name=name,
            minimum_legal_card_count=60,
            sort_order=sort_order,
        )
        for user, name, sort_order in (
            (owner, "Burn", 1),
            (owner, "Aggro", 0),
            (owner, "Control", 2),
            (rival, "Rival Profile", 0),
        )
    )
    # Main holds three Bolts across two printings and Spare one; Control has no Bolt, and the
    # rival's decks are not the owner's.
    deck_cards = [
        *(
            SeasonDeckCard(id=uuid4(), season_deck_id=deck.id, card_printing_id=card.id)
            for deck, card in (
                (main, bolt),
                (main, bolt),
                (main, bolt_reprint),
                (main, shock),
                (spare, bolt_reprint),
                (rival_deck, bolt),
            )
        ),
        *(
            ProfileDeckCard(id=uuid4(), profile_deck_id=deck.id, card_printing_id=card.id)
            for deck, card in (
                (aggro, bolt),
                (aggro, bolt_reprint),
                (burn, bolt_reprint),
                (control, shock),
                (rival_profile, bolt),
            )
        ),
    ]

    win = _match(week_one, season, me, rival_seat)
    loss = _match(week_two, season, me, rival_seat)
    forfeit = _match(week_three, season, me, rival_seat, SeasonMatchStatus.FORFEIT)
    reset = _match(week_four, season, me, rival_seat)
    playoff_final = _match(final, season, me, rival_seat)
    win_result, loss_result, forfeit_result, reset_result, final_result = (
        _result(win, SeasonMatchResultStatus.CONFIRMED, winner=owner.id, games=(2, 1)),
        _result(loss, SeasonMatchResultStatus.CONFIRMED, winner=rival.id, games=(0, 2)),
        _result(forfeit, SeasonMatchResultStatus.FORFEIT, winner=owner.id, games=(2, 0)),
        # Reset once, so attempt 2 is the resolved one.
        _result(
            reset, SeasonMatchResultStatus.CONFIRMED, winner=owner.id, games=(2, 0), attempt=2
        ),
        _result(playoff_final, SeasonMatchResultStatus.CONFIRMED, winner=rival.id, games=(0, 2)),
    )

    def submit(
        result: SeasonMatchResult,
        match: SeasonMatch,
        user: User,
        deck: SeasonDeck,
        submitted_at: datetime,
        attempt: int = 1,
    ) -> SeasonResultSubmission:
        assert result.winner_user_id is not None
        assert result.player_one_game_wins is not None
        assert result.player_two_game_wins is not None
        return _submission(
            match,
            user,
            deck,
            winner=result.winner_user_id,
            games=(result.player_one_game_wins, result.player_two_game_wins),
            submitted_at=submitted_at,
            attempt=attempt,
        )

    win_submission = submit(
        win_result, win, owner, main, datetime(2026, 6, 13, 20, 0, tzinfo=UTC)
    )
    rival_win_submission = submit(
        win_result, win, rival, rival_deck, datetime(2026, 6, 13, 21, 0, tzinfo=UTC)
    )
    loss_submission = submit(
        loss_result, loss, owner, main, datetime(2026, 6, 20, 20, 0, tzinfo=UTC)
    )
    forfeit_submission = submit(
        forfeit_result, forfeit, owner, main, datetime(2026, 6, 27, 20, 0, tzinfo=UTC)
    )
    replaced_submission = submit(
        reset_result, reset, owner, spare, datetime(2026, 7, 3, 20, 0, tzinfo=UTC)
    )
    resolved_submission = submit(
        reset_result, reset, owner, main, datetime(2026, 7, 4, 20, 0, tzinfo=UTC), attempt=2
    )
    final_submission = submit(
        final_result, playoff_final, owner, main, datetime(2026, 7, 11, 20, 0, tzinfo=UTC)
    )
    submissions = [
        win_submission,
        rival_win_submission,
        loss_submission,
        forfeit_submission,
        replaced_submission,
        resolved_submission,
        final_submission,
    ]
    snapshots = [
        _snapshot(submission, card, card_set)
        for submission, card in (
            # Two printings, three copies, in one submitted deck still count the match once.
            (win_submission, bolt),
            (win_submission, bolt_reprint),
            (win_submission, bolt_reprint),
            # The rival's Bolt is the rival's record, not the owner's.
            (rival_win_submission, bolt),
            # A forfeit counts, with no games, as the profile Record counts it (AID-370).
            (forfeit_submission, bolt),
            # A loss without the card and the attempt the reset replaced are left out.
            (loss_submission, shock),
            (replaced_submission, bolt_reprint),
            (resolved_submission, shock),
            # The playoff final is left out: the record counts the regular season (AID-370).
            (final_submission, bolt_reprint),
        )
    ]

    async def check_card_usage() -> None:
        sessionmaker = db_session.get_sessionmaker()
        async with sessionmaker.begin() as session:
            # One flush per group, so each row's foreign keys exist before it lands.
            for group in (
                [owner, rival, card_set],
                [season, bolt, bolt_reprint, shock, burn, aggro, control, rival_profile],
                [me, rival_seat, regular, playoff, main, spare, rival_deck],
                [week_one, week_two, week_three, week_four, final, *deck_cards],
                [win, loss, forfeit, reset, playoff_final],
                [win_result, loss_result, forfeit_result, reset_result, final_result],
                submissions,
                snapshots,
            ):
                session.add_all(group)
                await session.flush()

        async with sessionmaker() as session:
            season_usage = await deck_services.get_season_card_usage(
                session,
                season_id=season.id,
                actor_user_id=owner.id,
                card_name="Lightning BOLT",
            )
            profile_usage = await deck_services.list_profile_deck_card_usage(
                session,
                user_id=owner.id,
                card_name="lightning bolt",
            )

        assert SeasonCardUsageEnvelope.from_result(season_usage).model_dump(mode="json") == {
            "decks": [
                {"id": str(main.id), "name": "Main", "copy_count": 3},
                {"id": str(spare.id), "name": "Spare", "copy_count": 1},
            ],
            # The week 1 win and the week 3 forfeit.
            "record": {
                "matches_played": 2,
                "match_wins": 2,
                "match_losses": 0,
                "game_wins": 2,
                "game_losses": 1,
                "match_win_rate": "100%",
                "game_win_rate": "67%",
                "last_played_at": "2026-06-27T20:00:00Z",
            },
        }
        # The owner's profile decks in deck order, printings counted together.
        assert ProfileDeckCardUsageEnvelope.from_usages(profile_usage).model_dump(mode="json") == {
            "decks": [
                {"id": str(aggro.id), "name": "Aggro", "copy_count": 2},
                {"id": str(burn.id), "name": "Burn", "copy_count": 1},
            ]
        }

    integration_loop.run_until_complete(check_card_usage())
