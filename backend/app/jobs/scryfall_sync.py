from __future__ import annotations

import logging
import uuid
from typing import Protocol

import httpx
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.session import get_sessionmaker
from app.integrations.scryfall.client import ScryfallClient
from app.modules.cards.models import ScryfallSyncRun
from app.modules.cards.scryfall_sync import (
    PostgresScryfallSyncLock,
    ScryfallSyncAlreadyRunningError,
    open_scryfall_sync_lock_connection,
    sync_scryfall_cards,
)

logger = logging.getLogger(__name__)


class SchedulerProtocol(Protocol):
    def add_job(self, func: object, trigger: str, **kwargs: object) -> object:
        pass


async def run_scryfall_sync_job(
    *,
    started_by_user_id: uuid.UUID | None = None,
    sessionmaker: async_sessionmaker[AsyncSession] | None = None,
) -> ScryfallSyncRun:
    sessionmaker = sessionmaker or get_sessionmaker()
    lock_connection = await open_scryfall_sync_lock_connection()
    try:
        lock = PostgresScryfallSyncLock(lock_connection)
        async with sessionmaker() as db:
            async with httpx.AsyncClient(timeout=60.0) as http_client:
                client = ScryfallClient(http_client=http_client)
                return await sync_scryfall_cards(
                    db,
                    client=client,
                    lock=lock,
                    started_by_user_id=started_by_user_id,
                )
    finally:
        await lock_connection.close()


async def run_scheduled_scryfall_sync(
    *,
    started_by_user_id: uuid.UUID | None = None,
) -> ScryfallSyncRun | None:
    try:
        return await run_scryfall_sync_job(started_by_user_id=started_by_user_id)
    except ScryfallSyncAlreadyRunningError:
        logger.info("Scryfall sync skipped: already running.")
        return None


def add_daily_scryfall_sync_job(
    scheduler: SchedulerProtocol,
    *,
    hour: int = 3,
    minute: int = 0,
) -> object:
    return scheduler.add_job(
        run_scheduled_scryfall_sync,
        "cron",
        id="scryfall_daily_sync",
        hour=hour,
        minute=minute,
        replace_existing=True,
        coalesce=True,
        max_instances=1,
    )


__all__ = [
    "add_daily_scryfall_sync_job",
    "run_scheduled_scryfall_sync",
    "run_scryfall_sync_job",
]
