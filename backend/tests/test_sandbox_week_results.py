from __future__ import annotations

import asyncio
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.modules.audit.models import AuditLog
from app.modules.auth.models import ModulePermission, Role, RolePermission, UserRole
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks.models import SeasonDeckCard
from app.modules.sandbox.week_results import WeekResultsOutcome, report_week_results
from app.modules.seasons.models import (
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
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonResultSubmissionKind,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.results import (
    MatchResultScore,
    get_match_result_context,
    submit_match_result,
)
from app.modules.users.models import User, UserStatus
from tests.support.season_api_fixtures import (
    SQLITE_CANCEL_MODELS,
    _cancel_cleanup_engine,
    _create_cancel_cleanup_sqlite_tables,
    _season,
    _season_deck,
)
from tests.test_sandbox_users import SyncBackedSession

# Confirmation reads the admin roles and the commissioners' keys (#902) and saves deck snapshots,
# so those tables come along too.
SQLITE_MODELS = (
    *SQLITE_CANCEL_MODELS,
    SeasonResultSubmissionDeckCard,
    ScryfallSet,
    CardPrinting,
    User,
    Role,
    UserRole,
    ModulePermission,
    RolePermission,
)
COMMISSIONER = uuid.UUID(int=99)
VERIFIED_AT = datetime(2026, 5, 25, 12, 0, tzinfo=UTC)
# 16:00 UTC is midday in the business timezone. The season starts on Monday 2026-06-01.
WEEK_TWO = datetime(2026, 6, 10, 16, 0, tzinfo=UTC)
PRE_PLAYOFFS = datetime(2026, 8, 26, 16, 0, tzinfo=UTC)
PLAYOFFS = datetime(2026, 9, 2, 16, 0, tzinfo=UTC)
VALID_SCORES = {(2, 0), (2, 1), (0, 2), (1, 2)}


@contextmanager
def _sqlite_db() -> Iterator[Session]:
    engine = _cancel_cleanup_engine()
    # SQLite reads datetimes back naive. Keeping every flushed row alive and unexpired means
    # later queries return the same objects, with the timezone-aware datetimes the app expects.
    with Session(engine, expire_on_commit=False) as session:
        kept: list[object] = []
        event.listen(session, "pending_to_persistent", lambda _session, row: kept.append(row))
        _create_cancel_cleanup_sqlite_tables(session, SQLITE_MODELS)
        yield session
    engine.dispose()


@pytest.fixture
def db() -> Iterator[Session]:
    with _sqlite_db() as session:
        yield session


def _add(db: Session, *rows: object) -> None:
    # The models declare no relationship(), so each layer is flushed before rows that reference it.
    db.add_all(rows)
    db.flush()


def _base_season(db: Session, player_count: int) -> tuple[Season, list[SeasonParticipant]]:
    # Fixed user and match ids keep the match order, and so the seeded scores, stable.
    user_ids = [COMMISSIONER, *(uuid.UUID(int=number) for number in range(1, player_count + 1))]
    card_set = ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code="clu",
        name="Clue Edition",
        set_type="draft_innovation",
    )
    season = _season(
        card_set.id,
        COMMISSIONER,
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 23),
        playoff_start_date=date(2026, 9, 1),
        playoff_end_date=date(2026, 9, 14),
    )
    participants = [
        SeasonParticipant(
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
        for user_id in user_ids
    ]
    _add(db, card_set, *(_user(user_id) for user_id in user_ids))
    _add(db, season)
    _add(db, *participants)
    return season, participants[1:]


def _user(user_id: uuid.UUID) -> User:
    return User(
        id=user_id,
        email=f"user-{user_id.int}@example.com",
        username=f"user-{user_id.int}",
        display_name=f"User {user_id.int}",
        password_hash="$argon2id$hash",
        status=UserStatus.ACTIVE,
        email_verified_at=VERIFIED_AT,
    )


def _schedule(season: Season, kind: SeasonScheduleKind) -> SeasonSchedule:
    return SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=kind,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )


def _round(schedule: SeasonSchedule, number: int, start: date | None) -> SeasonScheduleRound:
    return SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=number,
        label=f"Round {number}",
        round_start_date=start,
    )


def _match(
    season: Season,
    round_record: SeasonScheduleRound,
    number: int,
    one: SeasonParticipant,
    two: SeasonParticipant,
) -> SeasonMatch:
    return SeasonMatch(
        id=uuid.UUID(int=1000 + number),
        season_id=season.id,
        schedule_id=round_record.schedule_id,
        round_id=round_record.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=one.id,
        player_two_participant_id=two.id,
        player_one_user_id=one.user_id,
        player_two_user_id=two.user_id,
    )


CURRENT_WEEK_MATCHES = (
    "both",
    "reported",
    "excluded",
    "confirmed",
    "forfeit",
    "cancelled",
    "disputed",
)


def _regular_week(db: Session, *, dated_rounds: bool = True) -> SimpleNamespace:
    season, players = _base_season(db, 15)
    schedule = _schedule(season, SeasonScheduleKind.REGULAR_SEASON)
    past, current, future = rounds = [
        _round(
            schedule, week, date(2026, 6, 1) + timedelta(weeks=week - 1) if dated_rounds else None
        )
        for week in (1, 2, 3)
    ]
    match = {
        name: _match(season, current, number, players[2 * number - 2], players[2 * number - 1])
        for number, name in enumerate(CURRENT_WEEK_MATCHES, start=1)
    }
    bye = SeasonMatch(
        id=uuid.UUID(int=1008),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=current.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=True,
        bye_participant_id=players[14].id,
        bye_user_id=players[14].user_id,
    )
    # The tester's match has started by the time they report it by hand (#583).
    match["reported"].agreed_match_date = WEEK_TWO.date()
    past_match = _match(season, past, 9, players[0], players[2])
    future_match = _match(season, future, 10, players[0], players[3])
    results = [
        SeasonMatchResult(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            match_id=match[name].id,
            status=status,
            attempt_number=1,
        )
        for name, status in (
            ("confirmed", SeasonMatchResultStatus.CONFIRMED),
            ("forfeit", SeasonMatchResultStatus.FORFEIT),
            ("cancelled", SeasonMatchResultStatus.CANCELLED),
            ("disputed", SeasonMatchResultStatus.DISPUTED),
        )
    ]
    card = CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        set_id=season.selected_set_id,
        name="Lightning Bolt",
        search_name="lightning bolt",
        collector_number="141",
    )
    decks = [
        _season_deck(season_id=season.id, user_id=player.user_id, name=f"Deck {player.user_id.int}")
        for player in players[:2]
    ]
    _add(db, schedule, card, *decks)
    _add(
        db,
        *rounds,
        *(
            SeasonDeckCard(id=uuid.uuid4(), season_deck_id=deck.id, card_printing_id=card.id)
            for deck in decks
        ),
    )
    _add(db, *match.values(), bye, past_match, future_match)
    _add(db, *results)
    tester, tester_opponent = players[2], players[3]
    # The tester reports their own match by hand before "Complete this week".
    asyncio.run(
        submit_match_result(
            SyncBackedSession(db),
            season_id=season.id,
            match_id=match["reported"].id,
            actor_user_id=tester.user_id,
            actor_global_roles=(),
            score=MatchResultScore(
                winner_user_id=tester_opponent.user_id,
                player_one_game_wins=1,
                player_two_game_wins=2,
            ),
            now=WEEK_TWO,
        )
    )
    return SimpleNamespace(
        season=season,
        match=match,
        bye=bye,
        past=past_match,
        future=future_match,
        tester=tester,
        # "Include me" is off for the tester; player 5 is another excluded player.
        excluded_user_ids={tester.user_id, players[4].user_id},
        deck_ids={deck.user_id: deck.id for deck in decks},
    )


def _report(
    db: Session,
    season: Season,
    *,
    now: datetime,
    **kwargs: Any,
) -> WeekResultsOutcome:
    return asyncio.run(
        report_week_results(SyncBackedSession(db), season_id=season.id, now=now, **kwargs)
    )


def _report_week_two(db: Session, world: SimpleNamespace) -> WeekResultsOutcome:
    return _report(
        db,
        world.season,
        now=WEEK_TWO,
        excluded_user_ids=world.excluded_user_ids,
        season_deck_ids=world.deck_ids,
        random_seed=195,
    )


def _submissions(db: Session, match_id: uuid.UUID | None) -> list[SeasonResultSubmission]:
    statement = select(SeasonResultSubmission).where(SeasonResultSubmission.match_id == match_id)
    return list(db.scalars(statement))


def _result(db: Session, match_id: uuid.UUID | None) -> SeasonMatchResult | None:
    statement = select(SeasonMatchResult).where(SeasonMatchResult.match_id == match_id)
    return db.scalars(statement).first()


def _score(row: SeasonResultSubmission | SeasonMatchResult) -> tuple[Any, ...]:
    return (row.winner_user_id, row.player_one_game_wins, row.player_two_game_wins)


def _assert_valid_best_of_three(match: SeasonMatch, result: SeasonMatchResult | None) -> None:
    assert result is not None
    assert (result.player_one_game_wins, result.player_two_game_wins) in VALID_SCORES
    winner_games = (
        result.player_one_game_wins
        if result.winner_user_id == match.player_one_user_id
        else result.player_two_game_wins
    )
    assert result.winner_user_id in {match.player_one_user_id, match.player_two_user_id}
    assert winner_games == 2


def test_one_player_enters_the_other_confirms_and_it_confirms_with_deck_snapshots(
    db: Session,
) -> None:
    world = _regular_week(db)
    both = world.match["both"]

    outcome = _report_week_two(db, world)

    result = _result(db, both.id)
    submissions = {submission.user_id: submission for submission in _submissions(db, both.id)}
    assert both.id in outcome.confirmed_match_ids
    # Player one enters the result and player two confirms it (#498).
    assert {user_id: submission.kind for user_id, submission in submissions.items()} == {
        both.player_one_user_id: SeasonResultSubmissionKind.ENTRY,
        both.player_two_user_id: SeasonResultSubmissionKind.CONFIRM,
    }
    assert outcome.submissions == (
        (both.id, both.player_one_user_id),
        (both.id, both.player_two_user_id),
    )
    assert result is not None
    assert result.resolution_source == "player_confirm"
    assert result is not None
    assert result.status is SeasonMatchResultStatus.CONFIRMED
    assert both.status is SeasonMatchStatus.COMPLETED
    _assert_valid_best_of_three(both, result)
    assert {_score(submission) for submission in submissions.values()} == {_score(result)}
    for user_id, submission in submissions.items():
        assert submission.season_deck_id == world.deck_ids[user_id]
        snapshot = db.scalars(
            select(SeasonResultSubmissionDeckCard).where(
                SeasonResultSubmissionDeckCard.submission_id == submission.id
            )
        ).all()
        assert [(card.card_name, card.set_code) for card in snapshot] == [("Lightning Bolt", "clu")]


@pytest.mark.parametrize(
    ("agreed_on", "agreed_after"),
    [
        (None, (WEEK_TWO.date(), WEEK_TWO)),
        (date(2026, 6, 12), (WEEK_TWO.date(), WEEK_TWO)),
        (date(2026, 6, 9), (date(2026, 6, 9), None)),
    ],
    ids=["no_agreement", "agreed_for_later_in_the_week", "already_started"],
)
def test_a_match_not_started_by_the_sandbox_clock_is_agreed_for_now_and_confirmed(
    db: Session, agreed_on: date | None, agreed_after: tuple[date, datetime | None]
) -> None:
    # A result goes in only once its match starts (#583), so "Complete this week" agrees a match
    # that hasn't started yet for its own now, as the player who enters it.
    world = _regular_week(db)
    both = world.match["both"]
    both.agreed_match_date = agreed_on
    db.flush()

    outcome = _report_week_two(db, world)

    assert both.id in outcome.confirmed_match_ids
    assert outcome.failed_matches == ()
    agreed_at = both.agreed_match_time_at
    # SQLite reads the time back without its UTC zone.
    assert (
        both.agreed_match_date,
        agreed_at and agreed_at.replace(tzinfo=UTC),
    ) == agreed_after
    if agreed_on is None:
        assert both.agreed_match_time_set_by_user_id == both.player_one_user_id


def test_the_confirmed_match_shows_both_decks_with_their_current_names_and_printings(
    db: Session,
) -> None:
    world = _regular_week(db)
    both = world.match["both"]
    _report_week_two(db, world)

    # The real outer-join query behind the match page's deck pop-up (#468).
    context = asyncio.run(
        get_match_result_context(
            SyncBackedSession(db),
            season_id=world.season.id,
            match_id=both.id,
            actor_user_id=both.player_one_user_id,
            actor_global_roles=(),
        )
    )

    assert len(context.visible_submissions) == 2
    for submission in context.visible_submissions:
        assert context.current_deck_names[submission.id] == f"Deck {submission.user_id.int}"
        cards = context.submitted_deck_cards[submission.id]
        assert [(card.snapshot.card_name, card.printing.card.name) for card in cards] == [
            ("Lightning Bolt", "Lightning Bolt")
        ]
        assert [card.printing.set_record.code for card in cards] == ["clu"]


def test_an_excluded_testers_match_stays_open_with_only_the_side_they_reported(
    db: Session,
) -> None:
    world = _regular_week(db)
    reported = world.match["reported"]
    [tester_submission] = _submissions(db, reported.id)

    outcome = _report_week_two(db, world)

    result = _result(db, reported.id)
    assert reported.id in outcome.excluded_match_ids
    assert tester_submission.user_id == world.tester.user_id
    assert _submissions(db, reported.id) == [tester_submission]
    assert result is not None
    assert result.status is SeasonMatchResultStatus.PENDING
    # Only the "both" match had sides to submit.
    assert {match_id for match_id, _ in outcome.submissions} == {world.match["both"].id}


def test_an_included_testers_entry_is_confirmed_by_their_opponent(db: Session) -> None:
    world = _regular_week(db)
    reported = world.match["reported"]
    [tester_entry] = _submissions(db, reported.id)

    outcome = _report(
        db,
        world.season,
        now=WEEK_TWO,
        excluded_user_ids=world.excluded_user_ids - {world.tester.user_id},
        random_seed=195,
    )

    result = _result(db, reported.id)
    assert reported.id in outcome.confirmed_match_ids
    assert result is not None
    assert _score(result) == _score(tester_entry)
    [confirmation] = [row for row in _submissions(db, reported.id) if row.id != tester_entry.id]
    assert (confirmation.kind, confirmation.user_id) == (
        SeasonResultSubmissionKind.CONFIRM,
        reported.player_two_user_id,
    )
    assert (reported.id, world.tester.user_id) not in outcome.submissions


def test_excluded_players_matches_stay_open_and_are_listed(db: Session) -> None:
    world = _regular_week(db)
    excluded = world.match["excluded"]

    outcome = _report_week_two(db, world)

    assert outcome.excluded_match_ids == (world.match["reported"].id, excluded.id)
    assert _submissions(db, excluded.id) == []
    assert _result(db, excluded.id) is None
    assert excluded.status is SeasonMatchStatus.SCHEDULED


def test_byes_other_weeks_resolved_and_disputed_matches_are_skipped(db: Session) -> None:
    world = _regular_week(db)
    resolved_or_disputed = [world.match[name] for name in CURRENT_WEEK_MATCHES[3:]]
    statuses_before = [_result(db, match.id).status for match in resolved_or_disputed]  # type: ignore[union-attr]

    outcome = _report_week_two(db, world)

    assert outcome.confirmed_match_ids == (world.match["both"].id,)
    assert outcome.disputed_match_ids == (world.match["disputed"].id,)
    for match in (world.bye, world.past, world.future, *resolved_or_disputed):
        assert _submissions(db, match.id) == []
    assert _result(db, world.past.id) is None
    assert _result(db, world.future.id) is None
    assert [_result(db, match.id).status for match in resolved_or_disputed] == statuses_before  # type: ignore[union-attr]


def test_the_current_round_falls_back_to_the_round_number_without_round_dates(
    db: Session,
) -> None:
    world = _regular_week(db, dated_rounds=False)

    outcome = _report_week_two(db, world)

    assert outcome.confirmed_match_ids == (world.match["both"].id,)
    assert _submissions(db, world.past.id) == []
    assert _submissions(db, world.future.id) == []


def test_nothing_is_reported_between_the_regular_season_and_the_playoffs(db: Session) -> None:
    world = _regular_week(db)

    outcome = _report(db, world.season, now=PRE_PLAYOFFS, random_seed=195)

    assert outcome == WeekResultsOutcome()
    assert _submissions(db, world.match["both"].id) == []


def _seeded_week_scores(seed: int) -> list[tuple[Any, ...]]:
    with _sqlite_db() as db:
        season, players = _base_season(db, 16)
        schedule = _schedule(season, SeasonScheduleKind.REGULAR_SEASON)
        # Numbered 5 but starting in week 2, so only its start date can pick it.
        week_two = _round(schedule, 5, date(2026, 6, 8))
        matches = [
            _match(season, week_two, number, players[2 * number - 2], players[2 * number - 1])
            for number in range(1, 9)
        ]
        _add(db, schedule)
        _add(db, week_two)
        _add(db, *matches)

        outcome = _report(db, season, now=WEEK_TWO, random_seed=seed)

        assert set(outcome.confirmed_match_ids) == {match.id for match in matches}
        for match in matches:
            _assert_valid_best_of_three(match, _result(db, match.id))
        return [_score(_result(db, match.id)) for match in matches]  # type: ignore[arg-type]


def test_the_same_seed_reports_the_same_scores() -> None:
    assert _seeded_week_scores(195) == _seeded_week_scores(195)


def _four_player_bracket(db: Session) -> SimpleNamespace:
    season, players = _base_season(db, 4)
    schedule = _schedule(season, SeasonScheduleKind.PLAYOFF)
    semifinal_round = _round(schedule, 1, date(2026, 9, 1))
    final_round = _round(schedule, 2, date(2026, 9, 8))
    bracket = SeasonPlayoffBracket(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        status=SeasonPlayoffBracketStatus.PUBLISHED,
        size=4,
        generated_at=VERIFIED_AT,
        generated_by_user_id=COMMISSIONER,
    )
    seeds = [
        SeasonPlayoffSeed(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            seed_number=number,
            season_participant_id=player.id,
            user_id=player.user_id,
        )
        for number, player in enumerate(players, start=1)
    ]

    def _placement(number: int, label: str, winner_place: int) -> SeasonPlayoffMatch:
        return SeasonPlayoffMatch(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            schedule_id=schedule.id,
            round_id=final_round.id,
            round_number=2,
            match_number=number,
            label=label,
            bracket_stage="championship" if winner_place == 1 else "placement",
            winner_place=winner_place,
            loser_place=winner_place + 1,
        )

    final = _placement(3, "Final", 1)
    third_place = _placement(4, "3rd Place", 3)
    semifinal_matches = [
        _match(season, semifinal_round, 1, players[0], players[3]),
        _match(season, semifinal_round, 2, players[1], players[2]),
    ]
    semifinals = [
        SeasonPlayoffMatch(
            id=uuid.uuid4(),
            bracket_id=bracket.id,
            schedule_id=schedule.id,
            round_id=semifinal_round.id,
            round_number=1,
            match_number=number,
            label=f"Semifinal {number}",
            bracket_stage="championship",
            match_id=match.id,
            player_one_participant_id=match.player_one_participant_id,
            player_one_user_id=match.player_one_user_id,
            player_two_participant_id=match.player_two_participant_id,
            player_two_user_id=match.player_two_user_id,
            winner_to_match_id=final.id,
            winner_to_slot=slot,
            loser_to_match_id=third_place.id,
            loser_to_slot=slot,
        )
        for number, match, slot in zip(
            (1, 2), semifinal_matches, ("player_one", "player_two"), strict=True
        )
    ]
    _add(db, schedule)
    _add(db, semifinal_round, final_round, bracket)
    _add(db, *seeds, *semifinal_matches, final, third_place)
    _add(db, *semifinals)
    return SimpleNamespace(
        season=season,
        bracket=bracket,
        seeds=seeds,
        semifinal_matches=semifinal_matches,
        final=final,
        third_place=third_place,
    )


def test_each_playoff_call_reports_one_round_and_the_last_round_finalizes_the_bracket(
    db: Session,
) -> None:
    world = _four_player_bracket(db)

    semifinals = _report(db, world.season, now=PLAYOFFS, random_seed=195)

    semifinal_ids = {match.id for match in world.semifinal_matches}
    winners = [_result(db, match.id).winner_user_id for match in world.semifinal_matches]  # type: ignore[union-attr]
    assert set(semifinals.confirmed_match_ids) == semifinal_ids
    assert semifinals.playoffs_finalized is False
    assert [world.final.player_one_user_id, world.final.player_two_user_id] == winners
    assert world.final.match_id is not None
    assert world.third_place.match_id is not None
    # The matches the bracket created in this call wait for the next call.
    assert _submissions(db, world.final.match_id) == []
    assert world.bracket.finalized_at is None

    finals = _report(db, world.season, now=PLAYOFFS, random_seed=195)

    assert set(finals.confirmed_match_ids) == {world.final.match_id, world.third_place.match_id}
    assert finals.playoffs_finalized is True
    assert world.bracket.status is SeasonPlayoffBracketStatus.FINALIZED
    assert world.bracket.champion_user_id == world.final.winner_user_id
    assert world.bracket.finalized_by_user_id == COMMISSIONER
    assert world.season.status is SeasonStatus.COMPLETED
    assert sorted(seed.final_place for seed in world.seeds) == [1, 2, 3, 4]

    assert _report(db, world.season, now=PLAYOFFS, random_seed=195) == WeekResultsOutcome()


def _play_out_bracket(db: Session, world: SimpleNamespace) -> WeekResultsOutcome:
    _report(db, world.season, now=PLAYOFFS, random_seed=195)
    return _report(db, world.season, now=PLAYOFFS, random_seed=195)


def _commissioner_row(db: Session) -> SeasonParticipant:
    statement = select(SeasonParticipant).where(SeasonParticipant.user_id == COMMISSIONER)
    return db.scalars(statement).one()


def test_the_bracket_is_finalized_as_the_earliest_joined_commissioner(db: Session) -> None:
    world = _four_player_bracket(db)
    # Inserted first but joined last, so an unordered load would most likely return it first.
    _commissioner_row(db).joined_at = datetime(2026, 5, 20, 12, 0, tzinfo=UTC)
    earliest_commissioner = uuid.UUID(int=98)
    _add(db, _user(earliest_commissioner))
    _add(
        db,
        SeasonParticipant(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=earliest_commissioner,
            role=SeasonParticipantRole.COMMISSIONER,
            status=SeasonParticipantStatus.ACTIVE,
            joined_via="invite",
            joined_at=datetime(2026, 5, 1, 12, 0, tzinfo=UTC),
        ),
    )

    outcome = _play_out_bracket(db, world)

    finalize_audit = db.scalars(
        select(AuditLog).where(AuditLog.action == "season.playoff_finalize")
    ).one()
    assert outcome.playoffs_finalized is True
    assert world.bracket.finalized_by_user_id == earliest_commissioner
    assert finalize_audit.actor_user_id == earliest_commissioner


def test_equal_join_times_finalize_as_the_lowest_participant_id(db: Session) -> None:
    world = _four_player_bracket(db)
    _commissioner_row(db).joined_at = datetime(2026, 5, 20, 12, 0, tzinfo=UTC)
    joined_at = datetime(2026, 5, 1, 12, 0, tzinfo=UTC)
    # Inserted first and with the lower user id, so only participant-id order picks the other.
    for participant_number, user_number in ((2, 96), (1, 97)):
        _add(db, _user(uuid.UUID(int=user_number)))
        _add(
            db,
            SeasonParticipant(
                id=uuid.UUID(int=participant_number),
                season_id=world.season.id,
                user_id=uuid.UUID(int=user_number),
                role=SeasonParticipantRole.COMMISSIONER,
                status=SeasonParticipantStatus.ACTIVE,
                joined_via="invite",
                joined_at=joined_at,
            ),
        )

    outcome = _play_out_bracket(db, world)

    assert outcome.playoffs_finalized is True
    assert world.bracket.finalized_by_user_id == uuid.UUID(int=97)


def test_the_bracket_is_not_finalized_without_an_active_commissioner(db: Session) -> None:
    world = _four_player_bracket(db)
    _commissioner_row(db).status = SeasonParticipantStatus.REMOVED
    db.flush()

    outcome = _play_out_bracket(db, world)

    assert set(outcome.confirmed_match_ids) == {world.final.match_id, world.third_place.match_id}
    assert outcome.playoffs_finalized is False
    assert world.bracket.finalized_at is None
    assert world.season.status is SeasonStatus.ACTIVE
