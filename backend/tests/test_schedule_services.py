from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime

from app.modules.audit.models import AuditLog
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleStatus,
    SeasonStatus,
    SeasonVisibility,
    WeekDay,
)
from app.modules.seasons.schedules import (
    ScheduleByeDraft,
    ScheduleMatchDraft,
    create_or_replace_draft_schedule,
    published_match_edit_blockers,
    validate_round_robin_schedule,
)


class FakeScheduleSession:
    def __init__(self) -> None:
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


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
