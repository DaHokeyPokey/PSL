from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable

import httpx
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.session import get_sessionmaker
from app.integrations.scryfall.client import ScryfallClient
from app.modules.cards.models import ScryfallSyncRun, ScryfallSyncRunStatus
from app.modules.cards.scryfall_sync import (
    PostgresScryfallSyncLock,
    ScryfallSyncAlreadyRunningError,
    open_scryfall_sync_lock_connection,
    sync_scryfall_cards,
)

logger = logging.getLogger(__name__)

type SleepCallable = Callable[[float], Awaitable[None]]

SCRYFALL_SYNC_INTERVAL_SECONDS = 6 * 60 * 60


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


async def run_scryfall_sync_loop(*, sleep: SleepCallable = asyncio.sleep) -> None:
    """Worker mode: sync now, then every 6 hours, until cancelled at shutdown."""
    while True:
        try:
            sync_run = await run_scheduled_scryfall_sync()
            # Provider and import errors come back as a FAILED run; its details stay on the run.
            if sync_run is not None and sync_run.status is ScryfallSyncRunStatus.FAILED:
                logger.warning("Scheduled Scryfall sync run %s failed.", sync_run.id)
        except Exception as exc:
            # One failed run never ends the loop; the next one tries again.
            logger.warning("Scheduled Scryfall sync failed: %s", exc.__class__.__name__)
        await sleep(SCRYFALL_SYNC_INTERVAL_SECONDS)


__all__ = [
    "SCRYFALL_SYNC_INTERVAL_SECONDS",
    "run_scheduled_scryfall_sync",
    "run_scryfall_sync_job",
    "run_scryfall_sync_loop",
]
