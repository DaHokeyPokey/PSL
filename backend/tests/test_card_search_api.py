from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards import services as card_services
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.cards.services import CardSearchPage, CardSearchResult, SetSearchPage, search_cards
from app.modules.users.models import User, UserStatus


class FakeDb:
    pass


class FakeScalarResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values


class FakeExecuteResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self._values)


class FakeSearchSession:
    def __init__(self, values: list[object]) -> None:
        self.values = values
        self.statements: list[object] = []

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.statements.append(statement)
        return FakeExecuteResult(self.values)


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    yield
    app.dependency_overrides.clear()


def _verified_context() -> AuthenticatedSessionContext:
    user = User(
        id=uuid.uuid4(),
        email="player@example.com",
        username="player",
        display_name="Player",
        password_hash="$argon2id$hash",
        status=UserStatus.ACTIVE,
        email_verified_at=datetime(2026, 5, 24, 12, 0, tzinfo=UTC),
    )
    session = UserSession(
        id=uuid.uuid4(),
        user_id=user.id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 7, 12, 0, tzinfo=UTC),
    )
    return AuthenticatedSessionContext(user=user, global_roles=(), session=session)


def _set_record(**overrides: object) -> ScryfallSet:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "scryfall_id": uuid.uuid4(),
        "code": "tst",
        "name": "Test Set",
        "set_type": "expansion",
        "released_at": date(2026, 5, 24),
        "card_count": 280,
        "digital": False,
        "icon_svg_uri": "https://svgs.scryfall.io/sets/tst.svg",
        "scryfall_uri": "https://scryfall.com/sets/tst",
        "search_uri": "https://api.scryfall.com/cards/search?order=set&q=e%3Atst",
        "is_allowed_for_beta": True,
    }
    values.update(overrides)
    return ScryfallSet(**values)


def _card_record(set_id: uuid.UUID, **overrides: object) -> CardPrinting:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "scryfall_id": uuid.uuid4(),
        "oracle_id": uuid.uuid4(),
        "set_id": set_id,
        "name": "Test Card",
        "search_name": "test card",
        "lang": "en",
        "collector_number": "42",
        "rarity": "rare",
        "mana_cost": "{1}{G}",
        "cmc": Decimal("2"),
        "type_line": "Creature - Test",
        "oracle_text": "A safe test card.",
        "power": "2",
        "toughness": "2",
        "colors": ["G"],
        "color_identity": ["G"],
        "keywords": ["Reach"],
        "layout": "normal",
        "image_uris": {"normal": "https://cards.scryfall.io/normal/test.jpg"},
        "legalities": {"standard": "legal"},
        "games": ["paper"],
        "finishes": ["nonfoil", "foil"],
        "digital": False,
        "oversized": False,
        "promo": False,
        "is_allowed_for_beta": True,
    }
    values.update(overrides)
    return CardPrinting(**values)


def test_card_search_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"q": "test"})

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
        }
    }


def test_card_search_returns_safe_card_data(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    set_record = _set_record()
    card_record = _card_record(set_record.id)
    calls: list[dict[str, object]] = []

    async def fake_search_cards(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append({"args": args, **kwargs})
        return CardSearchPage(
            results=[CardSearchResult(card=card_record, set_record=set_record)],
            limit=10,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = _verified_context
    client = TestClient(app)

    response = client.get(
        "/api/v1/cards/search",
        params={"q": " Test Card ", "limit": "10", "offset": "0"},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "query": "Test Card",
            "limit": 10,
            "offset": 0,
        }
    ]
    assert response.json() == {
        "items": [
            {
                "id": str(card_record.id),
                "name": "Test Card",
                "set": {
                    "id": str(set_record.id),
                    "code": "tst",
                    "name": "Test Set",
                    "released_at": "2026-05-24",
                },
                "collector_number": "42",
                "rarity": "rare",
                "mana_cost": "{1}{G}",
                "cmc": "2",
                "type_line": "Creature - Test",
                "oracle_text": "A safe test card.",
                "power": "2",
                "toughness": "2",
                "colors": ["G"],
                "color_identity": ["G"],
                "keywords": ["Reach"],
                "layout": "normal",
                "image_uris": {"normal": "https://cards.scryfall.io/normal/test.jpg"},
                "finishes": ["nonfoil", "foil"],
            }
        ],
        "pagination": {"limit": 10, "offset": 0, "has_more": False},
    }
    assert "scryfall_id" not in response.text
    assert "legalities" not in response.text
    assert "is_allowed_for_beta" not in response.text


def test_card_search_rejects_blank_query() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = _verified_context
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"q": "   "})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_set_search_returns_safe_set_data(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    set_record = _set_record()

    async def fake_search_sets(*args: object, **kwargs: object) -> SetSearchPage:
        assert args == (fake_db,)
        assert kwargs == {"query": "Test", "limit": 25, "offset": 0}
        return SetSearchPage(
            results=[set_record],
            limit=25,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(card_services, "search_sets", fake_search_sets)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = _verified_context
    client = TestClient(app)

    response = client.get("/api/v1/cards/sets/search", params={"q": "Test"})

    assert response.status_code == 200
    assert response.json() == {
        "items": [
            {
                "id": str(set_record.id),
                "code": "tst",
                "name": "Test Set",
                "set_type": "expansion",
                "released_at": "2026-05-24",
                "card_count": 280,
                "icon_svg_uri": "https://svgs.scryfall.io/sets/tst.svg",
            }
        ],
        "pagination": {"limit": 25, "offset": 0, "has_more": False},
    }
    assert "scryfall_id" not in response.text
    assert "search_uri" not in response.text


def test_search_cards_trims_limit_plus_one_for_has_more() -> None:
    set_record = _set_record()
    card_one = _card_record(set_record.id, name="Alpha Card", search_name="alpha card")
    card_two = _card_record(set_record.id, name="Beta Card", search_name="beta card")
    db = FakeSearchSession(values=[(card_one, set_record), (card_two, set_record)])

    page = asyncio.run(search_cards(db, query="card", limit=1, offset=5))

    assert page.results == [CardSearchResult(card=card_one, set_record=set_record)]
    assert page.limit == 1
    assert page.offset == 5
    assert page.has_more is True
    assert len(db.statements) == 1
