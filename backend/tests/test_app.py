from pathlib import Path

import pytest
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from app import main as app_main
from app.core.config import Settings
from app.main import app
from app.modules.auth.dependencies import require_admin_user, require_verified_user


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


def test_security_headers_are_set() -> None:
    client = TestClient(app)

    response = client.get("/healthz")

    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["referrer-policy"] == "no-referrer"
    assert response.headers["permissions-policy"] == "geolocation=(), microphone=(), camera=()"
    assert response.headers["content-security-policy"] == (
        "script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    )


def test_production_security_headers_include_hsts(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setattr(
        app_main,
        "get_settings",
        lambda: Settings(
            environment="production",
            frontend_base_url="https://psl.example.test",
        ),
    )
    production_app = app_main.create_app(frontend_dist=tmp_path / "missing")

    response = TestClient(production_app).get("/healthz")

    assert response.headers["strict-transport-security"] == "max-age=31536000"


def test_cookie_authenticated_mutation_rejects_untrusted_origin() -> None:
    client = TestClient(app, raise_server_exceptions=False)
    client.cookies.set("psl_session", "raw-session-token")

    response = client.post(
        "/api/v1/auth/logout",
        headers={"Origin": "https://attacker.example.test"},
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "csrf_origin_forbidden"


def test_not_found_error_shape() -> None:
    client = TestClient(app)

    response = client.get("/missing")

    assert response.status_code == 404
    assert response.json() == {
        "error": {
            "code": "not_found",
            "message": "Not found.",
        }
    }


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
