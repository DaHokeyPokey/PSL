from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from datetime import timedelta

from app.core.clock import clock_offset
from app.core.config import get_settings
from app.db.session import get_sessionmaker
from app.modules.sandbox.services import load_clock_offset, sandbox_is_enabled
from app.modules.seasons.results import auto_confirm_due_results

logger = logging.getLogger(__name__)

type SleepCallable = Callable[[float], Awaitable[None]]

RESULT_AUTO_CONFIRM_INTERVAL_SECONDS = 5 * 60


async def run_result_auto_confirm_pass() -> int:
    """Confirms every entry unanswered at its deadline (#498, D-137). With the sandbox on, the
    pass runs on the sandbox clock, as API requests do, so a clock jump confirms entries too."""
    offset = await load_clock_offset() if sandbox_is_enabled(get_settings()) else timedelta(0)
    token = clock_offset.set(offset)
    try:
        async with get_sessionmaker()() as db:
            return await auto_confirm_due_results(db)
    finally:
        clock_offset.reset(token)


async def run_result_auto_confirm_loop(*, sleep: SleepCallable = asyncio.sleep) -> None:
    """Always on: a pass now, then every few minutes, until cancelled at shutdown."""
    while True:
        try:
            await run_result_auto_confirm_pass()
        except Exception as exc:
            # One failed pass never ends the loop; the next one tries again.
            logger.warning("Result auto-confirm pass failed: %s", exc.__class__.__name__)
        await sleep(RESULT_AUTO_CONFIRM_INTERVAL_SECONDS)
