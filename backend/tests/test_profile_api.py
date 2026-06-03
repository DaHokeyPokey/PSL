from __future__ import annotations

import uuid
from collections.abc import Generator
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings, get_settings
from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.profile import services as profile_services
from app.modules.users.models import User, UserStatus


class FakeDb:
    pass


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    yield
    app.dependency_overrides.clear()


def make_user() -> User:
    return User(
        id=uuid.uuid4(),
        email="player@example.com",
        username="PlayerOne",
        display_name="Player",
        password_hash="$argon2id$hash",
        status=UserStatus.ACTIVE,
        email_verified_at=datetime(2026, 6, 3, 12, 0, tzinfo=UTC),
    )


def make_context(user: User | None = None) -> AuthenticatedSessionContext:
    active_user = user or make_user()
    return AuthenticatedSessionContext(user=active_user, roles=("member",), permissions=())


def make_profile_view(user: User) -> profile_services.ProfileView:
    return profile_services.ProfileView(
        user=user,
        available_titles=(profile_services.ProfileTitleOption(id=uuid.uuid4(), name="Champion"),),
        selected_title=None,
        avatar_url=None,
        current_season=profile_services.CurrentSeasonSummary(
            state="none",
            message="No active season",
        ),
        league_stats=profile_services.LeagueStatsSummary(),
        playoff_stats=profile_services.PlayoffStatsSummary(),
        vault_summary=profile_services.VaultSummary(),
    )


def test_get_profile_returns_current_user_profile(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    user = make_user()

    async def fake_get_profile(*args: object, **kwargs: object) -> profile_services.ProfileView:
        assert args == (fake_db,)
        assert kwargs["user_id"] == user.id
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "get_profile", fake_get_profile)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.get("/api/v1/profile/me")

    assert response.status_code == 200
    assert response.json()["profile"]["username"] == "PlayerOne"
    assert response.json()["profile"]["current_season"]["state"] == "none"


def test_update_profile_tracks_field_presence(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    user = make_user()
    seen: dict[str, object] = {}

    async def fake_update_profile(*args: object, **kwargs: object) -> profile_services.ProfileView:
        assert args == (fake_db,)
        seen.update(kwargs)
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "update_profile", fake_update_profile)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.patch("/api/v1/profile/me", json={"selected_title_id": None})

    assert response.status_code == 200
    assert seen["update_username"] is False
    assert seen["update_selected_title"] is True
    assert seen["selected_title_id"] is None


def test_upload_avatar_passes_raw_body(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    user = make_user()
    seen: dict[str, object] = {}

    async def fake_upload_avatar(*args: object, **kwargs: object) -> profile_services.ProfileView:
        assert args == (fake_db,)
        seen.update(kwargs)
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "upload_avatar", fake_upload_avatar)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.put(
        "/api/v1/profile/me/avatar",
        content=b"\x89PNG\r\n\x1a\n",
        headers={"content-type": "image/png"},
    )

    assert response.status_code == 200
    assert seen["data"] == b"\x89PNG\r\n\x1a\n"
    assert seen["declared_content_type"] == "image/png"


def test_get_avatar_returns_image_file(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    fake_db = FakeDb()
    user = make_user()
    avatar_path = tmp_path / "avatar.png"
    avatar_path.write_bytes(b"png-data")

    async def fake_get_avatar_file(*args: object, **kwargs: object) -> tuple[Path, str]:
        assert args == (fake_db,)
        assert kwargs["user_id"] == user.id
        return avatar_path, "image/png"

    monkeypatch.setattr(profile_services, "get_avatar_file", fake_get_avatar_file)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.get("/api/v1/profile/me/avatar")

    assert response.status_code == 200
    assert response.headers["content-type"] == "image/png"
    assert response.headers["cache-control"] == "no-store"
    assert response.content == b"png-data"
