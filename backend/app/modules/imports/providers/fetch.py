"""The one bounded HTTP fetch for provider imports (#126).

The fetch URL passes the shared checks and must use one of the adapter's hosts.
Redirects are never followed, the body is streamed and capped, and only the
adapter's content types are accepted. Like `imports/limits.py`, these bounds are code
constants (D-033): change them here. Logs name the provider and the outcome only,
never the URL or the payload.
"""

from __future__ import annotations

import asyncio
import logging

import httpx
from fastapi import status

from app.core.errors import ApiError
from app.modules.imports import limits
from app.modules.imports.providers.adapter import (
    ProviderAdapter,
    check_url,
    invalid_provider_url,
)

logger = logging.getLogger(__name__)

CONNECT_TIMEOUT_SECONDS = 5.0
READ_TIMEOUT_SECONDS = 10.0
# The read timeout is per read; this bounds one whole attempt, request and body (AID-058).
TOTAL_TIMEOUT_SECONDS = 30.0
MAX_RESPONSE_BYTES = limits.MAX_FILE_BYTES
# Retried once, and only after a connect error, any timeout or one of these statuses.
MAX_RETRIES = 1
RETRY_STATUSES = frozenset({502, 503, 504})
# Generic on purpose: no contact details or deployment names.
USER_AGENT = "PSL-import/1"


async def fetch_payload(
    adapter: ProviderAdapter,
    identifier: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> bytes:
    url = check_url(adapter.fetch_url(identifier))
    if url.host not in adapter.hosts:
        raise invalid_provider_url()
    async with httpx.AsyncClient(
        transport=transport,
        timeout=httpx.Timeout(READ_TIMEOUT_SECONDS, connect=CONNECT_TIMEOUT_SECONDS),
        follow_redirects=False,
        # Uncompressed only, so the byte cap holds for what is kept in memory.
        headers={"User-Agent": USER_AGENT, "Accept-Encoding": "identity"},
    ) as client:
        outcome = ""
        for _ in range(MAX_RETRIES + 1):
            try:
                async with (
                    asyncio.timeout(TOTAL_TIMEOUT_SECONDS),
                    client.stream("GET", url) as response,
                ):
                    if response.status_code not in RETRY_STATUSES:
                        return await _read(adapter, response)
                    outcome = f"status {response.status_code}"
            except (httpx.ConnectError, httpx.TimeoutException, TimeoutError) as error:
                outcome = type(error).__name__
            except httpx.HTTPError as error:
                raise _failed(adapter, type(error).__name__) from None
    raise _failed(adapter, outcome)


async def _read(adapter: ProviderAdapter, response: httpx.Response) -> bytes:
    if response.status_code != httpx.codes.OK:  # 3xx included: redirects are errors
        raise _failed(adapter, f"status {response.status_code}")
    media_type = response.headers.get("Content-Type", "").partition(";")[0].strip().lower()
    if media_type not in adapter.content_types:
        raise _failed(adapter, "unexpected content type")
    if response.headers.get("Content-Encoding", "identity").strip().lower() != "identity":
        raise _failed(adapter, "unexpected content encoding")
    body = bytearray()
    async for chunk in response.aiter_raw():
        if len(body) + len(chunk) > MAX_RESPONSE_BYTES:
            logger.warning("Provider fetch failed: provider=%s outcome=too large", adapter.name)
            limits.check_source_size(len(body) + len(chunk), limit=MAX_RESPONSE_BYTES)
        body += chunk
    logger.info("Provider fetch: provider=%s outcome=ok", adapter.name)
    return bytes(body)


def _failed(adapter: ProviderAdapter, outcome: str) -> ApiError:
    logger.warning("Provider fetch failed: provider=%s outcome=%s", adapter.name, outcome)
    return ApiError(
        status_code=status.HTTP_502_BAD_GATEWAY,
        code="import_provider_unavailable",
        message=f"The link could not be loaded from {adapter.name}. "
        "Check that it is public, then try again.",
    )
