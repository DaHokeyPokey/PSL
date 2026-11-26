"""Provider-URL import framework (#126): URL checks, bounded fetch and the registry.

Every test uses `httpx.MockTransport` and a fake provider on reserved `.test`
hostnames; nothing contacts the network.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import AsyncIterator, Mapping

import httpx
import pytest

from app.core.errors import ApiError
from app.modules.imports import limits
from app.modules.imports.domain import (
    ImportKind,
    ImportRow,
    ParseResult,
    SourceSection,
    normalize_row,
)
from app.modules.imports.providers import fetch, registry
from app.modules.imports.providers.adapter import ProviderAdapter

HOST = "decks.example.test"
LINK = f"https://{HOST}/decks/abc123"
JSON = {"Content-Type": "application/json"}
EMPTY_DECK = b'{"cards": []}'


class FakeDecks:
    """A test-only provider: links are `/decks/<id>`, fetched from `/api/decks/<id>`."""

    name = "Fake Decks"
    hosts = frozenset({HOST})
    query_keys = frozenset({"view"})
    content_types = frozenset({"application/json"})

    def identifier(self, link: httpx.URL) -> str | None:
        match = re.fullmatch(r"/decks/([a-z0-9]{1,32})", link.path)
        return match[1] if match else None

    def fetch_url(self, identifier: str) -> str:
        return f"https://{HOST}/api/decks/{identifier}"

    def parse(self, payload: bytes, *, kind: ImportKind) -> ParseResult:
        rows = []
        for line_number, card in enumerate(json.loads(payload)["cards"], start=1):
            row = normalize_row(
                line_number=line_number,
                source_text=card["name"],
                quantity=card["quantity"],
                card_name=card["name"],
                section=SourceSection.MAINBOARD,
            )
            assert isinstance(row, ImportRow)
            rows.append(row)
        return ParseResult(kind=kind, rows=tuple(rows))


class OffListFetch(FakeDecks):
    """A broken provider whose fetch URL fails the shared checks."""

    def __init__(self, target: str) -> None:
        self.target = target

    def fetch_url(self, identifier: str) -> str:
        return self.target


class Server:
    """Records requests and answers each with the next queued response or error."""

    def __init__(self, *answers: httpx.Response | Exception) -> None:
        self.answers = list(answers)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


@pytest.fixture(autouse=True)
def _fake_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    providers: tuple[ProviderAdapter, ...] = (FakeDecks(),)
    monkeypatch.setattr(registry, "PROVIDERS", providers)


def _ok(body: bytes, headers: Mapping[str, str] = JSON) -> httpx.Response:
    """A 200 whose body streams like a real one; httpx pre-reads `bytes` content."""

    async def stream() -> AsyncIterator[bytes]:
        yield body

    return httpx.Response(200, headers=headers, content=stream())


def _deck(*cards: tuple[str, int]) -> httpx.Response:
    cards_json = [{"name": name, "quantity": quantity} for name, quantity in cards]
    return _ok(json.dumps({"cards": cards_json}).encode())


def _import(url: str, server: Server | None = None) -> ParseResult:
    transport = httpx.MockTransport(server or Server())
    return asyncio.run(
        registry.import_from_provider_url(url, kind=ImportKind.DECK, transport=transport)
    )


def _error(url: str, server: Server | None = None) -> ApiError:
    with pytest.raises(ApiError) as caught:
        _import(url, server)
    return caught.value


def test_a_registered_provider_link_imports_normalized_rows() -> None:
    server = Server(_deck(("Lightning Bolt", 4), ("Island", 20)))

    result = _import(LINK, server)

    assert result.kind is ImportKind.DECK
    assert result.issues == ()
    assert [(row.card_name, row.quantity, row.section) for row in result.rows] == [
        ("Lightning Bolt", 4, SourceSection.MAINBOARD),
        ("Island", 20, SourceSection.MAINBOARD),
    ]
    [request] = server.requests
    assert request.method == "GET"
    assert str(request.url) == f"https://{HOST}/api/decks/abc123"
    assert request.headers["User-Agent"] == fetch.USER_AGENT
    assert request.headers["Accept-Encoding"] == "identity"
    timeout = request.extensions["timeout"]
    assert (timeout["connect"], timeout["read"]) == (
        fetch.CONNECT_TIMEOUT_SECONDS,
        fetch.READ_TIMEOUT_SECONDS,
    )


@pytest.mark.parametrize(
    "url",
    [
        f"https://{HOST.upper()}/decks/abc123",  # hostnames are case-insensitive
        f"https://{HOST}:443/decks/abc123",  # the default port, written out
        f"{LINK}?view=list",  # a query key the provider declared
    ],
)
def test_equivalent_and_declared_link_forms_are_accepted(url: str) -> None:
    assert len(_import(url, Server(_deck(("Island", 1)))).rows) == 1


@pytest.mark.parametrize(
    "url",
    [
        "https://other.example.test/decks/abc123",  # no provider registered
        f"https://{HOST}.evil.test/decks/abc123",  # allowlisted name as a prefix
        f"https://evil{HOST}/decks/abc123",  # allowlisted name as a suffix
        f"https://sub.{HOST}/decks/abc123",  # subdomain
        "https://example.test/decks/abc123",  # parent domain
        f"https://{HOST}./decks/abc123",  # trailing dot
        f"https://evil.test/{HOST}/decks/abc123",  # allowlisted name in the path
        f"https://evil.test?@{HOST}/decks/abc123",  # allowlisted name in the query
        "https://decks.example.test%2Eevil.test/decks/abc123",  # encoded dot
        "https://dеcks.example.test/decks/abc123",  # Cyrillic homograph
        "https://2130706433/decks/abc123",  # decimal IPv4 spelling
        "https://0x7f.1/decks/abc123",  # hex IPv4 spelling
    ],
)
def test_hosts_not_registered_exactly_are_unsupported(url: str) -> None:
    server = Server()

    error = _error(url, server)

    assert (error.status_code, error.code) == (422, "import_unsupported_provider")
    assert server.requests == []


def test_with_no_providers_registered_every_link_is_unsupported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(registry, "PROVIDERS", ())

    assert _error(LINK).code == "import_unsupported_provider"


@pytest.mark.parametrize(
    "url",
    [
        f"http://{HOST}/decks/abc123",  # not HTTPS
        f"ftp://{HOST}/decks/abc123",
        f"//{HOST}/decks/abc123",  # no scheme
        f"{HOST}/decks/abc123",
        "https:///decks/abc123",  # no host
        "",
        f"https://user:secret@{HOST}/decks/abc123",  # embedded credentials
        f"https://user@{HOST}/decks/abc123",
        f"https://:@{HOST}/decks/abc123",
        f"https://evil.test\\@{HOST}/decks/abc123",  # backslash before the userinfo
        f"https://{HOST}:8443/decks/abc123",  # unexpected ports
        f"https://{HOST}:80/decks/abc123",
        f"https://{HOST}:99999/decks/abc123",
        "https://127.0.0.1/decks/abc123",  # IP literals
        "https://[::1]/decks/abc123",
        "https://[::ffff:127.0.0.1]/decks/abc123",
        f"https://evil.test#@{HOST}/decks/abc123",  # a fragment hiding the real host
        f"{LINK}#cards",  # fragments
        f"{LINK}?utm_source=x",  # query keys the provider did not declare
        f"{LINK}?view=list&page=2",
        f"https://{HOST}/decks/",  # path shapes the provider does not accept
        f"{LINK}/extra",
        f"https://{HOST}/api/decks/abc123",
        f"{LINK}\n",  # control character
    ],
)
def test_links_failing_the_url_checks_are_rejected_before_any_request(url: str) -> None:
    server = Server()

    error = _error(url, server)

    assert (error.status_code, error.code) == (422, "import_invalid_provider_url")
    assert server.requests == []


@pytest.mark.parametrize(
    "target",
    [
        "https://evil.test/api/decks/abc123",
        f"http://{HOST}/api/decks/abc123",
        f"https://{HOST}:8443/api/decks/abc123",
        f"https://user@{HOST}/api/decks/abc123",
    ],
)
def test_a_fetch_url_off_the_allowlist_is_never_requested(
    monkeypatch: pytest.MonkeyPatch, target: str
) -> None:
    providers: tuple[ProviderAdapter, ...] = (OffListFetch(target),)
    monkeypatch.setattr(registry, "PROVIDERS", providers)
    server = Server()

    assert _error(LINK, server).code == "import_invalid_provider_url"
    assert server.requests == []


@pytest.mark.parametrize("status_code", [301, 302, 303, 307, 308])
def test_redirects_are_never_followed(status_code: int) -> None:
    redirect = httpx.Response(status_code, headers={"Location": "https://evil.test/deck"})
    server = Server(redirect, _deck(("Island", 1)))

    error = _error(LINK, server)

    assert (error.status_code, error.code) == (502, "import_provider_unavailable")
    assert len(server.requests) == 1


def test_an_oversized_response_stops_reading_at_the_limit() -> None:
    chunk = b" " * 65_536
    sent = 0

    async def endless() -> AsyncIterator[bytes]:
        nonlocal sent
        while True:
            sent += 1
            yield chunk

    error = _error(LINK, Server(httpx.Response(200, headers=JSON, content=endless())))

    assert (error.status_code, error.code) == (413, "import_too_large")
    assert sent * len(chunk) <= fetch.MAX_RESPONSE_BYTES + len(chunk)


def test_a_response_of_exactly_the_limit_is_read() -> None:
    body = EMPTY_DECK.ljust(fetch.MAX_RESPONSE_BYTES)

    assert _import(LINK, Server(_ok(body))).rows == ()


@pytest.mark.parametrize("error", [httpx.ConnectTimeout, httpx.ReadTimeout, httpx.ConnectError])
def test_timeouts_and_connect_errors_are_retried_once(error: type[httpx.TransportError]) -> None:
    server = Server(error("simulated"), error("simulated"), _deck(("Island", 1)))

    failure = _error(LINK, server)

    assert (failure.status_code, failure.code) == (502, "import_provider_unavailable")
    assert len(server.requests) == 2


def _drip() -> httpx.Response:
    """A valid deck sent a byte at a time: each read is quick, the whole body is slow."""

    async def stream() -> AsyncIterator[bytes]:
        yield EMPTY_DECK
        for _ in range(20):
            await asyncio.sleep(0.02)
            yield b" "

    return httpx.Response(200, headers=JSON, content=stream())


def test_a_dripping_response_hits_the_total_deadline_and_is_retried_once(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(fetch, "TOTAL_TIMEOUT_SECONDS", 0.1)
    caplog.set_level(logging.INFO, logger="app.modules.imports.providers")
    server = Server(_drip(), _drip(), _deck(("Island", 1)))

    error = _error(LINK, server)

    assert (error.status_code, error.code) == (502, "import_provider_unavailable")
    assert len(server.requests) == 2
    [record] = _provider_logs(caplog)
    assert record.levelno == logging.WARNING
    assert "Fake Decks" in record.getMessage()


@pytest.mark.parametrize("status_code", [502, 503, 504])
def test_gateway_errors_are_retried_once(status_code: int) -> None:
    server = Server(httpx.Response(status_code), httpx.Response(status_code), _deck(("Island", 1)))

    assert _error(LINK, server).code == "import_provider_unavailable"
    assert len(server.requests) == 2


@pytest.mark.parametrize(
    "first",
    [httpx.ReadTimeout("simulated"), httpx.Response(503)],
    ids=["timeout", "503"],
)
def test_a_transient_failure_then_success_imports(first: httpx.Response | Exception) -> None:
    server = Server(first, _deck(("Island", 1)))

    assert len(_import(LINK, server).rows) == 1
    assert len(server.requests) == 2


@pytest.mark.parametrize(
    "first",
    [
        httpx.Response(404),
        httpx.Response(429),
        httpx.Response(500),
        httpx.RemoteProtocolError("simulated"),
    ],
    ids=["404", "429", "500", "protocol-error"],
)
def test_other_failures_are_not_retried(first: httpx.Response | Exception) -> None:
    server = Server(first, _deck(("Island", 1)))

    error = _error(LINK, server)

    assert (error.status_code, error.code) == (502, "import_provider_unavailable")
    assert len(server.requests) == 1


@pytest.mark.parametrize(
    "headers",
    [
        {"Content-Type": "text/html"},
        {},
        {"Content-Type": "application/json", "Content-Encoding": "gzip"},
    ],
    ids=["html", "no-content-type", "compressed"],
)
def test_content_the_provider_did_not_declare_is_rejected(headers: dict[str, str]) -> None:
    assert _error(LINK, Server(_ok(EMPTY_DECK, headers))).code == "import_provider_unavailable"


def test_content_type_parameters_and_case_are_ignored() -> None:
    headers = {"Content-Type": "Application/JSON; charset=utf-8"}

    assert _import(LINK, Server(_ok(EMPTY_DECK, headers))).rows == ()


def test_provider_rows_are_held_to_the_import_row_limit() -> None:
    cards = [{"name": "Island", "quantity": 1}] * (limits.MAX_ROWS + 1)
    error = _error(LINK, Server(_ok(json.dumps({"cards": cards}).encode())))

    assert (error.status_code, error.code) == (422, "import_row_limit_exceeded")


def _provider_logs(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.name.startswith("app.modules.imports.providers")]


def test_a_successful_fetch_logs_the_provider_but_not_the_link_or_payload(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO, logger="app.modules.imports.providers")

    _import(f"{LINK}?view=private-token", Server(_deck(("Secret Card", 1))))

    [record] = _provider_logs(caplog)
    assert record.levelno == logging.INFO
    assert "Fake Decks" in record.getMessage()
    for private in ("private-token", "Secret Card", HOST, "abc123"):
        assert private not in caplog.text


def test_a_failed_fetch_logs_the_provider_and_outcome_as_a_warning(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO, logger="app.modules.imports.providers")

    _error(LINK, Server(httpx.Response(404)))

    [record] = _provider_logs(caplog)
    assert record.levelno == logging.WARNING
    assert "Fake Decks" in record.getMessage()
    assert "404" in record.getMessage()
    assert HOST not in caplog.text
