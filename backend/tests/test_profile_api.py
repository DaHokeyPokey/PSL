from __future__ import annotations

import json
import uuid
from collections.abc import Generator
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.core.config import Settings, get_settings
from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.decks.services import SeasonDeckMatch, SeasonDeckStats
from app.modules.profile import avatars as profile_avatars
from app.modules.profile import dashboard as profile_dashboard
from app.modules.profile import services as profile_services
from app.modules.seasons.models import (
    Season,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
)
from app.modules.users.models import User, UserStatus
from app.modules.vault import models as vault_models
from app.modules.vault import profile_vault
from tests.support.season_api_fixtures import (
    SQLiteSeasonSession,
    _create_cancel_cleanup_sqlite_tables,
    _season,
    _set_record,
)
from tests.support.season_api_fixtures import _user as _season_user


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
        price_currency="usd",
        email_verified_at=datetime(2026, 6, 3, 12, 0, tzinfo=UTC),
    )


def make_context(
    user: User | None = None,
    *,
    permissions: tuple[str, ...] = ("profile_vault.read", "profile_vault.write"),
    roles: tuple[GlobalRole, ...] = (),
) -> AuthenticatedSessionContext:
    active_user = user or make_user()
    return AuthenticatedSessionContext(
        user=active_user,
        global_roles=roles,
        roles=("member",) if not roles else tuple(role.value for role in roles),
        permissions=permissions,
    )


def make_profile_view(
    user: User,
    dashboard: profile_dashboard.ProfileDashboard | None = None,
) -> profile_services.ProfileView:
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
        dashboard=dashboard or profile_dashboard.ProfileDashboard(),
    )


def make_set_record(*, code: str = "bro", name: str = "The Brothers' War") -> ScryfallSet:
    return ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code=code,
        name=name,
        set_type="expansion",
        icon_svg_uri=f"https://svgs.scryfall.io/sets/{code}.svg",
        is_allowed_for_beta=True,
    )


def make_card_printing(
    set_id: uuid.UUID,
    *,
    name: str = "Clay Champion",
    collector_number: str = "194",
) -> CardPrinting:
    return CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        set_id=set_id,
        name=name,
        search_name=name.casefold(),
        collector_number=collector_number,
        colors=["G"],
        image_uris={"small": "https://example.com/card.png"},
        finishes=["nonfoil", "foil"],
        is_allowed_for_beta=True,
    )


def make_profile_vault_result(
    user: User, *, season_holds: tuple[object, ...] = ()
) -> tuple[object, CardPrinting]:
    result_cls = getattr(profile_services, "ProfileVaultResult")
    entry_result_cls = getattr(profile_services, "ProfileVaultEntryResult")
    entry_cls = getattr(vault_models, "ProfileVaultEntry")
    set_record = make_set_record()
    card = make_card_printing(set_record.id)
    entry = entry_cls(
        id=uuid.uuid4(),
        user_id=user.id,
        card_printing_id=card.id,
        finish=CardFinish.FOIL,
        personal_quantity=2,
        season_floor_quantity=1,
        created_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )
    return result_cls(
        owner=user,
        items=[
            entry_result_cls(
                entry=entry, card=card, set_record=set_record, season_holds=season_holds
            )
        ],
    ), card


def test_get_profile_returns_current_user_profile(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    user = make_user()

    async def fake_get_profile(*args: object, **kwargs: object) -> profile_services.ProfileView:
        assert args == (fake_db,)
        assert kwargs["user_id"] == user.id
        assert kwargs["actor_global_roles"] == ()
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
    assert response.json()["profile"]["avatar_url"] is None


# Saves answer with the profile too, so they pick the season the same way as a read (#743 review).
@pytest.mark.parametrize(
    ("method", "path", "service", "request_kwargs"),
    [
        ("GET", "/api/v1/profile/me", "get_profile", {}),
        (
            "PATCH",
            "/api/v1/profile/me",
            "update_profile",
            {"json": {"timezone": "America/Chicago"}},
        ),
        (
            "PUT",
            "/api/v1/profile/me/avatar",
            "upload_avatar",
            {"content": b"\x89PNG\r\n\x1a\n", "headers": {"content-type": "image/png"}},
        ),
        ("DELETE", "/api/v1/profile/me/avatar", "remove_avatar", {}),
    ],
)
def test_profile_reads_and_saves_pass_admin_roles_to_profile_service(
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
    service: str,
    request_kwargs: dict[str, Any],
) -> None:
    fake_db = FakeDb()
    user = make_user()
    seen: dict[str, object] = {}

    async def fake_service(*args: object, **kwargs: object) -> profile_services.ProfileView:
        assert args == (fake_db,)
        seen.update(kwargs)
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, service, fake_service)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(
        user,
        permissions=("admin.*",),
        roles=(GlobalRole.ADMIN,),
    )
    client = TestClient(app)

    response = client.request(method, path, **request_kwargs)

    assert response.status_code == 200
    assert seen["user_id"] == user.id
    assert seen["actor_global_roles"] == (GlobalRole.ADMIN,)


def test_get_profile_returns_the_dashboard_next_to_the_league_stats(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    dashboard = profile_dashboard.ProfileDashboard(
        streak=profile_dashboard.ProfileStreakSummary(
            recent_results=("W", "L", "W"),
            current_streak_result="W",
            current_streak=1,
            best_win_streak=1,
            worst_losing_streak=1,
        ),
        insights=profile_dashboard.ProfileInsights(
            most_played_color="G", most_played_color_matches=4
        ),
    )

    async def fake_get_profile(*args: object, **kwargs: object) -> profile_services.ProfileView:
        del args, kwargs
        return make_profile_view(user, dashboard)

    monkeypatch.setattr(profile_services, "get_profile", fake_get_profile)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.get("/api/v1/profile/me")

    assert response.status_code == 200
    profile = response.json()["profile"]
    assert profile["league_stats"]["career_wins"] == 0
    assert profile["streak"]["recent_results"] == ["W", "L", "W"]
    assert profile["league_insights"]["most_played_color"] == "G"
    assert (profile["recent_matches"], profile["season_history"], profile["deck_spotlight"]) == (
        [],
        [],
        None,
    )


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


@pytest.mark.parametrize(
    ("body", "update_timezone", "timezone"),
    [
        ({"timezone": "America/Chicago"}, True, "America/Chicago"),
        ({"timezone": None}, True, None),
        ({"username": "PlayerTwo"}, False, None),
    ],
)
def test_update_profile_passes_the_timezone_only_when_sent(
    monkeypatch: pytest.MonkeyPatch,
    body: dict[str, object],
    update_timezone: bool,
    timezone: str | None,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    user.timezone = "America/Chicago"
    seen: dict[str, object] = {}

    async def fake_update_profile(*args: object, **kwargs: object) -> profile_services.ProfileView:
        seen.update(kwargs)
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "update_profile", fake_update_profile)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.patch("/api/v1/profile/me", json=body)

    assert response.status_code == 200
    assert seen["update_timezone"] is update_timezone
    assert seen["timezone"] == timezone
    assert response.json()["profile"]["timezone"] == "America/Chicago"


def test_update_profile_refuses_an_unknown_timezone(monkeypatch: pytest.MonkeyPatch) -> None:
    user = make_user()

    class RollbackDb:
        async def rollback(self) -> None:
            pass

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        return user

    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    app.dependency_overrides[get_db_session] = lambda: RollbackDb()
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.patch("/api/v1/profile/me", json={"timezone": "Mars/Olympus_Mons"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "timezone_unknown"
    assert user.timezone is None


def test_upload_avatar_passes_body_to_service(monkeypatch: pytest.MonkeyPatch) -> None:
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


def test_upload_avatar_accepts_a_body_at_the_avatar_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    # Guard for the app-wide body cap (#310): it sits above the 5 MB avatar cap.
    fake_db = FakeDb()
    user = make_user()
    seen: dict[str, object] = {}
    data = b"\x89PNG\r\n\x1a\n".ljust(profile_services.PROFILE_AVATAR_MAX_BYTES, b"\x00")

    async def fake_upload_avatar(*args: object, **kwargs: object) -> profile_services.ProfileView:
        seen.update(kwargs)
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "upload_avatar", fake_upload_avatar)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    response = TestClient(app).put(
        "/api/v1/profile/me/avatar", content=data, headers={"content-type": "image/png"}
    )

    assert response.status_code == 200, response.text
    assert seen["data"] == data


def test_upload_avatar_rejects_invalid_image_cleanly() -> None:
    fake_db = FakeDb()
    user = make_user()
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.put(
        "/api/v1/profile/me/avatar",
        content=b"not-an-image",
        headers={"content-type": "image/png"},
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "avatar_invalid_image"


def test_upload_avatar_rejects_declared_body_over_limit_before_service(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    called = False

    async def fake_upload_avatar(*args: object, **kwargs: object) -> profile_services.ProfileView:
        nonlocal called
        called = True
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "upload_avatar", fake_upload_avatar)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.put(
        "/api/v1/profile/me/avatar",
        content=b"x" * (profile_services.PROFILE_AVATAR_MAX_BYTES + 1),
        headers={"content-type": "image/png"},
    )

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "avatar_too_large"
    assert called is False



# The version query only makes a new picture's URL new; the route ignores it.
@pytest.mark.parametrize(
    "url", ["/api/v1/profile/me/avatar", "/api/v1/profile/me/avatar?v=0f1e2d3c4b5a6978"]
)
def test_get_avatar_returns_image_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, url: str
) -> None:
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

    response = client.get(url)

    assert response.status_code == 200
    assert response.headers["content-type"] == "image/png"
    assert response.headers["cache-control"] == "no-store"
    assert response.content == b"png-data"


def _season_avatar_world(tmp_path: Path, *, season_status: SeasonStatus) -> SimpleNamespace:
    users = {
        name: _season_user(username=name)
        for name in ("commissioner", "viewer", "pictured", "plain", "removed", "outsider", "admin")
    }
    for name in ("pictured", "removed", "outsider"):
        user = users[name]
        user.avatar_path = f"{user.id}-0f1e2d3c4b5a6978.png"
        (tmp_path / user.avatar_path).write_bytes(f"{name}-png".encode())
    season = _season(_set_record().id, users["commissioner"].id, status=season_status)
    seats = [
        SeasonParticipant(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=users[name].id,
            role=(
                SeasonParticipantRole.COMMISSIONER
                if name == "commissioner"
                else SeasonParticipantRole.MEMBER
            ),
            # A player who left still shows in the schedule they played.
            status=(
                SeasonParticipantStatus.REMOVED
                if name == "removed"
                else SeasonParticipantStatus.ACTIVE
            ),
            joined_via="invite_acceptance",
        )
        for name in ("commissioner", "viewer", "pictured", "plain", "removed")
    ]
    # The test client runs the app on another thread, so the one in-memory database is shared.
    engine = create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    )
    session = Session(engine, expire_on_commit=False)
    _create_cancel_cleanup_sqlite_tables(session, models=(User, Season, SeasonParticipant))
    for layer in (list(users.values()), [season], seats):
        session.add_all(layer)
        session.flush()
    session.commit()
    return SimpleNamespace(db=SQLiteSeasonSession(session), season=season, users=users)


@pytest.mark.parametrize(
    ("season_status", "viewer", "target", "expected_status"),
    [
        # Anyone the season page lets in sees its players' pictures (D-123).
        (SeasonStatus.ACTIVE, "viewer", "pictured", 200),
        (SeasonStatus.ACTIVE, "commissioner", "pictured", 200),
        (SeasonStatus.ACTIVE, "admin", "pictured", 200),
        (SeasonStatus.DRAFT, "commissioner", "pictured", 200),
        (SeasonStatus.ACTIVE, "viewer", "removed", 200),
        # Nobody else, and nobody's picture outside the season.
        (SeasonStatus.ACTIVE, "outsider", "pictured", 404),
        (SeasonStatus.DRAFT, "viewer", "pictured", 404),
        (SeasonStatus.ACTIVE, "viewer", "outsider", 404),
        # A player with no picture gets the same 404.
        (SeasonStatus.ACTIVE, "viewer", "plain", 404),
    ],
)
def test_season_member_avatar_is_served_to_whoever_can_view_the_season(
    tmp_path: Path,
    season_status: SeasonStatus,
    viewer: str,
    target: str,
    expected_status: int,
) -> None:
    world = _season_avatar_world(tmp_path, season_status=season_status)
    roles = (GlobalRole.ADMIN,) if viewer == "admin" else ()
    app.dependency_overrides[get_db_session] = lambda: world.db
    app.dependency_overrides[get_settings] = lambda: Settings(profile_avatar_storage_dir=tmp_path)
    app.dependency_overrides[require_verified_user] = lambda: make_context(
        world.users[viewer], roles=roles
    )
    client = TestClient(app)
    target_user = world.users[target]

    response = client.get(
        f"/api/v1/seasons/{world.season.id}/members/{target_user.id}/avatar?v=0f1e2d3c4b5a6978"
    )

    assert response.status_code == expected_status
    if expected_status == 200:
        assert response.headers["content-type"] == "image/png"
        assert response.headers["cache-control"] == "private, max-age=300"
        # A browser cache is per profile, not per account: another sign-in must not reuse it.
        vary = [value.strip().casefold() for value in response.headers.get("vary", "").split(",")]
        assert "cookie" in vary
        assert response.headers["etag"]
        assert response.content == f"{target}-png".encode()
        return
    error = response.json()["error"]
    # One answer for every refusal, so it never tells whether a player exists or has a picture.
    assert (error["code"], error["message"]) == (
        "season_member_avatar_not_found",
        "Avatar not found.",
    )
    assert "details" not in error
    assert str(tmp_path) not in response.text
    assert ".png" not in response.text


def test_season_member_avatar_url_changes_with_each_new_picture() -> None:
    season_id = uuid.uuid4()
    user_id = uuid.uuid4()

    url = profile_avatars.season_member_avatar_url

    first = url(season_id=season_id, user_id=user_id, avatar_path=f"{user_id}-0f1e2d3c4b5a6978.png")
    second = url(
        season_id=season_id, user_id=user_id, avatar_path=f"{user_id}-a1b2c3d4e5f60718.webp"
    )

    assert first == f"/api/v1/seasons/{season_id}/members/{user_id}/avatar?v=0f1e2d3c4b5a6978"
    assert second == f"/api/v1/seasons/{season_id}/members/{user_id}/avatar?v=a1b2c3d4e5f60718"
    assert url(season_id=season_id, user_id=user_id, avatar_path=None) is None


def test_get_profile_vault_returns_current_user_vault(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    season_id = uuid.uuid4()
    result, card = make_profile_vault_result(
        user,
        season_holds=(
            profile_services.ProfileVaultSeasonHold(
                season_id=season_id, season_name="Season Alpha", quantity=1
            ),
        ),
    )

    async def fake_get_profile_vault(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs["user_id"] == user.id
        return result

    monkeypatch.setattr(
        profile_services,
        "get_profile_vault",
        fake_get_profile_vault,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.get("/api/v1/profile/me/vault")

    assert response.status_code == 200
    assert response.json()["vault"]["items"][0]["card"]["id"] == str(card.id)
    assert response.json()["vault"]["items"][0]["total_quantity"] == 3
    # Each entry is one printing in one finish, with the finishes the printing comes in (#577).
    assert response.json()["vault"]["items"][0]["finish"] == "foil"
    assert response.json()["vault"]["items"][0]["card"]["finishes"] == ["nonfoil", "foil"]
    # The card's saved colors, so the Vault's color filters don't read the mana cost (#835).
    assert response.json()["vault"]["items"][0]["card"]["colors"] == ["G"]
    assert response.json()["vault"]["items"][0]["card"]["set"]["icon_svg_uri"] == (
        "https://svgs.scryfall.io/sets/bro.svg"
    )
    assert response.json()["vault"]["items"][0]["season_holds"] == [
        {"season_id": str(season_id), "season_name": "Season Alpha", "quantity": 1}
    ]
    assert response.json()["vault"]["vault_version"] == (
        profile_vault.profile_vault_version([item.entry for item in getattr(result, "items")])
    )


@pytest.mark.parametrize(
    ("sent_version", "passed_version"),
    [({"vault_version": "loaded-version"}, "loaded-version"), ({}, None)],
    ids=["with-version", "older-client-without-version"],
)
def test_save_profile_vault_passes_full_payload(
    monkeypatch: pytest.MonkeyPatch,
    sent_version: dict[str, str],
    passed_version: str | None,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    result, card = make_profile_vault_result(user)
    seen: dict[str, object] = {}

    async def fake_save_profile_vault(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        seen.update(kwargs)
        return result

    monkeypatch.setattr(
        profile_services,
        "save_profile_vault",
        fake_save_profile_vault,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.put(
        "/api/v1/profile/me/vault",
        json={
            "items": [
                {
                    "card_printing_id": str(card.id),
                    "personal_quantity": 2,
                },
                {"card_printing_id": str(card.id), "personal_quantity": 1, "finish": "foil"},
            ],
            **sent_version,
        },
    )

    assert response.status_code == 200
    assert seen["user_id"] == user.id
    assert seen["vault_version"] == passed_version
    items = seen["items"]
    assert isinstance(items, list)
    # An item without a finish is nonfoil (#577).
    assert [(item.card_printing_id, item.personal_quantity, item.finish) for item in items] == [
        (card.id, 2, CardFinish.NONFOIL),
        (card.id, 1, CardFinish.FOIL),
    ]
    # The saved Vault's version comes back for the next save.
    assert response.json()["vault"]["vault_version"] == getattr(result, "version")


@pytest.mark.parametrize(
    "printings",
    # Just over the 1 MiB default; and a Vault far past any real collection (#388 assumption).
    [12_100, 50_000],
    ids=["just-over-1-mib", "largest-real-vault"],
)
def test_save_profile_vault_takes_a_whole_vault_over_the_default_body_limit(
    monkeypatch: pytest.MonkeyPatch, printings: int
) -> None:
    # Guard for the request body limits (#388, D-091): the Vault save keeps 6 MiB.
    fake_db = FakeDb()
    user = make_user()
    result, _ = make_profile_vault_result(user)
    seen: dict[str, object] = {}
    items = [
        {
            "card_printing_id": str(uuid.uuid4()),
            "personal_quantity": profile_vault.MAX_PROFILE_VAULT_QUANTITY,
        }
        for _ in range(printings)
    ]
    body = json.dumps({"items": items, "vault_version": "f" * 64}, separators=(",", ":"))
    assert 1024 * 1024 < len(body.encode()) <= 6 * 1024 * 1024

    async def fake_save_profile_vault(*args: object, **kwargs: object) -> object:
        seen.update(kwargs)
        return result

    monkeypatch.setattr(profile_services, "save_profile_vault", fake_save_profile_vault)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    response = TestClient(app).put(
        "/api/v1/profile/me/vault", content=body, headers={"content-type": "application/json"}
    )

    assert response.status_code == 200, response.text
    saved = seen["items"]
    assert isinstance(saved, list) and len(saved) == printings


# 100,000 is the Vault bound (D-055); 2**31 no longer fits the PostgreSQL INTEGER column (#304).
@pytest.mark.parametrize("personal_quantity", [100_001, 2**31])
def test_save_profile_vault_refuses_a_quantity_past_the_vault_bound(
    monkeypatch: pytest.MonkeyPatch, personal_quantity: int
) -> None:
    async def fake_save_profile_vault(*args: object, **kwargs: object) -> object:
        raise AssertionError("an out-of-bound quantity must not reach the save")

    monkeypatch.setattr(profile_services, "save_profile_vault", fake_save_profile_vault)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context()

    response = TestClient(app).put(
        "/api/v1/profile/me/vault",
        json={
            "items": [
                {"card_printing_id": str(uuid.uuid4()), "personal_quantity": personal_quantity}
            ]
        },
    )

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "validation_error"


@pytest.mark.parametrize(
    ("body", "price_currency"),
    [({"price_currency": "eur"}, "eur"), ({"username": "PlayerTwo"}, None)],
)
def test_update_profile_passes_the_price_currency_only_when_sent_and_returns_the_saved_one(
    monkeypatch: pytest.MonkeyPatch,
    body: dict[str, object],
    price_currency: str | None,
) -> None:
    user = make_user()
    user.price_currency = "eur"
    seen: dict[str, object] = {}

    async def fake_update_profile(*args: object, **kwargs: object) -> profile_services.ProfileView:
        seen.update(kwargs)
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "update_profile", fake_update_profile)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.patch("/api/v1/profile/me", json=body)

    assert response.status_code == 200
    assert seen["price_currency"] == price_currency
    assert response.json()["profile"]["price_currency"] == "eur"


def test_update_profile_rejects_a_null_username(monkeypatch: pytest.MonkeyPatch) -> None:
    user = make_user()

    class RollbackDb:
        async def rollback(self) -> None:
            pass

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        return user

    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    app.dependency_overrides[get_db_session] = lambda: RollbackDb()
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app, raise_server_exceptions=False)

    response = client.patch("/api/v1/profile/me", json={"username": None})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"
    assert user.username == "PlayerOne"


@pytest.mark.parametrize("price_currency", ["gbp", "USD", None])
def test_update_profile_rejects_an_unknown_price_currency(
    monkeypatch: pytest.MonkeyPatch,
    price_currency: object,
) -> None:
    user = make_user()

    async def fail_update_profile(*args: object, **kwargs: object) -> profile_services.ProfileView:
        raise AssertionError("An unknown price currency must not reach the service.")

    monkeypatch.setattr(profile_services, "update_profile", fail_update_profile)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.patch("/api/v1/profile/me", json={"price_currency": price_currency})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"
    assert user.price_currency == "usd"


# The profile's Season and Decks tabs (#707): additive reads of the player's own seasons and decks.
def make_deck_record(
    season_id: uuid.UUID,
    *,
    card: CardPrinting | None = None,
    set_record: ScryfallSet | None = None,
) -> profile_dashboard.ProfileDeckRecord:
    played_at = datetime(2026, 6, 13, 20, 0, tzinfo=UTC)
    match = SeasonDeckMatch(
        match_id=uuid.uuid4(),
        week_number=2,
        is_playoff=False,
        opponent_display_name="Wesley",
        won=True,
        game_wins=2,
        game_losses=1,
        played_at=played_at,
        season_id=season_id,
        submission_id=uuid.uuid4(),
        deck_name="Selesnya go-wide",
        current_deck_name="Night Shift",
    )
    return profile_dashboard.ProfileDeckRecord(
        deck_id=uuid.uuid4(),
        season_id=season_id,
        season_name="Season 3",
        name="Night Shift",
        played_as="Selesnya go-wide",
        representative_card=card,
        representative_set=set_record,
        stats=SeasonDeckStats(match_wins=1, game_wins=2, game_losses=1, last_played_at=played_at),
        matches=(match,),
    )


def test_get_profile_season_returns_a_finished_seasons_detail(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    set_record = make_set_record(code="dsk", name="Duskmourn")
    season = _season(set_record.id, user.id, name="Season 3", season_pack_count=15)
    card = make_card_printing(set_record.id)
    detail = profile_dashboard.ProfileSeasonDetail(
        season=season,
        allowed_set=set_record,
        progress=profile_dashboard.ProfileSeasonProgress(
            streak=profile_dashboard.ProfileStreakSummary(
                current_streak_result="W", current_streak=1, best_win_streak=4
            ),
        ),
        final_standing="2nd of 9",
        playoff_result="Runner-up",
        pool_cards=224,
        decks_used=(make_deck_record(season.id, card=card, set_record=set_record),),
    )

    async def fake_get_profile_season(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs == {"user_id": user.id, "season_id": season.id}
        return detail

    monkeypatch.setattr(profile_services, "get_profile_season", fake_get_profile_season)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.get(f"/api/v1/profile/me/seasons/{season.id}")

    assert response.status_code == 200
    body = response.json()["season"]
    assert (body["season_id"], body["season_name"], body["allowed_set_display"]) == (
        str(season.id),
        "Season 3",
        "Duskmourn (DSK)",
    )
    assert (body["final_standing"], body["playoff_result"]) == ("2nd of 9", "Runner-up")
    assert (body["pool_cards"], body["season_pack_count"]) == (224, 15)
    assert body["season_progress"]["best_win_streak"] == 4
    [deck] = body["decks_used"]
    assert (deck["name"], deck["played_as"], deck["season_name"]) == (
        "Night Shift",
        "Selesnya go-wide",
        "Season 3",
    )
    assert deck["representative_card"]["name"] == "Clay Champion"
    assert (deck["stats"]["match_win_rate"], deck["stats"]["game_win_rate"]) == ("100%", "67%")
    assert [
        (match["week_number"], match["opponent_display_name"], match["won"]) for match in deck["matches"]
    ] == [(2, "Wesley", True)]


def test_get_profile_season_reads_a_season_the_player_was_not_in_as_not_found(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_get_profile_season(*args: object, **kwargs: object) -> object:
        raise profile_services.ProfileSeasonNotFoundError()

    monkeypatch.setattr(profile_services, "get_profile_season", fake_get_profile_season)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    client = TestClient(app)

    response = client.get(f"/api/v1/profile/me/seasons/{uuid.uuid4()}")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "profile_season_not_found"


def test_get_profile_season_decks_lists_every_deck_with_its_matches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    season_id = uuid.uuid4()
    record = make_deck_record(season_id)

    async def fake_get_profile_season_decks(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs == {"user_id": user.id}
        return (record,)

    monkeypatch.setattr(profile_services, "get_profile_season_decks", fake_get_profile_season_decks)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(
        user, permissions=("season_decks.read",)
    )
    client = TestClient(app)

    response = client.get("/api/v1/profile/me/season-decks")

    assert response.status_code == 200
    [deck] = response.json()["decks"]
    assert (deck["deck_id"], deck["season_id"], deck["name"]) == (
        str(record.deck_id),
        str(season_id),
        "Night Shift",
    )
    assert deck["representative_card"] is None
    assert deck["stats"]["last_played_at"] == "2026-06-13T20:00:00Z"
    assert len(deck["matches"]) == 1


def test_get_profile_season_decks_requires_the_season_deck_read_permission(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_get_profile_season_decks(*args: object, **kwargs: object) -> object:
        raise AssertionError("A player without season_decks.read reads no decks.")

    monkeypatch.setattr(profile_services, "get_profile_season_decks", fake_get_profile_season_decks)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(permissions=())
    client = TestClient(app)

    response = client.get("/api/v1/profile/me/season-decks")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"
