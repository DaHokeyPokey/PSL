from __future__ import annotations

from contextvars import ContextVar
from datetime import UTC, datetime, timedelta

# Season sandbox offset for the current request. It stays zero unless the sandbox
# middleware (mounted only when the sandbox is on) sets it.
clock_offset: ContextVar[timedelta] = ContextVar("clock_offset", default=timedelta(0))


def real_utc_now() -> datetime:
    return datetime.now(UTC)
