from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from typing import Any

import httpx

type JsonMapping = Mapping[str, Any]
type SleepCallable = Callable[[float], Awaitable[None]]

SCRYFALL_API_BASE_URL = "https://api.scryfall.com"
SCRYFALL_USER_AGENT = "PSL/0.1 (Progressive Sealed League; local development)"
SCRYFALL_ACCEPT = "application/json;q=0.9,*/*;q=0.8"
TRANSIENT_STATUS_CODES = frozenset({408, 409, 425, 429, 500, 502, 503, 504})


class ScryfallClientError(RuntimeError):
    def __init__(self, message: str = "Scryfall request failed.") -> None:
        super().__init__(message)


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

    async def fetch_default_cards(self) -> list[JsonMapping]:
        return [card async for card in self.iter_default_cards()]

    async def iter_default_cards(self) -> AsyncIterator[JsonMapping]:
        bulk_payload = await self._request_json("/bulk-data/default-cards")
        if not isinstance(bulk_payload, Mapping):
            raise ScryfallClientError()

        download_uri = bulk_payload.get("download_uri")
        if not isinstance(download_uri, str) or not download_uri:
            raise ScryfallClientError()

        async for card in self._request_json_array_items(download_uri, absolute=True):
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
                )
            except httpx.HTTPError as exc:
                if attempt < self._max_attempts:
                    await self._sleep(_retry_delay(attempt=attempt))
                    continue
                raise ScryfallClientError() from exc

            if response.status_code in TRANSIENT_STATUS_CODES and attempt < self._max_attempts:
                await self._sleep(_retry_delay(attempt=attempt, response=response))
                continue

            if response.is_error:
                raise ScryfallClientError()

            try:
                return response.json()
            except ValueError as exc:
                raise ScryfallClientError() from exc

        raise ScryfallClientError()

    async def _request_json_array_items(
        self,
        path_or_url: str,
        *,
        absolute: bool = False,
    ) -> AsyncIterator[JsonMapping]:
        url = path_or_url if absolute else f"{self._base_url}{path_or_url}"
        headers = {
            "Accept": SCRYFALL_ACCEPT,
            "User-Agent": SCRYFALL_USER_AGENT,
        }
        for attempt in range(1, self._max_attempts + 1):
            yielded_any = False
            try:
                async with self._http_client.stream("GET", url, headers=headers) as response:
                    if (
                        response.status_code in TRANSIENT_STATUS_CODES
                        and attempt < self._max_attempts
                    ):
                        await response.aread()
                        await self._sleep(_retry_delay(attempt=attempt, response=response))
                        continue

                    if response.is_error:
                        raise ScryfallClientError()

                    decoder = json.JSONDecoder()
                    buffer = ""
                    started = False
                    finished = False

                    async for chunk in response.aiter_text():
                        buffer += chunk
                        while True:
                            buffer = buffer.lstrip()
                            if not started:
                                if not buffer:
                                    break
                                if buffer[0] != "[":
                                    raise ScryfallClientError()
                                buffer = buffer[1:]
                                started = True
                                continue

                            if not buffer:
                                break
                            if buffer[0] == "]":
                                buffer = buffer[1:]
                                if buffer.strip():
                                    raise ScryfallClientError()
                                finished = True
                                break
                            if buffer[0] == ",":
                                buffer = buffer[1:]
                                continue

                            try:
                                item, index = decoder.raw_decode(buffer)
                            except json.JSONDecodeError:
                                break

                            if not isinstance(item, Mapping):
                                raise ScryfallClientError()

                            yielded_any = True
                            yield item
                            buffer = buffer[index:]

                        if finished:
                            break

                    if not started or not finished:
                        raise ScryfallClientError()
                    return
            except ScryfallClientError:
                raise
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


__all__ = ["ScryfallClient", "ScryfallClientError"]
