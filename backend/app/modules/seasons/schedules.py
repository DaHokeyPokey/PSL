from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Protocol

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
)


class ScheduleDbSession(Protocol):
    def add(self, value: object) -> None:
        pass

    async def flush(self) -> None:
        pass

    async def commit(self) -> None:
        pass

    async def rollback(self) -> None:
        pass


@dataclass(frozen=True, kw_only=True)
class ScheduleMatchDraft:
    round_number: int
    player_one_user_id: uuid.UUID
    player_two_user_id: uuid.UUID


@dataclass(frozen=True, kw_only=True)
class ScheduleByeDraft:
    round_number: int
    user_id: uuid.UUID


@dataclass(frozen=True, kw_only=True)
class ScheduleValidationResult:
    is_valid: bool
    blockers: tuple[str, ...]
    expected_rounds: int
    expected_pairings: int


@dataclass(frozen=True, kw_only=True)
class CreatedDraftSchedule:
    schedule: SeasonSchedule
    participant_snapshots: tuple[SeasonScheduleParticipant, ...]
    rounds: tuple[SeasonScheduleRound, ...]
    matches: tuple[SeasonMatch, ...]
    validation: ScheduleValidationResult


class ScheduleValidationError(ValueError):
    def __init__(self, blockers: tuple[str, ...]) -> None:
        super().__init__(", ".join(blockers))
        self.blockers = blockers


def _pair_key(first_user_id: uuid.UUID, second_user_id: uuid.UUID) -> tuple[uuid.UUID, uuid.UUID]:
    first, second = sorted((first_user_id, second_user_id), key=str)
    return first, second


def _expected_rounds(participant_count: int) -> int:
    if participant_count < 2:
        return 0
    return participant_count if participant_count % 2 else participant_count - 1


def validate_round_robin_schedule(
    *,
    participant_user_ids: tuple[uuid.UUID, ...],
    matches: tuple[ScheduleMatchDraft, ...],
    byes: tuple[ScheduleByeDraft, ...] = (),
) -> ScheduleValidationResult:
    participants = tuple(participant_user_ids)
    participant_set = set(participants)
    expected_rounds = _expected_rounds(len(participants))
    expected_pairs = {
        _pair_key(first_user_id, second_user_id)
        for index, first_user_id in enumerate(participants)
        for second_user_id in participants[index + 1 :]
    }
    blockers: set[str] = set()

    if len(participants) < 2:
        blockers.add("at_least_two_participants_required")
    if len(participant_set) != len(participants):
        blockers.add("duplicate_participant")

    round_numbers = {entry.round_number for entry in matches} | {
        entry.round_number for entry in byes
    }
    expected_round_numbers = set(range(1, expected_rounds + 1))
    if round_numbers != expected_round_numbers:
        blockers.add("invalid_round_count")

    pair_rounds: dict[tuple[uuid.UUID, uuid.UUID], int] = {}
    booked_by_round: dict[int, set[uuid.UUID]] = {}
    bye_count_by_round: dict[int, int] = {}

    for match in matches:
        if match.round_number < 1:
            blockers.add("invalid_round_number")
        round_bookings = booked_by_round.setdefault(match.round_number, set())
        if (
            match.player_one_user_id not in participant_set
            or match.player_two_user_id not in participant_set
        ):
            blockers.add("unknown_participant")
        if match.player_one_user_id == match.player_two_user_id:
            blockers.add("self_pairing")
        for user_id in (match.player_one_user_id, match.player_two_user_id):
            if user_id in round_bookings:
                blockers.add("double_booked_participant")
            round_bookings.add(user_id)

        pair_key = _pair_key(match.player_one_user_id, match.player_two_user_id)
        if pair_key in pair_rounds:
            blockers.add("duplicate_pairing")
        else:
            pair_rounds[pair_key] = match.round_number

    for bye in byes:
        if bye.round_number < 1:
            blockers.add("invalid_round_number")
        if bye.user_id not in participant_set:
            blockers.add("unknown_participant")
        bye_count_by_round[bye.round_number] = bye_count_by_round.get(bye.round_number, 0) + 1
        round_bookings = booked_by_round.setdefault(bye.round_number, set())
        if bye.user_id in round_bookings:
            blockers.add("double_booked_participant")
        round_bookings.add(bye.user_id)

    expected_byes_per_round = 1 if len(participants) % 2 else 0
    for round_number in expected_round_numbers:
        if bye_count_by_round.get(round_number, 0) != expected_byes_per_round:
            blockers.add("invalid_bye_count")
        if len(booked_by_round.get(round_number, set())) != len(participants):
            blockers.add("incomplete_round")

    if not expected_pairs.issubset(pair_rounds):
        blockers.add("missing_pairing")
    if any(pair_key not in expected_pairs for pair_key in pair_rounds):
        blockers.add("unknown_pairing")

    blocker_tuple = tuple(sorted(blockers))
    return ScheduleValidationResult(
        is_valid=not blocker_tuple,
        blockers=blocker_tuple,
        expected_rounds=expected_rounds,
        expected_pairings=len(expected_pairs),
    )


def _round_start_date(season: Season, round_number: int) -> date | None:
    if season.season_start_date is None:
        return None
    return season.season_start_date + timedelta(weeks=round_number - 1)


def _participant_map(
    participants: tuple[SeasonParticipant, ...],
) -> dict[uuid.UUID, SeasonParticipant]:
    return {
        participant.user_id: participant
        for participant in participants
        if participant.status is SeasonParticipantStatus.ACTIVE
    }


async def create_or_replace_draft_schedule(
    db: ScheduleDbSession,
    *,
    season: Season,
    participants: tuple[SeasonParticipant, ...],
    matches: tuple[ScheduleMatchDraft, ...],
    byes: tuple[ScheduleByeDraft, ...] = (),
    actor_user_id: uuid.UUID,
    existing_draft: SeasonSchedule | None = None,
    request_id: str | None = None,
    now: datetime | None = None,
) -> CreatedDraftSchedule:
    timestamp = now or utc_now()
    active_participants_by_user = _participant_map(participants)
    active_user_ids = tuple(active_participants_by_user)
    validation = validate_round_robin_schedule(
        participant_user_ids=active_user_ids,
        matches=matches,
        byes=byes,
    )
    if not validation.is_valid:
        raise ScheduleValidationError(validation.blockers)

    if existing_draft is not None and existing_draft.status is not SeasonScheduleStatus.DRAFT:
        raise ScheduleValidationError(("existing_schedule_not_draft",))

    try:
        if existing_draft is not None:
            existing_draft.status = SeasonScheduleStatus.REPLACED
            existing_draft.replaced_at = timestamp
            existing_draft.replaced_by_user_id = actor_user_id

        schedule = SeasonSchedule(
            id=uuid.uuid4(),
            season_id=season.id,
            status=SeasonScheduleStatus.DRAFT,
            version=(existing_draft.version + 1 if existing_draft is not None else 1),
            metadata_json={
                "source": "manual_or_generated",
                "round_count": validation.expected_rounds,
                "match_count": len(matches),
                "bye_count": len(byes),
            },
        )
        db.add(schedule)

        participant_snapshots = tuple(
            SeasonScheduleParticipant(
                id=uuid.uuid4(),
                schedule_id=schedule.id,
                season_participant_id=participant.id,
                user_id=participant.user_id,
                display_order=index,
            )
            for index, participant in enumerate(active_participants_by_user.values(), start=1)
        )
        for participant_snapshot in participant_snapshots:
            db.add(participant_snapshot)

        rounds = tuple(
            SeasonScheduleRound(
                id=uuid.uuid4(),
                schedule_id=schedule.id,
                round_number=round_number,
                label=f"Round {round_number}",
                round_start_date=_round_start_date(season, round_number),
            )
            for round_number in range(1, validation.expected_rounds + 1)
        )
        rounds_by_number = {round_record.round_number: round_record for round_record in rounds}
        for round_record in rounds:
            db.add(round_record)

        match_records: list[SeasonMatch] = []
        for match in matches:
            first_participant = active_participants_by_user[match.player_one_user_id]
            second_participant = active_participants_by_user[match.player_two_user_id]
            match_records.append(
                SeasonMatch(
                    id=uuid.uuid4(),
                    season_id=season.id,
                    schedule_id=schedule.id,
                    round_id=rounds_by_number[match.round_number].id,
                    status=SeasonMatchStatus.SCHEDULED,
                    is_bye=False,
                    player_one_participant_id=first_participant.id,
                    player_two_participant_id=second_participant.id,
                    player_one_user_id=first_participant.user_id,
                    player_two_user_id=second_participant.user_id,
                )
            )

        for bye in byes:
            bye_participant = active_participants_by_user[bye.user_id]
            match_records.append(
                SeasonMatch(
                    id=uuid.uuid4(),
                    season_id=season.id,
                    schedule_id=schedule.id,
                    round_id=rounds_by_number[bye.round_number].id,
                    status=SeasonMatchStatus.SCHEDULED,
                    is_bye=True,
                    bye_participant_id=bye_participant.id,
                    bye_user_id=bye_participant.user_id,
                )
            )

        for match_record in match_records:
            db.add(match_record)

        await db.flush()
        audit_action = (
            "schedule.draft_replace" if existing_draft is not None else "schedule.draft_create"
        )
        await write_audit_event(
            db,
            action=audit_action,
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="schedule",
            resource_id=schedule.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "schedule_id": str(schedule.id),
                "version": schedule.version,
                "replaced_schedule_id": str(existing_draft.id) if existing_draft else None,
            },
        )
        await db.commit()
        return CreatedDraftSchedule(
            schedule=schedule,
            participant_snapshots=participant_snapshots,
            rounds=rounds,
            matches=tuple(match_records),
            validation=validation,
        )
    except Exception:
        await db.rollback()
        raise


def published_match_edit_blockers(
    *,
    match: SeasonMatch,
    round_start_date: date | None,
    now: datetime | None = None,
) -> tuple[str, ...]:
    timestamp = now or utc_now()
    today = timestamp.astimezone(UTC).date()
    blockers: list[str] = []

    if match.is_bye:
        blockers.append("bye_not_editable_as_match")
    if match.status is not SeasonMatchStatus.SCHEDULED:
        blockers.append("match_not_scheduled")
    if match.result_activity_started_at is not None:
        blockers.append("result_activity_exists")
    if round_start_date is not None and round_start_date <= today:
        blockers.append("match_round_not_future")

    return tuple(blockers)


__all__ = [
    "CreatedDraftSchedule",
    "ScheduleByeDraft",
    "ScheduleDbSession",
    "ScheduleMatchDraft",
    "ScheduleValidationError",
    "ScheduleValidationResult",
    "create_or_replace_draft_schedule",
    "published_match_edit_blockers",
    "validate_round_robin_schedule",
]
