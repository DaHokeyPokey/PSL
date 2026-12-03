from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime
from types import SimpleNamespace

import pytest

from app.modules.audit.models import AuditLog
from app.modules.auth.models import GlobalRole
from app.modules.decks.models import SeasonDeck
from app.modules.seasons import playoffs as playoff_services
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
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.seasons.results import (
    MatchResultScore,
    forfeit_match,
    get_match_result_context,
    resolve_match_result,
    submit_match_result,
)
from app.modules.seasons.schemas import MatchResultResponse
from app.modules.seasons.standings import build_regular_season_standings
from app.modules.users.models import User, UserStatus
from tests.support.db_fakes import FakeExecuteResult


class FakeResultsSession:
    def __init__(self, execute_results: list[list[object]]) -> None:
        self.execute_results = execute_results
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        del statement
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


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
) -> SeasonResultSubmission:
    return SeasonResultSubmission(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        user_id=user_id,
        attempt_number=1,
        winner_user_id=winner_user_id,
        player_one_game_wins=player_one_game_wins,
        player_two_game_wins=player_two_game_wins,
        note=note,
        submitted_at=datetime(2099, 6, 2, 12, 0, tzinfo=UTC),
    )


def test_first_result_submission_stays_private_and_does_not_complete_match() -> None:
    actor = _user(username="player-one")
    opponent = _user(username="player-two")
    season = _season(actor.id)
    schedule = _published_schedule(season.id)
    actor_participant = _participant(season_id=season.id, user_id=actor.id)
    opponent_participant = _participant(season_id=season.id, user_id=opponent.id)
    match = _match(
        season=season,
        schedule=schedule,
        player_one=actor_participant,
        player_two=opponent_participant,
    )
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [actor_participant],
            [],
            [],
            [],
        ]
    )

    result = asyncio.run(
        submit_match_result(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            score=MatchResultScore(
                winner_user_id=actor.id,
                player_one_game_wins=2,
                player_two_game_wins=1,
            ),
            note="Close match.",
            request_id="request-123",
            now=datetime(2099, 6, 2, 12, 0, tzinfo=UTC),
        )
    )

    created_result = next(item for item in db.added if isinstance(item, SeasonMatchResult))
    submission = next(item for item in db.added if isinstance(item, SeasonResultSubmission))
    assert result.result is created_result
    assert result.result.status is SeasonMatchResultStatus.PENDING
    assert result.visible_submissions == (submission,)
    assert result.all_submissions == (submission,)
    assert submission.note == "Close match."
    # No deck chosen: the side names none and saves no deck snapshot rows.
    assert (submission.season_deck_id, submission.season_deck_name) == (None, None)
    assert not any(isinstance(item, SeasonResultSubmissionDeckCard) for item in db.added)
    assert match.status is SeasonMatchStatus.SCHEDULED
    assert match.result_activity_started_at == datetime(2099, 6, 2, 12, 0, tzinfo=UTC)
    assert [item for item in db.added if isinstance(item, Notification)] == []
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == ["match.result_submit"]
    assert audit_logs[0].request_id == "request-123"
    assert db.commit_count == 1


@pytest.mark.parametrize("in_catch_up", [False, True])
def test_result_submission_snapshots_selected_season_deck_cards(in_catch_up: bool) -> None:
    actor = _user(username="player-one")
    opponent = _user(username="player-two")
    # A catch-up season takes a past week's result the same way.
    season = _season(actor.id, catch_up=in_catch_up)
    schedule = _published_schedule(season.id)
    actor_participant = _participant(season_id=season.id, user_id=actor.id)
    opponent_participant = _participant(season_id=season.id, user_id=opponent.id)
    match = _match(
        season=season,
        schedule=schedule,
        player_one=actor_participant,
        player_two=opponent_participant,
    )
    deck = SeasonDeck(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        name="Week One Tempo",
        sort_order=0,
    )
    card_printing_id = uuid.uuid4()
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [actor_participant],
            [],
            [],
            [],
            [deck],
            [
                SimpleNamespace(
                    card_printing_id=card_printing_id,
                    card_name="Lightning Bolt",
                    set_code="clu",
                    collector_number="141",
                )
            ],
        ]
    )

    result = asyncio.run(
        submit_match_result(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            score=MatchResultScore(
                winner_user_id=actor.id,
                player_one_game_wins=2,
                player_two_game_wins=1,
            ),
            season_deck_id=deck.id,
            request_id="request-deck",
            now=datetime(2099, 6, 2, 12, 0, tzinfo=UTC),
        )
    )

    submission = next(item for item in db.added if isinstance(item, SeasonResultSubmission))
    snapshot = next(item for item in db.added if isinstance(item, SeasonResultSubmissionDeckCard))
    assert submission.season_deck_id == deck.id
    assert submission.season_deck_name == "Week One Tempo"
    assert snapshot.submission_id == submission.id
    assert snapshot.season_deck_id == deck.id
    assert snapshot.card_printing_id == card_printing_id
    assert snapshot.card_name == "Lightning Bolt"
    assert snapshot.set_code == "clu"
    assert snapshot.collector_number == "141"
    assert result.submitted_deck_cards[submission.id] == (snapshot,)


@pytest.mark.parametrize(
    ("status", "viewer", "shown_submitters", "shown_decks"),
    [
        # Once confirmed, every season member sees both decks played.
        (SeasonMatchResultStatus.CONFIRMED, "member", {"one", "two"}, {"one", "two"}),
        # Before that, a player sees their own deck, never the opponent's submission (D-115).
        (SeasonMatchResultStatus.PENDING, "one", {"one"}, {"one"}),
        # A dispute shows managers both decks and each player only their own (D-115).
        (SeasonMatchResultStatus.DISPUTED, "commissioner", {"one", "two"}, {"one", "two"}),
        (SeasonMatchResultStatus.DISPUTED, "admin", {"one", "two"}, {"one", "two"}),
        (SeasonMatchResultStatus.DISPUTED, "one", {"one", "two"}, {"one"}),
        (SeasonMatchResultStatus.DISPUTED, "two", {"one", "two"}, {"two"}),
    ],
)
def test_match_result_shows_submitted_decks_only_to_allowed_viewers(
    status: SeasonMatchResultStatus,
    viewer: str,
    shown_submitters: set[str],
    shown_decks: set[str],
) -> None:
    users = {name: _user(username=name) for name in ("one", "two", "member", "commissioner", "admin")}
    season = _season(users["commissioner"].id)
    schedule = _published_schedule(season.id)
    participants = {
        name: _participant(
            season_id=season.id,
            user_id=users[name].id,
            role=(
                SeasonParticipantRole.COMMISSIONER
                if name == "commissioner"
                else SeasonParticipantRole.MEMBER
            ),
        )
        for name in ("one", "two", "member", "commissioner")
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
    # The fake session answers with every snapshot row; the service must keep only the ones it may show.
    deck_cards = [
        SimpleNamespace(
            submission_id=submission.id,
            card_printing_id=uuid.uuid4(),
            card_name=f"Card of {name}",
            set_code="clu",
            collector_number="141",
        )
        for name, submission in submissions.items()
    ]
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [participants[viewer]] if viewer in participants else [],
            [result],
            [submissions["one"], submissions["two"]],
            [*deck_cards],
        ]
    )

    context = asyncio.run(
        get_match_result_context(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=users[viewer].id,
            actor_global_roles=(GlobalRole.ADMIN,) if viewer == "admin" else (),
        )
    )
    response = MatchResultResponse.from_context(context).model_dump(mode="json")

    name_by_user_id = {str(user.id): name for name, user in users.items()}
    by_submitter = {
        name_by_user_id[submission["user_id"]]: submission for submission in response["submissions"]
    }
    assert set(by_submitter) == shown_submitters
    assert {
        name for name, submission in by_submitter.items() if submission["submitted_deck"] is not None
    } == shown_decks
    for name in shown_decks:
        card = next(card for card in deck_cards if card.submission_id == submissions[name].id)
        assert by_submitter[name]["submitted_deck"] == {
            "season_deck_id": str(submissions[name].season_deck_id),
            "season_deck_name": f"Deck {name}",
            "cards": [
                {
                    "card_printing_id": str(card.card_printing_id),
                    "card_name": f"Card of {name}",
                    "set_code": "clu",
                    "collector_number": "141",
                }
            ],
        }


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
def test_matching_second_submission_auto_confirms_and_notifies(
    catch_up_state: str, kind: SeasonScheduleKind, monkeypatch: pytest.MonkeyPatch
) -> None:
    _skip_playoff_advance(monkeypatch)
    actor = _user(username="player-two")
    opponent = _user(username="player-one")
    commissioner = _user(username="commish")
    admin = _user(username="admin")
    season = _season_in_state(actor.id, catch_up_state)
    silent = catch_up_state == "in_catch_up" and kind is SeasonScheduleKind.REGULAR_SEASON
    schedule = _published_schedule(season.id, kind)
    actor_participant = _participant(season_id=season.id, user_id=actor.id)
    opponent_participant = _participant(season_id=season.id, user_id=opponent.id)
    commissioner_participant = _participant(
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    match = _match(
        season=season,
        schedule=schedule,
        player_one=opponent_participant,
        player_two=actor_participant,
    )
    existing_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.PENDING,
        attempt_number=1,
    )
    first_submission = _submission(
        season=season,
        schedule=schedule,
        match=match,
        user_id=opponent.id,
        winner_user_id=opponent.id,
        player_one_game_wins=2,
        player_two_game_wins=1,
    )
    # The opponent named a deck and this side names none: the score alone confirms.
    first_submission.season_deck_id = uuid.uuid4()
    first_submission.season_deck_name = "Week One Tempo"
    # Catch-up sends no notifications, so it never looks up the managers to notify.
    manager_lookups: list[list[object]] = (
        [] if silent else [[actor_participant, opponent_participant, commissioner_participant], [admin]]
    )
    regular = kind is SeasonScheduleKind.REGULAR_SEASON
    # A regular-season result looks up the players' rounds for the Weekly Add line: a round 1
    # match, and a round 2 bye for the opponent.
    scheduled = SeasonMatchStatus.SCHEDULED
    weekly_add_lookups: list[list[object]] = (
        [
            [
                (1, match.id, None, opponent.id, actor.id, scheduled),
                (2, uuid.uuid4(), opponent.id, None, None, scheduled),
            ]
        ]
        if regular and not silent
        else []
    )
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [actor_participant],
            [existing_result],
            [],
            [first_submission],
            *manager_lookups,
            *weekly_add_lookups,
            [],
        ]
    )

    result = asyncio.run(
        submit_match_result(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            score=MatchResultScore(
                winner_user_id=opponent.id,
                player_one_game_wins=2,
                player_two_game_wins=1,
            ),
            note=None,
            request_id="request-456",
            now=datetime(2099, 6, 2, 13, 0, tzinfo=UTC),
        )
    )

    assert result.result is existing_result
    assert existing_result.status is SeasonMatchResultStatus.CONFIRMED
    assert existing_result.winner_user_id == opponent.id
    assert existing_result.player_one_game_wins == 2
    assert existing_result.player_two_game_wins == 1
    assert match.status is SeasonMatchStatus.COMPLETED
    assert {
        submission.user_id: submission.season_deck_id for submission in result.visible_submissions
    } == {actor.id: None, opponent.id: first_submission.season_deck_id}
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.type for notification in notifications} == (
        set() if silent else {NotificationType.SYSTEM}
    )
    confirmed = "A match result was confirmed for Season One."
    # The result opens the opponent's Week 1, and their round 2 bye week with it (#451).
    # The submitting player hears about their own Week 1 too (AID-334); a playoff result
    # opens no Weekly Add, so they get no notice of their own submission.
    expected_bodies = (
        {}
        if silent
        else {
            opponent.id: f"{confirmed} Your Week 1 and Week 2 Weekly Adds are open.",
            actor.id: f"{confirmed} Your Week 1 Weekly Add is open.",
            commissioner.id: confirmed,
            admin.id: confirmed,
        }
        if regular
        else {opponent.id: confirmed, commissioner.id: confirmed, admin.id: confirmed}
    )
    assert {
        notification.user_id: notification.body for notification in notifications
    } == expected_bodies
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == [
        "match.result_submit",
        "match.result_auto_confirm",
    ]
    assert db.commit_count == 1


@pytest.mark.parametrize(("catch_up_state", "kind"), CATCH_UP_CASES)
def test_mismatched_second_submission_creates_visible_dispute(
    catch_up_state: str, kind: SeasonScheduleKind
) -> None:
    actor = _user(username="player-two")
    opponent = _user(username="player-one")
    commissioner = _user(username="commish")
    season = _season_in_state(actor.id, catch_up_state)
    silent = catch_up_state == "in_catch_up" and kind is SeasonScheduleKind.REGULAR_SEASON
    schedule = _published_schedule(season.id, kind)
    actor_participant = _participant(season_id=season.id, user_id=actor.id)
    opponent_participant = _participant(season_id=season.id, user_id=opponent.id)
    commissioner_participant = _participant(
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    match = _match(
        season=season,
        schedule=schedule,
        player_one=opponent_participant,
        player_two=actor_participant,
    )
    existing_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.PENDING,
        attempt_number=1,
    )
    first_submission = _submission(
        season=season,
        schedule=schedule,
        match=match,
        user_id=opponent.id,
        winner_user_id=opponent.id,
        player_one_game_wins=2,
        player_two_game_wins=0,
        note="I won.",
    )
    manager_lookups: list[list[object]] = (
        [] if silent else [[actor_participant, opponent_participant, commissioner_participant]]
    )
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [actor_participant],
            [existing_result],
            [],
            [first_submission],
            *manager_lookups,
            [],
        ]
    )

    result = asyncio.run(
        submit_match_result(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            score=MatchResultScore(
                winner_user_id=actor.id,
                player_one_game_wins=1,
                player_two_game_wins=2,
            ),
            note="I won this one.",
            request_id="request-789",
            now=datetime(2099, 6, 2, 14, 0, tzinfo=UTC),
        )
    )

    assert result.result.status is SeasonMatchResultStatus.DISPUTED
    assert result.result.winner_user_id is None
    assert match.status is SeasonMatchStatus.SCHEDULED
    assert {submission.user_id for submission in result.visible_submissions} == {
        actor.id,
        opponent.id,
    }
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.user_id for notification in notifications} == (
        set() if silent else {opponent.id, commissioner.id}
    )
    assert {notification.type for notification in notifications} == (
        set() if silent else {NotificationType.MATCH_DISPUTE}
    )
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == ["match.result_submit", "dispute.create"]


@pytest.mark.parametrize(
    ("actor_kind", "shows_opponent_deck"),
    [("commissioner", True), ("admin", True), ("member", False)],
)
def test_conflicting_submission_response_shows_decks_like_the_match_page(
    actor_kind: str, shows_opponent_deck: bool
) -> None:
    actor = _user(username="player-two")
    opponent = _user(username="player-one")
    # A regular catch-up match sends no notifications, so the session answers only the result lookups.
    season = _season_in_state(actor.id, "in_catch_up")
    schedule = _published_schedule(season.id, SeasonScheduleKind.REGULAR_SEASON)
    # A commissioner or admin can play in the match too; managers see both decks in a dispute (D-115).
    actor_participant = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=(
            SeasonParticipantRole.COMMISSIONER
            if actor_kind == "commissioner"
            else SeasonParticipantRole.MEMBER
        ),
    )
    opponent_participant = _participant(season_id=season.id, user_id=opponent.id)
    match = _match(
        season=season,
        schedule=schedule,
        player_one=opponent_participant,
        player_two=actor_participant,
    )
    existing_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.PENDING,
        attempt_number=1,
    )
    first_submission = _submission(
        season=season,
        schedule=schedule,
        match=match,
        user_id=opponent.id,
        winner_user_id=opponent.id,
        player_one_game_wins=2,
        player_two_game_wins=0,
    )
    first_submission.season_deck_id = uuid.uuid4()
    first_submission.season_deck_name = "Opponent deck"
    actor_deck = SeasonDeck(
        id=uuid.uuid4(), season_id=season.id, user_id=actor.id, name="Actor deck", sort_order=0
    )
    snapshot_row = SimpleNamespace(
        card_printing_id=uuid.uuid4(), card_name="Shock", set_code="clu", collector_number="9"
    )
    opponent_card = SimpleNamespace(
        submission_id=first_submission.id,
        card_printing_id=uuid.uuid4(),
        card_name="Lightning Bolt",
        set_code="clu",
        collector_number="141",
    )
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [actor_participant],
            [existing_result],
            [],
            [first_submission],
            [actor_deck],
            [snapshot_row],
            [opponent_card],
        ]
    )

    context = asyncio.run(
        submit_match_result(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=actor.id,
            actor_global_roles=(GlobalRole.ADMIN,) if actor_kind == "admin" else (),
            score=MatchResultScore(
                winner_user_id=actor.id,
                player_one_game_wins=1,
                player_two_game_wins=2,
            ),
            season_deck_id=actor_deck.id,
            request_id="request-conflict",
            now=datetime(2099, 6, 2, 14, 0, tzinfo=UTC),
        )
    )
    response = MatchResultResponse.from_context(context).model_dump(mode="json")

    assert context.result.status is SeasonMatchResultStatus.DISPUTED
    decks_by_user = {
        submission["user_id"]: submission["submitted_deck"] for submission in response["submissions"]
    }
    assert decks_by_user[str(actor.id)]["season_deck_name"] == "Actor deck"
    assert decks_by_user[str(actor.id)]["cards"][0]["card_name"] == "Shock"
    if shows_opponent_deck:
        assert decks_by_user[str(opponent.id)] == {
            "season_deck_id": str(first_submission.season_deck_id),
            "season_deck_name": "Opponent deck",
            "cards": [
                {
                    "card_printing_id": str(opponent_card.card_printing_id),
                    "card_name": "Lightning Bolt",
                    "set_code": "clu",
                    "collector_number": "141",
                }
            ],
        }
    else:
        # A plain player sees only their own deck until the dispute is resolved.
        assert decks_by_user[str(opponent.id)] is None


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
    one = _user(username="player-one")
    two = _user(username="player-two")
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
    manager_lookups: list[list[object]] = (
        [] if silent else [[one_participant, two_participant, commissioner_participant], []]
    )
    regular = kind is SeasonScheduleKind.REGULAR_SEASON
    # The players' rounds for the Weekly Add line: a round 1 match and no byes.
    weekly_add_lookups: list[list[object]] = (
        [[(1, match.id, None, one.id, two.id, SeasonMatchStatus.SCHEDULED)]]
        if regular and not silent
        else []
    )
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [commissioner_participant],
            [disputed_result],
            [],
            *manager_lookups,
            *weekly_add_lookups,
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
    resolved = "A match result was resolved for Season One."
    # A resolved result opens both players' Week 1 Weekly Add (#451).
    player_body = f"{resolved} Your Week 1 Weekly Add is open." if regular else resolved
    assert {notification.user_id: notification.body for notification in notifications} == (
        {} if silent else {one.id: player_body, two.id: player_body}
    )
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert [audit.action for audit in audit_logs] == ["match.result_correct"]
    assert db.commit_count == 1


@pytest.mark.parametrize(
    ("now", "one_line", "two_line"),
    [
        # Player one's Week 3 (stored week 4) and the round 5 bye week after the empty round 4
        # stay open until round 6 ends on Jul 12; player two's Week 3 until round 4 ends on Jun 28.
        (
            datetime(2099, 6, 16, 15, 0, tzinfo=UTC),
            " Your Week 3 and Week 5 Weekly Adds are open.",
            " Your Week 3 Weekly Add is open.",
        ),
        # A forfeit recorded after Jun 28 has no open Weekly Add to name for player two.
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
    one = _user(username="player-one")
    two = _user(username="player-two")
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
    scheduled = SeasonMatchStatus.SCHEDULED
    db = FakeResultsSession(
        execute_results=[
            [season],
            [match],
            [schedule],
            [commissioner_participant],
            [],
            [],
            [one_participant, two_participant, commissioner_participant],
            [],
            # The players' rounds: this round 3 match; player one has no round 4 match, a round 5
            # bye and a round 6 match against someone else.
            [
                (3, match.id, None, one.id, two.id, scheduled),
                (5, uuid.uuid4(), one.id, None, None, scheduled),
                (6, uuid.uuid4(), None, one.id, uuid.uuid4(), scheduled),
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

    updated = "A match result was updated for Season One."
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.user_id: notification.body for notification in notifications} == {
        one.id: f"{updated}{one_line}",
        two.id: f"{updated}{two_line}",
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
        SimpleNamespace(
            submission_id=submission.id,
            card_printing_id=uuid.uuid4(),
            card_name="Lightning Bolt",
            set_code="clu",
            collector_number="141",
        )
        for submission in submissions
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
            "cards": [
                {
                    "card_printing_id": str(card.card_printing_id),
                    "card_name": "Lightning Bolt",
                    "set_code": "clu",
                    "collector_number": "141",
                }
            ],
        }
        for submission, card in zip(submissions, deck_cards, strict=True)
    ]
