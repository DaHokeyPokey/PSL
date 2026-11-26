"""The provider registry and the one entry point for provider-URL imports (#126).

A link passes the shared checks, is matched to a provider by exact hostname, checked
against that provider's query keys and path, fetched with the shared bounds and
parsed into the same `ParseResult` as file and pasted imports, ready for the #111
preview flow. There is no provider-specific commit path.
"""

from __future__ import annotations

import asyncio

import httpx
from fastapi import status

from app.core.errors import ApiError
from app.modules.imports import limits
from app.modules.imports.domain import ImportKind, ParseResult
from app.modules.imports.providers.adapter import (
    ProviderAdapter,
    check_url,
    invalid_provider_url,
)
from app.modules.imports.providers.fetch import fetch_payload

# Explicit allowlist: list each supported provider's adapter here (#127, #128).
PROVIDERS: tuple[ProviderAdapter, ...] = ()


async def import_from_provider_url(
    url: str,
    *,
    kind: ImportKind,
    transport: httpx.AsyncBaseTransport | None = None,
) -> ParseResult:
    link = check_url(url)
    adapter = next((provider for provider in PROVIDERS if link.host in provider.hosts), None)
    if adapter is None:
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="import_unsupported_provider",
            message="Links from this site are not supported. Import a file or pasted text.",
        )
    identifier = adapter.identifier(link) if set(link.params) <= adapter.query_keys else None
    if identifier is None:
        raise invalid_provider_url()
    payload = await fetch_payload(adapter, identifier, transport=transport)
    # Parsing a large payload is CPU-bound; keep it off the event loop.
    parsed = await asyncio.to_thread(adapter.parse, payload, kind=kind)
    limits.check_row_count(len(parsed.rows) + len(parsed.issues))
    return parsed
