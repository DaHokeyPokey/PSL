from fastapi.testclient import TestClient

from app.main import app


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
