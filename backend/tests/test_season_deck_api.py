from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime
from unittest.mock import ANY

import pytest
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient, Response

from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck
from app.modules.decks.profile_decks import deck_cards_version
from app.modules.imports import limits
from app.modules.vault.models import ProfileVaultEntry
from tests.support.season_api_fixtures import (
    FakeDb,
    _create_cancel_cleanup_sqlite_tables,
    _season,
    _season_deck,
    _set_record,
    _user,
    _verified_context,
    clear_dependency_overrides,  # noqa: F401
)
from tests.test_profile_services import _season_progress_world, _store_rows


def test_create_season_deck_route_uses_current_user_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    deck = _season_deck(season_id=season.id, user_id=actor.id, name="Season Build")
    calls: list[dict[str, object]] = []

    async def fake_create_season_deck(
        *args: object,
        **kwargs: object,
    ) -> deck_services.SeasonDeckResult:
        calls.append({"args": args, **kwargs})
        return deck_services.SeasonDeckResult(
            deck=deck,
            season=season,
            card_count=0,
            minimum_legal_card_count=season.deck_minimum_size,
            max_copies_per_card=season.max_copies_per_card,
        )

    monkeypatch.setattr(
        deck_services,
        "create_season_deck",
        fake_create_season_deck,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{season.id}/decks",
        json={"name": "Season Build"},
    )

    assert response.status_code == 201
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "name": "Season Build",
            "request_id": ANY,
        }
    ]
    assert response.json()["deck"]["id"] == str(deck.id)
    assert response.json()["deck"]["minimum_legal_card_count"] == 40

def test_export_season_deck_route_returns_profile_deck_summary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    season_deck = _season_deck(season_id=season.id, user_id=actor.id, name="Season Build")
    exported_profile = deck_services.ProfileDeckResult(
        deck=ProfileDeck(
            id=uuid.uuid4(),
            user_id=actor.id,
            name="Season Build",
            minimum_legal_card_count=season.deck_minimum_size,
            is_collection=False,
            sort_order=0,
            created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
            updated_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
        ),
        card_count=12,
    )
    calls: list[dict[str, object]] = []

    async def fake_export(*args: object, **kwargs: object) -> deck_services.ProfileDeckResult:
        calls.append({"args": args, **kwargs})
        return exported_profile

    monkeypatch.setattr(
        deck_services,
        "export_season_deck_to_profile",
        fake_export,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{season.id}/decks/{season_deck.id}/export")

    assert response.status_code == 201
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "deck_id": season_deck.id,
            "request_id": ANY,
        }
    ]
    assert response.json()["deck"]["name"] == "Season Build"
    assert response.json()["deck"]["card_count"] == 12


def test_season_card_usage_route_reads_the_current_users_decks_and_card_record(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    season_deck = _season_deck(season_id=season.id, user_id=actor.id, name="Season Build")
    calls: list[dict[str, object]] = []

    async def fake_card_usage(
        *args: object,
        **kwargs: object,
    ) -> deck_services.SeasonCardUsageResult:
        calls.append({"args": args, **kwargs})
        return deck_services.SeasonCardUsageResult(
            decks=(
                deck_services.DeckCardUsage(
                    deck_id=season_deck.id,
                    name="Season Build",
                    copy_count=2,
                ),
            ),
            record=deck_services.SeasonDeckStats(
                match_wins=2,
                match_losses=1,
                game_wins=4,
                game_losses=3,
                last_played_at=datetime(2026, 6, 27, 20, 0, tzinfo=UTC),
            ),
        )

    monkeypatch.setattr(deck_services, "get_season_card_usage", fake_card_usage, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.read",),
        user=actor,
    )
    client = TestClient(app)

    response = client.get(
        f"/api/v1/seasons/{season.id}/card-usage",
        params={"name": "Lightning Bolt"},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "card_name": "Lightning Bolt",
        }
    ]
    assert response.json() == {
        "decks": [{"id": str(season_deck.id), "name": "Season Build", "copy_count": 2}],
        "record": {
            "matches_played": 3,
            "match_wins": 2,
            "match_losses": 1,
            "game_wins": 4,
            "game_losses": 3,
            "match_win_rate": "67%",
            "game_win_rate": "57%",
            "last_played_at": "2026-06-27T20:00:00Z",
        },
    }


def test_season_card_usage_route_needs_deck_read_permission_and_a_card_name() -> None:
    actor = _user(username="member")
    season_id = uuid.uuid4()
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    assert client.get(
        f"/api/v1/seasons/{season_id}/card-usage", params={"name": "Lightning Bolt"}
    ).status_code == 403

    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.read",),
        user=actor,
    )
    assert client.get(f"/api/v1/seasons/{season_id}/card-usage").status_code == 422
    assert client.get(
        f"/api/v1/seasons/{season_id}/card-usage", params={"name": ""}
    ).status_code == 422



def test_season_deck_ownership_check_route_checks_the_current_users_pool(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="member")
    season_id = uuid.uuid4()
    card_id = uuid.uuid4()
    seen: list[dict[str, object]] = []

    async def fake_check(*args: object, **kwargs: object) -> deck_services.DeckOwnershipCheckResult:
        seen.append(kwargs)
        return deck_services.DeckOwnershipCheckResult(has_copy_limit_warnings=True)

    monkeypatch.setattr(deck_services, "check_season_deck_ownership", fake_check, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",),
        user=actor,
    )

    response = TestClient(app).post(
        f"/api/v1/seasons/{season_id}/decks/ownership-check",
        json={"cards": [{"card_printing_id": str(card_id), "quantity": 4}]},
    )

    assert response.status_code == 200, response.text
    assert seen == [{"season_id": season_id, "actor_user_id": actor.id, "quantities": {card_id: 4}}]
    assert response.json() == {
        "has_ownership_warnings": False,
        "has_copy_limit_warnings": True,
        "groups": [],
    }


def test_season_deck_ownership_check_refuses_whom_the_season_deck_save_refuses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def refuse(*args: object, **kwargs: object) -> object:
        raise deck_services.SeasonDeckNotFoundError()

    monkeypatch.setattr(deck_services, "check_season_deck_ownership", refuse, raising=False)
    monkeypatch.setattr(deck_services, "save_season_deck_cards", refuse, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)
    season_id = uuid.uuid4()

    def check() -> Response:
        response: Response = client.post(
            f"/api/v1/seasons/{season_id}/decks/ownership-check", json={"cards": []}
        )
        return response

    def save() -> Response:
        response: Response = client.put(
            f"/api/v1/seasons/{season_id}/decks/{uuid.uuid4()}/cards", json={"cards": []}
        )
        return response

    # Not signed in.
    assert check().status_code == save().status_code == 401
    # Signed in without the deck save permission.
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.read",), user=_user(username="reader")
    )
    assert check().status_code == save().status_code == 403
    # Not an active member of the season: the services refuse both alike.
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",), user=_user(username="outsider")
    )
    checked, saved = check(), save()
    assert checked.status_code == saved.status_code == 404
    assert checked.json()["error"]["code"] == saved.json()["error"]["code"] == "season_deck_not_found"


def test_save_season_deck_cards_route_sends_the_version_and_answers_the_new_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="member")
    season = _season(_set_record().id, actor.id)
    deck = _season_deck(season_id=season.id, user_id=actor.id, name="Izzet Control")
    versions: list[object] = []

    async def fake_save(*args: object, **kwargs: object) -> deck_services.SeasonDeckResult:
        versions.append(kwargs["version"])
        if kwargs["version"] is None:
            raise deck_services.SeasonDeckStaleError()
        return deck_services.SeasonDeckResult(
            deck=deck, season=season, minimum_legal_card_count=season.deck_minimum_size
        )

    monkeypatch.setattr(deck_services, "save_season_deck_cards", fake_save, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",), user=actor
    )
    client = TestClient(app)
    path = f"/api/v1/seasons/{season.id}/decks/{deck.id}/cards"

    saved = client.put(path, json={"cards": [], "version": "loaded-version"})
    stale = client.put(path, json={"cards": []})
    too_long = client.put(path, json={"cards": [], "version": "x" * 65})

    assert versions == ["loaded-version", None]
    assert saved.status_code == 200, saved.text
    assert saved.json()["deck"]["version"] == deck_cards_version({})
    assert stale.status_code == 409
    assert (stale.json()["error"]["code"], stale.json()["error"]["message"]) == (
        "season_deck_stale",
        "This deck changed since you opened it. Reload it, then make your changes again.",
    )
    assert too_long.status_code == 422


def test_rename_season_deck_route_renames_the_current_users_deck(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    deck = _season_deck(season_id=season.id, user_id=actor.id, name="Izzet Control")
    calls: list[dict[str, object]] = []

    async def fake_rename(*args: object, **kwargs: object) -> deck_services.SeasonDeckResult:
        calls.append({"args": args, **kwargs})
        return deck_services.SeasonDeckResult(
            deck=deck, season=season, minimum_legal_card_count=season.deck_minimum_size
        )

    monkeypatch.setattr(deck_services, "rename_season_deck", fake_rename, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",),
        user=actor,
    )

    response = TestClient(app).patch(
        f"/api/v1/seasons/{season.id}/decks/{deck.id}", json={"name": "Izzet Control"}
    )

    assert response.status_code == 200, response.text
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "deck_id": deck.id,
            "name": "Izzet Control",
            "request_id": ANY,
        }
    ]
    assert response.json()["deck"]["name"] == "Izzet Control"


def test_season_deck_rename_refuses_whom_the_season_deck_save_refuses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def refuse(*args: object, **kwargs: object) -> object:
        raise deck_services.SeasonDeckNotFoundError()

    monkeypatch.setattr(deck_services, "rename_season_deck", refuse, raising=False)
    monkeypatch.setattr(deck_services, "save_season_deck_cards", refuse, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)
    path = f"/api/v1/seasons/{uuid.uuid4()}/decks/{uuid.uuid4()}"

    def rename(name: str = "Renamed") -> Response:
        response: Response = client.patch(path, json={"name": name})
        return response

    def save() -> Response:
        response: Response = client.put(f"{path}/cards", json={"cards": []})
        return response

    # Not signed in.
    assert rename().status_code == save().status_code == 401
    # Signed in without the deck save permission.
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.read",), user=_user(username="reader")
    )
    assert rename().status_code == save().status_code == 403
    # Not the owner, or not an active member of the season: the services refuse both alike.
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",), user=_user(username="outsider")
    )
    renamed, saved = rename(), save()
    assert renamed.status_code == saved.status_code == 404
    assert renamed.json()["error"]["code"] == saved.json()["error"]["code"] == "season_deck_not_found"
    # Blank and over-long names never reach the service.
    for bad_name in ("", "x" * 121):
        refused = rename(bad_name)
        assert refused.status_code == 422
        assert refused.json()["error"]["code"] == "validation_error"


def test_season_deck_patch_chooses_a_cover_from_the_deck_and_reports_a_card_outside_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    deck = _season_deck(season_id=season.id, user_id=actor.id, name="Izzet Control")
    in_deck, outside = uuid.uuid4(), uuid.uuid4()
    calls: list[dict[str, object]] = []

    async def fake_cover(*args: object, **kwargs: object) -> deck_services.SeasonDeckResult:
        calls.append({"args": args, **kwargs})
        if kwargs["cover_card_printing_id"] == outside:
            raise deck_services.SeasonDeckValidationError(
                code="cover_card_not_in_deck", message="That card is not in this deck."
            )
        return deck_services.SeasonDeckResult(
            deck=deck, season=season, minimum_legal_card_count=season.deck_minimum_size
        )

    monkeypatch.setattr(deck_services, "set_season_deck_cover", fake_cover, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",),
        user=actor,
    )
    client = TestClient(app)
    path = f"/api/v1/seasons/{season.id}/decks/{deck.id}"

    chosen = client.patch(path, json={"cover_card_printing_id": str(in_deck)})
    refused = client.patch(path, json={"cover_card_printing_id": str(outside)})

    assert chosen.status_code == 200, chosen.text
    assert chosen.json()["deck"]["name"] == "Izzet Control"
    assert refused.status_code == 422
    assert refused.json()["error"]["code"] == "cover_card_not_in_deck"
    assert calls[0] == {
        "args": (fake_db,),
        "season_id": season.id,
        "actor_user_id": actor.id,
        "deck_id": deck.id,
        "cover_card_printing_id": in_deck,
        "request_id": ANY,
    }
    both = client.patch(path, json={"name": "Izzet", "cover_card_printing_id": str(in_deck)})
    assert both.status_code == 422
    assert len(calls) == 2


def test_season_deck_ownership_check_rejects_a_draft_over_the_deck_card_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_check(*args: object, **kwargs: object) -> object:
        raise AssertionError("An invalid draft must not reach the service.")

    monkeypatch.setattr(deck_services, "check_season_deck_ownership", fake_check, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",), user=_user(username="member")
    )

    response = TestClient(app).post(
        f"/api/v1/seasons/{uuid.uuid4()}/decks/ownership-check",
        json={
            "cards": [
                {"card_printing_id": str(uuid.uuid4()), "quantity": limits.MAX_DECK_CARDS},
                {"card_printing_id": str(uuid.uuid4()), "quantity": 1},
            ]
        },
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_ownership_check_routes_answer_a_printing_that_lost_beta_permission_and_refuse_an_unknown_one() -> (
    None
):
    # Through the real services (AID-383): only a printing that does not exist is refused.
    world = _season_progress_world()
    _create_cancel_cleanup_sqlite_tables(world.db.session, models=(ProfileVaultEntry,))
    world.bolt.is_allowed_for_beta = False
    # The fixture printing has no images or colors; a real one always has what the response needs.
    world.bolt.image_uris = {}
    world.bolt.colors = ["R"]
    _store_rows(
        world,
        world.bolt,
        ProfileVaultEntry(
            id=uuid.uuid4(),
            user_id=world.me.id,
            card_printing_id=world.bolt.id,
            personal_quantity=1,
            season_floor_quantity=0,
        ),
    )
    # Async overrides and an in-thread client: the SQLite world cannot cross threads, and FastAPI
    # runs sync dependencies (and TestClient runs the app) in other threads.
    async def world_db() -> object:
        return world.db

    async def me() -> AuthenticatedSessionContext:
        return _verified_context(permissions=("profile_decks.write", "season_decks.write"), user=world.me)

    app.dependency_overrides[get_db_session] = world_db
    app.dependency_overrides[require_verified_user] = me

    def check(path: str, card_printing_id: uuid.UUID, quantity: int) -> Response:
        async def post() -> Response:
            async with AsyncClient(
                transport=ASGITransport(app=app), base_url="http://testserver"
            ) as client:
                return await client.post(
                    path,
                    json={"cards": [{"card_printing_id": str(card_printing_id), "quantity": quantity}]},
                )

        return asyncio.run(post())

    for path in (
        "/api/v1/profile/me/decks/ownership-check",
        f"/api/v1/seasons/{world.season.id}/decks/ownership-check",
    ):
        answered = check(path, world.bolt.id, 2)
        refused = check(path, uuid.uuid4(), 1)

        # The Vault and the Season Pool each hold 1 of the 2 copies played.
        assert answered.status_code == 200, answered.text
        assert [
            (group["name"], group["owned_quantity"], group["total_quantity"])
            for group in answered.json()["groups"]
        ] == [("Lightning Bolt", 1, 2)]
        assert refused.status_code == 422
        assert refused.json()["error"]["code"] == "card_printing_not_available"
