from __future__ import annotations

import asyncio
import uuid
from collections import Counter
from collections.abc import Callable, Generator
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import ANY
from zoneinfo import ZoneInfo

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Insert, select, update
from sqlalchemy.orm import Session

from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole, UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, ProfileDeckCard, SeasonDeck, SeasonDeckCard
from app.modules.seasons import dashboard as season_dashboard
from app.modules.seasons import lifecycle as season_lifecycle
from app.modules.seasons import shared as season_shared
from app.modules.seasons import snapshots as season_snapshots
from app.modules.seasons.models import (
    Notification,
    NotificationType,
    Season,
    SeasonAdditionalSet,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonResultSubmission,
    SeasonResultSubmissionKind,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.seasons.schemas import SeasonDetailResponse
from app.modules.users.models import User, UserStatus
from app.modules.vault import profile_vault
from app.modules.vault import schemas as vault_schemas
from app.modules.vault import services as card_pool_services
from app.modules.vault.models import (
    ProfileVaultEntry,
    SeasonCardPoolEntry,
    SeasonCardPoolWeeklyIntakeEntry,
)
from app.modules.vault.schemas import CardPoolResponse, WeeklySubmissionEnvelope
from app.modules.vault.services import (
    CardPoolEntryResult,
    CardPoolForbiddenError,
    CardPoolNotFoundError,
    CardPoolPage,
    CardPoolServiceError,
    CardPoolValidationError,
    WeeklyIntakeResult,
    get_weekly_intake_allowance,
    list_card_pool,
    record_commissioner_weekly_adjustment,
    record_weekly_intake,
    update_card_pool_entry,
)
from tests.support.db_fakes import FakeExecuteResult
from tests.support.sandbox_fakes import POSTGRESQL_DIALECT
from tests.support.season_api_fixtures import (
    SEASON_MANAGERS,
    SQLITE_CANCEL_MODELS,
    SQLiteSeasonSession,
    _cancel_cleanup_engine,
    _create_cancel_cleanup_sqlite_tables,
    _season_manager_context,
)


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


def _inserted_vault_rows(db: FakeCardPoolSession) -> list[dict[str, Any]]:
    """The values of each Vault row insert the session ran (an ON CONFLICT insert, #639)."""
    return [
        statement.compile(dialect=POSTGRESQL_DIALECT).params
        for statement in db.executed_statements
        if isinstance(statement, Insert) and statement.table.name == ProfileVaultEntry.__tablename__
    ]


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
        "initial_pack_count": 6,
        "season_pack_count": 15,
        "max_copies_per_card": None,
        # The settings version a page loads (#909); the SQLite test tables have no defaults.
        "updated_at": datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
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
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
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
    finish: CardFinish = CardFinish.NONFOIL,
) -> ProfileVaultEntry:
    return ProfileVaultEntry(
        id=uuid.uuid4(),
        user_id=user_id,
        card_printing_id=card_printing_id,
        finish=finish,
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
            "request_id": ANY,
        }
    }


def test_update_card_pool_entry_route_uses_current_user_and_returns_safe_entry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user()
    # Players change their own pool only through the Weekly Add, so this edit targets another owner.
    owner = _user(username="owner", email="owner@example.com")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    card = _card_record(set_record.id)
    entry = _pool_entry(
        season_id=season.id,
        user_id=owner.id,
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
    app.dependency_overrides[require_verified_user] = lambda: _season_manager_context(
        "commissioner", user=actor
    )
    client = TestClient(app)

    response = client.put(
        f"/api/v1/seasons/{season.id}/card-pool/entries",
        json={
            "card_printing_id": str(card.id),
            "finish": "foil",
            "owner_user_id": str(owner.id),
            "quantity": 3,
            "expected_quantity": 2,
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
            "owner_user_id": owner.id,
            "card_printing_id": card.id,
            "finish": CardFinish.FOIL,
            "quantity": 3,
            "expected_quantity": 2,
            "request_id": "pool-request-1",
        }
    ]
    assert response.json()["entry"]["season_id"] == str(season.id)
    assert response.json()["entry"]["owner_user_id"] == str(owner.id)
    assert response.json()["entry"]["card"]["name"] == "Test Card"
    assert response.json()["entry"]["finish"] == "foil"
    assert response.json()["entry"]["quantity"] == 3
    assert "email" not in response.text
    assert "scryfall_id" not in response.text
    assert "legalities" not in response.text


def test_update_card_pool_entry_route_refuses_a_players_own_pool() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id, status=SeasonStatus.ACTIVE)
    participant = _participant(season_id=season.id, user_id=actor.id)
    # Only the season and membership reads: any pool or Vault read or write would run out.
    db = FakeCardPoolSession(execute_results=[[season], [participant]])
    app.dependency_overrides[get_db_session] = lambda: db
    # The Commissioner keys, as a commissioner of another season holds: only the service refuses.
    app.dependency_overrides[require_verified_user] = lambda: _season_manager_context(
        "commissioner", user=actor
    )
    client = TestClient(app)

    response = client.put(
        f"/api/v1/seasons/{season.id}/card-pool/entries",
        json={
            "card_printing_id": str(uuid.uuid4()),
            "finish": "nonfoil",
            "quantity": 4,
        },
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "card_pool_player_edit_not_allowed"
    assert [type(item) for item in db.added] == [AuditLog]


_OTHER_PLAYERS_CARD = {"card_printing_id": str(uuid.uuid4()), "owner_user_id": str(uuid.uuid4())}


@pytest.mark.parametrize("manager", list(SEASON_MANAGERS))
@pytest.mark.parametrize(
    ("service", "method", "path", "body"),
    [
        (
            "update_card_pool_entry",
            "PUT",
            "card-pool/entries",
            {**_OTHER_PLAYERS_CARD, "quantity": 4},
        ),
        (
            "record_commissioner_weekly_adjustment",
            "POST",
            "card-pool/weekly-adjustments",
            {**_OTHER_PLAYERS_CARD, "week_number": 1, "quantity_delta": 1},
        ),
    ],
)
def test_commissioner_pool_tools_need_season_settings_write(
    monkeypatch: pytest.MonkeyPatch,
    service: str,
    method: str,
    path: str,
    body: dict[str, object],
    manager: str,
) -> None:
    # Every player holds season_vault.write, so the route checks season_settings.write (#902).
    calls: list[object] = []

    async def fake_service(*args: object, **kwargs: object) -> None:
        calls.append(kwargs)
        raise card_pool_services.CardPoolNotFoundError()

    monkeypatch.setattr(card_pool_services, service, fake_service)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _season_manager_context(manager)

    response = TestClient(app).request(
        method, f"/api/v1/seasons/{uuid.uuid4()}/{path}", json=body
    )

    # The service checks the season seat; the route lets only the key through to it.
    reaches_service = SEASON_MANAGERS[manager][2]
    assert (response.status_code, response.json()["error"]["code"]) == (
        (404, "card_pool_not_found") if reaches_service else (403, "permission_required")
    )
    assert len(calls) == int(reaches_service)


def test_the_player_weekly_intake_route_is_gone(monkeypatch: pytest.MonkeyPatch) -> None:
    # Players change their pool only through the Weekly Add (#329): no trading pool cards (#581).
    calls: list[dict[str, object]] = []

    async def fake_record_weekly_intake(*args: object, **kwargs: object) -> None:
        calls.append(kwargs)
        raise CardPoolForbiddenError()

    monkeypatch.setattr(card_pool_services, "record_weekly_intake", fake_record_weekly_intake)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()

    response = TestClient(app).post(
        f"/api/v1/seasons/{uuid.uuid4()}/card-pool/weekly-intake",
        json={
            "week_number": 1,
            "card_printing_id": str(uuid.uuid4()),
            "finish": "nonfoil",
            "quantity_delta": -1,
        },
    )

    assert response.status_code in {404, 405}
    assert calls == []


def test_get_weekly_intake_allowance_route_returns_button_state_contract(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    calls: list[dict[str, object]] = []

    async def fake_get_allowance(*args: object, **kwargs: object) -> SimpleNamespace:
        calls.append({"args": args, **kwargs})
        return SimpleNamespace(
            week_number=1,
            allowance_cards=84,
            submitted_cards=12,
            remaining_cards=72,
            season_card_cap=210,
            season_submitted_cards=12,
            season_remaining_cards=198,
            eligible=True,
            bye_cards=14,
            open_weeks=(
                card_pool_services.WeeklyIntakeOpenWeek(
                    week_number=2,
                    closes_at=datetime(2026, 6, 10, 23, 30, tzinfo=UTC),
                    closes_with="agreed_time",
                    eligible=True,
                    submitted_cards=12,
                ),
                card_pool_services.WeeklyIntakeOpenWeek(
                    week_number=3,
                    closes_at=None,
                    closes_with="next_match",
                    eligible=False,
                    submitted_cards=0,
                ),
            ),
            locked_weeks=(card_pool_services.WeeklyIntakeLockedWeek(week_number=1, submitted_cards=84),),
        )

    monkeypatch.setattr(
        card_pool_services,
        "get_weekly_intake_allowance",
        fake_get_allowance,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.get(
        f"/api/v1/seasons/{season.id}/card-pool/weekly-intake/allowance",
        params={"week_number": 1},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "week_number": 1,
        }
    ]
    assert response.json() == {
        "allowance": {
            "week_number": 1,
            "allowance_cards": 84,
            "submitted_cards": 12,
            "remaining_cards": 72,
            "season_card_cap": 210,
            "season_submitted_cards": 12,
            "season_remaining_cards": 198,
            "eligible": True,
            "bye_cards": 14,
            # Each open week's stored number and what locks it: no close time until the next
            # match has an agreed date or time (#527).
            "open_weeks": [
                {
                    "week_number": 2,
                    "closes_at": "2026-06-10T23:30:00Z",
                    "closes_with": "agreed_time",
                    "eligible": True,
                    "submitted_cards": 12,
                },
                {
                    "week_number": 3,
                    "closes_at": None,
                    "closes_with": "next_match",
                    "eligible": False,
                    "submitted_cards": 0,
                },
            ],
            # The weeks that locked, which the Weekly Add still shows read-only.
            "locked_weeks": [{"week_number": 1, "submitted_cards": 84}],
        }
    }


def test_upsert_weekly_submission_route_uses_current_user_and_returns_safe_submission(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    card = _card_record(set_record.id)
    deck_id = uuid.uuid4()
    calls: list[dict[str, object]] = []

    async def fake_upsert_weekly_submission(*args: object, **kwargs: object) -> SimpleNamespace:
        calls.append({"args": args, **kwargs})
        return SimpleNamespace(
            week_number=1,
            items=[
                SimpleNamespace(
                    card=card,
                    set_record=set_record,
                    finish=CardFinish.NONFOIL,
                    quantity=2,
                )
            ],
            allowance=SimpleNamespace(
                week_number=1,
                allowance_cards=84,
                submitted_cards=2,
                remaining_cards=82,
                season_card_cap=210,
                season_submitted_cards=2,
                season_remaining_cards=208,
                eligible=True,
                bye_cards=14,
                open_weeks=(),
                locked_weeks=(),
            ),
            version="b" * 64,
            deck_changes=(
                card_pool_services.SeasonDeckChange(
                    deck_id=deck_id,
                    deck_name="Deck X",
                    kind="removed",
                    card_name="Test Card",
                    from_card_printing_id=card.id,
                    to_card_printing_id=None,
                    count=1,
                ),
            ),
        )

    monkeypatch.setattr(
        card_pool_services,
        "upsert_weekly_submission",
        fake_upsert_weekly_submission,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.put(
        f"/api/v1/seasons/{season.id}/card-pool/weekly-submission",
        json={
            "week_number": 1,
            "items": [
                {
                    "card_printing_id": str(card.id),
                    "finish": "nonfoil",
                    "quantity": 2,
                }
            ],
            "version": "a" * 64,
        },
        headers={"X-Request-ID": "weekly-submission-1"},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "week_number": 1,
            "items": [
                {
                    "card_printing_id": card.id,
                    "finish": CardFinish.NONFOIL,
                    "quantity": 2,
                }
            ],
            "version": "a" * 64,
            "request_id": "weekly-submission-1",
        }
    ]
    assert response.json()["submission"]["week_number"] == 1
    assert response.json()["submission"]["version"] == "b" * 64
    assert response.json()["submission"]["items"][0]["card"]["name"] == "Test Card"
    assert response.json()["submission"]["items"][0]["quantity"] == 2
    assert response.json()["submission"]["allowance"]["submitted_cards"] == 2
    assert response.json()["submission"]["allowance"]["bye_cards"] == 14
    # The save names the season deck copies it changed (#335).
    assert response.json()["deck_changes"] == [
        {
            "deck_id": str(deck_id),
            "deck_name": "Deck X",
            "kind": "removed",
            "card_name": "Test Card",
            "from_card_printing_id": str(card.id),
            "to_card_printing_id": None,
            "count": 1,
        }
    ]
    assert "email" not in response.text
    assert "scryfall_id" not in response.text


def test_upsert_weekly_submission_route_answers_409_when_the_saved_picks_changed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    versions: list[object] = []

    async def refuse_as_stale(*args: object, **kwargs: object) -> None:
        versions.append(kwargs["version"])
        raise card_pool_services.WeeklySubmissionStaleError()

    monkeypatch.setattr(card_pool_services, "upsert_weekly_submission", refuse_as_stale)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)
    url = f"/api/v1/seasons/{uuid.uuid4()}/card-pool/weekly-submission"

    # A page from before #809 sends no version.
    stale = client.put(url, json={"week_number": 1, "items": []})
    too_long = client.put(url, json={"week_number": 1, "items": [], "version": "a" * 65})

    assert (stale.status_code, stale.json()["error"]["code"]) == (409, "weekly_submission_stale")
    assert stale.json()["error"]["message"] == (
        "This week's picks changed since the page loaded them, so your changes aren't saved. "
        "Load the saved picks and make your changes again."
    )
    assert too_long.status_code == 422
    assert versions == [None]


def test_get_weekly_submission_route_uses_current_user_and_returns_safe_submission(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    card = _card_record(set_record.id)
    calls: list[dict[str, object]] = []

    async def fake_get_weekly_submission(*args: object, **kwargs: object) -> SimpleNamespace:
        calls.append({"args": args, **kwargs})
        return SimpleNamespace(
            week_number=1,
            items=[
                SimpleNamespace(
                    card=card,
                    set_record=set_record,
                    finish=CardFinish.NONFOIL,
                    quantity=2,
                )
            ],
            allowance=SimpleNamespace(
                week_number=1,
                allowance_cards=84,
                submitted_cards=2,
                remaining_cards=82,
                season_card_cap=210,
                season_submitted_cards=2,
                season_remaining_cards=208,
                eligible=True,
                bye_cards=0,
                open_weeks=(),
                locked_weeks=(),
            ),
            version="b" * 64,
        )

    monkeypatch.setattr(
        card_pool_services,
        "get_weekly_submission",
        fake_get_weekly_submission,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.get(
        f"/api/v1/seasons/{season.id}/card-pool/weekly-submission",
        params={"week_number": 1},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "week_number": 1,
        }
    ]
    assert response.json()["submission"]["items"][0]["quantity"] == 2
    assert response.json()["submission"]["version"] == "b" * 64
    # Only a save changes decks, so only its response lists deck changes (#335).
    assert "deck_changes" not in response.json()
    assert "email" not in response.text
    assert "scryfall_id" not in response.text


def test_upsert_weekly_submission_replaces_same_week_totals_without_duplicates() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    participant = _participant(season_id=season.id, user_id=actor.id)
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
        season_floor_quantity=2,
    )
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [participant],
            # The player's rounds: none, so only Pre-Week 1 is open.
            [],
            # Their reopened weeks: none (#871).
            [],
            [(card.id, CardFinish.NONFOIL, 2)],
            # A save that lowers a card reads the pool and every week's picks: Pre-Week 1's (#877).
            [(card.id, CardFinish.NONFOIL, 2)],
            [(card.id, CardFinish.NONFOIL, 1, 2)],
            [(card, set_record)],
            [pool_entry],
            [profile_entry],
            [1],
            [],
            [(card.id, CardFinish.NONFOIL, 1)],
            [(card, set_record)],
            [1],
            [1],
            # The open weeks: the rounds again; Pre-Week 1's allowance is the one just read.
            [],
            # Their reopened weeks: none (#871).
            [],
        ]
    )

    result = asyncio.run(
        card_pool_services.upsert_weekly_submission(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            week_number=1,
            items=[
                {
                    "card_printing_id": card.id,
                    "finish": CardFinish.NONFOIL,
                    "quantity": 1,
                }
            ],
            version=card_pool_services.weekly_submission_version(
                {(card.id, CardFinish.NONFOIL): 2}
            ),
            request_id="weekly-submission-2",
            now=datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
        )
    )

    intake_entries = [
        item for item in db.added if isinstance(item, SeasonCardPoolWeeklyIntakeEntry)
    ]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert pool_entry.quantity == 1
    assert profile_entry.season_floor_quantity == 1
    assert [entry.quantity_delta for entry in intake_entries] == [-1]
    assert audit_logs[0].metadata_json["quantity_delta"] == -1
    assert result.items[0].quantity == 1
    assert result.allowance.submitted_cards == 1
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_upsert_weekly_submission_rejects_allowance_overage() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id, initial_pack_count=6, season_pack_count=15)
    participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [participant],
            [],
            # Their reopened weeks: none (#871).
            [],
            [],
            [(card, set_record)],
            [0],
            [0],
        ]
    )

    with pytest.raises(CardPoolValidationError) as exc_info:
        asyncio.run(
            card_pool_services.upsert_weekly_submission(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                week_number=1,
                items=[
                    {
                        "card_printing_id": card.id,
                        "finish": CardFinish.NONFOIL,
                        "quantity": 85,
                    }
                ],
                version=card_pool_services.weekly_submission_version({}),
                now=datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "weekly_intake_allowance_exceeded"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_upsert_weekly_submission_rejects_season_card_cap_overage() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id, initial_pack_count=6, season_pack_count=6)
    participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [participant],
            [],
            # Their reopened weeks: none (#871).
            [],
            [],
            [(card, set_record)],
            [0],
            [83],
        ]
    )

    with pytest.raises(CardPoolValidationError) as exc_info:
        asyncio.run(
            card_pool_services.upsert_weekly_submission(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                week_number=1,
                items=[
                    {
                        "card_printing_id": card.id,
                        "finish": CardFinish.NONFOIL,
                        "quantity": 2,
                    }
                ],
                version=card_pool_services.weekly_submission_version({}),
                now=datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "season_card_limit_exceeded"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_upsert_weekly_submission_rejects_player_edit_after_week_end() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(execute_results=[[season], [participant], [], []])

    with pytest.raises(CardPoolValidationError) as exc_info:
        asyncio.run(
            card_pool_services.upsert_weekly_submission(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                week_number=1,
                items=[
                    {
                        "card_printing_id": card.id,
                        "finish": CardFinish.NONFOIL,
                        "quantity": 1,
                    }
                ],
                version=card_pool_services.weekly_submission_version({}),
                now=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "weekly_intake_window_closed"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_upsert_weekly_submission_locks_owner_intake_before_reading_saved_picks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Two saves at once must not both diff against the same saved picks, even when only one
    # card changes (#405), and the commissioner closing a reopened week must not cross a save
    # that already took it for open (#871). The save stops at the last read, so only the order
    # before it counts.
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(execute_results=[[season], [participant]])
    calls: list[str] = []

    async def lock_owner_intake(*args: object, **kwargs: object) -> None:
        calls.append("lock owner intake")

    async def read_rounds(*args: object, **kwargs: object) -> object:
        calls.append("read the open weeks")
        return card_pool_services._PlayerRounds()

    async def read_saved_picks(*args: object, **kwargs: object) -> None:
        calls.append("read saved picks")
        raise RuntimeError("stop after the read")

    monkeypatch.setattr(card_pool_services, "_lock_owner_intake", lock_owner_intake)
    monkeypatch.setattr(card_pool_services, "_load_player_rounds", read_rounds)
    monkeypatch.setattr(card_pool_services, "_load_weekly_submission_quantities", read_saved_picks)

    with pytest.raises(RuntimeError, match="stop after the read"):
        asyncio.run(
            card_pool_services.upsert_weekly_submission(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                week_number=1,
                items=[
                    {
                        "card_printing_id": card.id,
                        "finish": CardFinish.NONFOIL,
                        "quantity": 1,
                    }
                ],
                version=card_pool_services.weekly_submission_version({}),
                now=datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
            )
        )

    assert calls == ["lock owner intake", "read the open weeks", "read saved picks"]
    assert db.rollback_count == 1


def test_weekly_intake_window_closes_at_new_york_midnight() -> None:
    season = _season(_set_record().id, uuid.uuid4())
    no_rounds = card_pool_services._PlayerRounds()

    # 03:59 UTC on Jun 8 is still 11:59 PM on Jun 7 in New York, the last day of week 1.
    card_pool_services._ensure_player_weekly_intake_window_open(
        season=season,
        rounds=no_rounds,
        week_number=1,
        timestamp=datetime(2026, 6, 8, 3, 59, tzinfo=UTC),
    )

    with pytest.raises(CardPoolValidationError) as exc_info:
        card_pool_services._ensure_player_weekly_intake_window_open(
            season=season,
            rounds=no_rounds,
            week_number=1,
            timestamp=datetime(2026, 6, 8, 4, 0, tzinfo=UTC),
        )

    assert exc_info.value.code == "weekly_intake_window_closed"


@pytest.mark.parametrize("finished", [False, True])
def test_catch_up_keeps_every_week_up_to_the_current_one_open(finished: bool) -> None:
    # The season starts Jun 1 and its regular season ends Aug 31, in week 14.
    season = _season(
        _set_record().id,
        uuid.uuid4(),
        catch_up=True,
        catch_up_finished_at=datetime(2026, 6, 20, tzinfo=UTC) if finished else None,
    )
    # No results yet: outside catch-up only Pre-Week 1 could open.
    no_rounds = card_pool_services._PlayerRounds()
    in_week_three = datetime(2026, 6, 20, 16, 0, tzinfo=UTC)

    def check(week_number: int, timestamp: datetime) -> None:
        card_pool_services._ensure_player_weekly_intake_window_open(
            season=season, rounds=no_rounds, week_number=week_number, timestamp=timestamp
        )

    if finished:
        with pytest.raises(CardPoolValidationError) as exc_info:
            check(1, in_week_three)
        assert exc_info.value.code == "weekly_intake_window_closed"
        return
    for week_number in (1, 2, 3):
        check(week_number, in_week_three)
    # The current week stops at the regular season's last week, so week 15 stays closed.
    with pytest.raises(CardPoolValidationError):
        check(15, datetime(2026, 9, 20, 16, 0, tzinfo=UTC))
    check(14, datetime(2026, 9, 20, 16, 0, tzinfo=UTC))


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
    app.dependency_overrides[require_verified_user] = lambda: _season_manager_context(
        "commissioner", user=actor
    )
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
    set_record = _set_record(icon_svg_uri="https://svgs.scryfall.io/sets/tst.svg")
    season = _season(set_record.id, actor.id)
    # A hybrid card: its saved colors, which its mana cost doesn't spell out (#835).
    card = _card_record(set_record.id, mana_cost="{2}{B/G}{B/G}", colors=["B", "G"])
    entry = _pool_entry(
        season_id=season.id,
        user_id=owner.id,
        card_printing_id=card.id,
        quantity=4,
    )

    weeks: list[object] = []

    async def fake_list_card_pool(*args: object, **kwargs: object) -> CardPoolPage:
        assert args == (fake_db,)
        weeks.append(kwargs.pop("week"))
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
    assert response.json()["pool"]["items"][0]["card"]["colors"] == ["B", "G"]
    assert response.json()["pool"]["items"][0]["card"]["set"]["icon_svg_uri"] == (
        "https://svgs.scryfall.io/sets/tst.svg"
    )
    assert response.json()["pool"]["pagination"] == {
        "limit": 25,
        "offset": 0,
        "has_more": False,
    }
    assert "owner@example.com" not in response.text
    assert "password" not in response.text
    assert "scryfall_id" not in response.text
    # A week (a round number) reads the pool as of that week (#655).
    assert client.get(f"/api/v1/seasons/{season.id}/card-pools/{owner.id}?week=2").status_code == 200
    assert weeks == [None, 2]


def test_update_card_pool_entry_creates_entry_for_owner_and_audits() -> None:
    # An admin who also plays edits another member's pool.
    actor = _user()
    owner = _user(username="owner", email="owner@example.com")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    actor_participant = _participant(season_id=season.id, user_id=actor.id)
    owner_participant = _participant(season_id=season.id, user_id=owner.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [actor_participant],
            [owner_participant],
            [(card, set_record)],
            [],
            [],
            [5],
            # The Vault row insert's RETURNING: the row was inserted.
            [uuid.uuid4()],
            [],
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
            finish=CardFinish.FOIL,
            quantity=5,
            expected_quantity=0,
            request_id="request-123",
        )
    )

    created_entries = [item for item in db.added if isinstance(item, SeasonCardPoolEntry)]
    (profile_entry,) = _inserted_vault_rows(db)
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.entry is created_entries[0]
    assert created_entries[0].season_id == season.id
    assert created_entries[0].user_id == owner.id
    assert created_entries[0].finish is CardFinish.FOIL
    assert created_entries[0].quantity == 5
    assert profile_entry["user_id"] == owner.id
    assert profile_entry["card_printing_id"] == card.id
    assert profile_entry["personal_quantity"] == 0
    assert profile_entry["season_floor_quantity"] == 5
    assert audit_logs[0].action == "card_pool.update_quantity"
    assert audit_logs[0].outcome is AuditOutcome.SUCCEEDED
    assert audit_logs[0].season_id == season.id
    assert audit_logs[0].request_id == "request-123"
    assert audit_logs[0].metadata_json == {
        "owner_user_id": str(owner.id),
        "card_printing_id": str(card.id),
        "finish": "foil",
        "quantity": 5,
        "season_floor_quantity": 5,
        "elevated_edit": True,
        "profile_sync_action": "created",
        "profile_personal_quantity": 0,
        "profile_total_quantity": 5,
    }
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_a_pool_edit_whose_new_vault_row_another_writer_added_sets_the_floor_on_that_row() -> None:
    # A Vault save or a pool write in another season added the owner's row after the sync's
    # read found none, so the insert does nothing; the sync locks that row and sums again (#639).
    actor = _user()
    owner = _user(username="owner", email="owner@example.com")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    actor_participant = _participant(season_id=season.id, user_id=actor.id)
    owner_participant = _participant(season_id=season.id, user_id=owner.id)
    card = _card_record(set_record.id)
    # 2 copies in the other season's pool, 1 of the owner's own.
    added_meanwhile = ProfileVaultEntry(
        id=uuid.uuid4(),
        user_id=owner.id,
        card_printing_id=card.id,
        finish=CardFinish.FOIL,
        personal_quantity=1,
        season_floor_quantity=2,
    )
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [actor_participant],
            [owner_participant],
            [(card, set_record)],
            [],
            [],
            [5],
            # The insert's RETURNING: nothing inserted.
            [],
            [added_meanwhile],
            # This season's 5 and the other season's 2.
            [7],
            [],
        ]
    )

    asyncio.run(
        update_card_pool_entry(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(GlobalRole.ADMIN,),
            owner_user_id=owner.id,
            card_printing_id=card.id,
            finish=CardFinish.FOIL,
            quantity=5,
            expected_quantity=0,
        )
    )

    assert (added_meanwhile.personal_quantity, added_meanwhile.season_floor_quantity) == (1, 7)
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert audit_logs[0].metadata_json["season_floor_quantity"] == 7
    assert audit_logs[0].metadata_json["profile_sync_action"] == "updated"
    assert audit_logs[0].metadata_json["profile_total_quantity"] == 8
    assert db.commit_count == 1


@pytest.mark.parametrize(
    ("role", "global_roles", "quantity"),
    [
        (SeasonParticipantRole.MEMBER, (), 4),
        (SeasonParticipantRole.MEMBER, (), 0),
        (SeasonParticipantRole.COMMISSIONER, (), 4),
        (SeasonParticipantRole.MEMBER, (GlobalRole.ADMIN,), 4),
    ],
    ids=["player-add", "player-set-to-zero", "commissioner-who-plays", "admin-who-plays"],
)
def test_update_card_pool_entry_refuses_every_role_on_their_own_pool(
    role: SeasonParticipantRole,
    global_roles: tuple[GlobalRole, ...],
    quantity: int,
) -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id, status=SeasonStatus.ACTIVE)
    participant = _participant(season_id=season.id, user_id=actor.id, role=role)
    card = _card_record(set_record.id)
    # Only the season and membership reads: any pool or Vault read or write would run out.
    db = FakeCardPoolSession(execute_results=[[season], [participant]])

    with pytest.raises(card_pool_services.CardPoolServiceError) as exc_info:
        asyncio.run(
            update_card_pool_entry(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=global_roles,
                card_printing_id=card.id,
                finish=CardFinish.NONFOIL,
                quantity=quantity,
                expected_quantity=0,
                request_id="request-own-pool",
            )
        )

    assert exc_info.value.status_code == 403
    assert exc_info.value.code == "card_pool_player_edit_not_allowed"
    assert len(db.executed_statements) == 2
    (audit_log,) = db.added
    assert isinstance(audit_log, AuditLog)
    assert audit_log.action == "card_pool.update_quantity"
    assert audit_log.outcome is AuditOutcome.FAILED
    assert audit_log.actor_user_id == actor.id
    assert audit_log.season_id == season.id
    assert audit_log.request_id == "request-own-pool"
    assert audit_log.metadata_json == {
        "reason": "card_pool_player_edit_not_allowed",
        "owner_user_id": str(actor.id),
        "card_printing_id": str(card.id),
        "finish": "nonfoil",
        "quantity": quantity,
    }
    assert db.rollback_count == 1
    assert db.commit_count == 1


def _round_row(
    round_number: int, player_id: uuid.UUID, result: SeasonMatchResultStatus | None
) -> tuple[object, ...]:
    """A _load_player_rounds row: the player's regular-season match in a round, with no agreed
    date or time, and its result (a final one needs no entry)."""
    return (
        SeasonScheduleKind.REGULAR_SEASON,
        round_number,
        uuid.uuid4(),
        False,
        None,
        player_id,
        uuid.uuid4(),
        SeasonMatchStatus.SCHEDULED,
        result,
        None,
        None,
        None,
    )


def test_record_weekly_intake_adds_history_and_increments_current_totals() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [participant],
            # The round 1 result is in, so week 2 is open.
            [_round_row(1, actor.id, SeasonMatchResultStatus.CONFIRMED)],
            # Their reopened weeks: none (#871).
            [],
            [(card, set_record)],
            [(actor.id, actor.id, uuid.uuid4())],
            [0],
            [0],
            [],
            [],
            [],
            [3],
            # The Vault row insert's RETURNING: the row was inserted.
            [uuid.uuid4()],
            [],
        ]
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
    (profile_entry,) = _inserted_vault_rows(db)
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
    assert profile_entry["season_floor_quantity"] == 3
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


def test_record_weekly_intake_rejects_weekly_allowance_overage() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id, initial_pack_count=6, season_pack_count=15)
    participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(
        execute_results=[[season], [participant], [], [], [(card, set_record)], [], [85]]
    )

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
                quantity_delta=85,
                now=datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "weekly_intake_allowance_exceeded"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_weekly_intake_allowance_uses_prior_match_win_loss_and_season_cap() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id, initial_pack_count=6, season_pack_count=15)
    participant = _participant(season_id=season.id, user_id=actor.id)
    opponent_id = uuid.uuid4()
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [participant],
            [(actor.id, actor.id, opponent_id)],
            [4],
            [200],
            [],
            # The player's rounds, for the open weeks: none.
            [],
            # Their reopened weeks: none (#871).
            [],
            # Pre-Week 1 opened and locked when round 1 ended: its cards.
            [0],
        ]
    )

    winner_allowance = asyncio.run(
        get_weekly_intake_allowance(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            week_number=2,
        )
    )

    assert winner_allowance.allowance_cards == 14
    assert winner_allowance.submitted_cards == 4
    assert winner_allowance.remaining_cards == 10
    assert winner_allowance.season_card_cap == 210
    assert winner_allowance.season_submitted_cards == 200
    assert winner_allowance.season_remaining_cards == 10
    assert winner_allowance.eligible is True

    loss_db = FakeCardPoolSession(
        execute_results=[
            [season],
            [participant],
            [(opponent_id, actor.id, opponent_id)],
            [5],
            [209],
            [],
            [],
            # Their reopened weeks: none (#871).
            [],
            [0],
        ]
    )

    loser_allowance = asyncio.run(
        get_weekly_intake_allowance(
            loss_db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            week_number=2,
        )
    )

    assert loser_allowance.allowance_cards == 28
    assert loser_allowance.remaining_cards == 23
    assert loser_allowance.season_remaining_cards == 1
    assert loser_allowance.eligible is True


def test_weekly_intake_allowance_queries_current_published_regular_schedule() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id, initial_pack_count=6, season_pack_count=15)
    participant = _participant(season_id=season.id, user_id=actor.id)
    db = FakeCardPoolSession(execute_results=[[season], [participant], [], [0], [0], [], [], [], [0]])

    allowance = asyncio.run(
        get_weekly_intake_allowance(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            week_number=2,
        )
    )

    post_match_statement = str(
        cast(Any, db.executed_statements[2]).compile(compile_kwargs={"literal_binds": True})
    )
    assert "season_schedules" in post_match_statement
    assert "regular_season" in post_match_statement
    assert "published" in post_match_statement
    assert allowance.allowance_cards == 0


_POOL_WORLD_MODELS: tuple[Any, ...] = (
    User,
    *SQLITE_CANCEL_MODELS,
    ScryfallSet,
    CardPrinting,
    SeasonAdditionalSet,
    ProfileVaultEntry,
    ProfileDeck,
    ProfileDeckCard,
)


def _basic_land(
    set_record: ScryfallSet, name: str, collector_number: str, **overrides: object
) -> CardPrinting:
    values: dict[str, object] = {
        "name": name,
        "search_name": name.casefold(),
        "collector_number": collector_number,
        "rarity": "common",
        "mana_cost": None,
        # The SQLite test tables store Numeric as TEXT, which cannot read a Decimal back.
        "cmc": None,
        "type_line": f"Basic Land — {name}",
        "oracle_text": None,
        "colors": [],
        "color_identity": [],
        "keywords": [],
    }
    values.update(overrides)
    return _card_record(set_record.id, **values)


def _pool_world(
    primary_set: ScryfallSet,
    *,
    additional_sets: tuple[ScryfallSet, ...] = (),
    other_sets: tuple[ScryfallSet, ...] = (),
    cards: tuple[CardPrinting, ...] = (),
) -> SimpleNamespace:
    """A SQLite season on primary_set whose owner and viewer are active participants."""
    owner = _user(username="owner", email="owner@example.com")
    viewer = _user(username="viewer", email="viewer@example.com")
    season = _season(primary_set.id, viewer.id)
    participants = [_participant(season_id=season.id, user_id=user.id) for user in (owner, viewer)]
    season_sets = [
        SeasonAdditionalSet(
            id=uuid.uuid4(), season_id=season.id, set_id=set_record.id, position=position
        )
        for position, set_record in enumerate(additional_sets)
    ]
    session = Session(_cancel_cleanup_engine())
    _create_cancel_cleanup_sqlite_tables(session, models=_POOL_WORLD_MODELS)
    layers: list[list[object]] = [
        [owner, viewer, primary_set, *additional_sets, *other_sets],
        [season, *cards],
        [*participants, *season_sets],
    ]
    for layer in layers:
        session.add_all(layer)
        session.flush()
    session.commit()
    return SimpleNamespace(
        db=SQLiteSeasonSession(session), season=season, owner=owner, viewer=viewer
    )


def _store(world: SimpleNamespace, *rows: object) -> None:
    world.db.session.add_all(rows)
    world.db.session.commit()


class _StoringSQLiteSession(SQLiteSeasonSession):
    """Also stores the rows a service adds, so its later reads (the allowance) see them."""

    def add(self, value: object) -> None:
        super().add(value)
        self.session.add(value)


def _read_pool(
    world: SimpleNamespace, *, owner_id: uuid.UUID, limit: int = 100, offset: int = 0
) -> dict[str, Any]:
    page = asyncio.run(
        list_card_pool(
            world.db,
            season_id=world.season.id,
            owner_user_id=owner_id,
            actor_user_id=owner_id,
            limit=limit,
            offset=offset,
        )
    )
    return CardPoolResponse.from_page(page).pool.model_dump(mode="json")


def _pool_rows(pool: dict[str, Any]) -> list[tuple[str, str, str, int, bool]]:
    return [
        (
            item["card"]["name"],
            item["card"]["collector_number"],
            item["finish"],
            item["quantity"],
            item["included_basic_land"],
        )
        for item in pool["items"]
    ]


def test_list_card_pool_includes_one_of_each_season_set_basic_land_after_the_stored_rows() -> None:
    primary_set = _set_record(code="tst", name="Test Set")
    additional_set = _set_record(code="add", name="Additional Set")
    other_set = _set_record(code="oth", name="Other Set")
    stored_card = _card_record(primary_set.id, cmc=None)
    world = _pool_world(
        primary_set,
        additional_sets=(additional_set,),
        other_sets=(other_set,),
        cards=(
            stored_card,
            _basic_land(primary_set, "Plains", "287"),
            _basic_land(primary_set, "Plains", "272"),
            _basic_land(additional_set, "Island", "273"),
            # Snow basics are not basic lands to the deck check, so pools do not include them.
            _basic_land(
                primary_set, "Snow-Covered Forest", "290", type_line="Basic Snow Land — Forest"
            ),
            _basic_land(other_set, "Swamp", "274"),
        ),
    )
    _store(
        world,
        _pool_entry(
            season_id=world.season.id,
            user_id=world.owner.id,
            card_printing_id=stored_card.id,
            quantity=2,
        ),
    )

    pool = _read_pool(world, owner_id=world.owner.id)

    assert _pool_rows(pool) == [
        ("Test Card", "42", "nonfoil", 2, False),
        ("Island", "273", "nonfoil", 1, True),
        ("Plains", "272", "nonfoil", 1, True),
        ("Plains", "287", "nonfoil", 1, True),
    ]
    assert pool["pagination"]["has_more"] is False
    # Each included copy keeps one id across reads.
    included_ids = [item["id"] for item in pool["items"][1:]]
    assert len(set(included_ids)) == 3
    assert included_ids == [item["id"] for item in _read_pool(world, owner_id=world.owner.id)["items"][1:]]
    # Reading never stores the included copies.
    assert world.db.added == []
    assert world.db.commit_count == 0
    assert len(world.db.session.scalars(select(SeasonCardPoolEntry)).all()) == 1


def test_list_card_pool_pages_through_the_stored_rows_then_the_included_basic_lands() -> None:
    set_record = _set_record()
    stored_card = _card_record(set_record.id, cmc=None)
    world = _pool_world(
        set_record,
        cards=(
            stored_card,
            _basic_land(set_record, "Plains", "272"),
            _basic_land(set_record, "Island", "273"),
        ),
    )
    _store(
        world,
        _pool_entry(
            season_id=world.season.id, user_id=world.owner.id, card_printing_id=stored_card.id
        ),
    )

    pages = [_read_pool(world, owner_id=world.owner.id, limit=1, offset=offset) for offset in range(3)]

    assert [(_pool_rows(page), page["pagination"]["has_more"]) for page in pages] == [
        ([("Test Card", "42", "nonfoil", 2, False)], True),
        ([("Island", "273", "nonfoil", 1, True)], True),
        ([("Plains", "272", "nonfoil", 1, True)], False),
    ]


def test_list_card_pool_pages_mix_stored_rows_and_included_basic_lands() -> None:
    set_record = _set_record()
    stored_cards = [
        _card_record(set_record.id, cmc=None, name=name, search_name=name.casefold())
        for name in ("Alpha Card", "Beta Card", "Gamma Card")
    ]
    world = _pool_world(
        set_record,
        cards=(
            *stored_cards,
            _basic_land(set_record, "Plains", "272"),
            _basic_land(set_record, "Island", "273"),
            _basic_land(set_record, "Forest", "276"),
        ),
    )
    _store(
        world,
        *(
            _pool_entry(season_id=world.season.id, user_id=world.owner.id, card_printing_id=card.id)
            for card in stored_cards
        ),
    )
    whole_pool = _read_pool(world, owner_id=world.owner.id)

    pages = {
        offset: _read_pool(world, owner_id=world.owner.id, limit=2, offset=offset)
        for offset in (0, 2, 4, 6, 99)
    }

    assert {
        offset: ([(row[0], row[4]) for row in _pool_rows(page)], page["pagination"]["has_more"])
        for offset, page in pages.items()
    } == {
        0: ([("Alpha Card", False), ("Beta Card", False)], True),
        2: ([("Gamma Card", False), ("Forest", True)], True),
        4: ([("Island", True), ("Plains", True)], False),
        6: ([], False),
        99: ([], False),
    }
    # Together the pages hold the whole pool once each, in order.
    paged_ids = [item["id"] for page in pages.values() for item in page["items"]]
    assert paged_ids == [item["id"] for item in whole_pool["items"]]
    assert len(set(paged_ids)) == 6


class _RecordingSQLiteSession(SQLiteSeasonSession):
    """Also keeps every statement, so a test can read the SQL a read ran."""

    def __init__(self, session: Session) -> None:
        super().__init__(session)
        self.statements: list[Any] = []

    async def execute(self, statement: Any) -> Any:
        self.statements.append(statement)
        return await super().execute(statement)


def test_list_card_pool_pages_a_foil_and_a_nonfoil_of_one_printing_once_each() -> None:
    set_record = _set_record()
    alpha, beta = (
        _card_record(set_record.id, cmc=None, name=name, search_name=name.casefold())
        for name in ("Alpha Card", "Beta Card")
    )
    world = _pool_world(set_record, cards=(alpha, beta))
    world.db = _RecordingSQLiteSession(world.db.session)
    _store(
        world,
        *(
            _pool_entry(
                season_id=world.season.id,
                user_id=world.owner.id,
                card_printing_id=card.id,
                finish=finish,
            )
            for card, finish in (
                (alpha, CardFinish.NONFOIL),
                (beta, CardFinish.NONFOIL),
                (beta, CardFinish.FOIL),
            )
        ),
    )
    whole_pool = _read_pool(world, owner_id=world.owner.id)

    # Beta Card's two finishes are rows 2 and 3, so a page of 2 splits them.
    pages = [_read_pool(world, owner_id=world.owner.id, limit=2, offset=offset) for offset in (0, 2)]
    repeat_pages = [
        _read_pool(world, owner_id=world.owner.id, limit=2, offset=offset) for offset in (0, 2)
    ]

    paged_ids = [item["id"] for page in pages for item in page["items"]]
    assert paged_ids == [item["id"] for item in whole_pool["items"]]
    assert paged_ids == [item["id"] for page in repeat_pages for item in page["items"]]
    assert len(set(paged_ids)) == 3
    assert sorted(row[2] for page in pages for row in _pool_rows(page) if row[0] == "Beta Card") == [
        "foil",
        "nonfoil",
    ]
    # SQLite returns tied rows in one order every time; PostgreSQL needs a unique last sort key.
    pool_query = next(
        str(statement)
        for statement in world.db.statements
        if "FROM season_card_pool_entries JOIN card_printings" in str(statement)
        and "LIMIT" in str(statement)
    )
    assert pool_query.split("ORDER BY ", 1)[1].split("\n LIMIT", 1)[0] == (
        "card_printings.search_name ASC, card_printings.collector_number ASC, "
        "season_card_pool_entries.finish ASC, season_card_pool_entries.id ASC"
    )


def _fallback_world() -> SimpleNamespace:
    primary_set = _set_record(code="stt", name="Star Trek", released_at=date(2026, 11, 14))
    foundations = _set_record(
        code="fdn", name="Foundations", set_type="core", released_at=date(2024, 11, 15)
    )
    older_core = _set_record(code="m21", name="Core Set 2021", set_type="core", released_at=date(2020, 7, 3))
    later_expansion = _set_record(code="nxt", name="Next Set", released_at=date(2026, 12, 5))
    masters = _set_record(code="mst", name="Masters Set", set_type="masters", released_at=date(2026, 1, 9))
    digital = _set_record(code="dig", name="Digital Set", digital=True, released_at=date(2026, 2, 6))
    hidden = _set_record(
        code="hid", name="Hidden Set", is_allowed_for_beta=False, released_at=date(2026, 3, 6)
    )
    no_basics = _set_record(code="nob", name="No Basics Set", released_at=date(2026, 4, 3))
    other_sets = (foundations, older_core, later_expansion, masters, digital, hidden, no_basics)
    candidate_basics = tuple(
        _basic_land(set_record, "Plains", "1")
        for set_record in (older_core, later_expansion, masters, digital, hidden)
    )
    world = _pool_world(
        primary_set,
        other_sets=other_sets,
        cards=(
            _card_record(primary_set.id, cmc=None),
            _card_record(no_basics.id, cmc=None, name="Other Card", search_name="other card"),
            _basic_land(foundations, "Plains", "272"),
            _basic_land(foundations, "Forest", "276"),
            _basic_land(
                foundations, "Snow-Covered Plains", "300", type_line="Basic Snow Land — Plains"
            ),
            *candidate_basics,
        ),
    )
    world.primary_set = primary_set
    return world


def test_list_card_pool_falls_back_to_the_latest_core_or_expansion_basic_lands() -> None:
    world = _fallback_world()

    pool = _read_pool(world, owner_id=world.owner.id)

    assert [(row[0], row[1], row[4]) for row in _pool_rows(pool)] == [
        ("Forest", "276", True),
        ("Plains", "272", True),
    ]
    assert {item["card"]["set"]["code"] for item in pool["items"]} == {"fdn"}


def test_season_detail_names_the_included_basic_land_fallback_set() -> None:
    world = _fallback_world()

    detail = asyncio.run(
        season_shared._build_detail_result(
            world.db,
            season=world.season,
            selected_set=world.primary_set,
            actor_user_id=world.viewer.id,
        )
    )

    response = SeasonDetailResponse.from_result(detail).model_dump(mode="json")
    assert response["included_basic_land_fallback_set"] == {"code": "fdn", "name": "Foundations"}


def test_season_detail_has_no_fallback_set_when_the_season_sets_have_basic_lands() -> None:
    set_record = _set_record()
    world = _pool_world(set_record, cards=(_basic_land(set_record, "Plains", "272"),))

    detail = asyncio.run(
        season_shared._build_detail_result(
            world.db,
            season=world.season,
            selected_set=set_record,
            actor_user_id=world.viewer.id,
        )
    )

    assert SeasonDetailResponse.from_result(detail).included_basic_land_fallback_set is None


def test_a_season_keeps_the_basic_lands_of_its_own_set_taken_out_of_play() -> None:
    # D-118 (#413): the pools keep the season's own basic lands, not a fallback set's.
    own_set = _set_record(code="stt", name="Star Trek", is_allowed_for_beta=False)
    core = _set_record(
        code="fdn", name="Foundations", set_type="core", released_at=date(2024, 11, 15)
    )
    world = _pool_world(
        own_set,
        other_sets=(core,),
        cards=(
            _basic_land(own_set, "Plains", "1", is_allowed_for_beta=False),
            _basic_land(core, "Forest", "276"),
        ),
    )

    pool = _read_pool(world, owner_id=world.owner.id)
    detail = asyncio.run(
        season_shared._build_detail_result(
            world.db, season=world.season, selected_set=own_set, actor_user_id=world.viewer.id
        )
    )

    assert [
        (item["card"]["name"], item["card"]["set"]["code"], item["included_basic_land"])
        for item in pool["items"]
    ] == [("Plains", "stt", True)]
    assert detail.included_basic_land_fallback_set is None


_SCHEDULED_DATES: dict[str, object] = {
    "season_start_date": date(2099, 6, 6),
    "season_end_date": date(2099, 8, 29),
    "playoff_start_date": date(2099, 9, 5),
    "playoff_end_date": date(2099, 9, 12),
}


def _blocked_own_sets_world(
    season_values: dict[str, object], *, additional: bool = False
) -> SimpleNamespace:
    """A season with `season_values` whose base and secondary sets a sync then took out of
    play (D-118).

    The secondary set is a legacy one (no additional-set rows) unless `additional`; `new_set`
    is a set out of play that the season does not have.
    """
    base = _set_record(is_allowed_for_beta=False)
    secondary = _set_record(code="sec", name="Secondary Set", is_allowed_for_beta=False)
    new_set = _set_record(code="new", name="New Set", is_allowed_for_beta=False)
    world = _pool_world(
        base,
        additional_sets=(secondary,) if additional else (),
        other_sets=(new_set,) if additional else (secondary, new_set),
    )
    world.db.session.execute(
        update(Season)
        .where(Season.id == world.season.id)
        .values(secondary_selected_set_id=secondary.id, **season_values)
    )
    world.db.session.commit()
    world.base_set, world.secondary_set, world.new_set = base, secondary, new_set
    return world


def _admin_read(call: Any, world: SimpleNamespace, **kwargs: object) -> Any:
    return asyncio.run(call(world.db, actor_user_id=world.viewer.id, actor_is_admin=True, **kwargs))


_OWN_SET_READS: dict[str, tuple[dict[str, object], Callable[[SimpleNamespace], Any]]] = {
    "season page": (
        {"status": SeasonStatus.SCHEDULED, **_SCHEDULED_DATES},
        lambda world: asyncio.run(
            season_lifecycle.get_season_detail(
                world.db, season_id=world.season.id, actor_user_id=world.viewer.id
            )
        ),
    ),
    "upcoming seasons": (
        {"status": SeasonStatus.SCHEDULED, **_SCHEDULED_DATES},
        lambda world: _admin_read(
            season_lifecycle.list_commissioner_upcoming_seasons, world, limit=10, offset=0
        ).results[0],
    ),
    "draft seasons": (
        {},
        lambda world: _admin_read(
            season_lifecycle.list_commissioner_draft_seasons, world, limit=10, offset=0
        ).results[0],
    ),
    "season focus": (
        {"status": SeasonStatus.SCHEDULED, **_SCHEDULED_DATES},
        lambda world: _admin_read(season_dashboard.get_commissioner_season_focus, world).detail,
    ),
    "commissioner dashboard": (
        {"status": SeasonStatus.SCHEDULED, **_SCHEDULED_DATES},
        lambda world: _admin_read(season_dashboard.get_commissioner_dashboard, world).detail,
    ),
    "archive": (
        {"status": SeasonStatus.COMPLETED},
        lambda world: _admin_read(
            season_lifecycle.archive_season, world, season_id=world.season.id
        ),
    ),
    "finish catch-up": (
        {"status": SeasonStatus.ACTIVE, "catch_up": True},
        lambda world: _admin_read(
            season_lifecycle.finish_catch_up, world, season_id=world.season.id
        ),
    ),
}


@pytest.mark.parametrize(
    ("season_values", "read"), list(_OWN_SET_READS.values()), ids=list(_OWN_SET_READS)
)
def test_a_season_keeps_its_own_sets_taken_out_of_play(
    season_values: dict[str, object], read: Callable[[SimpleNamespace], Any]
) -> None:
    # D-118 (#413): a season's own sets count as held, so its pages and actions keep working.
    world = _blocked_own_sets_world(season_values)

    detail = read(world)

    assert detail.selected_set.id == world.base_set.id
    assert [item.id for item in detail.additional_selected_sets] == [world.secondary_set.id]


def _save_season_settings(world: SimpleNamespace, **changes: Any) -> Any:
    """Saves the season's settings with `changes`, as an admin."""
    season = world.season
    settings: dict[str, Any] = {
        "selected_set_id": season.selected_set_id,
        "secondary_selected_set_id": season.secondary_selected_set_id,
        "name": None,
        "season_start_date": season.season_start_date,
        "week_start_day": season.week_start_day,
        "business_timezone": season.business_timezone,
        "season_end_date": season.season_end_date,
        "playoff_start_date": season.playoff_start_date,
        "playoff_end_date": season.playoff_end_date,
        "playoff_slots": season.playoff_slots,
        "participant_limit": season.participant_limit,
        "deck_minimum_size": season.deck_minimum_size,
        "initial_pack_count": season.initial_pack_count,
        "season_pack_count": season.season_pack_count,
        "secondary_season_pack_count": season.secondary_season_pack_count,
        "max_copies_per_card": season.max_copies_per_card,
        "settings_version": season.updated_at,
    }
    return asyncio.run(
        season_lifecycle.update_season_settings(
            world.db,
            season_id=season.id,
            actor_user_id=world.viewer.id,
            actor_is_admin=True,
            **{**settings, **changes},
        )
    )


def _save_season_sets(
    world: SimpleNamespace, selected_set_id: uuid.UUID, *additional_set_ids: uuid.UUID
) -> Any:
    """Saves the season's settings unchanged except for its sets."""
    return _save_season_settings(
        world,
        selected_set_id=selected_set_id,
        secondary_selected_set_id=additional_set_ids[0] if additional_set_ids else None,
        additional_selected_set_ids=list(additional_set_ids),
        secondary_season_pack_count=0,
    )


@pytest.mark.parametrize("additional", [True, False], ids=["additional set", "legacy set"])
def test_season_settings_save_keeps_the_seasons_own_sets_taken_out_of_play(
    additional: bool,
) -> None:
    world = _blocked_own_sets_world(_SCHEDULED_DATES, additional=additional)

    detail = _save_season_sets(world, world.base_set.id, world.secondary_set.id)

    assert detail.selected_set.id == world.base_set.id
    assert [item.id for item in detail.additional_selected_sets] == [world.secondary_set.id]


@pytest.mark.parametrize("change", ["base set", "added set"])
def test_season_settings_still_refuse_picking_a_new_set_out_of_play(change: str) -> None:
    world = _blocked_own_sets_world(_SCHEDULED_DATES, additional=True)
    sets = (
        (world.new_set.id, world.secondary_set.id)
        if change == "base set"
        else (world.base_set.id, world.secondary_set.id, world.new_set.id)
    )

    with pytest.raises(season_shared.SelectedSetNotFoundError):
        _save_season_sets(world, *sets)


def _running_pack_world(
    *,
    days_since_start: int,
    pool_cards: int = 0,
    pre_week_one_cards: int = 0,
    additional_sets: tuple[ScryfallSet, ...] = (),
    **season_values: object,
) -> SimpleNamespace:
    """An active season `days_since_start` days in (#459). The owner holds `pool_cards` cards and
    saved `pre_week_one_cards` of them in Pre-Week 1; the viewer holds one pack, saved there."""
    set_record = _set_record()
    # SQLite stores cmc as text, so a Decimal could not be read back.
    card = _card_record(set_record.id, cmc=None)
    world = _pool_world(set_record, additional_sets=additional_sets, cards=(card,))
    start = season_shared._business_today() - timedelta(days=days_since_start)
    values: dict[str, object] = {
        "status": SeasonStatus.ACTIVE,
        "season_start_date": start,
        "season_end_date": start + timedelta(weeks=8, days=-1),
        "playoff_start_date": start + timedelta(weeks=9),
        "playoff_end_date": start + timedelta(weeks=10),
    }
    world.db.session.execute(
        update(Season).where(Season.id == world.season.id).values(**{**values, **season_values})
    )
    rows: list[object] = []
    for user_id, cards, saved_cards in (
        (world.owner.id, pool_cards, pre_week_one_cards),
        (world.viewer.id, 14, 14),
    ):
        if cards:
            rows.append(
                _pool_entry(
                    season_id=world.season.id,
                    user_id=user_id,
                    card_printing_id=card.id,
                    quantity=cards,
                )
            )
        if saved_cards:
            rows.append(
                SeasonCardPoolWeeklyIntakeEntry(
                    id=uuid.uuid4(),
                    season_id=world.season.id,
                    user_id=user_id,
                    week_number=1,
                    card_printing_id=card.id,
                    finish=CardFinish.NONFOIL,
                    quantity_delta=saved_cards,
                    entry_type="player_add",
                    created_by_user_id=user_id,
                    created_at=datetime(2026, 6, 9, 12, 0, tzinfo=UTC),
                )
            )
    _store(world, *rows)
    return world


def _pack_notices(world: SimpleNamespace) -> list[tuple[uuid.UUID, str | None]]:
    return sorted(
        (item.user_id, item.body) for item in world.db.added if isinstance(item, Notification)
    )


def test_raising_a_running_seasons_season_packs_grows_every_players_season_cap() -> None:
    # #459: Season 4 goes from 15 to 16 season packs well after its start date.
    world = _running_pack_world(days_since_start=20, pool_cards=84)

    def owner_allowance() -> Any:
        return asyncio.run(
            get_weekly_intake_allowance(
                world.db, season_id=world.season.id, actor_user_id=world.owner.id, week_number=1
            )
        )

    before = owner_allowance()
    detail = _save_season_settings(world, season_pack_count=16)
    after = owner_allowance()

    assert detail.season.season_pack_count == 16
    assert (before.season_card_cap, before.season_remaining_cards) == (210, 126)
    assert (after.season_card_cap, after.season_remaining_cards) == (224, 140)
    audit_logs = [item for item in world.db.added if isinstance(item, AuditLog)]
    assert [log.metadata_json for log in audit_logs] == [
        {
            "changed_fields": ["season_pack_count"],
            "pack_changes": {"season_pack_count": {"old": 15, "new": 16}},
        }
    ]
    assert _pack_notices(world) == sorted(
        (user.id, "Season packs changed from 15 to 16.") for user in (world.owner, world.viewer)
    )
    notice = next(item for item in world.db.added if isinstance(item, Notification))
    assert (notice.type, notice.season_id, notice.metadata_json["season_name"]) == (
        NotificationType.SEASON_SETTINGS_UPDATED,
        world.season.id,
        world.season.name,
    )


def test_season_packs_go_no_lower_than_the_largest_pool() -> None:
    # 160 cards fill 11 packs and part of a 12th.
    world = _running_pack_world(days_since_start=20, pool_cards=160)

    with pytest.raises(season_shared.SeasonValidationError) as raised:
        _save_season_settings(world, season_pack_count=11)

    assert raised.value.code == "season_pack_count_below_pool"
    assert raised.value.message == (
        "Season packs can't go below 12: a player already has 12 packs' worth of cards."
    )
    assert world.season.season_pack_count == 15
    detail = _save_season_settings(world, season_pack_count=12)
    assert (detail.season.season_pack_count, detail.min_season_pack_count) == (12, 12)


# The floor counts the rows the Season Pool lists, as the Weekly Add's season cap does (#461):
# not a card outside the season's sets, nor a row with no copies left (#335).
def test_season_packs_floor_counts_only_the_season_pool_rows() -> None:
    # 160 cards fill 11 packs and part of a 12th.
    world = _running_pack_world(days_since_start=20, pool_cards=160)
    outside_set = _set_record(code="out", name="Outside Set")
    outside_card = _card_record(outside_set.id, cmc=None, collector_number="7")
    no_copies_card = _card_record(world.season.selected_set_id, cmc=None, collector_number="8")
    _store(world, outside_set)
    _store(world, outside_card, no_copies_card)
    _store(
        world,
        *(
            _pool_entry(
                season_id=world.season.id,
                user_id=world.owner.id,
                card_printing_id=card_id,
                quantity=quantity,
            )
            for card_id, quantity in ((outside_card.id, 30), (no_copies_card.id, 0))
        ),
    )

    detail = _save_season_settings(world, season_pack_count=12)

    assert (detail.season.season_pack_count, detail.min_season_pack_count) == (12, 12)


def test_initial_packs_change_in_round_one_down_to_the_largest_saved_pre_week_one() -> None:
    # Round 1 ends tomorrow; the owner saved 5 packs' worth in Pre-Week 1.
    world = _running_pack_world(days_since_start=6, pool_cards=70, pre_week_one_cards=70)

    with pytest.raises(season_shared.SeasonValidationError) as raised:
        _save_season_settings(world, initial_pack_count=4)

    assert raised.value.code == "initial_pack_count_below_saved"
    assert raised.value.message == (
        "Initial packs can't go below 5: a player already saved 5 packs' worth of cards "
        "in Pre-Week 1."
    )
    assert _save_season_settings(world, initial_pack_count=5).season.initial_pack_count == 5
    assert _save_season_settings(world, initial_pack_count=7).season.initial_pack_count == 7
    assert {body for _, body in _pack_notices(world)} == {
        "Initial packs changed from 6 to 5.",
        "Initial packs changed from 5 to 7.",
    }


@pytest.mark.parametrize("catch_up", [False, True], ids=["round 1 ended", "catch-up"])
def test_initial_packs_lock_once_pre_week_one_closes_unless_catch_up_keeps_it_open(
    catch_up: bool,
) -> None:
    world = _running_pack_world(days_since_start=7, catch_up=catch_up)

    if catch_up:
        assert _save_season_settings(world, initial_pack_count=7).season.initial_pack_count == 7
        return
    with pytest.raises(season_shared.SeasonValidationError) as raised:
        _save_season_settings(world, initial_pack_count=7)
    assert raised.value.code == "initial_pack_count_locked"
    assert raised.value.message == "Initial packs cannot be changed after Pre-Week 1 closes."


def test_initial_packs_still_stay_within_season_packs_in_a_running_season() -> None:
    world = _running_pack_world(days_since_start=3)

    with pytest.raises(season_shared.SeasonValidationError) as raised:
        _save_season_settings(world, initial_pack_count=16)

    assert raised.value.code == "invalid_pack_counts"


def test_additional_season_packs_change_in_a_running_season() -> None:
    secondary = _set_record(code="sec", name="Secondary Set")
    world = _running_pack_world(
        days_since_start=20,
        additional_sets=(secondary,),
        secondary_selected_set_id=secondary.id,
    )

    detail = _save_season_settings(world, secondary_season_pack_count=3)

    assert detail.season.secondary_season_pack_count == 3
    assert {body for _, body in _pack_notices(world)} == {
        "Additional season packs changed from 0 to 3."
    }


def test_an_archived_season_still_refuses_pack_changes() -> None:
    world = _running_pack_world(days_since_start=20, status=SeasonStatus.ARCHIVED)

    with pytest.raises(season_shared.SeasonValidationError) as raised:
        _save_season_settings(world, season_pack_count=16)

    assert raised.value.code == "season_archived"
    assert _pack_notices(world) == []


@pytest.mark.parametrize(
    ("days_since_start", "initial_locked"), [(6, False), (7, True)], ids=["round 1", "after"]
)
def test_season_detail_names_the_lowest_pack_counts_allowed_now(
    days_since_start: int, initial_locked: bool
) -> None:
    world = _running_pack_world(
        days_since_start=days_since_start, pool_cards=160, pre_week_one_cards=70
    )

    detail = asyncio.run(
        season_shared._build_detail_result(
            world.db, season=world.season, selected_set=None, actor_user_id=world.viewer.id
        )
    )

    response = SeasonDetailResponse.from_result(detail).model_dump(mode="json")
    assert (
        response["min_season_pack_count"],
        response["min_initial_pack_count"],
        response["initial_pack_count_locked"],
    ) == (12, 5, initial_locked)


def test_publish_still_refuses_a_draft_whose_set_is_out_of_play() -> None:
    world = _blocked_own_sets_world(_SCHEDULED_DATES)

    with pytest.raises(season_shared.SelectedSetNotFoundError):
        _admin_read(season_lifecycle.publish_season, world, season_id=world.season.id)


def _draft_with_three_sets(*, third_set_in_play: bool) -> SimpleNamespace:
    """A draft on a base set with a secondary and a third additional set."""
    secondary = _set_record(code="sec", name="Secondary Set")
    third = _set_record(code="thd", name="Third Set", is_allowed_for_beta=third_set_in_play)
    world = _pool_world(_set_record(), additional_sets=(secondary, third))
    world.db.session.execute(
        update(Season)
        .where(Season.id == world.season.id)
        .values(
            secondary_selected_set_id=secondary.id,
            secondary_season_pack_count=1,
            **_SCHEDULED_DATES,
        )
    )
    world.db.session.commit()
    return world


def _publish(world: SimpleNamespace) -> Any:
    return _admin_read(season_lifecycle.publish_season, world, season_id=world.season.id)


def test_publish_rejects_blocked_nonsecondary_additional_set() -> None:
    # #413 review F2: every additional set must be in play to publish, not only the first.
    world = _draft_with_three_sets(third_set_in_play=False)

    with pytest.raises(season_shared.SelectedSetNotFoundError):
        _publish(world)

    world.db.session.expire_all()
    assert world.db.session.get(Season, world.season.id).status is SeasonStatus.DRAFT


def test_publish_accepts_additional_sets_all_in_play() -> None:
    world = _draft_with_three_sets(third_set_in_play=True)

    assert _publish(world).season.status is SeasonStatus.SCHEDULED


def _make_world_card_a_plains(world: SimpleNamespace) -> None:
    world.db.session.execute(
        update(CardPrinting)
        .where(CardPrinting.id == world.card.id)
        .values(name="Plains", search_name="plains", type_line="Basic Land — Plains")
    )
    world.db.session.commit()


def test_included_basic_land_stays_out_of_the_weekly_add_allowance_and_the_profile_vault() -> None:
    # The same world as test_weekly_intake_bye_pack_stops_at_the_season_card_limit, with
    # the pool's card a basic Plains: the included copy changes none of its numbers.
    world = _bye_world(a_pool_cards=205, a_week_cards={3: 5})
    _make_world_card_a_plains(world)
    player_id = world.players["a"]

    pool = _read_pool(world, owner_id=player_id)
    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db, season_id=world.season.id, actor_user_id=player_id, week_number=3
        )
    )

    assert [(row[0], row[3], row[4]) for row in _pool_rows(pool)] == [
        ("Plains", 205, False),
        ("Plains", 1, True),
    ]
    assert allowance.allowance_cards == 10
    assert allowance.submitted_cards == 5
    assert allowance.remaining_cards == 5
    assert allowance.season_remaining_cards == 5
    assert world.db.session.scalars(select(ProfileVaultEntry)).all() == []


def test_weekly_add_pick_of_an_included_basic_land_adds_to_its_row_beside_the_included_copy() -> None:
    world = _bye_world(a_pool_cards=1)
    _make_world_card_a_plains(world)
    player_id = world.players["a"]

    asyncio.run(
        record_weekly_intake(
            world.db,
            season_id=world.season.id,
            actor_user_id=player_id,
            week_number=2,
            card_printing_id=world.card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=1,
            now=datetime(2026, 6, 10, 16, 0, tzinfo=UTC),
        )
    )

    assert [(row[0], row[3], row[4]) for row in _pool_rows(_read_pool(world, owner_id=player_id))] == [
        ("Plains", 2, False),
        ("Plains", 1, True),
    ]


def test_pool_edit_of_an_included_basic_land_changes_only_the_stored_row() -> None:
    world = _bye_world(a_pool_cards=2)
    _make_world_card_a_plains(world)
    owner_id = world.players["a"]

    asyncio.run(
        update_card_pool_entry(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["b"],
            actor_global_roles=(GlobalRole.ADMIN,),
            owner_user_id=owner_id,
            card_printing_id=world.card.id,
            finish=CardFinish.NONFOIL,
            quantity=0,
            expected_quantity=2,
        )
    )

    # The stored row leaves the pool at 0 (#335); the included copy stays.
    assert [(row[0], row[3], row[4]) for row in _pool_rows(_read_pool(world, owner_id=owner_id))] == [
        ("Plains", 1, True),
    ]


def _bye_world(
    *,
    a_pool_cards: int = 0,
    a_week_cards: dict[int, int] | None = None,
    round_one_result: SeasonMatchResultStatus | None = SeasonMatchResultStatus.CONFIRMED,
    round_one_entered: bool = True,
    a_round_three_bye: bool = False,
) -> SimpleNamespace:
    """Round 1 (Jun 1-7): A loses to B, unless that result is still missing or not final, and
    C has the bye. Round 2 (Jun 8-14): A has the bye. The regular season ends there, unless
    a_round_three_bye gives A a second bye in round 3 (Jun 15-21).

    A pending or disputed round 1 result has B's entry (B won), unless round_one_entered is
    False: a reset result waiting for a new entry. A published playoff schedule gives B a
    round 3 bye, which earns no pack.
    """
    set_record = _set_record()
    # The SQLite test tables store Numeric as TEXT, which cannot read a Decimal back.
    card = _card_record(set_record.id, cmc=None)
    players = {name: uuid.uuid4() for name in ("a", "b", "c")}
    users = [
        _user(id=user_id, username=name, email=f"{name}@example.com")
        for name, user_id in players.items()
    ]
    season = _season(set_record.id, players["a"], status=SeasonStatus.ACTIVE)
    participants = {
        name: _participant(season_id=season.id, user_id=user_id)
        for name, user_id in players.items()
    }
    regular = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
    )
    playoff = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.PLAYOFF,
        status=SeasonScheduleStatus.PUBLISHED,
    )
    rounds = [
        SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            round_number=round_number,
            label=f"Week {round_number}",
            round_start_date=season.season_start_date,
        )
        for schedule, round_number in (
            (regular, 1),
            (regular, 2),
            (playoff, 3),
            *([(regular, 3)] if a_round_three_bye else []),
        )
    ]
    round_one_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular.id,
        round_id=rounds[0].id,
        status=(
            SeasonMatchStatus.CANCELLED
            if round_one_result is SeasonMatchResultStatus.CANCELLED
            else SeasonMatchStatus.SCHEDULED
        ),
        is_bye=False,
        player_one_user_id=players["a"],
        player_two_user_id=players["b"],
    )
    byes = [
        SeasonMatch(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=round_record.schedule_id,
            round_id=round_record.id,
            is_bye=True,
            bye_participant_id=participants[name].id,
            bye_user_id=players[name],
        )
        for round_record, name in zip(
            rounds, ("c", "a", "b", *(["a"] if a_round_three_bye else [])), strict=True
        )
    ]
    rows: list[object] = []
    if round_one_result is not None:
        rows.extend(
            _result_rows(round_one_match, round_one_result, players["b"], round_one_entered)
        )
    if a_pool_cards:
        rows.append(
            _pool_entry(
                season_id=season.id,
                user_id=players["a"],
                card_printing_id=card.id,
                quantity=a_pool_cards,
            )
        )
    rows.extend(
        SeasonCardPoolWeeklyIntakeEntry(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=players["a"],
            week_number=week_number,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=quantity,
            entry_type="player_add",
            created_by_user_id=players["a"],
            created_at=datetime(2026, 6, 9, 12, 0, tzinfo=UTC),
        )
        for week_number, quantity in (a_week_cards or {}).items()
    )
    session = Session(_cancel_cleanup_engine())
    _create_cancel_cleanup_sqlite_tables(session, models=_POOL_WORLD_MODELS)
    # The models declare no relationship(), so each layer is flushed before rows that use it.
    layers: list[list[object]] = [
        [*users, set_record],
        [season, card],
        [*participants.values(), regular, playoff],
        [*rounds],
        [round_one_match, *byes],
        rows,
    ]
    for layer in layers:
        session.add_all(layer)
        session.flush()
    session.commit()
    return SimpleNamespace(
        db=SQLiteSeasonSession(session),
        season=season,
        card=card,
        players=players,
        schedules={"regular": regular, "playoff": playoff},
        rounds=rounds,
        round_one_match=round_one_match,
    )


def _result_rows(
    match: SeasonMatch,
    status: SeasonMatchResultStatus,
    winner_user_id: uuid.UUID,
    entered: bool = True,
) -> list[object]:
    """A match's result: a final one names its winner; a pending or disputed one names it in
    the entry of its current attempt (none when not entered)."""
    final = status in (SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.FORFEIT)
    result = SeasonMatchResult(
        season_id=match.season_id,
        schedule_id=match.schedule_id,
        match_id=match.id,
        status=status,
        attempt_number=1,
        winner_user_id=winner_user_id if final else None,
    )
    if final or status is SeasonMatchResultStatus.CANCELLED or not entered:
        return [result]
    entry = SeasonResultSubmission(
        season_id=match.season_id,
        schedule_id=match.schedule_id,
        match_id=match.id,
        user_id=winner_user_id,
        attempt_number=1,
        kind=SeasonResultSubmissionKind.ENTRY,
        winner_user_id=winner_user_id,
        player_one_game_wins=2,
        player_two_game_wins=1,
    )
    return [result, entry]


def _add_match(
    world: SimpleNamespace,
    players: tuple[str, str],
    round_number: int,
    *,
    playoff: bool = False,
    status: SeasonMatchStatus = SeasonMatchStatus.SCHEDULED,
    agreed_on: date | None = None,
    agreed_at: datetime | None = None,
    entered_winner: str | None = None,
) -> SeasonMatch:
    """Adds a regular-season or playoff match to a _bye_world; entered_winner enters its result
    (pending) with that player winning."""
    schedule = world.schedules["playoff" if playoff else "regular"]
    session: Session = world.db.session
    round_record = next(
        (
            record
            for record in world.rounds
            if record.schedule_id == schedule.id and record.round_number == round_number
        ),
        None,
    )
    if round_record is None:
        round_record = SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            round_number=round_number,
            label=f"Week {round_number}",
            round_start_date=world.season.season_start_date,
        )
        world.rounds.append(round_record)
        session.add(round_record)
        session.flush()
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        status=status,
        is_bye=False,
        player_one_user_id=world.players[players[0]],
        player_two_user_id=world.players[players[1]],
        agreed_match_date=agreed_on,
        agreed_match_time_at=agreed_at,
    )
    session.add(match)
    session.flush()
    if entered_winner is not None:
        session.add_all(
            _result_rows(match, SeasonMatchResultStatus.PENDING, world.players[entered_winner])
        )
    session.commit()
    return match


# Stored week 1 is Pre-Week 1, the initial packs; stored week N + 1 is Week N, the packs from the
# round N result or the round N bye (#451).
@pytest.mark.parametrize(
    ("player", "week_number", "allowance_cards", "bye_cards"),
    [
        ("a", 1, 84, 0),  # Pre-Week 1: the 6 initial packs
        ("c", 1, 84, 0),  # a round 1 bye adds nothing to Pre-Week 1
        ("c", 2, 14, 14),  # Week 1: the round 1 bye pack
        ("a", 2, 28, 0),  # Week 1: 2 packs for the round 1 loss, and no bye pack
        ("b", 2, 14, 0),  # Week 1: 1 pack for the round 1 win
        ("a", 3, 14, 14),  # Week 2: the round 2 bye pack
        ("b", 3, 0, 0),  # no round 2 match
        ("b", 4, 0, 0),  # a playoff bye earns no pack
    ],
)
def test_weekly_intake_allowance_gives_a_round_n_bye_pack_in_week_n(
    player: str, week_number: int, allowance_cards: int, bye_cards: int
) -> None:
    world = _bye_world()

    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players[player],
            week_number=week_number,
        )
    )

    assert allowance.allowance_cards == allowance_cards
    assert allowance.remaining_cards == allowance_cards
    assert allowance.eligible is (allowance_cards > 0)
    assert allowance.bye_cards == bye_cards


def test_weekly_intake_allowance_gives_no_bye_pack_for_a_cancelled_bye() -> None:
    world = _bye_world()
    world.db.session.execute(
        update(SeasonMatch)
        .where(SeasonMatch.bye_user_id == world.players["a"])
        .values(status=SeasonMatchStatus.CANCELLED)
    )
    world.db.session.commit()

    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["a"],
            week_number=3,
        )
    )

    assert allowance.allowance_cards == 0


def test_weekly_intake_bye_pack_stops_at_the_season_card_limit() -> None:
    # 205 of the 210 season cards are in the pool, 5 of them added in A's bye week. 10 were left
    # when that week began, so its 14-card bye pack stops at 10.
    world = _bye_world(a_pool_cards=205, a_week_cards={3: 5})

    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["a"],
            week_number=3,
        )
    )

    assert allowance.allowance_cards == 10
    assert allowance.submitted_cards == 5
    assert allowance.remaining_cards == 5
    assert allowance.season_remaining_cards == 5
    assert allowance.eligible is True
    # The season limit trims the week's total; the allowance still names the bye pack.
    assert allowance.bye_cards == 14


def test_weekly_add_saves_the_bye_week_allowance_and_rejects_one_pack_more() -> None:
    # A's Week 2 (stored week 3) is its round 2 bye pack alone.
    world = _bye_world()
    player_id = world.players["a"]
    week_two = datetime(2026, 6, 10, 16, 0, tzinfo=UTC)

    def add(quantity_delta: int) -> WeeklyIntakeResult:
        return asyncio.run(
            record_weekly_intake(
                world.db,
                season_id=world.season.id,
                actor_user_id=player_id,
                week_number=3,
                card_printing_id=world.card.id,
                finish=CardFinish.NONFOIL,
                quantity_delta=quantity_delta,
                now=week_two,
            )
        )

    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=player_id,
            week_number=3,
            now=week_two,
        )
    )
    with pytest.raises(CardPoolValidationError) as one_pack_more:
        add(14 + 14)
    saved = add(14)

    assert (allowance.allowance_cards, allowance.bye_cards) == (14, 14)
    assert one_pack_more.value.code == "weekly_intake_allowance_exceeded"
    assert saved.intake_entry.quantity_delta == 14


def test_a_changed_winner_moves_the_weeks_allowance_and_keeps_the_cards_added() -> None:
    # B entered the round 1 result as B's win, and A added 20 cards for the loss's two packs.
    world = _bye_world(round_one_result=SeasonMatchResultStatus.PENDING, a_week_cards={2: 20})
    in_round_two = datetime(2026, 6, 10, 16, 0, tzinfo=UTC)

    def allowance(player: str) -> card_pool_services.WeeklyIntakeAllowance:
        return asyncio.run(
            get_weekly_intake_allowance(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.players[player],
                week_number=2,
                now=in_round_two,
            )
        )

    assert (allowance("a").allowance_cards, allowance("b").allowance_cards) == (28, 14)
    # The commissioner corrects it to A's win: the allowances follow the result.
    world.db.session.execute(
        update(SeasonMatchResult).values(
            status=SeasonMatchResultStatus.CONFIRMED, winner_user_id=world.players["a"]
        )
    )
    world.db.session.commit()
    after = allowance("a")

    assert (after.allowance_cards, allowance("b").allowance_cards) == (14, 28)
    # The 20 cards stay (D-146); the week is 6 over, so it takes no more.
    assert (after.submitted_cards, after.remaining_cards, after.eligible) == (20, 0, False)
    with pytest.raises(CardPoolValidationError) as one_more:
        asyncio.run(
            record_weekly_intake(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.players["a"],
                week_number=2,
                card_printing_id=world.card.id,
                finish=CardFinish.NONFOIL,
                quantity_delta=1,
                now=in_round_two,
            )
        )
    assert one_more.value.code == "weekly_intake_allowance_exceeded"


def _week_one_allowance(
    world: SimpleNamespace, player: str
) -> card_pool_services.WeeklyIntakeAllowance:
    return asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players[player],
            week_number=2,
        )
    )


@pytest.mark.parametrize(
    ("player", "first_packs", "second_winner", "packs"),
    [
        # Both row orders: A's loss is stored before its win, B's win before its loss.
        ("a", 2, "a", 3),
        ("b", 1, "c", 3),
        ("b", 1, "b", 2),  # two wins
        ("a", 2, "c", 4),  # two losses
    ],
)
def test_two_results_in_one_round_allow_the_packs_both_earn(
    player: str, first_packs: int, second_winner: str, packs: int
) -> None:
    # B beat A in round 1, and the commissioner moved a second match, vs C, into it (#812).
    world = _bye_world()
    second = _add_match(world, (player, "c"), 1)
    owner = world.players[player]

    def packs_earned(through_round: int) -> int:
        return asyncio.run(
            card_pool_services.load_packs_earned(
                world.db, season=world.season, owner_user_ids=[owner], through_round=through_round
            )
        )[owner]

    # The first entered result opens Week 1 with its own packs.
    assert _week_one_allowance(world, player).allowance_cards == first_packs * 14
    assert _save_weekly_add(world, player, 2, datetime(2026, 6, 3, 16, 0, tzinfo=UTC)) is None

    world.db.session.add_all(
        _result_rows(second, SeasonMatchResultStatus.PENDING, world.players[second_winner])
    )
    world.db.session.commit()

    assert _week_one_allowance(world, player).allowance_cards == packs * 14
    assert packs_earned(1) - packs_earned(0) == packs


def test_the_season_card_limit_still_stops_the_packs_of_two_results() -> None:
    # A lost and won in round 1, with 5 season cards left.
    world = _bye_world(a_pool_cards=205)
    _add_match(world, ("a", "c"), 1, entered_winner="a")

    def add(quantity_delta: int) -> WeeklyIntakeResult:
        return asyncio.run(
            record_weekly_intake(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.players["a"],
                week_number=2,
                card_printing_id=world.card.id,
                finish=CardFinish.NONFOIL,
                quantity_delta=quantity_delta,
                now=datetime(2026, 6, 10, 16, 0, tzinfo=UTC),
            )
        )

    allowance = _week_one_allowance(world, "a")
    with pytest.raises(CardPoolValidationError) as one_card_more:
        add(6)

    assert (allowance.allowance_cards, allowance.season_remaining_cards) == (42, 5)
    assert one_card_more.value.code == "season_card_limit_exceeded"
    assert add(5).intake_entry.quantity_delta == 5


def test_a_bye_and_a_match_in_one_round_allow_the_bye_pack_and_the_results_packs() -> None:
    world = _bye_world()
    # C has the round 1 bye; a match moved into round 1 gives C a loss as well.
    match = _add_match(world, ("b", "c"), 1)
    before = _week_one_allowance(world, "c")
    world.db.session.add_all(
        _result_rows(match, SeasonMatchResultStatus.PENDING, world.players["b"])
    )
    world.db.session.commit()
    after = _week_one_allowance(world, "c")

    assert (before.allowance_cards, before.bye_cards) == (14, 14)
    assert (after.allowance_cards, after.bye_cards) == (42, 14)


def test_a_cancelled_match_adds_no_packs_to_the_other_match_of_its_round() -> None:
    world = _bye_world()
    cancelled = _add_match(world, ("a", "c"), 1, status=SeasonMatchStatus.CANCELLED)
    world.db.session.add_all(
        _result_rows(cancelled, SeasonMatchResultStatus.CANCELLED, world.players["a"])
    )
    world.db.session.commit()

    assert _week_one_allowance(world, "a").allowance_cards == 28


def test_weekly_intake_rejects_a_bye_week_save_over_the_season_card_limit() -> None:
    # 10 season cards are left, so A's 14-card bye week stops at 10.
    world = _bye_world(a_pool_cards=200)
    player_id = world.players["a"]
    week_two = datetime(2026, 6, 10, 16, 0, tzinfo=UTC)

    def save_over_the_season_limit(week_number: int, quantity_delta: int) -> str:
        with pytest.raises(CardPoolValidationError) as exc_info:
            asyncio.run(
                record_weekly_intake(
                    world.db,
                    season_id=world.season.id,
                    actor_user_id=player_id,
                    week_number=week_number,
                    card_printing_id=world.card.id,
                    finish=CardFinish.NONFOIL,
                    quantity_delta=quantity_delta,
                    now=week_two,
                )
            )
        return exc_info.value.code

    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=player_id,
            week_number=3,
        )
    )

    assert allowance.allowance_cards == 10
    assert allowance.season_remaining_cards == 10
    # The season limit cut the bye week short, so that is the limit the save hits.
    assert save_over_the_season_limit(3, 11) == "season_card_limit_exceeded"
    # Week 1 (stored week 2, 28 cards for the loss) has no bye: the weekly limit is reported first.
    assert save_over_the_season_limit(2, 29) == "weekly_intake_allowance_exceeded"


def test_weekly_intake_allowance_reads_a_huge_week_number_without_building_its_date() -> None:
    world = _bye_world()

    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["a"],
            week_number=1_000_000,
        )
    )

    assert allowance.allowance_cards == 0
    assert allowance.eligible is False


def _save_weekly_add(
    world: SimpleNamespace, player: str, week_number: int, now: datetime
) -> str | None:
    """Saves one card as the player's Weekly Add for a stored week: the error code, or None."""
    try:
        asyncio.run(
            card_pool_services.upsert_weekly_submission(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.players[player],
                week_number=week_number,
                items=[
                    {"card_printing_id": world.card.id, "finish": CardFinish.NONFOIL, "quantity": 1}
                ],
                version=card_pool_services.weekly_submission_version({}),
                now=now,
            )
        )
    except CardPoolValidationError as exc:
        return exc.code
    return None


@pytest.mark.parametrize(
    ("round_one_result", "entered", "opens"),
    [
        # The first entered result opens the week; it needn't be confirmed (D-154).
        (SeasonMatchResultStatus.PENDING, True, True),
        (SeasonMatchResultStatus.DISPUTED, True, True),
        # A commissioner's dispute resolution confirms the result too.
        (SeasonMatchResultStatus.CONFIRMED, True, True),
        (SeasonMatchResultStatus.FORFEIT, True, True),
        # A reset result waits for its new entry.
        (SeasonMatchResultStatus.PENDING, False, False),
        # A cancelled match gives no packs, so its week never opens.
        (SeasonMatchResultStatus.CANCELLED, True, False),
        (None, True, False),
    ],
)
def test_week_one_opens_once_the_round_one_result_is_entered(
    round_one_result: SeasonMatchResultStatus | None, entered: bool, opens: bool
) -> None:
    world = _bye_world(round_one_result=round_one_result, round_one_entered=entered)
    in_round_one = datetime(2026, 6, 3, 16, 0, tzinfo=UTC)

    # B's Week 1 is stored week 2: its pack for the round 1 win.
    assert _save_weekly_add(world, "b", 2, in_round_one) == (
        None if opens else "weekly_intake_not_open"
    )


def test_week_one_locks_at_12_am_new_york_on_the_next_matchs_agreed_date() -> None:
    world = _bye_world()
    # B's next match, round 2 vs C, is agreed for Jun 10 with no time (D-155).
    _add_match(world, ("b", "c"), 2, agreed_on=date(2026, 6, 10))

    # 03:59 UTC on Jun 10 is still 11:59 PM on Jun 9 in New York.
    assert _save_weekly_add(world, "b", 2, datetime(2026, 6, 10, 3, 59, tzinfo=UTC)) is None
    assert (
        _save_weekly_add(world, "b", 2, datetime(2026, 6, 10, 4, 0, tzinfo=UTC))
        == "weekly_intake_window_closed"
    )


def test_week_one_stays_open_until_the_next_match_has_an_agreed_date_or_a_result() -> None:
    world = _bye_world()
    next_match = _add_match(world, ("b", "c"), 2)
    long_after = datetime(2026, 8, 30, 16, 0, tzinfo=UTC)

    # Neither an agreed date nor a result: no date deadline (D-154).
    assert _save_weekly_add(world, "b", 2, long_after) is None
    # A result entered locks it, though the agreed date is still ahead.
    world.db.session.execute(
        update(SeasonMatch)
        .where(SeasonMatch.id == next_match.id)
        .values(agreed_match_date=date(2026, 9, 5))
    )
    world.db.session.add_all(
        _result_rows(next_match, SeasonMatchResultStatus.PENDING, world.players["c"])
    )
    world.db.session.commit()
    assert _save_weekly_add(world, "b", 2, long_after) == "weekly_intake_window_closed"


def test_a_cancelled_next_match_leaves_the_week_open_until_the_match_after_it() -> None:
    world = _bye_world()
    _add_match(
        world, ("b", "c"), 2, status=SeasonMatchStatus.CANCELLED, agreed_on=date(2026, 6, 10)
    )
    later = datetime(2026, 6, 20, 16, 0, tzinfo=UTC)

    # The cancelled match locks nothing, though its agreed date has passed.
    assert _save_weekly_add(world, "b", 2, later) is None
    # The match after it does: here B's first playoff match (round 3 is B's playoff bye).
    _add_match(world, ("a", "b"), 4, playoff=True, agreed_on=date(2026, 6, 20))
    assert _save_weekly_add(world, "b", 2, later) == "weekly_intake_window_closed"


def test_pre_week_one_opens_on_the_league_start_date() -> None:
    world = _bye_world()

    # 03:59 UTC on Jun 1 is still May 31 in New York, the day before the start.
    assert (
        _save_weekly_add(world, "a", 1, datetime(2026, 6, 1, 3, 59, tzinfo=UTC))
        == "weekly_intake_not_open"
    )
    assert _save_weekly_add(world, "a", 1, datetime(2026, 6, 1, 4, 0, tzinfo=UTC)) is None


def test_a_round_one_bye_opens_with_pre_week_one_and_both_lock_when_the_next_match_starts() -> (
    None
):
    world = _bye_world()
    # C's next match: round 2 vs B, agreed for Jun 10.
    _add_match(world, ("b", "c"), 2, agreed_on=date(2026, 6, 10))

    # C's Week 1 (stored week 2) is its round 1 bye pack, open from the start date.
    assert _save_weekly_add(world, "c", 2, datetime(2026, 6, 1, 16, 0, tzinfo=UTC)) is None
    # Pre-Week 1 stays open past round 1 with it; both lock when C's next match starts.
    for week_number in (1, 2):
        assert (
            _save_weekly_add(world, "c", week_number, datetime(2026, 6, 10, 3, 59, tzinfo=UTC))
            is None
        )
        assert (
            _save_weekly_add(world, "c", week_number, datetime(2026, 6, 10, 4, 0, tzinfo=UTC))
            == "weekly_intake_window_closed"
        )


def test_the_last_regular_season_weeks_lock_when_the_first_playoff_match_starts() -> None:
    in_round_one = datetime(2026, 6, 3, 16, 0, tzinfo=UTC)
    no_result = _bye_world(round_one_result=None)
    world = _bye_world()
    # A has no regular-season match after round 1; its first playoff match is vs C on Jun 17.
    _add_match(world, ("a", "c"), 3, playoff=True, agreed_on=date(2026, 6, 17))

    # A's Week 2 (stored week 3) is its round 2 bye pack: it waits on the round 1 result.
    assert _save_weekly_add(no_result, "a", 3, in_round_one) == "weekly_intake_not_open"
    assert _save_weekly_add(world, "a", 3, in_round_one) is None
    # Week 1 and the bye week lock with the first playoff match (D-154).
    for week_number in (2, 3):
        assert (
            _save_weekly_add(world, "a", week_number, datetime(2026, 6, 17, 3, 59, tzinfo=UTC))
            is None
        )
        assert (
            _save_weekly_add(world, "a", week_number, datetime(2026, 6, 17, 4, 0, tzinfo=UTC))
            == "weekly_intake_window_closed"
        )


def _window_error(
    season: Season, rounds: card_pool_services._PlayerRounds, week_number: int, now: datetime
) -> str | None:
    try:
        card_pool_services._ensure_player_weekly_intake_window_open(
            season=season, rounds=rounds, week_number=week_number, timestamp=now
        )
    except CardPoolValidationError as exc:
        return exc.code
    return None


def test_a_week_locks_at_the_next_matchs_agreed_time_or_its_first_entered_result() -> None:
    season = _season(_set_record().id, uuid.uuid4())
    # Week 1 (stored week 2) opened with the round 1 result; round 2 is agreed for 7:30 PM in
    # New York on Jun 10.
    agreed = card_pool_services._MatchStart(
        agreed_date=date(2026, 6, 10), agreed_time_at=datetime(2026, 6, 10, 23, 30, tzinfo=UTC)
    )
    rounds = card_pool_services._PlayerRounds(
        results=frozenset({1}), matches=frozenset({1, 2}), starts={2: agreed}
    )
    played_early = card_pool_services._PlayerRounds(
        results=frozenset({1, 2}),
        matches=frozenset({1, 2}),
        starts={2: card_pool_services._MatchStart(
            agreed_date=agreed.agreed_date, agreed_time_at=agreed.agreed_time_at, entered=True
        )},
    )

    # The agreed time locks it, not the start of the agreed date.
    assert _window_error(season, rounds, 2, datetime(2026, 6, 10, 23, 29, tzinfo=UTC)) is None
    assert (
        _window_error(season, rounds, 2, datetime(2026, 6, 10, 23, 30, tzinfo=UTC))
        == "weekly_intake_window_closed"
    )
    # A match played early locks it when its result is entered.
    assert (
        _window_error(season, played_early, 2, datetime(2026, 6, 9, 16, 0, tzinfo=UTC))
        == "weekly_intake_window_closed"
    )
    # A season that ended locks every week, open or not (D-154).
    season.status = SeasonStatus.COMPLETED
    assert (
        _window_error(season, rounds, 2, datetime(2026, 6, 9, 16, 0, tzinfo=UTC))
        == "weekly_intake_window_closed"
    )


def _match_row(
    player: uuid.UUID,
    round_number: int,
    *,
    agreed_on: date | None = None,
    agreed_at: datetime | None = None,
    entered: bool = False,
    cancelled: bool = False,
) -> tuple[object, ...]:
    """The player's regular-season match, as _player_matches reads it. SQLite drops the time zone
    of a stored agreed time, so the tests with one build the rows."""
    return (
        SeasonScheduleKind.REGULAR_SEASON,
        round_number,
        uuid.uuid4(),
        False,
        None,
        player,
        uuid.uuid4(),
        SeasonMatchStatus.CANCELLED if cancelled else SeasonMatchStatus.SCHEDULED,
        SeasonMatchResultStatus.CONFIRMED if entered else None,
        None,
        agreed_on,
        agreed_at,
    )


_JUN_10_EVENING = datetime(2026, 6, 10, 23, 30, tzinfo=UTC)
_JUN_10_MIDNIGHT = datetime(2026, 6, 10, 4, 0, tzinfo=UTC)  # 12:00 AM in New York


@pytest.mark.parametrize("reverse", [False, True])
@pytest.mark.parametrize(
    ("round_two", "closes_at", "closes_with"),
    [
        # One match, as before.
        ([{"agreed_at": _JUN_10_EVENING}], _JUN_10_EVENING, "agreed_time"),
        # Two agreed times: the earlier one.
        (
            [{"agreed_at": _JUN_10_EVENING}, {"agreed_at": _JUN_10_EVENING + timedelta(days=2)}],
            _JUN_10_EVENING,
            "agreed_time",
        ),
        # A match with nothing agreed doesn't hide the other's time.
        ([{"agreed_at": _JUN_10_EVENING}, {}], _JUN_10_EVENING, "agreed_time"),
        # A date without a time starts at 12:00 AM New York, before a time that day.
        (
            [{"agreed_on": date(2026, 6, 10)}, {"agreed_at": _JUN_10_EVENING}],
            _JUN_10_MIDNIGHT,
            "agreed_date",
        ),
        (
            [{"agreed_on": date(2026, 6, 11)}, {"agreed_at": _JUN_10_EVENING}],
            _JUN_10_EVENING,
            "agreed_time",
        ),
        # The same moment both ways reads as the agreed time, in either row order.
        (
            [{"agreed_on": date(2026, 6, 10)}, {"agreed_at": _JUN_10_MIDNIGHT}],
            _JUN_10_MIDNIGHT,
            "agreed_time",
        ),
        # A cancelled match locks nothing.
        (
            [{"agreed_on": date(2026, 6, 10), "cancelled": True}, {"agreed_at": _JUN_10_EVENING}],
            _JUN_10_EVENING,
            "agreed_time",
        ),
        # Nothing agreed or entered: the week stays open.
        ([{}, {}], None, "next_match"),
    ],
)
def test_a_week_locks_at_the_earliest_agreed_start_of_the_next_rounds_matches(
    round_two: list[dict[str, Any]], closes_at: datetime | None, closes_with: str, reverse: bool
) -> None:
    season = _season(_set_record().id, uuid.uuid4())
    player = uuid.uuid4()
    rows = [_match_row(player, 1, entered=True), *(_match_row(player, 2, **m) for m in round_two)]
    rounds = card_pool_services._player_rounds(rows[::-1] if reverse else rows, player, {})

    # What the page shows for Week 1 (stored week 2).
    close = card_pool_services._week_close(season=season, rounds=rounds, week_number=2)
    assert (close.closes_at, close.closes_with) == (closes_at, closes_with)
    if closes_at is None:
        assert _window_error(season, rounds, 2, datetime(2026, 8, 30, 16, 0, tzinfo=UTC)) is None
        return
    assert _window_error(season, rounds, 2, closes_at - timedelta(minutes=1)) is None
    assert _window_error(season, rounds, 2, closes_at) == "weekly_intake_window_closed"


@pytest.mark.parametrize("entered_first", [False, True])
@pytest.mark.parametrize("entered_agreed_on", [None, date(2026, 6, 12)])
def test_a_week_locks_once_either_match_of_the_next_round_has_a_result(
    entered_agreed_on: date | None, entered_first: bool
) -> None:
    world = _bye_world()
    in_round_two = datetime(2026, 6, 9, 16, 0, tzinfo=UTC)
    # B's round 2 matches: vs A with a result, before its agreed date if it has one, and vs C,
    # agreed for Jun 11 and not played.
    matches: list[tuple[tuple[str, str], dict[str, Any]]] = [
        (("a", "b"), {"agreed_on": entered_agreed_on, "entered_winner": "a"}),
        (("b", "c"), {"agreed_on": date(2026, 6, 11)}),
    ]
    for players, match in matches if entered_first else matches[::-1]:
        _add_match(world, players, 2, **match)

    assert _save_weekly_add(world, "b", 2, in_round_two) == "weekly_intake_window_closed"


def test_consecutive_byes_open_with_the_last_result_and_lock_when_the_next_match_starts() -> None:
    season = _season(_set_record().id, uuid.uuid4())
    # A match in round 1, byes in rounds 2 and 3, the next match in round 4, at 7 PM on Jun 24.
    starts = {
        4: card_pool_services._MatchStart(
            agreed_date=date(2026, 6, 24), agreed_time_at=datetime(2026, 6, 24, 23, 0, tzinfo=UTC)
        )
    }
    waiting = card_pool_services._PlayerRounds(
        byes=frozenset({2, 3}), matches=frozenset({1, 4}), starts=starts
    )
    played = card_pool_services._PlayerRounds(
        byes=frozenset({2, 3}), results=frozenset({1}), matches=frozenset({1, 4}), starts=starts
    )

    in_round_two = datetime(2026, 6, 10, 16, 0, tzinfo=UTC)
    # Week 1 and the bye Weeks 2 and 3 (stored weeks 2 to 4) wait on the round 1 result.
    assert [_window_error(season, waiting, week, in_round_two) for week in (2, 3, 4)] == [
        "weekly_intake_not_open"
    ] * 3
    assert [_window_error(season, played, week, in_round_two) for week in (2, 3, 4, 5)] == [
        None,
        None,
        None,
        "weekly_intake_not_open",
    ]
    for week_number in (2, 3, 4):
        assert (
            _window_error(season, played, week_number, datetime(2026, 6, 24, 22, 59, tzinfo=UTC))
            is None
        )
        assert (
            _window_error(season, played, week_number, datetime(2026, 6, 24, 23, 0, tzinfo=UTC))
            == "weekly_intake_window_closed"
        )


def test_a_bye_after_a_cancelled_match_opens_at_the_cancellation() -> None:
    # A's round 1 match is cancelled; A has the round 2 bye.
    world = _bye_world(round_one_result=SeasonMatchResultStatus.CANCELLED)
    in_round_one = datetime(2026, 6, 3, 16, 0, tzinfo=UTC)

    # The cancelled match is over, so A's bye week (Week 2, stored week 3) opens; the cancelled
    # match's own week offers no packs and stays shut (AID-329).
    assert _save_weekly_add(world, "a", 3, in_round_one) is None
    assert _save_weekly_add(world, "a", 2, in_round_one) == "weekly_intake_not_open"
    # Pre-Week 1 is unaffected: open now, closed once round 1 ends.
    assert _save_weekly_add(world, "a", 1, in_round_one) is None
    assert (
        _save_weekly_add(world, "a", 1, datetime(2026, 6, 8, 4, 0, tzinfo=UTC))
        == "weekly_intake_window_closed"
    )
    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["a"],
            week_number=1,
            now=in_round_one,
        )
    )
    # A has no later match, so the bye week stays open until A's first playoff match.
    assert [
        (week.week_number, week.closes_at, week.closes_with) for week in allowance.open_weeks
    ] == [
        (1, _league_midnight(date(2026, 6, 8)), "round_end"),
        (3, None, "first_playoff_match"),
    ]


def test_a_bye_after_a_round_without_a_match_opens_with_the_week_before() -> None:
    season = _season(_set_record().id, uuid.uuid4())
    # A match in round 1, no match in round 2, a bye in round 3, the next match in round 4,
    # agreed for Jun 24 with no time.
    starts = {4: card_pool_services._MatchStart(agreed_date=date(2026, 6, 24))}
    waiting = card_pool_services._PlayerRounds(
        byes=frozenset({3}), matches=frozenset({1, 4}), starts=starts
    )
    played = card_pool_services._PlayerRounds(
        byes=frozenset({3}), results=frozenset({1}), matches=frozenset({1, 4}), starts=starts
    )
    # No match in round 1, a bye in round 2, a match in round 3.
    late_start = card_pool_services._PlayerRounds(byes=frozenset({2}), matches=frozenset({3}))

    in_round_two = datetime(2026, 6, 10, 16, 0, tzinfo=UTC)
    # The bye week (Week 3, stored week 4) waits on the round 1 result, past the empty round 2,
    # whose own week offers no packs (AID-329).
    assert _window_error(season, waiting, 4, in_round_two) == "weekly_intake_not_open"
    assert [_window_error(season, played, week, in_round_two) for week in (2, 3, 4)] == [
        None,
        "weekly_intake_not_open",
        None,
    ]
    # Week 1 and the bye week stay open until the next match starts: 12:00 AM on Jun 24.
    for week_number in (2, 4):
        assert (
            _window_error(season, played, week_number, datetime(2026, 6, 24, 3, 59, tzinfo=UTC))
            is None
        )
        assert (
            _window_error(season, played, week_number, datetime(2026, 6, 24, 4, 0, tzinfo=UTC))
            == "weekly_intake_window_closed"
        )
    # With no round 1 match, the round 2 bye week opens with Pre-Week 1 on the start date.
    assert (
        _window_error(season, late_start, 3, datetime(2026, 6, 1, 3, 59, tzinfo=UTC))
        == "weekly_intake_not_open"
    )
    assert _window_error(season, late_start, 3, datetime(2026, 6, 1, 4, 0, tzinfo=UTC)) is None


def _league_midnight(day: date) -> datetime:
    return datetime.combine(day, time(), tzinfo=ZoneInfo("America/New_York"))


_FIRST_PLAYOFF = "first_playoff_match"


@pytest.mark.parametrize(
    ("player", "now", "open_weeks", "locked_weeks"),
    [
        # Before the start date nothing is open.
        ("a", datetime(2026, 5, 31, 16, 0, tzinfo=UTC), [], []),
        # B's Week 1 opens with the round 1 result, before Pre-Week 1 closes with round 1. B has
        # no later match yet, so Week 1 stays open until B's first playoff match.
        (
            "b",
            datetime(2026, 6, 3, 16, 0, tzinfo=UTC),
            [(1, _league_midnight(date(2026, 6, 8)), "round_end"), (2, None, _FIRST_PLAYOFF)],
            [],
        ),
        # C's round 1 bye keeps Pre-Week 1 open with its bye week until C's next match.
        (
            "c",
            datetime(2026, 6, 3, 16, 0, tzinfo=UTC),
            [(1, None, _FIRST_PLAYOFF), (2, None, _FIRST_PLAYOFF)],
            [],
        ),
        # A's Pre-Week 1 locked when round 1 ended: it stays listed, locked.
        (
            "a",
            datetime(2026, 6, 10, 16, 0, tzinfo=UTC),
            [(2, None, _FIRST_PLAYOFF), (3, None, _FIRST_PLAYOFF)],
            [1],
        ),
    ],
)
def test_weekly_intake_allowance_lists_the_players_open_and_locked_weeks(
    player: str,
    now: datetime,
    open_weeks: list[tuple[int, datetime | None, str]],
    locked_weeks: list[int],
) -> None:
    world = _bye_world()

    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players[player],
            week_number=1,
            now=now,
        )
    )

    assert [
        (week.week_number, week.closes_at, week.closes_with) for week in allowance.open_weeks
    ] == open_weeks
    # Every open week here still has its whole allowance left.
    assert all(week.eligible and week.submitted_cards == 0 for week in allowance.open_weeks)
    assert [week.week_number for week in allowance.locked_weeks] == locked_weeks


@pytest.mark.parametrize(
    ("agreed", "closes_at", "closes_with"),
    [
        (
            card_pool_services._MatchStart(
                agreed_date=date(2026, 6, 10),
                agreed_time_at=datetime(2026, 6, 10, 23, 30, tzinfo=UTC),
            ),
            datetime(2026, 6, 10, 23, 30, tzinfo=UTC),
            "agreed_time",
        ),
        (
            card_pool_services._MatchStart(agreed_date=date(2026, 6, 10)),
            _league_midnight(date(2026, 6, 10)),
            "agreed_date",
        ),
        (card_pool_services._MatchStart(), None, "next_match"),
    ],
)
def test_an_open_week_closes_when_its_next_match_starts(
    monkeypatch: pytest.MonkeyPatch,
    agreed: card_pool_services._MatchStart,
    closes_at: datetime | None,
    closes_with: str,
) -> None:
    world = _bye_world(a_week_cards={1: 3})
    # A's round 1 result is in; A's next match is in round 2, as agreed.
    rounds = card_pool_services._PlayerRounds(
        results=frozenset({1}), matches=frozenset({1, 2}), starts={2: agreed}
    )

    async def load_rounds(*args: object, **kwargs: object) -> card_pool_services._PlayerRounds:
        return rounds

    monkeypatch.setattr(card_pool_services, "_load_player_rounds", load_rounds)

    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["a"],
            week_number=2,
            now=datetime(2026, 6, 9, 16, 0, tzinfo=UTC),
        )
    )

    assert [
        (week.week_number, week.closes_at, week.closes_with) for week in allowance.open_weeks
    ] == [(2, closes_at, closes_with)]
    # Pre-Week 1 locked when round 1 ended; it lists the cards saved to it.
    assert [(week.week_number, week.submitted_cards) for week in allowance.locked_weeks] == [
        (1, 3)
    ]


def test_a_locked_week_reads_its_picks_but_refuses_a_save() -> None:
    world = _bye_world(a_week_cards={1: 3})
    after_round_one = datetime(2026, 6, 10, 16, 0, tzinfo=UTC)

    submission = asyncio.run(
        card_pool_services.get_weekly_submission(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["a"],
            week_number=1,
        )
    )

    assert [(item.card.id, item.quantity) for item in submission.items] == [(world.card.id, 3)]
    assert [week.week_number for week in submission.allowance.locked_weeks] == [1]
    assert _save_weekly_add(world, "a", 1, after_round_one) == "weekly_intake_window_closed"


def test_catch_up_lists_every_week_up_to_the_current_one_as_open(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _bye_world(a_week_cards={1: 3})
    world.db.session.execute(update(Season).values(catch_up=True))
    world.db.session.commit()
    calls: Counter[str] = Counter()
    for name in ("_weekly_intake_allowance_for_owner", "_load_owner_season_pool_total"):
        real = getattr(card_pool_services, name)

        async def counted(*args: Any, _real: Any = real, _name: str = name, **kwargs: Any) -> Any:
            calls[_name] += 1
            return await _real(*args, **kwargs)

        monkeypatch.setattr(card_pool_services, name, counted)

    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["a"],
            week_number=1,
            now=datetime(2026, 6, 17, 16, 0, tzinfo=UTC),
        )
    )

    # Round 3: catch-up alone keeps Pre-Week 1 open (no close time); Week 1 and the bye week
    # are open by their own rule too, until A's first playoff match.
    assert [
        (week.week_number, week.closes_at, week.closes_with, week.submitted_cards)
        for week in allowance.open_weeks
    ] == [
        (1, None, "catch_up", 3),
        (2, None, _FIRST_PLAYOFF, 0),
        (3, None, _FIRST_PLAYOFF, 0),
    ]
    assert allowance.locked_weeks == ()
    # The requested week's allowance and the season total are read once, not again per week.
    assert calls == {"_weekly_intake_allowance_for_owner": 3, "_load_owner_season_pool_total": 1}


_AFTER_THE_PLAYOFFS = datetime(2026, 9, 20, 16, 0, tzinfo=UTC)


def _ended_in_catch_up_world() -> SimpleNamespace:
    """A _bye_world season that ended while still in catch-up: its cards are Vault copies."""
    world = _bye_world()
    world.db.session.execute(
        update(Season).values(
            status=SeasonStatus.COMPLETED, catch_up=True, catch_up_finished_at=None
        )
    )
    world.db.session.commit()
    return world


def test_an_ended_season_in_catch_up_takes_no_weekly_add_save() -> None:
    world = _ended_in_catch_up_world()

    # Catch-up would keep Pre-Week 1 open, but the pool moved to the Vaults at the end (#919).
    with pytest.raises(CardPoolValidationError) as exc_info:
        asyncio.run(
            card_pool_services.upsert_weekly_submission(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.players["a"],
                week_number=1,
                items=[
                    {
                        "card_printing_id": world.card.id,
                        "finish": CardFinish.NONFOIL,
                        "quantity": 1,
                    }
                ],
                version=card_pool_services.weekly_submission_version({}),
                now=_AFTER_THE_PLAYOFFS,
            )
        )

    assert exc_info.value.code == "weekly_intake_window_closed"


def test_an_ended_season_in_catch_up_lists_its_opened_weeks_as_locked() -> None:
    world = _ended_in_catch_up_world()

    allowance = asyncio.run(
        get_weekly_intake_allowance(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["a"],
            week_number=1,
            now=_AFTER_THE_PLAYOFFS,
        )
    )

    # Pre-Week 1, and A's weeks its round 1 result and round 2 bye opened (#919).
    assert allowance.open_weeks == ()
    assert [week.week_number for week in allowance.locked_weeks] == [1, 2, 3]


def test_record_weekly_intake_rejects_season_card_cap_overage() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id, initial_pack_count=6, season_pack_count=6)
    participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(
        execute_results=[[season], [participant], [], [], [(card, set_record)], [0], [83]]
    )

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
                quantity_delta=2,
                now=datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "season_card_limit_exceeded"
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_record_weekly_intake_rejects_card_outside_selected_set() -> None:
    actor = _user()
    selected_set = _set_record()
    other_set = _set_record(code="oth", name="Other Set")
    season = _season(selected_set.id, actor.id)
    participant = _participant(season_id=season.id, user_id=actor.id)
    other_card = _card_record(other_set.id)
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [participant],
            [_round_row(1, actor.id, SeasonMatchResultStatus.CONFIRMED)],
            # Their reopened weeks: none (#871).
            [],
            [(other_card, other_set)],
            [],
        ]
    )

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
    db = FakeCardPoolSession(execute_results=[[season], [participant], [], []])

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
            [profile_entry],
            [5],
            [],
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


@pytest.mark.parametrize(
    ("personal_quantity", "sync_action", "total_quantity"),
    [(0, "deleted", 0), (3, "updated", 3)],
)
def test_record_commissioner_weekly_adjustment_syncs_profile_at_zero_floor(
    personal_quantity: int,
    sync_action: str,
    total_quantity: int,
) -> None:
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
        personal_quantity=personal_quantity,
        season_floor_quantity=2,
    )
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [actor_participant],
            [owner_participant],
            [(card, set_record)],
            [pool_entry],
            # The owner's rounds and open Weekly Add picks: none (#537).
            [],
            # Their reopened weeks: none (#871).
            [],
            [],
            [],
            [profile_entry],
            [0],
            [],
            [],
        ]
    )

    asyncio.run(
        record_commissioner_weekly_adjustment(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            owner_user_id=owner.id,
            week_number=1,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=-2,
            request_id="weekly-adjustment-3",
            now=datetime(2026, 6, 9, 12, 0, tzinfo=UTC),
        )
    )

    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    deleted_profile_stack = any(
        "DELETE FROM profile_vault_entries" in str(statement)
        for statement in db.executed_statements
    )
    assert pool_entry.quantity == 0
    assert profile_entry.season_floor_quantity == (2 if sync_action == "deleted" else 0)
    assert deleted_profile_stack is (sync_action == "deleted")
    assert audit_logs[0].metadata_json["season_floor_quantity"] == 0
    assert audit_logs[0].metadata_json["profile_sync_action"] == sync_action
    assert audit_logs[0].metadata_json["profile_personal_quantity"] == personal_quantity
    assert audit_logs[0].metadata_json["profile_total_quantity"] == total_quantity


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
            [],
            [4],
            # The Vault row insert's RETURNING: the row was inserted.
            [uuid.uuid4()],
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
            expected_quantity=0,
            request_id="request-234",
        )
    )

    created_entries = [item for item in db.added if isinstance(item, SeasonCardPoolEntry)]
    (profile_entry,) = _inserted_vault_rows(db)
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.entry is created_entries[0]
    assert created_entries[0].user_id == owner.id
    assert created_entries[0].quantity == 4
    assert profile_entry["user_id"] == owner.id
    assert profile_entry["card_printing_id"] == card.id
    assert profile_entry["season_floor_quantity"] == 4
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
            [profile_entry],
            [1],
            [],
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
            expected_quantity=0,
        )
    )

    assert result.entry.user_id == owner.id
    assert profile_entry.season_floor_quantity == 1
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_update_card_pool_entry_records_profile_sync_metadata_for_floor_drop() -> None:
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
    pool_entry = _pool_entry(
        season_id=season.id,
        user_id=owner.id,
        card_printing_id=card.id,
        quantity=2,
    )
    profile_entry = _profile_entry(
        user_id=owner.id,
        card_printing_id=card.id,
        personal_quantity=3,
        season_floor_quantity=2,
    )
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [actor_participant],
            [owner_participant],
            [(card, set_record)],
            [pool_entry],
            # The owner's rounds and open Weekly Add picks: none (#537).
            [],
            # Their reopened weeks: none (#871).
            [],
            [],
            [profile_entry],
            [1],
            [],
        ]
    )

    asyncio.run(
        update_card_pool_entry(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            owner_user_id=owner.id,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity=1,
            expected_quantity=2,
            request_id="request-345",
        )
    )

    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert profile_entry.personal_quantity == 3
    assert profile_entry.season_floor_quantity == 1
    assert audit_logs[0].metadata_json == {
        "owner_user_id": str(owner.id),
        "card_printing_id": str(card.id),
        "finish": "nonfoil",
        "quantity": 1,
        "season_floor_quantity": 1,
        "elevated_edit": True,
        "profile_sync_action": "updated",
        "profile_personal_quantity": 3,
        "profile_total_quantity": 4,
    }


def test_update_card_pool_entry_deletes_season_only_profile_stack_at_zero_floor() -> None:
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
    pool_entry = _pool_entry(
        season_id=season.id,
        user_id=owner.id,
        card_printing_id=card.id,
        quantity=1,
    )
    profile_entry = _profile_entry(
        user_id=owner.id,
        card_printing_id=card.id,
        personal_quantity=0,
        season_floor_quantity=1,
    )
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [actor_participant],
            [owner_participant],
            [(card, set_record)],
            [pool_entry],
            # The owner's rounds and open Weekly Add picks: none (#537).
            [],
            # Their reopened weeks: none (#871).
            [],
            [],
            [],
            [profile_entry],
            [0],
            [],
            [],
        ]
    )

    asyncio.run(
        update_card_pool_entry(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_global_roles=(),
            owner_user_id=owner.id,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity=0,
            expected_quantity=1,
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
                expected_quantity=0,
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
                expected_quantity=0,
            )
        )

    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_update_card_pool_entry_rejects_card_outside_selected_set() -> None:
    actor = _user()
    owner = _user(username="owner", email="owner@example.com")
    selected_set = _set_record()
    other_set = _set_record(code="oth", name="Other Set")
    season = _season(selected_set.id, actor.id)
    actor_participant = _participant(
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    owner_participant = _participant(season_id=season.id, user_id=owner.id)
    other_card = _card_record(other_set.id)
    db = FakeCardPoolSession(
        execute_results=[
            [season],
            [actor_participant],
            [owner_participant],
            [(other_card, other_set)],
            [],
        ]
    )

    with pytest.raises(CardPoolValidationError) as exc_info:
        asyncio.run(
            update_card_pool_entry(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                actor_global_roles=(),
                owner_user_id=owner.id,
                card_printing_id=other_card.id,
                finish=CardFinish.NONFOIL,
                quantity=1,
                expected_quantity=0,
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


def _breakdown_world() -> SimpleNamespace:
    """A pool world beside a removed player, an outsider and an Admin who is no participant."""
    primary_set = _set_record(code="tst", name="Test Set")
    additional_set = _set_record(code="add", name="Additional Set")
    other_set = _set_record(code="oth", name="Other Set")

    def card(set_record: ScryfallSet, number: int, rarity: str | None) -> CardPrinting:
        # The SQLite test tables store Numeric as TEXT, which cannot read a Decimal back.
        return _card_record(set_record.id, collector_number=str(number), rarity=rarity, cmc=None)

    cards = SimpleNamespace(
        common=card(primary_set, 1, "common"),
        uncommon=card(additional_set, 2, "uncommon"),
        rare=card(primary_set, 3, "rare"),
        mythic=card(primary_set, 4, "mythic"),
        mythic_rare=card(primary_set, 5, "Mythic Rare"),
        special=card(primary_set, 6, "special"),
        unrated=card(primary_set, 7, None),
        other_set_rare=card(other_set, 8, "rare"),
    )
    world = _pool_world(
        primary_set,
        additional_sets=(additional_set,),
        other_sets=(other_set,),
        cards=(*vars(cards).values(), _basic_land(primary_set, "Plains", "287")),
    )
    world.removed = _user(username="removed", email="removed@example.com")
    world.outsider = _user(username="outsider", email="outsider@example.com")
    world.admin = _user(username="admin", email="admin@example.com")
    _store(world, world.removed, world.outsider, world.admin)
    removed_participant = _participant(season_id=world.season.id, user_id=world.removed.id)
    removed_participant.status = SeasonParticipantStatus.REMOVED

    def entry(
        user: User,
        card: CardPrinting,
        quantity: int,
        finish: CardFinish = CardFinish.NONFOIL,
    ) -> SeasonCardPoolEntry:
        return _pool_entry(
            season_id=world.season.id,
            user_id=user.id,
            card_printing_id=card.id,
            finish=finish,
            quantity=quantity,
        )

    _store(
        world,
        removed_participant,
        entry(world.owner, cards.common, 2),
        entry(world.owner, cards.common, 1, CardFinish.FOIL),
        entry(world.owner, cards.uncommon, 3),
        entry(world.owner, cards.rare, 1),
        entry(world.owner, cards.mythic, 1),
        entry(world.owner, cards.mythic_rare, 2),
        entry(world.owner, cards.special, 1),
        entry(world.owner, cards.unrated, 1),
        # Outside the season's sets, so the card-pool read leaves it out too.
        entry(world.owner, cards.other_set_rare, 5),
        entry(world.removed, cards.common, 4),
    )
    return world


def _read_breakdown(
    world: SimpleNamespace,
    *,
    actor: User,
    roles: tuple[GlobalRole, ...] = (),
    season_id: uuid.UUID | None = None,
    week: int | None = None,
) -> dict[uuid.UUID, dict[str, int]]:
    rows = asyncio.run(
        card_pool_services.list_card_pool_breakdown(
            world.db,
            season_id=season_id or world.season.id,
            actor_user_id=actor.id,
            actor_global_roles=roles,
            week=week,
        )
    )
    return {
        row.user_id: {
            "common": row.common,
            "uncommon": row.uncommon,
            "rare": row.rare,
            "mythic": row.mythic,
            "total": row.total,
        }
        for row in rows
    }


def test_card_pool_breakdown_counts_each_rarity_per_player() -> None:
    world = _breakdown_world()

    breakdown = _read_breakdown(world, actor=world.viewer)

    # The included basic land and the other set's card are not counted; special and unrated
    # cards count only in the total, as the Season page counted them (#424).
    assert breakdown == {
        world.owner.id: {"common": 3, "uncommon": 3, "rare": 1, "mythic": 3, "total": 12},
        world.viewer.id: {"common": 0, "uncommon": 0, "rare": 0, "mythic": 0, "total": 0},
    }
    # Reading never writes.
    assert world.db.added == []
    assert world.db.commit_count == 0


@pytest.mark.parametrize(
    ("viewer_name", "roles", "readable_names"),
    [
        ("viewer", (), {"owner", "viewer"}),
        ("admin", (GlobalRole.ADMIN,), {"owner", "viewer"}),
        ("outsider", (), set()),
        ("removed", (), set()),
    ],
)
def test_card_pool_breakdown_lists_exactly_the_pools_the_card_pool_read_allows(
    viewer_name: str,
    roles: tuple[GlobalRole, ...],
    readable_names: set[str],
) -> None:
    world = _breakdown_world()
    viewer = getattr(world, viewer_name)
    players = {
        name: getattr(world, name).id
        for name in ("owner", "viewer", "removed", "outsider", "admin")
    }
    # A week never changes whose pool the card-pool read shows either (#655).
    for pool_week in (None, 1):
        readable_through_card_pool_read: set[str] = set()
        for name, owner_id in players.items():
            try:
                asyncio.run(
                    list_card_pool(
                        world.db,
                        season_id=world.season.id,
                        owner_user_id=owner_id,
                        actor_user_id=viewer.id,
                        actor_global_roles=roles,
                        limit=100,
                        offset=0,
                        week=pool_week,
                    )
                )
            except CardPoolNotFoundError:
                continue
            readable_through_card_pool_read.add(name)
        assert readable_through_card_pool_read == readable_names

    # A week changes the counts, never whose pools show (#499).
    for week in (None, 1):
        if not readable_names:
            # The card-pool read refuses this viewer for the whole season; so does the breakdown.
            with pytest.raises(CardPoolNotFoundError):
                _read_breakdown(world, actor=viewer, roles=roles, week=week)
            continue
        breakdown = _read_breakdown(world, actor=viewer, roles=roles, week=week)
        assert set(breakdown) == {players[name] for name in readable_names}


def test_card_pool_breakdown_refuses_an_unknown_season_like_the_card_pool_read() -> None:
    world = _breakdown_world()

    with pytest.raises(CardPoolNotFoundError):
        _read_breakdown(world, actor=world.viewer, season_id=uuid.uuid4())


def _weekly_breakdown_world(
    *, early_bye_add: bool = False, rare_finish: CardFinish = CardFinish.NONFOIL
) -> SimpleNamespace:
    """_bye_world, with A's pool built over three Weekly Add weeks and one commissioner edit.

    Pre-Week 1 (stored week 1) adds two rares, Week 1 (stored 2) a common, and Week 2 (stored 3)
    a third rare and takes the common out again. The commissioner's direct edit added the mythic,
    which records no week. Round N starts N - 1 weeks after the season (Jun 1, 8, 15).

    With early_bye_add, A also has a round 3 bye, and its week (Week 3, stored 4) opened with
    Week 2's (#451): A has added an uncommon there already.

    rare_finish FOIL: after Week 2's add, A changed all three non-foil rares to foil (#334).
    """
    world = _bye_world(a_round_three_bye=early_bye_add)
    for round_record in world.rounds:
        round_record.round_start_date = world.season.season_start_date + timedelta(
            weeks=round_record.round_number - 1
        )
    a = world.players["a"]
    common = _card_record(world.card.set_id, collector_number="43", rarity="common", cmc=None)
    mythic = _card_record(world.card.set_id, collector_number="44", rarity="mythic", cmc=None)
    uncommon = _card_record(world.card.set_id, collector_number="45", rarity="uncommon", cmc=None)

    def intake(
        week_number: int, card: CardPrinting, quantity_delta: int
    ) -> SeasonCardPoolWeeklyIntakeEntry:
        return SeasonCardPoolWeeklyIntakeEntry(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=a,
            week_number=week_number,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=quantity_delta,
            entry_type="player_add",
            created_by_user_id=a,
            created_at=datetime(2026, 6, 9, 12, 0, tzinfo=UTC),
        )

    def pool_entry(
        card: CardPrinting, quantity: int, finish: CardFinish = CardFinish.NONFOIL
    ) -> SeasonCardPoolEntry:
        return _pool_entry(
            season_id=world.season.id,
            user_id=a,
            card_printing_id=card.id,
            finish=finish,
            quantity=quantity,
        )

    session = world.db.session
    session.add_all([common, mythic, uncommon])
    session.flush()
    session.add_all(
        [
            pool_entry(world.card, 3, rare_finish),
            pool_entry(mythic, 1),
            intake(1, world.card, 2),
            intake(2, common, 1),
            intake(3, world.card, 1),
            intake(3, common, -1),
        ]
    )
    if early_bye_add:
        session.add_all([pool_entry(uncommon, 1), intake(4, uncommon, 1)])
    session.commit()
    return world


def _read_breakdown_rows(
    world: SimpleNamespace,
    *,
    week: int | None,
    # Past every round's start: the last round is the current week, and it and later weeks count
    # today's pool.
    now: datetime = datetime(2026, 7, 1, 16, 0, tzinfo=UTC),
) -> dict[str, card_pool_services.CardPoolBreakdownRow]:
    rows = asyncio.run(
        card_pool_services.list_card_pool_breakdown(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["a"],
            week=week,
            now=now,
        )
    )
    names = {user_id: name for name, user_id in world.players.items()}
    return {names[row.user_id]: row for row in rows}


@pytest.mark.parametrize(
    ("week", "expected"),
    [
        # Week 1 counts stored weeks 1 and 2: Week 2's rare is not in yet, its removed common is.
        (1, {"common": 1, "uncommon": 0, "rare": 2, "mythic": 1, "total": 4}),
        # The last week with a Weekly Add, and any week after it, is today's pool.
        (2, {"common": 0, "uncommon": 0, "rare": 3, "mythic": 1, "total": 4}),
        (5, {"common": 0, "uncommon": 0, "rare": 3, "mythic": 1, "total": 4}),
        # Without a week, today's pool, as before #499.
        (None, {"common": 0, "uncommon": 0, "rare": 3, "mythic": 1, "total": 4}),
    ],
)
def test_card_pool_breakdown_counts_each_pool_as_of_the_week(
    week: int | None, expected: dict[str, int]
) -> None:
    world = _weekly_breakdown_world()

    rows = _read_breakdown_rows(world, week=week)

    a_row = rows["a"]
    assert {
        "common": a_row.common,
        "uncommon": a_row.uncommon,
        "rare": a_row.rare,
        "mythic": a_row.mythic,
        "total": a_row.total,
    } == expected
    # Every active player has a row in every week, empty pools too.
    assert set(rows) == {"a", "b", "c"}
    assert rows["b"].total == rows["c"].total == 0


# Season 4's shape (#655): 11 days in, round 2 (Jun 8-14) is the Season page's current week, and
# Week 2's Weekly Add (stored 3) is open on A's entered results (#527), while the calendar still
# puts the Weekly Add on stored week 2.
_ELEVEN_DAYS_IN = datetime(2026, 6, 12, 16, 0, tzinfo=UTC)


def test_card_pool_breakdown_leaves_out_a_weekly_add_its_result_opened_before_the_calendar() -> None:
    world = _weekly_breakdown_world()

    a_row = _read_breakdown_rows(world, week=1, now=_ELEVEN_DAYS_IN)["a"]

    # Week 1 is Pre-Week 1's two rares and Week 1's common, not Week 2's rare.
    assert (a_row.common, a_row.rare, a_row.mythic, a_row.total) == (1, 2, 1, 4)


@pytest.mark.parametrize(
    ("week", "expected"),
    [
        # Before the current week, as of that week: no Week 2 rare, no early Week 3 uncommon.
        (1, {"common": 1, "uncommon": 0, "rare": 2, "mythic": 1, "total": 4}),
        # From the current week on, today's pool, the early bye-week add too (AID-391).
        (2, {"common": 0, "uncommon": 1, "rare": 3, "mythic": 1, "total": 5}),
        (3, {"common": 0, "uncommon": 1, "rare": 3, "mythic": 1, "total": 5}),
    ],
)
def test_card_pool_breakdown_counts_today_from_the_current_week_on(
    week: int, expected: dict[str, int]
) -> None:
    world = _weekly_breakdown_world(early_bye_add=True)

    a_row = _read_breakdown_rows(world, week=week, now=_ELEVEN_DAYS_IN)["a"]

    assert {
        "common": a_row.common,
        "uncommon": a_row.uncommon,
        "rare": a_row.rare,
        "mythic": a_row.mythic,
        "total": a_row.total,
    } == expected


def test_card_pool_breakdown_current_week_is_the_season_pool() -> None:
    world = _weekly_breakdown_world(early_bye_add=True)
    a = world.players["a"]
    pool = asyncio.run(
        list_card_pool(
            world.db,
            season_id=world.season.id,
            owner_user_id=a,
            actor_user_id=a,
            actor_global_roles=(),
            limit=100,
            offset=0,
        )
    )
    # The Season Pool's copies by rarity, its included basic lands left out (#333).
    season_pool: Counter[str] = Counter()
    for item in pool.results:
        if not item.included_basic_land:
            season_pool[item.card.rarity or ""] += item.entry.quantity
            season_pool["total"] += item.entry.quantity

    a_row = _read_breakdown_rows(world, week=2, now=_ELEVEN_DAYS_IN)["a"]

    assert {
        "common": a_row.common,
        "uncommon": a_row.uncommon,
        "rare": a_row.rare,
        "mythic": a_row.mythic,
        "total": a_row.total,
    } == {name: season_pool[name] for name in ("common", "uncommon", "rare", "mythic", "total")}


def _read_pool_as_of(
    world: SimpleNamespace, *, week: int | None, limit: int = 100
) -> dict[tuple[str, str], int]:
    """A's pool through list_card_pool, page by page: copies by card rarity and finish."""
    copies: dict[tuple[str, str], int] = {}
    offset, has_more = 0, True
    while has_more:
        page = asyncio.run(
            list_card_pool(
                world.db,
                season_id=world.season.id,
                owner_user_id=world.players["a"],
                actor_user_id=world.players["b"],
                actor_global_roles=(),
                limit=limit,
                offset=offset,
                week=week,
                now=_ELEVEN_DAYS_IN,
            )
        )
        for item in page.results:
            if not item.included_basic_land:
                key = (item.card.rarity or "", item.entry.finish.value)
                # Each printing and finish shows once, on one page.
                assert key not in copies
                copies[key] = item.entry.quantity
        offset, has_more = offset + limit, page.has_more
    # Reading never writes: the rows as of a week are never the stored ones.
    assert not world.db.session.new and not world.db.session.dirty
    return copies


@pytest.mark.parametrize(
    ("week", "expected"),
    [
        # Week 2's rare is not in yet, its removed common is; the early Week 3 uncommon is left out.
        (1, {("rare", "nonfoil"): 2, ("common", "nonfoil"): 1, ("mythic", "nonfoil"): 1}),
        # From the current week on, and without a week, today's pool (AID-391).
        (2, {("rare", "nonfoil"): 3, ("mythic", "nonfoil"): 1, ("uncommon", "nonfoil"): 1}),
        (None, {("rare", "nonfoil"): 3, ("mythic", "nonfoil"): 1, ("uncommon", "nonfoil"): 1}),
    ],
)
@pytest.mark.parametrize("limit", [100, 1])
def test_list_card_pool_as_of_a_week_lists_what_the_breakdown_counts(
    week: int | None, expected: dict[tuple[str, str], int], limit: int
) -> None:
    world = _weekly_breakdown_world(early_bye_add=True)

    copies = _read_pool_as_of(world, week=week, limit=limit)

    assert copies == expected
    # The pool pop-up's count is the Card Pool table's Total for that week (#655).
    breakdown = _read_breakdown_rows(world, week=week, now=_ELEVEN_DAYS_IN)["a"]
    assert sum(copies.values()) == breakdown.total


@pytest.mark.parametrize("reader", ["viewer", "breakdown"])
def test_past_week_reads_copies_and_later_changes_in_one_statement(reader: str) -> None:
    world = _weekly_breakdown_world()
    world.db = _RecordingSQLiteSession(world.db.session)
    if reader == "viewer":
        total = sum(_read_pool_as_of(world, week=1).values())
    else:
        total = _read_breakdown_rows(world, week=1, now=_ELEVEN_DAYS_IN)["a"].total
    assert total == 4

    # Separate statements can see different commits under PostgreSQL READ COMMITTED.
    tables = ("season_card_pool_entries", "season_card_pool_weekly_intake_entries")
    reads = [str(statement) for statement in world.db.statements]
    inventory = [sql for sql in reads if any(table in sql for table in tables)]
    assert len(inventory) == 1
    assert all(table in inventory[0] for table in tables)


def test_list_card_pool_as_of_a_week_keeps_a_later_finish_change_in_the_printings_total() -> None:
    # A changed all three rares to foil after Week 2's add, which named a non-foil rare (#334).
    world = _weekly_breakdown_world(rare_finish=CardFinish.FOIL)

    copies = _read_pool_as_of(world, week=1)

    # The rare keeps Week 1's two copies, taken back from the foils: no non-foil below 0.
    assert copies == {("rare", "foil"): 2, ("common", "nonfoil"): 1, ("mythic", "nonfoil"): 1}
    breakdown = _read_breakdown_rows(world, week=1, now=_ELEVEN_DAYS_IN)["a"]
    assert (breakdown.rare, breakdown.total) == (2, sum(copies.values()))


@pytest.mark.parametrize(
    ("week", "packs"),
    [
        # 6 initial packs. Round 1: A loses to B (2 packs, 1 for B), C has the bye (1).
        (1, {"a": 8, "b": 7, "c": 7}),
        # Round 2: A has the bye (1). B's playoff bye earns nothing.
        (2, {"a": 9, "b": 7, "c": 7}),
        # Without a week, every final result and bye so far (AID-387).
        (None, {"a": 9, "b": 7, "c": 7}),
    ],
)
def test_card_pool_breakdown_counts_the_packs_earned_through_the_week(
    week: int | None, packs: dict[str, int]
) -> None:
    world = _bye_world()

    rows = _read_breakdown_rows(world, week=week)

    assert {name: row.packs_earned for name, row in rows.items()} == packs
    assert {row.season_pack_count for row in rows.values()} == {15}


@pytest.mark.parametrize(
    ("round_one_result", "entered", "packs"),
    [
        # A cancelled match, or one without an entered result, earns no pack.
        (SeasonMatchResultStatus.CANCELLED, True, {"a": 7, "b": 6, "c": 7}),
        (None, True, {"a": 7, "b": 6, "c": 7}),
        (SeasonMatchResultStatus.PENDING, False, {"a": 7, "b": 6, "c": 7}),
        # The first entered result earns its packs, by its entry's winner (D-154).
        (SeasonMatchResultStatus.PENDING, True, {"a": 9, "b": 7, "c": 7}),
        (SeasonMatchResultStatus.DISPUTED, True, {"a": 9, "b": 7, "c": 7}),
        # A forfeit is a final result, like a confirmed one.
        (SeasonMatchResultStatus.FORFEIT, True, {"a": 9, "b": 7, "c": 7}),
    ],
)
def test_card_pool_breakdown_packs_count_entered_results(
    round_one_result: SeasonMatchResultStatus | None, entered: bool, packs: dict[str, int]
) -> None:
    world = _bye_world(round_one_result=round_one_result, round_one_entered=entered)

    rows = _read_breakdown_rows(world, week=None)

    assert {name: row.packs_earned for name, row in rows.items()} == packs


def test_card_pool_breakdown_packs_stop_at_the_season_packs() -> None:
    world = _bye_world()
    world.season.season_pack_count = 8
    world.db.session.commit()

    rows = _read_breakdown_rows(world, week=None)

    assert {name: (row.packs_earned, row.season_pack_count) for name, row in rows.items()} == {
        "a": (8, 8),
        "b": (7, 8),
        "c": (7, 8),
    }


@pytest.mark.parametrize(
    "round_one_result", [SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.PENDING]
)
@pytest.mark.parametrize("player", ["a", "b", "c"])
@pytest.mark.parametrize("week", [1, 2])
def test_card_pool_breakdown_packs_match_the_weekly_add_allowances(
    player: str, week: int, round_one_result: SeasonMatchResultStatus
) -> None:
    # Through Week N the Weekly Add allows stored weeks 1 to N + 1; their packs are the packs
    # earned, from the same entered results (#527).
    world = _bye_world(round_one_result=round_one_result)
    allowance_cards = sum(
        asyncio.run(
            get_weekly_intake_allowance(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.players[player],
                week_number=week_number,
            )
        ).allowance_cards
        for week_number in range(1, week + 2)
    )

    rows = _read_breakdown_rows(world, week=week)

    assert rows[player].packs_earned * 14 == allowance_cards


def _add_legacy_entries(world: SimpleNamespace, *, same_time: bool) -> None:
    """Gives the round 1 match two entries in one attempt, as rows from before migration 0040 can
    have: B's says B won, A's later one says A won. With same_time both have one submitted_at
    and B's has the lower id; otherwise B's is earlier but has the higher id. B's is the entry
    the result reads first (submitted_at, then id), as results.py does."""
    match = world.round_one_match
    first_at = datetime(2026, 6, 3, 12, 0, tzinfo=UTC)
    rows = (
        ("b", uuid.UUID(int=1 if same_time else 2), first_at),
        ("a", uuid.UUID(int=2 if same_time else 1), first_at if same_time else first_at + timedelta(hours=1)),
    )
    world.db.session.add_all(
        SeasonResultSubmission(
            id=entry_id,
            season_id=match.season_id,
            schedule_id=match.schedule_id,
            match_id=match.id,
            user_id=world.players[name],
            attempt_number=1,
            kind=SeasonResultSubmissionKind.ENTRY,
            winner_user_id=world.players[name],
            player_one_game_wins=2 if name == "a" else 1,
            player_two_game_wins=1 if name == "a" else 2,
            submitted_at=submitted_at,
        )
        for name, entry_id, submitted_at in rows
    )
    world.db.session.commit()


# Before migration 0040 a match's conflicting entries both stayed entries: a result counts once,
# from the entry results.py reads, the earliest (#527 review R1).
@pytest.mark.parametrize("same_time", [False, True], ids=["earlier", "same_time_lower_id"])
@pytest.mark.parametrize(
    "round_one_result",
    [
        # Settled by the commissioner: the result names its winner, B.
        SeasonMatchResultStatus.CONFIRMED,
        # Still open: B's earliest entry names the winner.
        SeasonMatchResultStatus.DISPUTED,
        SeasonMatchResultStatus.PENDING,
    ],
)
def test_a_result_with_two_legacy_entries_counts_once(
    round_one_result: SeasonMatchResultStatus, same_time: bool
) -> None:
    world = _bye_world(round_one_result=round_one_result, round_one_entered=False)
    _add_legacy_entries(world, same_time=same_time)

    packs = asyncio.run(
        card_pool_services.load_packs_earned(
            world.db, season=world.season, owner_user_ids=list(world.players.values())
        )
    )

    # 6 initial packs; A's loss earns 2 and its round 2 bye 1, B's win 1, C's bye 1.
    assert {name: packs[user_id] for name, user_id in world.players.items()} == {
        "a": 9,
        "b": 7,
        "c": 7,
    }
    # The Weekly Add for Week 1 (stored week 2) and the Card Pool table's Packs agree.
    rows = _read_breakdown_rows(world, week=1)
    for name in ("a", "b"):
        allowance_cards = sum(
            asyncio.run(
                get_weekly_intake_allowance(
                    world.db,
                    season_id=world.season.id,
                    actor_user_id=world.players[name],
                    week_number=week_number,
                )
            ).allowance_cards
            for week_number in (1, 2)
        )
        assert rows[name].packs_earned * 14 == allowance_cards
    # What opens and locks the Weekly Adds sees the match once.
    matches = asyncio.run(
        world.db.execute(card_pool_services._player_matches(world.season.id, (world.players["a"],)))
    ).all()
    assert sum(1 for row in matches if row[2] == world.round_one_match.id) == 1


@pytest.mark.parametrize(("query", "week"), [("", None), ("?week=2", 2)])
def test_card_pool_breakdown_route_returns_each_players_counts(
    monkeypatch: pytest.MonkeyPatch, query: str, week: int | None
) -> None:
    fake_db = FakeDb()
    actor = _user()
    season_id = uuid.uuid4()
    owner_id = uuid.uuid4()

    async def fake_list_card_pool_breakdown(*args: object, **kwargs: object) -> list[Any]:
        assert args == (fake_db,)
        assert kwargs == {
            "season_id": season_id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "week": week,
        }
        return [
            card_pool_services.CardPoolBreakdownRow(
                user_id=owner_id,
                common=3,
                uncommon=2,
                rare=1,
                mythic=1,
                total=8,
                packs_earned=9,
                season_pack_count=16,
            )
        ]

    monkeypatch.setattr(
        card_pool_services, "list_card_pool_breakdown", fake_list_card_pool_breakdown
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{season_id}/card-pool/breakdown{query}")

    assert response.status_code == 200
    assert response.json() == {
        "players": [
            {
                "user_id": str(owner_id),
                "common": 3,
                "uncommon": 2,
                "rare": 1,
                "mythic": 1,
                "total": 8,
                "packs_earned": 9,
                "season_pack_count": 16,
            }
        ]
    }


def test_card_pool_breakdown_route_needs_the_card_pool_read_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    # season_vault.write would also grant the read.
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("results.write",)
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{uuid.uuid4()}/card-pool/breakdown")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


def test_weekly_submission_adds_a_second_finish_of_a_picked_card_as_its_own_pick() -> None:
    # Picks are per printing and finish (#334): a foil pick of a card already picked non-foil
    # adds its own pick and pool row, leaves the non-foil one alone, and both count.
    world = _finish_world(nonfoil=1)
    world.db = _StoringSQLiteSession(world.db.session)
    _store_weekly_add_pick(world, 1)
    _store(
        world,
        _profile_entry(
            user_id=world.owner.id, card_printing_id=world.card.id, season_floor_quantity=1
        ),
    )
    owner = world.owner.id

    result = asyncio.run(
        card_pool_services.upsert_weekly_submission(
            world.db,
            season_id=world.season.id,
            actor_user_id=owner,
            week_number=1,
            items=[
                {"card_printing_id": world.card.id, "finish": CardFinish.NONFOIL, "quantity": 1},
                {"card_printing_id": world.card.id, "finish": CardFinish.FOIL, "quantity": 1},
            ],
            version=card_pool_services.weekly_submission_version(
                {(world.card.id, CardFinish.NONFOIL): 1}
            ),
            now=datetime(2026, 6, 3, 12, 0, tzinfo=UTC),
        )
    )

    assert _stored_quantities(world) == {(owner, CardFinish.NONFOIL): 1, (owner, CardFinish.FOIL): 1}
    assert [
        (entry.finish, entry.quantity_delta)
        for entry in world.db.session.scalars(
            select(SeasonCardPoolWeeklyIntakeEntry).order_by(SeasonCardPoolWeeklyIntakeEntry.created_at)
        ).all()
    ] == [(CardFinish.NONFOIL, 1), (CardFinish.FOIL, 1)]
    # Both picks count against the week: 2 of the 6 initial packs' 84 cards.
    assert (result.allowance.submitted_cards, result.allowance.remaining_cards) == (2, 82)
    # The Vault holds each season copy in its pool finish (#577).
    assert _vault_finish_rows(world) == {CardFinish.NONFOIL: (0, 1), CardFinish.FOIL: (0, 1)}
    # Each saved pick names its printing's finishes, so a reopened pick can change finish.
    response = WeeklySubmissionEnvelope.from_result(result).model_dump(mode="json")
    assert sorted(
        (item["finish"], item["quantity"], item["card"]["finishes"])
        for item in response["submission"]["items"]
    ) == [("foil", 1, ["nonfoil", "foil"]), ("nonfoil", 1, ["nonfoil", "foil"])]
    assert world.db.commit_count == 1


def test_weekly_submission_refuses_a_finish_the_printing_does_not_have() -> None:
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    participant = _participant(season_id=season.id, user_id=actor.id)
    card = _card_record(set_record.id)
    db = FakeCardPoolSession(
        execute_results=[[season], [participant], [], [], [], [(card, set_record)]]
    )

    with pytest.raises(CardPoolValidationError) as raised:
        asyncio.run(
            card_pool_services.upsert_weekly_submission(
                db,
                season_id=season.id,
                actor_user_id=actor.id,
                week_number=1,
                items=[
                    {"card_printing_id": card.id, "finish": CardFinish.ETCHED, "quantity": 1}
                ],
                version=card_pool_services.weekly_submission_version({}),
                now=datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
            )
        )

    assert raised.value.code == "finish_not_available"
    assert db.added == []
    assert db.commit_count == 0
    assert db.rollback_count == 1


def test_weekly_submission_keeps_a_pick_whose_set_was_taken_out_of_play() -> None:
    # D-104 (#413): after a sync takes a set out of play, this week's saved pick still shows
    # and the Weekly Add still saves with it; only adding more copies is refused.
    world = _blocked_pick_world()

    shown = asyncio.run(
        card_pool_services.get_weekly_submission(
            world.db, season_id=world.season.id, actor_user_id=world.owner.id, week_number=1
        )
    )
    saved = _save_week_one(world, (world.card, CardFinish.NONFOIL, 1))

    assert [(item.card.id, item.quantity) for item in shown.items] == [(world.card.id, 1)]
    assert [(item.card.id, item.quantity) for item in saved.items] == [(world.card.id, 1)]
    with pytest.raises(CardPoolValidationError) as raised:
        _save_week_one(world, (world.card, CardFinish.NONFOIL, 2))
    assert raised.value.code == "card_printing_not_available"


def test_weekly_submission_refuses_a_card_taken_out_of_play_as_not_available() -> None:
    # The same refusal as before #413 let saved picks of such a card load, wherever its set.
    other_set = _set_record(code="oth", is_allowed_for_beta=False)
    card = _card_record(other_set.id, cmc=None, is_allowed_for_beta=False)
    world = _pool_world(_set_record(), other_sets=(other_set,), cards=(card,))

    with pytest.raises(CardPoolValidationError) as raised:
        _save_week_one(world, (card, CardFinish.NONFOIL, 1))

    assert raised.value.code == "card_printing_not_available"


def _take_out_of_play(world: SimpleNamespace) -> None:
    """What a Scryfall sync does to the world's card once its filters reject the set (#413)."""
    world.set_record.is_allowed_for_beta = False
    world.card.is_allowed_for_beta = False
    world.db.session.commit()


def _blocked_pick_world() -> SimpleNamespace:
    """The owner's saved non-foil week 1 pick of a card a sync then took out of play."""
    world = _finish_world(nonfoil=1)
    world.db = _StoringSQLiteSession(world.db.session)
    _store_weekly_add_pick(world, 1)
    _store(
        world,
        _profile_entry(
            user_id=world.owner.id, card_printing_id=world.card.id, season_floor_quantity=1
        ),
    )
    _take_out_of_play(world)
    return world


def test_weekly_submission_removes_a_pick_taken_out_of_play() -> None:
    # D-119: a card taken out of play can still leave the pool; only adding is refused.
    world = _blocked_pick_world()

    saved = _save_week_one(world)

    assert saved.items == []
    assert _stored_quantities(world) == {}


def test_weekly_submission_moves_blocked_pick_between_finishes() -> None:
    # #413 review F1: the printing's total stays the same, so a held pick of a card taken
    # out of play can change finish in the Weekly Add (D-119).
    world = _blocked_pick_world()

    saved = _save_week_one(world, (world.card, CardFinish.FOIL, 1))

    assert [(item.finish, item.quantity) for item in saved.items] == [(CardFinish.FOIL, 1)]
    assert _stored_quantities(world) == {(world.owner.id, CardFinish.FOIL): 1}


def test_weekly_submission_refuses_raising_a_blocked_printing_across_finishes() -> None:
    world = _blocked_pick_world()

    with pytest.raises(CardPoolValidationError) as raised:
        _save_week_one(world, (world.card, CardFinish.FOIL, 2))

    assert raised.value.code == "card_printing_not_available"
    assert _stored_quantities(world) == {(world.owner.id, CardFinish.NONFOIL): 1}


def _held(world: SimpleNamespace, finish: CardFinish) -> int:
    """The owner's stored copies of the world's card in `finish`, as a page loading them now sees."""
    entry = world.db.session.scalars(
        select(SeasonCardPoolEntry).where(
            SeasonCardPoolEntry.season_id == world.season.id,
            SeasonCardPoolEntry.user_id == world.owner.id,
            SeasonCardPoolEntry.card_printing_id == world.card.id,
            SeasonCardPoolEntry.finish == finish,
        )
    ).one_or_none()
    return 0 if entry is None else entry.quantity


_IN_PRE_WEEK_ONE = datetime(2026, 6, 3, 16, 0, tzinfo=UTC)
_PRE_WEEK_ONE_LOCKED = datetime(2026, 6, 10, 16, 0, tzinfo=UTC)


def _save_a_pre_week_one(
    world: SimpleNamespace, version: str, *picks: tuple[CardFinish, int]
) -> card_pool_services.WeeklySubmission:
    """A saves these picks of a _bye_world's card as Pre-Week 1 (stored week 1), still open."""
    return asyncio.run(
        card_pool_services.upsert_weekly_submission(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["a"],
            week_number=1,
            items=[
                {"card_printing_id": world.card.id, "finish": finish, "quantity": quantity}
                for finish, quantity in picks
            ],
            version=version,
            now=_IN_PRE_WEEK_ONE,
        )
    )


def _dropped_foil_world(*, nonfoil: int = 0) -> tuple[SimpleNamespace, str]:
    """A's saved Pre-Week 1 foil pick (and non-foil ones) of a card a Scryfall sync then lists
    as non-foil only (#920), and the version that save returned. B is the commissioner."""
    world = _bye_world()
    world.db = _StoringSQLiteSession(world.db.session)
    picks = [(CardFinish.FOIL, 1), *([(CardFinish.NONFOIL, nonfoil)] if nonfoil else [])]
    saved = _save_a_pre_week_one(world, card_pool_services.weekly_submission_version({}), *picks)
    world.card.finishes = ["nonfoil"]
    world.db.session.execute(
        update(SeasonParticipant)
        .where(SeasonParticipant.user_id == world.players["b"])
        .values(role=SeasonParticipantRole.COMMISSIONER)
    )
    world.db.session.commit()
    return world, saved.version


def _correct_a_foil_copies(world: SimpleNamespace, correction: str, change: int) -> None:
    """B corrects A's foil copies once Pre-Week 1 locks: sets them to `change` copies, or
    adjusts week 1 by `change`."""
    if correction == "set quantity":
        asyncio.run(
            update_card_pool_entry(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.players["b"],
                actor_global_roles=(),
                owner_user_id=world.players["a"],
                card_printing_id=world.card.id,
                finish=CardFinish.FOIL,
                quantity=change,
                # The page shows A's 1 foil copy (#970).
                expected_quantity=1,
                now=_PRE_WEEK_ONE_LOCKED,
            )
        )
        return
    asyncio.run(
        record_commissioner_weekly_adjustment(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.players["b"],
            actor_global_roles=(),
            owner_user_id=world.players["a"],
            week_number=1,
            card_printing_id=world.card.id,
            finish=CardFinish.FOIL,
            quantity_delta=change,
            request_id="adjust-foil",
            now=_PRE_WEEK_ONE_LOCKED,
        )
    )


def test_a_weekly_add_removes_a_pick_in_a_finish_a_later_sync_dropped() -> None:
    # #920: taking copies away needs no finish the printing lists; only adding copies does.
    world, version = _dropped_foil_world()

    saved = _save_a_pre_week_one(world, version)

    assert saved.items == []
    assert _stored_quantities(world) == {}


def test_a_weekly_add_swaps_a_pick_in_a_dropped_finish_for_a_listed_one() -> None:
    world, version = _dropped_foil_world()

    saved = _save_a_pre_week_one(world, version, (CardFinish.NONFOIL, 1))

    assert [(item.finish, item.quantity) for item in saved.items] == [(CardFinish.NONFOIL, 1)]
    assert _stored_quantities(world) == {(world.players["a"], CardFinish.NONFOIL): 1}


@pytest.mark.parametrize(("correction", "change"), [("set quantity", 0), ("weekly adjustment", -1)])
def test_a_commissioner_lowers_a_locked_pick_in_a_dropped_finish(
    correction: str, change: int
) -> None:
    world, _ = _dropped_foil_world()

    _correct_a_foil_copies(world, correction, change)

    assert _stored_quantities(world) == {}


@pytest.mark.parametrize(
    "write", ["weekly add", "weekly add finish swap", "set quantity", "weekly adjustment"]
)
def test_adding_copies_in_a_dropped_finish_is_still_refused(write: str) -> None:
    world, version = _dropped_foil_world(nonfoil=1)
    a = world.players["a"]

    with pytest.raises(CardPoolValidationError) as raised:
        if write == "weekly add":
            _save_a_pre_week_one(world, version, (CardFinish.FOIL, 2), (CardFinish.NONFOIL, 1))
        elif write == "weekly add finish swap":
            # The printing's total stays at 2, so only the finish check refuses it.
            _save_a_pre_week_one(world, version, (CardFinish.FOIL, 2))
        elif write == "set quantity":
            _correct_a_foil_copies(world, write, 2)
        else:
            _correct_a_foil_copies(world, write, 1)

    assert raised.value.code == "finish_not_available"
    assert _stored_quantities(world) == {(a, CardFinish.FOIL): 1, (a, CardFinish.NONFOIL): 1}


def _edit_pool(
    world: SimpleNamespace,
    quantity: int,
    *,
    now: datetime | None = None,
    finish: CardFinish = CardFinish.NONFOIL,
) -> CardPoolEntryResult:
    """An admin sets the owner's copies of the world's card in `finish` (non-foil by default),
    from a page that loaded the current count."""
    return _edit_pool_seen(world, quantity, _held(world, finish), now=now, finish=finish)


def _edit_pool_seen(
    world: SimpleNamespace,
    quantity: int,
    expected_quantity: int | None,
    *,
    now: datetime | None = None,
    finish: CardFinish = CardFinish.NONFOIL,
) -> CardPoolEntryResult:
    """The same, from a page that loaded `expected_quantity` copies (None: it sent no count)."""
    return asyncio.run(
        update_card_pool_entry(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.viewer.id,
            actor_global_roles=(GlobalRole.ADMIN,),
            owner_user_id=world.owner.id,
            card_printing_id=world.card.id,
            finish=finish,
            quantity=quantity,
            expected_quantity=expected_quantity,
            now=now,
        )
    )


def test_a_commissioner_can_lower_but_not_raise_a_card_taken_out_of_play() -> None:
    world = _finish_world(nonfoil=3)
    _take_out_of_play(world)

    lowered = _edit_pool(world, 2)
    with pytest.raises(CardPoolValidationError) as raised:
        _edit_pool(world, 3)

    assert lowered.entry.quantity == 2
    assert raised.value.code == "card_printing_not_available"


def test_change_card_pool_finish_moves_copies_of_a_card_taken_out_of_play() -> None:
    world = _finish_world(nonfoil=2)
    _take_out_of_play(world)

    from_result, to_result = _change_finish(world, quantity=1)

    assert (from_result.entry.quantity, to_result.entry.quantity) == (1, 1)


# Week 1 runs 2026-06-01 to 2026-06-08; this is in week 3, after week 1's Weekly Add locked.
_AFTER_WEEK_ONE = datetime(2026, 6, 20, 16, 0, tzinfo=UTC)


def _finish_world(*, nonfoil: int = 3, foil: int = 0) -> SimpleNamespace:
    """A SQLite season whose owner holds non-foil (and foil) copies of a non-foil/foil card."""
    set_record = _set_record()
    card = _card_record(set_record.id, cmc=None)
    world = _pool_world(set_record, cards=(card,))
    world.card = card
    world.set_record = set_record
    rows = [
        _pool_entry(
            season_id=world.season.id,
            user_id=world.owner.id,
            card_printing_id=card.id,
            finish=finish,
            quantity=quantity,
        )
        for finish, quantity in ((CardFinish.NONFOIL, nonfoil), (CardFinish.FOIL, foil))
        if quantity
    ]
    _store(world, *rows)
    return world


def _change_finish(
    world: SimpleNamespace,
    *,
    actor_user_id: uuid.UUID | None = None,
    card_printing_id: uuid.UUID | None = None,
    from_finish: CardFinish = CardFinish.NONFOIL,
    to_finish: CardFinish = CardFinish.FOIL,
    quantity: int = 1,
    now: datetime = _AFTER_WEEK_ONE,
) -> tuple[CardPoolEntryResult, CardPoolEntryResult]:
    return asyncio.run(
        card_pool_services.change_card_pool_finish(
            world.db,
            season_id=world.season.id,
            actor_user_id=actor_user_id or world.owner.id,
            card_printing_id=card_printing_id or world.card.id,
            from_finish=from_finish,
            to_finish=to_finish,
            quantity=quantity,
            request_id="finish-change-1",
            now=now,
        )
    )


def _stored_quantities(world: SimpleNamespace) -> dict[tuple[uuid.UUID, CardFinish], int]:
    world.db.session.expire_all()
    return {
        (entry.user_id, entry.finish): entry.quantity
        for entry in world.db.session.scalars(select(SeasonCardPoolEntry)).all()
    }


def _deck_owned_copies(world: SimpleNamespace, *, copies_in_deck: int) -> int:
    """How many of a season deck's copies of the card count as owned, as a deck read works it out."""
    pool_entries = asyncio.run(
        deck_services._load_season_card_pool_entries(
            world.db,
            season_id=world.season.id,
            user_id=world.owner.id,
            card_printing_ids={world.card.id},
        )
    )
    deck = deck_services._build_season_deck_result(
        SeasonDeck(id=uuid.uuid4(), season_id=world.season.id, user_id=world.owner.id, name="Deck"),
        season=world.season,
        detail_rows=[
            (SeasonDeckCard(id=uuid.uuid4()), world.card, world.set_record)
            for _ in range(copies_in_deck)
        ],
        season_pool_entries=pool_entries,
        matches=[],
    )
    return deck.groups[0].owned_quantity


def _store_weekly_add_pick(world: SimpleNamespace, quantity: int, *, week_number: int = 1) -> None:
    _store(
        world,
        SeasonCardPoolWeeklyIntakeEntry(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=world.owner.id,
            week_number=week_number,
            card_printing_id=world.card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=quantity,
            entry_type="player_add",
            created_by_user_id=world.owner.id,
            created_at=datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
        ),
    )


def _vault_finish_rows(world: SimpleNamespace) -> dict[CardFinish, tuple[int, int]]:
    """The owner's Vault rows of world.card: finish -> (personal, season floor)."""
    world.db.session.expire_all()
    return {
        entry.finish: (entry.personal_quantity, entry.season_floor_quantity)
        for entry in world.db.session.scalars(
            select(ProfileVaultEntry).where(
                ProfileVaultEntry.user_id == world.owner.id,
                ProfileVaultEntry.card_printing_id == world.card.id,
            )
        ).all()
    }


def test_change_card_pool_finish_moves_copies_and_keeps_the_total_and_moves_the_vault_copies(
) -> None:
    world = _finish_world(nonfoil=3, foil=1)
    world.db = _StoringSQLiteSession(world.db.session)
    _store(
        world,
        _profile_entry(
            user_id=world.owner.id,
            card_printing_id=world.card.id,
            personal_quantity=1,
            season_floor_quantity=3,
        ),
        _profile_entry(
            user_id=world.owner.id,
            card_printing_id=world.card.id,
            season_floor_quantity=1,
            finish=CardFinish.FOIL,
        ),
    )
    owner = world.owner.id
    assert _deck_owned_copies(world, copies_in_deck=4) == 4

    from_result, to_result = _change_finish(world, quantity=2)

    # Decks count owned copies per printing, whatever the finish, so the deck still owns all 4.
    assert _deck_owned_copies(world, copies_in_deck=4) == 4
    assert (from_result.entry.finish, from_result.entry.quantity) == (CardFinish.NONFOIL, 1)
    assert (to_result.entry.finish, to_result.entry.quantity) == (CardFinish.FOIL, 3)
    assert _stored_quantities(world) == {(owner, CardFinish.NONFOIL): 1, (owner, CardFinish.FOIL): 3}
    # The held Vault copies follow the pool to the new finish; the player's own copy stays (#577).
    assert _vault_finish_rows(world) == {CardFinish.NONFOIL: (1, 1), CardFinish.FOIL: (0, 3)}
    # Same printing, same total: the allowance count stays put.
    assert not any(isinstance(item, SeasonCardPoolWeeklyIntakeEntry) for item in world.db.added)
    audit_logs = [item for item in world.db.added if isinstance(item, AuditLog)]
    assert [(log.action, log.outcome, log.actor_user_id) for log in audit_logs] == [
        ("card_pool.change_finish", AuditOutcome.SUCCEEDED, owner)
    ]
    assert audit_logs[0].resource_id == from_result.entry.id
    assert audit_logs[0].season_id == world.season.id
    assert audit_logs[0].metadata_json == {
        "owner_user_id": str(owner),
        "card_printing_id": str(world.card.id),
        "from_finish": "nonfoil",
        "to_finish": "foil",
        "quantity": 2,
        "from_quantity": 1,
        "to_quantity": 3,
    }
    assert world.db.commit_count == 1


def test_a_commissioner_adjustment_changes_only_the_vault_row_of_its_finish() -> None:
    world = _finish_world(nonfoil=0, foil=1)
    world.db = _StoringSQLiteSession(world.db.session)
    world.db.session.execute(
        update(SeasonParticipant)
        .where(SeasonParticipant.user_id == world.viewer.id)
        .values(role=SeasonParticipantRole.COMMISSIONER)
    )
    _store(
        world,
        _profile_entry(user_id=world.owner.id, card_printing_id=world.card.id, personal_quantity=2),
        _profile_entry(
            user_id=world.owner.id,
            card_printing_id=world.card.id,
            season_floor_quantity=1,
            finish=CardFinish.FOIL,
        ),
    )

    asyncio.run(
        record_commissioner_weekly_adjustment(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.viewer.id,
            actor_global_roles=(),
            owner_user_id=world.owner.id,
            week_number=1,
            card_printing_id=world.card.id,
            finish=CardFinish.FOIL,
            quantity_delta=1,
            request_id="adjust-foil",
            now=_AFTER_WEEK_ONE,
        )
    )

    assert _vault_finish_rows(world) == {CardFinish.NONFOIL: (2, 0), CardFinish.FOIL: (0, 2)}


def test_a_pool_edit_changes_only_the_vault_row_of_its_finish() -> None:
    world = _finish_world(nonfoil=1, foil=1)
    world.db = _StoringSQLiteSession(world.db.session)
    _store(
        world,
        _profile_entry(
            user_id=world.owner.id,
            card_printing_id=world.card.id,
            personal_quantity=2,
            season_floor_quantity=1,
        ),
        _profile_entry(
            user_id=world.owner.id,
            card_printing_id=world.card.id,
            season_floor_quantity=1,
            finish=CardFinish.FOIL,
        ),
    )

    _edit_pool(world, 3, finish=CardFinish.FOIL)

    # The foil copies' Vault row follows the pool; the non-foil row keeps its copies (#577).
    assert _vault_finish_rows(world) == {CardFinish.NONFOIL: (2, 1), CardFinish.FOIL: (0, 3)}


def test_an_ended_seasons_copies_move_into_the_vault_in_their_pool_finish() -> None:
    world = _finish_world(nonfoil=1, foil=2)
    world.db = _StoringSQLiteSession(world.db.session)
    _store(
        world,
        _profile_entry(
            user_id=world.owner.id,
            card_printing_id=world.card.id,
            personal_quantity=1,
            season_floor_quantity=1,
        ),
        _profile_entry(
            user_id=world.owner.id,
            card_printing_id=world.card.id,
            season_floor_quantity=2,
            finish=CardFinish.FOIL,
        ),
    )
    world.season.status = SeasonStatus.COMPLETED
    world.db.session.commit()

    asyncio.run(
        card_pool_services.move_ended_season_cards_to_profile_vaults(
            world.db, season_id=world.season.id, timestamp=_AFTER_WEEK_ONE
        )
    )
    # Its caller commits, in the transaction that ends the season.
    world.db.session.commit()

    assert _vault_finish_rows(world) == {CardFinish.NONFOIL: (2, 0), CardFinish.FOIL: (2, 0)}


def test_change_card_pool_finish_adds_the_new_finish_row_and_deletes_an_emptied_row() -> None:
    world = _finish_world(nonfoil=2)

    from_result, to_result = _change_finish(world, quantity=2)

    # A row at 0 copies leaves the Season Pool, as every pool write does (#335).
    assert _stored_quantities(world) == {}
    assert from_result.entry.quantity == 0
    new_rows = [item for item in world.db.added if isinstance(item, SeasonCardPoolEntry)]
    assert new_rows == [to_result.entry]
    assert (to_result.entry.user_id, to_result.entry.finish, to_result.entry.quantity) == (
        world.owner.id,
        CardFinish.FOIL,
        2,
    )


def test_change_card_pool_finish_is_allowed_once_the_weekly_add_locks() -> None:
    world = _finish_world(nonfoil=3)
    _store_weekly_add_pick(world, 3)

    _change_finish(world, quantity=3, now=_AFTER_WEEK_ONE)

    assert world.db.commit_count == 1
    assert [item.quantity for item in world.db.added if isinstance(item, SeasonCardPoolEntry)] == [3]


def test_catch_up_keeps_a_past_weeks_picks_in_its_open_weekly_add() -> None:
    world = _finish_world(nonfoil=3)
    world.season.catch_up = True
    _store_weekly_add_pick(world, 3)

    # Catch-up keeps week 1's Weekly Add open, so its picks change there, not in the pool.
    error = _refused_finish_change(world, quantity=3, now=_AFTER_WEEK_ONE)

    assert error.code == "card_pool_finish_in_open_weekly_add"


def _refused_finish_change(world: SimpleNamespace, **change: Any) -> CardPoolServiceError:
    before = _stored_quantities(world)
    with pytest.raises(CardPoolServiceError) as raised:
        _change_finish(world, **change)
    assert _stored_quantities(world) == before
    assert world.db.added == []
    assert world.db.commit_count == 0
    assert world.db.rollback_count == 1
    return raised.value


def test_change_card_pool_finish_caps_the_move_at_the_copies_outside_the_open_weekly_add() -> None:
    world = _finish_world(nonfoil=3)
    _store_weekly_add_pick(world, 2)
    in_week_one = datetime(2026, 6, 3, 16, 0, tzinfo=UTC)

    error = _refused_finish_change(world, quantity=2, now=in_week_one)

    assert (error.status_code, error.code, error.message) == (
        422,
        "card_pool_finish_in_open_weekly_add",
        "Change this card's finish in this week's Weekly Add.",
    )
    # The one copy from an earlier, locked add still moves.
    _change_finish(world, quantity=1, now=in_week_one)
    assert world.db.commit_count == 1


def test_change_card_pool_finish_keeps_this_weeks_picks_when_a_later_open_week_takes_one_out() -> None:
    # Week 1 (locked) added 1 and week 2 added 2; a later open week's -1 leaves the pool at 2.
    world = _finish_world(nonfoil=2)
    # The owner's round 1 result opens week 2, and their round 2 bye week 3 with it (#527).
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=world.season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
    )
    rounds = [
        SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            round_number=round_number,
            label=f"Week {round_number}",
            round_start_date=world.season.season_start_date,
        )
        for round_number in (1, 2)
    ]
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=schedule.id,
        round_id=rounds[0].id,
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_user_id=world.owner.id,
        player_two_user_id=world.viewer.id,
    )
    bye = SeasonMatch(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=schedule.id,
        round_id=rounds[1].id,
        is_bye=True,
        bye_user_id=world.owner.id,
    )
    for layer in ([schedule], rounds, [match, bye]):
        _store(world, *layer)
    _store(world, *_result_rows(match, SeasonMatchResultStatus.CONFIRMED, world.owner.id))
    _store_weekly_add_pick(world, 1, week_number=1)
    _store_weekly_add_pick(world, 2, week_number=2)
    _store_weekly_add_pick(world, -1, week_number=3)
    in_week_two = datetime(2026, 6, 10, 16, 0, tzinfo=UTC)

    # Week 2 still holds both copies: week 3's removal does not free one of them.
    error = _refused_finish_change(world, quantity=1, now=in_week_two)

    assert error.code == "card_pool_finish_in_open_weekly_add"


def test_change_card_pool_finish_counts_a_same_week_removal_against_its_own_picks() -> None:
    world = _finish_world(nonfoil=3)
    _store_weekly_add_pick(world, 2)
    _store_weekly_add_pick(world, -1)
    in_week_one = datetime(2026, 6, 3, 16, 0, tzinfo=UTC)

    # Week 1 nets one pick, so two of the three copies move and the third stays.
    error = _refused_finish_change(world, quantity=3, now=in_week_one)
    assert error.code == "card_pool_finish_in_open_weekly_add"
    _change_finish(world, quantity=2, now=in_week_one)
    assert world.db.commit_count == 1


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ({"quantity": 4}, "invalid_quantity_delta"),
        ({"from_finish": CardFinish.FOIL, "to_finish": CardFinish.NONFOIL}, "invalid_quantity_delta"),
        ({"to_finish": CardFinish.ETCHED}, "finish_not_available"),
        ({"to_finish": CardFinish.NONFOIL}, "invalid_finish_change"),
        ({"quantity": 0}, "invalid_finish_change"),
    ],
    ids=["more than owned", "none in that finish", "finish not printed", "same finish", "no copies"],
)
def test_change_card_pool_finish_refuses_an_impossible_move(change: dict[str, Any], code: str) -> None:
    world = _finish_world(nonfoil=3)

    error = _refused_finish_change(world, **change)

    assert (error.status_code, error.code) == (422, code)


def test_change_card_pool_finish_refuses_an_archived_season() -> None:
    world = _finish_world(nonfoil=3)
    world.db.session.execute(
        update(Season).where(Season.id == world.season.id).values(status=SeasonStatus.ARCHIVED)
    )
    world.db.session.commit()

    error = _refused_finish_change(world)

    assert (error.status_code, error.code) == (422, "season_archived")


def test_change_card_pool_finish_changes_only_the_callers_own_pool() -> None:
    world = _finish_world(nonfoil=3)

    # The viewer, another player in the season, holds none of the owner's copies.
    error = _refused_finish_change(world, actor_user_id=world.viewer.id)
    assert (error.status_code, error.code) == (422, "invalid_quantity_delta")

    # Someone outside the season, admins included, has no pool in it to change.
    outsider = _user(username="outsider", email="outsider@example.com")
    _store(world, outsider)
    world.db.rollback_count = 0
    error = _refused_finish_change(world, actor_user_id=outsider.id)
    assert (error.status_code, error.code) == (404, "card_pool_not_found")


# Nor does an admin outside the season save a Weekly Add or any weekly intake in it (D-189):
# its copies would sit in the admin's Vault, and nobody could take them out.
@pytest.mark.parametrize(
    "write",
    [
        lambda world, actor_id, now: card_pool_services.upsert_weekly_submission(
            world.db,
            season_id=world.season.id,
            actor_user_id=actor_id,
            actor_global_roles=(GlobalRole.ADMIN,),
            week_number=1,
            items=[
                {"card_printing_id": world.card.id, "finish": CardFinish.NONFOIL, "quantity": 1}
            ],
            version=card_pool_services.weekly_submission_version({}),
            now=now,
        ),
        lambda world, actor_id, now: record_weekly_intake(
            world.db,
            season_id=world.season.id,
            actor_user_id=actor_id,
            actor_global_roles=(GlobalRole.ADMIN,),
            week_number=1,
            card_printing_id=world.card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=1,
            now=now,
        ),
    ],
    ids=["weekly add save", "weekly intake"],
)
def test_an_admin_outside_the_season_adds_no_weekly_cards(write: Callable[..., Any]) -> None:
    world = _storing_finish_world(nonfoil=3)
    outsider = _user(username="outsider", email="outsider@example.com")
    _store(world, outsider)

    error = _refused_pool_edit(
        world, lambda world: asyncio.run(write(world, outsider.id, _IN_WEEK_ONE))
    )

    assert (error.status_code, error.code) == (404, "card_pool_not_found")
    assert _vault_rows(world) == []


def test_change_card_pool_finish_refuses_an_included_basic_land() -> None:
    set_record = _set_record()
    plains = _basic_land(set_record, "Plains", "272")
    world = _pool_world(set_record, cards=(plains,))
    world.card = plains
    assert [row[4] for row in _pool_rows(_read_pool(world, owner_id=world.owner.id))] == [True]

    error = _refused_finish_change(world)

    # The included copy is never stored, so there is no copy to move.
    assert (error.status_code, error.code) == (422, "invalid_quantity_delta")


def test_change_card_pool_finish_route_changes_the_callers_pool_and_returns_both_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user()
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    card = _card_record(set_record.id)
    calls: list[dict[str, object]] = []

    async def fake_change_card_pool_finish(
        *args: object, **kwargs: object
    ) -> tuple[CardPoolEntryResult, CardPoolEntryResult]:
        calls.append({"args": args, **kwargs})
        return tuple(  # type: ignore[return-value]
            CardPoolEntryResult(
                entry=_pool_entry(
                    season_id=season.id,
                    user_id=actor.id,
                    card_printing_id=card.id,
                    finish=finish,
                    quantity=quantity,
                ),
                card=card,
                set_record=set_record,
            )
            for finish, quantity in ((CardFinish.NONFOIL, 1), (CardFinish.FOIL, 2))
        )

    monkeypatch.setattr(
        card_pool_services, "change_card_pool_finish", fake_change_card_pool_finish, raising=False
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{season.id}/card-pool/finish-changes",
        json={
            "card_printing_id": str(card.id),
            "from_finish": "nonfoil",
            "to_finish": "foil",
            "quantity": 2,
        },
        headers={"X-Request-ID": "finish-change-1"},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "card_printing_id": card.id,
            "from_finish": CardFinish.NONFOIL,
            "to_finish": CardFinish.FOIL,
            "quantity": 2,
            "request_id": "finish-change-1",
        }
    ]
    body = response.json()
    assert [
        (body[key]["finish"], body[key]["quantity"], body[key]["card"]["finishes"])
        for key in ("from_entry", "to_entry")
    ] == [("nonfoil", 1, ["nonfoil", "foil"]), ("foil", 2, ["nonfoil", "foil"])]
    assert "email" not in response.text


def test_change_card_pool_finish_route_needs_at_least_one_copy() -> None:
    actor = _user()
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)

    response = TestClient(app).post(
        f"/api/v1/seasons/{uuid.uuid4()}/card-pool/finish-changes",
        json={
            "card_printing_id": str(uuid.uuid4()),
            "from_finish": "nonfoil",
            "to_finish": "foil",
            "quantity": 0,
        },
    )

    assert response.status_code == 422


_SEASON_ID = uuid.uuid4()
_INTAKE_WRITES: dict[str, Any] = {
    "weekly submission": lambda db: card_pool_services.upsert_weekly_submission(
        db,
        season_id=_SEASON_ID,
        actor_user_id=uuid.uuid4(),
        week_number=1,
        items=[],
        version=card_pool_services.weekly_submission_version({}),
    ),
    "single intake": lambda db: record_weekly_intake(
        db,
        season_id=_SEASON_ID,
        actor_user_id=uuid.uuid4(),
        week_number=1,
        card_printing_id=uuid.uuid4(),
        finish=CardFinish.NONFOIL,
        quantity_delta=1,
    ),
    "commissioner adjustment": lambda db: record_commissioner_weekly_adjustment(
        db,
        season_id=_SEASON_ID,
        actor_user_id=uuid.uuid4(),
        owner_user_id=uuid.uuid4(),
        week_number=1,
        card_printing_id=uuid.uuid4(),
        finish=CardFinish.NONFOIL,
        quantity_delta=1,
    ),
    "finish change": lambda db: card_pool_services.change_card_pool_finish(
        db,
        season_id=_SEASON_ID,
        actor_user_id=uuid.uuid4(),
        card_printing_id=uuid.uuid4(),
        from_finish=CardFinish.NONFOIL,
        to_finish=CardFinish.FOIL,
        quantity=1,
    ),
    # Archive and finalize must also wait for a commissioner's pool edit (#420).
    "commissioner pool edit": lambda db: card_pool_services.update_card_pool_entry(
        db,
        season_id=_SEASON_ID,
        actor_user_id=uuid.uuid4(),
        owner_user_id=uuid.uuid4(),
        card_printing_id=uuid.uuid4(),
        finish=CardFinish.NONFOIL,
        quantity=1,
        expected_quantity=0,
    ),
}


@pytest.mark.parametrize("write_intake", list(_INTAKE_WRITES.values()), ids=list(_INTAKE_WRITES))
def test_every_intake_write_locks_its_season_for_share_before_anything_else(
    write_intake: Any,
) -> None:
    # Cancel, finalize and archive lock the Season FOR UPDATE first; an intake write that
    # locks pool and Vault rows before the Season can deadlock with them (#277 review R4).
    db = FakeCardPoolSession(execute_results=[[]])

    with pytest.raises(CardPoolNotFoundError):
        asyncio.run(write_intake(db))

    first_statement = str(
        cast(Any, db.executed_statements[0]).compile(dialect=POSTGRESQL_DIALECT)
    )
    assert "FROM seasons" in first_statement
    assert first_statement.rstrip().endswith("FOR SHARE")


# A card at 0 copies leaves the Season Pool, and season decks follow each pool save (#335).

# Week 1's Weekly Add is still open on this day.
_IN_WEEK_ONE = datetime(2026, 6, 3, 12, 0, tzinfo=UTC)


def _swap_world(printings: int = 2) -> SimpleNamespace:
    """A SQLite season with `printings` printings of Card A; services store the rows they add."""
    set_record = _set_record()
    cards = tuple(
        _card_record(
            set_record.id,
            name="Card A",
            search_name="card a",
            collector_number=str(number),
            cmc=None,
        )
        for number in range(1, printings + 1)
    )
    world = _pool_world(set_record, cards=cards)
    world.db = _StoringSQLiteSession(world.db.session)
    world.cards = cards
    world.set_record = set_record
    return world


def _store_week_one_pick(
    world: SimpleNamespace, card: CardPrinting, quantity: int = 1
) -> SeasonCardPoolEntry:
    """The owner's saved week 1 Weekly Add pick and the pool row it made."""
    owner = world.owner.id
    entry = _pool_entry(
        season_id=world.season.id, user_id=owner, card_printing_id=card.id, quantity=quantity
    )
    _store(
        world,
        entry,
        SeasonCardPoolWeeklyIntakeEntry(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=owner,
            week_number=1,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=quantity,
            entry_type="player_add",
            created_by_user_id=owner,
            created_at=datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
        ),
    )
    return entry


def _store_season_deck(
    world: SimpleNamespace, name: str, *cards: CardPrinting, user_id: uuid.UUID | None = None
) -> SeasonDeck:
    deck = SeasonDeck(
        id=uuid.uuid4(),
        season_id=world.season.id,
        user_id=user_id or world.owner.id,
        name=name,
        sort_order=0,
        created_at=datetime(2026, 5, 30, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 5, 30, 12, 0, tzinfo=UTC),
    )
    _store(world, deck)
    _store(
        world,
        *[
            SeasonDeckCard(
                id=uuid.uuid4(),
                season_deck_id=deck.id,
                card_printing_id=card.id,
                created_at=datetime(2026, 5, 30, 12, minute, tzinfo=UTC),
            )
            for minute, card in enumerate(cards)
        ],
    )
    return deck


def _deck_rows(world: SimpleNamespace, deck: SeasonDeck) -> list[tuple[uuid.UUID, str]]:
    """The deck's copies, oldest first: (row id, collector number)."""
    world.db.session.expire_all()
    rows = world.db.session.execute(
        select(SeasonDeckCard.id, CardPrinting.collector_number)
        .join(CardPrinting, CardPrinting.id == SeasonDeckCard.card_printing_id)
        .where(SeasonDeckCard.season_deck_id == deck.id)
        .order_by(SeasonDeckCard.created_at)
    ).all()
    return [(row_id, collector_number) for row_id, collector_number in rows]


def _deck_cards(world: SimpleNamespace, deck: SeasonDeck) -> list[str]:
    return [collector_number for _, collector_number in _deck_rows(world, deck)]


def _deck_updated_at(world: SimpleNamespace, deck: SeasonDeck) -> datetime:
    world.db.session.expire_all()
    # SQLite gives back the stored time without its zone.
    return cast(SeasonDeck, world.db.session.get(SeasonDeck, deck.id)).updated_at.replace(
        tzinfo=None
    )


def _deck_audits(world: SimpleNamespace) -> list[tuple[str, uuid.UUID | None, dict[str, Any]]]:
    return [
        (log.action, log.resource_id, log.metadata_json)
        for log in world.db.added
        if isinstance(log, AuditLog) and log.action.startswith("season_deck.")
    ]


def _week_one_version(world: SimpleNamespace) -> str:
    """The version a page that loads the owner's Weekly Add now gets."""
    return asyncio.run(
        card_pool_services.get_weekly_submission(
            world.db, season_id=world.season.id, actor_user_id=world.owner.id, week_number=1
        )
    ).version


def _save_week_one(
    world: SimpleNamespace, *picks: tuple[CardPrinting, CardFinish, int]
) -> card_pool_services.WeeklySubmission:
    return _save_week_one_built_on(world, _week_one_version(world), *picks)


def _save_week_one_built_on(
    world: SimpleNamespace, version: str | None, *picks: tuple[CardPrinting, CardFinish, int]
) -> card_pool_services.WeeklySubmission:
    return asyncio.run(
        card_pool_services.upsert_weekly_submission(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.owner.id,
            week_number=1,
            items=[
                {"card_printing_id": card.id, "finish": finish, "quantity": quantity}
                for card, finish, quantity in picks
            ],
            version=version,
            request_id="weekly-add-335",
            now=_IN_WEEK_ONE,
        )
    )


def test_a_weekly_add_removal_deletes_the_pool_row_and_keeps_the_intake_ledger() -> None:
    world = _swap_world(printings=1)
    (card,) = world.cards
    first_row = _store_week_one_pick(world, card, 2)

    _save_week_one(world)

    assert _stored_quantities(world) == {}
    assert _pool_rows(_read_pool(world, owner_id=world.owner.id)) == []
    # A regular-season snapshot taken now leaves the card out.
    assert (
        asyncio.run(season_snapshots._load_card_pool_rows(world.db, season_id=world.season.id))
        == []
    )
    # The ledger keeps the pick and its removal.
    assert sorted(
        entry.quantity_delta
        for entry in world.db.session.scalars(select(SeasonCardPoolWeeklyIntakeEntry)).all()
    ) == [-2, 2]

    # Picking the card again makes a new row.
    _save_week_one(world, (card, CardFinish.NONFOIL, 1))

    rows = world.db.session.scalars(select(SeasonCardPoolEntry)).all()
    assert [(row.quantity, row.id == first_row.id) for row in rows] == [(1, False)]


def test_a_pool_edit_to_zero_deletes_the_row_and_the_owners_deck_copies() -> None:
    world = _swap_world(printings=1)
    (card,) = world.cards
    _store_week_one_pick(world, card, 1)
    deck = _store_season_deck(world, "Deck X", card)

    result = asyncio.run(
        update_card_pool_entry(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.viewer.id,
            actor_global_roles=(GlobalRole.ADMIN,),
            owner_user_id=world.owner.id,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity=0,
            expected_quantity=1,
            request_id="pool-edit-335",
            # Week 1's Weekly Add has locked, so its pick is no longer open (#537).
            now=_AFTER_WEEK_ONE,
        )
    )

    assert result.entry.quantity == 0
    assert _stored_quantities(world) == {}
    assert _deck_cards(world, deck) == []
    assert _deck_updated_at(world, deck) == _AFTER_WEEK_ONE.replace(tzinfo=None)
    assert _deck_audits(world) == [
        (
            "season_deck.unowned_cards_removed",
            deck.id,
            {"owner_user_id": str(world.owner.id), "card_printing_id": str(card.id), "count": 1},
        )
    ]
    assert world.db.commit_count == 1


def _adjust_pool(
    world: SimpleNamespace, quantity_delta: int, *, now: datetime = _IN_WEEK_ONE
) -> WeeklyIntakeResult:
    """An admin records a week 1 adjustment of the owner's non-foil copies of the world's card."""
    return asyncio.run(
        record_commissioner_weekly_adjustment(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.viewer.id,
            actor_global_roles=(GlobalRole.ADMIN,),
            owner_user_id=world.owner.id,
            week_number=1,
            card_printing_id=world.card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=quantity_delta,
            now=now,
        )
    )


def _storing_finish_world(*, nonfoil: int, picks: int = 0) -> SimpleNamespace:
    """A _finish_world whose services store what they add; `picks` copies are open week 1 picks."""
    world = _finish_world(nonfoil=nonfoil)
    world.db = _StoringSQLiteSession(world.db.session)
    if picks:
        _store_weekly_add_pick(world, picks)
    return world


def _refused_pool_edit(
    world: SimpleNamespace, edit: Callable[[SimpleNamespace], object]
) -> CardPoolServiceError:
    """Runs a pool edit that must be refused, and checks it wrote nothing."""
    before = _stored_quantities(world)
    added, commits = len(world.db.added), world.db.commit_count
    with pytest.raises(CardPoolServiceError) as raised:
        edit(world)
    assert _stored_quantities(world) == before
    assert (len(world.db.added), world.db.commit_count) == (added, commits)
    return raised.value


# A commissioner's edit from `held` copies to `to` copies of the world's card, in week 1.
@pytest.mark.parametrize(
    "edit",
    [
        lambda world, held, to: _edit_pool(world, to, now=_IN_WEEK_ONE),
        lambda world, held, to: _adjust_pool(world, to - held),
    ],
    ids=["set quantity", "weekly adjustment"],
)
def test_a_commissioner_cannot_take_a_players_open_weekly_add_pick_out_of_the_pool(
    edit: Callable[..., object],
) -> None:
    # The pick stays listed in the Weekly Add, which then could not be saved (#537).
    world = _storing_finish_world(nonfoil=2, picks=1)
    owner_copies = (world.owner.id, CardFinish.NONFOIL)

    error = _refused_pool_edit(world, lambda world: edit(world, held=2, to=0))

    assert (error.status_code, error.code, error.message) == (
        422,
        "card_pool_copies_in_open_weekly_add",
        "This card is in the player's open Weekly Add; change it there.",
    )
    # The copy that is not an open pick can go; the pick can't.
    edit(world, held=2, to=1)
    assert _stored_quantities(world) == {owner_copies: 1}
    error = _refused_pool_edit(world, lambda world: edit(world, held=1, to=0))
    assert error.code == "card_pool_copies_in_open_weekly_add"
    # Raising stays allowed.
    edit(world, held=1, to=3)
    assert _stored_quantities(world) == {owner_copies: 3}


def test_after_a_refused_commissioner_edit_the_weekly_add_still_saves_without_the_pick() -> None:
    world = _storing_finish_world(nonfoil=1, picks=1)
    _refused_pool_edit(world, lambda world: _edit_pool(world, 0, now=_IN_WEEK_ONE))
    _refused_pool_edit(world, lambda world: _adjust_pool(world, -1))

    saved = _save_week_one(world)

    assert saved.items == []
    assert _stored_quantities(world) == {}


_STALE_POOL_EDIT = "This card's quantity changed since you opened it. Check it and save again."


def _pool_after_a_weekly_add() -> SimpleNamespace:
    """The commissioner's page loaded the owner's 2 copies; the owner's Weekly Add then made 3."""
    world = _storing_finish_world(nonfoil=2)
    _save_week_one(world, (world.card, CardFinish.NONFOIL, 1))
    assert _stored_quantities(world) == {(world.owner.id, CardFinish.NONFOIL): 3}
    return world


@pytest.mark.parametrize("expected_quantity", [2, None], ids=["the old count", "no count"])
def test_a_pool_edit_from_a_page_opened_before_a_change_is_refused_and_changes_nothing(
    expected_quantity: int | None,
) -> None:
    # Taking one off the 2 it showed would set 1 and undo the player's add (#970).
    world = _pool_after_a_weekly_add()
    vault = _vault_rows(world)

    error = _refused_pool_edit(
        world, lambda world: _edit_pool_seen(world, 1, expected_quantity, now=_IN_WEEK_ONE)
    )

    assert (error.status_code, error.code, error.message) == (
        409,
        "card_pool_entry_stale",
        _STALE_POOL_EDIT,
    )
    assert _vault_rows(world) == vault


def test_a_pool_edit_from_a_page_with_the_current_count_saves_moves_and_audits() -> None:
    world = _pool_after_a_weekly_add()

    _edit_pool_seen(world, 1, 3, now=_IN_WEEK_ONE)

    assert _stored_quantities(world) == {(world.owner.id, CardFinish.NONFOIL): 1}
    assert _vault_rows(world) == [(world.card.id, 0, 1)]
    [audit] = [
        log
        for log in world.db.added
        if isinstance(log, AuditLog) and log.action == "card_pool.update_quantity"
    ]
    assert (audit.outcome, audit.metadata_json["quantity"]) == (AuditOutcome.SUCCEEDED, 1)


@pytest.mark.parametrize("quantity_delta", [-1, 0])
def test_weekly_intake_only_adds_cards_and_a_refusal_changes_nothing(quantity_delta: int) -> None:
    # A removal would trade any pool card, even an initial-pool one, for a new pick (#581).
    world = _storing_finish_world(nonfoil=2)
    _store(
        world,
        _profile_entry(
            user_id=world.owner.id, card_printing_id=world.card.id, season_floor_quantity=2
        ),
    )

    def week_one_allowance() -> tuple[int, int]:
        allowance = asyncio.run(
            get_weekly_intake_allowance(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.owner.id,
                week_number=1,
                now=_IN_WEEK_ONE,
            )
        )
        return allowance.submitted_cards, allowance.remaining_cards

    allowance_before = week_one_allowance()

    error = _refused_pool_edit(
        world,
        lambda world: asyncio.run(
            record_weekly_intake(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.owner.id,
                week_number=1,
                card_printing_id=world.card.id,
                finish=CardFinish.NONFOIL,
                quantity_delta=quantity_delta,
                now=_IN_WEEK_ONE,
            )
        ),
    )

    assert (error.status_code, error.code, error.message) == (
        422,
        "weekly_intake_quantity_must_be_positive",
        "Weekly intake can only add cards.",
    )
    assert _stored_quantities(world) == {(world.owner.id, CardFinish.NONFOIL): 2}
    assert _vault_rows(world) == [(world.card.id, 0, 2)]
    assert week_one_allowance() == allowance_before


# Pool edits that would otherwise go through: the owner holds 2 copies and no open picks.
_POOL_EDITS = [
    lambda world: _edit_pool(world, 1, now=_IN_WEEK_ONE),
    lambda world: _adjust_pool(world, -1),
    lambda world: _change_finish(world, now=_IN_WEEK_ONE),
]
_POOL_EDIT_IDS = ["set quantity", "weekly adjustment", "finish change"]


def _ended_season_world(status: SeasonStatus) -> SimpleNamespace:
    """An ended season whose owner holds 2 copies, both in a season deck and in their Vault."""
    world = _storing_finish_world(nonfoil=2)
    world.deck = _store_season_deck(world, "Deck X", world.card, world.card)
    # At the season's end its copies became the player's own Vault copies.
    _store(
        world,
        _profile_entry(user_id=world.owner.id, card_printing_id=world.card.id, personal_quantity=2),
    )
    world.season.status = status
    world.db.session.commit()
    return world


def _vault_rows(world: SimpleNamespace) -> list[tuple[uuid.UUID, int, int]]:
    return [
        (entry.card_printing_id, entry.personal_quantity, entry.season_floor_quantity)
        for entry in world.db.session.scalars(select(ProfileVaultEntry)).all()
    ]


@pytest.mark.parametrize("status", [SeasonStatus.COMPLETED, SeasonStatus.ARCHIVED])
@pytest.mark.parametrize("edit", _POOL_EDITS, ids=_POOL_EDIT_IDS)
def test_an_ended_seasons_pool_does_not_change_nor_do_its_decks_and_vault(
    status: SeasonStatus, edit: Callable[[SimpleNamespace], object]
) -> None:
    # An ended season's pools are history; the Vault would not follow a change (#539).
    world = _ended_season_world(status)

    error = _refused_pool_edit(world, edit)

    assert (error.status_code, error.code, error.message) == (
        422,
        "season_archived",
        "This season has ended; its pools can't change.",
    )
    assert _deck_cards(world, world.deck) == ["42", "42"]
    assert _deck_audits(world) == []
    assert _vault_rows(world) == [(world.card.id, 2, 0)]


@pytest.mark.parametrize("status", [SeasonStatus.COMPLETED, SeasonStatus.ARCHIVED])
def test_fitting_season_decks_to_the_pool_skips_an_ended_season(status: SeasonStatus) -> None:
    world = _ended_season_world(status)
    # The deck holds 2 copies; the pool now has 1.
    world.db.session.execute(update(SeasonCardPoolEntry).values(quantity=1))
    world.db.session.commit()

    changes = asyncio.run(
        card_pool_services._fit_owner_season_decks_to_pool(
            world.db,
            season=world.season,
            owner_user_id=world.owner.id,
            actor_user_id=world.viewer.id,
            added_card_printing_ids=set(),
            request_id=None,
            timestamp=_IN_WEEK_ONE,
        )
    )

    assert changes == ()
    assert _deck_cards(world, world.deck) == ["42", "42"]


@pytest.mark.parametrize(
    ("edit", "deck_after"),
    # A finish change keeps the printing's total, so the deck keeps both copies.
    list(zip(_POOL_EDITS, (["42"], ["42"], ["42", "42"]), strict=True)),
    ids=_POOL_EDIT_IDS,
)
def test_a_running_seasons_pool_edits_still_fit_its_decks(
    edit: Callable[[SimpleNamespace], object], deck_after: list[str]
) -> None:
    world = _storing_finish_world(nonfoil=2)
    deck = _store_season_deck(world, "Deck X", world.card, world.card)
    world.season.status = SeasonStatus.ACTIVE
    world.db.session.commit()

    edit(world)

    assert _deck_cards(world, deck) == deck_after
    assert world.db.commit_count == 1


def test_a_pool_save_fits_decks_to_only_the_rows_the_season_pool_shows() -> None:
    # A draft season's set changed after Card X went into the pool, so the Season Pool hides it.
    world = _storing_finish_world(nonfoil=2)
    old_set = _set_record(code="old", name="Old Set")
    card_x = _card_record(
        old_set.id, name="Card X", search_name="card x", collector_number="7", cmc=None
    )
    _store(world, old_set)
    _store(
        world,
        card_x,
        _pool_entry(
            season_id=world.season.id,
            user_id=world.owner.id,
            card_printing_id=card_x.id,
            quantity=1,
        ),
    )
    deck = _store_season_deck(world, "Deck X", world.card, card_x)

    _edit_pool(world, 1, now=_IN_WEEK_ONE)

    # The fit drops Card X as the deck's ownership check does (#599).
    assert _deck_cards(world, deck) == ["42"]
    owned = asyncio.run(
        deck_services._load_season_card_pool_entries(
            world.db,
            season_id=world.season.id,
            user_id=world.owner.id,
            card_printing_ids={world.card.id, card_x.id},
        )
    )
    assert [entry.card_printing_id for entry in owned] == [world.card.id]


def test_a_commissioner_weekly_adjustment_also_updates_the_owners_decks() -> None:
    world = _swap_world(printings=1)
    (card,) = world.cards
    _store_week_one_pick(world, card, 2)
    deck = _store_season_deck(world, "Deck X", card, card)

    asyncio.run(
        record_commissioner_weekly_adjustment(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.viewer.id,
            actor_global_roles=(GlobalRole.ADMIN,),
            owner_user_id=world.owner.id,
            week_number=1,
            card_printing_id=card.id,
            finish=CardFinish.NONFOIL,
            quantity_delta=-1,
            now=_AFTER_WEEK_ONE,
        )
    )

    assert _deck_cards(world, deck) == ["1"]


def test_a_finish_swap_in_the_weekly_add_leaves_season_decks_alone() -> None:
    world = _swap_world(printings=1)
    (card,) = world.cards
    _store_week_one_pick(world, card, 1)
    deck = _store_season_deck(world, "Deck X", card)

    result = _save_week_one(world, (card, CardFinish.FOIL, 1))

    assert _stored_quantities(world) == {(world.owner.id, CardFinish.FOIL): 1}
    # The deck copy now stands for the foil.
    assert _deck_cards(world, deck) == ["1"]
    assert _deck_updated_at(world, deck) == datetime(2026, 5, 30, 12, 0)
    assert _deck_audits(world) == []
    assert result.deck_changes == ()


def test_a_printing_swap_moves_the_deck_copy_and_the_vault_copy_to_the_new_printing() -> None:
    world = _swap_world(printings=2)
    first, second = world.cards
    owner = world.owner.id
    _store_week_one_pick(world, first, 1)
    _store(world, _profile_entry(user_id=owner, card_printing_id=first.id, season_floor_quantity=1))
    deck = _store_season_deck(world, "Deck X", first)

    result = _save_week_one(world, (second, CardFinish.NONFOIL, 1))

    # Same number of Card A copies, so the copy limit sees the same group.
    assert _deck_cards(world, deck) == ["2"]
    assert _deck_updated_at(world, deck) == _IN_WEEK_ONE.replace(tzinfo=None)
    assert _deck_audits(world) == [
        (
            "season_deck.cards_replaced",
            deck.id,
            {
                "owner_user_id": str(owner),
                "from_card_printing_id": str(first.id),
                "to_card_printing_id": str(second.id),
                "count": 1,
            },
        )
    ]
    response = vault_schemas.WeeklySubmissionSaveEnvelope.from_result(result).model_dump(
        mode="json"
    )
    assert response["deck_changes"] == [
        {
            "deck_id": str(deck.id),
            "deck_name": "Deck X",
            "kind": "replaced",
            "card_name": "Card A",
            "from_card_printing_id": str(first.id),
            "to_card_printing_id": str(second.id),
            "count": 1,
        }
    ]
    # The Vault's season copy follows the swap too.
    assert [
        (entry.card_printing_id, entry.season_floor_quantity)
        for entry in world.db.session.scalars(select(ProfileVaultEntry)).all()
    ] == [(second.id, 1)]


def test_a_printing_swap_of_one_of_two_copies_leaves_one_of_each() -> None:
    world = _swap_world(printings=2)
    first, second = world.cards
    _store_week_one_pick(world, first, 2)
    deck = _store_season_deck(world, "Deck X", first, first)

    _save_week_one(world, (first, CardFinish.NONFOIL, 1), (second, CardFinish.NONFOIL, 1))

    # The newer copy moves.
    assert _deck_cards(world, deck) == ["1", "2"]


def test_a_printing_added_in_the_same_save_replaces_before_an_older_owned_printing() -> None:
    world = _swap_world(printings=3)
    first, second, third = world.cards
    _store_week_one_pick(world, first, 1)
    # Owned from before, with room in the deck and the lowest pool row id.
    older = _pool_entry(
        season_id=world.season.id, user_id=world.owner.id, card_printing_id=third.id, quantity=1
    )
    older.id = uuid.UUID(int=1)
    _store(world, older)
    deck = _store_season_deck(world, "Deck X", first)

    _save_week_one(world, (second, CardFinish.NONFOIL, 1))

    assert _deck_cards(world, deck) == ["2"]


def test_without_a_same_save_printing_the_owned_printing_with_the_lowest_row_id_replaces() -> None:
    world = _swap_world(printings=3)
    first, second, third = world.cards
    _store_week_one_pick(world, first, 1)
    for card, row_id in ((second, 2), (third, 1)):
        entry = _pool_entry(
            season_id=world.season.id, user_id=world.owner.id, card_printing_id=card.id, quantity=1
        )
        entry.id = uuid.UUID(int=row_id)
        _store(world, entry)
    deck = _store_season_deck(world, "Deck X", first)

    _save_week_one(world)

    assert _deck_cards(world, deck) == ["3"]


def test_a_printing_swap_moves_the_copies_in_every_deck_that_used_it() -> None:
    world = _swap_world(printings=2)
    first, second = world.cards
    _store_week_one_pick(world, first, 1)
    deck_x = _store_season_deck(world, "Deck X", first)
    deck_y = _store_season_deck(world, "Deck Y", first)

    result = _save_week_one(world, (second, CardFinish.NONFOIL, 1))

    assert (_deck_cards(world, deck_x), _deck_cards(world, deck_y)) == (["2"], ["2"])
    assert [(change.deck_name, change.kind) for change in result.deck_changes] == [
        ("Deck X", "replaced"),
        ("Deck Y", "replaced"),
    ]


def test_a_card_removed_altogether_leaves_the_owners_season_decks_and_vault() -> None:
    world = _swap_world(printings=1)
    (card,) = world.cards
    owner = world.owner.id
    _store_week_one_pick(world, card, 1)
    other = _card_record(world.set_record.id, name="Card B", search_name="card b", cmc=None)
    plains = _basic_land(world.set_record, "Plains", "250")
    _store(world, other, plains)
    _store_week_one_pick(world, other, 1)
    _store(
        world,
        _profile_entry(user_id=owner, card_printing_id=card.id, season_floor_quantity=1),
        _profile_entry(
            user_id=owner, card_printing_id=other.id, personal_quantity=1, season_floor_quantity=1
        ),
    )
    deck_x = _store_season_deck(world, "Deck X", card, plains, plains)
    deck_y = _store_season_deck(world, "Deck Y", other, card)
    viewer_deck = _store_season_deck(world, "Deck X", card, user_id=world.viewer.id)
    vault_deck = ProfileDeck(
        id=uuid.uuid4(), user_id=owner, name="Vault Deck", minimum_legal_card_count=40
    )
    _store(world, vault_deck)
    _store(
        world,
        ProfileDeckCard(id=uuid.uuid4(), profile_deck_id=vault_deck.id, card_printing_id=card.id),
    )

    result = _save_week_one(world)

    # Basic lands stay, as included basic lands have no pool rows (#333).
    assert _deck_cards(world, deck_x) == ["250", "250"]
    assert _deck_cards(world, deck_y) == []
    assert [
        (change.deck_name, change.kind, change.card_name, change.to_card_printing_id, change.count)
        for change in result.deck_changes
    ] == [
        ("Deck X", "removed", "Card A", None, 1),
        ("Deck Y", "removed", "Card A", None, 1),
        ("Deck Y", "removed", "Card B", None, 1),
    ]
    assert [(action, resource_id) for action, resource_id, _ in _deck_audits(world)] == [
        ("season_deck.unowned_cards_removed", deck_x.id),
        ("season_deck.unowned_cards_removed", deck_y.id),
        ("season_deck.unowned_cards_removed", deck_y.id),
    ]
    # Another player's season deck and the owner's Vault deck keep the card.
    assert _deck_cards(world, viewer_deck) == ["1"]
    assert world.db.session.scalars(select(ProfileDeckCard.card_printing_id)).all() == [card.id]
    # The Vault drops the season copies; a personal copy stays.
    assert [
        (entry.card_printing_id, entry.personal_quantity, entry.season_floor_quantity)
        for entry in world.db.session.scalars(select(ProfileVaultEntry)).all()
    ] == [(other.id, 1, 0)]


def test_a_pool_drop_with_no_replacement_removes_only_the_newest_extra_copies() -> None:
    world = _swap_world(printings=1)
    (card,) = world.cards
    _store_week_one_pick(world, card, 3)
    deck = _store_season_deck(world, "Deck X", card, card, card)
    before = _deck_rows(world, deck)

    _save_week_one(world, (card, CardFinish.NONFOIL, 2))

    assert _deck_rows(world, deck) == before[:2]
    assert [metadata["count"] for _, _, metadata in _deck_audits(world)] == [1]


# A Weekly Add save replaces the week's picks, so one built on picks that changed since its page
# loaded them would take the new ones out; it is refused (#809).


def _week_one_state(world: SimpleNamespace) -> dict[str, object]:
    """All that a Weekly Add save can change."""
    world.db.session.expire_all()
    rows = world.db.session.scalars
    return {
        "picks": sorted(
            (row.card_printing_id, row.finish, row.quantity_delta)
            for row in rows(select(SeasonCardPoolWeeklyIntakeEntry))
        ),
        "pool": sorted(
            (row.card_printing_id, row.finish, row.quantity)
            for row in rows(select(SeasonCardPoolEntry))
        ),
        "vault": sorted(
            (row.card_printing_id, row.finish, row.personal_quantity, row.season_floor_quantity)
            for row in rows(select(ProfileVaultEntry))
        ),
        "decks": sorted(
            (row.season_deck_id, row.card_printing_id) for row in rows(select(SeasonDeckCard))
        ),
        "added": len(world.db.added),
    }


def _refuse_as_stale(
    world: SimpleNamespace, version: str | None, *picks: tuple[CardPrinting, CardFinish, int]
) -> None:
    """Saves picks that must be refused as stale, and checks it changed nothing."""
    before, commits = _week_one_state(world), world.db.commit_count
    with pytest.raises(CardPoolServiceError) as raised:
        _save_week_one_built_on(world, version, *picks)
    assert (raised.value.status_code, raised.value.code) == (409, "weekly_submission_stale")
    assert (_week_one_state(world), world.db.commit_count) == (before, commits)


def test_a_weekly_add_save_built_on_older_picks_is_refused_and_changes_nothing() -> None:
    world = _swap_world(printings=3)
    a, b, c = ((card, CardFinish.NONFOIL, 1) for card in world.cards)
    loaded = _save_week_one(world, a).version
    # Another window adds B, and a deck uses it.
    _save_week_one_built_on(world, loaded, a, b)
    deck = _store_season_deck(world, "Deck X", world.cards[1])

    _refuse_as_stale(world, loaded, a, c)
    _refuse_as_stale(world, None, a, c)

    # The same list built on the newest picks is the player's choice: B leaves, C comes.
    saved = _save_week_one(world, a, c)
    assert {item.card.id for item in saved.items} == {world.cards[0].id, world.cards[2].id}
    assert _deck_cards(world, deck) == ["3"]


def test_a_weekly_add_save_built_on_an_empty_week_is_refused_once_the_week_has_picks() -> None:
    world = _swap_world(printings=2)
    a, b = ((card, CardFinish.NONFOIL, 1) for card in world.cards)
    empty = _week_one_version(world)
    _refuse_as_stale(world, None, a)

    saved = _save_week_one_built_on(world, empty, a)

    assert saved.version == _week_one_version(world)
    _refuse_as_stale(world, empty, b)
    # The save's own version builds the next one.
    assert len(_save_week_one_built_on(world, saved.version, a, b).items) == 2


@pytest.mark.parametrize("sends_version", [True, False])
def test_a_weekly_add_save_equal_to_the_saved_picks_is_safe_whatever_its_version(
    sends_version: bool,
) -> None:
    world = _swap_world(printings=2)
    a, b = ((card, CardFinish.NONFOIL, 1) for card in world.cards)
    loaded = _week_one_version(world)
    first = _save_week_one_built_on(world, loaded, a, b)
    before = _week_one_state(world)

    # The save's answer was lost, so the page sends it again (#405).
    again = _save_week_one_built_on(world, loaded if sends_version else None, b, a)

    assert _week_one_state(world) == before
    assert again.version == first.version


def test_a_weekly_add_save_is_stale_after_a_change_of_finish_or_quantity_alone() -> None:
    world = _swap_world(printings=2)
    card, other = world.cards
    added = (other, CardFinish.NONFOIL, 1)
    loaded = _save_week_one(world, (card, CardFinish.NONFOIL, 1)).version

    foil = _save_week_one_built_on(world, loaded, (card, CardFinish.FOIL, 1)).version
    _refuse_as_stale(world, loaded, (card, CardFinish.NONFOIL, 1), added)
    two = _save_week_one_built_on(world, foil, (card, CardFinish.FOIL, 2)).version
    _refuse_as_stale(world, foil, (card, CardFinish.FOIL, 1), added)

    # Back to the picks the page loaded, nothing is lost by a save built on them.
    _save_week_one_built_on(world, two, (card, CardFinish.NONFOIL, 1))
    assert len(_save_week_one_built_on(world, loaded, added).items) == 1


def test_the_weekly_submission_version_does_not_depend_on_the_order_of_the_rows() -> None:
    # The query that reads the picks has no order.
    picks = {(uuid.UUID(int=number), CardFinish.NONFOIL): number for number in (1, 2, 3)}

    assert card_pool_services.weekly_submission_version(
        dict(reversed(picks.items()))
    ) == card_pool_services.weekly_submission_version(picks)


# A Vault holds at most 100,000 copies of one card in one finish, personal and season copies
# together: a season write that would pass it is refused, as a personal save is (#817).

_OVER_THE_VAULT_LIMIT = (
    "This would put more than 100,000 copies of Test Card in one finish in the Vault. "
    "Choose fewer copies, or lower the personal copies in that Vault first (only its owner can). "
    "No changes were made."
)


def _vault_limit_world(*, personal: int, floor: int = 2) -> SimpleNamespace:
    """The owner's Vault holds `personal` non-foil copies and `floor` more from the season."""
    world = _storing_finish_world(nonfoil=floor)
    _store(
        world,
        _profile_entry(
            user_id=world.owner.id,
            card_printing_id=world.card.id,
            personal_quantity=personal,
            season_floor_quantity=floor,
        ),
    )
    return world


def _store_other_running_season(world: SimpleNamespace, quantity: int) -> None:
    """Another running season whose pool holds `quantity` non-foil copies of the owner's card."""
    season = _season(world.set_record.id, world.viewer.id, status=SeasonStatus.ACTIVE)
    _store(world, season)
    _store(
        world,
        _pool_entry(
            season_id=season.id,
            user_id=world.owner.id,
            card_printing_id=world.card.id,
            quantity=quantity,
        ),
    )


def _refused_over_the_vault_limit(
    world: SimpleNamespace, write: Callable[[SimpleNamespace], object]
) -> CardPoolServiceError:
    """Runs a season write the Vault limit must refuse, and checks it stored nothing."""

    def stored() -> dict[str, object]:
        # The session double also lists what a rolled-back write added, so count the stored audits.
        audits = len(world.db.session.scalars(select(AuditLog.id)).all())
        return {**_week_one_state(world), "added": audits}

    before, commits = stored(), world.db.commit_count
    with pytest.raises(CardPoolServiceError) as raised:
        write(world)
    assert (raised.value.status_code, raised.value.code) == (422, "import_vault_quantity_exceeded")
    assert (stored(), world.db.commit_count) == (before, commits)
    return raised.value


# Adds non-foil copies, in week 1, to the 2 the owner holds.
@pytest.mark.parametrize(
    "add",
    [
        lambda world, copies: _save_week_one(world, (world.card, CardFinish.NONFOIL, copies)),
        lambda world, copies: _edit_pool(world, 2 + copies, now=_IN_WEEK_ONE),
        lambda world, copies: _adjust_pool(world, copies),
    ],
    ids=["weekly add", "commissioner edit", "commissioner weekly adjustment"],
)
def test_a_season_write_fills_a_vault_row_up_to_the_limit_and_no_further(
    add: Callable[[SimpleNamespace, int], object],
) -> None:
    world = _vault_limit_world(personal=99_997)

    error = _refused_over_the_vault_limit(world, lambda world: add(world, 2))

    assert error.message == _OVER_THE_VAULT_LIMIT
    add(world, 1)
    assert _vault_finish_rows(world) == {CardFinish.NONFOIL: (99_997, 3)}


def _commissioner_sets_pool(
    world: SimpleNamespace, quantity: int, expected_quantity: int
) -> httpx.Response:
    """The viewer, made the season's commissioner, sets the owner's non-foil copies by the API."""
    world.db.session.execute(
        update(SeasonParticipant)
        .where(SeasonParticipant.user_id == world.viewer.id)
        .values(role=SeasonParticipantRole.COMMISSIONER)
    )
    world.db.session.commit()
    commissioner = _season_manager_context("commissioner", user=world.viewer)
    app.dependency_overrides[get_db_session] = lambda: world.db
    app.dependency_overrides[require_verified_user] = lambda: commissioner
    url = f"/api/v1/seasons/{world.season.id}/card-pool/entries"
    edit = {
        "owner_user_id": str(world.owner.id),
        "card_printing_id": str(world.card.id),
        "finish": "nonfoil",
        "quantity": quantity,
        "expected_quantity": expected_quantity,
    }

    async def send() -> httpx.Response:
        # On this thread, as the world's SQLite connection needs; TestClient uses another one.
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            return await client.put(url, json=edit)

    return asyncio.run(send())


def test_a_commissioners_pool_edit_from_an_old_page_answers_409_and_changes_nothing() -> None:
    world = _pool_after_a_weekly_add()
    vault = _vault_rows(world)

    response = _commissioner_sets_pool(world, 1, expected_quantity=2)

    error = response.json()["error"]
    assert (response.status_code, error["code"], error["message"]) == (
        409,
        "card_pool_entry_stale",
        _STALE_POOL_EDIT,
    )
    assert _stored_quantities(world) == {(world.owner.id, CardFinish.NONFOIL): 3}
    assert _vault_rows(world) == vault
    assert world.db.session.scalars(
        select(AuditLog.id).where(AuditLog.action == "card_pool.update_quantity")
    ).all() == []


def test_a_commissioners_pool_edit_over_the_vault_limit_answers_422_and_changes_nothing() -> None:
    world = _vault_limit_world(personal=99_998)

    response = _commissioner_sets_pool(world, 3, expected_quantity=2)

    error = response.json()["error"]
    assert (response.status_code, error["code"], error["message"]) == (
        422,
        "import_vault_quantity_exceeded",
        _OVER_THE_VAULT_LIMIT,
    )
    assert _stored_quantities(world) == {(world.owner.id, CardFinish.NONFOIL): 2}
    assert _vault_finish_rows(world) == {CardFinish.NONFOIL: (99_998, 2)}
    assert world.db.session.scalars(select(AuditLog.id)).all() == []


def test_a_weekly_add_with_one_card_over_the_vault_limit_changes_nothing() -> None:
    world = _swap_world(printings=3)
    # A save takes picks out first, then adds by card id, so the refused card comes last.
    picked, fits, full = sorted(world.cards, key=lambda card: str(card.id))
    _store_week_one_pick(world, picked)
    deck = _store_season_deck(world, "Deck X", picked)
    _store(
        world,
        _profile_entry(
            user_id=world.owner.id, card_printing_id=picked.id, season_floor_quantity=1
        ),
        _profile_entry(
            user_id=world.owner.id, card_printing_id=full.id, personal_quantity=100_000
        ),
    )

    _refused_over_the_vault_limit(
        world,
        lambda world: _save_week_one(
            world, (fits, CardFinish.NONFOIL, 1), (full, CardFinish.NONFOIL, 1)
        ),
    )

    assert _deck_cards(world, deck) == [picked.collector_number]


def test_two_running_seasons_copies_alone_stop_at_the_vault_limit() -> None:
    # The owner has no Vault row for the card yet.
    world = _storing_finish_world(nonfoil=0)
    _store_other_running_season(world, 99_999)

    error = _refused_over_the_vault_limit(world, lambda world: _edit_pool(world, 2))

    # There are no personal copies to lower here; the message's other step, fewer copies, works.
    assert error.message == _OVER_THE_VAULT_LIMIT
    _edit_pool(world, 1)
    assert _vault_finish_rows(world) == {CardFinish.NONFOIL: (0, 100_000)}


def test_a_finish_change_stops_at_the_new_finishs_vault_limit_and_counts_no_other_finish() -> None:
    world = _vault_limit_world(personal=100_000)
    _store(
        world,
        _profile_entry(
            user_id=world.owner.id,
            card_printing_id=world.card.id,
            personal_quantity=99_999,
            finish=CardFinish.FOIL,
        ),
    )

    _refused_over_the_vault_limit(world, lambda world: _change_finish(world, quantity=2))

    _change_finish(world, quantity=1)
    assert _vault_finish_rows(world) == {
        CardFinish.NONFOIL: (100_000, 1),
        CardFinish.FOIL: (99_999, 1),
    }


@pytest.mark.parametrize("quantity", [2, 1, 0], ids=["kept", "lowered", "emptied"])
def test_a_vault_row_over_the_limit_still_takes_a_write_that_adds_no_copies(quantity: int) -> None:
    world = _vault_limit_world(personal=100_000)

    _edit_pool(world, quantity)

    assert _vault_finish_rows(world) == {CardFinish.NONFOIL: (100_000, quantity)}


@pytest.mark.parametrize("personal", [99_995, 100_000], ids=["at the limit", "over the limit"])
@pytest.mark.parametrize("ending", ["season end", "cancel"])
def test_a_season_ends_or_is_cancelled_whatever_the_vault_limit(ending: str, personal: int) -> None:
    # This season holds 3 of the 5 season copies; the other 2 stay in a running season.
    world = _vault_limit_world(personal=personal, floor=3)
    _store_other_running_season(world, 2)
    world.db.session.execute(update(ProfileVaultEntry).values(season_floor_quantity=5))
    if ending == "season end":
        world.season.status = SeasonStatus.COMPLETED
    world.db.session.commit()
    end_season = (
        card_pool_services.move_ended_season_cards_to_profile_vaults
        if ending == "season end"
        else season_lifecycle._delete_published_season_owned_rows
    )

    asyncio.run(end_season(world.db, season_id=world.season.id, timestamp=_AFTER_WEEK_ONE))
    world.db.session.commit()

    # An ended season's 3 copies become the player's own; a cancelled season's leave the Vault.
    kept = personal + 3 if ending == "season end" else personal
    assert _vault_finish_rows(world) == {CardFinish.NONFOIL: (kept, 2)}


def test_a_personal_save_still_goes_through_after_season_copies_fill_a_vault_row() -> None:
    world = _swap_world(printings=2)
    full, other = world.cards
    owner = world.owner.id
    _store(
        world,
        _profile_entry(user_id=owner, card_printing_id=full.id, personal_quantity=99_999),
    )
    _save_week_one(world, (full, CardFinish.NONFOIL, 1))
    _refused_over_the_vault_limit(
        world, lambda world: _save_week_one(world, (full, CardFinish.NONFOIL, 2))
    )

    # The page sends every personal row again, the full one unchanged.
    asyncio.run(
        profile_vault.save_profile_vault(
            world.db,
            user_id=owner,
            items=[
                profile_vault.ProfileVaultSaveItem(card_printing_id=full.id, personal_quantity=99_999),
                profile_vault.ProfileVaultSaveItem(card_printing_id=other.id, personal_quantity=2),
            ],
            vault_version=profile_vault.profile_vault_version(
                world.db.session.scalars(select(ProfileVaultEntry)).all()
            ),
        )
    )

    assert sorted(_vault_rows(world)) == sorted([(full.id, 99_999, 1), (other.id, 2, 0)])


def test_a_season_write_checks_the_vault_rows_current_copies_not_the_sessions_older_ones() -> None:
    world = _vault_limit_world(personal=1)
    held = world.db.session.scalars(select(ProfileVaultEntry)).one()
    # As another writer's commit does, this changes the row and not the session's copy of it.
    world.db.session.execute(
        update(ProfileVaultEntry)
        .values(personal_quantity=99_998)
        .execution_options(synchronize_session=False)
    )
    assert held.personal_quantity == 1

    with pytest.raises(CardPoolServiceError) as raised:
        _edit_pool(world, 3)

    assert raised.value.code == "import_vault_quantity_exceeded"


_CARD_REQUEST = {"card_printing_id": str(uuid.uuid4()), "owner_user_id": str(uuid.uuid4())}


# A huge number reached SQL or a timedelta and returned 500 (#450). Each case: the service,
# the route, where the number goes, its limit and the first value past it.
@pytest.mark.parametrize(
    ("service", "method", "path", "location", "field", "request_json", "limit", "over"),
    [
        (
            "update_card_pool_entry",
            "PUT",
            "card-pool/entries",
            "body",
            "quantity",
            _CARD_REQUEST,
            100_000,
            100_001,
        ),
        (
            "record_commissioner_weekly_adjustment",
            "POST",
            "card-pool/weekly-adjustments",
            "body",
            "week_number",
            {**_CARD_REQUEST, "quantity_delta": 1},
            1_000,
            1_001,
        ),
        (
            "record_commissioner_weekly_adjustment",
            "POST",
            "card-pool/weekly-adjustments",
            "body",
            "quantity_delta",
            {**_CARD_REQUEST, "week_number": 1},
            100_000,
            100_001,
        ),
        (
            "record_commissioner_weekly_adjustment",
            "POST",
            "card-pool/weekly-adjustments",
            "body",
            "quantity_delta",
            {**_CARD_REQUEST, "week_number": 1},
            -100_000,
            -100_001,
        ),
        (
            "upsert_weekly_submission",
            "PUT",
            "card-pool/weekly-submission",
            "body",
            "week_number",
            {"items": []},
            1_000,
            1_001,
        ),
        (
            "get_weekly_intake_allowance",
            "GET",
            "card-pool/weekly-intake/allowance",
            "query",
            "week_number",
            None,
            1_000,
            1_001,
        ),
        (
            "get_weekly_submission",
            "GET",
            "card-pool/weekly-submission",
            "query",
            "week_number",
            None,
            1_000,
            1_001,
        ),
        (
            "list_card_pool_breakdown",
            "GET",
            "card-pool/breakdown",
            "query",
            "week",
            None,
            1_000,
            1_001,
        ),
        (
            "list_card_pool",
            "GET",
            f"card-pools/{uuid.uuid4()}",
            "query",
            "week",
            None,
            1_000,
            1_001,
        ),
    ],
)
def test_card_pool_routes_cap_each_number(
    monkeypatch: pytest.MonkeyPatch,
    service: str,
    method: str,
    path: str,
    location: str,
    field: str,
    request_json: dict[str, object] | None,
    limit: int,
    over: int,
) -> None:
    values: list[object] = []

    async def fake_service(*args: object, **kwargs: object) -> None:
        values.append(kwargs[field])
        raise card_pool_services.CardPoolNotFoundError()

    monkeypatch.setattr(card_pool_services, service, fake_service)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    # The Commissioner keys open every one of these routes, the commissioner's tools too.
    app.dependency_overrides[require_verified_user] = lambda: _season_manager_context(
        "commissioner"
    )
    client = TestClient(app)

    def send(value: int) -> Any:
        url = f"/api/v1/seasons/{uuid.uuid4()}/{path}"
        if location == "query":
            return client.request(method, url, params={field: value})
        return client.request(method, url, json={**(request_json or {}), field: value})

    rejected = send(over)
    accepted = send(limit)

    assert rejected.status_code == 422
    assert rejected.json()["error"]["details"][0]["loc"] == [location, field]
    assert accepted.status_code == 404
    assert values == [limit]
