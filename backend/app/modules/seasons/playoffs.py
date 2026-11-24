from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Literal, Protocol, cast

from sqlalchemy import delete, select

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole
from app.modules.seasons.models import (
    Notification,
    NotificationStatus,
    NotificationType,
    Season,
    SeasonFinalSnapshot,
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
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.snapshots import capture_final_snapshot
from app.modules.seasons.standings import build_regular_season_standings
from app.modules.users.models import User

SlotName = Literal["player_one", "player_two"]


class PlayoffDbSession(Protocol):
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


@dataclass(frozen=True)
class PlayoffBracketResult:
    bracket: SeasonPlayoffBracket
    schedule: SeasonSchedule
    seeds: tuple[SeasonPlayoffSeed, ...]
    matches: tuple[SeasonPlayoffMatch, ...]
    warnings: tuple[str, ...] = ()


@dataclass(frozen=True)
class PlayoffAdvanceResult:
    bracket_match: SeasonPlayoffMatch
    advanced_matches: tuple[SeasonPlayoffMatch, ...]


@dataclass(frozen=True)
class _PlannedMatch:
    match_number: int
    round_number: int
    label: str
    bracket_stage: str
    player_one_seed: int | None = None
    player_two_seed: int | None = None
    winner_to_match: int | None = None
    winner_to_slot: SlotName | None = None
    loser_to_match: int | None = None
    loser_to_slot: SlotName | None = None
    winner_place: int | None = None
    loser_place: int | None = None


class PlayoffServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class PlayoffNotFoundError(PlayoffServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=404, code="playoff_not_found", message="Playoff not found.")


class PlayoffForbiddenError(PlayoffServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=403,
            code="playoff_permission_denied",
            message="Playoff permission denied.",
        )


class PlayoffSnapshotNotFoundError(PlayoffServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="season_snapshot_not_found",
            message="Regular-season snapshot not found.",
        )


class PlayoffValidationError(PlayoffServiceError, ValueError):
    def __init__(
        self,
        blockers: tuple[str, ...],
        *,
        code: str = "playoff_validation_failed",
    ) -> None:
        self.blockers = blockers
        PlayoffServiceError.__init__(
            self,
            status_code=422,
            code=code,
            message="Playoff validation failed.",
        )


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


async def _load_season(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    for_update: bool = False,
) -> Season | None:
    statement = select(Season).where(Season.id == season_id)
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(Season | None, result.scalars().first())


async def _load_active_participant(
    db: PlayoffDbSession,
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


async def _require_manager_or_admin(
    db: PlayoffDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> None:
    if _is_admin(actor_global_roles):
        return
    participant = await _load_active_participant(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    )
    if participant is None or participant.role is not SeasonParticipantRole.COMMISSIONER:
        raise PlayoffForbiddenError()


async def _load_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    for_update: bool = False,
) -> SeasonPlayoffBracket | None:
    statement = select(SeasonPlayoffBracket).where(SeasonPlayoffBracket.season_id == season_id)
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(SeasonPlayoffBracket | None, result.scalars().first())


async def _load_bracket_by_id(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    playoff_id: uuid.UUID,
    for_update: bool = False,
) -> SeasonPlayoffBracket | None:
    statement = select(SeasonPlayoffBracket).where(
        SeasonPlayoffBracket.id == playoff_id,
        SeasonPlayoffBracket.season_id == season_id,
    )
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(SeasonPlayoffBracket | None, result.scalars().first())


async def _load_schedule(
    db: PlayoffDbSession,
    *,
    schedule_id: uuid.UUID,
    for_update: bool = False,
) -> SeasonSchedule | None:
    statement = select(SeasonSchedule).where(SeasonSchedule.id == schedule_id)
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(SeasonSchedule | None, result.scalars().first())


async def _load_regular_schedule(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
) -> SeasonSchedule | None:
    result = await db.execute(
        select(SeasonSchedule).where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
        )
    )
    return cast(SeasonSchedule | None, result.scalars().first())


async def _load_regular_matches(
    db: PlayoffDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonMatch, ...]:
    result = await db.execute(select(SeasonMatch).where(SeasonMatch.schedule_id == schedule_id))
    return tuple(cast(list[SeasonMatch], result.scalars().all()))


async def _load_results(
    db: PlayoffDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonMatchResult, ...]:
    result = await db.execute(
        select(SeasonMatchResult).where(SeasonMatchResult.schedule_id == schedule_id)
    )
    return tuple(cast(list[SeasonMatchResult], result.scalars().all()))


async def _load_participant_rows(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
) -> tuple[tuple[SeasonParticipant, User], ...]:
    result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(User.username.asc())
    )
    return tuple(cast(list[tuple[SeasonParticipant, User]], result.all()))


async def _load_bracket_matches(
    db: PlayoffDbSession,
    *,
    bracket_id: uuid.UUID,
) -> tuple[SeasonPlayoffMatch, ...]:
    result = await db.execute(
        select(SeasonPlayoffMatch)
        .where(SeasonPlayoffMatch.bracket_id == bracket_id)
        .order_by(SeasonPlayoffMatch.match_number.asc())
    )
    return tuple(cast(list[SeasonPlayoffMatch], result.scalars().all()))


async def _load_bracket_seeds(
    db: PlayoffDbSession,
    *,
    bracket_id: uuid.UUID,
) -> tuple[SeasonPlayoffSeed, ...]:
    result = await db.execute(
        select(SeasonPlayoffSeed)
        .where(SeasonPlayoffSeed.bracket_id == bracket_id)
        .order_by(SeasonPlayoffSeed.seed_number.asc())
    )
    return tuple(cast(list[SeasonPlayoffSeed], result.scalars().all()))


async def _load_schedule_participants(
    db: PlayoffDbSession,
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
    db: PlayoffDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonMatch, ...]:
    result = await db.execute(select(SeasonMatch).where(SeasonMatch.schedule_id == schedule_id))
    return tuple(cast(list[SeasonMatch], result.scalars().all()))


async def _load_playoff_match_by_match_id(
    db: PlayoffDbSession,
    *,
    match_id: uuid.UUID,
) -> SeasonPlayoffMatch | None:
    result = await db.execute(
        select(SeasonPlayoffMatch).where(SeasonPlayoffMatch.match_id == match_id)
    )
    return cast(SeasonPlayoffMatch | None, result.scalars().first())


async def _load_playoff_match(
    db: PlayoffDbSession,
    *,
    playoff_match_id: uuid.UUID,
) -> SeasonPlayoffMatch | None:
    result = await db.execute(
        select(SeasonPlayoffMatch).where(SeasonPlayoffMatch.id == playoff_match_id)
    )
    return cast(SeasonPlayoffMatch | None, result.scalars().first())


async def _load_match_result(
    db: PlayoffDbSession,
    *,
    match_id: uuid.UUID,
) -> SeasonMatchResult | None:
    result = await db.execute(
        select(SeasonMatchResult).where(SeasonMatchResult.match_id == match_id)
    )
    return cast(SeasonMatchResult | None, result.scalars().first())


async def _load_final_snapshot(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
) -> SeasonFinalSnapshot | None:
    result = await db.execute(
        select(SeasonFinalSnapshot).where(SeasonFinalSnapshot.season_id == season_id)
    )
    return cast(SeasonFinalSnapshot | None, result.scalars().first())


async def _actor_can_review_draft(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> bool:
    if _is_admin(actor_global_roles):
        return True
    participant = await _load_active_participant(
        db,
        season_id=season_id,
        user_id=actor_user_id,
    )
    return participant is not None and participant.role is SeasonParticipantRole.COMMISSIONER


def _unresolved_regular_match_ids(
    *,
    matches: tuple[SeasonMatch, ...],
    results: tuple[SeasonMatchResult, ...],
) -> tuple[uuid.UUID, ...]:
    resolved = {
        result.match_id
        for result in results
        if result.status
        in {
            SeasonMatchResultStatus.CONFIRMED,
            SeasonMatchResultStatus.FORFEIT,
            SeasonMatchResultStatus.CANCELLED,
        }
    }
    return tuple(
        match.id
        for match in matches
        if not match.is_bye and match.id not in resolved
    )


def _round_start_date(season: Season, round_number: int) -> date | None:
    if season.playoff_start_date is None:
        return None
    return season.playoff_start_date + timedelta(days=7 * (round_number - 1))


def _final_label(place: int) -> str:
    if place == 1:
        return "Champion"
    if place == 2:
        return "Runner-up"
    if place == 3:
        return "3rd place"
    if place == 4:
        return "4th place"
    return f"{place}th place"


def _planned_matches(size: int) -> tuple[_PlannedMatch, ...]:
    if size == 2:
        return (
            _PlannedMatch(
                1,
                1,
                "Championship",
                "championship",
                1,
                2,
                winner_place=1,
                loser_place=2,
            ),
        )
    if size == 4:
        return (
            _PlannedMatch(
                1, 1, "Semifinal 1", "championship", 1, 4, 3, "player_one", 4, "player_one"
            ),
            _PlannedMatch(
                2, 1, "Semifinal 2", "championship", 2, 3, 3, "player_two", 4, "player_two"
            ),
            _PlannedMatch(3, 2, "Championship", "championship", winner_place=1, loser_place=2),
            _PlannedMatch(4, 2, "3rd Place", "placement", winner_place=3, loser_place=4),
        )
    if size == 6:
        return (
            _PlannedMatch(
                1,
                1,
                "Quarterfinal 1",
                "championship",
                3,
                6,
                3,
                "player_two",
                7,
                "player_one",
            ),
            _PlannedMatch(
                2,
                1,
                "Quarterfinal 2",
                "championship",
                4,
                5,
                4,
                "player_two",
                7,
                "player_two",
            ),
            _PlannedMatch(
                3,
                2,
                "Semifinal 1",
                "championship",
                1,
                None,
                5,
                "player_one",
                6,
                "player_one",
            ),
            _PlannedMatch(
                4,
                2,
                "Semifinal 2",
                "championship",
                2,
                None,
                5,
                "player_two",
                6,
                "player_two",
            ),
            _PlannedMatch(5, 3, "Championship", "championship", winner_place=1, loser_place=2),
            _PlannedMatch(6, 3, "3rd Place", "placement", winner_place=3, loser_place=4),
            _PlannedMatch(7, 3, "5th Place", "placement", winner_place=5, loser_place=6),
        )
    if size == 8:
        return (
            _PlannedMatch(
                1,
                1,
                "Quarterfinal 1",
                "championship",
                1,
                8,
                5,
                "player_one",
                7,
                "player_one",
            ),
            _PlannedMatch(
                2,
                1,
                "Quarterfinal 2",
                "championship",
                4,
                5,
                5,
                "player_two",
                7,
                "player_two",
            ),
            _PlannedMatch(
                3,
                1,
                "Quarterfinal 3",
                "championship",
                2,
                7,
                6,
                "player_one",
                8,
                "player_one",
            ),
            _PlannedMatch(
                4,
                1,
                "Quarterfinal 4",
                "championship",
                3,
                6,
                6,
                "player_two",
                8,
                "player_two",
            ),
            _PlannedMatch(
                5,
                2,
                "Semifinal 1",
                "championship",
                winner_to_match=9,
                winner_to_slot="player_one",
                loser_to_match=10,
                loser_to_slot="player_one",
            ),
            _PlannedMatch(
                6,
                2,
                "Semifinal 2",
                "championship",
                winner_to_match=9,
                winner_to_slot="player_two",
                loser_to_match=10,
                loser_to_slot="player_two",
            ),
            _PlannedMatch(
                7,
                2,
                "5th Place Semifinal 1",
                "placement",
                winner_to_match=11,
                winner_to_slot="player_one",
                loser_to_match=12,
                loser_to_slot="player_one",
            ),
            _PlannedMatch(
                8,
                2,
                "5th Place Semifinal 2",
                "placement",
                winner_to_match=11,
                winner_to_slot="player_two",
                loser_to_match=12,
                loser_to_slot="player_two",
            ),
            _PlannedMatch(9, 3, "Championship", "championship", winner_place=1, loser_place=2),
            _PlannedMatch(10, 3, "3rd Place", "placement", winner_place=3, loser_place=4),
            _PlannedMatch(11, 3, "5th Place", "placement", winner_place=5, loser_place=6),
            _PlannedMatch(12, 3, "7th Place", "placement", winner_place=7, loser_place=8),
        )
    raise PlayoffValidationError(("unsupported_playoff_size",))


def _apply_planned_seed_slots(
    playoff_match: SeasonPlayoffMatch,
    *,
    planned: _PlannedMatch,
    seed_by_number: dict[int, SeasonPlayoffSeed],
) -> None:
    player_one_seed = (
        seed_by_number.get(planned.player_one_seed)
        if planned.player_one_seed is not None
        else None
    )
    player_two_seed = (
        seed_by_number.get(planned.player_two_seed)
        if planned.player_two_seed is not None
        else None
    )
    playoff_match.player_one_seed_number = planned.player_one_seed
    playoff_match.player_one_participant_id = (
        player_one_seed.season_participant_id if player_one_seed is not None else None
    )
    playoff_match.player_one_user_id = (
        player_one_seed.user_id if player_one_seed is not None else None
    )
    playoff_match.player_two_seed_number = planned.player_two_seed
    playoff_match.player_two_participant_id = (
        player_two_seed.season_participant_id if player_two_seed is not None else None
    )
    playoff_match.player_two_user_id = (
        player_two_seed.user_id if player_two_seed is not None else None
    )


def _sync_season_match_from_playoff_match(
    playoff_match: SeasonPlayoffMatch,
    *,
    season_match_by_id: dict[uuid.UUID, SeasonMatch],
) -> None:
    if playoff_match.match_id is None:
        return
    season_match = season_match_by_id.get(playoff_match.match_id)
    if season_match is None:
        return
    if playoff_match.player_one_user_id is None or playoff_match.player_two_user_id is None:
        return
    season_match.player_one_participant_id = playoff_match.player_one_participant_id
    season_match.player_two_participant_id = playoff_match.player_two_participant_id
    season_match.player_one_user_id = playoff_match.player_one_user_id
    season_match.player_two_user_id = playoff_match.player_two_user_id


def _seed_maps(
    seeds: tuple[SeasonPlayoffSeed, ...],
) -> tuple[dict[int, SeasonPlayoffSeed], dict[uuid.UUID, SeasonPlayoffSeed]]:
    by_seed = {seed.seed_number: seed for seed in seeds}
    by_user = {seed.user_id: seed for seed in seeds}
    return by_seed, by_user


def _build_season_match(
    *,
    season_id: uuid.UUID,
    playoff_match: SeasonPlayoffMatch,
) -> SeasonMatch | None:
    if playoff_match.player_one_user_id is None or playoff_match.player_two_user_id is None:
        return None
    # The bracket row carries its round and participant ids from generation and advancement.
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=playoff_match.schedule_id,
        round_id=playoff_match.round_id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=playoff_match.player_one_participant_id,
        player_two_participant_id=playoff_match.player_two_participant_id,
        player_one_user_id=playoff_match.player_one_user_id,
        player_two_user_id=playoff_match.player_two_user_id,
    )
    playoff_match.match_id = match.id
    return match


async def _notify_actor(
    db: PlayoffDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    title: str,
    body: str,
    resource_id: uuid.UUID,
    metadata: dict[str, object],
) -> None:
    db.add(
        Notification(
            id=uuid.uuid4(),
            user_id=actor_user_id,
            season_id=season.id,
            actor_user_id=actor_user_id,
            type=NotificationType.SYSTEM,
            status=NotificationStatus.UNREAD,
            title=title,
            body=body,
            resource_type="season_playoff_bracket",
            resource_id=resource_id,
            metadata_json=metadata,
        )
    )


async def generate_playoff_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: datetime | None = None,
) -> PlayoffBracketResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise PlayoffNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        if season.playoff_slots not in {2, 4, 6, 8}:
            raise PlayoffValidationError(("unsupported_playoff_size",))
        existing_bracket = await _load_bracket(db, season_id=season.id, for_update=True)
        if existing_bracket is not None:
            raise PlayoffValidationError(
                ("playoff_bracket_already_exists",),
                code="playoff_conflict",
            )
        regular_schedule = await _load_regular_schedule(db, season_id=season.id)
        if regular_schedule is None:
            raise PlayoffValidationError(("regular_schedule_required",))
        regular_matches = await _load_regular_matches(db, schedule_id=regular_schedule.id)
        regular_results = await _load_results(db, schedule_id=regular_schedule.id)
        unresolved = _unresolved_regular_match_ids(matches=regular_matches, results=regular_results)
        if unresolved:
            raise PlayoffValidationError(("regular_season_unresolved_matches",))
        participant_rows = await _load_participant_rows(db, season_id=season.id)
        standings = build_regular_season_standings(
            participants=participant_rows,
            matches=regular_matches,
            results=regular_results,
        )
        if len(standings) < season.playoff_slots:
            raise PlayoffValidationError(("not_enough_playoff_participants",))

        selected_rows: list[tuple[SeasonParticipant, User]] = []
        participants_by_user = {
            participant.user_id: participant for participant, _ in participant_rows
        }
        users_by_id = {user.id: user for _, user in participant_rows}
        for row in standings[: season.playoff_slots]:
            participant = participants_by_user.get(row.user.id)
            user = users_by_id.get(row.user.id)
            if participant is None or user is None:
                continue
            selected_rows.append((participant, user))
        if len(selected_rows) != season.playoff_slots:
            raise PlayoffValidationError(("playoff_seed_resolution_failed",))

        schedule = SeasonSchedule(
            id=uuid.uuid4(),
            season_id=season.id,
            kind=SeasonScheduleKind.PLAYOFF,
            status=SeasonScheduleStatus.DRAFT,
            version=1,
            metadata_json={"source": "playoff_generation", "size": season.playoff_slots},
        )
        db.add(schedule)
        # The models declare no relationship(), so the flush cannot order INSERTs by foreign
        # key: each step flushes the rows that later steps reference.
        await db.flush()
        max_round = max(match.round_number for match in _planned_matches(season.playoff_slots))
        rounds = tuple(
            SeasonScheduleRound(
                id=uuid.uuid4(),
                schedule_id=schedule.id,
                round_number=round_number,
                label=f"Playoff Round {round_number}",
                round_start_date=_round_start_date(season, round_number),
            )
            for round_number in range(1, max_round + 1)
        )
        round_by_number = {round_record.round_number: round_record for round_record in rounds}
        for round_record in rounds:
            db.add(round_record)

        bracket = SeasonPlayoffBracket(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            status=SeasonPlayoffBracketStatus.DRAFT,
            size=season.playoff_slots,
            generated_at=timestamp,
            generated_by_user_id=actor_user_id,
            metadata_json={},
        )
        db.add(bracket)
        await db.flush()

        seeds: list[SeasonPlayoffSeed] = []
        for index, (participant, user) in enumerate(selected_rows, start=1):
            db.add(
                SeasonScheduleParticipant(
                    id=uuid.uuid4(),
                    schedule_id=schedule.id,
                    season_participant_id=participant.id,
                    user_id=user.id,
                    display_order=index,
                )
            )
            seed = SeasonPlayoffSeed(
                id=uuid.uuid4(),
                bracket_id=bracket.id,
                seed_number=index,
                season_participant_id=participant.id,
                user_id=user.id,
            )
            seeds.append(seed)
            db.add(seed)

        seed_by_number, _ = _seed_maps(tuple(seeds))
        playoff_matches: list[SeasonPlayoffMatch] = []
        for planned in _planned_matches(season.playoff_slots):
            player_one_seed = (
                seed_by_number.get(planned.player_one_seed)
                if planned.player_one_seed is not None
                else None
            )
            player_two_seed = (
                seed_by_number.get(planned.player_two_seed)
                if planned.player_two_seed is not None
                else None
            )
            playoff_match = SeasonPlayoffMatch(
                id=uuid.uuid4(),
                bracket_id=bracket.id,
                schedule_id=schedule.id,
                round_id=round_by_number[planned.round_number].id,
                round_number=planned.round_number,
                match_number=planned.match_number,
                label=planned.label,
                bracket_stage=planned.bracket_stage,
                player_one_seed_number=planned.player_one_seed,
                player_one_participant_id=(
                    player_one_seed.season_participant_id if player_one_seed is not None else None
                ),
                player_one_user_id=player_one_seed.user_id if player_one_seed is not None else None,
                player_two_seed_number=planned.player_two_seed,
                player_two_participant_id=(
                    player_two_seed.season_participant_id if player_two_seed is not None else None
                ),
                player_two_user_id=player_two_seed.user_id if player_two_seed is not None else None,
                winner_place=planned.winner_place,
                loser_place=planned.loser_place,
            )
            playoff_matches.append(playoff_match)

        # Bracket rows reference their season match and each other, so the season matches go
        # first, then the bracket rows, then the links between bracket rows.
        for playoff_match in playoff_matches:
            season_match = _build_season_match(
                season_id=season.id,
                playoff_match=playoff_match,
            )
            if season_match is not None:
                db.add(season_match)
        await db.flush()
        for playoff_match in playoff_matches:
            db.add(playoff_match)
        await db.flush()

        matches_by_number = {match.match_number: match for match in playoff_matches}
        for planned in _planned_matches(season.playoff_slots):
            playoff_match = matches_by_number[planned.match_number]
            if planned.winner_to_match is not None:
                playoff_match.winner_to_match_id = matches_by_number[planned.winner_to_match].id
                playoff_match.winner_to_slot = planned.winner_to_slot
            if planned.loser_to_match is not None:
                playoff_match.loser_to_match_id = matches_by_number[planned.loser_to_match].id
                playoff_match.loser_to_slot = planned.loser_to_slot

        await _notify_actor(
            db,
            season=season,
            actor_user_id=actor_user_id,
            title="Playoff bracket generated",
            body=f"A playoff bracket was generated for {season.name}.",
            resource_id=bracket.id,
            metadata={"status": "draft", "size": season.playoff_slots},
        )
        await write_audit_event(
            db,
            action="season.playoff_generate",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_bracket",
            resource_id=bracket.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"size": season.playoff_slots},
        )
        await db.flush()
        await db.commit()
        return PlayoffBracketResult(
            bracket=bracket,
            schedule=schedule,
            seeds=tuple(seeds),
            matches=tuple(playoff_matches),
        )
    except Exception:
        await db.rollback()
        raise


async def get_playoff_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> PlayoffBracketResult:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise PlayoffNotFoundError()
    if not _is_admin(actor_global_roles) and await _load_active_participant(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    ) is None:
        raise PlayoffForbiddenError()
    bracket = await _load_bracket(db, season_id=season.id)
    if bracket is None or bracket.status is SeasonPlayoffBracketStatus.DRAFT:
        raise PlayoffNotFoundError()
    schedule = await _load_schedule(db, schedule_id=bracket.schedule_id)
    if schedule is None:
        raise PlayoffNotFoundError()
    return PlayoffBracketResult(
        bracket=bracket,
        schedule=schedule,
        seeds=await _load_bracket_seeds(db, bracket_id=bracket.id),
        matches=await _load_bracket_matches(db, bracket_id=bracket.id),
    )


async def get_playoff_bracket_by_id(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    playoff_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> PlayoffBracketResult:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise PlayoffNotFoundError()
    if not _is_admin(actor_global_roles) and await _load_active_participant(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    ) is None:
        raise PlayoffForbiddenError()
    bracket = await _load_bracket_by_id(db, season_id=season.id, playoff_id=playoff_id)
    if bracket is None:
        raise PlayoffNotFoundError()
    if (
        bracket.status is SeasonPlayoffBracketStatus.DRAFT
        and not await _actor_can_review_draft(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
    ):
        raise PlayoffNotFoundError()
    schedule = await _load_schedule(db, schedule_id=bracket.schedule_id)
    if schedule is None:
        raise PlayoffNotFoundError()
    return PlayoffBracketResult(
        bracket=bracket,
        schedule=schedule,
        seeds=await _load_bracket_seeds(db, bracket_id=bracket.id),
        matches=await _load_bracket_matches(db, bracket_id=bracket.id),
    )


async def get_regular_season_snapshot_for_playoff(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    playoff_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> SeasonFinalSnapshot:
    bracket_result = await get_playoff_bracket_by_id(
        db,
        season_id=season_id,
        playoff_id=playoff_id,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    if bracket_result.bracket.status is SeasonPlayoffBracketStatus.DRAFT:
        raise PlayoffSnapshotNotFoundError()
    snapshot = await _load_final_snapshot(db, season_id=season_id)
    if snapshot is None:
        raise PlayoffSnapshotNotFoundError()
    return snapshot


async def adjust_draft_playoff_seeds(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    seed_user_ids: tuple[uuid.UUID, ...],
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: datetime | None = None,
) -> PlayoffBracketResult:
    del now
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise PlayoffNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        bracket = await _load_bracket(db, season_id=season.id, for_update=True)
        if bracket is None:
            raise PlayoffNotFoundError()
        schedule = await _load_schedule(db, schedule_id=bracket.schedule_id, for_update=True)
        if schedule is None:
            raise PlayoffNotFoundError()
        if bracket.status is not SeasonPlayoffBracketStatus.DRAFT:
            raise PlayoffValidationError(("playoff_bracket_not_draft",))
        result_rows = await _load_results(db, schedule_id=schedule.id)
        if result_rows:
            raise PlayoffValidationError(("playoff_result_activity_started",))
        if len(seed_user_ids) != bracket.size or len(set(seed_user_ids)) != len(seed_user_ids):
            raise PlayoffValidationError(("playoff_seed_order_invalid",))

        seeds = await _load_bracket_seeds(db, bracket_id=bracket.id)
        seed_by_user = {seed.user_id: seed for seed in seeds}
        if set(seed_user_ids) != set(seed_by_user):
            raise PlayoffValidationError(("playoff_seed_order_invalid",))
        for seed_number, user_id in enumerate(seed_user_ids, start=1):
            seed_by_user[user_id].seed_number = seed_number

        seed_by_number, _ = _seed_maps(tuple(seeds))
        planned_by_number = {
            planned.match_number: planned for planned in _planned_matches(bracket.size)
        }
        playoff_matches = await _load_bracket_matches(db, bracket_id=bracket.id)
        for playoff_match in playoff_matches:
            planned = planned_by_number.get(playoff_match.match_number)
            if planned is None:
                raise PlayoffValidationError(("playoff_bracket_invalid",))
            _apply_planned_seed_slots(
                playoff_match,
                planned=planned,
                seed_by_number=seed_by_number,
            )

        order_by_user = {user_id: index for index, user_id in enumerate(seed_user_ids, start=1)}
        schedule_participants = await _load_schedule_participants(db, schedule_id=schedule.id)
        for participant in schedule_participants:
            participant.display_order = order_by_user.get(
                participant.user_id,
                participant.display_order,
            )

        season_match_by_id = {
            match.id: match for match in await _load_schedule_matches(db, schedule_id=schedule.id)
        }
        for playoff_match in playoff_matches:
            _sync_season_match_from_playoff_match(
                playoff_match,
                season_match_by_id=season_match_by_id,
            )

        await _notify_actor(
            db,
            season=season,
            actor_user_id=actor_user_id,
            title="Playoff seeds adjusted",
            body=f"The draft playoff seeds for {season.name} were adjusted.",
            resource_id=bracket.id,
            metadata={"status": "draft", "size": bracket.size},
        )
        await write_audit_event(
            db,
            action="season.playoff_adjust",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_bracket",
            resource_id=bracket.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"seed_user_ids": [str(user_id) for user_id in seed_user_ids]},
        )
        await db.flush()
        await db.commit()
        return PlayoffBracketResult(
            bracket=bracket,
            schedule=schedule,
            seeds=tuple(sorted(seeds, key=lambda seed: seed.seed_number)),
            matches=tuple(sorted(playoff_matches, key=lambda match: match.match_number)),
        )
    except Exception:
        await db.rollback()
        raise


async def publish_playoff_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: datetime | None = None,
) -> PlayoffBracketResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise PlayoffNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        bracket = await _load_bracket(db, season_id=season.id, for_update=True)
        if bracket is None:
            raise PlayoffNotFoundError()
        schedule = await _load_schedule(db, schedule_id=bracket.schedule_id, for_update=True)
        if schedule is None:
            raise PlayoffNotFoundError()
        if bracket.status is not SeasonPlayoffBracketStatus.DRAFT:
            raise PlayoffValidationError(("playoff_bracket_not_draft",))
        result_rows = await _load_results(db, schedule_id=schedule.id)
        if result_rows:
            raise PlayoffValidationError(("playoff_result_activity_started",))
        regular_schedule = await _load_regular_schedule(db, season_id=season.id)
        if regular_schedule is None:
            raise PlayoffValidationError(("regular_schedule_required",))
        regular_matches = await _load_regular_matches(db, schedule_id=regular_schedule.id)
        regular_results = await _load_results(db, schedule_id=regular_schedule.id)
        unresolved = _unresolved_regular_match_ids(matches=regular_matches, results=regular_results)
        if unresolved:
            raise PlayoffValidationError(("regular_season_unresolved_matches",))
        bracket.status = SeasonPlayoffBracketStatus.PUBLISHED
        bracket.published_at = timestamp
        bracket.published_by_user_id = actor_user_id
        schedule.status = SeasonScheduleStatus.PUBLISHED
        schedule.published_at = timestamp
        schedule.published_by_user_id = actor_user_id
        season.regular_season_finalized_at = timestamp
        season.regular_season_finalized_by_user_id = actor_user_id
        season.status = SeasonStatus.ACTIVE
        await db.flush()
        await capture_final_snapshot(
            db,
            season_id=season.id,
            captured_by_user_id=actor_user_id,
            captured_at=timestamp,
            commit=False,
        )
        await _notify_actor(
            db,
            season=season,
            actor_user_id=actor_user_id,
            title="Playoffs approved",
            body=f"The regular season for {season.name} was finalized and the playoff bracket was published.",
            resource_id=bracket.id,
            metadata={"status": "published"},
        )
        await write_audit_event(
            db,
            action="season.playoff_publish",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_bracket",
            resource_id=bracket.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"regular_season_finalized_at": timestamp.isoformat()},
        )
        await db.flush()
        await db.commit()
        return PlayoffBracketResult(
            bracket=bracket,
            schedule=schedule,
            seeds=await _load_bracket_seeds(db, bracket_id=bracket.id),
            matches=await _load_bracket_matches(db, bracket_id=bracket.id),
        )
    except Exception:
        await db.rollback()
        raise


def _set_destination_slot(
    destination: SeasonPlayoffMatch,
    *,
    slot: str | None,
    source: SeasonPlayoffMatch,
    user_id: uuid.UUID,
) -> None:
    participant_id = None
    seed_number = None
    if user_id == source.player_one_user_id:
        participant_id = source.player_one_participant_id
        seed_number = source.player_one_seed_number
    elif user_id == source.player_two_user_id:
        participant_id = source.player_two_participant_id
        seed_number = source.player_two_seed_number
    if slot == "player_one":
        destination.player_one_user_id = user_id
        destination.player_one_participant_id = participant_id
        destination.player_one_seed_number = seed_number
    elif slot == "player_two":
        destination.player_two_user_id = user_id
        destination.player_two_participant_id = participant_id
        destination.player_two_seed_number = seed_number


def _clear_destination_slot(destination: SeasonPlayoffMatch, *, slot: str | None) -> None:
    if slot == "player_one":
        destination.player_one_user_id = None
        destination.player_one_participant_id = None
        destination.player_one_seed_number = None
    elif slot == "player_two":
        destination.player_two_user_id = None
        destination.player_two_participant_id = None
        destination.player_two_seed_number = None


def _playoff_loser_user_id(
    *,
    playoff_match: SeasonPlayoffMatch,
    winner_user_id: uuid.UUID,
) -> uuid.UUID | None:
    if playoff_match.player_one_user_id == winner_user_id:
        return playoff_match.player_two_user_id
    if playoff_match.player_two_user_id == winner_user_id:
        return playoff_match.player_one_user_id
    return None


async def advance_playoff_match_result(
    db: PlayoffDbSession,
    *,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID | None = None,
    request_id: str | None = None,
    now: datetime | None = None,
    commit: bool = True,
) -> PlayoffAdvanceResult | None:
    del now
    try:
        playoff_match = await _load_playoff_match_by_match_id(db, match_id=match_id)
        if playoff_match is None:
            return None
        bracket_result = await db.execute(
            select(SeasonPlayoffBracket).where(SeasonPlayoffBracket.id == playoff_match.bracket_id)
        )
        bracket = cast(SeasonPlayoffBracket | None, bracket_result.scalars().first())
        if bracket is None:
            raise PlayoffNotFoundError()
        result = await _load_match_result(db, match_id=match_id)
        if result is None or result.status not in {
            SeasonMatchResultStatus.CONFIRMED,
            SeasonMatchResultStatus.FORFEIT,
        }:
            return PlayoffAdvanceResult(bracket_match=playoff_match, advanced_matches=())
        if result.winner_user_id is None:
            return PlayoffAdvanceResult(bracket_match=playoff_match, advanced_matches=())

        winner_user_id = result.winner_user_id
        # A corrected winner must unwind the old one so the bracket and the next match agree.
        if playoff_match.winner_user_id not in (None, winner_user_id):
            await rewind_playoff_match_result(db, match_id=match_id)
        loser_user_id = _playoff_loser_user_id(
            playoff_match=playoff_match,
            winner_user_id=winner_user_id,
        )
        playoff_match.winner_user_id = winner_user_id
        playoff_match.loser_user_id = loser_user_id
        advanced: list[SeasonPlayoffMatch] = []

        for destination_id, slot, user_id in (
            (playoff_match.winner_to_match_id, playoff_match.winner_to_slot, winner_user_id),
            (playoff_match.loser_to_match_id, playoff_match.loser_to_slot, loser_user_id),
        ):
            if destination_id is None or user_id is None:
                continue
            destination = await _load_playoff_match(db, playoff_match_id=destination_id)
            if destination is None:
                continue
            _set_destination_slot(destination, slot=slot, source=playoff_match, user_id=user_id)
            if (
                destination.match_id is None
                and destination.player_one_user_id is not None
                and destination.player_two_user_id is not None
            ):
                created = _build_season_match(
                    season_id=bracket.season_id,
                    playoff_match=destination,
                )
                if created is not None:
                    db.add(created)
            advanced.append(destination)

        await write_audit_event(
            db,
            action="match.playoff_advance",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_match",
            resource_id=playoff_match.id,
            season_id=bracket.season_id,
            request_id=request_id,
            metadata={"match_id": str(match_id)},
        )
        await db.flush()
        if commit:
            await db.commit()
        return PlayoffAdvanceResult(bracket_match=playoff_match, advanced_matches=tuple(advanced))
    except Exception:
        await db.rollback()
        raise


async def rewind_playoff_match_result(
    db: PlayoffDbSession,
    *,
    match_id: uuid.UUID,
) -> None:
    playoff_match = await _load_playoff_match_by_match_id(db, match_id=match_id)
    if playoff_match is None or playoff_match.winner_user_id is None:
        return
    bracket_result = await db.execute(
        select(SeasonPlayoffBracket).where(SeasonPlayoffBracket.id == playoff_match.bracket_id)
    )
    bracket = cast(SeasonPlayoffBracket | None, bracket_result.scalars().first())
    if bracket is None:
        raise PlayoffNotFoundError()
    if bracket.status is SeasonPlayoffBracketStatus.FINALIZED:
        raise PlayoffValidationError(("playoff_bracket_finalized",))

    destinations: list[tuple[SeasonPlayoffMatch, str | None]] = []
    for destination_id, slot in (
        (playoff_match.winner_to_match_id, playoff_match.winner_to_slot),
        (playoff_match.loser_to_match_id, playoff_match.loser_to_slot),
    ):
        if destination_id is None:
            continue
        destination = await _load_playoff_match(db, playoff_match_id=destination_id)
        if destination is None:
            continue
        if (
            destination.match_id is not None
            and await _load_match_result(db, match_id=destination.match_id) is not None
        ):
            raise PlayoffValidationError(("playoff_later_match_started",))
        destinations.append((destination, slot))

    for destination, slot in destinations:
        _clear_destination_slot(destination, slot=slot)
        unplayed_match_id = destination.match_id
        if unplayed_match_id is not None:
            # The bracket row references the match, so it must let go before the match is deleted.
            destination.match_id = None
            await db.flush()
            await db.execute(delete(SeasonMatch).where(SeasonMatch.id == unplayed_match_id))
    playoff_match.winner_user_id = None
    playoff_match.loser_user_id = None


async def finalize_playoff_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: datetime | None = None,
) -> PlayoffBracketResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise PlayoffNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        bracket = await _load_bracket(db, season_id=season.id, for_update=True)
        if bracket is None:
            raise PlayoffNotFoundError()
        if bracket.status is not SeasonPlayoffBracketStatus.PUBLISHED:
            raise PlayoffValidationError(("playoff_bracket_not_published",))
        matches = await _load_bracket_matches(db, bracket_id=bracket.id)
        seeds = await _load_bracket_seeds(db, bracket_id=bracket.id)
        final_matches = [match for match in matches if match.winner_place is not None]
        if not final_matches or any(match.winner_user_id is None for match in final_matches):
            raise PlayoffValidationError(("playoff_placement_matches_unresolved",))

        seeds_by_user = {seed.user_id: seed for seed in seeds}
        for match in final_matches:
            if match.winner_user_id is not None and match.winner_place is not None:
                seed = seeds_by_user.get(match.winner_user_id)
                if seed is not None:
                    seed.final_place = match.winner_place
                    seed.final_label = _final_label(match.winner_place)
            if match.loser_user_id is not None and match.loser_place is not None:
                seed = seeds_by_user.get(match.loser_user_id)
                if seed is not None:
                    seed.final_place = match.loser_place
                    seed.final_label = _final_label(match.loser_place)

        champion = next((seed for seed in seeds if seed.final_place == 1), None)
        if champion is None:
            raise PlayoffValidationError(("playoff_champion_missing",))
        bracket.status = SeasonPlayoffBracketStatus.FINALIZED
        bracket.finalized_at = timestamp
        bracket.finalized_by_user_id = actor_user_id
        bracket.champion_user_id = champion.user_id
        season.regular_season_finalized_at = season.regular_season_finalized_at or timestamp
        season.regular_season_finalized_by_user_id = (
            season.regular_season_finalized_by_user_id or actor_user_id
        )
        season.playoffs_finalized_at = timestamp
        season.playoffs_finalized_by_user_id = actor_user_id
        season.status = SeasonStatus.COMPLETED
        await _notify_actor(
            db,
            season=season,
            actor_user_id=actor_user_id,
            title="Season finalized",
            body=f"The playoffs for {season.name} were finalized.",
            resource_id=bracket.id,
            metadata={"status": "finalized", "champion_user_id": str(champion.user_id)},
        )
        await write_audit_event(
            db,
            action="season.playoff_finalize",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_bracket",
            resource_id=bracket.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"champion_user_id": str(champion.user_id)},
        )
        await db.flush()
        await db.commit()
        return PlayoffBracketResult(
            bracket=bracket,
            schedule=SeasonSchedule(
                id=bracket.schedule_id,
                season_id=season.id,
                kind=SeasonScheduleKind.PLAYOFF,
                status=SeasonScheduleStatus.PUBLISHED,
                version=1,
            ),
            seeds=seeds,
            matches=matches,
        )
    except Exception:
        await db.rollback()
        raise


async def reopen_playoff_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: datetime | None = None,
) -> PlayoffBracketResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise PlayoffNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        bracket = await _load_bracket(db, season_id=season.id, for_update=True)
        if bracket is None:
            raise PlayoffNotFoundError()
        schedule = await _load_schedule(db, schedule_id=bracket.schedule_id, for_update=True)
        if schedule is None:
            raise PlayoffNotFoundError()
        if bracket.status is not SeasonPlayoffBracketStatus.PUBLISHED:
            raise PlayoffValidationError(("playoff_bracket_not_published",))
        playoff_matches = await _load_schedule_matches(db, schedule_id=schedule.id)
        result_rows = await _load_results(db, schedule_id=schedule.id)
        if result_rows or any(match.result_activity_started_at is not None for match in playoff_matches):
            raise PlayoffValidationError(("playoff_result_activity_started",))
        bracket.status = SeasonPlayoffBracketStatus.DRAFT
        bracket.reopened_at = timestamp
        bracket.reopened_by_user_id = actor_user_id
        bracket.published_at = None
        bracket.published_by_user_id = None
        schedule.status = SeasonScheduleStatus.DRAFT
        schedule.published_at = None
        schedule.published_by_user_id = None
        season.regular_season_finalized_at = None
        season.regular_season_finalized_by_user_id = None
        season.status = SeasonStatus.ACTIVE
        await db.execute(
            delete(SeasonFinalSnapshot).where(SeasonFinalSnapshot.season_id == season.id)
        )
        await _notify_actor(
            db,
            season=season,
            actor_user_id=actor_user_id,
            title="Playoff approval reopened",
            body=f"The regular-season approval for {season.name} was reopened and the bracket returned to draft review.",
            resource_id=bracket.id,
            metadata={"status": "draft"},
        )
        await write_audit_event(
            db,
            action="season.playoff_reopen",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_bracket",
            resource_id=bracket.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"reopened_at": timestamp.isoformat()},
        )
        await db.flush()
        await db.commit()
        return PlayoffBracketResult(
            bracket=bracket,
            schedule=schedule,
            seeds=await _load_bracket_seeds(db, bracket_id=bracket.id),
            matches=await _load_bracket_matches(db, bracket_id=bracket.id),
        )
    except Exception:
        await db.rollback()
        raise


__all__ = [
    "PlayoffAdvanceResult",
    "PlayoffBracketResult",
    "PlayoffDbSession",
    "PlayoffForbiddenError",
    "PlayoffNotFoundError",
    "PlayoffServiceError",
    "PlayoffSnapshotNotFoundError",
    "PlayoffValidationError",
    "advance_playoff_match_result",
    "adjust_draft_playoff_seeds",
    "finalize_playoff_bracket",
    "generate_playoff_bracket",
    "get_playoff_bracket",
    "get_playoff_bracket_by_id",
    "get_regular_season_snapshot_for_playoff",
    "publish_playoff_bracket",
    "reopen_playoff_bracket",
    "rewind_playoff_match_result",
]
