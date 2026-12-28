from __future__ import annotations

import json
import uuid
from collections.abc import Generator
from datetime import UTC, datetime
from decimal import Decimal
from unittest.mock import ANY

import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck
from app.modules.decks.profile_decks import (
    CollectionSetResult,
    ProfileDeckCollectionResult,
    ProfileDeckStaleError,
    deck_cards_version,
)
from app.modules.decks.services import (
    ProfileDeckCardGroupResult,
    ProfileDeckCardResult,
    ProfileDeckResult,
    ProfileDeckSaveCard,
)
from app.modules.imports import limits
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
        email_verified_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_context(
    user: User | None = None,
    *,
    permissions: tuple[str, ...] = ("profile_decks.read", "profile_decks.write"),
) -> AuthenticatedSessionContext:
    return AuthenticatedSessionContext(
        user=user or make_user(),
        roles=("member",),
        permissions=permissions,
    )


def make_deck(
    *,
    user_id: uuid.UUID,
    name: str = "Starter Deck",
    minimum_legal_card_count: int = 60,
    sort_order: int = 0,
) -> ProfileDeck:
    return ProfileDeck(
        id=uuid.uuid4(),
        user_id=user_id,
        name=name,
        minimum_legal_card_count=minimum_legal_card_count,
        is_collection=False,
        sort_order=sort_order,
        created_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_result(
    deck: ProfileDeck,
    *,
    card_count: int = 0,
    representative_card: CardPrinting | None = None,
    representative_set: ScryfallSet | None = None,
    color_identity: tuple[str, ...] = (),
) -> ProfileDeckResult:
    return ProfileDeckResult(
        deck=deck,
        card_count=card_count,
        representative_card=representative_card,
        representative_set=representative_set,
        color_identity=color_identity,
    )


def make_set() -> ScryfallSet:
    return ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code="lea",
        name="Limited Edition Alpha",
        set_type="core",
        released_at=datetime(1993, 8, 5, tzinfo=UTC).date(),
        card_count=295,
        digital=False,
        is_allowed_for_beta=True,
        imported_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_card(
    set_id: uuid.UUID,
    *,
    name: str = "Lightning Bolt",
    collector_number: str = "100",
    type_line: str | None = "Instant",
) -> CardPrinting:
    return CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        oracle_id=uuid.uuid4(),
        set_id=set_id,
        name=name,
        search_name=name.casefold(),
        collector_number=collector_number,
        rarity="common",
        mana_cost="{R}",
        cmc=Decimal("1"),
        type_line=type_line,
        oracle_text="Deal 3 damage to any target.",
        power=None,
        toughness=None,
        colors=["R"] if name != "Plains" else [],
        color_identity=["R"] if name != "Plains" else [],
        keywords=[],
        layout="normal",
        image_uris={"small": "https://example.com/card.png"},
        legalities={"modern": "legal"},
        games=["paper"],
        finishes=["nonfoil", "foil"],
        digital=False,
        oversized=False,
        promo=False,
        is_allowed_for_beta=True,
        imported_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def test_list_profile_decks_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.get("/api/v1/profile/me/decks")

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
            "request_id": ANY,
        }
    }


def test_list_profile_decks_route_includes_summary_metadata(monkeypatch: pytest.MonkeyPatch) -> None:
    user = make_user()
    first_deck = make_deck(user_id=user.id, name="First")
    second_deck = make_deck(user_id=user.id, name="Empty", sort_order=1)
    set_record = make_set()
    card = make_card(set_record.id, name="Lightning Bolt")
    results = [
        make_result(
            first_deck,
            card_count=1,
            representative_card=card,
            representative_set=set_record,
            color_identity=("R",),
        ),
        make_result(second_deck),
    ]
    fake_db = FakeDb()

    async def fake_list_profile_decks(*args: object, **kwargs: object) -> list[ProfileDeckResult]:
        assert args == (fake_db,)
        assert kwargs == {"user_id": user.id}
        return results

    monkeypatch.setattr(deck_services, "list_profile_decks", fake_list_profile_decks)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    response = TestClient(app).get("/api/v1/profile/me/decks")

    assert response.status_code == 200
    payload = response.json()["decks"]
    assert payload[0]["representative_card"]["id"] == str(card.id)
    assert payload[0]["color_identity"] == ["R"]
    assert payload[1]["representative_card"] is None
    assert payload[1]["color_identity"] == []


def test_create_profile_deck_route_uses_current_user(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    user = make_user()
    deck = make_deck(user_id=user.id, name="League 60")
    seen: dict[str, object] = {}

    async def fake_create_profile_deck(*args: object, **kwargs: object) -> ProfileDeckResult:
        assert args == (fake_db,)
        seen.update(kwargs)
        return make_result(deck)

    monkeypatch.setattr(deck_services, "create_profile_deck", fake_create_profile_deck)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.post(
        "/api/v1/profile/me/decks",
        json={
            "name": "League 60",
            "minimum_legal_card_count": 60,
        },
    )

    assert response.status_code == 201
    assert seen["user_id"] == user.id
    assert seen["name"] == "League 60"
    assert seen["minimum_legal_card_count"] == 60
    assert response.json()["deck"] == {
        "id": str(deck.id),
        "name": "League 60",
        "minimum_legal_card_count": 60,
        "is_collection": False,
        "card_count": 0,
        "position": 0,
        "representative_card": None,
        "cover_card_printing_id": None,
        "color_identity": [],
        "key_cards": [],
        "mana_curve": [0, 0, 0, 0, 0, 0, 0, 0],
        "created_at": "2026-06-04T12:00:00Z",
        "updated_at": "2026-06-04T12:00:00Z",
    }


@pytest.mark.parametrize("minimum", [limits.MAX_DECK_CARDS + 1, 3_000_000_000])
def test_create_profile_deck_route_rejects_a_minimum_over_the_deck_card_limit(
    monkeypatch: pytest.MonkeyPatch, minimum: int
) -> None:
    # 3,000,000,000 overflowed the INTEGER column and returned 500 (#422).
    async def fake_create_profile_deck(*args: object, **kwargs: object) -> ProfileDeckResult:
        raise AssertionError("An invalid minimum must not reach the service.")

    monkeypatch.setattr(deck_services, "create_profile_deck", fake_create_profile_deck)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context()

    response = TestClient(app).post(
        "/api/v1/profile/me/decks",
        json={"name": "Too Big", "minimum_legal_card_count": minimum},
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_create_profile_deck_route_accepts_a_minimum_of_the_deck_card_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    deck = make_deck(user_id=user.id, minimum_legal_card_count=limits.MAX_DECK_CARDS)
    seen: dict[str, object] = {}

    async def fake_create_profile_deck(*args: object, **kwargs: object) -> ProfileDeckResult:
        seen.update(kwargs)
        return make_result(deck)

    monkeypatch.setattr(deck_services, "create_profile_deck", fake_create_profile_deck)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    response = TestClient(app).post(
        "/api/v1/profile/me/decks",
        json={"name": "Starter Deck", "minimum_legal_card_count": limits.MAX_DECK_CARDS},
    )

    assert response.status_code == 201
    assert seen["minimum_legal_card_count"] == limits.MAX_DECK_CARDS


def test_get_profile_deck_route_uses_current_user(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    user = make_user()
    deck = make_deck(user_id=user.id, name="League 40", minimum_legal_card_count=40)
    seen: dict[str, object] = {}

    async def fake_get_profile_deck(*args: object, **kwargs: object) -> ProfileDeckResult:
        assert args == (fake_db,)
        seen.update(kwargs)
        return make_result(deck, card_count=12)

    monkeypatch.setattr(deck_services, "get_profile_deck", fake_get_profile_deck)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.get(f"/api/v1/profile/me/decks/{deck.id}")

    assert response.status_code == 200
    assert seen["user_id"] == user.id
    assert seen["deck_id"] == deck.id
    assert response.json()["deck"]["card_count"] == 12
    # Only a Collection has sets and a value (#283).
    assert response.json()["deck"]["collection"] is None


def make_collection(user_id: uuid.UUID, name: str = "Alpha") -> ProfileDeck:
    collection = make_deck(user_id=user_id, name=name)
    collection.minimum_legal_card_count = None
    collection.is_collection = True
    return collection


def test_create_profile_deck_route_passes_a_collection_and_its_sets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    collection = make_collection(user.id)
    set_id = uuid.uuid4()
    seen: dict[str, object] = {}

    async def fake_create_profile_deck(*args: object, **kwargs: object) -> ProfileDeckResult:
        seen.update(kwargs)
        return make_result(collection, card_count=7)

    monkeypatch.setattr(deck_services, "create_profile_deck", fake_create_profile_deck)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    response = TestClient(app).post(
        "/api/v1/profile/me/decks",
        json={"name": "Alpha", "is_collection": True, "set_ids": [str(set_id)]},
    )

    assert response.status_code == 201
    assert (seen["minimum_legal_card_count"], seen["is_collection"], seen["set_ids"]) == (
        None,
        True,
        [set_id],
    )
    deck = response.json()["deck"]
    assert (deck["is_collection"], deck["minimum_legal_card_count"], deck["card_count"]) == (
        True,
        None,
        7,
    )


@pytest.mark.parametrize(("set_count", "status_code"), [(2000, 201), (2001, 422)])
def test_create_profile_deck_route_caps_a_collection_at_2000_sets(
    monkeypatch: pytest.MonkeyPatch,
    set_count: int,
    status_code: int,
) -> None:
    # AID-501: a cap well above every Scryfall set keeps one request's set lookup bounded.
    user = make_user()
    calls: list[object] = []

    async def fake_create_profile_deck(*args: object, **kwargs: object) -> ProfileDeckResult:
        calls.append(kwargs["set_ids"])
        return make_result(make_collection(user.id), card_count=0)

    monkeypatch.setattr(deck_services, "create_profile_deck", fake_create_profile_deck)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    response = TestClient(app).post(
        "/api/v1/profile/me/decks",
        json={
            "name": "Alpha",
            "is_collection": True,
            "set_ids": [str(uuid.uuid4()) for _ in range(set_count)],
        },
    )

    assert response.status_code == status_code, response.text
    if status_code == 422:
        assert response.json()["error"]["code"] == "validation_error"
        assert calls == []
    else:
        assert [len(set_ids) for set_ids in calls if isinstance(set_ids, list)] == [2000]


def test_get_profile_deck_route_returns_a_collections_sets_and_value(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    collection = make_collection(user.id)
    alpha = make_set()
    promos = make_set()
    promos.code = "plea"
    promos.name = "Alpha Promos"
    promos.card_count = None
    result = ProfileDeckResult(
        deck=collection,
        card_count=9,
        collection=ProfileDeckCollectionResult(
            sets=(CollectionSetResult(alpha, 2), CollectionSetResult(promos, 1)),
            cards=(),
            price_currency="eur",
            value=Decimal("12.50"),
            unpriced_card_count=3,
            prices_synced_at=datetime(2026, 12, 8, 3, 0, tzinfo=UTC),
        ),
    )

    async def fake_get_profile_deck(*args: object, **kwargs: object) -> ProfileDeckResult:
        return result

    monkeypatch.setattr(deck_services, "get_profile_deck", fake_get_profile_deck)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    response = TestClient(app).get(f"/api/v1/profile/me/decks/{collection.id}")

    assert response.status_code == 200
    body = response.json()["deck"]
    assert body["card_count"] == 9
    sets = body["collection"].pop("sets")
    assert [(item["set"]["code"], item["owned_printing_count"], item["card_count"]) for item in sets] == [
        ("lea", 2, 295),
        ("plea", 1, None),
    ]
    assert body["collection"] == {
        "price_currency": "eur",
        "value": "12.50",
        "unpriced_card_count": 3,
        "prices_synced_at": "2026-12-08T03:00:00Z",
    }


def test_profile_deck_card_usage_route_reads_the_current_users_decks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    deck = make_deck(user_id=user.id, name="Burn")

    async def fake_card_usage(*args: object, **kwargs: object) -> list[deck_services.DeckCardUsage]:
        assert args == (fake_db,)
        assert kwargs == {"user_id": user.id, "card_name": "Lightning Bolt"}
        return [deck_services.DeckCardUsage(deck_id=deck.id, name="Burn", copy_count=3)]

    monkeypatch.setattr(deck_services, "list_profile_deck_card_usage", fake_card_usage)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    # Declared before /{deck_id}, so the literal path is not read as a deck id.
    response = TestClient(app).get(
        "/api/v1/profile/me/decks/card-usage",
        params={"name": "Lightning Bolt"},
    )

    assert response.status_code == 200
    assert response.json() == {"decks": [{"id": str(deck.id), "name": "Burn", "copy_count": 3}]}


def test_profile_deck_card_usage_route_needs_deck_read_permission_and_a_card_name() -> None:
    user = make_user()
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user, permissions=())
    client = TestClient(app)

    assert client.get(
        "/api/v1/profile/me/decks/card-usage", params={"name": "Lightning Bolt"}
    ).status_code == 403

    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    assert client.get("/api/v1/profile/me/decks/card-usage").status_code == 422
    assert client.get("/api/v1/profile/me/decks/card-usage", params={"name": ""}).status_code == 422


def test_copy_profile_deck_route_uses_current_user(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    user = make_user()
    deck = make_deck(user_id=user.id, name="League 60 (Copy)", sort_order=1)
    seen: dict[str, object] = {}

    async def fake_copy_profile_deck(*args: object, **kwargs: object) -> ProfileDeckResult:
        assert args == (fake_db,)
        seen.update(kwargs)
        return make_result(deck)

    monkeypatch.setattr(deck_services, "copy_profile_deck", fake_copy_profile_deck)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.post(f"/api/v1/profile/me/decks/{deck.id}/copy")

    assert response.status_code == 201
    assert seen["user_id"] == user.id
    assert seen["deck_id"] == deck.id
    assert response.json()["deck"]["name"] == "League 60 (Copy)"


def test_delete_profile_deck_route_returns_204(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    user = make_user()
    deck_id = uuid.uuid4()
    seen: dict[str, object] = {}

    async def fake_delete_profile_deck(*args: object, **kwargs: object) -> None:
        assert args == (fake_db,)
        seen.update(kwargs)

    monkeypatch.setattr(deck_services, "delete_profile_deck", fake_delete_profile_deck)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.delete(f"/api/v1/profile/me/decks/{deck_id}")

    assert response.status_code == 204
    assert response.content == b""
    assert seen["user_id"] == user.id
    assert seen["deck_id"] == deck_id


def test_rename_profile_deck_route_renames_the_current_users_deck(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    deck = make_deck(user_id=user.id, name="Big Burn")
    seen: dict[str, object] = {}

    async def fake_rename_profile_deck(*args: object, **kwargs: object) -> ProfileDeckResult:
        assert args == (fake_db,)
        seen.update(kwargs)
        return ProfileDeckResult(deck=deck, card_count=12)

    monkeypatch.setattr(deck_services, "rename_profile_deck", fake_rename_profile_deck, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    response = TestClient(app).patch(f"/api/v1/profile/me/decks/{deck.id}", json={"name": " Big Burn "})

    assert response.status_code == 200, response.text
    assert seen == {"user_id": user.id, "deck_id": deck.id, "name": " Big Burn ", "request_id": ANY}
    assert (response.json()["deck"]["name"], response.json()["deck"]["card_count"]) == ("Big Burn", 12)


def test_rename_profile_deck_route_refuses_readers_bad_names_and_a_taken_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def refuse_taken(*args: object, **kwargs: object) -> ProfileDeckResult:
        raise deck_services.ProfileDeckValidationError(
            code="profile_deck_name_exists", message="Deck name already exists."
        )

    monkeypatch.setattr(deck_services, "rename_profile_deck", refuse_taken, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)
    path = f"/api/v1/profile/me/decks/{uuid.uuid4()}"

    app.dependency_overrides[require_verified_user] = lambda: make_context(
        permissions=("profile_decks.read",)
    )
    assert client.patch(path, json={"name": "Burn"}).status_code == 403

    app.dependency_overrides[require_verified_user] = lambda: make_context()
    for bad_name in ("", "x" * 121):
        refused = client.patch(path, json={"name": bad_name})
        assert refused.status_code == 422
        assert refused.json()["error"]["code"] == "validation_error"
    taken = client.patch(path, json={"name": "Control"})
    assert taken.status_code == 422
    assert (taken.json()["error"]["code"], taken.json()["error"]["message"]) == (
        "profile_deck_name_exists",
        "Deck name already exists.",
    )


def test_rename_profile_deck_route_refuses_a_nul_before_the_rename_runs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # PostgreSQL refuses NUL in text, so the rename answered 500 (#635).
    user = make_user()
    deck = make_deck(user_id=user.id, name="Big Burn")
    calls: list[dict[str, object]] = []

    async def fake_rename_profile_deck(*args: object, **kwargs: object) -> ProfileDeckResult:
        calls.append(kwargs)
        return ProfileDeckResult(deck=deck, card_count=12)

    monkeypatch.setattr(
        deck_services, "rename_profile_deck", fake_rename_profile_deck, raising=False
    )
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    response = TestClient(app).patch(
        f"/api/v1/profile/me/decks/{deck.id}", json={"name": "Big\x00Burn"}
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_text_nul"
    assert calls == []


def test_profile_deck_patch_chooses_or_clears_the_cover_one_change_at_a_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    deck = make_deck(user_id=user.id, name="Burn")
    card_id = uuid.uuid4()
    seen: list[dict[str, object]] = []

    async def fake_cover(*args: object, **kwargs: object) -> ProfileDeckResult:
        assert args == (fake_db,)
        seen.append(kwargs)
        return ProfileDeckResult(deck=deck, card_count=3)

    async def no_rename(*args: object, **kwargs: object) -> ProfileDeckResult:
        raise AssertionError("A cover change is no rename.")

    monkeypatch.setattr(deck_services, "set_profile_deck_cover", fake_cover, raising=False)
    monkeypatch.setattr(deck_services, "rename_profile_deck", no_rename, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)
    path = f"/api/v1/profile/me/decks/{deck.id}"

    chosen = client.patch(path, json={"cover_card_printing_id": str(card_id)})
    cleared = client.patch(path, json={"cover_card_printing_id": None})

    assert (chosen.status_code, cleared.status_code) == (200, 200), chosen.text
    assert chosen.json()["deck"]["cover_card_printing_id"] is None
    assert seen == [
        {"user_id": user.id, "deck_id": deck.id, "cover_card_printing_id": card_id, "request_id": ANY},
        {"user_id": user.id, "deck_id": deck.id, "cover_card_printing_id": None, "request_id": ANY},
    ]
    # A name and a cover together, or neither, never reach a service.
    for body in ({"name": "Burn", "cover_card_printing_id": None}, {}, {"name": None}):
        refused = client.patch(path, json=body)
        assert refused.status_code == 422, body
        assert refused.json()["error"]["code"] == "validation_error"


def test_reorder_profile_decks_route_returns_reordered_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    first = make_deck(user_id=user.id, name="First", sort_order=0)
    second = make_deck(user_id=user.id, name="Second", sort_order=1)
    seen: dict[str, object] = {}

    async def fake_reorder_profile_decks(
        *args: object,
        **kwargs: object,
    ) -> list[ProfileDeckResult]:
        assert args == (fake_db,)
        seen.update(kwargs)
        return [
            make_result(second),
            make_result(first),
        ]

    monkeypatch.setattr(deck_services, "reorder_profile_decks", fake_reorder_profile_decks)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.put(
        "/api/v1/profile/me/decks/reorder",
        json={"deck_ids": [str(second.id), str(first.id)]},
    )

    assert response.status_code == 200
    assert seen["user_id"] == user.id
    assert seen["deck_ids"] == [second.id, first.id]
    assert [deck["name"] for deck in response.json()["decks"]] == ["Second", "First"]


def test_save_profile_deck_cards_route_uses_current_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    deck = make_deck(user_id=user.id, name="Burn", minimum_legal_card_count=60)
    set_record = make_set()
    bolt = make_card(set_record.id, name="Lightning Bolt", collector_number="100")
    plains = make_card(
        set_record.id,
        name="Plains",
        collector_number="1",
        type_line="Basic Land - Plains",
    )
    first_selected_id = uuid.uuid4()
    second_selected_id = uuid.uuid4()
    seen: dict[str, object] = {}

    async def fake_save_profile_deck_cards(
        *args: object,
        **kwargs: object,
    ) -> ProfileDeckResult:
        assert args == (fake_db,)
        seen.update(kwargs)
        return ProfileDeckResult(
            deck=deck,
            card_count=2,
            has_ownership_warnings=True,
            groups=(
                ProfileDeckCardGroupResult(
                    name="Lightning Bolt",
                    representative_card=bolt,
                    representative_set=set_record,
                    total_quantity=1,
                    owned_quantity=0,
                    uncovered_quantity=1,
                    has_ownership_warning=True,
                    selected_cards=(
                        ProfileDeckCardResult(
                            selected_card_id=first_selected_id,
                            card=bolt,
                            set_record=set_record,
                            is_owned=False,
                            has_ownership_warning=True,
                        ),
                    ),
                ),
                ProfileDeckCardGroupResult(
                    name="Plains",
                    representative_card=plains,
                    representative_set=set_record,
                    total_quantity=1,
                    owned_quantity=1,
                    uncovered_quantity=0,
                    has_ownership_warning=False,
                    selected_cards=(
                        ProfileDeckCardResult(
                            selected_card_id=second_selected_id,
                            card=plains,
                            set_record=set_record,
                            is_owned=True,
                            has_ownership_warning=False,
                        ),
                    ),
                ),
            ),
        )

    monkeypatch.setattr(deck_services, "save_profile_deck_cards", fake_save_profile_deck_cards)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)
    client = TestClient(app)

    response = client.put(
        f"/api/v1/profile/me/decks/{deck.id}/cards",
        json={
            "cards": [
                {"card_printing_id": str(bolt.id)},
                {"selected_card_id": str(second_selected_id), "card_printing_id": str(plains.id)},
            ],
            "version": "loaded-version",
        },
    )

    assert response.status_code == 200
    assert seen["user_id"] == user.id
    assert seen["deck_id"] == deck.id
    assert seen["version"] == "loaded-version"
    # The answer carries the saved cards' version, which the next save sends (#810).
    assert response.json()["deck"]["version"] == deck_cards_version(
        {first_selected_id: bolt.id, second_selected_id: plains.id}
    )
    assert seen["cards"] == [
        ProfileDeckSaveCard(selected_card_id=None, card_printing_id=bolt.id),
        ProfileDeckSaveCard(selected_card_id=second_selected_id, card_printing_id=plains.id),
    ]
    assert response.json()["deck"]["has_ownership_warnings"] is True
    assert response.json()["deck"]["groups"][0]["selected_cards"][0]["selected_card_id"] == str(
        first_selected_id
    )


def test_save_profile_deck_cards_route_answers_a_stale_deck_with_a_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def refuse(*args: object, **kwargs: object) -> ProfileDeckResult:
        # A save without a version reaches the service as None, which counts as an old one.
        assert kwargs["version"] is None
        raise ProfileDeckStaleError()

    monkeypatch.setattr(deck_services, "save_profile_deck_cards", refuse)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(make_user())
    client = TestClient(app)
    path = f"/api/v1/profile/me/decks/{uuid.uuid4()}/cards"

    stale = client.put(path, json={"cards": []})
    too_long = client.put(path, json={"cards": [], "version": "x" * 65})

    assert stale.status_code == 409
    assert (stale.json()["error"]["code"], stale.json()["error"]["message"]) == (
        "profile_deck_stale",
        "This deck changed since you opened it. Reload it, then make your changes again.",
    )
    assert too_long.status_code == 422


def test_save_profile_deck_cards_takes_the_largest_real_deck(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Guard for this route's 2 MiB request body limit (#815, D-246): a deck at the import limit,
    # in the shape the deck builder saves, is past the 1 MiB default.
    user = make_user()
    deck = make_deck(user_id=user.id)
    cards = [
        ProfileDeckSaveCard(selected_card_id=uuid.uuid4(), card_printing_id=uuid.uuid4())
        for _ in range(limits.MAX_DECK_CARDS)
    ]
    body = json.dumps(
        {
            "cards": [
                {
                    "card_printing_id": str(card.card_printing_id),
                    "selected_card_id": str(card.selected_card_id),
                }
                for card in cards
            ],
            "version": "a" * 64,
        },
        separators=(",", ":"),
    )
    assert len(body) > 1024 * 1024
    seen: dict[str, object] = {}

    async def fake_save_profile_deck_cards(*args: object, **kwargs: object) -> ProfileDeckResult:
        seen.update(kwargs)
        return make_result(deck, card_count=len(cards))

    monkeypatch.setattr(deck_services, "save_profile_deck_cards", fake_save_profile_deck_cards)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    response = TestClient(app).put(
        f"/api/v1/profile/me/decks/{deck.id}/cards",
        content=body,
        headers={"content-type": "application/json"},
    )

    assert response.status_code == 200, response.text
    assert seen["cards"] == cards


def make_check_result(card: CardPrinting, set_record: ScryfallSet) -> deck_services.DeckOwnershipCheckResult:
    selected_cards = tuple(
        ProfileDeckCardResult(
            selected_card_id=uuid.uuid4(),
            card=card,
            set_record=set_record,
            is_owned=owned,
            has_ownership_warning=not owned,
        )
        for owned in (False, True, True)
    )
    return deck_services.DeckOwnershipCheckResult(
        groups=(
            ProfileDeckCardGroupResult(
                name=card.name,
                representative_card=card,
                representative_set=set_record,
                total_quantity=3,
                owned_quantity=2,
                uncovered_quantity=1,
                has_ownership_warning=True,
                selected_cards=selected_cards,
            ),
        ),
        has_ownership_warnings=True,
    )


def test_profile_deck_ownership_check_route_checks_the_current_users_vault(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    set_record = make_set()
    card = make_card(set_record.id)
    other_card_id = uuid.uuid4()
    seen: list[dict[str, object]] = []

    async def fake_check(*args: object, **kwargs: object) -> deck_services.DeckOwnershipCheckResult:
        seen.append(kwargs)
        return make_check_result(card, set_record)

    monkeypatch.setattr(deck_services, "check_profile_deck_ownership", fake_check, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(user)

    response = TestClient(app).post(
        "/api/v1/profile/me/decks/ownership-check",
        json={
            "cards": [
                {"card_printing_id": str(card.id), "quantity": 2},
                {"card_printing_id": str(other_card_id), "quantity": 1},
                {"card_printing_id": str(card.id), "quantity": 1},
            ]
        },
    )

    assert response.status_code == 200, response.text
    # The user's own Vault, with a printing sent twice counted once.
    assert seen == [{"user_id": user.id, "quantities": {card.id: 3, other_card_id: 1}}]
    body = response.json()
    assert (body["has_ownership_warnings"], body["has_copy_limit_warnings"]) == (True, False)
    (group,) = body["groups"]
    assert group["name"] == "Lightning Bolt"
    assert group["representative_card"]["id"] == str(card.id)
    # Every deck card carries its saved colors (#835).
    assert [group["representative_card"]["colors"]] + [
        selected["card"]["colors"] for selected in group["selected_cards"]
    ] == [["R"]] * 4
    assert (group["total_quantity"], group["owned_quantity"], group["uncovered_quantity"]) == (3, 2, 1)
    assert group["has_ownership_warning"] is True
    assert (group["allowed_quantity"], group["excess_quantity"], group["has_copy_limit_warning"]) == (
        None,
        0,
        False,
    )
    assert sorted(selected["is_owned"] for selected in group["selected_cards"]) == [False, True, True]


def test_profile_deck_ownership_check_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()

    response = TestClient(app).post("/api/v1/profile/me/decks/ownership-check", json={"cards": []})

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthenticated"


def test_profile_deck_ownership_check_needs_the_deck_save_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context(
        permissions=("profile_decks.read",)
    )

    response = TestClient(app).post("/api/v1/profile/me/decks/ownership-check", json={"cards": []})

    assert response.status_code == 403


@pytest.mark.parametrize(
    "cards",
    [
        [{"card_printing_id": "00000000-0000-0000-0000-000000000001", "quantity": 0}],
        [
            {
                "card_printing_id": "00000000-0000-0000-0000-000000000001",
                "quantity": limits.MAX_DECK_CARDS + 1,
            }
        ],
        # Each row fits, the deck does not.
        [
            {"card_printing_id": "00000000-0000-0000-0000-000000000001", "quantity": 6_000},
            {"card_printing_id": "00000000-0000-0000-0000-000000000002", "quantity": 5_000},
        ],
        [{"card_printing_id": "not-a-uuid", "quantity": 1}],
        None,
    ],
    ids=["no-copies", "row-over-limit", "deck-over-limit", "bad-printing-id", "no-cards"],
)
def test_profile_deck_ownership_check_rejects_a_draft_outside_the_deck_limits(
    monkeypatch: pytest.MonkeyPatch, cards: list[dict[str, object]] | None
) -> None:
    async def fake_check(*args: object, **kwargs: object) -> deck_services.DeckOwnershipCheckResult:
        raise AssertionError("An invalid draft must not reach the service.")

    monkeypatch.setattr(deck_services, "check_profile_deck_ownership", fake_check, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context()

    response = TestClient(app).post(
        "/api/v1/profile/me/decks/ownership-check", json={} if cards is None else {"cards": cards}
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_profile_deck_ownership_check_takes_a_deck_at_the_card_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: dict[str, object] = {}

    async def fake_check(*args: object, **kwargs: object) -> deck_services.DeckOwnershipCheckResult:
        seen.update(kwargs)
        return deck_services.DeckOwnershipCheckResult()

    monkeypatch.setattr(deck_services, "check_profile_deck_ownership", fake_check, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context()
    card_id = uuid.uuid4()

    response = TestClient(app).post(
        "/api/v1/profile/me/decks/ownership-check",
        json={"cards": [{"card_printing_id": str(card_id), "quantity": limits.MAX_DECK_CARDS}]},
    )

    assert response.status_code == 200, response.text
    assert seen["quantities"] == {card_id: limits.MAX_DECK_CARDS}


def test_profile_deck_ownership_check_returns_the_service_refusal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_check(*args: object, **kwargs: object) -> deck_services.DeckOwnershipCheckResult:
        raise deck_services.ProfileDeckValidationError(
            code="card_printing_not_available", message="Card printing is not available."
        )

    monkeypatch.setattr(deck_services, "check_profile_deck_ownership", fake_check, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: make_context()

    response = TestClient(app).post(
        "/api/v1/profile/me/decks/ownership-check",
        json={"cards": [{"card_printing_id": str(uuid.uuid4()), "quantity": 1}]},
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "card_printing_not_available"
