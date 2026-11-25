from __future__ import annotations

import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import main as app_main
from app.core.config import Settings
from app.db.session import get_db_session
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.sandbox import seasons as sandbox_seasons
from app.modules.seasons.models import SeasonStatus
from app.modules.users.models import User, UserStatus
from tests.support.season_api_fixtures import FakeSeasonSession, _season

SANDBOX_STATUS_PATH = "/api/v1/sandbox/status"


def _build_app(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    settings: Settings,
) -> FastAPI:
    monkeypatch.setattr(app_main, "get_settings", lambda: settings)
    return app_main.create_app(frontend_dist=tmp_path / "missing")


def _verified_context() -> AuthenticatedSessionContext:
    user = User(
        id=uuid.uuid4(),
        email="player@example.com",
        username="player",
        display_name="Player",
        password_hash="$argon2id$hash",
        status=UserStatus.ACTIVE,
        email_verified_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    session = UserSession(
        id=uuid.uuid4(),
        user_id=user.id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
    )
    return AuthenticatedSessionContext(user=user, global_roles=(), session=session)


def test_sandbox_status_is_not_found_when_sandbox_is_off(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    sandbox_app = _build_app(
        monkeypatch, tmp_path, Settings(environment="test", sandbox_enabled=False)
    )
    sandbox_app.dependency_overrides[require_verified_user] = _verified_context

    response = TestClient(sandbox_app).get(SANDBOX_STATUS_PATH)

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_sandbox_status_stays_off_outside_local_environments_even_if_validation_is_bypassed(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    unvalidated = Settings.model_construct(environment="production", sandbox_enabled=True)
    sandbox_app = _build_app(monkeypatch, tmp_path, unvalidated)
    sandbox_app.dependency_overrides[require_verified_user] = _verified_context

    response = TestClient(sandbox_app).get(SANDBOX_STATUS_PATH)

    assert response.status_code == 404


def test_sandbox_status_requires_authentication_when_sandbox_is_on(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    sandbox_app = _build_app(
        monkeypatch, tmp_path, Settings(environment="test", sandbox_enabled=True)
    )
    sandbox_app.dependency_overrides[get_db_session] = lambda: object()

    response = TestClient(sandbox_app).get(SANDBOX_STATUS_PATH)

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthenticated"


def test_sandbox_status_returns_current_user_for_verified_user(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    context = _verified_context()
    sandbox_app = _build_app(
        monkeypatch, tmp_path, Settings(environment="test", sandbox_enabled=True)
    )
    sandbox_app.dependency_overrides[require_verified_user] = lambda: context
    sandbox_app.dependency_overrides[get_db_session] = lambda: FakeSeasonSession([])

    response = TestClient(sandbox_app).get(SANDBOX_STATUS_PATH)

    assert response.status_code == 200
    assert response.json() == {
        "enabled": True,
        "current_user_id": str(context.user.id),
        "seasons": [],
        "users": [],
    }


def test_sandbox_status_includes_season_summaries(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    context = _verified_context()
    season = _season(uuid.uuid4(), context.user.id, status=SeasonStatus.ACTIVE)
    monkeypatch.setattr(
        sandbox_seasons, "utc_now", lambda: datetime(2026, 7, 15, 16, 0, tzinfo=UTC)
    )
    sandbox_app = _build_app(
        monkeypatch, tmp_path, Settings(environment="test", sandbox_enabled=True)
    )
    sandbox_app.dependency_overrides[require_verified_user] = lambda: context
    # Only the season query returns rows: no participants, schedules or results yet.
    sandbox_app.dependency_overrides[get_db_session] = lambda: FakeSeasonSession([[season]])

    response = TestClient(sandbox_app).get(SANDBOX_STATUS_PATH)

    assert response.status_code == 200
    assert response.json()["seasons"] == [
        {
            "id": str(season.id),
            "name": "Season One",
            "status": "active",
            "phase": "regular_season",
            "current_week": 7,
            "active_participant_count": 0,
            "open_regular_match_count": 0,
            "ready_playoff_match_count": 0,
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "jump_targets": [
                {"key": "next_week", "label": "Next week", "target_date": "2026-07-20"},
                {
                    "key": "last_regular_day",
                    "label": "Last regular-season day",
                    "target_date": "2026-08-31",
                },
                {
                    "key": "regular_season_over",
                    "label": "Regular season over",
                    "target_date": "2026-09-01",
                },
                {"key": "playoffs_start", "label": "Playoffs start", "target_date": "2026-09-07"},
                {"key": "playoffs_over", "label": "Playoffs over", "target_date": "2026-09-15"},
            ],
        }
    ]
