from __future__ import annotations

import random
import uuid
from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from typing import Any, Protocol, cast

from sqlalchemy import select

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole
from app.modules.seasons.models import (
    NotificationType,
    Season,
    SeasonInviteStatus,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonResultSubmission,
    SeasonResultSubmissionKind,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.shared import (
    _business_today,
    _commissioner_with_key,
    _date_in_round,
    _load_active_manager_user_ids,
    _load_match_notice,
    _load_pending_invites,
    _notify_user,
    _participant_counts_as_member,
    _round_last_day,
    _round_name,
    format_match_date,
    format_match_time,
)
from app.modules.users.models import User


class ScheduleDbSession(Protocol):
    def add(self, value: object) -> None:
        pass

    async def execute(self, statement: Any) -> Any:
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


@dataclass(frozen=True, kw_only=True)
class GeneratedScheduleDraft:
    matches: tuple[ScheduleMatchDraft, ...]
    byes: tuple[ScheduleByeDraft, ...]


@dataclass(frozen=True, kw_only=True)
class ScheduleResultSummary:
    status: str
    winner_user_id: uuid.UUID | None
    player_one_game_wins: int | None
    player_two_game_wins: int | None
    display_text: str


@dataclass(frozen=True, kw_only=True)
class ScheduleMatchResult:
    match: SeasonMatch
    round: SeasonScheduleRound
    player_one: User | None
    player_two: User | None
    bye_player: User | None
    result_summary: ScheduleResultSummary | None = None


@dataclass(frozen=True, kw_only=True)
class ScheduleResult:
    schedule: SeasonSchedule
    rounds: tuple[SeasonScheduleRound, ...]
    matches: tuple[ScheduleMatchResult, ...]
    validation: ScheduleValidationResult
    warnings: tuple[str, ...] = ()
    # The saved roster in display order, including players an edit left without a fixture.
    participants: tuple[User, ...] = ()


class ScheduleServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class ScheduleNotFoundError(ScheduleServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=404, code="schedule_not_found", message="Schedule not found.")


class ScheduleForbiddenError(ScheduleServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=403,
            code="schedule_permission_denied",
            message="Schedule permission denied.",
        )


class ScheduleDraftExistsError(ScheduleServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="schedule_draft_exists",
            message="A draft schedule already exists. Confirm replacement to discard draft edits.",
        )


class ScheduleValidationError(ScheduleServiceError, ValueError):
    # No default code or message: each refusal names its own reason (#563).
    def __init__(self, blockers: tuple[str, ...], *, code: str, message: str) -> None:
        ScheduleServiceError.__init__(self, status_code=422, code=code, message=message)
        self.blockers = blockers


def _pair_key(first_user_id: uuid.UUID, second_user_id: uuid.UUID) -> tuple[uuid.UUID, uuid.UUID]:
    first, second = sorted((first_user_id, second_user_id), key=str)
    return first, second


def _expected_rounds(participant_count: int) -> int:
    if participant_count < 2:
        return 0
    return participant_count if participant_count % 2 else participant_count - 1


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


_MATCHES_ARCHIVED = "Matches can't change once the season is archived."


def _refuse_archived_season(
    season: Season, *, message: str = "The schedule can't change once the season is archived."
) -> None:
    # An archived season is frozen (#533): its schedule and match times too (#914).
    if season.status is SeasonStatus.ARCHIVED:
        raise ScheduleValidationError(("season_archived",), code="season_archived", message=message)


def generate_round_robin_draft(
    *,
    participant_user_ids: tuple[uuid.UUID, ...],
    shuffle: bool = False,
    random_seed: int | None = None,
) -> GeneratedScheduleDraft:
    players: list[uuid.UUID | None] = list(participant_user_ids)
    if shuffle:
        rng = random.Random(random_seed) if random_seed is not None else random
        rng.shuffle(players)
    if len(players) % 2:
        players.append(None)

    round_count = max(0, len(players) - 1)
    matches: list[ScheduleMatchDraft] = []
    byes: list[ScheduleByeDraft] = []
    rotating = players[:]
    for round_index in range(round_count):
        round_number = round_index + 1
        for pair_index in range(len(rotating) // 2):
            first = rotating[pair_index]
            second = rotating[-(pair_index + 1)]
            if first is None and second is None:
                continue
            if first is None:
                if second is not None:
                    byes.append(ScheduleByeDraft(round_number=round_number, user_id=second))
                continue
            if second is None:
                byes.append(ScheduleByeDraft(round_number=round_number, user_id=first))
                continue
            if round_number % 2:
                player_one_user_id = first
                player_two_user_id = second
            else:
                player_one_user_id = second
                player_two_user_id = first
            matches.append(
                ScheduleMatchDraft(
                    round_number=round_number,
                    player_one_user_id=player_one_user_id,
                    player_two_user_id=player_two_user_id,
                )
            )
        if len(rotating) > 2:
            rotating = [rotating[0], rotating[-1], *rotating[1:-1]]

    return GeneratedScheduleDraft(matches=tuple(matches), byes=tuple(byes))


# What a draft schedule refusal says for each round-robin blocker (#563). The first one present,
# in this order, names the refusal: its code and its message.
_ROUND_ROBIN_BLOCKER_MESSAGES = {
    "at_least_two_participants_required": "A schedule needs at least 2 active players.",
    "duplicate_participant": "A player is listed twice. Refresh the page and try again.",
    "unknown_participant": "Every player on the schedule must be an active player in this season.",
    "unknown_pairing": "A match pairs someone who isn't an active player in this season.",
    "self_pairing": "A player can't play against themselves.",
    "double_booked_participant": "A player has more than one match or bye in the same week.",
    "duplicate_pairing": "Two players meet more than once on this schedule.",
    "missing_pairing": "Every player must meet every other player once.",
    "invalid_round_number": "Weeks are numbered from 1.",
    "invalid_round_count": "This schedule has the wrong number of weeks for its players.",
    "invalid_bye_count": (
        "Each week needs one bye when the number of players is odd, and none when it is even."
    ),
    "incomplete_round": "Every player needs a match or a bye each week.",
}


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


async def _load_season(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    for_update: bool = False,
) -> Season | None:
    statement = select(Season).where(Season.id == season_id)
    if for_update:
        # The session may already hold a copy of this row from before the lock.
        statement = statement.with_for_update().execution_options(populate_existing=True)
    result = await db.execute(statement)
    return cast(Season | None, result.scalars().first())


async def _load_active_participant(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> SeasonParticipant | None:
    result = await db.execute(
        select(SeasonParticipant).where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.user_id == user_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
    )
    return cast(SeasonParticipant | None, result.scalars().first())


async def _load_active_participants(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
) -> tuple[SeasonParticipant, ...]:
    result = await db.execute(
        select(SeasonParticipant)
        .where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(SeasonParticipant.joined_at.asc(), SeasonParticipant.id.asc())
    )
    return tuple(cast(list[SeasonParticipant], result.scalars().all()))


async def _load_schedule_players(
    db: ScheduleDbSession,
    *,
    season: Season,
) -> tuple[SeasonParticipant, ...]:
    participants = await _load_active_participants(db, season_id=season.id)
    return tuple(
        participant
        for participant in participants
        if _participant_counts_as_member(season, participant)
    )


async def _require_member_or_admin(
    db: ScheduleDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> SeasonParticipant | None:
    actor_participant = await _load_active_participant(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    )
    if actor_participant is None and not _is_admin(actor_global_roles):
        raise ScheduleNotFoundError()
    return actor_participant


async def _require_commissioner_or_admin(
    db: ScheduleDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> SeasonParticipant | None:
    actor_participant = await _require_member_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    if (
        actor_participant is not None
        and actor_participant.role is not SeasonParticipantRole.COMMISSIONER
        and not _is_admin(actor_global_roles)
    ):
        raise ScheduleForbiddenError()
    return actor_participant


async def _require_draft_schedule_reader(
    db: ScheduleDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...],
) -> SeasonParticipant | None:
    actor_participant = await _require_member_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    if _is_admin(actor_global_roles):
        return actor_participant
    if actor_participant is None:
        return None
    if _commissioner_with_key(actor_participant, actor_permissions, "schedule.write"):
        return actor_participant
    if season.status is SeasonStatus.SCHEDULED:
        return actor_participant
    raise ScheduleForbiddenError()


async def _load_schedule_by_status(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    status: SeasonScheduleStatus,
    kind: SeasonScheduleKind = SeasonScheduleKind.REGULAR_SEASON,
    for_update: bool = False,
) -> SeasonSchedule | None:
    statement = select(SeasonSchedule).where(
        SeasonSchedule.season_id == season_id,
        SeasonSchedule.kind == kind,
        SeasonSchedule.status == status,
    )
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(SeasonSchedule | None, result.scalars().first())


async def _load_schedule_rounds(
    db: ScheduleDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonScheduleRound, ...]:
    result = await db.execute(
        select(SeasonScheduleRound)
        .where(SeasonScheduleRound.schedule_id == schedule_id)
        .order_by(SeasonScheduleRound.round_number.asc())
    )
    return tuple(cast(list[SeasonScheduleRound], result.scalars().all()))


async def _load_schedule_participants(
    db: ScheduleDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonScheduleParticipant, ...]:
    result = await db.execute(
        select(SeasonScheduleParticipant)
        .where(SeasonScheduleParticipant.schedule_id == schedule_id)
        .order_by(SeasonScheduleParticipant.display_order.asc())
    )
    return tuple(cast(list[SeasonScheduleParticipant], result.scalars().all()))


async def _load_schedule_matches(
    db: ScheduleDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonMatch, ...]:
    result = await db.execute(select(SeasonMatch).where(SeasonMatch.schedule_id == schedule_id))
    return tuple(cast(list[SeasonMatch], result.scalars().all()))


async def _load_match(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    schedule_id: uuid.UUID | None,
    match_id: uuid.UUID,
    for_update: bool = False,
) -> SeasonMatch | None:
    statement = select(SeasonMatch).where(
        SeasonMatch.id == match_id,
        SeasonMatch.season_id == season_id,
    )
    # None looks the match up in any of the season's schedules.
    if schedule_id is not None:
        statement = statement.where(SeasonMatch.schedule_id == schedule_id)
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(SeasonMatch | None, result.scalars().first())


async def _load_schedule_by_id(
    db: ScheduleDbSession,
    *,
    schedule_id: uuid.UUID,
) -> SeasonSchedule | None:
    result = await db.execute(select(SeasonSchedule).where(SeasonSchedule.id == schedule_id))
    return cast(SeasonSchedule | None, result.scalars().first())


async def _load_round_by_number(
    db: ScheduleDbSession,
    *,
    schedule_id: uuid.UUID,
    round_number: int,
) -> SeasonScheduleRound | None:
    result = await db.execute(
        select(SeasonScheduleRound).where(
            SeasonScheduleRound.schedule_id == schedule_id,
            SeasonScheduleRound.round_number == round_number,
        )
    )
    return cast(SeasonScheduleRound | None, result.scalars().first())


async def _load_round_by_id(
    db: ScheduleDbSession,
    *,
    round_id: uuid.UUID,
) -> SeasonScheduleRound | None:
    result = await db.execute(select(SeasonScheduleRound).where(SeasonScheduleRound.id == round_id))
    return cast(SeasonScheduleRound | None, result.scalars().first())


async def _load_active_participant_by_user(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> SeasonParticipant | None:
    return await _load_active_participant(db, season_id=season_id, user_id=user_id)


async def _load_users_by_ids(
    db: ScheduleDbSession,
    *,
    user_ids: set[uuid.UUID],
) -> dict[uuid.UUID, User]:
    if not user_ids:
        return {}
    result = await db.execute(select(User).where(User.id.in_(user_ids)))
    users = cast(list[User], result.scalars().all())
    return {user.id: user for user in users}


def _validation_from_records(
    *,
    participant_user_ids: tuple[uuid.UUID, ...],
    rounds_by_id: dict[uuid.UUID, SeasonScheduleRound],
    matches: tuple[SeasonMatch, ...],
) -> ScheduleValidationResult:
    match_drafts: list[ScheduleMatchDraft] = []
    bye_drafts: list[ScheduleByeDraft] = []
    for match in matches:
        round_record = rounds_by_id.get(match.round_id)
        if round_record is None:
            continue
        if match.is_bye:
            if match.bye_user_id is not None:
                bye_drafts.append(
                    ScheduleByeDraft(
                        round_number=round_record.round_number,
                        user_id=match.bye_user_id,
                    )
                )
            continue
        if match.player_one_user_id is not None and match.player_two_user_id is not None:
            match_drafts.append(
                ScheduleMatchDraft(
                    round_number=round_record.round_number,
                    player_one_user_id=match.player_one_user_id,
                    player_two_user_id=match.player_two_user_id,
                )
            )
    return validate_round_robin_schedule(
        participant_user_ids=participant_user_ids,
        matches=tuple(match_drafts),
        byes=tuple(bye_drafts),
    )


def _sorted_matches(
    *,
    rounds_by_id: dict[uuid.UUID, SeasonScheduleRound],
    matches: tuple[SeasonMatch, ...],
) -> tuple[SeasonMatch, ...]:
    def sort_key(match: SeasonMatch) -> tuple[int, int, str, str]:
        round_record = rounds_by_id.get(match.round_id)
        round_number = round_record.round_number if round_record is not None else 0
        first_user_id = match.bye_user_id or match.player_one_user_id
        second_user_id = match.player_two_user_id
        return (
            round_number,
            1 if match.is_bye else 0,
            str(first_user_id or ""),
            str(second_user_id or ""),
        )

    return tuple(sorted(matches, key=sort_key))


async def _load_match_results_by_match_id(
    db: ScheduleDbSession,
    *,
    match_ids: set[uuid.UUID],
) -> dict[uuid.UUID, SeasonMatchResult]:
    if not match_ids:
        return {}
    result = await db.execute(
        select(SeasonMatchResult).where(SeasonMatchResult.match_id.in_(match_ids))
    )
    return {match_result.match_id: match_result for match_result in result.scalars().all()}


async def _load_entered_match_ids(
    db: ScheduleDbSession,
    *,
    match_results: Iterable[SeasonMatchResult],
) -> set[uuid.UUID]:
    """Pending results whose current attempt has an entry waiting for confirmation (#498)."""
    attempts = {
        match_result.match_id: match_result.attempt_number
        for match_result in match_results
        if match_result.status is SeasonMatchResultStatus.PENDING
    }
    if not attempts:
        return set()
    rows = await db.execute(
        select(SeasonResultSubmission.match_id, SeasonResultSubmission.attempt_number).where(
            SeasonResultSubmission.match_id.in_(attempts),
            SeasonResultSubmission.kind == SeasonResultSubmissionKind.ENTRY,
        )
    )
    return {match_id for match_id, attempt in rows.all() if attempts[match_id] == attempt}


async def _load_time_fixed_match_ids(
    db: ScheduleDbSession,
    *,
    match_ids: set[uuid.UUID],
) -> set[uuid.UUID]:
    """Matches whose agreed time is fixed (#737): a final result, or an entry on the current
    attempt. A withdrawal or a reset frees it again until the next entry."""
    match_results = await _load_match_results_by_match_id(db, match_ids=match_ids)
    entered = await _load_entered_match_ids(db, match_results=match_results.values())
    return entered | {
        match_id
        for match_id, match_result in match_results.items()
        if match_result.status is not SeasonMatchResultStatus.PENDING
    }


def _display_name(user: User | None) -> str:
    if user is None:
        return "Player"
    return user.display_name or user.username


def _result_summary_for_match(
    *,
    match_result: SeasonMatchResult | None,
    player_one: User | None,
    player_two: User | None,
    entered: bool = False,
) -> ScheduleResultSummary:
    if entered:
        return ScheduleResultSummary(
            status="entered",
            winner_user_id=None,
            player_one_game_wins=None,
            player_two_game_wins=None,
            display_text="Awaiting confirmation",
        )
    if match_result is None or match_result.status is SeasonMatchResultStatus.PENDING:
        return ScheduleResultSummary(
            status="tbd",
            winner_user_id=None,
            player_one_game_wins=None,
            player_two_game_wins=None,
            display_text="TBD",
        )
    if match_result.status is SeasonMatchResultStatus.DISPUTED:
        return ScheduleResultSummary(
            status="dispute",
            winner_user_id=None,
            player_one_game_wins=None,
            player_two_game_wins=None,
            display_text="Dispute",
        )
    if (
        match_result.status is SeasonMatchResultStatus.CONFIRMED
        and match_result.winner_user_id is not None
        and match_result.player_one_game_wins is not None
        and match_result.player_two_game_wins is not None
    ):
        winner = (
            player_one
            if match_result.winner_user_id == getattr(player_one, "id", None)
            else player_two
        )
        return ScheduleResultSummary(
            status="confirmed",
            winner_user_id=match_result.winner_user_id,
            player_one_game_wins=match_result.player_one_game_wins,
            player_two_game_wins=match_result.player_two_game_wins,
            display_text=(
                f"{_display_name(winner)} wins "
                f"{match_result.player_one_game_wins}-{match_result.player_two_game_wins}"
            ),
        )
    return ScheduleResultSummary(
        status=match_result.status.value,
        winner_user_id=match_result.winner_user_id,
        player_one_game_wins=match_result.player_one_game_wins,
        player_two_game_wins=match_result.player_two_game_wins,
        display_text="TBD",
    )


async def _build_schedule_result(
    db: ScheduleDbSession,
    *,
    schedule: SeasonSchedule,
    warnings: tuple[str, ...] = (),
) -> ScheduleResult:
    rounds = await _load_schedule_rounds(db, schedule_id=schedule.id)
    matches = await _load_schedule_matches(db, schedule_id=schedule.id)
    participants = await _load_schedule_participants(db, schedule_id=schedule.id)
    user_ids = {
        user_id
        for match in matches
        for user_id in (
            match.player_one_user_id,
            match.player_two_user_id,
            match.bye_user_id,
        )
        if user_id is not None
    } | {participant.user_id for participant in participants}
    users_by_id = await _load_users_by_ids(db, user_ids=user_ids)
    match_results_by_match_id = await _load_match_results_by_match_id(
        db,
        match_ids={match.id for match in matches if not match.is_bye},
    )
    entered_match_ids = await _load_entered_match_ids(
        db, match_results=match_results_by_match_id.values()
    )
    rounds_by_id = {round_record.id: round_record for round_record in rounds}
    validation = _validation_from_records(
        participant_user_ids=tuple(participant.user_id for participant in participants),
        rounds_by_id=rounds_by_id,
        matches=matches,
    )
    sorted_matches = _sorted_matches(rounds_by_id=rounds_by_id, matches=matches)
    built_match_results: list[ScheduleMatchResult] = []
    for match in sorted_matches:
        player_one = (
            users_by_id.get(match.player_one_user_id)
            if match.player_one_user_id is not None
            else None
        )
        player_two = (
            users_by_id.get(match.player_two_user_id)
            if match.player_two_user_id is not None
            else None
        )
        built_match_results.append(
            ScheduleMatchResult(
                match=match,
                round=rounds_by_id[match.round_id],
                player_one=player_one,
                player_two=player_two,
                bye_player=(
                    users_by_id.get(match.bye_user_id) if match.bye_user_id is not None else None
                ),
                result_summary=(
                    None
                    if match.is_bye
                    else _result_summary_for_match(
                        match_result=match_results_by_match_id.get(match.id),
                        player_one=player_one,
                        player_two=player_two,
                        entered=match.id in entered_match_ids,
                    )
                ),
            )
        )
    match_results = tuple(built_match_results)
    return ScheduleResult(
        schedule=schedule,
        rounds=rounds,
        matches=match_results,
        validation=validation,
        warnings=warnings,
        participants=_roster_users(participants, users_by_id),
    )


def _roster_users(
    participants: tuple[SeasonScheduleParticipant, ...],
    users_by_id: dict[uuid.UUID, User],
) -> tuple[User, ...]:
    return tuple(
        users_by_id[participant.user_id]
        for participant in participants
        if participant.user_id in users_by_id
    )


async def _build_created_schedule_result(
    db: ScheduleDbSession,
    *,
    created: CreatedDraftSchedule,
    warnings: tuple[str, ...] = (),
) -> ScheduleResult:
    user_ids = {
        user_id
        for match in created.matches
        for user_id in (
            match.player_one_user_id,
            match.player_two_user_id,
            match.bye_user_id,
        )
        if user_id is not None
    } | {participant.user_id for participant in created.participant_snapshots}
    users_by_id = await _load_users_by_ids(db, user_ids=user_ids)
    rounds_by_id = {round_record.id: round_record for round_record in created.rounds}
    match_results = tuple(
        ScheduleMatchResult(
            match=match,
            round=rounds_by_id[match.round_id],
            player_one=(
                users_by_id.get(match.player_one_user_id)
                if match.player_one_user_id is not None
                else None
            ),
            player_two=(
                users_by_id.get(match.player_two_user_id)
                if match.player_two_user_id is not None
                else None
            ),
            bye_player=(
                users_by_id.get(match.bye_user_id) if match.bye_user_id is not None else None
            ),
        )
        for match in _sorted_matches(rounds_by_id=rounds_by_id, matches=created.matches)
    )
    return ScheduleResult(
        schedule=created.schedule,
        rounds=created.rounds,
        matches=match_results,
        validation=created.validation,
        warnings=warnings,
        participants=_roster_users(created.participant_snapshots, users_by_id),
    )


async def _build_match_result(
    db: ScheduleDbSession,
    *,
    match: SeasonMatch,
) -> ScheduleMatchResult:
    round_record = await _load_round_by_id(db, round_id=match.round_id)
    if round_record is None:
        raise ScheduleNotFoundError()
    user_ids = {
        user_id
        for user_id in (match.player_one_user_id, match.player_two_user_id, match.bye_user_id)
        if user_id is not None
    }
    users_by_id = await _load_users_by_ids(db, user_ids=user_ids)
    return ScheduleMatchResult(
        match=match,
        round=round_record,
        player_one=(
            users_by_id.get(match.player_one_user_id)
            if match.player_one_user_id is not None
            else None
        ),
        player_two=(
            users_by_id.get(match.player_two_user_id)
            if match.player_two_user_id is not None
            else None
        ),
        bye_player=users_by_id.get(match.bye_user_id) if match.bye_user_id is not None else None,
    )


async def create_or_replace_draft_schedule(
    db: ScheduleDbSession,
    *,
    season: Season,
    participants: tuple[SeasonParticipant, ...],
    matches: tuple[ScheduleMatchDraft, ...],
    byes: tuple[ScheduleByeDraft, ...] = (),
    actor_user_id: uuid.UUID,
    kind: SeasonScheduleKind = SeasonScheduleKind.REGULAR_SEASON,
    existing_draft: SeasonSchedule | None = None,
    request_id: str | None = None,
    audit_action: str | None = None,
    source: str = "manual_or_generated",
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
        code = next(
            blocker for blocker in _ROUND_ROBIN_BLOCKER_MESSAGES if blocker in validation.blockers
        )
        raise ScheduleValidationError(
            validation.blockers, code=code, message=_ROUND_ROBIN_BLOCKER_MESSAGES[code]
        )

    if existing_draft is not None and existing_draft.status is not SeasonScheduleStatus.DRAFT:
        raise ScheduleValidationError(
            ("existing_schedule_not_draft",),
            code="existing_schedule_not_draft",
            message="This draft schedule was published or replaced. Refresh the page.",
        )

    try:
        if existing_draft is not None:
            existing_draft.status = SeasonScheduleStatus.REPLACED
            existing_draft.replaced_at = timestamp
            existing_draft.replaced_by_user_id = actor_user_id

        schedule = SeasonSchedule(
            id=uuid.uuid4(),
            season_id=season.id,
            kind=kind,
            status=SeasonScheduleStatus.DRAFT,
            version=(existing_draft.version + 1 if existing_draft is not None else 1),
            metadata_json={
                "source": source,
                "round_count": validation.expected_rounds,
                "match_count": len(matches),
                "bye_count": len(byes),
            },
        )
        db.add(schedule)
        await db.flush()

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
        await db.flush()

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
        default_audit_action = (
            "schedule.draft_replace" if existing_draft is not None else "schedule.draft_create"
        )
        await write_audit_event(
            db,
            action=audit_action or default_audit_action,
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


async def _active_draft_replacement_target(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    replace_existing: bool,
) -> tuple[SeasonSchedule | None, tuple[str, ...]]:
    existing_draft = await _load_schedule_by_status(
        db,
        season_id=season_id,
        status=SeasonScheduleStatus.DRAFT,
        for_update=True,
    )
    if existing_draft is not None and not replace_existing:
        raise ScheduleDraftExistsError()
    warnings = ("existing_draft_replaced",) if existing_draft is not None else ()
    return existing_draft, warnings


async def generate_draft_schedule(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    replace_existing: bool,
    request_id: str | None = None,
) -> ScheduleResult:
    season = await _load_season(db, season_id=season_id, for_update=True)
    if season is None:
        raise ScheduleNotFoundError()
    await _require_commissioner_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    _refuse_archived_season(season)
    participants = await _load_schedule_players(db, season=season)
    existing_draft, warnings = await _active_draft_replacement_target(
        db,
        season_id=season.id,
        replace_existing=replace_existing,
    )
    generated = generate_round_robin_draft(
        participant_user_ids=tuple(participant.user_id for participant in participants)
    )
    created = await create_or_replace_draft_schedule(
        db,
        season=season,
        participants=participants,
        matches=generated.matches,
        byes=generated.byes,
        actor_user_id=actor_user_id,
        existing_draft=existing_draft,
        request_id=request_id,
        audit_action="schedule.generate",
        source="generated",
    )
    return await _build_created_schedule_result(db, created=created, warnings=warnings)


async def shuffle_draft_schedule(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    replace_existing: bool,
    request_id: str | None = None,
) -> ScheduleResult:
    season = await _load_season(db, season_id=season_id, for_update=True)
    if season is None:
        raise ScheduleNotFoundError()
    await _require_commissioner_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    _refuse_archived_season(season)
    participants = await _load_schedule_players(db, season=season)
    existing_draft, warnings = await _active_draft_replacement_target(
        db,
        season_id=season.id,
        replace_existing=replace_existing,
    )
    generated = generate_round_robin_draft(
        participant_user_ids=tuple(participant.user_id for participant in participants),
        shuffle=True,
    )
    created = await create_or_replace_draft_schedule(
        db,
        season=season,
        participants=participants,
        matches=generated.matches,
        byes=generated.byes,
        actor_user_id=actor_user_id,
        existing_draft=existing_draft,
        request_id=request_id,
        audit_action="schedule.shuffle",
        source="shuffled",
    )
    return await _build_created_schedule_result(db, created=created, warnings=warnings)


async def replace_manual_draft_schedule(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    matches: tuple[ScheduleMatchDraft, ...],
    byes: tuple[ScheduleByeDraft, ...] = (),
    replace_existing: bool,
    request_id: str | None = None,
) -> ScheduleResult:
    season = await _load_season(db, season_id=season_id, for_update=True)
    if season is None:
        raise ScheduleNotFoundError()
    await _require_commissioner_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    _refuse_archived_season(season)
    participants = await _load_schedule_players(db, season=season)
    existing_draft, warnings = await _active_draft_replacement_target(
        db,
        season_id=season.id,
        replace_existing=replace_existing,
    )
    created = await create_or_replace_draft_schedule(
        db,
        season=season,
        participants=participants,
        matches=matches,
        byes=byes,
        actor_user_id=actor_user_id,
        existing_draft=existing_draft,
        request_id=request_id,
        audit_action="schedule.manual_edit",
        source="manual",
    )
    return await _build_created_schedule_result(db, created=created, warnings=warnings)


async def get_schedule(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...] = (),
    include_draft: bool = False,
) -> ScheduleResult:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise ScheduleNotFoundError()
    if include_draft:
        await _require_draft_schedule_reader(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
            actor_permissions=actor_permissions,
        )
        schedule_status = SeasonScheduleStatus.DRAFT
    else:
        await _require_member_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        schedule_status = SeasonScheduleStatus.PUBLISHED
    schedule = await _load_schedule_by_status(
        db,
        season_id=season.id,
        status=schedule_status,
    )
    if schedule is None:
        raise ScheduleNotFoundError()
    return await _build_schedule_result(db, schedule=schedule)


async def validate_draft_schedule(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> ScheduleValidationResult:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise ScheduleNotFoundError()
    await _require_commissioner_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    schedule = await _load_schedule_by_status(
        db,
        season_id=season.id,
        status=SeasonScheduleStatus.DRAFT,
    )
    if schedule is None:
        raise ScheduleNotFoundError()
    rounds = await _load_schedule_rounds(db, schedule_id=schedule.id)
    matches = await _load_schedule_matches(db, schedule_id=schedule.id)
    participants = await _load_schedule_participants(db, schedule_id=schedule.id)
    validation = _validation_from_records(
        participant_user_ids=tuple(participant.user_id for participant in participants),
        rounds_by_id={round_record.id: round_record for round_record in rounds},
        matches=matches,
    )
    extra_blockers: list[str] = []
    last_round_start = _round_start_date(season, validation.expected_rounds)
    if (
        last_round_start is not None
        and season.season_end_date is not None
        and last_round_start > season.season_end_date
    ):
        extra_blockers.append("schedule_exceeds_regular_season")
    current_players = await _load_schedule_players(db, season=season)
    if {player.user_id for player in current_players} != {
        participant.user_id for participant in participants
    }:
        extra_blockers.append("schedule_membership_changed")
    if not extra_blockers:
        return validation
    return replace(
        validation,
        is_valid=False,
        blockers=(*validation.blockers, *extra_blockers),
    )


async def _cancel_pending_invites(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    request_id: str | None,
    timestamp: datetime,
) -> None:
    # Joining closes at publication, so these could otherwise never be accepted yet still hold slots.
    for invite in await _load_pending_invites(db, season_id=season_id):
        invite.status = SeasonInviteStatus.CANCELED
        invite.canceled_at = timestamp
        invite.canceled_by_user_id = actor_user_id
        await write_audit_event(
            db,
            action="invite.cancel",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season_id,
            request_id=request_id,
            metadata={
                "invitee_user_id": str(invite.invitee_user_id),
                "reason": "schedule_published",
            },
        )


async def publish_schedule(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: datetime | None = None,
) -> ScheduleResult:
    try:
        timestamp = now or utc_now()
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise ScheduleNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _refuse_archived_season(season)
        draft_schedule = await _load_schedule_by_status(
            db,
            season_id=season.id,
            status=SeasonScheduleStatus.DRAFT,
            for_update=True,
        )
        if draft_schedule is None:
            raise ScheduleNotFoundError()
        published_schedule = await _load_schedule_by_status(
            db,
            season_id=season.id,
            status=SeasonScheduleStatus.PUBLISHED,
        )
        if published_schedule is not None:
            raise ScheduleValidationError(
                ("published_schedule_exists",),
                code="schedule_publish_blocked",
                message="A published schedule already exists.",
            )
        validation = await validate_draft_schedule(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        if not validation.is_valid:
            raise ScheduleValidationError(
                validation.blockers,
                code="schedule_publish_blocked",
                # The error response carries only the message, so name this blocker in it.
                message=(
                    "The schedule's last week starts after the regular season ends."
                    if "schedule_exceeds_regular_season" in validation.blockers
                    else "Schedule cannot be published until it is a valid round robin."
                ),
            )
        draft_schedule.status = SeasonScheduleStatus.PUBLISHED
        draft_schedule.published_at = timestamp
        draft_schedule.published_by_user_id = actor_user_id
        await db.flush()
        await _cancel_pending_invites(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            request_id=request_id,
            timestamp=timestamp,
        )
        await write_audit_event(
            db,
            action="schedule.publish",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="schedule",
            resource_id=draft_schedule.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"schedule_id": str(draft_schedule.id), "version": draft_schedule.version},
        )
        await db.commit()
        return await _build_schedule_result(db, schedule=draft_schedule)
    except Exception:
        await db.rollback()
        raise


# What a published-match edit refusal says for its first blocker (#563).
_PUBLISHED_MATCH_EDIT_MESSAGES = {
    "bye_not_editable_as_match": "A bye can't be edited as a match.",
    "match_not_scheduled": "This match is finished or cancelled, so it can't be edited.",
    "result_activity_exists": (
        "This match already has a result entry, so its week and players can't change."
    ),
    "match_round_not_future": "This match's week has started, so it can't be edited.",
}


def published_match_edit_blockers(
    *,
    match: SeasonMatch,
    round_start_date: date | None,
    now: datetime | None = None,
    in_catch_up: bool = False,
) -> tuple[str, ...]:
    today = _business_today(now)
    blockers: list[str] = []

    if match.is_bye:
        blockers.append("bye_not_editable_as_match")
    if match.status is not SeasonMatchStatus.SCHEDULED:
        blockers.append("match_not_scheduled")
    if match.result_activity_started_at is not None:
        blockers.append("result_activity_exists")
    # Catch-up opens past rounds, so the commissioner can build the weeks already played.
    if round_start_date is not None and round_start_date <= today and not in_catch_up:
        blockers.append("match_round_not_future")

    return tuple(blockers)


async def edit_published_match(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    round_number: int,
    player_one_user_id: uuid.UUID,
    player_two_user_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> ScheduleMatchResult:
    if player_one_user_id == player_two_user_id:
        raise ScheduleValidationError(
            ("self_pairing",),
            code="self_pairing",
            message="A player can't play against themselves.",
        )
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise ScheduleNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        schedule = await _load_schedule_by_status(
            db,
            season_id=season.id,
            status=SeasonScheduleStatus.PUBLISHED,
            for_update=True,
        )
        if schedule is None:
            raise ScheduleNotFoundError()
        match = await _load_match(
            db,
            season_id=season.id,
            schedule_id=schedule.id,
            match_id=match_id,
            for_update=True,
        )
        if match is None:
            raise ScheduleNotFoundError()
        current_round = await _load_round_by_id(db, round_id=match.round_id)
        if current_round is None:
            raise ScheduleNotFoundError()
        blockers = published_match_edit_blockers(
            match=match,
            round_start_date=current_round.round_start_date,
            now=now,
            in_catch_up=season.in_catch_up,
        )
        if blockers:
            raise ScheduleValidationError(
                blockers,
                code="published_match_edit_blocked",
                message=_PUBLISHED_MATCH_EDIT_MESSAGES[blockers[0]],
            )
        target_round = await _load_round_by_number(
            db,
            schedule_id=schedule.id,
            round_number=round_number,
        )
        if target_round is None:
            raise ScheduleValidationError(
                ("round_not_found",),
                code="round_not_found",
                message="That week isn't on the schedule.",
            )
        # A started week unlocks result entry at once; catch-up builds past weeks on purpose.
        if (
            target_round.round_start_date is not None
            and target_round.round_start_date <= _business_today(now)
            and not season.in_catch_up
        ):
            raise ScheduleValidationError(
                ("target_week_started",),
                code="target_week_started",
                message="You can only move a match to a week that hasn't started.",
            )
        player_one = await _load_active_participant_by_user(
            db,
            season_id=season.id,
            user_id=player_one_user_id,
        )
        player_two = await _load_active_participant_by_user(
            db,
            season_id=season.id,
            user_id=player_two_user_id,
        )
        scheduled_user_ids = {
            participant.user_id
            for participant in await _load_schedule_participants(db, schedule_id=schedule.id)
        }
        if (
            player_one is None
            or player_two is None
            or not {player_one.user_id, player_two.user_id} <= scheduled_user_ids
        ):
            raise ScheduleValidationError(
                ("unknown_participant",),
                code="unknown_participant",
                message="Both players must be active players on this schedule.",
            )

        moves_week = target_round.id != match.round_id
        if moves_week or {player_one.user_id, player_two.user_id} != {
            match.player_one_user_id,
            match.player_two_user_id,
        }:
            # An agreed date and time were set for the old pairing and week.
            match.agreed_match_time_at = None
            match.agreed_match_date = None
            match.agreed_match_time_set_by_user_id = None
        if moves_week:
            # The destination week may already have its one main-table match.
            match.is_main_table = False
        match.round_id = target_round.id
        match.is_bye = False
        match.bye_participant_id = None
        match.bye_user_id = None
        match.player_one_participant_id = player_one.id
        match.player_two_participant_id = player_two.id
        match.player_one_user_id = player_one.user_id
        match.player_two_user_id = player_two.user_id
        # Only this match is checked: a move may leave a week short or double-book a player,
        # which the commissioner portal flags instead of refusing.

        await db.flush()
        await write_audit_event(
            db,
            action="schedule.published_match_edit",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_match",
            resource_id=match.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "schedule_id": str(schedule.id),
                "round_number": round_number,
                "player_one_user_id": str(player_one_user_id),
                "player_two_user_id": str(player_two_user_id),
            },
        )
        await db.commit()
        return await _build_match_result(db, match=match)
    except Exception:
        await db.rollback()
        raise



async def _notify_agreed_time_recipients(
    db: ScheduleDbSession,
    *,
    season: Season,
    schedule: SeasonSchedule,
    match: SeasonMatch,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
) -> None:
    if match.player_one_user_id is None or match.player_two_user_id is None:
        raise ScheduleValidationError(
            ("match_players_required",),
            code="match_players_required",
            message=(
                "This playoff match is still waiting for a player. "
                "Set a time once both players are known."
            ),
        )
    recipient_user_ids: set[uuid.UUID] = set()
    if actor_user_id == match.player_one_user_id:
        recipient_user_ids.add(match.player_two_user_id)
    elif actor_user_id == match.player_two_user_id:
        recipient_user_ids.add(match.player_one_user_id)
    elif actor_is_admin:
        recipient_user_ids.update((match.player_one_user_id, match.player_two_user_id))
    else:
        raise ScheduleForbiddenError()
    if season.in_catch_up:
        # Catch-up schedule edits are silent; the audit log still records them.
        return

    # The managers who edit the published schedule, whose match edits clear agreed times; the
    # agreed-time route's own schedule.read is every member's (#902).
    recipient_user_ids.update(
        await _load_active_manager_user_ids(db, season_id=season.id, permission_key="schedule.write")
    )
    recipient_user_ids.discard(actor_user_id)
    # Each reader's own profile timezone sets how the time reads (#272).
    notice = await _load_match_notice(
        db,
        match=match,
        players=(match.player_one_user_id, match.player_two_user_id),
        schedule_kind=schedule.kind,
        user_ids=recipient_user_ids,
    )
    agreed_at, agreed_on = match.agreed_match_time_at, match.agreed_match_date
    agreed_time = agreed_at.isoformat() if agreed_at is not None else None
    for recipient_user_id in sorted(recipient_user_ids, key=str):
        if agreed_on is None:
            body = notice.describe(
                "{Match} no longer has an agreed time.", recipient_user_id=recipient_user_id
            )
        else:
            # A date agreed without a time names the date alone (D-155).
            body = notice.describe(
                "{Match} is now set for {time}.",
                recipient_user_id=recipient_user_id,
                time=(
                    format_match_date(agreed_on)
                    if agreed_at is None
                    else format_match_time(agreed_at, notice.users[recipient_user_id].timezone)
                ),
            )
        await _notify_user(
            db,
            user_id=recipient_user_id,
            season_id=season.id,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.MATCH_TIME_UPDATED,
            title="Agreed match time updated",
            body=body,
            resource_type="season_match",
            resource_id=match.id,
            metadata={
                "match_id": str(match.id),
                "schedule_id": str(match.schedule_id),
                "agreed_match_time_at": agreed_time,
                "agreed_match_date": agreed_on.isoformat() if agreed_on is not None else None,
            },
        )


async def set_main_table_match(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    is_main_table: bool,
    request_id: str | None = None,
) -> ScheduleMatchResult:
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise ScheduleNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _refuse_archived_season(season, message=_MATCHES_ARCHIVED)
        schedule = await _load_schedule_by_status(
            db,
            season_id=season.id,
            status=SeasonScheduleStatus.PUBLISHED,
            for_update=True,
        )
        if schedule is None:
            raise ScheduleNotFoundError()
        match = await _load_match(
            db,
            season_id=season.id,
            schedule_id=schedule.id,
            match_id=match_id,
            for_update=True,
        )
        if match is None:
            raise ScheduleNotFoundError()
        if match.is_bye and is_main_table:
            raise ScheduleValidationError(
                ("bye_not_selectable_as_main_table",),
                code="main_table_selection_blocked",
                message="Bye rows cannot be selected as the main table match.",
            )
        if is_main_table:
            matches = await _load_schedule_matches(db, schedule_id=schedule.id)
            for schedule_match in matches:
                if schedule_match.round_id == match.round_id and schedule_match.id != match.id:
                    schedule_match.is_main_table = False
            # The unique index allows one main table per week at every moment, and the ORM
            # writes updates in id order, so the old one is cleared before the new one is set.
            await db.flush()
        match.is_main_table = is_main_table
        await db.flush()
        await write_audit_event(
            db,
            action="schedule.main_table_change",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_match",
            resource_id=match.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "schedule_id": str(schedule.id),
                "match_id": str(match.id),
                "round_id": str(match.round_id),
                "is_main_table": is_main_table,
            },
        )
        await db.commit()
        return await _build_match_result(db, match=match)
    except Exception:
        await db.rollback()
        raise


async def set_agreed_match_time(
    db: ScheduleDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    agreed_match_time_at: datetime | None,
    agreed_match_date: date | None = None,
    request_id: str | None = None,
) -> ScheduleMatchResult:
    """Saves the agreed New York date with an optional time on it (D-155). A time alone sets
    its date; no date and no time clears both. The date must be one of the round's (#813)."""
    try:
        actor_is_admin = _is_admin(actor_global_roles)
        # A settings save dates rounds under this lock, so the round read below is final (#813).
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise ScheduleNotFoundError()
        await _require_member_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _refuse_archived_season(season, message=_MATCHES_ARCHIVED)
        # Regular-season and playoff matches alike, once their own schedule is published.
        match = await _load_match(
            db,
            season_id=season.id,
            schedule_id=None,
            match_id=match_id,
            for_update=True,
        )
        if match is None:
            raise ScheduleNotFoundError()
        schedule = await _load_schedule_by_id(db, schedule_id=match.schedule_id)
        if schedule is None or schedule.status is not SeasonScheduleStatus.PUBLISHED:
            raise ScheduleNotFoundError()
        # A playoff match still waiting for a player is refused like a bye.
        if match.is_bye or match.player_one_user_id is None or match.player_two_user_id is None:
            raise ScheduleValidationError(
                ("bye_not_editable_as_match",),
                code="bye_not_editable_as_match",
                message=(
                    "A bye has no match time to set."
                    if match.is_bye
                    else "This playoff match is still waiting for a player. "
                    "Set a time once both players are known."
                ),
            )

        if (
            actor_user_id not in {match.player_one_user_id, match.player_two_user_id}
            and not actor_is_admin
        ):
            raise ScheduleForbiddenError()

        if agreed_match_time_at is not None:
            time_date = _business_today(agreed_match_time_at)
            if agreed_match_date not in (None, time_date):
                raise ScheduleValidationError(
                    ("agreed_match_date_mismatch",),
                    code="agreed_match_date_mismatch",
                    message="The agreed time must be on the agreed date, in New York time.",
                )
            agreed_match_date = time_date
        # Moving the time once a result is in would lock the page again while the entry's
        # deadline runs (#737).
        if await _load_time_fixed_match_ids(db, match_ids={match.id}):
            raise ScheduleValidationError(
                ("agreed_time_fixed",),
                code="agreed_time_fixed",
                message="The match time can't change once a result is entered.",
            )
        # The same days as the match time picker, for admins too (#813).
        if agreed_match_date is not None:
            round_record = await _load_round_by_id(db, round_id=match.round_id)
            if round_record is None:
                raise ScheduleNotFoundError()
            first_day = round_record.round_start_date
            if first_day is not None and not _date_in_round(agreed_match_date, first_day=first_day):
                raise ScheduleValidationError(
                    ("agreed_date_outside_round",),
                    code="agreed_date_outside_round",
                    message=(
                        f"That day is outside {_round_name(round_record, schedule_kind=schedule.kind)} "
                        f"({format_match_date(first_day)} – "
                        f"{format_match_date(_round_last_day(first_day))}, New York time). "
                        "Pick another day."
                    ),
                )
        match.agreed_match_time_at = agreed_match_time_at
        match.agreed_match_date = agreed_match_date
        match.agreed_match_time_set_by_user_id = actor_user_id
        await db.flush()
        await _notify_agreed_time_recipients(
            db,
            season=season,
            schedule=schedule,
            match=match,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        await write_audit_event(
            db,
            action="schedule.agreed_time_change",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_match",
            resource_id=match.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "schedule_id": str(schedule.id),
                "agreed_match_time_at": (
                    agreed_match_time_at.isoformat() if agreed_match_time_at is not None else None
                ),
                "agreed_match_date": (
                    agreed_match_date.isoformat() if agreed_match_date is not None else None
                ),
            },
        )
        await db.commit()
        return await _build_match_result(db, match=match)
    except Exception:
        await db.rollback()
        raise


__all__ = [
    "CreatedDraftSchedule",
    "GeneratedScheduleDraft",
    "ScheduleByeDraft",
    "ScheduleDbSession",
    "ScheduleDraftExistsError",
    "ScheduleForbiddenError",
    "ScheduleMatchResult",
    "ScheduleMatchDraft",
    "ScheduleNotFoundError",
    "ScheduleResult",
    "ScheduleResultSummary",
    "ScheduleServiceError",
    "ScheduleValidationError",
    "ScheduleValidationResult",
    "create_or_replace_draft_schedule",
    "edit_published_match",
    "generate_draft_schedule",
    "generate_round_robin_draft",
    "get_schedule",
    "published_match_edit_blockers",
    "publish_schedule",
    "replace_manual_draft_schedule",
    "set_agreed_match_time",
    "set_main_table_match",
    "shuffle_draft_schedule",
    "validate_draft_schedule",
    "validate_round_robin_schedule",
]
