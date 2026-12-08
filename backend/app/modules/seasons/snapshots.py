from __future__ import annotations

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Protocol, cast
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select

from app.core.security import utc_now
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.seasons.models import (
    Season,
    SeasonFinalSnapshot,
    SeasonHistoryEvent,
    SeasonMatch,
    SeasonMatchResult,
    SeasonParticipant,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonWeeklySnapshot,
    WeekDay,
)
from app.modules.seasons.shared import season_pool_row_conditions
from app.modules.seasons.standings import StandingRow, build_regular_season_standings
from app.modules.users.models import User
from app.modules.vault.models import SeasonCardPoolEntry, SeasonCardPoolWeeklyIntakeEntry


class SnapshotDbSession(Protocol):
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
class WeeklySnapshotWindow:
    week_number: int
    window_start_at: datetime
    window_end_at: datetime


class SnapshotServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class SnapshotNotFoundError(SnapshotServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="season_not_found",
            message="Season not found.",
        )


class SnapshotValidationError(SnapshotServiceError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(status_code=422, code=code, message=message)


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        raise SnapshotValidationError(
            code="timezone_required",
            message="A saved time has no time zone, so the standings can't be saved. Try again.",
        )
    return value.astimezone(UTC)


def _week_day_index(day: WeekDay) -> int:
    return {
        WeekDay.MONDAY: 0,
        WeekDay.TUESDAY: 1,
        WeekDay.WEDNESDAY: 2,
        WeekDay.THURSDAY: 3,
        WeekDay.FRIDAY: 4,
        WeekDay.SATURDAY: 5,
        WeekDay.SUNDAY: 6,
    }[day]


def _local_midnight(value: date, timezone: ZoneInfo) -> datetime:
    return datetime.combine(value, time.min, tzinfo=timezone)


def _business_timezone(value: str) -> ZoneInfo:
    try:
        return ZoneInfo(value)
    except ZoneInfoNotFoundError as exc:
        raise SnapshotValidationError(
            code="invalid_business_timezone",
            message="The league's time zone isn't available.",
        ) from exc


def _first_week_boundary(
    *,
    season_start_date: date,
    week_start_day: WeekDay,
    timezone: ZoneInfo,
) -> datetime:
    target_weekday = _week_day_index(week_start_day)
    first_boundary_date = season_start_date + timedelta(
        days=(target_weekday - season_start_date.weekday()) % 7
    )
    return _local_midnight(first_boundary_date, timezone)


def calculate_week_window(
    *,
    season_start_date: date,
    week_start_day: WeekDay,
    business_timezone: str,
    week_number: int,
) -> WeeklySnapshotWindow:
    if week_number < 1:
        raise SnapshotValidationError(
            code="invalid_snapshot_week",
            message="Weeks are numbered from 1.",
        )
    timezone = _business_timezone(business_timezone)
    first_boundary = _first_week_boundary(
        season_start_date=season_start_date,
        week_start_day=week_start_day,
        timezone=timezone,
    )
    window_start = first_boundary + timedelta(days=7 * (week_number - 1))
    window_end = window_start + timedelta(days=7)
    return WeeklySnapshotWindow(
        week_number=week_number,
        window_start_at=window_start.astimezone(UTC),
        window_end_at=window_end.astimezone(UTC),
    )


def calculate_completed_week_window(
    *,
    season_start_date: date,
    week_start_day: WeekDay,
    business_timezone: str,
    captured_at: datetime,
) -> WeeklySnapshotWindow:
    captured_utc = _as_utc(captured_at)
    timezone = _business_timezone(business_timezone)

    captured_local = captured_utc.astimezone(timezone)
    target_weekday = _week_day_index(week_start_day)
    days_since_boundary = (captured_local.date().weekday() - target_weekday) % 7
    current_boundary_date = captured_local.date() - timedelta(days=days_since_boundary)
    current_boundary = _local_midnight(current_boundary_date, timezone)
    if captured_local < current_boundary:
        current_boundary -= timedelta(days=7)

    window_start = current_boundary - timedelta(days=7)
    first_boundary = _first_week_boundary(
        season_start_date=season_start_date,
        week_start_day=week_start_day,
        timezone=timezone,
    )
    if window_start < first_boundary:
        raise SnapshotValidationError(
            code="snapshot_window_before_season",
            message="No week of this season has finished yet.",
        )

    week_number = ((window_start.date() - first_boundary.date()).days // 7) + 1
    return WeeklySnapshotWindow(
        week_number=week_number,
        window_start_at=window_start.astimezone(UTC),
        window_end_at=current_boundary.astimezone(UTC),
    )


async def _load_season(db: SnapshotDbSession, *, season_id: uuid.UUID) -> Season | None:
    result = await db.execute(select(Season).where(Season.id == season_id))
    return cast(Season | None, result.scalars().first())


async def _load_weekly_snapshot(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
    week_number: int,
) -> SeasonWeeklySnapshot | None:
    result = await db.execute(
        select(SeasonWeeklySnapshot).where(
            SeasonWeeklySnapshot.season_id == season_id,
            SeasonWeeklySnapshot.week_number == week_number,
        )
    )
    return cast(SeasonWeeklySnapshot | None, result.scalars().first())


async def _load_final_snapshot(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
) -> SeasonFinalSnapshot | None:
    result = await db.execute(
        select(SeasonFinalSnapshot).where(SeasonFinalSnapshot.season_id == season_id)
    )
    return cast(SeasonFinalSnapshot | None, result.scalars().first())


async def _load_active_membership(
    db: SnapshotDbSession,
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


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


async def _require_member_or_admin(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> None:
    if _is_admin(actor_global_roles):
        return
    if await _load_active_membership(db, season_id=season_id, user_id=actor_user_id) is None:
        raise SnapshotNotFoundError()


async def _load_participant_rows(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
) -> list[tuple[SeasonParticipant, User]]:
    result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(User.username.asc())
    )
    return cast(list[tuple[SeasonParticipant, User]], result.all())


async def _load_card_pool_rows(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
) -> list[tuple[SeasonCardPoolEntry, CardPrinting, ScryfallSet, User]]:
    result = await db.execute(
        select(SeasonCardPoolEntry, CardPrinting, ScryfallSet, User)
        .join(CardPrinting, SeasonCardPoolEntry.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .join(User, SeasonCardPoolEntry.user_id == User.id)
        .where(*season_pool_row_conditions(season_id))
        .order_by(User.username.asc(), CardPrinting.search_name.asc())
    )
    return cast(list[tuple[SeasonCardPoolEntry, CardPrinting, ScryfallSet, User]], result.all())


async def _load_weekly_card_pool_rows(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
    through_week_number: int,
) -> list[tuple[SeasonCardPoolWeeklyIntakeEntry, CardPrinting, ScryfallSet, User]]:
    result = await db.execute(
        select(SeasonCardPoolWeeklyIntakeEntry, CardPrinting, ScryfallSet, User)
        .join(CardPrinting, SeasonCardPoolWeeklyIntakeEntry.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .join(User, SeasonCardPoolWeeklyIntakeEntry.user_id == User.id)
        .where(
            SeasonCardPoolWeeklyIntakeEntry.season_id == season_id,
            SeasonCardPoolWeeklyIntakeEntry.week_number <= through_week_number,
        )
        .order_by(User.username.asc(), CardPrinting.search_name.asc())
    )
    return cast(
        list[tuple[SeasonCardPoolWeeklyIntakeEntry, CardPrinting, ScryfallSet, User]],
        result.all(),
    )


async def _load_regular_schedule(
    db: SnapshotDbSession,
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


async def _load_schedule_round_rows(
    db: SnapshotDbSession,
    *,
    schedule_id: uuid.UUID,
) -> list[SeasonScheduleRound]:
    result = await db.execute(
        select(SeasonScheduleRound)
        .where(SeasonScheduleRound.schedule_id == schedule_id)
        .order_by(SeasonScheduleRound.round_number.asc())
    )
    return cast(list[SeasonScheduleRound], result.scalars().all())


async def _load_match_rows(
    db: SnapshotDbSession,
    *,
    schedule_id: uuid.UUID,
) -> list[SeasonMatch]:
    result = await db.execute(
        select(SeasonMatch)
        .where(SeasonMatch.schedule_id == schedule_id)
        .order_by(SeasonMatch.id.asc())
    )
    return cast(list[SeasonMatch], result.scalars().all())


async def _load_result_rows(
    db: SnapshotDbSession,
    *,
    schedule_id: uuid.UUID,
) -> list[SeasonMatchResult]:
    result = await db.execute(
        select(SeasonMatchResult)
        .where(SeasonMatchResult.schedule_id == schedule_id)
        .order_by(SeasonMatchResult.id.asc())
    )
    return cast(list[SeasonMatchResult], result.scalars().all())


async def _load_history_rows(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
) -> list[SeasonHistoryEvent]:
    result = await db.execute(
        select(SeasonHistoryEvent)
        .where(SeasonHistoryEvent.season_id == season_id)
        .order_by(SeasonHistoryEvent.occurred_at.asc(), SeasonHistoryEvent.id.asc())
    )
    return cast(list[SeasonHistoryEvent], result.scalars().all())


def _iso_datetime(value: datetime | None) -> str | None:
    return _as_utc(value).isoformat() if value is not None else None


def _build_season_snapshot(season: Season) -> dict[str, object]:
    return {
        "id": str(season.id),
        "name": season.name,
        "status": season.status.value,
        "selected_set_id": str(season.selected_set_id) if season.selected_set_id else None,
        "season_start_date": (
            season.season_start_date.isoformat() if season.season_start_date else None
        ),
        "season_end_date": season.season_end_date.isoformat() if season.season_end_date else None,
        "week_start_day": season.week_start_day.value,
        "business_timezone": season.business_timezone,
        "regular_season_finalized_at": _iso_datetime(season.regular_season_finalized_at),
        "playoffs_finalized_at": _iso_datetime(season.playoffs_finalized_at),
    }


def _build_participants_snapshot(
    rows: list[tuple[SeasonParticipant, User]],
) -> list[dict[str, object]]:
    return [
        {
            "user_id": str(user.id),
            "username": user.username,
            "display_name": user.display_name,
            "role": participant.role.value,
            "status": participant.status.value,
            "joined_at": _iso_datetime(participant.joined_at),
        }
        for participant, user in rows
    ]


def _build_card_pools_snapshot(
    rows: list[tuple[SeasonCardPoolEntry, CardPrinting, ScryfallSet, User]],
) -> list[dict[str, object]]:
    return [
        {
            "owner_user_id": str(owner.id),
            "owner_username": owner.username,
            "card_printing_id": str(card.id),
            "card_name": card.name,
            "set_code": set_record.code,
            "collector_number": card.collector_number,
            "finish": entry.finish.value,
            "quantity": entry.quantity,
        }
        for entry, card, set_record, owner in rows
    ]


def _build_weekly_card_pools_snapshot(
    rows: list[tuple[SeasonCardPoolWeeklyIntakeEntry, CardPrinting, ScryfallSet, User]],
    *,
    through_week_number: int,
) -> list[dict[str, object]]:
    grouped: dict[tuple[uuid.UUID, uuid.UUID, CardFinish], dict[str, object]] = {}
    for entry, card, set_record, owner in rows:
        if entry.week_number > through_week_number:
            continue
        key = (owner.id, card.id, entry.finish)
        item = grouped.setdefault(
            key,
            {
                "owner_user_id": str(owner.id),
                "owner_username": owner.username,
                "card_printing_id": str(card.id),
                "card_name": card.name,
                "set_code": set_record.code,
                "collector_number": card.collector_number,
                "finish": entry.finish.value,
                "quantity": 0,
            },
        )
        item["quantity"] = cast(int, item["quantity"]) + entry.quantity_delta
    return [item for item in grouped.values() if cast(int, item["quantity"]) > 0]


def _build_standings_snapshot(rows: tuple[StandingRow, ...]) -> list[dict[str, object]]:
    return [
        {
            "rank": row.rank,
            "user_id": str(row.user.id),
            "username": row.user.username,
            "display_name": row.user.display_name,
            "match_record": row.match_record,
            "game_wins": row.game_wins,
            "total_points": row.total_points,
            "power_ranking": row.power_ranking,
        }
        for row in rows
    ]


def _build_leaderboard_snapshot(
    rows: tuple[StandingRow, ...],
    seed_number_by_user_id: Mapping[uuid.UUID, int] | None = None,
) -> list[dict[str, object]]:
    # Every player makes the playoffs, so every standings row is a seed. A published bracket's
    # seeds win over standings positions: the commissioner may have swapped them before publish.
    bracket_seeds = seed_number_by_user_id or {}
    seeded_rows = sorted(
        ((bracket_seeds.get(row.user.id, index), row) for index, row in enumerate(rows, start=1)),
        key=lambda seeded_row: seeded_row[0],
    )
    return [
        {
            "seed_number": seed_number,
            "user_id": str(row.user.id),
            "username": row.user.username,
            "display_name": row.user.display_name,
            "match_record": row.match_record,
            "total_points": row.total_points,
            "power_ranking": row.power_ranking,
        }
        for seed_number, row in seeded_rows
    ]


def _build_matches_snapshot(
    matches: list[SeasonMatch],
    *,
    participant_rows: list[tuple[SeasonParticipant, User]],
    result_rows: list[SeasonMatchResult],
    round_rows: list[SeasonScheduleRound],
) -> list[dict[str, object]]:
    user_by_id = {user.id: user for _participant, user in participant_rows}
    result_by_match_id = {result.match_id: result for result in result_rows}
    round_by_id = {round_row.id: round_row for round_row in round_rows}
    snapshots: list[dict[str, object]] = []
    for match in matches:
        player_one = user_by_id.get(match.player_one_user_id) if match.player_one_user_id else None
        player_two = user_by_id.get(match.player_two_user_id) if match.player_two_user_id else None
        bye_user = user_by_id.get(match.bye_user_id) if match.bye_user_id else None
        result = result_by_match_id.get(match.id)
        winner = user_by_id.get(result.winner_user_id) if result and result.winner_user_id else None
        round_row = round_by_id.get(match.round_id) if match.round_id is not None else None
        snapshots.append(
            {
                "id": str(match.id),
                "round_number": round_row.round_number if round_row is not None else None,
                "round_label": round_row.label if round_row is not None else None,
                "status": match.status.value,
                "is_bye": match.is_bye,
                "player_one_user_id": (
                    str(match.player_one_user_id) if match.player_one_user_id else None
                ),
                "player_one_username": player_one.username if player_one is not None else None,
                "player_two_user_id": (
                    str(match.player_two_user_id) if match.player_two_user_id else None
                ),
                "player_two_username": player_two.username if player_two is not None else None,
                "bye_user_id": str(match.bye_user_id) if match.bye_user_id else None,
                "bye_username": bye_user.username if bye_user is not None else None,
                "agreed_match_time_at": _iso_datetime(match.agreed_match_time_at),
                "agreed_match_date": (
                    match.agreed_match_date.isoformat()
                    if match.agreed_match_date is not None
                    else None
                ),
                "result_activity_started_at": _iso_datetime(match.result_activity_started_at),
                "result_status": result.status.value if result is not None else None,
                "winner_user_id": (
                    str(result.winner_user_id) if result and result.winner_user_id else None
                ),
                "winner_username": winner.username if winner is not None else None,
                "player_one_game_wins": result.player_one_game_wins if result is not None else None,
                "player_two_game_wins": result.player_two_game_wins if result is not None else None,
                "resolution_source": result.resolution_source if result is not None else None,
            }
        )
    return snapshots


def _build_history_snapshot(rows: list[SeasonHistoryEvent]) -> list[dict[str, object]]:
    return [
        {
            "id": str(row.id),
            "event_type": row.event_type,
            "resource_type": row.resource_type,
            "resource_id": str(row.resource_id) if row.resource_id else None,
            "summary": row.summary,
            "occurred_at": _iso_datetime(row.occurred_at),
        }
        for row in rows
    ]


def _rows_through_week(
    *,
    round_rows: list[SeasonScheduleRound],
    match_rows: list[SeasonMatch],
    result_rows: list[SeasonMatchResult],
    through_week_number: int,
) -> tuple[list[SeasonMatch], list[SeasonMatchResult]]:
    round_by_id = {round_row.id: round_row for round_row in round_rows}
    matches = [
        match
        for match in match_rows
        if match.round_id is not None
        and round_by_id.get(match.round_id) is not None
        and round_by_id[match.round_id].round_number <= through_week_number
    ]
    match_ids = {match.id for match in matches}
    return matches, [result for result in result_rows if result.match_id in match_ids]


async def _computed_weekly_standings(
    db: SnapshotDbSession,
    *,
    season: Season,
    week_number: int,
) -> list[dict[str, object]]:
    participant_rows = await _load_participant_rows(db, season_id=season.id)
    regular_schedule = await _load_regular_schedule(db, season_id=season.id)
    if regular_schedule is None:
        return []
    match_rows, result_rows = _rows_through_week(
        round_rows=await _load_schedule_round_rows(db, schedule_id=regular_schedule.id),
        match_rows=await _load_match_rows(db, schedule_id=regular_schedule.id),
        result_rows=await _load_result_rows(db, schedule_id=regular_schedule.id),
        through_week_number=week_number,
    )
    return _build_standings_snapshot(
        build_regular_season_standings(
            participants=tuple(participant_rows),
            matches=tuple(match_rows),
            results=tuple(result_rows),
        )
    )


async def _build_snapshot_json(
    db: SnapshotDbSession,
    *,
    season: Season,
    through_week_number: int | None = None,
    seed_number_by_user_id: Mapping[uuid.UUID, int] | None = None,
) -> dict[str, object]:
    participant_rows = await _load_participant_rows(db, season_id=season.id)
    if through_week_number is not None:
        card_pools_snapshot = _build_weekly_card_pools_snapshot(
            await _load_weekly_card_pool_rows(
                db,
                season_id=season.id,
                through_week_number=through_week_number,
            ),
            through_week_number=through_week_number,
        )
    else:
        card_pools_snapshot = _build_card_pools_snapshot(
            await _load_card_pool_rows(db, season_id=season.id)
        )
    regular_schedule = await _load_regular_schedule(db, season_id=season.id)
    round_rows: list[SeasonScheduleRound] = []
    match_rows: list[SeasonMatch] = []
    result_rows: list[SeasonMatchResult] = []
    standings: tuple[StandingRow, ...] = ()
    if regular_schedule is not None:
        round_rows = await _load_schedule_round_rows(db, schedule_id=regular_schedule.id)
        match_rows = await _load_match_rows(db, schedule_id=regular_schedule.id)
        result_rows = await _load_result_rows(db, schedule_id=regular_schedule.id)
        if through_week_number is not None:
            match_rows, result_rows = _rows_through_week(
                round_rows=round_rows,
                match_rows=match_rows,
                result_rows=result_rows,
                through_week_number=through_week_number,
            )
        standings = build_regular_season_standings(
            participants=tuple(participant_rows),
            matches=tuple(match_rows),
            results=tuple(result_rows),
        )
    history_rows = await _load_history_rows(db, season_id=season.id)
    return {
        "season": _build_season_snapshot(season),
        "participants": _build_participants_snapshot(participant_rows),
        "card_pools": card_pools_snapshot,
        "decks": [],
        "matches": _build_matches_snapshot(
            match_rows,
            participant_rows=participant_rows,
            result_rows=result_rows,
            round_rows=round_rows,
        ),
        "standings": _build_standings_snapshot(standings),
        "leaderboard": _build_leaderboard_snapshot(standings, seed_number_by_user_id),
        "history": _build_history_snapshot(history_rows),
    }


async def capture_weekly_snapshot(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
    captured_by_user_id: uuid.UUID | None = None,
    captured_at: datetime | None = None,
    week_number: int | None = None,
    recalculate: bool = False,
) -> SeasonWeeklySnapshot:
    timestamp = _as_utc(captured_at or utc_now())
    try:
        season = await _load_season(db, season_id=season_id)
        if season is None:
            raise SnapshotNotFoundError()
        if season.season_start_date is None:
            raise SnapshotValidationError(
                code="snapshot_season_start_required",
                message="This season has no start date yet.",
            )

        window = (
            calculate_week_window(
                season_start_date=season.season_start_date,
                week_start_day=season.week_start_day,
                business_timezone=season.business_timezone,
                week_number=week_number,
            )
            if week_number is not None
            else calculate_completed_week_window(
                season_start_date=season.season_start_date,
                week_start_day=season.week_start_day,
                business_timezone=season.business_timezone,
                captured_at=timestamp,
            )
        )
        existing = await _load_weekly_snapshot(
            db,
            season_id=season.id,
            week_number=window.week_number,
        )
        if existing is not None:
            if not recalculate:
                return existing
            existing.window_start_at = window.window_start_at
            existing.window_end_at = window.window_end_at
            existing.boundary_timezone = season.business_timezone
            existing.boundary_week_start_day = season.week_start_day
            existing.captured_at = timestamp
            existing.captured_by_user_id = captured_by_user_id
            existing.snapshot_json = await _build_snapshot_json(
                db,
                season=season,
                through_week_number=window.week_number,
            )
            await db.flush()
            await db.commit()
            return existing

        snapshot = SeasonWeeklySnapshot(
            id=uuid.uuid4(),
            season_id=season.id,
            week_number=window.week_number,
            window_start_at=window.window_start_at,
            window_end_at=window.window_end_at,
            boundary_timezone=season.business_timezone,
            boundary_week_start_day=season.week_start_day,
            captured_at=timestamp,
            captured_by_user_id=captured_by_user_id,
            snapshot_json=await _build_snapshot_json(
                db,
                season=season,
                through_week_number=window.week_number,
            ),
        )
        db.add(snapshot)
        await db.flush()
        await db.commit()
        return snapshot
    except Exception:
        await db.rollback()
        raise


async def get_weekly_snapshot_standings(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
    week_number: int,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> list[dict[str, object]]:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SnapshotNotFoundError()
    await _require_member_or_admin(
        db,
        season_id=season.id,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    snapshot = await _load_weekly_snapshot(db, season_id=season.id, week_number=week_number)
    # Nothing in the app captures weekly snapshots, so a missing week is computed from its results.
    if snapshot is None:
        rows = await _computed_weekly_standings(db, season=season, week_number=week_number)
    else:
        standings = snapshot.snapshot_json.get("standings")
        if not isinstance(standings, list):
            raise SnapshotValidationError(
                code="invalid_weekly_snapshot",
                message="The standings saved for that week can't be read. Pick another week.",
            )
        rows = [cast(dict[str, object], row) for row in standings if isinstance(row, dict)]
    return await _with_avatar_paths(db, rows)


async def _with_avatar_paths(
    db: SnapshotDbSession, rows: list[dict[str, object]]
) -> list[dict[str, object]]:
    # A week's rows keep names, not pictures, so each gets its player's current picture.
    if not rows:
        return rows
    result = await db.execute(
        select(User.id, User.avatar_path).where(
            User.id.in_({uuid.UUID(str(row["user_id"])) for row in rows})
        )
    )
    avatar_paths = {user_id: avatar_path for user_id, avatar_path in result.all()}
    return [
        {**row, "avatar_path": avatar_paths.get(uuid.UUID(str(row["user_id"])))} for row in rows
    ]


async def capture_final_snapshot(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
    captured_by_user_id: uuid.UUID | None = None,
    captured_at: datetime | None = None,
    commit: bool = True,
    seed_number_by_user_id: Mapping[uuid.UUID, int] | None = None,
) -> SeasonFinalSnapshot:
    timestamp = _as_utc(captured_at or utc_now())
    try:
        season = await _load_season(db, season_id=season_id)
        if season is None:
            raise SnapshotNotFoundError()

        existing = await _load_final_snapshot(db, season_id=season.id)
        if existing is not None:
            return existing

        snapshot = SeasonFinalSnapshot(
            id=uuid.uuid4(),
            season_id=season.id,
            regular_season_finalized_at=season.regular_season_finalized_at,
            playoffs_finalized_at=season.playoffs_finalized_at,
            captured_at=timestamp,
            captured_by_user_id=captured_by_user_id,
            boundary_timezone=season.business_timezone,
            snapshot_json=await _build_snapshot_json(
                db,
                season=season,
                seed_number_by_user_id=seed_number_by_user_id,
            ),
        )
        db.add(snapshot)
        await db.flush()
        if commit:
            await db.commit()
        return snapshot
    except Exception:
        await db.rollback()
        raise


__all__ = [
    "SnapshotDbSession",
    "SnapshotNotFoundError",
    "SnapshotServiceError",
    "SnapshotValidationError",
    "WeeklySnapshotWindow",
    "calculate_completed_week_window",
    "calculate_week_window",
    "capture_final_snapshot",
    "capture_weekly_snapshot",
    "get_weekly_snapshot_standings",
]
