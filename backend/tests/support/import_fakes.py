"""An in-memory stand-in for the shared PostgreSQL import rate limiter (#115)."""

from __future__ import annotations

import uuid

from app.core.config import Settings
from app.modules.imports import limits


class FakeImportRateLimiter:
    """Counts requests per (scope, user) against the real import limits."""

    def __init__(self) -> None:
        self.counts: dict[tuple[str, uuid.UUID], int] = {}

    async def consume(self, *, scope: str, user_id: uuid.UUID, settings: Settings) -> bool:
        key = (scope, user_id)
        self.counts[key] = self.counts.get(key, 0) + 1
        return self.counts[key] <= limits.RATE_LIMITS[scope]
