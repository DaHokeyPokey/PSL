from __future__ import annotations

import asyncio
import json
import zlib
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from urllib.parse import unquote, urlsplit

import httpx

type JsonMapping = Mapping[str, Any]
type SleepCallable = Callable[[float], Awaitable[None]]

SCRYFALL_API_BASE_URL = "https://api.scryfall.com"
SCRYFALL_USER_AGENT = "PSL/0.1 (Progressive Sealed League; local development)"
SCRYFALL_ACCEPT = "application/json;q=0.9,*/*;q=0.8"
TRANSIENT_STATUS_CODES = frozenset({408, 409, 425, 429, 500, 502, 503, 504})
SCRYFALL_BULK_DATA_HOST = "data.scryfall.io"
SCRYFALL_BULK_DATA_PATH_PREFIX = "/default-cards/"
INVALID_BULK_DOWNLOAD_TARGET_MESSAGE = "Scryfall bulk download target is invalid."
GZIP_FIRST_BYTE = 0x1F
GZIP_WBITS = zlib.MAX_WBITS | 16


class ScryfallClientError(RuntimeError):
    def __init__(self, message: str = "Scryfall request failed.") -> None:
        super().__init__(message)


@dataclass(frozen=True)
class ScryfallBulkFile:
    """The default_cards bulk file Scryfall currently offers."""

    updated_at: str | None
    download_uri: str


def _timestamp_or_none(value: object) -> str | None:
    # Kept as Scryfall sent it, but only when it is a real timestamp: runs store and compare it.
    if not isinstance(value, str):
        return None
    try:
        datetime.fromisoformat(value)
    except ValueError:
        return None
    return value


def _validate_bulk_download_url(download_uri: str) -> None:
    try:
        parsed = urlsplit(download_uri)
        hostname = parsed.hostname
        port = parsed.port
    except ValueError:
        raise ScryfallClientError(INVALID_BULK_DOWNLOAD_TARGET_MESSAGE) from None

    decoded_path = unquote(parsed.path)
    bulk_filename = decoded_path.removeprefix(SCRYFALL_BULK_DATA_PATH_PREFIX)
    if (
        any(ord(character) < 0x20 or ord(character) == 0x7F for character in download_uri)
        or any(ord(character) < 0x20 or ord(character) == 0x7F for character in decoded_path)
        or parsed.scheme.lower() != "https"
        or hostname is None
        or hostname.lower() != SCRYFALL_BULK_DATA_HOST
        or parsed.username is not None
        or parsed.password is not None
        or port not in (None, 443)
        or parsed.netloc.endswith(":")
        or parsed.query
        or parsed.fragment
        or "?" in download_uri
        or "#" in download_uri
        or not bulk_filename
        or "/" in bulk_filename
        or "\\" in decoded_path
        or any(part in {".", ".."} for part in decoded_path.split("/"))
    ):
        raise ScryfallClientError(INVALID_BULK_DOWNLOAD_TARGET_MESSAGE)


class ScryfallClient:
    def __init__(
        self,
        *,
        http_client: httpx.AsyncClient,
        base_url: str = SCRYFALL_API_BASE_URL,
        max_attempts: int = 3,
        sleep: SleepCallable = asyncio.sleep,
    ) -> None:
        self._http_client = http_client
        self._base_url = base_url.rstrip("/")
        self._max_attempts = max(1, max_attempts)
        self._sleep = sleep

    async def fetch_sets(self) -> list[JsonMapping]:
        payload = await self._request_json("/sets")
        data = _list_data(payload)
        if data is None:
            raise ScryfallClientError()
        return data

    async def fetch_default_cards_bulk(self) -> ScryfallBulkFile:
        bulk_payload = await self._request_json("/bulk-data/default-cards")
        if not isinstance(bulk_payload, Mapping):
            raise ScryfallClientError()

        # Scryfall's bulk metadata only offers the gzipped JSON Lines file; download_uri is gone.
        download_uri = bulk_payload.get("jsonl_download_uri")
        if not isinstance(download_uri, str) or not download_uri:
            raise ScryfallClientError(INVALID_BULK_DOWNLOAD_TARGET_MESSAGE)
        _validate_bulk_download_url(download_uri)

        return ScryfallBulkFile(
            updated_at=_timestamp_or_none(bulk_payload.get("updated_at")),
            download_uri=download_uri,
        )

    async def iter_default_cards(self, download_uri: str) -> AsyncIterator[JsonMapping]:
        _validate_bulk_download_url(download_uri)
        async for card in self._request_gzip_jsonl_items(download_uri):
            yield card

    async def _request_json(self, path_or_url: str, *, absolute: bool = False) -> object:
        url = path_or_url if absolute else f"{self._base_url}{path_or_url}"
        for attempt in range(1, self._max_attempts + 1):
            try:
                response = await self._http_client.get(
                    url,
                    headers={
                        "Accept": SCRYFALL_ACCEPT,
                        "User-Agent": SCRYFALL_USER_AGENT,
                    },
                    follow_redirects=False,
                )
            except httpx.HTTPError as exc:
                if attempt < self._max_attempts:
                    await self._sleep(_retry_delay(attempt=attempt))
                    continue
                raise ScryfallClientError() from exc

            if response.status_code in TRANSIENT_STATUS_CODES and attempt < self._max_attempts:
                await self._sleep(_retry_delay(attempt=attempt, response=response))
                continue

            if 300 <= response.status_code < 400:
                raise ScryfallClientError()
            if response.is_error:
                raise ScryfallClientError()

            try:
                return response.json()
            except ValueError as exc:
                raise ScryfallClientError() from exc

        raise ScryfallClientError()

    async def _request_gzip_jsonl_items(self, url: str) -> AsyncIterator[JsonMapping]:
        headers = {
            "Accept": SCRYFALL_ACCEPT,
            # The file is already gzip; asking for nothing else keeps every layer decodable here.
            "Accept-Encoding": "gzip",
            "User-Agent": SCRYFALL_USER_AGENT,
        }
        for attempt in range(1, self._max_attempts + 1):
            yielded_any = False
            try:
                async with self._http_client.stream(
                    "GET",
                    url,
                    headers=headers,
                    follow_redirects=False,
                ) as response:
                    if (
                        response.status_code in TRANSIENT_STATUS_CODES
                        and attempt < self._max_attempts
                    ):
                        await response.aread()
                        await self._sleep(_retry_delay(attempt=attempt, response=response))
                        continue

                    if 300 <= response.status_code < 400:
                        raise ScryfallClientError()
                    if response.is_error:
                        raise ScryfallClientError()

                    # Raw bytes, so every gzip layer goes through a decoder that checks it ended.
                    content_encoding = response.headers.get("Content-Encoding", "identity")
                    content_encoding = content_encoding.strip().lower()
                    if content_encoding not in {"identity", "gzip"}:
                        raise ScryfallClientError()
                    transfer = _GzipStream() if content_encoding == "gzip" else None
                    payload: _GzipStream | None = None
                    started = False
                    pending = b""
                    async for chunk in response.aiter_raw():
                        data = transfer.feed(chunk) if transfer is not None else chunk
                        if not data:
                            continue
                        if not started:
                            started = True
                            # A gzip header after the transfer layer means the body is the .gz
                            # file itself rather than plain JSON Lines.
                            if data[0] == GZIP_FIRST_BYTE:
                                payload = _GzipStream()
                        pending += payload.feed(data) if payload is not None else data
                        *lines, pending = pending.split(b"\n")
                        for line in lines:
                            if line.strip():
                                yielded_any = True
                                yield _jsonl_item(line)

                    if transfer is not None:
                        transfer.finish()
                    if not started:
                        raise ScryfallClientError()
                    if payload is not None:
                        payload.finish()
                    if pending.strip():
                        yielded_any = True
                        yield _jsonl_item(pending)
                    return
            except ScryfallClientError:
                raise
            except zlib.error as exc:
                raise ScryfallClientError() from exc
            except httpx.HTTPError as exc:
                if attempt < self._max_attempts and not yielded_any:
                    await self._sleep(_retry_delay(attempt=attempt))
                    continue
                raise ScryfallClientError() from exc

        raise ScryfallClientError()


def _retry_delay(*, attempt: int, response: httpx.Response | None = None) -> float:
    if response is not None:
        retry_after = response.headers.get("retry-after")
        if retry_after is not None:
            try:
                return max(float(retry_after), 0.0)
            except ValueError:
                pass
    return float(2 ** (attempt - 1))


def _list_data(payload: object) -> list[JsonMapping] | None:
    if not isinstance(payload, Mapping):
        return None

    data = payload.get("data")
    if not isinstance(data, list):
        return None

    items: list[JsonMapping] = []
    for item in data:
        if not isinstance(item, Mapping):
            return None
        items.append(item)
    return items


class _GzipStream:
    """Gunzips a stream chunk by chunk; finish() fails unless the last member ended cleanly."""

    def __init__(self) -> None:
        self._member = zlib.decompressobj(GZIP_WBITS)

    def feed(self, data: bytes) -> bytes:
        output = b""
        while data:
            if self._member.eof:
                # gzip allows several members back to back; each one is its own stream.
                self._member = zlib.decompressobj(GZIP_WBITS)
            output += self._member.decompress(data)
            data = self._member.unused_data
        return output

    def finish(self) -> None:
        if not self._member.eof:
            raise ScryfallClientError()


def _jsonl_item(line: bytes) -> JsonMapping:
    try:
        item = json.loads(line)
    except ValueError:
        raise ScryfallClientError() from None
    if not isinstance(item, Mapping):
        raise ScryfallClientError()
    return item


__all__ = ["ScryfallBulkFile", "ScryfallClient", "ScryfallClientError"]
