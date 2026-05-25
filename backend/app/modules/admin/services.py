from __future__ import annotations

from typing import Any, Protocol, cast

from sqlalchemy import select

from app.modules.cards.models import ScryfallSyncRun
from app.modules.cards.scryfall_sync import scryfall_sync_is_running


class AdminDbSession(Protocol):
    async def execute(self, statement: object) -> Any:
        pass


async def load_latest_scryfall_sync_run(db: AdminDbSession) -> ScryfallSyncRun | None:
    result = await db.execute(
        select(ScryfallSyncRun)
        .order_by(ScryfallSyncRun.started_at.desc(), ScryfallSyncRun.id.desc())
        .limit(1)
    )
    return cast(ScryfallSyncRun | None, result.scalars().first())


__all__ = [
    "AdminDbSession",
    "load_latest_scryfall_sync_run",
    "scryfall_sync_is_running",
]
