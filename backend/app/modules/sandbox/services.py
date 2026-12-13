from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Protocol
from zoneinfo import ZoneInfo

from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.schema import CreateTable

from app.core.clock import real_utc_now
from app.core.config import _LOCAL_ENVIRONMENTS, Settings
from app.db.session import get_sessionmaker
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import UserSession
from app.modules.sandbox.models import SandboxBase, SandboxClock
from app.modules.seasons.shared import BUSINESS_TIMEZONE, _business_today

CLOCK_ROW_ID = 1
MAX_CLOCK_OFFSET = timedelta(days=3653)  # 10 years, leap days included
# Serializes clock moves (API and CLI) until commit or rollback; distinct from the Scryfall key.
SANDBOX_CLOCK_LOCK_KEY = 19_101_016
_CLOCK_MOVE_LOCK = text("SELECT pg_advisory_xact_lock(CAST(:lock_key AS bigint))").bindparams(
    lock_key=SANDBOX_CLOCK_LOCK_KEY
)
_CREATE_CLOCK_TABLE = CreateTable(
    SandboxBase.metadata.tables[SandboxClock.__tablename__],
    if_not_exists=True,
)


class SandboxClockOutOfRangeError(ValueError):
    pass


class SandboxDbSession(Protocol):
    def add(self, value: object) -> None:
        pass

    async def execute(self, statement: Any) -> Any:
        pass

    async def flush(self) -> None:
        pass

    async def commit(self) -> None:
        pass


@dataclass(frozen=True, kw_only=True)
class SandboxClockState:
    now: datetime
    real_now: datetime
    offset_seconds: int
    business_today: date


def sandbox_is_enabled(settings: Settings) -> bool:
    # Settings validation already rejects the flag outside local environments; check again here.
    environment = settings.environment.strip().casefold()
    return settings.sandbox_enabled and environment in _LOCAL_ENVIRONMENTS


def describe_clock(offset: timedelta) -> SandboxClockState:
    real_now = real_utc_now()
    now = real_now + offset
    return SandboxClockState(
        now=now,
        real_now=real_now,
        offset_seconds=int(offset.total_seconds()),
        business_today=_business_today(now),
    )


async def read_clock_offset(db: SandboxDbSession) -> timedelta:
    # Created on first use in the search_path schema; the table is not part of any migration.
    await db.execute(_CREATE_CLOCK_TABLE)
    result = await db.execute(
        select(SandboxClock.offset_seconds).where(SandboxClock.id == CLOCK_ROW_ID)
    )
    return timedelta(seconds=result.scalar_one_or_none() or 0)


async def load_clock_offset() -> timedelta:
    async with get_sessionmaker()() as db:
        offset = await read_clock_offset(db)
        await db.commit()
    return offset


def _new_offset(
    current: timedelta,
    *,
    advance_days: int | None,
    target_date: date | None,
    target_now: datetime | None,
) -> timedelta:
    if advance_days == 0:
        return current  # rebuilding the wall time would leave a repeated hour's second occurrence
    if advance_days is not None:
        # New York calendar days: a day across a clock change is 23 or 25 real hours.
        real_now = real_utc_now()
        new_york = ZoneInfo(BUSINESS_TIMEZONE)
        local_now = (real_now + current).astimezone(new_york).replace(tzinfo=None)
        wall_time = local_now + timedelta(days=advance_days)
        moved = wall_time.replace(tzinfo=new_york, fold=0)  # a repeated time: its first occurrence
        if moved.astimezone(UTC).astimezone(new_york).replace(tzinfo=None) != wall_time:
            # A time skipped by spring forward: the hour's start in the old offset is the gap's end.
            # shortcut: assumes the clock changes on the hour, as New York's does; look up the
            # zone's transition instead if the business timezone ever changes. Microseconds stay,
            # so the offset is whole seconds and survives being stored.
            moved = moved.replace(minute=0, second=0)
        return moved - real_now
    if target_date is not None:
        target_now = datetime.combine(target_date, time(12), tzinfo=ZoneInfo(BUSINESS_TIMEZONE))
    if target_now is not None:
        return target_now - real_utc_now()
    return timedelta(0)


async def set_clock_offset(
    db: SandboxDbSession,
    *,
    advance_days: int | None = None,
    target_date: date | None = None,
    target_now: datetime | None = None,
    actor_user_id: uuid.UUID | None,
    request_id: str | None,
) -> timedelta:
    """Moves the sandbox clock to one target; with no target it returns to real time.

    Everything from the lock to the single commit is one transaction.
    """
    # Taken before the table DDL and the old-offset read, so it also holds when no row exists.
    await db.execute(_CLOCK_MOVE_LOCK)
    old_offset = await read_clock_offset(db)
    try:
        new_offset = _new_offset(
            old_offset,
            advance_days=advance_days,
            target_date=target_date,
            target_now=target_now,
        )
    except OverflowError as exc:
        raise SandboxClockOutOfRangeError() from exc
    if abs(new_offset) > MAX_CLOCK_OFFSET:
        raise SandboxClockOutOfRangeError()
    new_offset = timedelta(seconds=int(new_offset.total_seconds()))

    moved_by = new_offset - old_offset
    if moved_by > timedelta(0):
        # Keeps each server-side session's remaining lifetime; a jump past SESSION_TTL would
        # otherwise expire them all. populate_existing re-reads rows the auth check loaded
        # before the lock, so a concurrent move's extension is not overwritten.
        result = await db.execute(
            select(UserSession)
            .where(UserSession.revoked_at.is_(None))
            .execution_options(populate_existing=True)
        )
        for session in result.scalars().all():
            session.expires_at += moved_by

    offset_seconds = int(new_offset.total_seconds())
    updated_at = real_utc_now()
    await db.execute(
        insert(SandboxClock)
        .values(id=CLOCK_ROW_ID, offset_seconds=offset_seconds, updated_at=updated_at)
        .on_conflict_do_update(
            index_elements=[SandboxClock.id],
            set_={"offset_seconds": offset_seconds, "updated_at": updated_at},
        )
    )
    await write_audit_event(
        db,
        action="admin.sandbox_clock_set",
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=actor_user_id,
        resource_type="sandbox_clock",
        request_id=request_id,
        metadata={
            "old_offset_seconds": int(old_offset.total_seconds()),
            "new_offset_seconds": offset_seconds,
        },
    )
    await db.commit()
    return new_offset
