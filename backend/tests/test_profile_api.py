from __future__ import annotations

import json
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
from app.modules.auth.models import GlobalRole
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.profile import dashboard as profile_dashboard
from app.modules.profile import services as profile_services
from app.modules.users.models import User, UserStatus
from app.modules.vault import models as vault_models
from app.modules.vault import profile_vault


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


def test_get_profile_passes_admin_roles_to_profile_service(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    user = make_user()
    seen: dict[str, object] = {}

    async def fake_get_profile(*args: object, **kwargs: object) -> profile_services.ProfileView:
        assert args == (fake_db,)
        seen.update(kwargs)
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "get_profile", fake_get_profile)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings()
    app.dependency_overrides[require_verified_user] = lambda: make_context(
        user,
        permissions=("admin.*",),
        roles=(GlobalRole.ADMIN,),
    )
    client = TestClient(app)

    response = client.get("/api/v1/profile/me")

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
                }
            ],
            **sent_version,
        },
    )

    assert response.status_code == 200
    assert seen["user_id"] == user.id
    assert seen["vault_version"] == passed_version
    items = seen["items"]
    assert isinstance(items, list)
    assert len(items) == 1
    assert items[0].card_printing_id == card.id
    assert items[0].personal_quantity == 2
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
