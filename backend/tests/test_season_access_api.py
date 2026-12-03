from __future__ import annotations

import asyncio
import uuid
from datetime import date
from unittest.mock import ANY

import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_verified_user
from app.modules.seasons import lifecycle as season_lifecycle
from app.modules.seasons import services as season_services
from app.modules.seasons.models import (
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
)
from tests.support.season_api_fixtures import (
    FakeDb,
    FakeSeasonSession,
    _season,
    _set_record,
    _user,
    _verified_context,
    clear_dependency_overrides,  # noqa: F401
)


def test_draft_season_detail_is_hidden_from_regular_member() -> None:
    member = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, uuid.uuid4(), status=SeasonStatus.DRAFT)
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=member.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite_acceptance",
    )
    db = FakeSeasonSession([[season], [participant]])

    with pytest.raises(season_services.SeasonNotFoundError):
        asyncio.run(
            season_services.get_season_detail(
                db,
                season_id=season.id,
                actor_user_id=member.id,
            )
        )

def test_season_create_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.post("/api/v1/seasons", json={})

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
            "request_id": ANY,
        }
    }

def test_legacy_league_routes_are_not_exposed() -> None:
    client = TestClient(app)

    response = client.get("/api/v1/leagues/search", params={"q": "Season"})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"

def test_create_season_defaults_return_next_week_start_when_no_reserved_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(season_lifecycle, "_business_today", lambda now=None: date(2026, 6, 26))
    fake_db = FakeSeasonSession([[]])
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_settings.write",)
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/defaults/create")

    assert response.status_code == 200
    assert response.json() == {
        "season_start_date": "2026-06-27",
        "week_start_day": "saturday",
    }

def test_create_season_defaults_skip_reserved_lifecycle_windows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(season_lifecycle, "_business_today", lambda now=None: date(2026, 6, 26))
    commissioner = _user(username="commissioner")
    set_record = _set_record()
    reserved_season = _season(
        set_record.id,
        commissioner.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 27),
        season_end_date=date(2026, 8, 29),
        playoff_start_date=date(2026, 9, 5),
        playoff_end_date=date(2026, 9, 12),
    )
    fake_db = FakeSeasonSession([[reserved_season]])
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_settings.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/defaults/create")

    assert response.status_code == 200
    assert response.json()["season_start_date"] == "2026-09-26"

def test_season_create_requires_settings_write_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.post("/api/v1/seasons", json={})

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"

