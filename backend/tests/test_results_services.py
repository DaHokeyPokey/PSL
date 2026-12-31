from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import ANY

import pytest

from app.modules.audit.models import AuditLog
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.cards.services import CardSearchResult
from app.modules.decks.models import SeasonDeck
from app.modules.seasons import playoffs as playoff_services
from app.modules.seasons import results as result_services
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
    WeekDay,
)
from app.modules.seasons.results import (
    MatchResultScore,
    ResultConflictError,
    ResultForbiddenError,
    ResultServiceError,
    ResultValidationError,
    SubmittedDeckCardResult,
    cancel_match,
    confirm_match_result,
    dispute_match_result,
    edit_match_result,
    forfeit_match,
    get_match_result_context,
    get_match_result_view,
    reset_match_result,
    resolve_match_result,
    submit_match_result,
    withdraw_match_result,
)
from app.modules.seasons.schemas import MatchResultResponse
from app.modules.seasons.standings import build_regular_season_standings
from app.modules.users.models import User, UserStatus
from tests.support.db_fakes import FakeExecuteResult
from tests.support.sandbox_fakes import POSTGRESQL_DIALECT
from tests.test_playoff_services import (
    _correct_with_resolve,
    _final_rows,
    _routed_session,
    _semifinal_rewind_rows,
    _silence_result_side_effects,
)


class FakeResultsSession:
    def __init__(self, execute_results: list[Any]) -> None:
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
        values = self.execute_results.pop(0)
        # A callable answers with rows the service has made by then, such as a deck snapshot.
        return FakeExecuteResult(values() if callable(values) else values)

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


ENTERED_AT = datetime(2099, 6, 2, 12, 0, tzinfo=UTC)


def _user(**overrides: object) -> User:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "email": "player@example.com",
        "username": "player",
        "display_name": "Player",
        "password_hash": "$argon2id$hash",
        "status": UserStatus.ACTIVE,
        "email_verified_at": datetime(2099, 5, 1, 12, 0, tzinfo=UTC),
    }
    values.update(overrides)
    return User(**values)


def _season(actor_user_id: uuid.UUID, **overrides: object) -> Season:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "name": "Season One",
        "status": SeasonStatus.SCHEDULED,
        "created_by_user_id": actor_user_id,
        "selected_set_id": uuid.uuid4(),
        "season_start_date": date(2099, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "business_timezone": "America/New_York",
        "season_end_date": date(2099, 8, 31),
        "playoff_start_date": date(2099, 9, 7),
        "playoff_end_date": None,
        "playoff_slots": 4,
        "participant_limit": 8,
        "deck_minimum_size": 40,
        "max_copies_per_card": None,
    }
    values.update(overrides)
    return Season(**values)


def _participant(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    role: SeasonParticipantRole = SeasonParticipantRole.MEMBER,
) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=role,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )


def _published_schedule(
    season_id: uuid.UUID, kind: SeasonScheduleKind = SeasonScheduleKind.REGULAR_SEASON
) -> SeasonSchedule:
    return SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season_id,
        kind=kind,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )


def _match(
    *,
    season: Season,
    schedule: SeasonSchedule,
    player_one: SeasonParticipant,
    player_two: SeasonParticipant,
) -> SeasonMatch:
    return SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=player_one.id,
        player_two_participant_id=player_two.id,
        player_one_user_id=player_one.user_id,
        player_two_user_id=player_two.user_id,
    )


def _round(
    match: SeasonMatch, kind: SeasonScheduleKind, round_number: int = 1
) -> SeasonScheduleRound:
    # A notification names round N Week N, or by its label in the playoffs (#272).
    return SeasonScheduleRound(
        id=match.round_id,
        schedule_id=match.schedule_id,
        round_number=round_number,
        label=(
            f"Round {round_number}"
            if kind is SeasonScheduleKind.REGULAR_SEASON
            else f"Playoff Round {round_number}"
        ),
        round_start_date=date(2099, 6, 1),
    )


def _week(kind: SeasonScheduleKind) -> str:
    return "Week 1" if kind is SeasonScheduleKind.REGULAR_SEASON else "Playoff Round 1"


def _submission(
    *,
    season: Season,
    schedule: SeasonSchedule,
    match: SeasonMatch,
    user_id: uuid.UUID,
    winner_user_id: uuid.UUID,
    player_one_game_wins: int,
    player_two_game_wins: int,
    note: str | None = None,
    kind: SeasonResultSubmissionKind = SeasonResultSubmissionKind.ENTRY,
) -> SeasonResultSubmission:
    return SeasonResultSubmission(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        user_id=user_id,
        attempt_number=1,
        kind=kind,
        winner_user_id=winner_user_id,
        player_one_game_wins=player_one_game_wins,
        player_two_game_wins=player_two_game_wins,
        note=note,
        submitted_at=ENTERED_AT,
        updated_at=ENTERED_AT,
    )


def _printing(
    name: str = "Lightning Bolt", collector_number: str = "141"
) -> tuple[CardPrinting, ScryfallSet]:
    card_set = ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code="clu",
        name="Ravnica: Clue Edition",
        set_type="draft_innovation",
        released_at=date(2024, 2, 23),
        icon_svg_uri="https://svgs.scryfall.io/sets/clu.svg",
        group_code=None,
        group_name=None,
    )
    card = CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        set_id=card_set.id,
        name=name,
        search_name=name.lower(),
        collector_number=collector_number,
        rarity="uncommon",
        mana_cost="{R}",
        cmc=Decimal("1"),
        type_line="Instant",
        oracle_text=f"{name} deals 3 damage to any target.",
        power=None,
        toughness=None,
        colors=["R"],
        color_identity=["R"],
        keywords=[],
        layout="normal",
        image_uris={"small": "https://cards.scryfall.io/small/front/bolt.jpg"},
        finishes=["nonfoil", "foil"],
    )
    return card, card_set


# A row as the submitted deck query returns it: the submission, its deck's current name (None once
# the deck is gone), and one snapshot card with its printing and set.
def _deck_card_row(
    submission_id: uuid.UUID,
    deck_name: str | None,
    name: str = "Lightning Bolt",
    collector_number: str = "141",
) -> tuple[uuid.UUID, str | None, SeasonResultSubmissionDeckCard, CardPrinting, ScryfallSet]:
    card, card_set = _printing(name, collector_number)
    snapshot = SeasonResultSubmissionDeckCard(
        id=uuid.uuid4(),
        submission_id=submission_id,
        card_printing_id=card.id,
        card_name=name,
        set_code=card_set.code,
        collector_number=collector_number,
    )
    return submission_id, deck_name, snapshot, card, card_set


def _bracket_slot(match: SeasonMatch) -> SeasonPlayoffMatch:
    """The bracket row every playoff result write finds before it changes anything (#540)."""
    return SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=uuid.uuid4(),
        schedule_id=match.schedule_id,
        round_number=1,
        match_number=1,
        label="Final",
        bracket_stage="championship",
        match_id=match.id,
    )


def _bracket_lookups(
    match: SeasonMatch,
    status: SeasonPlayoffBracketStatus = SeasonPlayoffBracketStatus.PUBLISHED,
) -> list[list[object]]:
    """The bracket row, then its bracket, which every playoff result write finds first (#593)."""
    slot = _bracket_slot(match)
    bracket = SeasonPlayoffBracket(
        id=slot.bracket_id, season_id=match.season_id, schedule_id=match.schedule_id, status=status
    )
    return [[slot], [bracket]]


def _two_players(
    *, catch_up_state: str = "never", kind: SeasonScheduleKind = SeasonScheduleKind.REGULAR_SEASON
) -> SimpleNamespace:
    """Player One enters against Player Two; a commissioner who doesn't play manages the season."""
    one = _user(username="player-one", display_name="Player One")
    two = _user(username="player-two", display_name="Player Two")
    commissioner = _user(username="commish")
    season = _season_in_state(one.id, catch_up_state)
    schedule = _published_schedule(season.id, kind)
    one_participant = _participant(season_id=season.id, user_id=one.id)
    two_participant = _participant(season_id=season.id, user_id=two.id)
    commissioner_participant = _participant(
        season_id=season.id, user_id=commissioner.id, role=SeasonParticipantRole.COMMISSIONER
    )
    match = _match(
        season=season, schedule=schedule, player_one=one_participant, player_two=two_participant
    )
    # Agreed for the season's first day, so it has started by the time anyone enters (#583).
    match.agreed_match_date = date(2099, 6, 1)
    return SimpleNamespace(
        one=one,
        two=two,
        commissioner=commissioner,
        season=season,
        schedule=schedule,
        one_participant=one_participant,
        two_participant=two_participant,
        commissioner_participant=commissioner_participant,
        match=match,
        bracket_lookups=_bracket_lookups(match) if kind is SeasonScheduleKind.PLAYOFF else [],
        silent=catch_up_state == "in_catch_up" and kind is SeasonScheduleKind.REGULAR_SEASON,
    )


def _pending_result(world: SimpleNamespace) -> SeasonMatchResult:
    return SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=world.schedule.id,
        match_id=world.match.id,
        status=SeasonMatchResultStatus.PENDING,
        attempt_number=1,
    )


def _entry(world: SimpleNamespace, **overrides: Any) -> SeasonResultSubmission:
    values: dict[str, Any] = {
        "season": world.season,
        "schedule": world.schedule,
        "match": world.match,
        "user_id": world.one.id,
        "winner_user_id": world.one.id,
        "player_one_game_wins": 2,
        "player_two_game_wins": 1,
    }
    values.update(overrides)
    return _submission(**values)


def _one_wins(world: SimpleNamespace) -> MatchResultScore:
    return MatchResultScore(
        winner_user_id=world.one.id, player_one_game_wins=2, player_two_game_wins=1
    )


def _rounds_row(
    round_number: int,
    match_id: uuid.UUID,
    *,
    bye_user_id: uuid.UUID | None = None,
    players: tuple[uuid.UUID | None, uuid.UUID | None] = (None, None),
    result: SeasonMatchResultStatus | None = None,
    entry_id: uuid.UUID | None = None,
    agreed_on: date | None = None,
) -> tuple[object, ...]:
    """A row of the players' rounds read that names the Weekly Adds a result opens (#527): a
    regular-season match or bye, its result and entry, and its agreed date."""
    return (
        SeasonScheduleKind.REGULAR_SEASON,
        round_number,
        match_id,
        bye_user_id is not None,
        bye_user_id,
        *players,
        SeasonMatchStatus.SCHEDULED,
        result,
        entry_id,
        agreed_on,
        None,
    )


def _entering(world: SimpleNamespace, *lookups: Any) -> FakeResultsSession:
    """The queries entering takes, with no result or entry yet, then the given lookups."""
    return FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [world.one_participant],
            [],
            [],
            *lookups,
        ]
    )


# After the seats and the Admins, a manager notice reads the commissioner seat holder's roles and
# keys: here the Commissioner role's matches.write, so they still hear of it (#902, AID-952).
_COMMISSIONER_KEYS: list[list[object]] = [[], ["matches.write"]]


def _answering(
    world: SimpleNamespace, result: SeasonMatchResult, *lookups: Any
) -> FakeResultsSession:
    """The queries Player Two's answer takes, with Player One's entry in and its round's start
    date for the deadline (#638), then the lookups."""
    return FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [world.two_participant],
            *world.bracket_lookups,
            [result],
            [_entry(world)],
            [date(2099, 6, 1)],
            *lookups,
        ]
    )


def test_entering_a_result_keeps_the_match_open_and_tells_the_other_player() -> None:
    world = _two_players()
    # The players' rounds: this round 1 match, entered, and a round 2 bye for Player One.
    rounds = [
        _rounds_row(
            1,
            world.match.id,
            players=(world.one.id, world.two.id),
            result=SeasonMatchResultStatus.PENDING,
            entry_id=uuid.uuid4(),
        ),
        _rounds_row(2, uuid.uuid4(), bye_user_id=world.one.id),
    ]
    db = _entering(
        world,
        [date(2099, 6, 1)],
        [_round(world.match, SeasonScheduleKind.REGULAR_SEASON)],
        [world.one, world.two],
        rounds,
        # Their reopened weeks: none (#871).
        [],
        [],
    )

    context = asyncio.run(
        submit_match_result(
            db,
            season_id=world.season.id,
            match_id=world.match.id,
            actor_user_id=world.one.id,
            actor_global_roles=(),
            score=_one_wins(world),
            note="Close match.",
            request_id="request-123",
            now=ENTERED_AT,
        )
    )

    created_result = next(item for item in db.added if isinstance(item, SeasonMatchResult))
    entry = next(item for item in db.added if isinstance(item, SeasonResultSubmission))
    assert context.result is created_result
    assert created_result.status is SeasonMatchResultStatus.PENDING
    assert context.visible_submissions == context.all_submissions == (entry,)
    assert (entry.kind, entry.note, entry.submitted_at, entry.updated_at) == (
        SeasonResultSubmissionKind.ENTRY,
        "Close match.",
        ENTERED_AT,
        ENTERED_AT,
    )
    # No deck chosen: the entry names none and saves no deck snapshot rows.
    assert (entry.season_deck_id, entry.recorded_season_deck_id, entry.season_deck_name) == (
        None,
        None,
        None,
    )
    assert not any(isinstance(item, SeasonResultSubmissionDeckCard) for item in db.added)
    assert world.match.status is SeasonMatchStatus.SCHEDULED
    assert world.match.result_activity_started_at == ENTERED_AT
    # Unanswered, it confirms when the week ends: midnight New York time a week after it began.
    assert context.auto_confirm_at == datetime(2099, 6, 8, 4, 0, tzinfo=UTC)
    notices = [item for item in db.added if isinstance(item, Notification)]
    assert {
        (notice.type, notice.title, notice.actor_user_id) for notice in notices
    } == {(NotificationType.MATCH_RESULT_ENTERED, "Match result entered", world.one.id)}
    # The first entered result opens the Weekly Adds, so both players hear it now (#527); the
    # bye week comes along with Player One's Week 1 (#451).
    assert {notice.user_id: notice.body for notice in notices} == {
        world.two.id: (
            "Player One entered the result of your Week 1 match vs Player One: Player One won"
            " 2-1. Confirm or dispute it by Mon, Jun 8, 12:00 AM EDT."
            " Your Week 1 Weekly Add is open."
        ),
        world.one.id: (
            "You entered the result of your Week 1 match vs Player Two: Player One won 2-1."
            " Your Week 1 and Week 2 Weekly Adds are open."
        ),
    }
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [(audit.action, audit.request_id) for audit in audit_logs] == [
        ("match.result_submit", "request-123")
    ]
    assert db.commit_count == 1


# The match's week starts Jun 1 and ends at midnight New York time a week later.
WEEK_ONE_ENDS = datetime(2099, 6, 8, 4, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    ("entered_at", "auto_confirm_at"),
    [
        (WEEK_ONE_ENDS - timedelta(days=3), WEEK_ONE_ENDS),
        # #582: two minutes before the week ends used to leave the other player two minutes.
        (
            WEEK_ONE_ENDS - timedelta(minutes=2),
            WEEK_ONE_ENDS - timedelta(minutes=2) + timedelta(hours=48),
        ),
        (WEEK_ONE_ENDS + timedelta(days=1), WEEK_ONE_ENDS + timedelta(days=1, hours=48)),
    ],
    ids=["early_in_the_week", "last_minutes_of_the_week", "after_the_week"],
)
def test_the_other_player_always_gets_at_least_48_hours_to_answer_an_entry(
    entered_at: datetime, auto_confirm_at: datetime
) -> None:
    assert (
        result_services.result_auto_confirm_at(
            round_start_date=date(2099, 6, 1), entered_at=entered_at
        )
        == auto_confirm_at
    )


# The job confirms due entries every few minutes; until it runs, the entry still waits (#638).
LATE_ANSWER_TIMES = [WEEK_ONE_ENDS, WEEK_ONE_ENDS + timedelta(minutes=4)]
LATE_ANSWER_IDS = ["at_the_deadline", "before_the_job_runs"]


@pytest.mark.parametrize("answered_at", LATE_ANSWER_TIMES, ids=LATE_ANSWER_IDS)
@pytest.mark.parametrize("answer", [confirm_match_result, dispute_match_result])
def test_an_answer_once_the_deadline_passes_finds_the_entry_confirmed_by_its_deadline(
    answer: Any, answered_at: datetime
) -> None:
    # A late Confirm or Dispute runs the job's own confirmation (#638), so a dispute can no
    # longer turn an overdue result into a dispute, and the answer itself isn't kept.
    world = _two_players()
    result = _pending_result(world)
    participants = [world.one_participant, world.two_participant, world.commissioner_participant]
    notify_lookups = [
        [_round(world.match, SeasonScheduleKind.REGULAR_SEASON)],
        [world.one, world.two],
        participants,
        [],
        *_COMMISSIONER_KEYS,
    ]
    db = _answering(world, result, *notify_lookups, [])

    context = asyncio.run(
        answer(
            db,
            season_id=world.season.id,
            match_id=world.match.id,
            actor_user_id=world.two.id,
            actor_global_roles=(),
            entry_version=ENTERED_AT,
            request_id="request-late",
            now=answered_at,
        )
    )

    assert context.result is result
    assert (
        result.status,
        result.resolution_source,
        result.resolved_by_user_id,
        result.resolved_at,
    ) == (SeasonMatchResultStatus.CONFIRMED, "deadline_confirm", None, answered_at)
    assert (result.winner_user_id, result.player_one_game_wins, result.player_two_game_wins) == (
        world.one.id,
        2,
        1,
    )
    assert world.match.status is SeasonMatchStatus.COMPLETED
    assert not any(isinstance(item, SeasonResultSubmission) for item in db.added)
    assert [submission.kind for submission in context.all_submissions] == [
        SeasonResultSubmissionKind.ENTRY
    ]
    # Everyone hears it confirmed automatically, the late answerer too.
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.user_id: notification.body for notification in notifications} == {
        world.one.id: (
            "The result of your Week 1 match vs Player Two confirmed automatically:"
            " Player One won 2-1."
        ),
        world.two.id: (
            "The result of your Week 1 match vs Player One confirmed automatically:"
            " Player One won 2-1."
        ),
        world.commissioner.id: (
            "The result of the Week 1 match Player One vs Player Two confirmed automatically:"
            " Player One won 2-1."
        ),
    }
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [
        (audit.action, audit.actor_user_id, audit.request_id, audit.metadata_json["reason"])
        for audit in audit_logs
    ] == [("match.result_auto_confirm", None, None, "deadline")]
    assert db.commit_count == 1


@pytest.mark.parametrize("answered_at", LATE_ANSWER_TIMES, ids=LATE_ANSWER_IDS)
@pytest.mark.parametrize("action", ["edit", "withdraw"])
def test_an_entry_past_its_deadline_can_no_longer_be_edited_or_withdrawn(
    action: str, answered_at: datetime
) -> None:
    # The entry has confirmed itself (#638): an edit would push the deadline back, and a
    # withdrawal would undo the result, so both reload the page instead.
    world = _two_players()
    write, _actor, fields = _RESULT_WRITES[action]
    entry = _entry(world)
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [world.one_participant],
            [_pending_result(world)],
            [entry],
            [date(2099, 6, 1)],
        ]
    )

    with pytest.raises(ResultConflictError) as refused:
        asyncio.run(
            write(
                db,
                season_id=world.season.id,
                match_id=world.match.id,
                actor_user_id=world.one.id,
                actor_global_roles=(),
                now=answered_at,
                **fields(world),
            )
        )

    assert (refused.value.status_code, refused.value.code) == (409, "result_entry_changed")
    assert (entry.updated_at, entry.note) == (ENTERED_AT, None)
    assert (db.added, db.commit_count, db.rollback_count) == ([], 0, 1)


@pytest.mark.parametrize(
    ("answer", "kind", "status", "audit_action"),
    [
        (
            confirm_match_result,
            SeasonResultSubmissionKind.CONFIRM,
            SeasonMatchResultStatus.CONFIRMED,
            "match.result_confirm",
        ),
        (
            dispute_match_result,
            SeasonResultSubmissionKind.DISPUTE,
            SeasonMatchResultStatus.DISPUTED,
            "dispute.create",
        ),
    ],
    ids=["confirm", "dispute"],
)
def test_an_answer_after_the_week_ends_is_kept_while_an_edits_48_hours_run(
    answer: Any,
    kind: SeasonResultSubmissionKind,
    status: SeasonMatchResultStatus,
    audit_action: str,
) -> None:
    # Edited two minutes before the week ended, the entry waits 48 hours from the edit (#582),
    # so an answer just after the week ends is still an answer, not a deadline confirmation.
    world = _two_players()
    result = _pending_result(world)
    participants = [world.one_participant, world.two_participant, world.commissioner_participant]
    db = _answering(
        world,
        result,
        [_round(world.match, SeasonScheduleKind.REGULAR_SEASON)],
        [world.one, world.two],
        participants,
        [],
        *_COMMISSIONER_KEYS,
        [],
    )
    edited_at = WEEK_ONE_ENDS - timedelta(minutes=2)
    entry = db.execute_results[5][0]
    entry.updated_at = edited_at

    context = asyncio.run(
        answer(
            db,
            season_id=world.season.id,
            match_id=world.match.id,
            actor_user_id=world.two.id,
            actor_global_roles=(),
            entry_version=edited_at,
            now=WEEK_ONE_ENDS + timedelta(minutes=4),
        )
    )

    assert context.result.status is status
    assert result.resolution_source == (
        "player_confirm" if kind is SeasonResultSubmissionKind.CONFIRM else None
    )
    stored = [item for item in db.added if isinstance(item, SeasonResultSubmission)]
    assert [(submission.kind, submission.user_id) for submission in stored] == [
        (kind, world.two.id)
    ]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [(audit.action, audit.actor_user_id) for audit in audit_logs] == [
        (audit_action, world.two.id)
    ]


@pytest.mark.parametrize("in_catch_up", [False, True])
def test_an_entry_snapshots_the_chosen_season_deck(in_catch_up: bool) -> None:
    # A catch-up season takes a past week's result the same way, silently.
    world = _two_players(catch_up_state="in_catch_up" if in_catch_up else "never")
    deck = SeasonDeck(
        id=uuid.uuid4(),
        season_id=world.season.id,
        user_id=world.one.id,
        name="Week One Tempo",
        sort_order=0,
    )
    # One card of the season's 40: a deck under the minimum is still accepted; the page only
    # warns (#756).
    card, card_set = _printing()
    card_printing_id = card.id

    def snapshot_rows() -> list[object]:
        entry = next(item for item in db.added if isinstance(item, SeasonResultSubmission))
        snapshot = next(
            item for item in db.added if isinstance(item, SeasonResultSubmissionDeckCard)
        )
        return [(entry.id, deck.name, snapshot, card, card_set)]

    # Outside catch-up the notice also reads the players' rounds for the Weekly Adds the entry
    # opens (#527): none here.
    notice_lookups: list[Any] = (
        []
        if in_catch_up
        else [[_round(world.match, SeasonScheduleKind.REGULAR_SEASON)], [world.one, world.two], []]
    )
    db = _entering(
        world, [deck], [(card, card_set)], [date(2099, 6, 1)], *notice_lookups, snapshot_rows
    )

    context = asyncio.run(
        submit_match_result(
            db,
            season_id=world.season.id,
            match_id=world.match.id,
            actor_user_id=world.one.id,
            actor_global_roles=(),
            score=_one_wins(world),
            season_deck_id=deck.id,
            request_id="request-deck",
            now=ENTERED_AT,
        )
    )

    entry = next(item for item in db.added if isinstance(item, SeasonResultSubmission))
    snapshot = next(item for item in db.added if isinstance(item, SeasonResultSubmissionDeckCard))
    # The recorded id outlives the link, which a deck delete clears (#511, D-149).
    assert (entry.season_deck_id, entry.recorded_season_deck_id, entry.season_deck_name) == (
        deck.id,
        deck.id,
        "Week One Tempo",
    )
    assert snapshot.submission_id == entry.id
    assert snapshot.season_deck_id == deck.id
    # The season is locked FOR UPDATE before the deck is read. A deck delete takes the season's
    # key-share lock first, so the two queue on the season and never deadlock (#598).
    statements = [
        str(cast(Any, statement).compile(dialect=POSTGRESQL_DIALECT))
        for statement in db.executed_statements
    ]
    deck_read = next(i for i, sql in enumerate(statements) if "FROM season_decks" in sql)
    assert "FROM seasons" in statements[0]
    assert statements[0].rstrip().endswith(" FOR UPDATE")
    assert deck_read > 0
    assert snapshot.card_printing_id == card_printing_id
    assert (snapshot.card_name, snapshot.set_code, snapshot.collector_number) == (
        "Lightning Bolt",
        "clu",
        "141",
    )
    assert context.submitted_deck_cards[entry.id] == (
        SubmittedDeckCardResult(
            snapshot=snapshot, printing=CardSearchResult(card=card, set_record=card_set)
        ),
    )
    response = MatchResultResponse.from_context(context).model_dump(mode="json")
    assert response["submissions"][0]["submitted_deck"]["current_deck_name"] == "Week One Tempo"
    assert response["submissions"][0]["season_deck_name"] == "Week One Tempo"
    assert len([item for item in db.added if isinstance(item, Notification)]) == (
        0 if in_catch_up else 1
    )


@pytest.mark.parametrize("actor", ["one", "two"])
def test_a_second_entry_is_refused_so_the_player_confirms_or_disputes_instead(actor: str) -> None:
    world = _two_players()
    actor_participant = world.one_participant if actor == "one" else world.two_participant
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [actor_participant],
            [_pending_result(world)],
            [_entry(world)],
        ]
    )

    with pytest.raises(ResultConflictError) as refused:
        asyncio.run(
            submit_match_result(
                db,
                season_id=world.season.id,
                match_id=world.match.id,
                actor_user_id=getattr(world, actor).id,
                actor_global_roles=(),
                score=_one_wins(world),
                now=ENTERED_AT,
            )
        )

    assert (refused.value.status_code, refused.value.code) == (409, "result_already_entered")
    assert db.added == []
    assert db.rollback_count == 1


def _enter_as_player_one(db: FakeResultsSession, world: SimpleNamespace, now: datetime) -> Any:
    return asyncio.run(
        submit_match_result(
            db,
            season_id=world.season.id,
            match_id=world.match.id,
            actor_user_id=world.one.id,
            actor_global_roles=(),
            score=_one_wins(world),
            now=now,
        )
    )


@pytest.mark.parametrize(
    ("agreed_on", "agreed_at", "now"),
    [
        (None, None, ENTERED_AT),
        (date(2099, 6, 2), ENTERED_AT + timedelta(minutes=1), ENTERED_AT),
        # 12:00 AM New York on Jun 3 is 4:00 AM UTC, so UTC's Jun 3 is still too early.
        (date(2099, 6, 3), None, datetime(2099, 6, 3, 3, 59, tzinfo=UTC)),
    ],
    ids=["no_agreement", "before_the_agreed_time", "before_new_york_reaches_the_agreed_date"],
)
def test_an_entry_before_the_match_starts_is_refused_and_opens_no_weekly_add(
    agreed_on: date | None, agreed_at: datetime | None, now: datetime
) -> None:
    # The match page takes a result only once the match starts, and so does the server (#583):
    # an early entry would open the Weekly Adds early and lock the one before it.
    world = _two_players()
    world.match.agreed_match_date, world.match.agreed_match_time_at = agreed_on, agreed_at
    db = _entering(world)

    with pytest.raises(ResultValidationError) as refused:
        _enter_as_player_one(db, world, now)

    assert (refused.value.status_code, refused.value.code, refused.value.message) == (
        422,
        "match_not_started",
        "This match hasn't started yet. Enter its result once it starts.",
    )
    # Nothing is written: no result, no entry, no notice of an open Weekly Add.
    assert (db.added, db.commit_count, db.rollback_count) == ([], 0, 1)
    assert world.match.result_activity_started_at is None


@pytest.mark.parametrize(
    ("agreed_on", "agreed_at"),
    [(date(2099, 6, 2), ENTERED_AT), (date(2099, 6, 2), None)],
    ids=["at_the_agreed_time", "after_12_am_new_york_on_the_agreed_date"],
)
def test_an_entry_once_the_match_starts_is_accepted(
    agreed_on: date, agreed_at: datetime | None
) -> None:
    world = _two_players()
    world.match.agreed_match_date, world.match.agreed_match_time_at = agreed_on, agreed_at
    db = _entering(
        world,
        [date(2099, 6, 1)],
        [_round(world.match, SeasonScheduleKind.REGULAR_SEASON)],
        [world.one, world.two],
        [],
        [],
    )

    context = _enter_as_player_one(db, world, ENTERED_AT)

    entry = next(item for item in db.added if isinstance(item, SeasonResultSubmission))
    assert context.all_submissions == (entry,)
    assert world.match.result_activity_started_at == ENTERED_AT
    assert db.commit_count == 1


# Each result write: the service, who makes it, and its own fields.
_RESULT_WRITES: dict[str, tuple[Any, str, Any]] = {
    "enter": (submit_match_result, "one", lambda world: {"score": _one_wins(world)}),
    "edit": (
        edit_match_result,
        "one",
        lambda world: {"score": _one_wins(world), "entry_version": ENTERED_AT},
    ),
    "withdraw": (withdraw_match_result, "one", lambda world: {"entry_version": ENTERED_AT}),
    "confirm": (confirm_match_result, "two", lambda world: {"entry_version": ENTERED_AT}),
    "dispute": (dispute_match_result, "two", lambda world: {"entry_version": ENTERED_AT}),
    "resolve": (resolve_match_result, "commissioner", lambda world: {"score": _one_wins(world)}),
    "reset": (reset_match_result, "commissioner", lambda world: {}),
    "forfeit": (forfeit_match, "commissioner", lambda world: {"winner_user_id": world.one.id}),
    "cancel": (cancel_match, "commissioner", lambda world: {}),
}


@pytest.mark.parametrize("action", list(_RESULT_WRITES))
@pytest.mark.parametrize("kind", [SeasonScheduleKind.REGULAR_SEASON, SeasonScheduleKind.PLAYOFF])
def test_an_archived_season_refuses_every_result_write(
    action: str, kind: SeasonScheduleKind
) -> None:
    # An archived season is frozen, playoffs included (#533): nothing past the actor's seat is
    # read, and nothing is written.
    world = _two_players(kind=kind)
    world.season.status = SeasonStatus.ARCHIVED
    write, actor, fields = _RESULT_WRITES[action]
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [getattr(world, f"{actor}_participant")],
        ]
    )

    with pytest.raises(ResultValidationError) as refused:
        asyncio.run(
            write(
                db,
                season_id=world.season.id,
                match_id=world.match.id,
                actor_user_id=getattr(world, actor).id,
                actor_global_roles=(),
                **fields(world),
            )
        )

    assert (refused.value.status_code, refused.value.code, refused.value.message) == (
        422,
        "season_archived",
        "Results can't change once the season is archived.",
    )
    assert world.match.status is SeasonMatchStatus.SCHEDULED
    assert (db.added, db.commit_count) == ([], 0)


_COMMISSIONER_WRITES = ["resolve", "reset", "forfeit", "cancel"]


def _commissioner_write(
    action: str, world: SimpleNamespace, db: FakeResultsSession, **overrides: object
) -> Any:
    write, actor, fields = _RESULT_WRITES[action]
    return write(
        db,
        season_id=world.season.id,
        match_id=world.match.id,
        actor_user_id=getattr(world, actor).id,
        actor_global_roles=(),
        **{**fields(world), **overrides},
    )


@pytest.mark.parametrize("action", _COMMISSIONER_WRITES)
@pytest.mark.parametrize(
    ("refusal", "code"),
    [
        ("missing_season", "result_not_found"),
        ("missing_match", "result_not_found"),
        ("unpublished_schedule", "result_not_found"),
        ("not_the_commissioner", "result_permission_denied"),
        ("locked", "regular_season_result_locked"),
    ],
)
def test_a_commissioner_write_refused_at_its_start_rolls_back(
    action: str, refusal: str, code: str
) -> None:
    # A refused forfeit left its transaction open, unlike the other three (#425).
    world = _two_players()
    if refusal == "unpublished_schedule":
        world.schedule.status = SeasonScheduleStatus.DRAFT
    elif refusal == "not_the_commissioner":
        world.commissioner_participant.role = SeasonParticipantRole.MEMBER
    elif refusal == "locked":
        world.season.regular_season_finalized_at = ENTERED_AT
    db = FakeResultsSession(
        execute_results=[
            [] if refusal == "missing_season" else [world.season],
            [] if refusal == "missing_match" else [world.match],
            [world.schedule],
            [world.commissioner_participant],
        ]
    )

    with pytest.raises(ResultServiceError) as refused:
        asyncio.run(_commissioner_write(action, world, db))

    assert refused.value.code == code
    assert world.match.status is SeasonMatchStatus.SCHEDULED
    assert (db.added, db.commit_count, db.rollback_count) == ([], 0, 1)


def test_a_forfeit_won_by_someone_outside_the_match_rolls_back() -> None:
    world = _two_players()
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [world.commissioner_participant],
        ]
    )

    with pytest.raises(ResultValidationError) as refused:
        asyncio.run(
            _commissioner_write("forfeit", world, db, winner_user_id=world.commissioner.id)
        )

    assert refused.value.code == "winner_must_be_match_participant"
    assert (db.added, db.commit_count, db.rollback_count) == ([], 0, 1)


@pytest.mark.parametrize(
    ("action", "overrides"),
    [
        ("resolve", {}),
        ("resolve", {"score": None}),
        ("resolve", {"score": None, "submission_id": uuid.uuid4()}),
        ("reset", {}),
        ("forfeit", {}),
        ("cancel", {}),
    ],
    ids=["resolve", "resolve_without_a_score", "resolve_an_entry", "reset", "forfeit", "cancel"],
)
def test_a_bye_answers_every_commissioner_write_as_a_bye(
    action: str, overrides: dict[str, object]
) -> None:
    # A bye seats nobody as player one or two, so it read as a playoff match still waiting for a
    # player, or as a wrong winner (#425).
    world = _two_players()
    world.match.is_bye = True
    world.match.bye_participant_id = world.one_participant.id
    world.match.bye_user_id = world.one.id
    world.match.player_one_participant_id = world.match.player_two_participant_id = None
    world.match.player_one_user_id = world.match.player_two_user_id = None
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [world.commissioner_participant],
            [],
            [],
        ]
    )

    with pytest.raises(ResultValidationError) as refused:
        asyncio.run(_commissioner_write(action, world, db, **overrides))

    assert (refused.value.status_code, refused.value.code, refused.value.message) == (
        422,
        "bye_not_result_eligible",
        "A bye has no result to enter.",
    )
    assert world.match.status is SeasonMatchStatus.SCHEDULED
    assert (db.commit_count, db.rollback_count) == (0, 1)


@pytest.mark.parametrize("action", _COMMISSIONER_WRITES)
def test_a_playoff_match_waiting_for_a_player_says_so(
    action: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def no_rewind(*args: object, **kwargs: object) -> None:
        return None

    monkeypatch.setattr(result_services, "_rewind_playoff_if_needed", no_rewind)
    world = _two_players(kind=SeasonScheduleKind.PLAYOFF)
    world.match.player_two_participant_id = world.match.player_two_user_id = None
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [world.commissioner_participant],
            *world.bracket_lookups,
            [],
            [],
        ]
    )

    with pytest.raises(ResultValidationError) as refused:
        asyncio.run(_commissioner_write(action, world, db))

    assert (refused.value.code, refused.value.message) == (
        "match_players_required",
        "This playoff match is still waiting for a player. "
        "Enter its result once both players are known.",
    )
    assert (db.commit_count, db.rollback_count) == (0, 1)


def test_a_one_all_score_names_the_best_of_three_rule() -> None:
    world = _two_players()
    tied = MatchResultScore(
        winner_user_id=world.one.id, player_one_game_wins=1, player_two_game_wins=1
    )

    with pytest.raises(ResultValidationError) as refused:
        asyncio.run(
            submit_match_result(
                _entering(world),
                season_id=world.season.id,
                match_id=world.match.id,
                actor_user_id=world.one.id,
                actor_global_roles=(),
                score=tied,
            )
        )

    # The code and message name the reason (#563), not "Result validation failed."
    assert (refused.value.status_code, refused.value.code, refused.value.message) == (
        422,
        "invalid_best_of_three_score",
        "Matches are best of three. Enter a score of 2-0 or 2-1.",
    )


@pytest.mark.parametrize("action", list(_RESULT_WRITES))
def test_a_playoff_match_replaced_in_the_bracket_refuses_every_result_write(action: str) -> None:
    # A correction that rebuilds the next playoff match keeps the old one, cancelled, off the
    # bracket (D-158). With no bracket row pointing at it, its history never changes (#540,
    # D-146): nothing past the bracket lookup is read, and nothing is written.
    world = _two_players(kind=SeasonScheduleKind.PLAYOFF)
    world.match.status = SeasonMatchStatus.CANCELLED
    write, actor, fields = _RESULT_WRITES[action]
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [getattr(world, f"{actor}_participant")],
            [],
        ]
    )

    with pytest.raises(ResultValidationError) as refused:
        asyncio.run(
            write(
                db,
                season_id=world.season.id,
                match_id=world.match.id,
                actor_user_id=getattr(world, actor).id,
                actor_global_roles=(),
                **fields(world),
            )
        )

    assert (refused.value.status_code, refused.value.code, refused.value.message) == (
        422,
        "playoff_result_locked",
        "This playoff match was replaced in the bracket; its result can't change.",
    )
    assert world.match.status is SeasonMatchStatus.CANCELLED
    assert (db.added, db.commit_count) == ([], 0)


@pytest.mark.parametrize("action", list(_RESULT_WRITES))
def test_a_finalized_playoff_bracket_refuses_every_result_write(action: str) -> None:
    # Finalizing the bracket completes the season, so its playoff records and deck stats stop
    # changing, even when the winner stays the same (#593): nothing past the bracket is read,
    # and nothing is written.
    world = _two_players(kind=SeasonScheduleKind.PLAYOFF)
    world.season.status = SeasonStatus.COMPLETED
    write, actor, fields = _RESULT_WRITES[action]
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [getattr(world, f"{actor}_participant")],
            *_bracket_lookups(world.match, SeasonPlayoffBracketStatus.FINALIZED),
        ]
    )

    with pytest.raises(ResultValidationError) as refused:
        asyncio.run(
            write(
                db,
                season_id=world.season.id,
                match_id=world.match.id,
                actor_user_id=getattr(world, actor).id,
                actor_global_roles=(),
                **fields(world),
            )
        )

    assert (refused.value.status_code, refused.value.code, refused.value.message) == (
        422,
        "playoff_bracket_finalized",
        "This playoff result can't change once the season is finalized.",
    )
    assert world.match.status is SeasonMatchStatus.SCHEDULED
    assert (db.added, db.commit_count) == ([], 0)


@pytest.mark.parametrize("answer", [confirm_match_result, dispute_match_result])
@pytest.mark.parametrize("problem", ["changed", "own_entry"])
def test_an_answer_to_a_changed_entry_or_to_ones_own_entry_is_refused(
    answer: Any, problem: str
) -> None:
    world = _two_players()
    actor, participant = (
        (world.two, world.two_participant)
        if problem == "changed"
        else (world.one, world.one_participant)
    )
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [participant],
            [_pending_result(world)],
            [_entry(world)],
        ]
    )

    with pytest.raises((ResultConflictError, ResultForbiddenError)) as refused:
        asyncio.run(
            answer(
                db,
                season_id=world.season.id,
                match_id=world.match.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                # The version this player saw: an earlier one when the entry changed since.
                entry_version=ENTERED_AT - timedelta(minutes=5)
                if problem == "changed"
                else ENTERED_AT,
            )
        )

    if problem == "changed":
        assert (refused.value.status_code, refused.value.code) == (409, "result_entry_changed")
    else:
        assert isinstance(refused.value, ResultForbiddenError)
    assert db.added == []
    assert db.rollback_count == 1


@pytest.mark.parametrize("action", ["edit", "withdraw"])
def test_editing_or_withdrawing_a_version_the_player_no_longer_has_is_refused(action: str) -> None:
    # The player corrected the entry in another tab, so this tab's older version changes nothing
    # (#811): the newer score, note and deck stay, and nobody is told.
    world = _two_players()
    write, _actor, fields = _RESULT_WRITES[action]
    entry = _entry(world)
    corrected_at = ENTERED_AT + timedelta(minutes=5)
    entry.updated_at, entry.note = corrected_at, "Corrected."
    entry.player_two_game_wins = 0
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [world.one_participant],
            [_pending_result(world)],
            [entry],
        ]
    )

    with pytest.raises(ResultConflictError) as refused:
        asyncio.run(
            write(
                db,
                season_id=world.season.id,
                match_id=world.match.id,
                actor_user_id=world.one.id,
                actor_global_roles=(),
                now=corrected_at,
                **fields(world),
            )
        )

    assert (refused.value.status_code, refused.value.code) == (409, "result_entry_changed")
    assert (entry.updated_at, entry.note, entry.player_two_game_wins) == (
        corrected_at,
        "Corrected.",
        0,
    )
    assert (db.added, db.commit_count, db.rollback_count) == ([], 0, 1)


@pytest.mark.parametrize(
    ("status", "viewer", "shown_submitters", "shown_decks"),
    [
        # Once confirmed, every season member sees both decks played.
        (SeasonMatchResultStatus.CONFIRMED, "member", {"one", "two"}, {"one", "two"}),
        # Before that, both players see the entry, and only its author sees its deck (#498, D-115).
        (SeasonMatchResultStatus.PENDING, "one", {"one"}, {"one"}),
        (SeasonMatchResultStatus.PENDING, "two", {"one"}, set()),
        # A member who isn't playing sees nothing yet (#494).
        (SeasonMatchResultStatus.PENDING, "member", set(), set()),
        # A dispute shows managers both decks and each player only their own (D-115).
        (SeasonMatchResultStatus.DISPUTED, "commissioner", {"one", "two"}, {"one", "two"}),
        (SeasonMatchResultStatus.DISPUTED, "admin", {"one", "two"}, {"one", "two"}),
        (SeasonMatchResultStatus.DISPUTED, "one", {"one", "two"}, {"one"}),
        (SeasonMatchResultStatus.DISPUTED, "two", {"one", "two"}, {"two"}),
        # A member who isn't playing sees the disputed scores but no decks (#494).
        (SeasonMatchResultStatus.DISPUTED, "member", {"one", "two"}, set()),
        # A commissioner whose Commissioner role was removed sees what a member sees (#902).
        (SeasonMatchResultStatus.PENDING, "removed", set(), set()),
        (SeasonMatchResultStatus.DISPUTED, "removed", {"one", "two"}, set()),
    ],
)
# Player one may hold a season seat without matches.write: they still see what a player sees (#902).
@pytest.mark.parametrize("one_keeps_a_seat", [False, True])
def test_match_result_shows_submitted_decks_only_to_allowed_viewers(
    status: SeasonMatchResultStatus,
    viewer: str,
    shown_submitters: set[str],
    shown_decks: set[str],
    one_keeps_a_seat: bool,
) -> None:
    names = ("one", "two", "member", "commissioner", "removed", "admin")
    users = {name: _user(username=name) for name in names}
    season = _season(users["commissioner"].id)
    schedule = _published_schedule(season.id)
    seated = {"commissioner", "removed", *(["one"] if one_keeps_a_seat else [])}
    participants = {
        name: _participant(
            season_id=season.id,
            user_id=users[name].id,
            role=(
                SeasonParticipantRole.COMMISSIONER
                if name in seated
                else SeasonParticipantRole.MEMBER
            ),
        )
        for name in names[:-1]
    }
    match = _match(
        season=season,
        schedule=schedule,
        player_one=participants["one"],
        player_two=participants["two"],
    )
    result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=status,
        attempt_number=1,
    )
    submissions = {}
    for name in ("one", "two"):
        submission = _submission(
            season=season,
            schedule=schedule,
            match=match,
            user_id=users[name].id,
            winner_user_id=users["one"].id,
            player_one_game_wins=2,
            player_two_game_wins=1,
        )
        submission.season_deck_id = uuid.uuid4()
        submission.season_deck_name = f"Deck {name}"
        submissions[name] = submission
    pending = status is SeasonMatchResultStatus.PENDING
    if pending:
        # A pending result has player one's entry only.
        del submissions["two"]
    else:
        submissions["two"].kind = SeasonResultSubmissionKind.CONFIRM
    # The fake session answers with every snapshot row; the service must keep only the ones it may show.
    deck_cards = [
        _deck_card_row(submission.id, f"Deck {name}", f"Card of {name}")
        for name, submission in submissions.items()
    ]
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [participants[viewer]] if viewer in participants else [],
            [result],
            # The players' time zones, for the same viewers who see pending entries (D-214).
            *([[]] if viewer not in {"member", "removed"} else []),
            list(submissions.values()),
            # Looked up only for the decks this viewer may see.
            *([[*deck_cards]] if shown_decks else []),
            # The round's start date, for the deadline of an entry the viewer sees (#498).
            *([[date(2099, 6, 1)]] if pending and shown_submitters else []),
        ]
    )

    context = asyncio.run(
        get_match_result_context(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=users[viewer].id,
            actor_global_roles=(GlobalRole.ADMIN,) if viewer == "admin" else (),
            # Every member holds results.write; the Commissioner role adds matches.write.
            actor_permissions=(
                ("results.write", "matches.write") if viewer == "commissioner" else ("results.write",)
            ),
        )
    )
    response = MatchResultResponse.from_context(context).model_dump(mode="json")

    name_by_user_id = {str(user.id): name for name, user in users.items()}
    by_submitter = {
        name_by_user_id[submission["user_id"]]: submission for submission in response["submissions"]
    }
    assert set(by_submitter) == shown_submitters
    assert (context.auto_confirm_at is not None) == (pending and bool(shown_submitters))
    assert {
        name for name, submission in by_submitter.items() if submission["submitted_deck"] is not None
    } == shown_decks
    for name in shown_decks:
        _, _, snapshot, card, _ = next(row for row in deck_cards if row[0] == submissions[name].id)
        assert by_submitter[name]["submitted_deck"] == {
            "season_deck_id": str(submissions[name].season_deck_id),
            "season_deck_name": f"Deck {name}",
            "current_deck_name": f"Deck {name}",
            "cards": [
                {
                    "card_printing_id": str(snapshot.card_printing_id),
                    "card_name": f"Card of {name}",
                    "set_code": "clu",
                    "collector_number": "141",
                    # test_confirmed_result_deck_cards_include_each_printing_summary checks the summary itself.
                    "card": ANY,
                }
            ],
        }
        assert by_submitter[name]["submitted_deck"]["cards"][0]["card"]["id"] == str(card.id)
    # The deck's name now hides with the deck, as the stored name does (#466).
    assert {
        name: submission["current_deck_name"] for name, submission in by_submitter.items()
    } == {name: f"Deck {name}" if name in shown_decks else None for name in by_submitter}


def _result_view(
    db: FakeResultsSession,
    world: SimpleNamespace,
    viewer: User,
    *roles: GlobalRole,
    permissions: tuple[str, ...] = (),
) -> Any:
    return asyncio.run(
        get_match_result_view(
            db,
            season_id=world.season.id,
            match_id=world.match.id,
            actor_user_id=viewer.id,
            actor_global_roles=roles,
            actor_permissions=permissions,
        )
    )


@pytest.mark.parametrize("finalized", [False, True])
def test_a_match_with_no_result_answers_no_result_and_whether_it_is_locked(
    finalized: bool,
) -> None:
    # No result yet is an answer, not a 404 (#740); a published bracket still locks it (#736).
    world = _two_players()
    if finalized:
        world.season.regular_season_finalized_at = ENTERED_AT
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [world.one_participant],
            [],
            [],
        ]
    )

    view = _result_view(db, world, world.one)

    assert view.context is None
    assert view.locked_reason == (
        "Regular-season results can't change once the playoff bracket is published."
        if finalized
        else None
    )
    assert db.execute_results == []


@pytest.mark.parametrize("kind", list(SeasonScheduleKind))
@pytest.mark.parametrize(
    ("viewer", "shown"),
    [
        ("one", True),
        ("two", True),
        ("commissioner", True),
        ("admin", True),
        ("member", False),
        # Manages another season, and only plays in this one.
        ("other_commissioner", False),
        # Keeps this season's seat, but the Commissioner role was removed (#902).
        ("removed_commissioner", False),
    ],
)
def test_a_match_shows_its_players_time_zones_only_to_them_and_the_managers(
    viewer: str, shown: bool, kind: SeasonScheduleKind
) -> None:
    # D-214: the players agree a time with each other, and managers set one for them.
    world = _two_players(kind=kind)
    viewers = {
        "one": (world.one, world.one_participant),
        "two": (world.two, world.two_participant),
        "commissioner": (world.commissioner, world.commissioner_participant),
        "admin": (_user(username="admin"), None),
    }
    if viewer not in viewers:
        member = _user(username=viewer)
        seat = (
            SeasonParticipantRole.COMMISSIONER
            if viewer == "removed_commissioner"
            else SeasonParticipantRole.MEMBER
        )
        viewers[viewer] = (
            member,
            _participant(season_id=world.season.id, user_id=member.id, role=seat),
        )
    actor, participant = viewers[viewer]
    # The later-match check finds the match's bracket row again.
    playoff_rows = [*world.bracket_lookups, world.bracket_lookups[0]] if world.bracket_lookups else []
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [participant] if participant else [],
            [],
            *playoff_rows,
            # Looked up only for who may see them; Player Two never saved a zone.
            *([[(world.two.id, None), (world.one.id, "America/Chicago")]] if shown else []),
        ]
    )

    view = _result_view(
        db,
        world,
        actor,
        *((GlobalRole.ADMIN,) if viewer == "admin" else ()),
        # The Commissioner role's key: the other season's commissioner holds it, the removed one not.
        permissions=("matches.write",) if viewer in {"commissioner", "other_commissioner"} else (),
    )

    assert (view.player_one.user_id, view.player_one.time_zone) == (
        world.one.id,
        "America/Chicago" if shown else None,
    )
    assert (view.player_two.user_id, view.player_two.time_zone) == (world.two.id, None)
    assert db.execute_results == []


def test_a_match_with_an_empty_seat_shows_only_its_one_players_time_zone() -> None:
    world = _two_players()
    world.match.player_two_user_id = None
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [world.one_participant],
            [],
            [(world.one.id, "America/Chicago")],
        ]
    )

    view = _result_view(db, world, world.one)

    assert view.player_one.time_zone == "America/Chicago"
    assert view.player_two is None


def test_a_bye_has_no_players_to_show_a_time_zone_for() -> None:
    world = _two_players()
    world.match.player_one_user_id = world.match.player_two_user_id = None
    world.match.bye_user_id = world.one.id
    db = FakeResultsSession(
        execute_results=[
            [world.season],
            [world.match],
            [world.schedule],
            [world.commissioner_participant],
            [],
        ]
    )

    view = _result_view(db, world, world.commissioner)

    assert (view.player_one, view.player_two) == (None, None)
    assert db.execute_results == []


@pytest.mark.parametrize("missing", ["season", "match", "membership"])
def test_a_match_the_viewer_cant_see_still_answers_not_found(missing: str) -> None:
    world = _two_players()
    outsider = _user(username="outsider")
    rows: dict[str, list[Any]] = {
        "season": [[]],
        "match": [[world.season], []],
        "membership": [[world.season], [world.match], [world.schedule], []],
    }
    db = FakeResultsSession(execute_results=rows[missing])

    with pytest.raises(result_services.ResultNotFoundError):
        asyncio.run(
            get_match_result_view(
                db,
                season_id=world.season.id,
                match_id=world.match.id,
                actor_user_id=outsider.id,
                actor_global_roles=(),
            )
        )


def test_confirmed_result_deck_cards_include_each_printing_summary() -> None:
    users = {name: _user(username=name) for name in ("one", "two", "member")}
    season = _season(users["one"].id)
    schedule = _published_schedule(season.id)
    participants = {
        name: _participant(season_id=season.id, user_id=user.id) for name, user in users.items()
    }
    match = _match(
        season=season,
        schedule=schedule,
        player_one=participants["one"],
        player_two=participants["two"],
    )
    result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
    )
    submission = _submission(
        season=season,
        schedule=schedule,
        match=match,
        user_id=users["one"].id,
        winner_user_id=users["one"].id,
        player_one_game_wins=2,
        player_two_game_wins=1,
    )
    submission.season_deck_id = uuid.uuid4()
    submission.season_deck_name = "Burn"
    row = _deck_card_row(submission.id, "Burn")
    _, _, _, card, card_set = row
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [participants["member"]],
            [result],
            [submission],
            [row],
        ]
    )

    context = asyncio.run(
        get_match_result_context(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=users["member"].id,
            actor_global_roles=(),
        )
    )
    response = MatchResultResponse.from_context(context).model_dump(mode="json")

    # The deck pop-up needs no card search: each snapshot card carries its printing's summary (#468).
    assert response["submissions"][0]["submitted_deck"]["cards"] == [
        {
            "card_printing_id": str(card.id),
            "card_name": "Lightning Bolt",
            "set_code": "clu",
            "collector_number": "141",
            "card": {
                "id": str(card.id),
                "name": "Lightning Bolt",
                "set": {
                    "id": str(card_set.id),
                    "code": "clu",
                    "name": "Ravnica: Clue Edition",
                    "released_at": "2024-02-23",
                    "icon_svg_uri": "https://svgs.scryfall.io/sets/clu.svg",
                    "group_code": None,
                    "group_name": None,
                },
                "collector_number": "141",
                "rarity": "uncommon",
                "mana_cost": "{R}",
                "cmc": "1",
                "type_line": "Instant",
                "oracle_text": "Lightning Bolt deals 3 damage to any target.",
                "power": None,
                "toughness": None,
                "colors": ["R"],
                "color_identity": ["R"],
                "keywords": [],
                "layout": "normal",
                "image_uris": {"small": "https://cards.scryfall.io/small/front/bolt.jpg"},
                "finishes": ["nonfoil", "foil"],
            },
        }
    ]


@pytest.mark.parametrize(
    ("stored_deck_name", "has_cards", "current_deck_name"),
    [
        # Renames come with #466; the stored name stands in for one. The page compares the two names.
        ("Big Burn", True, "Big Burn"),
        ("Burn", True, "Burn"),
        # A deck submitted with no cards still names its deck.
        ("Big Burn", False, "Big Burn"),
        # The deck is gone: the outer join finds no deck.
        (None, True, None),
    ],
)
def test_submitted_deck_carries_the_deck_current_name(
    stored_deck_name: str | None, has_cards: bool, current_deck_name: str | None
) -> None:
    users = {name: _user(username=name) for name in ("one", "two", "member")}
    season = _season(users["one"].id)
    schedule = _published_schedule(season.id)
    participants = {
        name: _participant(season_id=season.id, user_id=user.id) for name, user in users.items()
    }
    match = _match(
        season=season,
        schedule=schedule,
        player_one=participants["one"],
        player_two=participants["two"],
    )
    result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
    )
    with_deck, without_deck = (
        _submission(
            season=season,
            schedule=schedule,
            match=match,
            user_id=users[name].id,
            winner_user_id=users["one"].id,
            player_one_game_wins=2,
            player_two_game_wins=1,
        )
        for name in ("one", "two")
    )
    with_deck.season_deck_id = uuid.uuid4()
    with_deck.season_deck_name = "Burn"
    row = _deck_card_row(with_deck.id, stored_deck_name)
    # The outer join answers a deck with no cards with one row and no snapshot card.
    rows = [row if has_cards else (with_deck.id, stored_deck_name, None, None, None)]
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [participants["member"]],
            [result],
            [with_deck, without_deck],
            [*rows, (without_deck.id, None, None, None, None)],
        ]
    )

    context = asyncio.run(
        get_match_result_context(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=users["member"].id,
            actor_global_roles=(),
        )
    )
    response = MatchResultResponse.from_context(context).model_dump(mode="json")

    decks = {
        submission["id"]: submission["submitted_deck"] for submission in response["submissions"]
    }
    assert decks[str(with_deck.id)]["season_deck_name"] == "Burn"
    assert decks[str(with_deck.id)]["current_deck_name"] == current_deck_name
    assert len(decks[str(with_deck.id)]["cards"]) == (1 if has_cards else 0)
    # No deck submitted: no deck, so no name either.
    assert decks[str(without_deck.id)] is None
    # Each submission carries the deck's name now beside the name it kept (#466).
    names = {
        submission["id"]: (submission["season_deck_name"], submission["current_deck_name"])
        for submission in response["submissions"]
    }
    assert names == {
        str(with_deck.id): ("Burn", current_deck_name),
        str(without_deck.id): (None, None),
    }


def test_a_deleted_decks_submission_still_shows_the_deck_it_stored() -> None:
    # Deleting the deck clears the link (#511); the result keeps the stored name and cards
    # (D-145), and with no deck left there is no name now either.
    users = {name: _user(username=name) for name in ("one", "two", "member")}
    season = _season(users["one"].id)
    schedule = _published_schedule(season.id)
    participants = {
        name: _participant(season_id=season.id, user_id=user.id) for name, user in users.items()
    }
    match = _match(
        season=season,
        schedule=schedule,
        player_one=participants["one"],
        player_two=participants["two"],
    )
    result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
    )
    submission = _submission(
        season=season,
        schedule=schedule,
        match=match,
        user_id=users["one"].id,
        winner_user_id=users["one"].id,
        player_one_game_wins=2,
        player_two_game_wins=1,
    )
    submission.season_deck_id = None
    submission.season_deck_name = "Burn"
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [participants["member"]],
            [result],
            [submission],
            [_deck_card_row(submission.id, None)],
        ]
    )

    context = asyncio.run(
        get_match_result_context(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=users["member"].id,
            actor_global_roles=(),
        )
    )
    [shown] = MatchResultResponse.from_context(context).model_dump(mode="json")["submissions"]

    assert (shown["has_deck"], shown["season_deck_id"], shown["season_deck_name"]) == (
        True,
        None,
        "Burn",
    )
    assert shown["current_deck_name"] is None
    deck = shown["submitted_deck"]
    assert deck is not None
    assert (deck["season_deck_id"], deck["season_deck_name"], deck["current_deck_name"]) == (
        None,
        "Burn",
        None,
    )
    assert [card["card_name"] for card in deck["cards"]] == ["Lightning Bolt"]


# Catch-up silences only regular-season results; playoff results notify as always.
CATCH_UP_CASES = [
    ("never", SeasonScheduleKind.REGULAR_SEASON),
    ("in_catch_up", SeasonScheduleKind.REGULAR_SEASON),
    ("finished", SeasonScheduleKind.REGULAR_SEASON),
    ("in_catch_up", SeasonScheduleKind.PLAYOFF),
]


def _skip_playoff_advance(monkeypatch: pytest.MonkeyPatch) -> None:
    # Advancing the bracket is tested with the playoffs; here only the notifications matter.
    async def advance(*args: object, **kwargs: object) -> None:
        del args, kwargs

    monkeypatch.setattr(playoff_services, "advance_playoff_match_result", advance)


def _season_in_state(actor_user_id: uuid.UUID, catch_up_state: str) -> Season:
    return _season(
        actor_user_id,
        catch_up=catch_up_state != "never",
        catch_up_finished_at=(
            datetime(2099, 6, 1, tzinfo=UTC) if catch_up_state == "finished" else None
        ),
    )


@pytest.mark.parametrize(("catch_up_state", "kind"), CATCH_UP_CASES)
def test_confirming_the_entry_confirms_the_result_and_notifies(
    catch_up_state: str, kind: SeasonScheduleKind, monkeypatch: pytest.MonkeyPatch
) -> None:
    _skip_playoff_advance(monkeypatch)
    world = _two_players(catch_up_state=catch_up_state, kind=kind)
    # A player without a display name is named by username.
    world.one.display_name = None
    admin = _user(username="admin")
    result = _pending_result(world)
    # Player One's entry names a deck and Player Two's confirmation none.
    deck_id = uuid.uuid4()
    regular = kind is SeasonScheduleKind.REGULAR_SEASON
    participants = [world.one_participant, world.two_participant, world.commissioner_participant]
    # Catch-up sends no notifications, so it never looks up the match or managers to notify.
    notify_lookups: list[Any] = (
        []
        if world.silent
        else [
            [_round(world.match, kind)],
            [world.one, world.two],
            participants,
            [admin],
            *_COMMISSIONER_KEYS,
        ]
    )
    db = _answering(world, result, *notify_lookups, [])
    entry = db.execute_results[5 if regular else 7][0]
    entry.season_deck_id = deck_id
    entry.season_deck_name = "Week One Tempo"

    context = asyncio.run(
        confirm_match_result(
            db,
            season_id=world.season.id,
            match_id=world.match.id,
            actor_user_id=world.two.id,
            actor_global_roles=(),
            entry_version=ENTERED_AT,
            request_id="request-456",
            now=datetime(2099, 6, 2, 13, 0, tzinfo=UTC),
        )
    )

    assert context.result is result
    assert (result.status, result.resolution_source, result.resolved_by_user_id) == (
        SeasonMatchResultStatus.CONFIRMED,
        "player_confirm",
        None,
    )
    assert (result.winner_user_id, result.player_one_game_wins, result.player_two_game_wins) == (
        world.one.id,
        2,
        1,
    )
    assert world.match.status is SeasonMatchStatus.COMPLETED
    confirmation = next(item for item in db.added if isinstance(item, SeasonResultSubmission))
    assert (confirmation.kind, confirmation.user_id, confirmation.winner_user_id) == (
        SeasonResultSubmissionKind.CONFIRM,
        world.two.id,
        world.one.id,
    )
    assert {
        submission.user_id: submission.season_deck_id for submission in context.visible_submissions
    } == {world.one.id: deck_id, world.two.id: None}
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.type for notification in notifications} == (
        set() if world.silent else {NotificationType.MATCH_RESULT}
    )
    # Each player reads their own match and opponent; the managers read both players (#272).
    week = _week(kind)
    for_one = f"The result of your {week} match vs Player Two is confirmed: player-one won 2-1."
    for_two = f"The result of your {week} match vs player-one is confirmed: player-one won 2-1."
    for_managers = (
        f"The result of the {week} match player-one vs Player Two is confirmed: player-one won 2-1."
    )
    # The entry opened the Weekly Adds and said so (#527), so the confirmation names none, and
    # the confirming player gets no notice of their own confirmation.
    del for_two, regular
    expected_bodies = (
        {}
        if world.silent
        else {world.one.id: for_one, world.commissioner.id: for_managers, admin.id: for_managers}
    )
    assert {
        notification.user_id: notification.body for notification in notifications
    } == expected_bodies
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [(audit.action, audit.actor_user_id) for audit in audit_logs] == [
        ("match.result_confirm", world.two.id)
    ]
    assert db.commit_count == 1


# The season's commissioner hears of the dispute only while their account holds matches.write: one
# whose Commissioner role was removed keeps the seat, with the member keys only (#902, AID-952).
@pytest.mark.parametrize("commissioner_keys", [["matches.write"], ["results.write"]])
@pytest.mark.parametrize(("catch_up_state", "kind"), CATCH_UP_CASES)
def test_disputing_the_entry_records_the_other_side_for_the_commissioner(
    catch_up_state: str, kind: SeasonScheduleKind, commissioner_keys: list[str]
) -> None:
    world = _two_players(catch_up_state=catch_up_state, kind=kind)
    result = _pending_result(world)
    participants = [world.one_participant, world.two_participant, world.commissioner_participant]
    told = "matches.write" in commissioner_keys
    notify_lookups: list[Any] = (
        []
        if world.silent
        else [
            [_round(world.match, kind)],
            [world.one, world.two],
            participants,
            # No Admins; then the commissioner's roles and keys.
            [],
            [],
            commissioner_keys,
        ]
    )
    db = _answering(world, result, *notify_lookups, [])

    context = asyncio.run(
        dispute_match_result(
            db,
            season_id=world.season.id,
            match_id=world.match.id,
            actor_user_id=world.two.id,
            actor_global_roles=(),
            entry_version=ENTERED_AT,
            note="He conceded game three.",
            request_id="request-789",
            now=datetime(2099, 6, 2, 14, 0, tzinfo=UTC),
        )
    )

    assert context.result.status is SeasonMatchResultStatus.DISPUTED
    assert context.result.winner_user_id is None
    assert world.match.status is SeasonMatchStatus.SCHEDULED
    dispute = next(item for item in db.added if isinstance(item, SeasonResultSubmission))
    # A dispute keeps the disputing player's note and no score.
    assert (dispute.kind, dispute.user_id, dispute.note) == (
        SeasonResultSubmissionKind.DISPUTE,
        world.two.id,
        "He conceded game three.",
    )
    assert (dispute.winner_user_id, dispute.player_one_game_wins, dispute.player_two_game_wins) == (
        None,
        None,
        None,
    )
    assert {submission.user_id for submission in context.visible_submissions} == {
        world.one.id,
        world.two.id,
    }
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.type for notification in notifications} == (
        set() if world.silent else {NotificationType.MATCH_DISPUTE}
    )
    week = _week(kind)
    assert {notification.user_id: notification.body for notification in notifications} == (
        {}
        if world.silent
        else {
            world.one.id: (
                f"The results reported for your {week} match vs Player Two disagree and need review."
            ),
            **(
                {
                    world.commissioner.id: (
                        f"The results reported for the {week} match Player One vs Player Two"
                        " disagree and need review."
                    )
                }
                if told
                else {}
            ),
        }
    )
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [(audit.action, audit.actor_user_id) for audit in audit_logs] == [
        ("dispute.create", world.two.id)
    ]


@pytest.mark.parametrize(
    ("actor_kind", "shows_opponent_deck"),
    [
        ("commissioner", True),
        ("admin", True),
        ("member", False),
        # Keeps the seat, but the Commissioner role was removed: a plain player here (#902).
        ("removed commissioner", False),
    ],
)
def test_a_dispute_response_shows_decks_like_the_match_page(
    actor_kind: str, shows_opponent_deck: bool
) -> None:
    # A regular catch-up match sends no notifications, so the session answers only the lookups.
    world = _two_players(catch_up_state="in_catch_up")
    # A commissioner or admin can play in the match too; managers see both decks in a dispute (D-115).
    if actor_kind.endswith("commissioner"):
        world.two_participant.role = SeasonParticipantRole.COMMISSIONER
    result = _pending_result(world)
    actor_deck = SeasonDeck(
        id=uuid.uuid4(),
        season_id=world.season.id,
        user_id=world.two.id,
        name="Actor deck",
        sort_order=0,
    )
    shock, shock_set = _printing("Shock", "9")
    entry_card: list[Any] = []

    def deck_rows() -> list[object]:
        # Every snapshot row; the service keeps only the ones this viewer may see.
        dispute = next(item for item in db.added if isinstance(item, SeasonResultSubmission))
        snapshot = next(
            item for item in db.added if isinstance(item, SeasonResultSubmissionDeckCard)
        )
        return [*entry_card, (dispute.id, "Actor deck", snapshot, shock, shock_set)]

    db = _answering(world, result, [actor_deck], [(shock, shock_set)], deck_rows)
    entry = db.execute_results[5][0]
    entry.season_deck_id = uuid.uuid4()
    entry.season_deck_name = "Opponent deck"
    entry_card.append(_deck_card_row(entry.id, "Opponent deck"))

    context = asyncio.run(
        dispute_match_result(
            db,
            season_id=world.season.id,
            match_id=world.match.id,
            actor_user_id=world.two.id,
            actor_global_roles=(GlobalRole.ADMIN,) if actor_kind == "admin" else (),
            actor_permissions=("matches.write",) if actor_kind == "commissioner" else (),
            entry_version=ENTERED_AT,
            season_deck_id=actor_deck.id,
            request_id="request-conflict",
            now=datetime(2099, 6, 2, 14, 0, tzinfo=UTC),
        )
    )
    response = MatchResultResponse.from_context(context).model_dump(mode="json")

    assert context.result.status is SeasonMatchResultStatus.DISPUTED
    by_user = {submission["user_id"]: submission for submission in response["submissions"]}
    actor_side, entry_side = by_user[str(world.two.id)], by_user[str(world.one.id)]
    assert actor_side["kind"] == "dispute"
    assert actor_side["season_deck_id"] == str(actor_deck.id)
    # Whoever looks, each side says it chose a deck, but not which one (AID-400).
    assert (actor_side["has_deck"], entry_side["has_deck"]) == (True, True)
    assert actor_side["submitted_deck"]["season_deck_name"] == "Actor deck"
    assert actor_side["submitted_deck"]["cards"][0]["card_name"] == "Shock"
    assert actor_side["submitted_deck"]["cards"][0]["card"]["name"] == "Shock"
    if shows_opponent_deck:
        assert entry_side["season_deck_id"] == str(entry.season_deck_id)
        assert entry_side["season_deck_name"] == "Opponent deck"
        assert entry_side["submitted_deck"] == {
            "season_deck_id": str(entry.season_deck_id),
            "season_deck_name": "Opponent deck",
            "current_deck_name": "Opponent deck",
            "cards": [
                {
                    "card_printing_id": str(entry_card[0][3].id),
                    "card_name": "Lightning Bolt",
                    "set_code": "clu",
                    "collector_number": "141",
                    "card": ANY,
                }
            ],
        }
    else:
        # A plain player sees only their own deck, not even its id or name, until it's resolved.
        assert (
            entry_side["season_deck_id"],
            entry_side["season_deck_name"],
            entry_side["submitted_deck"],
        ) == (None, None, None)


def test_regular_season_standings_use_confirmed_results_only_and_points_formula() -> None:
    alice = _user(username="alice", display_name="Alice")
    bob = _user(username="bob", display_name="Bob")
    carol = _user(username="carol", display_name="Carol")
    season_id = uuid.uuid4()
    participants = (
        (_participant(season_id=season_id, user_id=alice.id), alice),
        (_participant(season_id=season_id, user_id=bob.id), bob),
        (_participant(season_id=season_id, user_id=carol.id), carol),
    )
    first_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=uuid.uuid4(),
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_user_id=alice.id,
        player_two_user_id=bob.id,
    )
    second_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=uuid.uuid4(),
        round_id=uuid.uuid4(),
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=alice.id,
        player_two_user_id=carol.id,
    )
    confirmed = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=first_match.schedule_id,
        match_id=first_match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=alice.id,
        player_one_game_wins=2,
        player_two_game_wins=1,
    )
    disputed = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=second_match.schedule_id,
        match_id=second_match.id,
        status=SeasonMatchResultStatus.DISPUTED,
        attempt_number=1,
        winner_user_id=carol.id,
        player_one_game_wins=0,
        player_two_game_wins=2,
    )

    rows = build_regular_season_standings(
        participants=participants,
        matches=(first_match, second_match),
        results=(confirmed, disputed),
    )

    standings_summary = [
        (row.rank, row.user.username, row.match_record, row.game_wins, row.total_points)
        for row in rows
    ]
    assert standings_summary == [
        (1, "alice", "1-0", 2, 3),
        (2, "bob", "0-1", 1, 1),
        (3, "carol", "0-0", 0, 0),
    ]
    assert all(row.power_ranking == "-" for row in rows)


def test_standings_keep_only_commissioners_who_are_on_the_schedule() -> None:
    played = _user(username="played", display_name="Played")
    on_bye = _user(username="onbye", display_name="On Bye")
    member = _user(username="member", display_name="Member")
    opted_out = _user(username="optedout", display_name="Opted Out")
    season_id = uuid.uuid4()
    commissioner = SeasonParticipantRole.COMMISSIONER
    participants = (
        (_participant(season_id=season_id, user_id=played.id, role=commissioner), played),
        (_participant(season_id=season_id, user_id=on_bye.id, role=commissioner), on_bye),
        (_participant(season_id=season_id, user_id=member.id), member),
        (_participant(season_id=season_id, user_id=opted_out.id, role=commissioner), opted_out),
    )
    matches = (
        SeasonMatch(
            id=uuid.uuid4(),
            season_id=season_id,
            schedule_id=uuid.uuid4(),
            round_id=uuid.uuid4(),
            status=SeasonMatchStatus.SCHEDULED,
            is_bye=False,
            player_one_user_id=played.id,
            player_two_user_id=member.id,
        ),
        SeasonMatch(
            id=uuid.uuid4(),
            season_id=season_id,
            schedule_id=uuid.uuid4(),
            round_id=uuid.uuid4(),
            status=SeasonMatchStatus.SCHEDULED,
            is_bye=True,
            bye_user_id=on_bye.id,
        ),
    )

    rows = build_regular_season_standings(participants=participants, matches=matches, results=())

    assert {row.user.username for row in rows} == {"played", "onbye", "member"}


@pytest.mark.parametrize(("catch_up_state", "kind"), CATCH_UP_CASES)
def test_commissioner_resolution_notifies_unless_a_regular_catch_up_match(
    catch_up_state: str, kind: SeasonScheduleKind, monkeypatch: pytest.MonkeyPatch
) -> None:
    _skip_playoff_advance(monkeypatch)
    one = _user(username="player-one", display_name="Player One")
    two = _user(username="player-two", display_name="Player Two")
    commissioner = _user(username="commish")
    season = _season_in_state(commissioner.id, catch_up_state)
    silent = catch_up_state == "in_catch_up" and kind is SeasonScheduleKind.REGULAR_SEASON
    schedule = _published_schedule(season.id, kind)
    one_participant = _participant(season_id=season.id, user_id=one.id)
    two_participant = _participant(season_id=season.id, user_id=two.id)
    commissioner_participant = _participant(
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    match = _match(
        season=season, schedule=schedule, player_one=one_participant, player_two=two_participant
    )
    disputed_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.DISPUTED,
        attempt_number=1,
    )
    notice_lookups: list[list[object]] = [] if silent else [[_round(match, kind)], [one, two]]
    manager_lookups: list[list[object]] = (
        []
        if silent
        else [[one_participant, two_participant, commissioner_participant], [], *_COMMISSIONER_KEYS]
    )
    # Player One's entry, which Player Two disputed.
    entry = _submission(
        season=season,
        schedule=schedule,
        match=match,
        user_id=one.id,
        winner_user_id=two.id,
        player_one_game_wins=1,
        player_two_game_wins=2,
    )
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [commissioner_participant],
            *([] if kind is SeasonScheduleKind.REGULAR_SEASON else _bracket_lookups(match)),
            [disputed_result],
            [entry],
            # The submitted decks: none.
            [],
            *notice_lookups,
            *manager_lookups,
        ]
    )

    asyncio.run(
        resolve_match_result(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=commissioner.id,
            actor_global_roles=(),
            score=MatchResultScore(
                winner_user_id=one.id, player_one_game_wins=2, player_two_game_wins=1
            ),
            request_id="request-resolve",
            now=datetime(2099, 6, 2, 15, 0, tzinfo=UTC),
        )
    )

    assert disputed_result.status is SeasonMatchResultStatus.CONFIRMED
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.user_id for notification in notifications} == (
        set() if silent else {one.id, two.id}
    )
    assert {notification.type for notification in notifications} == (
        set() if silent else {NotificationType.MATCH_RESULT}
    )
    week = _week(kind)
    # The disputed entry opened the Weekly Adds already (#527), so the resolution names none.
    assert {notification.user_id: notification.body for notification in notifications} == (
        {}
        if silent
        else {
            one.id: (
                f"The result of your {week} match vs Player Two was resolved: Player One won 2-1."
            ),
            two.id: (
                f"The result of your {week} match vs Player One was resolved: Player One won 2-1."
            ),
        }
    )
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == ["match.result_correct"]
    assert db.commit_count == 1


@pytest.mark.parametrize(
    ("now", "one_line", "two_line"),
    [
        # Player one's Week 3 (stored week 4) and the round 5 bye week after the empty round 4
        # stay open until their round 6 match starts on Jul 10; player two's Week 3 until their
        # round 4 match starts on Jun 29 (#527).
        (
            datetime(2099, 6, 16, 15, 0, tzinfo=UTC),
            " Your Week 3 and Week 5 Weekly Adds are open.",
            " Your Week 3 Weekly Add is open.",
        ),
        # A forfeit recorded once player two's next match started has no open Weekly Add to
        # name for them.
        (
            datetime(2099, 6, 29, 15, 0, tzinfo=UTC),
            " Your Week 3 and Week 5 Weekly Adds are open.",
            "",
        ),
    ],
)
def test_a_forfeit_names_the_weekly_adds_it_opens_while_they_are_open(
    now: datetime, one_line: str, two_line: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    _skip_playoff_advance(monkeypatch)
    one = _user(username="player-one", display_name="Player One")
    two = _user(username="player-two", display_name="Player Two")
    commissioner = _user(username="commish")
    season = _season(commissioner.id)
    schedule = _published_schedule(season.id)
    one_participant = _participant(season_id=season.id, user_id=one.id)
    two_participant = _participant(season_id=season.id, user_id=two.id)
    commissioner_participant = _participant(
        season_id=season.id, user_id=commissioner.id, role=SeasonParticipantRole.COMMISSIONER
    )
    match = _match(
        season=season, schedule=schedule, player_one=one_participant, player_two=two_participant
    )
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [commissioner_participant],
            [],
            [],
            [_round(match, SeasonScheduleKind.REGULAR_SEASON, round_number=3)],
            [one, two],
            [one_participant, two_participant, commissioner_participant],
            [],
            *_COMMISSIONER_KEYS,
            # The players' rounds: this round 3 match, forfeit; player one has no round 4 match,
            # a round 5 bye and a round 6 match against someone else, agreed for Jul 10; player
            # two's round 4 match is agreed for Jun 29.
            [
                _rounds_row(
                    3, match.id, players=(one.id, two.id), result=SeasonMatchResultStatus.FORFEIT
                ),
                _rounds_row(5, uuid.uuid4(), bye_user_id=one.id),
                _rounds_row(
                    6, uuid.uuid4(), players=(one.id, uuid.uuid4()), agreed_on=date(2099, 7, 10)
                ),
                _rounds_row(
                    4, uuid.uuid4(), players=(uuid.uuid4(), two.id), agreed_on=date(2099, 6, 29)
                ),
            ],
            [],
        ]
    )

    asyncio.run(
        forfeit_match(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=commissioner.id,
            actor_global_roles=(),
            winner_user_id=one.id,
            now=now,
        )
    )

    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.type for notification in notifications} == {NotificationType.MATCH_RESULT}
    assert {notification.user_id: notification.body for notification in notifications} == {
        one.id: (
            "The result of your Week 3 match vs Player Two was updated: Player One won by forfeit."
            f"{one_line}"
        ),
        two.id: (
            "The result of your Week 3 match vs Player One was updated: Player One won by forfeit."
            f"{two_line}"
        ),
    }


def test_commissioner_resolution_returns_both_submitted_decks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _skip_playoff_advance(monkeypatch)
    one = _user(username="player-one")
    two = _user(username="player-two")
    commissioner = _user(username="commish")
    # A regular catch-up match sends no notifications, so the session answers only the result lookups.
    season = _season_in_state(commissioner.id, "in_catch_up")
    schedule = _published_schedule(season.id, SeasonScheduleKind.REGULAR_SEASON)
    one_participant = _participant(season_id=season.id, user_id=one.id)
    two_participant = _participant(season_id=season.id, user_id=two.id)
    commissioner_participant = _participant(
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    match = _match(
        season=season, schedule=schedule, player_one=one_participant, player_two=two_participant
    )
    disputed_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.DISPUTED,
        attempt_number=1,
    )
    submissions = []
    for user in (one, two):
        submission = _submission(
            season=season,
            schedule=schedule,
            match=match,
            user_id=user.id,
            winner_user_id=one.id,
            player_one_game_wins=2,
            player_two_game_wins=1,
        )
        submission.season_deck_id = uuid.uuid4()
        submission.season_deck_name = f"Deck of {user.username}"
        submissions.append(submission)
    deck_cards = [
        _deck_card_row(submission.id, submission.season_deck_name) for submission in submissions
    ]
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [commissioner_participant],
            [disputed_result],
            [*submissions],
            [*deck_cards],
        ]
    )

    context = asyncio.run(
        resolve_match_result(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=commissioner.id,
            actor_global_roles=(),
            score=MatchResultScore(
                winner_user_id=one.id, player_one_game_wins=2, player_two_game_wins=1
            ),
            request_id="request-resolve",
            now=datetime(2099, 6, 2, 15, 0, tzinfo=UTC),
        )
    )
    response = MatchResultResponse.from_context(context).model_dump(mode="json")

    # The commissioner sees both decks played as soon as the result is resolved.
    assert [submission["submitted_deck"] for submission in response["submissions"]] == [
        {
            "season_deck_id": str(submission.season_deck_id),
            "season_deck_name": submission.season_deck_name,
            "current_deck_name": submission.season_deck_name,
            "cards": [
                {
                    "card_printing_id": str(snapshot.card_printing_id),
                    "card_name": "Lightning Bolt",
                    "set_code": "clu",
                    "collector_number": "141",
                    "card": ANY,
                }
            ],
        }
        for submission, (_, _, snapshot, _, _) in zip(submissions, deck_cards, strict=True)
    ]


@pytest.mark.parametrize(
    ("action", "kind", "expected_type", "body"),
    [
        (
            reset_match_result,
            SeasonScheduleKind.REGULAR_SEASON,
            NotificationType.MATCH_RESULT_RESET,
            "The result of your Week 1 match vs {opponent} was reset. It can be reported again.",
        ),
        (
            cancel_match,
            SeasonScheduleKind.REGULAR_SEASON,
            NotificationType.MATCH_CANCELLED,
            "Your Week 1 match vs {opponent} was cancelled.",
        ),
    ],
    ids=["reset", "cancel"],
)
def test_a_reset_or_cancelled_match_tells_each_player_which_match(
    action: object, kind: SeasonScheduleKind, expected_type: NotificationType, body: str
) -> None:
    # Each outcome has its own type and names the match and opponent (#272).
    one = _user(username="player-one", display_name="Player One")
    two = _user(username="player-two", display_name=None)
    commissioner = _user(username="commish")
    season = _season(commissioner.id)
    schedule = _published_schedule(season.id, kind)
    one_participant = _participant(season_id=season.id, user_id=one.id)
    two_participant = _participant(season_id=season.id, user_id=two.id)
    commissioner_participant = _participant(
        season_id=season.id, user_id=commissioner.id, role=SeasonParticipantRole.COMMISSIONER
    )
    match = _match(
        season=season, schedule=schedule, player_one=one_participant, player_two=two_participant
    )
    confirmed = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=one.id,
        player_one_game_wins=2,
        player_two_game_wins=0,
    )
    # A cancel reads the attempt's submissions before it notifies; a reset does not.
    submissions: list[list[object]] = [[]] if action is cancel_match else []
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [commissioner_participant],
            [confirmed],
            *submissions,
            [_round(match, kind)],
            [one, two],
            [one_participant, two_participant, commissioner_participant],
            [],
            *_COMMISSIONER_KEYS,
        ]
    )

    asyncio.run(
        action(  # type: ignore[operator]
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=commissioner.id,
            actor_global_roles=(),
            now=datetime(2099, 6, 2, 15, 0, tzinfo=UTC),
        )
    )

    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.type for notification in notifications} == {expected_type}
    assert {notification.user_id: notification.body for notification in notifications} == {
        one.id: body.format(opponent="player-two"),
        two.id: body.format(opponent="Player One"),
    }


@pytest.mark.parametrize("undo", ["withdraw", "reset"])
def test_once_the_next_playoff_matchs_entry_is_withdrawn_or_reset_the_match_before_it_can_change(
    monkeypatch: pytest.MonkeyPatch, undo: str
) -> None:
    # Both leave the final's result row (a reset keeps its entry too), and neither blocks
    # correcting the semifinal for good any more (#540): the final is rebuilt with the new
    # winner, and the old one stays, cancelled, with its rows (D-158).
    async def silent(*args: object, **kwargs: object) -> None:
        del args, kwargs

    _silence_result_side_effects(monkeypatch)
    monkeypatch.setattr(result_services, "_notify_other_player", silent)
    rows = _semifinal_rewind_rows()
    final_rows = _final_rows(rows, SeasonMatchResultStatus.PENDING, entry_attempts=(1,))
    # Entered just now, so a withdrawal comes before its deadline (#638).
    cast(SeasonResultSubmission, final_rows[-1]).updated_at = ENTERED_AT
    winner_seat = _participant(season_id=rows["season"].id, user_id=rows["winner"].id)
    db = _routed_session(rows, *final_rows, winner_seat)
    undo_action: Any = withdraw_match_result if undo == "withdraw" else reset_match_result
    actor = rows["winner"] if undo == "withdraw" else rows["commissioner"]
    version = {"entry_version": ENTERED_AT} if undo == "withdraw" else {}

    asyncio.run(
        undo_action(
            db,
            season_id=rows["season"].id,
            match_id=rows["final_match"].id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            now=ENTERED_AT,
            **version,
        )
    )
    asyncio.run(_correct_with_resolve(db, rows))

    new_final = next(item for item in db.added if isinstance(item, SeasonMatch))
    assert rows["semifinal_slot"].winner_user_id == rows["loser"].id
    assert rows["final_slot"].match_id == new_final.id
    assert (new_final.player_one_user_id, new_final.player_two_user_id) == (
        rows["loser"].id,
        rows["other_finalist"].id,
    )
    assert rows["final_match"].status is SeasonMatchStatus.CANCELLED
    assert rows["final_result"].status is SeasonMatchResultStatus.CANCELLED
    assert [
        statement for statement in db.deleted_statements if statement.table is SeasonMatch.__table__
    ] == []
