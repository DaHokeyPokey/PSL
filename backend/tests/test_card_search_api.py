from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any, cast
from unittest.mock import ANY

import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole, UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards import services as card_services
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.cards.services import (
    CardSearchPage,
    CardSearchResult,
    SelectedSetBrowseNotFoundError,
    SetSearchPage,
    search_cards,
    search_selected_set_cards,
)
from app.modules.seasons.models import (
    Season,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.users.models import User, UserStatus
from tests.support.real_world import (
    CARD_NAMES,
    CURLY_APOSTROPHE,
    NO_BREAK_SPACE,
    TYPED_CARD_NAMES,
)
from tests.test_profile_services import _pool_card, _season_progress_world, _store_rows


class FakeDb:
    pass


class FakeScalarResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values

    def first(self) -> object | None:
        return self._values[0] if self._values else None


class FakeExecuteResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values

    def scalar_one(self) -> object:
        return self._values[0]

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self._values)


class FakeSearchSession:
    def __init__(self, values: list[object]) -> None:
        self.values = values
        self.statements: list[object] = []

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.statements.append(statement)
        if len(self.statements) > 1:
            return FakeExecuteResult([len(self.values)])
        return FakeExecuteResult(self.values)


class FakeSequenceSearchSession:
    def __init__(self, execute_results: list[list[object]]) -> None:
        self.execute_results = execute_results
        self.statements: list[object] = []

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.statements.append(statement)
        return FakeExecuteResult(self.execute_results.pop(0))


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    yield
    app.dependency_overrides.clear()


def _verified_context(
    *,
    roles: tuple[GlobalRole, ...] = (),
    user: User | None = None,
) -> AuthenticatedSessionContext:
    context_user = user or User(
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
        user_id=context_user.id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 7, 12, 0, tzinfo=UTC),
    )
    return AuthenticatedSessionContext(user=context_user, global_roles=roles, session=session)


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
        "group_code": "grp",
        "group_name": "Test Group",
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


def _season(set_id: uuid.UUID, creator_id: uuid.UUID, **overrides: object) -> Season:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "name": "Season One",
        "status": SeasonStatus.DRAFT,
        "created_by_user_id": creator_id,
        "selected_set_id": set_id,
        "season_start_date": date(2026, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "business_timezone": "America/New_York",
        "season_end_date": date(2026, 8, 31),
        "playoff_start_date": date(2026, 9, 7),
        "playoff_end_date": date(2026, 9, 14),
        "playoff_slots": 4,
        "participant_limit": 8,
        "deck_minimum_size": 40,
        "max_copies_per_card": None,
    }
    values.update(overrides)
    return Season(**values)


def _participant(*, season_id: uuid.UUID, user_id: uuid.UUID) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )


def test_card_search_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"q": "test"})

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
            "request_id": ANY,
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
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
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
            "filters": card_services.CardSearchFilters(),
            "order": card_services.CardSearchOrder.NAME_ASC,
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
                    "icon_svg_uri": "https://svgs.scryfall.io/sets/tst.svg",
                    "group_code": "grp",
                    "group_name": "Test Group",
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
        "pagination": {"limit": 10, "offset": 0, "has_more": False, "total_count": 1},
    }
    assert "scryfall_id" not in response.text
    assert "legalities" not in response.text
    assert "is_allowed_for_beta" not in response.text


def test_card_search_passes_normalized_filters(monkeypatch: pytest.MonkeyPatch) -> None:
    set_record = _set_record()
    card_record = _card_record(set_record.id)
    calls: list[dict[str, object]] = []

    async def fake_search_cards(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append({"args": args, **kwargs})
        return CardSearchPage(
            results=[CardSearchResult(card=card_record, set_record=set_record)],
            limit=10,
            offset=5,
            has_more=False,
        )

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get(
        "/api/v1/cards/search",
        params={
            "q": " Test Card ",
            "set": " Test Set ",
            "colors": " g, c, W ",
            "rarity": " Rare ",
            "mana_value": "2",
            "limit": "10",
            "offset": "5",
        },
    )

    assert response.status_code == 200
    assert calls[0]["query"] == "Test Card"
    filters = calls[0].get("filters")
    assert filters is not None
    assert getattr(filters, "set_query") == "Test Set"
    assert getattr(filters, "colors") == ("G", "C", "W")
    assert getattr(filters, "rarities") == ("rare",)
    assert getattr(filters, "mana_values") == (Decimal("2"),)
    assert getattr(filters, "mana_value_min") is None
    assert calls[0]["order"] == card_services.CardSearchOrder.NAME_ASC


def test_card_search_passes_sort_order(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, object]] = []

    async def fake_search_cards(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append({"args": args, **kwargs})
        return CardSearchPage(results=[], limit=25, offset=0, has_more=False, total_count=0)

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"order": "mana_desc"})

    assert response.status_code == 200
    assert calls[0]["order"] == card_services.CardSearchOrder.MANA_DESC


def test_card_search_passes_multi_select_filters(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, object]] = []

    async def fake_search_cards(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append({"args": args, **kwargs})
        return CardSearchPage(results=[], limit=25, offset=0, has_more=False)

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get(
        "/api/v1/cards/search",
        params={
            "sets": " FDN, m11, fdn ",
            "colors": " g, c, W ",
            "rarity": " Rare, mythic, rare ",
            "mana_value": "0,2,10+",
        },
    )

    assert response.status_code == 200
    assert calls[0]["query"] is None
    filters = calls[0].get("filters")
    assert filters is not None
    assert getattr(filters, "set_codes") == ("fdn", "m11")
    assert getattr(filters, "colors") == ("G", "C", "W")
    assert getattr(filters, "rarities") == ("rare", "mythic")
    assert getattr(filters, "mana_values") == (Decimal("0"), Decimal("2"))
    assert getattr(filters, "mana_value_min") == Decimal("10")


def test_card_search_allows_500_card_page_size(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, object]] = []

    async def fake_search_cards(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append({"args": args, **kwargs})
        return CardSearchPage(results=[], limit=500, offset=0, has_more=False, total_count=832)

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"limit": "500", "offset": "0"})

    assert response.status_code == 200
    assert calls[0]["limit"] == 500
    assert response.json()["pagination"] == {
        "limit": 500,
        "offset": 0,
        "has_more": False,
        "total_count": 832,
    }


def test_card_search_rejects_page_size_over_500(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_search_cards(*_args: object, **_kwargs: object) -> CardSearchPage:
        pytest.fail("Search service should not run for a page size over 500.")

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"limit": "501", "offset": "0"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_card_search_defaults_to_25_cards_per_page(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, object]] = []

    async def fake_search_cards(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append({"args": args, **kwargs})
        return CardSearchPage(results=[], limit=25, offset=0, has_more=False)

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"q": "bolt"})

    assert response.status_code == 200
    assert calls[0]["limit"] == 25


def test_card_search_allows_deep_result_offsets(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, object]] = []

    async def fake_search_cards(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append({"args": args, **kwargs})
        return CardSearchPage(results=[], limit=25, offset=77275, has_more=False, total_count=77300)

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"limit": "25", "offset": "77275"})

    assert response.status_code == 200
    assert calls[0]["offset"] == 77275
    assert response.json()["pagination"] == {
        "limit": 25,
        "offset": 77275,
        "has_more": False,
        "total_count": 77300,
    }


def test_card_search_allows_filter_only_requests(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    calls: list[dict[str, object]] = []

    async def fake_search_cards(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append({"args": args, **kwargs})
        return CardSearchPage(results=[], limit=25, offset=0, has_more=False)

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"set": "fdn"})

    assert response.status_code == 200
    assert calls[0]["query"] is None
    filters = calls[0].get("filters")
    assert filters is not None
    assert getattr(filters, "set_query") == "fdn"


def test_card_search_rejects_unsupported_color_filter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_search_cards(*_args: object, **_kwargs: object) -> CardSearchPage:
        pytest.fail("Search service should not run for unsupported color filters.")

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"q": "test", "colors": "Z"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


@pytest.mark.parametrize("mana_value", ["NaN", "nan", "sNaN", "Infinity", "-Infinity"])
def test_card_search_rejects_non_finite_mana_value(
    monkeypatch: pytest.MonkeyPatch,
    mana_value: str,
) -> None:
    async def fake_search_cards(*_args: object, **_kwargs: object) -> CardSearchPage:
        pytest.fail("Search service should not run for non-finite mana values.")

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"mana_value": mana_value})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"
    assert response.json()["error"]["message"] == "Request validation failed."


@pytest.mark.parametrize("mana_value", ["1e-20000", "0e300000"])
def test_card_search_bounds_the_exponent_of_an_in_range_mana_value(
    monkeypatch: pytest.MonkeyPatch,
    mana_value: str,
) -> None:
    # asyncpg's binary numeric encoder cannot encode these exponents, so they answered 500 (#644).
    calls: list[dict[str, object]] = []

    async def fake_search_cards(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append({"args": args, **kwargs})
        return CardSearchPage(results=[], limit=25, offset=0, has_more=False)

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"mana_value": mana_value})

    assert response.status_code == 200
    filters = calls[0].get("filters")
    assert filters is not None
    mana_values = getattr(filters, "mana_values")
    assert mana_values == (Decimal("0"),)
    # Both ends: 0e300000 equals 0 but its exponent is just as unencodable.
    assert all(-2 <= int(value.as_tuple().exponent) <= 0 for value in mana_values)


@pytest.mark.parametrize(
    ("path", "param"),
    [
        ("/api/v1/cards/search", "q"),
        ("/api/v1/cards/search", "set"),
        ("/api/v1/cards/search", "sets"),
        ("/api/v1/cards/search", "rarity"),
        ("/api/v1/cards/sets/search", "q"),
        (f"/api/v1/seasons/{uuid.UUID(int=635)}/selected-set/cards", "q"),
    ],
    ids=["q", "set", "sets", "rarity", "set-search-q", "selected-set-q"],
)
def test_a_nul_in_a_search_parameter_is_refused_before_the_search_runs(
    monkeypatch: pytest.MonkeyPatch, path: str, param: str
) -> None:
    # PostgreSQL refuses NUL in text, so these searches answered 500 (#635).
    calls: list[str] = []

    async def fake_card_search(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append("cards")
        return CardSearchPage(results=[], limit=25, offset=0, has_more=False)

    async def fake_set_search(*args: object, **kwargs: object) -> SetSearchPage:
        calls.append("sets")
        return SetSearchPage(results=[], limit=25, offset=0, has_more=False)

    monkeypatch.setattr(card_services, "search_cards", fake_card_search)
    monkeypatch.setattr(card_services, "search_selected_set_cards", fake_card_search)
    monkeypatch.setattr(card_services, "search_sets", fake_set_search)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()

    response = TestClient(app).get(
        path, params={param: "Hel\x00per"}, headers={"x-request-id": "req-635"}
    )

    assert response.status_code == 422
    assert response.json() == {
        "error": {
            "code": "invalid_text_nul",
            "message": "Text can't contain a NUL character.",
            "request_id": "req-635",
        }
    }
    assert calls == []


def test_card_search_service_treats_colorless_as_empty_color_array() -> None:
    db = FakeSearchSession(values=[])

    asyncio.run(
        search_cards(
            db,
            query=None,
            filters=card_services.CardSearchFilters(colors=("C",)),
            limit=25,
            offset=0,
        )
    )

    color_clause = list(cast(Any, db.statements[0]).whereclause.get_children())[2]
    assert str(color_clause.left) == "card_printings.colors"
    assert getattr(color_clause.right, "value", None) == []


def test_card_search_service_unions_colorless_with_colored_filters() -> None:
    db = FakeSearchSession(values=[])

    asyncio.run(
        search_cards(
            db,
            query=None,
            filters=card_services.CardSearchFilters(colors=("C", "G")),
            limit=25,
            offset=0,
        )
    )

    color_group = list(cast(Any, db.statements[0]).whereclause.get_children())[2]
    color_or = list(color_group.get_children())[0]
    color_clauses = list(color_or.clauses)

    assert len(color_clauses) == 2
    assert str(color_clauses[0].left) == "card_printings.colors"
    assert getattr(color_clauses[0].right, "value", None) == []
    assert str(color_clauses[1].left) == "card_printings.colors"
    assert getattr(color_clauses[1].right, "value", None) == ["G"]
    assert getattr(color_clauses[1].operator, "opstring", None) == "@>"


def test_card_search_allows_blank_query_for_a_to_z_browse(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    calls: list[dict[str, object]] = []

    async def fake_search_cards(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append({"args": args, **kwargs})
        return CardSearchPage(results=[], limit=25, offset=0, has_more=False)

    monkeypatch.setattr(card_services, "search_cards", fake_search_cards)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/cards/search", params={"q": "   "})

    assert response.status_code == 200
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["query"] is None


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
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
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
                "group_code": "grp",
                "group_name": "Test Group",
            }
        ],
        "pagination": {"limit": 25, "offset": 0, "has_more": False},
    }
    assert "scryfall_id" not in response.text
    assert "search_uri" not in response.text


def test_set_search_allows_recent_first_listing(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    set_record = _set_record()
    calls: list[dict[str, object]] = []

    async def fake_search_sets(*args: object, **kwargs: object) -> SetSearchPage:
        calls.append({"args": args, **kwargs})
        return SetSearchPage(
            results=[set_record],
            limit=100,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(card_services, "search_sets", fake_search_sets)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.get("/api/v1/cards/sets/search", params={"limit": "100"})

    assert response.status_code == 200
    assert calls == [{"args": (fake_db,), "query": None, "limit": 100, "offset": 0}]
    assert response.json()["items"][0]["code"] == "tst"


def test_selected_set_card_search_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{uuid.uuid4()}/selected-set/cards")

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
            "request_id": ANY,
        }
    }


def test_selected_set_card_search_returns_member_visible_safe_data(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _verified_context()
    set_record = _set_record(code="fdn", name="Foundations")
    season = _season(set_record.id, actor.user.id)
    card_record = _card_record(set_record.id, name="Helpful Hunter", search_name="helpful hunter")
    calls: list[dict[str, object]] = []

    async def fake_search_selected_set_cards(*args: object, **kwargs: object) -> CardSearchPage:
        calls.append({"args": args, **kwargs})
        return CardSearchPage(
            results=[CardSearchResult(card=card_record, set_record=set_record)],
            limit=10,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(
        card_services,
        "search_selected_set_cards",
        fake_search_selected_set_cards,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: actor
    client = TestClient(app)

    response = client.get(
        f"/api/v1/seasons/{season.id}/selected-set/cards",
        params={"q": " Helpful ", "limit": "10", "offset": "0"},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.user.id,
            "actor_global_roles": (),
            "query": "Helpful",
            "limit": 10,
            "offset": 0,
        }
    ]
    assert response.json()["items"][0]["name"] == "Helpful Hunter"
    assert response.json()["items"][0]["set"] == {
        "id": str(set_record.id),
        "code": "fdn",
        "name": "Foundations",
        "released_at": "2026-05-24",
        "icon_svg_uri": "https://svgs.scryfall.io/sets/tst.svg",
        "group_code": "grp",
        "group_name": "Test Group",
    }
    assert "scryfall_id" not in response.text
    assert "legalities" not in response.text
    assert "is_allowed_for_beta" not in response.text


def test_selected_set_card_search_treats_non_member_as_not_found() -> None:
    actor = _verified_context()
    set_record = _set_record()
    season = _season(set_record.id, actor.user.id)
    db = FakeSequenceSearchSession(execute_results=[[season], []])

    with pytest.raises(SelectedSetBrowseNotFoundError):
        asyncio.run(
            search_selected_set_cards(
                db,
                season_id=season.id,
                actor_user_id=actor.user.id,
                actor_global_roles=(),
                query=None,
                limit=25,
                offset=0,
            )
        )


def test_selected_set_card_search_allows_admin_without_membership() -> None:
    actor = _verified_context(roles=(GlobalRole.ADMIN,))
    set_record = _set_record()
    season = _season(set_record.id, actor.user.id)
    card_record = _card_record(set_record.id)
    db = FakeSequenceSearchSession(execute_results=[[season], [(card_record, set_record)]])

    page = asyncio.run(
        search_selected_set_cards(
            db,
            season_id=season.id,
            actor_user_id=actor.user.id,
            actor_global_roles=(GlobalRole.ADMIN,),
            query="Test",
            limit=25,
            offset=0,
        )
    )

    assert page.results == [CardSearchResult(card=card_record, set_record=set_record)]
    assert page.has_more is False
    assert len(db.statements) == 2


def test_selected_set_card_search_trims_limit_plus_one_for_has_more() -> None:
    actor = _verified_context()
    set_record = _set_record()
    season = _season(set_record.id, actor.user.id)
    participant = _participant(season_id=season.id, user_id=actor.user.id)
    card_one = _card_record(set_record.id, name="Alpha Card", search_name="alpha card")
    card_two = _card_record(set_record.id, name="Beta Card", search_name="beta card")
    db = FakeSequenceSearchSession(
        execute_results=[
            [season],
            [participant],
            [(card_one, set_record), (card_two, set_record)],
        ]
    )

    page = asyncio.run(
        search_selected_set_cards(
            db,
            season_id=season.id,
            actor_user_id=actor.user.id,
            actor_global_roles=(),
            query=None,
            limit=1,
            offset=5,
        )
    )

    assert page.results == [CardSearchResult(card=card_one, set_record=set_record)]
    assert page.limit == 1
    assert page.offset == 5
    assert page.has_more is True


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
    assert len(db.statements) == 2


def test_search_cards_returns_total_count() -> None:
    set_record = _set_record()
    card_one = _card_record(set_record.id, name="Alpha Card", search_name="alpha card")
    card_two = _card_record(set_record.id, name="Beta Card", search_name="beta card")
    db = FakeSequenceSearchSession(
        execute_results=[
            [(card_one, set_record), (card_two, set_record)],
            [332],
        ]
    )

    page = asyncio.run(search_cards(db, query="card", limit=1, offset=5))

    assert page.results == [CardSearchResult(card=card_one, set_record=set_record)]
    assert page.total_count == 332
    assert len(db.statements) == 2


def test_search_cards_applies_requested_order() -> None:
    db = FakeSearchSession(values=[])

    asyncio.run(
        search_cards(
            db,
            query=None,
            limit=25,
            offset=0,
            order=card_services.CardSearchOrder.MANA_DESC,
        )
    )

    statement_text = str(db.statements[0])
    assert "card_printings.cmc DESC" in statement_text
    assert 'card_printings.name COLLATE "C" ASC' in statement_text


def test_search_cards_orders_names_by_display_name() -> None:
    db = FakeSearchSession(values=[])

    asyncio.run(
        search_cards(
            db,
            query=None,
            limit=25,
            offset=0,
            order=card_services.CardSearchOrder.NAME_ASC,
        )
    )

    statement_text = str(db.statements[0])
    assert 'card_printings.name COLLATE "C" ASC' in statement_text
    assert "card_printings.search_name ASC" not in statement_text


def test_search_cards_orders_display_names_with_vault_like_spacing() -> None:
    db = FakeSearchSession(values=[])

    asyncio.run(
        search_cards(
            db,
            query=None,
            limit=25,
            offset=0,
            order=card_services.CardSearchOrder.NAME_ASC,
        )
    )

    statement_text = str(db.statements[0])
    assert 'card_printings.name COLLATE "C" ASC' in statement_text


def test_search_cards_orders_collector_numbers_by_numeric_prefix() -> None:
    ascending_db = FakeSearchSession(values=[])
    descending_db = FakeSearchSession(values=[])

    asyncio.run(
        search_cards(
            ascending_db,
            query=None,
            limit=25,
            offset=0,
            order=card_services.CardSearchOrder.COLLECTOR_NUMBER_ASC,
        )
    )
    asyncio.run(
        search_cards(
            descending_db,
            query=None,
            limit=25,
            offset=0,
            order=card_services.CardSearchOrder.COLLECTOR_NUMBER_DESC,
        )
    )

    ascending_statement_text = str(ascending_db.statements[0])
    descending_statement_text = str(descending_db.statements[0])
    assert "regexp_replace(card_printings.collector_number" in ascending_statement_text
    assert "AS INTEGER) ASC" in ascending_statement_text
    assert "regexp_replace(card_printings.collector_number" in descending_statement_text
    assert "AS INTEGER) DESC" in descending_statement_text


def _order_by(statement: object) -> str:
    return str(statement).split("ORDER BY ", 1)[1].split("\n LIMIT", 1)[0]


# A fake session can't show PostgreSQL's order for tied rows, so these read the SQL: each paged
# list ends its sort on a unique key, or a tied row can show on two pages and another on none.
@pytest.mark.parametrize("order", list(card_services.CardSearchOrder))
def test_search_cards_breaks_every_sort_tie_on_the_printing_id(
    order: card_services.CardSearchOrder,
) -> None:
    db = FakeSearchSession(values=[])

    asyncio.run(search_cards(db, query=None, limit=25, offset=0, order=order))

    assert _order_by(db.statements[0]).endswith(", card_printings.id ASC")


def test_selected_set_card_search_orders_collector_numbers_numerically_then_by_id() -> None:
    actor = _verified_context()
    set_record = _set_record()
    season = _season(set_record.id, actor.user.id)
    db = FakeSequenceSearchSession(execute_results=[[season], []])

    asyncio.run(
        search_selected_set_cards(
            db,
            season_id=season.id,
            actor_user_id=actor.user.id,
            actor_global_roles=(GlobalRole.ADMIN,),
            query=None,
            limit=25,
            offset=0,
        )
    )

    # 1, 2, 10 by the number's digits, not 1, 10, 2 as text.
    order_by = _order_by(db.statements[1])
    assert order_by.startswith("CAST(nullif(regexp_replace(card_printings.collector_number")
    assert order_by.endswith(
        "AS INTEGER) ASC NULLS LAST, card_printings.collector_number ASC, card_printings.id ASC"
    )


def test_search_sets_breaks_ties_on_the_set_id() -> None:
    db = FakeSearchSession(values=[])

    asyncio.run(card_services.search_sets(db, query=None, limit=25, offset=0))

    assert _order_by(db.statements[0]) == (
        "scryfall_sets.released_at DESC NULLS LAST, scryfall_sets.name ASC, scryfall_sets.id ASC"
    )


@pytest.mark.parametrize(
    ("typed", "name"),
    [
        pytest.param(
            typed,
            name,
            marks=pytest.mark.xfail(
                strict=True,
                reason="#925: a curly apostrophe or a no-break space in a card name finds no card",
            )
            if CURLY_APOSTROPHE in typed or NO_BREAK_SPACE in typed
            else [],
        )
        for typed, name in TYPED_CARD_NAMES
    ],
)
def test_a_card_name_as_a_player_types_it_finds_the_card(typed: str, name: str) -> None:
    world = _season_progress_world()
    cards = {card: _pool_card(world.main_set, card, f"8{n}") for n, card in enumerate(CARD_NAMES)}
    _store_rows(world, *cards.values())
    # PostgreSQL's byte-order "C" collation, which the name sort asks for.
    raw = world.db.session.connection().connection.driver_connection
    raw.create_collation("C", lambda left, right: (left > right) - (left < right))

    page = asyncio.run(search_cards(world.db, query=typed, limit=25, offset=0))

    found = {result.card.id for result in page.results}
    assert [card for card, printing in cards.items() if printing.id in found] == [name]


def test_search_cards_query_filters_card_name_only_not_set_metadata() -> None:
    db = FakeSearchSession(values=[])

    asyncio.run(search_cards(db, query="Avatar", limit=25, offset=0))

    statement_text = str(cast(Any, db.statements[0]).whereclause)
    assert "card_printings.search_name" in statement_text
    assert "card_printings.collector_number" not in statement_text
    assert "scryfall_sets.code" not in statement_text
    assert "scryfall_sets.name" not in statement_text


# The card pop-up is in-page again (#523): the read-only card endpoint the card window loaded is gone.
def test_the_card_detail_endpoint_is_gone() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.get(f"/api/v1/cards/{uuid.uuid4()}")

    assert response.status_code == 404
    assert "/api/v1/cards/{printing_id}" not in app.openapi()["paths"]
