from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from datetime import UTC, date, datetime

import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole, UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import ScryfallSet
from app.modules.leagues import services as league_services
from app.modules.leagues.models import (
    League,
    LeagueInvite,
    LeagueInviteStatus,
    LeagueMembership,
    LeagueMembershipRole,
    LeagueMembershipStatus,
    LeagueStatus,
    LeagueVisibility,
    WeekDay,
)
from app.modules.leagues.services import (
    CreatedLeagueResult,
    LeagueCapacityError,
    LeagueDetailResult,
    LeagueSearchPage,
    LeagueSearchResult,
    create_league,
    update_league_settings,
)
from app.modules.users.models import User, UserStatus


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


class FakeLeagueSession:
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


def test_league_create_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.post("/api/v1/leagues", json={})

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
        }
    }


def test_league_create_returns_member_detail_and_safe_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user()
    set_record = _set_record()
    league = _league(set_record.id, actor.id)
    calls: list[dict[str, object]] = []

    async def fake_create_league(*args: object, **kwargs: object) -> CreatedLeagueResult:
        calls.append({"args": args, **kwargs})
        return CreatedLeagueResult(
            detail=LeagueDetailResult(
                league=league,
                selected_set=set_record,
                active_member_count=1,
                pending_invite_count=0,
                current_user_role=LeagueMembershipRole.COMMISSIONER,
                user_is_member=True,
                user_has_pending_invite=False,
            )
        )

    monkeypatch.setattr(league_services, "create_league", fake_create_league)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.post(
        "/api/v1/leagues",
        json={
            "name": " Friday Night Sealed ",
            "description": " A private description for members. ",
            "selected_set_id": str(set_record.id),
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "league_size_limit": 8,
            "deck_minimum_size": 40,
            "visibility": "public",
        },
    )

    assert response.status_code == 201
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["actor_user_id"] == actor.id
    assert calls[0]["name"] == "Friday Night Sealed"
    assert calls[0]["visibility"] is LeagueVisibility.PUBLIC
    assert calls[0]["week_start_day"] is WeekDay.SATURDAY
    assert response.json() == {
        "league": {
            "id": str(league.id),
            "name": "Friday Night Sealed",
            "description": "A private description for members.",
            "status": "draft",
            "visibility": "public",
            "selected_set": {
                "id": str(set_record.id),
                "code": "tst",
                "name": "Test Set",
            },
            "season_start_date": "2026-06-01",
            "week_start_day": "saturday",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "league_size_limit": 8,
            "deck_minimum_size": 40,
            "max_copies_per_card": None,
            "active_member_count": 1,
            "pending_invite_count": 0,
            "current_user_role": "commissioner",
            "user_is_member": True,
            "user_has_pending_invite": False,
        }
    }
    assert "token" not in response.text
    assert "password" not in response.text


def test_league_search_returns_limited_public_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user()
    commissioner = _user(username="commish", display_name="Commissioner")
    set_record = _set_record(code="fdn", name="Foundations")
    league = _league(set_record.id, commissioner.id, name="Foundations League")

    async def fake_search_leagues(*args: object, **kwargs: object) -> LeagueSearchPage:
        assert args == (fake_db,)
        assert kwargs == {
            "actor_user_id": actor.id,
            "query": "Foundations",
            "limit": 25,
            "offset": 0,
        }
        return LeagueSearchPage(
            results=[
                LeagueSearchResult(
                    league=league,
                    selected_set=set_record,
                    commissioner=commissioner,
                    active_member_count=3,
                    user_is_member=False,
                    user_has_pending_invite=True,
                )
            ],
            limit=25,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(league_services, "search_leagues", fake_search_leagues)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.get("/api/v1/leagues/search", params={"q": " Foundations "})

    assert response.status_code == 200
    assert response.json() == {
        "items": [
            {
                "id": str(league.id),
                "name": "Foundations League",
                "selected_set": {"code": "fdn", "name": "Foundations"},
                "season_start_date": "2026-06-01",
                "status": "draft",
                "active_member_count": 3,
                "league_size_limit": 8,
                "commissioner": {
                    "username": "commish",
                    "display_name": "Commissioner",
                },
                "user_is_member": False,
                "user_has_pending_invite": True,
            }
        ],
        "pagination": {"limit": 25, "offset": 0, "has_more": False},
    }
    assert "description" not in response.text
    assert "deck_minimum_size" not in response.text
    assert "max_copies_per_card" not in response.text
    assert "selected_set_id" not in response.text


def test_create_league_adds_creator_commissioner_membership_and_audit_event() -> None:
    actor = _user()
    set_record = _set_record()
    db = FakeLeagueSession(execute_results=[[set_record]])

    result = asyncio.run(
        create_league(
            db,
            actor_user_id=actor.id,
            name="Friday Night Sealed",
            description=None,
            selected_set_id=set_record.id,
            season_start_date=date(2026, 6, 1),
            season_end_date=date(2026, 8, 31),
            playoff_start_date=None,
            playoff_end_date=None,
            playoff_slots=4,
            league_size_limit=8,
            deck_minimum_size=40,
            max_copies_per_card=None,
            visibility=LeagueVisibility.PUBLIC,
            week_start_day=WeekDay.SATURDAY,
            request_id="request-123",
        )
    )

    created_leagues = [item for item in db.added if isinstance(item, League)]
    memberships = [item for item in db.added if isinstance(item, LeagueMembership)]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.detail.league is created_leagues[0]
    assert result.detail.selected_set is set_record
    assert result.detail.current_user_role is LeagueMembershipRole.COMMISSIONER
    assert memberships[0].league_id == created_leagues[0].id
    assert memberships[0].user_id == actor.id
    assert memberships[0].role is LeagueMembershipRole.COMMISSIONER
    assert memberships[0].status is LeagueMembershipStatus.ACTIVE
    assert audit_logs[0].action == "league.create"
    assert audit_logs[0].outcome is AuditOutcome.SUCCEEDED
    assert audit_logs[0].league_id == created_leagues[0].id
    assert audit_logs[0].request_id == "request-123"
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_update_settings_rejects_size_below_active_members_plus_pending_invites() -> None:
    actor = _user()
    set_record = _set_record()
    league = _league(set_record.id, actor.id)
    membership = LeagueMembership(
        id=uuid.uuid4(),
        league_id=league.id,
        user_id=actor.id,
        role=LeagueMembershipRole.COMMISSIONER,
        status=LeagueMembershipStatus.ACTIVE,
    )
    pending_invite = LeagueInvite(
        id=uuid.uuid4(),
        league_id=league.id,
        invitee_user_id=uuid.uuid4(),
        invited_by_user_id=actor.id,
        token_hash="sha256:invite-token",
        status=LeagueInviteStatus.PENDING,
        expires_at=datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
    )
    db = FakeLeagueSession(
        execute_results=[[league], [membership], [set_record], [membership], [pending_invite]]
    )

    with pytest.raises(LeagueCapacityError) as exc_info:
        asyncio.run(
            update_league_settings(
                db,
                league_id=league.id,
                actor_user_id=actor.id,
                actor_is_admin=False,
                selected_set_id=set_record.id,
                season_start_date=league.season_start_date,
                week_start_day=league.week_start_day,
                season_end_date=league.season_end_date,
                playoff_start_date=league.playoff_start_date,
                playoff_end_date=league.playoff_end_date,
                playoff_slots=league.playoff_slots,
                league_size_limit=1,
                deck_minimum_size=league.deck_minimum_size,
                max_copies_per_card=league.max_copies_per_card,
                visibility=league.visibility,
            )
        )

    assert exc_info.value.code == "league_capacity_too_small"
    assert db.commit_count == 0
    assert db.rollback_count == 1
