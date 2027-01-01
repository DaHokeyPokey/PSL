"""In-memory stand-ins for the import routes: the shared rate limiter (#115) and the slots (#923)."""

from __future__ import annotations

import asyncio
import uuid
from typing import Literal

from sqlalchemy.orm import Session

from app.core.config import Settings
from app.modules.imports import limits
from app.modules.imports.routes import IMPORT_PARSE_MAX_CONCURRENCY


class FakeImportRateLimiter:
    """Counts requests per (scope, user) against the real import limits."""

    def __init__(self) -> None:
        self.counts: dict[tuple[str, uuid.UUID], int] = {}

    async def consume(self, *, scope: str, user_id: uuid.UUID, settings: Settings) -> bool:
        key = (scope, user_id)
        self.counts[key] = self.counts.get(key, 0) + 1
        return self.counts[key] <= limits.RATE_LIMITS[scope]


class SlotsThatSeeTransactions(asyncio.Semaphore):
    """The import slots, noting at each wait for one whether `session` had a read transaction
    open, so held a pool connection (#923)."""

    def __init__(self, session: Session) -> None:
        super().__init__(IMPORT_PARSE_MAX_CONCURRENCY)
        self.session = session
        self.transaction_open: list[bool] = []

    async def acquire(self) -> Literal[True]:
        self.transaction_open.append(self.session.in_transaction())
        return await super().acquire()
