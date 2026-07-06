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
from app.modules.seasons.models import (
    Season,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.users.models import User, UserStatus
from app.modules.vault import services as card_pool_services
from app.modules.vault.models import (
    ProfileVaultEntry,
    SeasonCardPoolEntry,
    SeasonCardPoolWeeklyIntakeEntry,
)
from app.modules.vault.services import (
    CardPoolEntryResult,
    CardPoolForbiddenError,
    CardPoolNotFoundError,
    CardPoolPage,
    CardPoolValidationError,
    WeeklyIntakeResult,
    list_card_pool,
    record_commissioner_weekly_adjustment,
    record_weekly_intake,
    update_card_pool_entry,
)
from tests.support.db_fakes import FakeExecuteResult


class FakeDb:
    pass


class FakeCardPoolSession:
    def __init__(self, execute_results: list[list[object]]) -> None:
        self.execute_results = execute_results
        self.added: list[object] = []
        self.executed_statements: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.executed_statements.append(statement)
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
    permissions: tuple[str, ...] = ("season_vault.read", "season_vault.write"),
    user: User | None = None,
) -> AuthenticatedSessionContext:
    context_user = user or _user()
    session = UserSession(
        id=uuid.uuid4(),
        user_id=context_user.id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
    )
    return AuthenticatedSessionContext(
        user=context_user,
        permissions=permissions,
        global_roles=roles,
        session=session,
    )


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


def _participant(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    role: SeasonParticipantRole = SeasonParticipantRole.MEMBER,
) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=role,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )


def _pool_entry(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    finish: CardFinish = CardFinish.NONFOIL,
    quantity: int = 2,
) -> SeasonCardPoolEntry:
    return SeasonCardPoolEntry(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        card_printing_id=card_printing_id,
        finish=finish,
        quantity=quantity,
        created_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )


def _profile_entry(
    *,
    user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    personal_quantity: int = 0,
    season_floor_quantity: int = 0,
) -> ProfileVaultEntry:
    return ProfileVaultEntry(
        id=uuid.uuid4(),
        user_id=user_id,
        card_printing_id=card_printing_id,
        personal_quantity=personal_quantity,
        season_floor_quantity=season_floor_quantity,
        created_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )


def test_update_card_pool_entry_route_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.put(
        f"/api/v1/seasons/{uuid.uuid4()}/card-pool/entries",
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
    season = _season(set_record.id, actor.id)
    card = _card_record(set_record.id)
    entry = _pool_entry(
        season_id=season.id,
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
        f"/api/v1/seasons/{season.id}/card-pool/entries",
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
            "season_id": season.id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "owner_user_id": None,
            "card_printing_id": card.id,
            "finish": CardFinish.FOIL,
            "quantity": 3,
            "request_id": "pool-request-1",
        }
    ]
    assert response.json()["entry"]["season_id"] == str(season.id)
    assert response.json()["entry"]["owner_user_id"] == str(actor.id)
    assert response.json()["entry"]["card"]["name"] == "Test Card"
    assert response.json()["entry"]["finish"] == "foil"
    assert response.json()["entry"]["quantity"] == 3
    assert "email" not in response.text
    assert "scryfall_id" not in response.text
    assert "legalities" not in response.text


def test_record_weekly_intake_route_uses_current_user_and_returns_safe_entry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    card = _card_record(set_record.id)
    entry = _pool_entry(
        season_id=season.id,
        user_id=actor.id,
        card_printing_id=card.id,
        finish=CardFinish.NONFOIL,
        quantity=3,
    )
    intake_entry = SeasonCardPoolWeeklyIntakeEntry(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        week_number=2,
        card_printing_id=card.id,
        finish=CardFinish.NONFOIL,
        quantity_delta=3,
        entry_type="player_add",
        created_by_user_id=actor.id,
        created_at=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
    )
    calls: list[dict[str, object]] = []

    async def fake_record_weekly_intake(*args: object, **kwargs: object) -> WeeklyIntakeResult:
        calls.append({"args": args, **kwargs})
        return WeeklyIntakeResult(
            intake_entry=intake_entry,
            pool_entry=entry,
            card=card,
            set_record=set_record,
        )

    monkeypatch.setattr(
        card_pool_services,
        "record_weekly_intake",
        fake_record_weekly_intake,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{season.id}/card-pool/weekly-intake",
        json={
            "week_number": 2,
            "card_printing_id": str(card.id),
            "finish": "nonfoil",
            "quantity_delta": 3,
        },
        headers={"X-Request-ID": "weekly-intake-1"},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "week_number": 2,
            "card_printing_id": card.id,
            "finish": CardFinish.NONFOIL,
            "quantity_delta": 3,
            "request_id": "weekly-intake-1",
        }
    ]
    assert response.json()["entry"]["season_id"] == str(season.id)
    assert response.json()["entry"]["owner_user_id"] == str(actor.id)
    assert response.json()["entry"]["quantity"] == 3
    assert response.json()["intake"]["week_number"] == 2
    assert response.json()["intake"]["quantity_delta"] == 3
    assert response.json()["intake"]["entry_type"] == "player_add"
    assert "email" not in response.text
    assert "scryfall_id" not in response.text


def test_commissioner_weekly_adjustment_route_targets_owner_after_week_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="commissioner")
    owner = _user(username="owner", email="owner@example.com")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    card = _card_record(set_record.id)
    entry = _pool_entry(
        season_id=season.id,
        user_id=owner.id,
        card_printing_id=card.id,
        quantity=5,
    )
    intake_entry = SeasonCardPoolWeeklyIntakeEntry(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=owner.id,
        week_number=1,
        card_printing_id=card.id,
        finish=CardFinish.NONFOIL,
        quantity_delta=3,
        entry_type="commissioner_adjustment",
        created_by_user_id=actor.id,
        created_at=datetime(2026, 6, 9, 12, 0, tzinfo=UTC),
    )
    calls: list[dict[str, object]] = []

    async def fake_record_adjustment(*args: object, **kwargs: object) -> WeeklyIntakeResult:
        calls.append({"args": args, **kwargs})
        return WeeklyIntakeResult(
            intake_entry=intake_entry,
            pool_entry=entry,
            card=card,
            set_record=set_record,
        )

    monkeypatch.setattr(
        card_pool_services,
        "record_commissioner_weekly_adjustment",
        fake_record_adjustment,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{season.id}/card-pool/weekly-adjustments",
        json={
            "owner_user_id": str(owner.id),
            "week_number": 1,
            "card_printing_id": str(card.id),
            "finish": "nonfoil",
            "quantity_delta": 3,
        },
        headers={"X-Request-ID": "weekly-adjustment-1"},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "owner_user_id": owner.id,
            "week_number": 1,
            "card_printing_id": card.id,
            "finish": CardFinish.NONFOIL,
            "quantity_delta": 3,
            "request_id": "weekly-adjustment-1",
        }
    ]
    assert response.json()["entry"]["owner_user_id"] == str(owner.id)
    assert response.json()["entry"]["quantity"] == 5
    assert response.json()["intake"]["entry_type"] == "commissioner_adjustment"
    assert "owner@example.com" not in response.text


def test_list_card_pool_route_returns_participant_visible_safe_data(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="viewer")
    owner = _user(username="owner", email="owner@example.com")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    card = _card_record(set_record.id)
    entry = _pool_entry(
        season_id=season.id,
        user_id=owner.id,
        card_printing_id=card.id,
        quantity=4,
    )

    async def fake_list_card_pool(*args: object, **kwargs: object) -> CardPoolPage:
        assert args == (fake_db,)
        assert kwargs == {
            "season_id": season.id,
            "owner_user_id": owner.id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "limit": 25,
            "offset": 0,
        }
        return CardPoolPage(
            season=season,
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

    response = client.get(f"/api/v1/seasons/{season.id}/card-pools/{owner.id}")

    assert response.status_code == 200
    assert response.json()["pool"]["season_id"] == str(season.id)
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
    season = _season(set_record.id, actor.id)
    participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(
        execute_results=[[season], [participant], [(card, set_record)], [], [5], []]
    )

    result = asyncio.run(
        update_card_pool_entry(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            card_printing_id=card.id,
            finish=CardFinish.FOIL,
            quantity=5,
            request_id="request-123",
        )
    )

    created_entries = [item for item in db.added if isinstance(item, SeasonCardPoolEntry)]
    profile_entries = [item for item in db.added if isinstance(item, ProfileVaultEntry)]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.entry is created_entries[0]
    assert created_entries[0].season_id == season.id
    assert created_entries[0].user_id == actor.id
    assert created_entries[0].finish is CardFinish.FOIL
    assert created_entries[0].quantity == 5
    assert profile_entries[0].user_id == actor.id
    assert profile_entries[0].card_printing_id == card.id
    assert profile_entries[0].personal_quantity == 0
    assert profile_entries[0].season_floor_quantity == 5
    assert audit_logs[0].action == "card_pool.update_quantity"
    assert audit_logs[0].outcome is AuditOutcome.SUCCEEDED
    assert audit_logs[0].season_id == season.id
    assert audit_logs[0].request_id == "request-123"
    assert audit_logs[0].metadata_json == {
        "owner_user_id": str(actor.id),
        "card_printing_id": str(card.id),
        "finish": "foil",
        "quantity": 5,
        "season_floor_quantity": 5,
        "elevated_edit": False,
        "profile_sync_action": "created",
        "profile_personal_quantity": 0,
        "profile_total_quantity": 5,
    }
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_record_weekly_intake_adds_history_and_increments_current_totals() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(
        execute_results=[[season], [participant], [(card, set_record)], [], [3], []]
    )

    result = asyncio.run(
        record_weekly_intake(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            week_number=2,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=3,
            request_id="weekly-intake-2",
            now=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
        )
    )

    intake_entries = [
        item for item in db.added if isinstance(item, SeasonCardPoolWeeklyIntakeEntry)
    ]
    pool_entries = [item for item in db.added if isinstance(item, SeasonCardPoolEntry)]
    profile_entries = [item for item in db.added if isinstance(item, ProfileVaultEntry)]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.intake_entry is intake_entries[0]
    assert result.pool_entry is pool_entries[0]
    assert intake_entries[0].season_id == season.id
    assert intake_entries[0].user_id == actor.id
    assert intake_entries[0].week_number == 2
    assert intake_entries[0].card_printing_id == card.id
    assert intake_entries[0].finish is CardFinish.NONFOIL
    assert intake_entries[0].quantity_delta == 3
    assert intake_entries[0].entry_type == "player_add"
    assert intake_entries[0].created_by_user_id == actor.id
    assert pool_entries[0].quantity == 3
    assert profile_entries[0].season_floor_quantity == 3
    assert audit_logs[0].action == "card_pool.weekly_intake"
    assert audit_logs[0].outcome is AuditOutcome.SUCCEEDED
    assert audit_logs[0].metadata_json == {
        "owner_user_id": str(actor.id),
        "card_printing_id": str(card.id),
        "finish": "nonfoil",
        "week_number": 2,
        "quantity_delta": 3,
        "new_quantity": 3,
        "season_floor_quantity": 3,
        "entry_type": "player_add",
        "profile_sync_action": "created",
        "profile_personal_quantity": 0,
        "profile_total_quantity": 3,
    }
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_record_weekly_intake_rejects_card_outside_selected_set() -> None:
    actor = _user()
    selected_set = _set_record()
    other_set = _set_record(code="oth", name="Other Set")
    season = _season(selected_set.id, actor.id)
    participant = _participant(season_id=season.id, user_id=actor.id)
    other_card = _card_record(other_set.id)
    db = FakeCardPoolSession(execute_results=[[season], [participant], [(other_card, other_set)]])

    with pytest.raises(CardPoolValidationError) as exc_info:
        asyncio.run(
            record_weekly_intake(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                week_number=2,
                card_printing_id=other_card.id,
                finish=CardFinish.NONFOIL,
                quantity_delta=1,
                now=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "card_not_in_selected_set"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_record_weekly_intake_rejects_player_edit_after_week_end() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(execute_results=[[season], [participant]])

    with pytest.raises(CardPoolValidationError) as exc_info:
        asyncio.run(
            record_weekly_intake(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                week_number=1,
                card_printing_id=card.id,
                finish=CardFinish.NONFOIL,
                quantity_delta=1,
                now=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "weekly_intake_window_closed"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_record_commissioner_weekly_adjustment_after_week_end_updates_owner_total() -> None:
    actor = _user(username="commissioner")
    owner = _user(username="owner", email="owner@example.com")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    actor_participant = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    owner_participant = _participant(season_id=season.id, user_id=owner.id)
    card = _card_record(set_record.id)
    pool_entry = _pool_entry(
        season_id=season.id,
        user_id=owner.id,
        card_printing_id=card.id,
        quantity=2,
    )
    profile_entry = _profile_entry(
        user_id=owner.id,
        card_printing_id=card.id,
        season_floor_quantity=2,
    )
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [actor_participant],
            [owner_participant],
            [(card, set_record)],
            [pool_entry],
            [5],
            [profile_entry],
        ]
    )

    result = asyncio.run(
        record_commissioner_weekly_adjustment(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            owner_user_id=owner.id,
            week_number=1,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=3,
            request_id="weekly-adjustment-2",
            now=datetime(2026, 6, 9, 12, 0, tzinfo=UTC),
        )
    )

    intake_entries = [
        item for item in db.added if isinstance(item, SeasonCardPoolWeeklyIntakeEntry)
    ]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.pool_entry is pool_entry
    assert result.intake_entry is intake_entries[0]
    assert intake_entries[0].user_id == owner.id
    assert intake_entries[0].created_by_user_id == actor.id
    assert intake_entries[0].entry_type == "commissioner_adjustment"
    assert pool_entry.quantity == 5
    assert profile_entry.season_floor_quantity == 5
    assert audit_logs[0].action == "card_pool.weekly_intake"
    assert audit_logs[0].metadata_json["entry_type"] == "commissioner_adjustment"
    assert audit_logs[0].metadata_json["owner_user_id"] == str(owner.id)
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_update_card_pool_entry_commissioner_edit_syncs_profile_floor(
) -> None:
    actor = _user()
    owner = _user(username="owner", email="owner@example.com")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    actor_participant = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    owner_participant = _participant(season_id=season.id, user_id=owner.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [actor_participant],
            [owner_participant],
            [(card, set_record)],
            [],
            [4],
            [],
        ]
    )

    result = asyncio.run(
        update_card_pool_entry(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            owner_user_id=owner.id,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity=4,
            request_id="request-234",
        )
    )

    created_entries = [item for item in db.added if isinstance(item, SeasonCardPoolEntry)]
    profile_entries = [item for item in db.added if isinstance(item, ProfileVaultEntry)]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.entry is created_entries[0]
    assert created_entries[0].user_id == owner.id
    assert created_entries[0].quantity == 4
    assert profile_entries[0].user_id == owner.id
    assert profile_entries[0].card_printing_id == card.id
    assert profile_entries[0].season_floor_quantity == 4
    assert audit_logs[0].metadata_json == {
        "owner_user_id": str(owner.id),
        "card_printing_id": str(card.id),
        "finish": "nonfoil",
        "quantity": 4,
        "season_floor_quantity": 4,
        "elevated_edit": True,
        "profile_sync_action": "created",
        "profile_personal_quantity": 0,
        "profile_total_quantity": 4,
    }
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_update_card_pool_entry_allows_admin_without_membership_to_edit_member() -> None:
    actor = _user()
    owner = _user(username="owner", email="owner@example.com")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    owner_participant = _participant(season_id=season.id, user_id=owner.id)
    card = _card_record(set_record.id)
    profile_entry = _profile_entry(
        user_id=owner.id,
        card_printing_id=card.id,
        season_floor_quantity=2,
    )
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [],
            [owner_participant],
            [(card, set_record)],
            [],
            [1],
            [profile_entry],
        ]
    )

    result = asyncio.run(
        update_card_pool_entry(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(GlobalRole.ADMIN,),
            owner_user_id=owner.id,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity=1,
        )
    )

    assert result.entry.user_id == owner.id
    assert profile_entry.season_floor_quantity == 1
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_update_card_pool_entry_records_profile_sync_metadata_for_floor_drop() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    actor_participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    pool_entry = _pool_entry(
        season_id=season.id,
        user_id=actor.id,
        card_printing_id=card.id,
        quantity=2,
    )
    profile_entry = _profile_entry(
        user_id=actor.id,
        card_printing_id=card.id,
        personal_quantity=3,
        season_floor_quantity=2,
    )
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [actor_participant],
            [(card, set_record)],
            [pool_entry],
            [1],
            [profile_entry],
        ]
    )

    asyncio.run(
        update_card_pool_entry(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity=1,
            request_id="request-345",
        )
    )

    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert profile_entry.personal_quantity == 3
    assert profile_entry.season_floor_quantity == 1
    assert audit_logs[0].metadata_json == {
        "owner_user_id": str(actor.id),
        "card_printing_id": str(card.id),
        "finish": "nonfoil",
        "quantity": 1,
        "season_floor_quantity": 1,
        "elevated_edit": False,
        "profile_sync_action": "updated",
        "profile_personal_quantity": 3,
        "profile_total_quantity": 4,
    }


def test_update_card_pool_entry_deletes_season_only_profile_stack_at_zero_floor() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    actor_participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    pool_entry = _pool_entry(
        season_id=season.id,
        user_id=actor.id,
        card_printing_id=card.id,
        quantity=1,
    )
    profile_entry = _profile_entry(
        user_id=actor.id,
        card_printing_id=card.id,
        personal_quantity=0,
        season_floor_quantity=1,
    )
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [actor_participant],
            [(card, set_record)],
            [pool_entry],
            [0],
            [profile_entry],
            [],
        ]
    )

    asyncio.run(
        update_card_pool_entry(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity=0,
        )
    )

    assert any(
        "DELETE FROM profile_vault_entries" in str(statement)
        for statement in db.executed_statements
    )


def test_update_card_pool_entry_rejects_member_editing_another_participant() -> None:
    actor = _user()
    owner = _user(username="owner", email="owner@example.com")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    actor_participant = _participant(season_id=season.id, user_id=actor.id)
    owner_participant = _participant(season_id=season.id, user_id=owner.id)
    db = FakeCardPoolSession(execute_results=[[season], [actor_participant], [owner_participant]])

    with pytest.raises(CardPoolForbiddenError):
        asyncio.run(
            update_card_pool_entry(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                owner_user_id=owner.id,
                card_printing_id=uuid.uuid4(),
                finish=CardFinish.NONFOIL,
                quantity=1,
            )
        )

    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_update_card_pool_entry_rejects_non_participant_actor() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    db = FakeCardPoolSession(execute_results=[[season], []])

    with pytest.raises(CardPoolNotFoundError):
        asyncio.run(
            update_card_pool_entry(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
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
    season = _season(selected_set.id, actor.id)
    participant = _participant(season_id=season.id, user_id=actor.id)
    other_card = _card_record(other_set.id)
    db = FakeCardPoolSession(execute_results=[[season], [participant], [(other_card, other_set)]])

    with pytest.raises(CardPoolValidationError) as exc_info:
        asyncio.run(
            update_card_pool_entry(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                card_printing_id=other_card.id,
                finish=CardFinish.NONFOIL,
                quantity=1,
            )
        )

    assert exc_info.value.code == "card_not_in_selected_set"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_list_card_pool_requires_participant_or_admin_viewer() -> None:
    actor = _user()
    owner = _user(username="owner")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    db = FakeCardPoolSession(execute_results=[[season], []])

    with pytest.raises(CardPoolNotFoundError):
        asyncio.run(
            list_card_pool(
                db,
                season_id=season.id,
                owner_user_id=owner.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                limit=25,
                offset=0,
            )
        )
