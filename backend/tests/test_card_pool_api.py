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
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole, UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.leagues.models import (
    League,
    LeagueMembership,
    LeagueMembershipRole,
    LeagueMembershipStatus,
    LeagueStatus,
    LeagueVisibility,
    WeekDay,
)
from app.modules.users.models import User, UserStatus
from app.modules.vault import services as card_pool_services
from app.modules.vault.models import LeagueCardPoolEntry
from app.modules.vault.services import (
    CardPoolEntryResult,
    CardPoolNotFoundError,
    CardPoolPage,
    CardPoolValidationError,
    list_card_pool,
    update_card_pool_entry,
)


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

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self._values)


class FakeCardPoolSession:
    def __init__(self, execute_results: list[list[object]]) -> None:
        self.execute_results = execute_results
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        del statement
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    yield
    app.dependency_overrides.clear()


def _user(**overrides: object) -> User:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "email": "player@example.com",
        "username": "player",
        "display_name": "Player",
        "password_hash": "$argon2id$hash",
        "status": UserStatus.ACTIVE,
        "email_verified_at": datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    }
    values.update(overrides)
    return User(**values)


def _verified_context(
    *,
    roles: tuple[GlobalRole, ...] = (),
    user: User | None = None,
) -> AuthenticatedSessionContext:
    context_user = user or _user()
    session = UserSession(
        id=uuid.uuid4(),
        user_id=context_user.id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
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


def _league(set_id: uuid.UUID, creator_id: uuid.UUID, **overrides: object) -> League:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "name": "Friday Night Sealed",
        "description": "A private description for members.",
        "status": LeagueStatus.DRAFT,
        "visibility": LeagueVisibility.PUBLIC,
        "created_by_user_id": creator_id,
        "selected_set_id": set_id,
        "season_start_date": date(2026, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "season_end_date": date(2026, 8, 31),
        "playoff_start_date": date(2026, 9, 7),
        "playoff_end_date": date(2026, 9, 14),
        "playoff_slots": 4,
        "league_size_limit": 8,
        "deck_minimum_size": 40,
        "max_copies_per_card": None,
    }
    values.update(overrides)
    return League(**values)


def _membership(*, league_id: uuid.UUID, user_id: uuid.UUID) -> LeagueMembership:
    return LeagueMembership(
        id=uuid.uuid4(),
        league_id=league_id,
        user_id=user_id,
        role=LeagueMembershipRole.MEMBER,
        status=LeagueMembershipStatus.ACTIVE,
    )


def _pool_entry(
    *,
    league_id: uuid.UUID,
    user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    finish: CardFinish = CardFinish.NONFOIL,
    quantity: int = 2,
) -> LeagueCardPoolEntry:
    return LeagueCardPoolEntry(
        id=uuid.uuid4(),
        league_id=league_id,
        user_id=user_id,
        card_printing_id=card_printing_id,
        finish=finish or CardFinish.NONFOIL,
        quantity=quantity,
        created_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )


def test_update_card_pool_entry_route_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.put(
        f"/api/v1/leagues/{uuid.uuid4()}/card-pool/entries",
        json={
            "card_printing_id": str(uuid.uuid4()),
            "finish": "nonfoil",
            "quantity": 2,
        },
    )

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
        }
    }


def test_update_card_pool_entry_route_uses_current_user_and_returns_safe_entry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user()
    set_record = _set_record()
    league = _league(set_record.id, actor.id)
    card = _card_record(set_record.id)
    entry = _pool_entry(
        league_id=league.id,
        user_id=actor.id,
        card_printing_id=card.id,
        finish=CardFinish.FOIL,
        quantity=3,
    )
    calls: list[dict[str, object]] = []

    async def fake_update_card_pool_entry(*args: object, **kwargs: object) -> CardPoolEntryResult:
        calls.append({"args": args, **kwargs})
        return CardPoolEntryResult(entry=entry, card=card, set_record=set_record)

    monkeypatch.setattr(
        card_pool_services,
        "update_card_pool_entry",
        fake_update_card_pool_entry,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.put(
        f"/api/v1/leagues/{league.id}/card-pool/entries",
        json={
            "card_printing_id": str(card.id),
            "finish": "foil",
            "quantity": 3,
        },
        headers={"X-Request-ID": "pool-request-1"},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "league_id": league.id,
            "actor_user_id": actor.id,
            "card_printing_id": card.id,
            "finish": CardFinish.FOIL,
            "quantity": 3,
            "request_id": "pool-request-1",
        }
    ]
    assert response.json() == {
        "entry": {
            "id": str(entry.id),
            "league_id": str(league.id),
            "owner_user_id": str(actor.id),
            "card": {
                "id": str(card.id),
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
                "image_uris": {"normal": "https://cards.scryfall.io/normal/test.jpg"},
            },
            "finish": "foil",
            "quantity": 3,
            "updated_at": "2026-05-25T12:00:00Z",
        }
    }
    assert "email" not in response.text
    assert "scryfall_id" not in response.text
    assert "legalities" not in response.text


def test_list_card_pool_route_returns_member_visible_safe_data(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="viewer")
    owner = _user(username="owner", email="owner@example.com")
    set_record = _set_record()
    league = _league(set_record.id, actor.id)
    card = _card_record(set_record.id)
    entry = _pool_entry(
        league_id=league.id,
        user_id=owner.id,
        card_printing_id=card.id,
        quantity=4,
    )

    async def fake_list_card_pool(*args: object, **kwargs: object) -> CardPoolPage:
        assert args == (fake_db,)
        assert kwargs == {
            "league_id": league.id,
            "owner_user_id": owner.id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "limit": 25,
            "offset": 0,
        }
        return CardPoolPage(
            league=league,
            owner=owner,
            results=[CardPoolEntryResult(entry=entry, card=card, set_record=set_record)],
            limit=25,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(card_pool_services, "list_card_pool", fake_list_card_pool)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.get(f"/api/v1/leagues/{league.id}/card-pools/{owner.id}")

    assert response.status_code == 200
    assert response.json()["pool"]["owner"] == {
        "id": str(owner.id),
        "username": "owner",
        "display_name": "Player",
    }
    assert response.json()["pool"]["items"][0]["quantity"] == 4
    assert response.json()["pool"]["pagination"] == {
        "limit": 25,
        "offset": 0,
        "has_more": False,
    }
    assert "owner@example.com" not in response.text
    assert "password" not in response.text
    assert "scryfall_id" not in response.text


def test_update_card_pool_entry_creates_entry_for_owner_and_audits() -> None:
    actor = _user()
    set_record = _set_record()
    league = _league(set_record.id, actor.id)
    membership = _membership(league_id=league.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(
        execute_results=[
            [league],
            [membership],
            [(card, set_record)],
            [],
        ]
    )

    result = asyncio.run(
        update_card_pool_entry(
            db,
            league_id=league.id,
            actor_user_id=actor.id,
            card_printing_id=card.id,
            finish=CardFinish.FOIL,
            quantity=5,
            request_id="request-123",
        )
    )

    created_entries = [item for item in db.added if isinstance(item, LeagueCardPoolEntry)]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.entry is created_entries[0]
    assert result.card is card
    assert result.set_record is set_record
    assert created_entries[0].league_id == league.id
    assert created_entries[0].user_id == actor.id
    assert created_entries[0].card_printing_id == card.id
    assert created_entries[0].finish is CardFinish.FOIL
    assert created_entries[0].quantity == 5
    assert audit_logs[0].action == "card_pool.update_quantity"
    assert audit_logs[0].outcome is AuditOutcome.SUCCEEDED
    assert audit_logs[0].league_id == league.id
    assert audit_logs[0].request_id == "request-123"
    assert audit_logs[0].metadata_json == {
        "owner_user_id": str(actor.id),
        "card_printing_id": str(card.id),
        "finish": "foil",
        "quantity": 5,
    }
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_update_card_pool_entry_rejects_non_member_even_if_admin() -> None:
    actor = _user()
    set_record = _set_record()
    league = _league(set_record.id, actor.id)
    db = FakeCardPoolSession(execute_results=[[league], []])

    with pytest.raises(CardPoolNotFoundError):
        asyncio.run(
            update_card_pool_entry(
                db,
                league_id=league.id,
                actor_user_id=actor.id,
                card_printing_id=uuid.uuid4(),
                finish=CardFinish.NONFOIL,
                quantity=1,
            )
        )

    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_update_card_pool_entry_rejects_card_outside_selected_set() -> None:
    actor = _user()
    selected_set = _set_record()
    other_set = _set_record(code="oth", name="Other Set")
    league = _league(selected_set.id, actor.id)
    membership = _membership(league_id=league.id, user_id=actor.id)
    other_card = _card_record(other_set.id)
    db = FakeCardPoolSession(
        execute_results=[
            [league],
            [membership],
            [(other_card, other_set)],
        ]
    )

    with pytest.raises(CardPoolValidationError) as exc_info:
        asyncio.run(
            update_card_pool_entry(
                db,
                league_id=league.id,
                actor_user_id=actor.id,
                card_printing_id=other_card.id,
                finish=CardFinish.NONFOIL,
                quantity=1,
            )
        )

    assert exc_info.value.code == "card_not_in_selected_set"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_update_card_pool_entry_rejects_unavailable_finish() -> None:
    actor = _user()
    set_record = _set_record()
    league = _league(set_record.id, actor.id)
    membership = _membership(league_id=league.id, user_id=actor.id)
    card = _card_record(set_record.id, finishes=["nonfoil"])
    db = FakeCardPoolSession(
        execute_results=[
            [league],
            [membership],
            [(card, set_record)],
        ]
    )

    with pytest.raises(CardPoolValidationError) as exc_info:
        asyncio.run(
            update_card_pool_entry(
                db,
                league_id=league.id,
                actor_user_id=actor.id,
                card_printing_id=card.id,
                finish=CardFinish.FOIL,
                quantity=1,
            )
        )

    assert exc_info.value.code == "finish_not_available"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_list_card_pool_requires_member_or_admin_viewer() -> None:
    actor = _user()
    owner = _user(username="owner")
    set_record = _set_record()
    league = _league(set_record.id, actor.id)
    db = FakeCardPoolSession(execute_results=[[league], []])

    with pytest.raises(CardPoolNotFoundError):
        asyncio.run(
            list_card_pool(
                db,
                league_id=league.id,
                owner_user_id=owner.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                limit=25,
                offset=0,
            )
        )
