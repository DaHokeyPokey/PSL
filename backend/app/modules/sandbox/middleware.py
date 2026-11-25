from __future__ import annotations

import logging
from datetime import timedelta

from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.clock import clock_offset
from app.modules.sandbox import services as sandbox_services

logger = logging.getLogger(__name__)


class SandboxClockMiddleware:
    """Applies the stored sandbox clock offset to each API request.

    Pure ASGI rather than @app.middleware("http"), so the context variable reliably
    reaches route handlers and dependencies. Mounted only when the sandbox is on.
    """

    def __init__(self, app: ASGIApp, *, api_prefix: str) -> None:
        self.app = app
        self.api_path_prefix = api_prefix.rstrip("/") + "/"

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith(self.api_path_prefix):
            await self.app(scope, receive, send)
            return

        try:
            offset = await sandbox_services.load_clock_offset()
        except Exception:
            logger.warning("Sandbox clock could not be read; using real time.")
            offset = timedelta(0)

        token = clock_offset.set(offset)
        try:
            await self.app(scope, receive, send)
        finally:
            clock_offset.reset(token)
