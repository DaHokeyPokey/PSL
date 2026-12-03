"""Import rate limits (#115, D-037, AID-071): per-user budgets for previews and commits.

Text and file previews share `import.preview` (30 per 60 s); Vault and deck commits share
`import.commit` (10 per 60 s). Route tests use an in-memory limiter with the real limits;
the PostgreSQL counter shared by several engines is covered in
`tests/integration/test_postgres.py`.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from typing import Any
from unittest.mock import ANY

import pytest
from fastapi import Request
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.core.config import Settings
from app.core.security import hash_shared_correlation_value
from app.db.session import get_db_session
from app.main import app
from app.modules.auth import dependencies as auth_dependencies
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.imports import limits, routes
from app.modules.imports.xlsx_parser import SheetChoice
from tests.support.import_fakes import FakeImportRateLimiter
from tests.support.season_api_fixtures import _verified_context

TEXT_URL = "/api/v1/imports/preview"
FILE_URL = "/api/v1/imports/preview/file"
VAULT_URL = "/api/v1/imports/commit/profile-vault"
DECK_URL = "/api/v1/imports/commit/profile-deck"
PERMISSIONS = ("profile_vault.write", "profile_decks.write")
TOO_MANY = {
    "error": {
        "code": "rate_limit_exceeded",
        "message": "Too many requests. Please try again later.",
        "request_id": ANY,
    }
}
UNAVAILABLE = {
    "error": {
        "code": "import_rate_limiter_unavailable",
        "message": "Imports are temporarily unavailable.",
        "request_id": ANY,
    }
}


class _NoDatabase:
    """These requests never reach the database; the limiter only ends auth's read (AID-077)."""

    async def commit(self) -> None:
        return None


@pytest.fixture(autouse=True)
def users() -> Generator[dict[str, AuthenticatedSessionContext]]:
    """Two signed-in users, picked per request with the `x-test-user` header."""
    contexts = {
        "a": _verified_context(permissions=PERMISSIONS),
        "b": _verified_context(permissions=PERMISSIONS),
    }

    def signed_in(request: Request) -> AuthenticatedSessionContext:
        return contexts[request.headers["x-test-user"]]

    app.dependency_overrides.clear()
    app.dependency_overrides[get_db_session] = _NoDatabase
    app.dependency_overrides[require_verified_user] = signed_in
    yield contexts
    app.dependency_overrides.clear()


@pytest.fixture
def limiter() -> FakeImportRateLimiter:
    fake = FakeImportRateLimiter()
    app.dependency_overrides[routes.get_import_rate_limiter] = lambda: fake
    return fake


@pytest.fixture
def parse_calls(monkeypatch: pytest.MonkeyPatch) -> list[object]:
    """A parser that needs no database: every preview asks for a worksheet."""
    calls: list[object] = []

    def parse(**kwargs: object) -> SheetChoice:
        calls.append(kwargs)
        return SheetChoice(sheets=((0, "Cards"), (1, "More")))

    monkeypatch.setattr(routes, "parse_import_source", parse)
    return calls


def _client() -> TestClient:
    return TestClient(app, raise_server_exceptions=False)


def _preview_text(client: TestClient, user: str = "a", **body: Any) -> Any:
    payload = {"destination": "profile_vault", "text": "1 Opt", **body}
    return client.post(TEXT_URL, json=payload, headers={"x-test-user": user})


def _preview_file(client: TestClient, user: str = "a") -> Any:
    return client.post(
        FILE_URL,
        params={"destination": "profile_deck", "filename": "cards.xlsx"},
        content=b"workbook bytes",
        headers={"x-test-user": user},
    )


def _commit(client: TestClient, url: str, user: str = "a") -> Any:
    # A body without rows: invalid, so the commit never reaches the database.
    return client.post(url, json={}, headers={"x-test-user": user})


def test_text_and_file_previews_share_one_budget(
    limiter: FakeImportRateLimiter, parse_calls: list[object]
) -> None:
    client = _client()

    responses = [
        (_preview_text(client) if index % 2 else _preview_file(client)) for index in range(30)
    ]

    assert [response.status_code for response in responses] == [200] * 30
    for response in (_preview_text(client), _preview_file(client)):
        assert response.status_code == 429
        assert response.json() == TOO_MANY
    assert len(parse_calls) == 30


def test_vault_and_deck_commits_share_one_budget(limiter: FakeImportRateLimiter) -> None:
    client = _client()

    responses = [_commit(client, VAULT_URL if index % 2 else DECK_URL) for index in range(10)]

    # Invalid commits still spend the budget.
    assert [response.status_code for response in responses] == [422] * 10
    for url in (VAULT_URL, DECK_URL):
        response = _commit(client, url)
        assert response.status_code == 429
        assert response.json() == TOO_MANY


def test_commits_over_the_row_limit_still_spend_the_budget(
    limiter: FakeImportRateLimiter,
    users: dict[str, AuthenticatedSessionContext],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(limits, "MAX_ROWS", 2)
    client = _client()
    row = {"card_printing_id": str(uuid.uuid4()), "quantity": 1}
    deck = {"name": "Imported", "minimum_legal_card_count": 60}
    headers = {"x-test-user": "a"}

    responses = [
        client.post(VAULT_URL, json={"rows": [row] * 3}, headers=headers)
        if index % 2
        else client.post(
            DECK_URL, json={**deck, "rows": [{**row, "section": "mainboard"}] * 3}, headers=headers
        )
        for index in range(10)
    ]

    codes = [response.json()["error"]["code"] for response in responses]
    assert codes == ["import_row_limit_exceeded"] * 10
    assert limiter.counts.get(("import.commit", users["a"].user.id)) == 10
    response = client.post(VAULT_URL, json={"rows": [row]}, headers=headers)
    assert response.status_code == 429
    assert response.json() == TOO_MANY


def test_an_invalid_preview_still_spends_the_budget(
    limiter: FakeImportRateLimiter, parse_calls: list[object]
) -> None:
    client = _client()

    invalid = [_preview_text(client, text=None) for _ in range(30)]

    assert [response.status_code for response in invalid] == [422] * 30
    assert _preview_text(client).status_code == 429
    assert parse_calls == []


def test_an_oversized_file_preview_spends_budget_but_an_oversized_commit_does_not(
    limiter: FakeImportRateLimiter,
    parse_calls: list[object],
    users: dict[str, AuthenticatedSessionContext],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Commits cap the body before any dependency runs; the file preview reads its body in
    # the handler, after the limiter.
    monkeypatch.setattr(limits, "MAX_FILE_BYTES", 1)
    client = _client()

    responses = [_preview_file(client), _commit(client, VAULT_URL), _commit(client, DECK_URL)]

    assert [response.status_code for response in responses] == [413] * 3
    assert {response.json()["error"]["code"] for response in responses} == {"import_too_large"}
    assert limiter.counts == {("import.preview", users["a"].user.id): 1}
    assert parse_calls == []


def test_preview_and_commit_budgets_are_independent(
    limiter: FakeImportRateLimiter, parse_calls: list[object]
) -> None:
    client = _client()
    for _ in range(10):
        _commit(client, VAULT_URL)
    assert _commit(client, DECK_URL).status_code == 429

    assert _preview_text(client).status_code == 200
    assert _preview_file(client).status_code == 200


def test_each_user_has_their_own_budget(
    limiter: FakeImportRateLimiter,
    parse_calls: list[object],
    users: dict[str, AuthenticatedSessionContext],
) -> None:
    client = _client()
    for _ in range(30):
        _preview_text(client, user="a")
    for _ in range(10):
        _commit(client, VAULT_URL, user="a")
    assert _preview_text(client, user="a").status_code == 429
    assert _commit(client, DECK_URL, user="a").status_code == 429

    assert _preview_file(client, user="b").status_code == 200
    assert _commit(client, DECK_URL, user="b").status_code == 422
    assert limiter.counts[("import.preview", users["b"].user.id)] == 1
    assert limiter.counts[("import.commit", users["b"].user.id)] == 1


def test_anonymous_requests_spend_nothing(
    limiter: FakeImportRateLimiter, monkeypatch: pytest.MonkeyPatch
) -> None:
    del app.dependency_overrides[require_verified_user]
    monkeypatch.setattr(limits, "MAX_ROWS", 2)
    client = _client()
    # Over the row limit too: the user is resolved before the rows are counted.
    rows: dict[str, list[dict[str, object]]] = {"rows": [{}] * 3}

    responses = [
        client.post(TEXT_URL, json={"destination": "profile_vault", "text": "1 Opt"}),
        client.post(FILE_URL, params={"destination": "profile_vault", "filename": "a.txt"}),
        client.post(VAULT_URL, json=rows),
        client.post(DECK_URL, json=rows),
    ]

    assert [response.status_code for response in responses] == [401] * 4
    assert limiter.counts == {}


@pytest.mark.parametrize(
    "send",
    [
        lambda client: _preview_text(client),
        lambda client: _preview_file(client),
        lambda client: _commit(client, VAULT_URL),
        lambda client: _commit(client, DECK_URL),
    ],
    ids=["text-preview", "file-preview", "vault-commit", "deck-commit"],
)
def test_an_unreachable_counter_fails_closed(
    send: Any, parse_calls: list[object], monkeypatch: pytest.MonkeyPatch
) -> None:
    def no_database() -> object:
        raise RuntimeError("database down")

    monkeypatch.setattr(auth_dependencies, "get_engine", no_database)

    response = send(_client())

    assert response.status_code == 503
    assert response.json() == UNAVAILABLE
    assert parse_calls == []


def test_production_without_the_shared_key_fails_closed() -> None:
    settings = Settings(
        environment="production",
        audit_correlation_key=SecretStr("test-" + "audit-correlation-key"),
    )

    with pytest.raises(auth_dependencies.AuthRateLimiterUnavailableError):
        asyncio.run(
            routes.PostgresImportRateLimiter().consume(
                scope="import.preview", user_id=uuid.uuid4(), settings=settings
            )
        )


@pytest.mark.parametrize(("scope", "limit"), [("import.preview", 30), ("import.commit", 10)])
def test_the_counter_key_is_an_hmac_of_the_user_id(
    scope: str, limit: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = Settings(environment="test", auth_rate_limit_key="test-import-rate-limit-key")
    user_id = uuid.uuid4()
    counted: list[dict[str, object]] = []

    async def consume_rate_limit(**kwargs: object) -> bool:
        counted.append(kwargs)
        return True

    monkeypatch.setattr(routes, "consume_rate_limit", consume_rate_limit)

    allowed = asyncio.run(
        routes.PostgresImportRateLimiter().consume(scope=scope, user_id=user_id, settings=settings)
    )

    assert allowed
    assert counted == [
        {
            "scope": scope,
            "client_key_hash": hash_shared_correlation_value(
                str(user_id), purpose=f"{scope}-rate-limit-user", key="test-import-rate-limit-key"
            ),
            "max_attempts": limit,
            "window_seconds": 60.0,
        }
    ]
    assert str(user_id) not in str(counted)
