from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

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
