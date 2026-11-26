"""The provider adapter contract and the shared URL checks (#126).

Every pasted link and every URL an adapter asks to fetch passes `check_url` first;
the registry then matches the exact hostname and the adapter checks the path. The
URL is parsed by httpx, the same parser that makes the request. Error details never
include the URL.
"""

from __future__ import annotations

import ipaddress
from typing import Protocol

import httpx
from fastapi import status

from app.core.errors import ApiError
from app.modules.imports.domain import ImportKind, ParseResult


class ProviderAdapter(Protocol):
    # Shown in error messages and logs.
    name: str
    # Exact lowercase hostnames for links and fetch URLs: no wildcards, no suffix matching.
    hosts: frozenset[str]
    # Query keys a link may carry; a link with any other key is rejected.
    query_keys: frozenset[str]
    # Media types, without parameters, that a fetched payload may have.
    content_types: frozenset[str]

    def identifier(self, link: httpx.URL) -> str | None:
        """The provider's identifier for a link past the shared checks; None for a bad path."""
        ...

    def fetch_url(self, identifier: str) -> str:
        """The HTTPS URL, on one of `hosts`, that holds the payload for `identifier`."""
        ...

    def parse(self, payload: bytes, *, kind: ImportKind) -> ParseResult:
        """Normalize a fetched payload with `domain.normalize_row`."""
        ...


def check_url(url: str) -> httpx.URL:
    """HTTPS on the default port, a hostname, no userinfo, no fragment."""
    try:
        parsed = httpx.URL(url)
    except httpx.InvalidURL:
        raise invalid_provider_url() from None
    if (
        parsed.scheme != "https"
        or not parsed.host
        or parsed.userinfo
        or parsed.port is not None  # httpx drops an explicit default :443
        or parsed.fragment
        or _is_ip_literal(parsed.host)
    ):
        raise invalid_provider_url()
    return parsed


def _is_ip_literal(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    return True


def invalid_provider_url() -> ApiError:
    return ApiError(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        code="import_invalid_provider_url",
        message="This is not a supported import link. Paste the public https:// link.",
    )
