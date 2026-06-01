from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime

from app.modules.audit.models import AuditLog
from app.modules.seasons.models import (
    Notification,
    Season,
    SeasonMatch,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    SeasonVisibility,
    WeekDay,
)
from app.modules.seasons.schedules import (
    ScheduleByeDraft,
    ScheduleMatchDraft,
    create_or_replace_draft_schedule,
    generate_round_robin_draft,
    published_match_edit_blockers,
    set_agreed_match_time,
    validate_round_robin_schedule,
)
from app.modules.users.models import User, UserStatus


class FakeScheduleSession:
    def __init__(self) -> None:
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        del statement
        raise AssertionError("Unexpected query in fake schedule session.")

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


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


class FakeScheduleQuerySession(FakeScheduleSession):
    def __init__(self, execute_results: list[list[object]]) -> None:
        super().__init__()
        self.execute_results = execute_results

    async def execute(self, statement: object) -> FakeExecuteResult:
        del statement
        return FakeExecuteResult(self.execute_results.pop(0))


def _season(actor_user_id: uuid.UUID, **overrides: object) -> Season:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "name": "Season One",
        "description": None,
        "status": SeasonStatus.DRAFT,
        "visibility": SeasonVisibility.PRIVATE,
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


def _participant(season_id: uuid.UUID, user_id: uuid.UUID, index: int) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=SeasonParticipantRole.MEMBER if index else SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )


def test_validate_round_robin_schedule_accepts_odd_count_with_non_scoring_byes() -> None:
    players = tuple(uuid.uuid4() for _ in range(3))

    validation = validate_round_robin_schedule(
        participant_user_ids=players,
        matches=(
            ScheduleMatchDraft(
                round_number=1,
                player_one_user_id=players[0],
                player_two_user_id=players[1],
            ),
            ScheduleMatchDraft(
                round_number=2,
                player_one_user_id=players[0],
                player_two_user_id=players[2],
            ),
            ScheduleMatchDraft(
                round_number=3,
                player_one_user_id=players[1],
                player_two_user_id=players[2],
            ),
        ),
        byes=(
            ScheduleByeDraft(round_number=1, user_id=players[2]),
            ScheduleByeDraft(round_number=2, user_id=players[1]),
            ScheduleByeDraft(round_number=3, user_id=players[0]),
        ),
    )

    assert validation.is_valid is True
    assert validation.expected_rounds == 3
    assert validation.blockers == ()


def test_generate_round_robin_draft_creates_valid_odd_count_schedule_with_byes() -> None:
    players = tuple(uuid.uuid4() for _ in range(5))

    generated = generate_round_robin_draft(participant_user_ids=players)
    validation = validate_round_robin_schedule(
        participant_user_ids=players,
        matches=generated.matches,
        byes=generated.byes,
    )

    assert validation.is_valid is True
    assert validation.expected_rounds == 5
    assert len(generated.matches) == 10
    assert len(generated.byes) == 5
    assert {bye.user_id for bye in generated.byes} == set(players)


def test_validate_round_robin_schedule_detects_invalid_pairings_and_byes() -> None:
    players = tuple(uuid.uuid4() for _ in range(3))

    validation = validate_round_robin_schedule(
        participant_user_ids=players,
        matches=(
            ScheduleMatchDraft(
                round_number=1,
                player_one_user_id=players[0],
                player_two_user_id=players[1],
            ),
            ScheduleMatchDraft(
                round_number=1,
                player_one_user_id=players[0],
                player_two_user_id=players[2],
            ),
            ScheduleMatchDraft(
                round_number=2,
                player_one_user_id=players[1],
                player_two_user_id=players[0],
            ),
        ),
        byes=(ScheduleByeDraft(round_number=1, user_id=players[2]),),
    )

    assert validation.is_valid is False
    assert "double_booked_participant" in validation.blockers
    assert "duplicate_pairing" in validation.blockers
    assert "invalid_bye_count" in validation.blockers
    assert "missing_pairing" in validation.blockers


def test_create_or_replace_draft_schedule_marks_existing_draft_and_persists_rows() -> None:
    actor_user_id = uuid.uuid4()
    players = tuple(uuid.uuid4() for _ in range(3))
    season = _season(actor_user_id)
    participants = tuple(
        _participant(season.id, user_id, index) for index, user_id in enumerate(players)
    )
    existing_draft = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        status=SeasonScheduleStatus.DRAFT,
        version=1,
    )
    db = FakeScheduleSession()

    result = asyncio.run(
        create_or_replace_draft_schedule(
            db,
            season=season,
            participants=participants,
            matches=(
                ScheduleMatchDraft(
                    round_number=1,
                    player_one_user_id=players[0],
                    player_two_user_id=players[1],
                ),
                ScheduleMatchDraft(
                    round_number=2,
                    player_one_user_id=players[0],
                    player_two_user_id=players[2],
                ),
                ScheduleMatchDraft(
                    round_number=3,
                    player_one_user_id=players[1],
                    player_two_user_id=players[2],
                ),
            ),
            byes=(
                ScheduleByeDraft(round_number=1, user_id=players[2]),
                ScheduleByeDraft(round_number=2, user_id=players[1]),
                ScheduleByeDraft(round_number=3, user_id=players[0]),
            ),
            actor_user_id=actor_user_id,
            existing_draft=existing_draft,
            request_id="request-123",
        )
    )

    assert existing_draft.status is SeasonScheduleStatus.REPLACED
    assert existing_draft.replaced_by_user_id == actor_user_id
    assert result.schedule.status is SeasonScheduleStatus.DRAFT
    assert result.schedule.version == 2
    assert len(result.participant_snapshots) == 3
    assert len(result.rounds) == 3
    assert len(result.matches) == 6
    assert sum(1 for match in result.matches if match.is_bye) == 3
    assert {round_record.label for round_record in result.rounds} == {
        "Round 1",
        "Round 2",
        "Round 3",
    }

    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_logs[0].action == "schedule.draft_replace"
    assert audit_logs[0].season_id == season.id
    assert audit_logs[0].request_id == "request-123"
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_published_match_edit_blockers_reject_result_activity_and_resolved_state() -> None:
    season_id = uuid.uuid4()
    schedule_id = uuid.uuid4()
    round_id = uuid.uuid4()
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=schedule_id,
        round_id=round_id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=uuid.uuid4(),
        player_two_user_id=uuid.uuid4(),
        result_activity_started_at=None,
    )

    assert (
        published_match_edit_blockers(
            match=match,
            round_start_date=date(2099, 6, 1),
            now=datetime(2099, 5, 1, tzinfo=UTC),
        )
        == ()
    )

    match.result_activity_started_at = datetime(2099, 5, 2, tzinfo=UTC)
    assert "result_activity_exists" in published_match_edit_blockers(
        match=match,
        round_start_date=date(2099, 6, 1),
        now=datetime(2099, 5, 1, tzinfo=UTC),
    )

    match.result_activity_started_at = None
    match.status = SeasonMatchStatus.COMPLETED
    assert "match_not_scheduled" in published_match_edit_blockers(
        match=match,
        round_start_date=date(2099, 6, 1),
        now=datetime(2099, 5, 1, tzinfo=UTC),
    )

    match.status = SeasonMatchStatus.SCHEDULED
    assert "match_round_not_future" in published_match_edit_blockers(
        match=match,
        round_start_date=date(2099, 5, 1),
        now=datetime(2099, 5, 2, tzinfo=UTC),
    )


def test_set_agreed_match_time_notifies_opponent_managers_and_audits() -> None:
    actor = _user(username="player-one")
    opponent = _user(username="player-two", display_name="Player Two")
    commissioner = _user(username="commish", display_name="Commissioner")
    admin = _user(username="admin", display_name="Admin")
    season = _season(actor.id, status=SeasonStatus.SCHEDULED)
    actor_participant = _participant(season.id, actor.id, 1)
    opponent_participant = _participant(season.id, opponent.id, 2)
    commissioner_participant = _participant(season.id, commissioner.id, 0)
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Round 1",
        round_start_date=date(2099, 6, 1),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=actor_participant.id,
        player_two_participant_id=opponent_participant.id,
        player_one_user_id=actor.id,
        player_two_user_id=opponent.id,
    )
    agreed_time = datetime(2099, 6, 2, 23, 0, tzinfo=UTC)
    db = FakeScheduleQuerySession(
        execute_results=[
            [season],
            [actor_participant],
            [schedule],
            [match],
            [actor_participant, opponent_participant, commissioner_participant],
            [admin],
            [round_record],
            [opponent, actor],
        ]
    )

    result = asyncio.run(
        set_agreed_match_time(
            db,
            season_id=season.id,
            match_id=match.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            agreed_match_time_at=agreed_time,
            request_id="request-123",
        )
    )

    assert result.match.agreed_match_time_at == agreed_time
    assert result.match.agreed_match_time_set_by_user_id == actor.id
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert {notification.user_id for notification in notifications} == {
        opponent.id,
        commissioner.id,
        admin.id,
    }
    assert all(notification.resource_id == match.id for notification in notifications)
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_logs[0].action == "schedule.agreed_time_change"
    assert audit_logs[0].season_id == season.id
    assert audit_logs[0].request_id == "request-123"
    assert db.commit_count == 1
    assert db.rollback_count == 0
