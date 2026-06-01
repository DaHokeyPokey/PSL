from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Protocol, cast
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select

from app.core.security import utc_now
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.seasons.models import (
    Season,
    SeasonFinalSnapshot,
    SeasonParticipant,
    SeasonParticipantStatus,
    SeasonWeeklySnapshot,
    WeekDay,
)
from app.modules.users.models import User
from app.modules.vault.models import SeasonCardPoolEntry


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
            message="Snapshot timestamps must be timezone-aware.",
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


def calculate_completed_week_window(
    *,
    season_start_date: date,
    week_start_day: WeekDay,
    business_timezone: str,
    captured_at: datetime,
) -> WeeklySnapshotWindow:
    captured_utc = _as_utc(captured_at)
    try:
        timezone = ZoneInfo(business_timezone)
    except ZoneInfoNotFoundError as exc:
        raise SnapshotValidationError(
            code="invalid_business_timezone",
            message="Business timezone is not available.",
        ) from exc

    captured_local = captured_utc.astimezone(timezone)
    target_weekday = _week_day_index(week_start_day)
    days_since_boundary = (captured_local.date().weekday() - target_weekday) % 7
    current_boundary_date = captured_local.date() - timedelta(days=days_since_boundary)
    current_boundary = _local_midnight(current_boundary_date, timezone)
    if captured_local < current_boundary:
        current_boundary -= timedelta(days=7)

    window_start = current_boundary - timedelta(days=7)
    first_boundary_date = season_start_date + timedelta(
        days=(target_weekday - season_start_date.weekday()) % 7
    )
    first_boundary = _local_midnight(first_boundary_date, timezone)
    if window_start < first_boundary:
        raise SnapshotValidationError(
            code="snapshot_window_before_season",
            message="No completed season week is available for snapshot.",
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
        .where(SeasonCardPoolEntry.season_id == season_id)
        .order_by(User.username.asc(), CardPrinting.search_name.asc())
    )
    return cast(list[tuple[SeasonCardPoolEntry, CardPrinting, ScryfallSet, User]], result.all())


def _iso_datetime(value: datetime | None) -> str | None:
    return _as_utc(value).isoformat() if value is not None else None


def _build_season_snapshot(season: Season) -> dict[str, object]:
    return {
        "id": str(season.id),
        "name": season.name,
        "status": season.status.value,
        "visibility": season.visibility.value,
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


async def _build_snapshot_json(db: SnapshotDbSession, *, season: Season) -> dict[str, object]:
    participant_rows = await _load_participant_rows(db, season_id=season.id)
    card_pool_rows = await _load_card_pool_rows(db, season_id=season.id)
    return {
        "season": _build_season_snapshot(season),
        "participants": _build_participants_snapshot(participant_rows),
        "card_pools": _build_card_pools_snapshot(card_pool_rows),
        "decks": [],
        "matches": [],
        "standings": [],
        "leaderboard": [],
        "history": [],
    }


async def capture_weekly_snapshot(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
    captured_by_user_id: uuid.UUID | None = None,
    captured_at: datetime | None = None,
) -> SeasonWeeklySnapshot:
    timestamp = _as_utc(captured_at or utc_now())
    try:
        season = await _load_season(db, season_id=season_id)
        if season is None:
            raise SnapshotNotFoundError()
        if season.season_start_date is None:
            raise SnapshotValidationError(
                code="snapshot_season_start_required",
                message="Season start date is required for snapshot.",
            )

        window = calculate_completed_week_window(
            season_start_date=season.season_start_date,
            week_start_day=season.week_start_day,
            business_timezone=season.business_timezone,
            captured_at=timestamp,
        )
        existing = await _load_weekly_snapshot(
            db,
            season_id=season.id,
            week_number=window.week_number,
        )
        if existing is not None:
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
            snapshot_json=await _build_snapshot_json(db, season=season),
        )
        db.add(snapshot)
        await db.flush()
        await db.commit()
        return snapshot
    except Exception:
        await db.rollback()
        raise


async def capture_final_snapshot(
    db: SnapshotDbSession,
    *,
    season_id: uuid.UUID,
    captured_by_user_id: uuid.UUID | None = None,
    captured_at: datetime | None = None,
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
            snapshot_json=await _build_snapshot_json(db, season=season),
        )
        db.add(snapshot)
        await db.flush()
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
    "capture_final_snapshot",
    "capture_weekly_snapshot",
]
