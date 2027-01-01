import asyncio
import json
import logging
from collections.abc import AsyncIterator, Generator
from pathlib import Path
from typing import Any
from unittest.mock import ANY

import pytest
from alembic.script import ScriptDirectory
from fastapi import Body, FastAPI, Request
from fastapi.dependencies.models import Dependant
from fastapi.responses import StreamingResponse
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from pydantic import BaseModel, SecretStr
from starlette.types import Message

from app import main as app_main
from app.core import config
from app.core.config import Settings
from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_admin_user, require_verified_user
from app.modules.imports import limits as import_limits
from app.modules.imports import routes as import_routes
from tests.support.import_fakes import FakeImportRateLimiter
from tests.support.season_api_fixtures import _verified_context

_MIGRATIONS_DIR = Path(app_main.__file__).resolve().parent / "db" / "migrations"
_MIGRATION_HEAD = ScriptDirectory(str(_MIGRATIONS_DIR)).get_current_head()


class _FakeResult:
    def __init__(self, value: object) -> None:
        self.value = value

    def scalar_one_or_none(self) -> object:
        return self.value


class _FakeDatabaseSession:
    def __init__(
        self,
        *,
        error: Exception | None = None,
        delay: float = 0.0,
        revision: str | None = _MIGRATION_HEAD,
        revision_error: Exception | None = None,
    ) -> None:
        self.error = error
        self.delay = delay
        # What the alembic_version query answers, or raises (a database never migrated).
        self.revision = revision
        self.revision_error = revision_error
        self.statements: list[object] = []

    async def __aenter__(self) -> _FakeDatabaseSession:
        return self

    async def __aexit__(
        self,
        exc_type: object,
        exc_value: object,
        traceback: object,
    ) -> None:
        return None

    async def execute(self, statement: object) -> _FakeResult:
        self.statements.append(statement)
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        if "alembic_version" in str(statement):
            if self.revision_error is not None:
                raise self.revision_error
            return _FakeResult(self.revision)
        return _FakeResult(1)


class _FakeSessionmaker:
    def __init__(self, session: _FakeDatabaseSession) -> None:
        self.session = session

    def __call__(self) -> _FakeDatabaseSession:
        return self.session


def _dependency_calls(dependant: Dependant) -> set[object]:
    calls: set[object] = set()
    for dependency in dependant.dependencies:
        if dependency.call is not None:
            calls.add(dependency.call)
        calls.update(_dependency_calls(dependency))
    return calls


def test_healthz() -> None:
    client = TestClient(app)

    response = client.get("/healthz")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": "Progressive Sealed League API",
    }


def test_readyz_reports_database_ready(monkeypatch: pytest.MonkeyPatch) -> None:
    session = _FakeDatabaseSession()
    monkeypatch.setattr(app_main, "get_sessionmaker", lambda: _FakeSessionmaker(session))

    response = TestClient(app).get("/readyz")

    assert response.status_code == 200
    assert response.json() == {"status": "ready"}
    assert [str(statement) for statement in session.statements] == [
        "SELECT 1",
        "SELECT version_num FROM alembic_version",
    ]


def test_readyz_is_not_ready_while_the_database_is_behind_the_code_and_recovers(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    session = _FakeDatabaseSession(revision="20261209_0046")
    monkeypatch.setattr(app_main, "get_sessionmaker", lambda: _FakeSessionmaker(session))
    client = TestClient(app_main.create_app())
    caplog.set_level(logging.WARNING, logger="app.main")

    first = client.get("/readyz")
    second = client.get("/readyz")

    assert (first.status_code, first.json()) == (503, {"status": "not_ready"})
    assert (second.status_code, second.json()) == (503, {"status": "not_ready"})
    # One warning naming both revisions, not one per health-check poll.
    warnings = [record.getMessage() for record in caplog.records if record.name == "app.main"]
    assert len(warnings) == 1
    assert "20261209_0046" in warnings[0]
    assert str(_MIGRATION_HEAD) in warnings[0]

    session.revision = _MIGRATION_HEAD  # `alembic upgrade head` finished.
    recovered = client.get("/readyz")

    assert (recovered.status_code, recovered.json()) == (200, {"status": "ready"})


@pytest.mark.parametrize("revision", ["20991231_9999", None], ids=["ahead", "empty_table"])
def test_readyz_is_not_ready_when_the_database_is_ahead_or_has_no_revision(
    monkeypatch: pytest.MonkeyPatch,
    revision: str | None,
) -> None:
    session = _FakeDatabaseSession(revision=revision)
    monkeypatch.setattr(app_main, "get_sessionmaker", lambda: _FakeSessionmaker(session))

    response = TestClient(app).get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "not_ready"}


def test_readyz_is_not_ready_without_an_alembic_version_table(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _FakeDatabaseSession(
        revision_error=RuntimeError('relation "alembic_version" does not exist'),
    )
    monkeypatch.setattr(app_main, "get_sessionmaker", lambda: _FakeSessionmaker(session))

    response = TestClient(app).get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "not_ready"}
    assert "alembic_version" not in response.text


def test_readyz_compares_with_the_newest_migration_file(monkeypatch: pytest.MonkeyPatch) -> None:
    newest = max(path.stem for path in (_MIGRATIONS_DIR / "versions").glob("*.py"))
    newest_revision = "_".join(newest.split("_")[:2])  # 20261228_0047_weekly_add_... -> id
    assert _MIGRATION_HEAD == newest_revision
    session = _FakeDatabaseSession(revision=newest_revision)
    monkeypatch.setattr(app_main, "get_sessionmaker", lambda: _FakeSessionmaker(session))

    response = TestClient(app).get("/readyz")

    assert response.status_code == 200


def test_readyz_reports_database_failure_without_internal_details(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _FakeDatabaseSession(
        error=RuntimeError("postgresql+asyncpg://user:secret@db.example.test/psl"),
    )
    monkeypatch.setattr(app_main, "get_sessionmaker", lambda: _FakeSessionmaker(session))

    response = TestClient(app).get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "not_ready"}
    assert "secret" not in response.text
    assert "db.example.test" not in response.text


def test_readyz_without_database_url_is_not_ready(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def missing_database_url() -> _FakeSessionmaker:
        raise RuntimeError("PSL_DATABASE_URL is required for database access.")

    monkeypatch.setattr(app_main, "get_sessionmaker", missing_database_url)

    response = TestClient(app).get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "not_ready"}


def test_readyz_timeout_is_not_ready(monkeypatch: pytest.MonkeyPatch) -> None:
    session = _FakeDatabaseSession(delay=60.0)
    monkeypatch.setattr(app_main, "get_sessionmaker", lambda: _FakeSessionmaker(session))
    monkeypatch.setattr(app_main, "_DATABASE_READINESS_TIMEOUT_SECONDS", 0.001)

    response = TestClient(app).get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "not_ready"}


def test_healthz_does_not_require_database(monkeypatch: pytest.MonkeyPatch) -> None:
    def database_must_not_be_called() -> _FakeSessionmaker:
        raise AssertionError("liveness must not access the database")

    monkeypatch.setattr(app_main, "get_sessionmaker", database_must_not_be_called)

    response = TestClient(app).get("/healthz")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": "Progressive Sealed League API",
    }


def test_security_headers_are_set() -> None:
    client = TestClient(app)

    response = client.get("/healthz")

    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["referrer-policy"] == "no-referrer"
    assert response.headers["permissions-policy"] == "geolocation=(), microphone=(), camera=()"
    assert response.headers["content-security-policy"] == (
        "default-src 'self'; base-uri 'self'; object-src 'none'; "
        "frame-ancestors 'none'; form-action 'self'; script-src 'self'; "
        "script-src-attr 'none'; style-src 'self'; style-src-attr 'unsafe-inline'; "
        "img-src 'self' data: https://cards.scryfall.io https://svgs.scryfall.io; "
        "font-src 'self'; connect-src 'self'; frame-src 'none'"
    )
    assert "unsafe-eval" not in response.headers["content-security-policy"]


# A production setup that starts (#904); each refusal case below breaks one value.
_PRODUCTION_SETTINGS: dict[str, Any] = {
    "environment": "production",
    "audit_correlation_key": SecretStr("test-" + "audit-correlation-key"),
    "frontend_base_url": "https://psl.example.test",
    "auth_rate_limit_key": "test-" + "rate-limit-key",
    "email_provider": "resend",
    "resend_api_key": "test-" + "resend-api-key",
    "email_from": "PSL <noreply@psl.example.test>",
}
_PROXY_ADDRESS = "172.18.0.1"


def _use_production_settings(
    monkeypatch: pytest.MonkeyPatch,
    *,
    forwarded_allow_ips: str | None = _PROXY_ADDRESS,
    **overrides: Any,
) -> None:
    settings = Settings(**{**_PRODUCTION_SETTINGS, **overrides})
    monkeypatch.setattr(app_main, "get_settings", lambda: settings)
    # Uvicorn reads it from the environment, and so does the start-up check.
    if forwarded_allow_ips is None:
        monkeypatch.delenv("FORWARDED_ALLOW_IPS", raising=False)
    else:
        monkeypatch.setenv("FORWARDED_ALLOW_IPS", forwarded_allow_ips)


@pytest.mark.parametrize(
    ("overrides", "forwarded_allow_ips", "setting"),
    [
        ({"auth_rate_limit_key": None}, _PROXY_ADDRESS, "PSL_AUTH_RATE_LIMIT_KEY"),
        ({"auth_rate_limit_key": "   "}, _PROXY_ADDRESS, "PSL_AUTH_RATE_LIMIT_KEY"),
        ({"email_provider": "local"}, _PROXY_ADDRESS, "PSL_EMAIL_PROVIDER"),
        ({"email_provider": "smtp"}, _PROXY_ADDRESS, "PSL_EMAIL_PROVIDER"),
        ({"resend_api_key": None}, _PROXY_ADDRESS, "PSL_RESEND_API_KEY"),
        ({"resend_api_key": " "}, _PROXY_ADDRESS, "PSL_RESEND_API_KEY"),
        ({"email_from": None}, _PROXY_ADDRESS, "PSL_EMAIL_FROM"),
        ({"email_from": " "}, _PROXY_ADDRESS, "PSL_EMAIL_FROM"),
        ({"frontend_base_url": "http://localhost:5173"}, _PROXY_ADDRESS, "PSL_FRONTEND_BASE_URL"),
        ({"frontend_base_url": "https://psl.localhost"}, _PROXY_ADDRESS, "PSL_FRONTEND_BASE_URL"),
        ({"frontend_base_url": "http://127.0.0.1:8000"}, _PROXY_ADDRESS, "PSL_FRONTEND_BASE_URL"),
        ({"frontend_base_url": "http://[::1]:8000"}, _PROXY_ADDRESS, "PSL_FRONTEND_BASE_URL"),
        # A trailing DNS dot, and IPv4 spellings a browser reads as 127.0.0.1 (WHATWG URL).
        ({"frontend_base_url": "https://localhost."}, _PROXY_ADDRESS, "PSL_FRONTEND_BASE_URL"),
        ({"frontend_base_url": "https://app.localhost."}, _PROXY_ADDRESS, "PSL_FRONTEND_BASE_URL"),
        ({"frontend_base_url": "http://127.0.0.1."}, _PROXY_ADDRESS, "PSL_FRONTEND_BASE_URL"),
        ({"frontend_base_url": "http://127.1"}, _PROXY_ADDRESS, "PSL_FRONTEND_BASE_URL"),
        ({"frontend_base_url": "http://2130706433"}, _PROXY_ADDRESS, "PSL_FRONTEND_BASE_URL"),
        ({"frontend_base_url": "http://0x7f.0.0.1"}, _PROXY_ADDRESS, "PSL_FRONTEND_BASE_URL"),
        ({"frontend_base_url": "http://0177.0.0.1"}, _PROXY_ADDRESS, "PSL_FRONTEND_BASE_URL"),
        ({}, None, "FORWARDED_ALLOW_IPS"),
        ({}, "", "FORWARDED_ALLOW_IPS"),
        ({}, "  ", "FORWARDED_ALLOW_IPS"),
        ({}, "*", "FORWARDED_ALLOW_IPS"),
    ],
)
def test_production_start_refuses_a_setting_that_would_fail_every_player(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    overrides: dict[str, Any],
    forwarded_allow_ips: str | None,
    setting: str,
) -> None:
    _use_production_settings(monkeypatch, forwarded_allow_ips=forwarded_allow_ips, **overrides)

    with pytest.raises(ValueError, match=setting) as refused:
        app_main.create_app(frontend_dist=tmp_path / "missing")

    # The message names the setting, never its value.
    assert "test-" not in str(refused.value)


@pytest.mark.parametrize(
    ("overrides", "forwarded_allow_ips"),
    [
        ({}, _PROXY_ADDRESS),
        ({}, "172.18.0.0/16"),
        ({"email_provider": " Resend "}, _PROXY_ADDRESS),
        ({"frontend_base_url": "https://203.0.113.7"}, _PROXY_ADDRESS),
        ({"frontend_base_url": "https://[2001:db8::1]"}, _PROXY_ADDRESS),
        # A numeric label that is not the last one is an ordinary hostname.
        ({"frontend_base_url": "https://127.example.test"}, _PROXY_ADDRESS),
    ],
)
def test_production_starts_when_every_setting_is_in_place(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    overrides: dict[str, Any],
    forwarded_allow_ips: str,
) -> None:
    _use_production_settings(monkeypatch, forwarded_allow_ips=forwarded_allow_ips, **overrides)

    production_app = app_main.create_app(frontend_dist=tmp_path / "missing")

    assert TestClient(production_app).get("/healthz").status_code == 200


@pytest.mark.parametrize("environment", ["local", "development", "test"])
def test_local_environments_start_with_the_default_settings(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    environment: str,
) -> None:
    settings = Settings(
        environment=environment,
        frontend_base_url="http://localhost:5173",
        auth_rate_limit_key=None,
        email_provider="local",
        resend_api_key=None,
        email_from=None,
    )
    monkeypatch.setattr(app_main, "get_settings", lambda: settings)
    monkeypatch.delenv("FORWARDED_ALLOW_IPS", raising=False)

    local_app = app_main.create_app(frontend_dist=tmp_path / "missing")

    assert TestClient(local_app).get("/healthz").status_code == 200


def test_production_security_headers_include_hsts(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _use_production_settings(monkeypatch)
    production_app = app_main.create_app(frontend_dist=tmp_path / "missing")

    response = TestClient(production_app).get("/healthz")

    assert response.headers["strict-transport-security"] == "max-age=31536000"


@pytest.mark.parametrize(
    ("frontend_base_url", "client_base_url", "origin", "expected_status"),
    [
        ("https://psl.example.test", "https://evil.example", "https://evil.example", 403),
        ("https://psl.example.test", "http://testserver", "http://testserver", 403),
        ("https://psl.example.test", "https://evil.example", "https://psl.example.test", 405),
        (
            "https://xn--bcher-kva.example",
            "https://evil.example",
            "https://xn--bcher-kva.example",
            405,
        ),
    ],
)
def test_production_csrf_trusts_only_the_configured_frontend_origin(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    frontend_base_url: str,
    client_base_url: str,
    origin: str,
    expected_status: int,
) -> None:
    _use_production_settings(monkeypatch, frontend_base_url=frontend_base_url)
    production_app = app_main.create_app(frontend_dist=tmp_path / "missing")
    client = TestClient(production_app, base_url=client_base_url, raise_server_exceptions=False)
    client.cookies.set("psl_session", "raw-session-token")

    response = client.post("/healthz", headers={"Origin": origin})

    assert response.status_code == expected_status
    if expected_status == 403:
        assert response.json()["error"]["code"] == "csrf_origin_forbidden"


@pytest.mark.parametrize(
    ("headers", "expected_status"),
    [
        ({"Origin": "http://testserver"}, 405),
        ({"Origin": "http://testserver:80"}, 405),
        ({"Referer": "http://testserver/season"}, 405),
        ({"Referer": "http://testserver"}, 405),
        ({"Origin": "https://attacker.example.test"}, 403),
        (
            {
                "Origin": "https://attacker.example.test",
                "Referer": "http://testserver/season",
            },
            403,
        ),
        (
            {
                "Origin": "http://testserver",
                "Referer": "https://attacker.example.test/season",
            },
            405,
        ),
        ({"Referer": "https://attacker.example.test/season"}, 403),
        ({"Referer": "not-a-url"}, 403),
        ({"Origin": "http://testserver/season"}, 403),
        ({}, 403),
    ],
)
def test_cookie_authenticated_csrf_requires_trusted_browser_source(
    headers: dict[str, str],
    expected_status: int,
) -> None:
    client = TestClient(app, raise_server_exceptions=False)
    client.cookies.set("psl_session", "raw-session-token")

    response = client.post("/healthz", headers=headers)

    assert response.status_code == expected_status
    if expected_status == 403:
        assert response.json()["error"]["code"] == "csrf_origin_forbidden"
        assert "raw-session-token" not in response.text
        assert "attacker.example.test" not in response.text


def test_cookie_authenticated_mutation_rejects_untrusted_origin() -> None:
    client = TestClient(app, raise_server_exceptions=False)
    client.cookies.set("psl_session", "raw-session-token")

    response = client.post(
        "/api/v1/auth/logout",
        headers={"Origin": "https://attacker.example.test"},
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "csrf_origin_forbidden"
    assert "raw-session-token" not in response.text


def test_csrf_rejection_carries_the_request_id() -> None:
    client = TestClient(app, raise_server_exceptions=False)
    client.cookies.set("psl_session", "raw-session-token")
    untrusted = {"Origin": "https://attacker.example.test"}

    generated = client.post("/api/v1/auth/logout", headers=untrusted)
    kept = client.post(
        "/api/v1/auth/logout", headers={**untrusted, "X-Request-ID": "req-412-csrf"}
    )

    assert generated.status_code == kept.status_code == 403
    error = generated.json()["error"]
    request_id = error.pop("request_id", None)
    assert isinstance(request_id, str) and request_id
    assert error == {
        "code": "csrf_origin_forbidden",
        "message": "Request origin or referer is not allowed.",
    }
    assert kept.json()["error"]["request_id"] == "req-412-csrf"


@pytest.mark.parametrize("query", ["probe=a%00b", "a%00=1", "%00"])
def test_a_nul_anywhere_in_the_query_string_is_refused_on_any_route(query: str) -> None:
    # PostgreSQL refuses NUL in text, so a NUL that reached a query answered 500 (#635).
    client = TestClient(app)

    response = client.get(f"/healthz?{query}", headers={"X-Request-ID": "req-635"})

    assert response.status_code == 422
    assert response.json() == {
        "error": {
            "code": "invalid_text_nul",
            "message": "Text can't contain a NUL character.",
            "request_id": "req-635",
        }
    }
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"


def test_an_encoded_percent_sign_before_zeros_is_not_a_nul() -> None:
    # "%2500" is the text "%00", not a NUL.
    client = TestClient(app)

    assert client.get("/healthz?probe=%2500").status_code == 200
    assert client.get("/api/v1/no-such-page%2500").json()["error"]["code"] == "not_found"


@pytest.mark.parametrize("path", ["/healthz%00", "/api/v1/cards/%00/search", "/%00"])
def test_a_nul_anywhere_in_the_url_path_is_refused_on_any_route(path: str) -> None:
    # A NUL in a text path parameter reached PostgreSQL and answered 500 (#635).
    response = TestClient(app).get(path, headers={"X-Request-ID": "req-635"})

    assert response.status_code == 422
    assert response.json() == {
        "error": {
            "code": "invalid_text_nul",
            "message": "Text can't contain a NUL character.",
            "request_id": "req-635",
        }
    }
    assert response.headers["x-content-type-options"] == "nosniff"


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
def test_cookie_authenticated_csrf_rejects_missing_browser_source(method: str) -> None:
    client = TestClient(app, raise_server_exceptions=False)
    client.cookies.set("psl_session", "raw-session-token")

    response = client.request(method, "/healthz")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "csrf_origin_forbidden"


@pytest.mark.parametrize(
    "headers",
    [{}, {"Origin": "https://attacker.example.test"}],
)
def test_mutation_without_session_cookie_skips_browser_csrf_check(
    headers: dict[str, str],
) -> None:
    response = TestClient(app, raise_server_exceptions=False).post(
        "/healthz",
        headers=headers,
    )

    assert response.status_code == 405


def test_safe_request_with_session_cookie_skips_browser_csrf_check() -> None:
    client = TestClient(app, raise_server_exceptions=False)
    client.cookies.set("psl_session", "raw-session-token")

    response = client.get(
        "/healthz",
        headers={"Origin": "https://attacker.example.test"},
    )

    assert response.status_code == 200


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("HTTPS://Example.TEST:443/", "https://example.test"),
        ("http://Example.TEST:8080/", "http://example.test:8080"),
        ("https://user:password@example.test/", None),
        ("https://example.test/season", None),
        ("not-a-url", None),
        ("https://bücher.example", None),
        ("https://Kelvin.example", None),
        ("https://bad host.example", None),
        ("https://xn--bcher-kva.example", "https://xn--bcher-kva.example"),
        ("http://localhost:5173", "http://localhost:5173"),
        ("http://127.0.0.1:8000/", "http://127.0.0.1:8000"),
        ("http://[2001:DB8::1]:80/", "http://[2001:db8::1]"),
        ("http://[::1]:5173", "http://[::1]:5173"),
        ("http://[v1.fe]/", None),
    ],
)
def test_normalized_origin_rejects_non_origin_values(
    value: str,
    expected: str | None,
) -> None:
    assert config.normalized_origin(value) == expected


def test_not_found_error_shape() -> None:
    client = TestClient(app)

    response = client.get("/missing")

    assert response.status_code == 404
    error = response.json()["error"]
    # With no X-Request-ID header the server makes one (#412).
    request_id = error.pop("request_id", None)
    assert isinstance(request_id, str) and request_id
    assert error == {
        "code": "not_found",
        "message": "Not found.",
    }


def test_a_valid_request_id_header_is_kept() -> None:
    response = TestClient(app).get("/missing", headers={"X-Request-ID": "req-412"})

    assert response.status_code == 404
    assert response.json()["error"]["request_id"] == "req-412"


def test_invalid_request_id_is_not_reflected_unbounded() -> None:
    client = TestClient(app)
    raw_request_id = "bad request id " + ("x" * 300)

    response = client.get("/missing", headers={"X-Request-ID": raw_request_id})

    assert response.status_code == 404
    request_id = response.json()["error"]["request_id"]
    assert request_id != raw_request_id
    assert len(request_id) <= 120
    assert raw_request_id not in response.text


def test_frontend_static_spa_is_served_when_build_exists(tmp_path: Path) -> None:
    frontend_dist = tmp_path / "dist"
    frontend_dist.mkdir()
    (frontend_dist / "index.html").write_text("<main>PSL app shell</main>", encoding="utf-8")
    (frontend_dist / "psl-symbol.png").write_bytes(b"png-data")

    static_app = __import__("app.main", fromlist=["create_app"]).create_app(frontend_dist=frontend_dist)
    client = TestClient(static_app)

    root_response = client.get("/")
    route_response = client.get("/season-vault")
    api_response = client.get("/api/v1/missing")
    image_response = client.get("/psl-symbol.png")

    assert root_response.status_code == 200
    assert "PSL app shell" in root_response.text
    assert route_response.status_code == 200
    assert "PSL app shell" in route_response.text
    assert api_response.status_code == 404
    assert api_response.json()["error"]["code"] == "not_found"
    assert image_response.status_code == 200
    assert image_response.content == b"png-data"
    assert image_response.headers["content-type"] == "image/png"


def test_frontend_build_files_send_cache_headers(tmp_path: Path) -> None:
    frontend_dist = tmp_path / "dist"
    (frontend_dist / "assets").mkdir(parents=True)
    (frontend_dist / "index.html").write_text("<main>PSL app shell</main>", encoding="utf-8")
    (frontend_dist / "psl-symbol.png").write_bytes(b"png-data")
    (frontend_dist / "assets" / "index-abc123.js").write_text("app();", encoding="utf-8")
    client = TestClient(app_main.create_app(frontend_dist=frontend_dist))
    expected_cache_control = {
        "/": "no-cache",
        "/seasons/some-id": "no-cache",
        "/psl-symbol.png": "no-cache",
        "/assets/index-abc123.js": "public, max-age=31536000, immutable",
    }

    for path, cache_control in expected_cache_control.items():
        response = client.get(path)
        revalidated = client.get(path, headers={"if-none-match": response.headers["etag"]})
        assert response.status_code == 200, path
        assert response.headers["cache-control"] == cache_control, path
        assert revalidated.status_code == 304, path
        assert revalidated.headers["cache-control"] == cache_control, path

    for path in ("/api/v1/missing", "/healthz", "/assets/missing.js"):
        assert "cache-control" not in client.get(path).headers, path


def _packaged_app_client(tmp_path: Path) -> TestClient:
    frontend_dist = tmp_path / "dist"
    frontend_dist.mkdir()
    (frontend_dist / "index.html").write_text("<main>PSL app shell</main>", encoding="utf-8")
    (frontend_dist / "psl-symbol.png").write_bytes(b"png-data")
    return TestClient(app_main.create_app(frontend_dist=frontend_dist))


_API_DOCS_PATHS = ("/openapi.json", "/docs", "/redoc")


def test_production_does_not_serve_api_docs_or_schema(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _use_production_settings(monkeypatch)
    client = _packaged_app_client(tmp_path)

    for path in _API_DOCS_PATHS:
        response = client.get(path)
        # Falls through to the frontend like any unknown page.
        assert response.status_code == 200, path
        assert "PSL app shell" in response.text, path
        assert '"openapi"' not in response.text, path
        assert '"paths"' not in response.text, path
        assert "swagger" not in response.text.casefold(), path
        assert "redoc" not in response.text.casefold(), path


def test_local_environment_keeps_api_docs_and_schema(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setattr(
        app_main,
        "get_settings",
        lambda: Settings(environment="local", frontend_base_url="http://127.0.0.1:5173"),
    )
    client = _packaged_app_client(tmp_path)

    schema_response = client.get("/openapi.json")
    docs_response = client.get("/docs")
    redoc_response = client.get("/redoc")

    assert schema_response.status_code == 200
    assert {"openapi", "paths"} <= schema_response.json().keys()
    assert docs_response.status_code == 200
    assert "swagger-ui" in docs_response.text
    assert redoc_response.status_code == 200
    assert "redoc" in redoc_response.text


_RETIRED_ID = "00000000-0000-0000-0000-000000000001"


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/api/v1/admin/midseason-import/preview"),
        ("POST", "/api/v1/admin/midseason-import/apply"),
        ("GET", f"/api/v1/admin/midseason-import/{_RETIRED_ID}/status"),
        ("POST", f"/api/v1/admin/midseason-import/{_RETIRED_ID}/discard"),
        ("POST", f"/api/v1/admin/midseason-import/{_RETIRED_ID}/finalize"),
        ("POST", f"/api/v1/admin/midseason-import/players/{_RETIRED_ID}/map"),
        ("POST", f"/api/v1/admin/midseason-import/players/{_RETIRED_ID}/pool/preview"),
        ("POST", f"/api/v1/admin/midseason-import/players/{_RETIRED_ID}/pool/apply"),
        ("GET", "/api/v1/missing"),
        ("POST", "/api/v1/missing"),
        ("DELETE", "/api/v1/missing"),
    ],
)
def test_packaged_app_returns_not_found_for_unknown_api_paths_on_any_method(
    tmp_path: Path,
    method: str,
    path: str,
) -> None:
    response = _packaged_app_client(tmp_path).request(method, path)

    assert response.status_code == 404
    assert response.json() == {
        "error": {"code": "not_found", "message": "Not found.", "request_id": ANY}
    }


def test_packaged_app_keeps_spa_navigation_static_files_and_method_not_allowed(
    tmp_path: Path,
) -> None:
    client = _packaged_app_client(tmp_path)

    deep_link_response = client.get("/admin/members")
    static_response = client.get("/psl-symbol.png")
    wrong_method_response = client.post("/api/v1/auth/me")

    assert deep_link_response.status_code == 200
    assert "PSL app shell" in deep_link_response.text
    assert static_response.status_code == 200
    assert static_response.content == b"png-data"
    assert wrong_method_response.status_code == 405


def test_non_auth_api_routes_require_verified_or_admin_user() -> None:
    allowed_public_api_prefixes = {"/api/v1/auth/"}
    protected_dependency_calls = {require_admin_user, require_verified_user}
    unprotected_routes: list[str] = []

    for route in app.routes:
        if not isinstance(route, APIRoute) or not route.path.startswith("/api/v1/"):
            continue
        if any(route.path.startswith(prefix) for prefix in allowed_public_api_prefixes):
            continue

        dependency_calls = _dependency_calls(route.dependant)
        if dependency_calls.isdisjoint(protected_dependency_calls):
            methods = ",".join(sorted(route.methods or []))
            unprotected_routes.append(f"{methods} {route.path}")

    assert unprotected_routes == []


_BODY_CAP = 1024 * 1024  # D-091: the default, for every route not below
_LARGE_BODY_CAP = 6 * 1024 * 1024  # D-052, D-091: imports, avatar and Vault save
_AUTH_BODY_CAP = 16 * 1024  # D-092: paths under /api/v1/auth/
_DECK_CARDS_BODY_CAP = 2 * 1024 * 1024  # D-246: the profile deck cards save
_DECK_CARDS_PATH = "/api/v1/profile/me/decks/00000000-0000-4000-8000-000000000815/cards"
_TOO_LARGE = {
    "error": {
        "code": "request_body_too_large",
        "message": "Request body is too large.",
        "request_id": "req-310",
    }
}


def _over_cap_chunk(cap: int) -> bytes:
    return b" " * (cap // 4 + 1)  # each under the cap; the fourth crosses it


def _raw_request(
    asgi_app: FastAPI,
    path: str,
    chunks: list[bytes],
    *,
    content_length: int | None = None,
    method: str = "POST",
    content_type: bytes | None = b"application/json",
) -> tuple[list[int], Any, list[tuple[bytes, bytes]], int]:
    """Drive the app with these body chunks; TestClient would buffer the whole body first.

    Returns every response status sent, the JSON body, the first response's headers and
    how many chunks the app pulled.
    """
    pulled = 0
    sent: list[Message] = []

    async def receive() -> Message:
        nonlocal pulled
        if pulled == len(chunks):
            return {"type": "http.disconnect"}
        pulled += 1
        return {
            "type": "http.request",
            "body": chunks[pulled - 1],
            "more_body": pulled < len(chunks),
        }

    async def send(message: Message) -> None:
        sent.append(message)

    headers = [(b"host", b"testserver"), (b"x-request-id", b"req-310")]
    if content_type is not None:
        headers.append((b"content-type", content_type))
    if content_length is not None:
        headers.append((b"content-length", str(content_length).encode()))
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": headers,
        "server": ("testserver", 80),
        "client": ("testclient", 50000),
    }
    asyncio.run(asgi_app(scope, receive, send))
    starts = [message for message in sent if message["type"] == "http.response.start"]
    body = b"".join(
        message.get("body", b"") for message in sent if message["type"] == "http.response.body"
    )
    return [start["status"] for start in starts], json.loads(body), starts[0]["headers"], pulled


@pytest.fixture
def probe() -> tuple[FastAPI, list[int]]:
    """The real app with a JSON-body route and a raw-body route that record each call."""
    probe_app = app_main.create_app()
    calls: list[int] = []

    @probe_app.post("/probe")
    async def probe_route(payload: dict[str, Any] = Body()) -> dict[str, int]:
        calls.append(len(payload["pad"]))
        return {"pad": len(payload["pad"])}

    @probe_app.post("/raw")
    async def raw_route(request: Request) -> dict[str, int]:
        size = len(await request.body())
        calls.append(size)
        return {"size": size}

    return probe_app, calls


def test_a_declared_body_over_the_cap_is_refused_before_the_route_runs(
    probe: tuple[FastAPI, list[int]],
) -> None:
    probe_app, calls = probe

    statuses, body, headers, pulled = _raw_request(
        probe_app, "/probe", [b'{"pad": ""}'], content_length=_BODY_CAP + 1
    )

    assert (statuses, body, pulled, calls) == ([413], _TOO_LARGE, 0, [])
    assert (b"x-content-type-options", b"nosniff") in headers


def test_a_chunked_body_over_the_cap_is_refused_once_it_passes_the_cap(
    probe: tuple[FastAPI, list[int]],
) -> None:
    probe_app, calls = probe

    statuses, body, headers, pulled = _raw_request(
        probe_app, "/probe", [b'{"pad": "', *[_over_cap_chunk(_BODY_CAP)] * 6, b'"}']
    )

    # The opening chunk, then four padding chunks; the route's own 400 is never sent.
    assert (statuses, body, pulled, calls) == ([413], _TOO_LARGE, 5, [])
    assert (b"x-content-type-options", b"nosniff") in headers


def test_a_body_at_the_cap_reaches_the_route(probe: tuple[FastAPI, list[int]]) -> None:
    probe_app, calls = probe
    pad = b"x" * (_BODY_CAP - len(b'{"pad": ""}'))

    statuses, body, _, _ = _raw_request(
        probe_app, "/probe", [b'{"pad": "', pad, b'"}'], content_length=_BODY_CAP
    )

    assert (statuses, body, calls) == ([200], {"pad": len(pad)}, [len(pad)])


_NUL_REFUSED = {
    "error": {
        "code": "invalid_text_nul",
        "message": "Text can't contain a NUL character.",
        "request_id": "req-310",
    }
}


@pytest.mark.parametrize(
    "chunks",
    [
        [b'{"pad": "a\\u0000b"}'],
        [b'{"pad": "a\\\\\\u0000b"}'],  # an escaped backslash, then the NUL escape
        [b'{"pad": "a\\u00', b'00b"}'],  # the escape split across two chunks
        [b'{"pad": "a\\\\\\', b'u0000b"}'],  # split right after the escaping backslash
        ['{"pad": "a\\u0000b"}'.encode("utf-16")],  # JSON may arrive as UTF-16 or UTF-32
    ],
    ids=["escape", "after-escaped-backslash", "split", "split-after-backslash", "utf-16"],
)
def test_a_nul_in_a_json_body_is_refused_before_the_route_runs(
    probe: tuple[FastAPI, list[int]], chunks: list[bytes]
) -> None:
    # PostgreSQL refuses NUL in text, so a NUL that reached a write answered 500 (#635).
    probe_app, calls = probe

    statuses, body, headers, _ = _raw_request(probe_app, "/probe", chunks)

    assert (statuses, body, calls) == ([422], _NUL_REFUSED, [])
    assert (b"x-content-type-options", b"nosniff") in headers


@pytest.mark.parametrize(
    "pad",
    [
        [b"plain text"],
        [b"a\\\\u0000b"],  # the text backslash-u-0-0-0-0, not a NUL
        [b"a\\\\", b"u0000b"],  # the same, split after the escaped backslash
    ],
    ids=["plain", "escaped-backslash-text", "escaped-backslash-split"],
)
def test_a_json_body_without_a_nul_reaches_the_route_intact(
    probe: tuple[FastAPI, list[int]], pad: list[bytes]
) -> None:
    probe_app, calls = probe

    statuses, body, _, _ = _raw_request(probe_app, "/probe", [b'{"pad": "', *pad, b'"}'])

    expected = len(json.loads(b'"' + b"".join(pad) + b'"'))
    assert (statuses, body, calls) == ([200], {"pad": expected}, [expected])


@pytest.mark.parametrize(
    ("content_type", "status"),
    [
        (None, 422),  # FastAPI reads a body without a Content-Type as JSON
        (b"application/json; charset=utf-8", 422),
        (b"Application/Merge-Patch+JSON", 422),
        (b"application/octet-stream", 200),  # file uploads (imports, avatars) are not checked
        (b"image/png", 200),
    ],
)
def test_only_a_body_read_as_json_is_checked_for_a_nul(
    probe: tuple[FastAPI, list[int]], content_type: bytes | None, status: int
) -> None:
    probe_app, _ = probe
    raw = b'"a\\u0000b\x00"'

    statuses, body, _, _ = _raw_request(probe_app, "/raw", [raw], content_type=content_type)

    assert (statuses, body) == ([status], _NUL_REFUSED if status == 422 else {"size": len(raw)})


def test_the_text_import_preview_refuses_an_oversize_body_without_reading_it_all() -> None:
    chunk = _over_cap_chunk(_LARGE_BODY_CAP)
    statuses, body, _, pulled = _raw_request(
        app, "/api/v1/imports/preview", [b'{"text": "', *[chunk] * 10, b'"}']
    )

    assert (statuses, body, pulled) == ([413], _TOO_LARGE, 5)


@pytest.mark.parametrize(
    ("content_length", "pulled"), [(_AUTH_BODY_CAP + 1, 0), (None, 5)], ids=["declared", "streamed"]
)
def test_an_auth_body_over_16_kib_is_refused_before_sign_in_reads_it(
    content_length: int | None, pulled: int
) -> None:
    # Left unclosed, so a body that got through would be FastAPI's 422, not a sign-in.
    chunks = [b'{"identifier": "', *[_over_cap_chunk(_AUTH_BODY_CAP)] * 6]

    statuses, body, headers, read = _raw_request(
        app, "/api/v1/auth/login", chunks, content_length=content_length
    )

    assert (statuses, body, read) == ([413], _TOO_LARGE, pulled)
    assert (b"x-content-type-options", b"nosniff") in headers


def _longest_body_bytes(route: APIRoute) -> int:
    """Every field at its longest, each character in JSON's widest form: a 12-byte escaped pair."""
    assert route.body_field is not None
    model = route.body_field.field_info.annotation
    assert isinstance(model, type) and issubclass(model, BaseModel)
    longest = {
        # A field with no length cap fails here: it has no largest body.
        name: "\U0001f600" * next(m.max_length for m in field.metadata if hasattr(m, "max_length"))
        for name, field in model.model_fields.items()
    }
    return len(json.dumps(longest).encode())


def test_the_largest_auth_body_fits_under_the_auth_limit() -> None:
    sizes = {
        route.path: _longest_body_bytes(route)
        for route in app.routes
        if isinstance(route, APIRoute)
        and route.path.startswith("/api/v1/auth/")
        and route.body_field is not None
    }

    assert "/api/v1/auth/login" in sizes
    assert max(sizes.values()) <= _AUTH_BODY_CAP, sizes


class _CommitOnlyDb:
    async def commit(self) -> None:
        pass


@pytest.fixture
def vault_importer() -> Generator[None]:
    """A verified user who may import into the Vault; no database or rate-limit store."""
    context = _verified_context(permissions=("profile_vault.write",))
    limiter = FakeImportRateLimiter()
    app.dependency_overrides[require_verified_user] = lambda: context
    app.dependency_overrides[get_db_session] = _CommitOnlyDb
    app.dependency_overrides[import_routes.get_import_rate_limiter] = lambda: limiter
    yield
    app.dependency_overrides.clear()


@pytest.mark.parametrize(
    ("method", "path", "code"),
    [
        ("POST", "/api/v1/imports/preview", "import_too_large"),
        (
            "POST",
            "/api/v1/imports/preview/file?destination=profile_vault&filename=vault.txt",
            "import_too_large",
        ),
        ("POST", "/api/v1/imports/commit/profile-vault", "import_too_large"),
        ("POST", "/api/v1/imports/commit/profile-deck", "import_too_large"),
        ("PUT", "/api/v1/profile/me/avatar", "avatar_too_large"),
    ],
)
@pytest.mark.usefixtures("vault_importer")
def test_a_body_over_5_mib_reaches_the_large_routes_own_size_check(
    method: str, path: str, code: str
) -> None:
    text = "x" * import_limits.MAX_FILE_BYTES
    body = json.dumps({"destination": "profile_vault", "text": text}).encode()

    response = TestClient(app).request(
        method, path, content=body, headers={"content-type": "application/json"}
    )

    assert (response.status_code, response.json()["error"]["code"]) == (413, code)


@pytest.mark.parametrize("declared", [True, False], ids=["declared", "streamed"])
@pytest.mark.usefixtures("vault_importer")
def test_a_profile_deck_cards_save_of_2_mib_reaches_the_route(declared: bool) -> None:
    pad = b" " * (_DECK_CARDS_BODY_CAP - len(b'{"cards": []}'))

    statuses, body, _, _ = _raw_request(
        app,
        _DECK_CARDS_PATH,
        [b'{"cards": []', pad, b"}"],
        content_length=_DECK_CARDS_BODY_CAP if declared else None,
        method="PUT",
    )

    # The route's own answer: this user may not save decks.
    assert (statuses, body["error"]["code"]) == ([403], "permission_required")


@pytest.mark.parametrize(
    ("content_length", "pulled"),
    [(_DECK_CARDS_BODY_CAP + 1, 0), (None, 5)],
    ids=["declared", "streamed"],
)
def test_a_profile_deck_cards_save_over_2_mib_is_refused(
    content_length: int | None, pulled: int
) -> None:
    chunks = [b'{"cards": [', *[_over_cap_chunk(_DECK_CARDS_BODY_CAP)] * 6]

    statuses, body, _, read = _raw_request(
        app, _DECK_CARDS_PATH, chunks, content_length=content_length, method="PUT"
    )

    assert (statuses, body, read) == ([413], _TOO_LARGE, pulled)


@pytest.mark.parametrize(
    ("method", "path", "content_length", "status"),
    [
        # Not one of the large-body paths: the 1 MiB default.
        ("POST", "/api/v1/importsX/preview", _BODY_CAP + 1, 413),
        ("POST", "/api/v1/imports", _BODY_CAP + 1, 413),
        ("POST", "/imports/preview", _BODY_CAP + 1, 413),
        ("PUT", "/api/v1/profile/me/vaults", _BODY_CAP + 1, 413),
        ("PUT", "/api/v1/profile/me/avatar/x", _BODY_CAP + 1, 413),
        ("POST", "/api/v1/profile/me/avatar", _BODY_CAP + 1, 413),
        # Not the profile deck cards save (D-246): the default, season decks included.
        ("POST", _DECK_CARDS_PATH, _BODY_CAP + 1, 413),
        ("PUT", f"{_DECK_CARDS_PATH}/x", _BODY_CAP + 1, 413),
        ("PUT", f"{_DECK_CARDS_PATH}X", _BODY_CAP + 1, 413),
        ("PUT", "/api/v1/profile/me/decks/cards", _BODY_CAP + 1, 413),
        ("PUT", "/api/v1/profile/me/decks//cards", _BODY_CAP + 1, 413),
        ("PUT", "/api/v1/profile/me/decks/a/b/cards", _BODY_CAP + 1, 413),
        ("PUT", "/profile/me/decks/a/cards", _BODY_CAP + 1, 413),
        ("PUT", "/api/v1/seasons/a/decks/b/cards", _BODY_CAP + 1, 413),
        # Not under /api/v1/auth/: the default, not the 16 KiB auth limit.
        ("POST", "/api/v1/auth-something", _AUTH_BODY_CAP + 1, 404),
        ("POST", "/api/v1/authx/login", _AUTH_BODY_CAP + 1, 404),
    ],
)
def test_a_look_alike_path_gets_the_default_limit(
    method: str, path: str, content_length: int, status: int
) -> None:
    statuses, _, _, _ = _raw_request(
        app, path, [b"{}"], content_length=content_length, method=method
    )

    assert statuses == [status]


def test_a_body_passing_the_cap_after_the_response_started_gets_no_second_response() -> None:
    stream_app = app_main.create_app()

    @stream_app.post("/stream")
    async def stream_route(request: Request) -> StreamingResponse:
        async def echo_sizes() -> AsyncIterator[bytes]:
            async for chunk in request.stream():
                yield str(len(chunk)).encode()

        return StreamingResponse(echo_sizes())

    sent: list[Message] = []
    chunks = [_over_cap_chunk(_BODY_CAP)] * 5

    async def receive() -> Message:
        return {"type": "http.request", "body": chunks.pop(), "more_body": bool(chunks)}

    async def send(message: Message) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/stream",
        "raw_path": b"/stream",
        "root_path": "",
        "query_string": b"",
        "headers": [(b"host", b"testserver")],
        "server": ("testserver", 80),
        "client": ("testclient", 50000),
    }
    # Raised to the server, which drops the connection.
    with pytest.raises(app_main._RequestBodyRefused):
        asyncio.run(stream_app(scope, receive, send))

    statuses = [message["status"] for message in sent if message["type"] == "http.response.start"]
    assert statuses == [200]
