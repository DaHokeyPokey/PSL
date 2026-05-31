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
from app.modules.seasons import services as season_services
from app.modules.seasons.models import (
    Season,
    SeasonJoinPolicy,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
    SeasonVisibility,
    WeekDay,
)
from app.modules.seasons.services import (
    CreatedSeasonResult,
    SeasonDetailResult,
    SeasonLifecycleState,
    create_season,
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


class FakeSeasonSession:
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
    permissions: tuple[str, ...] = (),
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
        global_roles=roles,
        permissions=permissions,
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


def _season(set_id: uuid.UUID, creator_id: uuid.UUID, **overrides: object) -> Season:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "name": "Season One",
        "description": "A private description for participants.",
        "status": SeasonStatus.DRAFT,
        "visibility": SeasonVisibility.PUBLIC,
        "created_by_user_id": creator_id,
        "selected_set_id": set_id,
        "season_start_date": date(2026, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "business_timezone": "America/New_York",
        "join_policy": SeasonJoinPolicy.REQUEST_TO_JOIN,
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


def test_season_create_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.post("/api/v1/seasons", json={})

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
        }
    }


def test_legacy_league_routes_are_not_exposed() -> None:
    client = TestClient(app)

    response = client.get("/api/v1/leagues/search", params={"q": "Season"})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_season_create_requires_settings_write_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context()
    client = TestClient(app)

    response = client.post("/api/v1/seasons", json={})

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


def test_season_create_returns_participant_detail_and_safe_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    admin = _user(username="admin")
    set_record = _set_record()
    season = _season(set_record.id, admin.id)
    calls: list[dict[str, object]] = []

    async def fake_create_season(*args: object, **kwargs: object) -> CreatedSeasonResult:
        calls.append({"args": args, **kwargs})
        return CreatedSeasonResult(
            detail=SeasonDetailResult(
                season=season,
                selected_set=set_record,
                active_participant_count=1,
                pending_invite_count=0,
                pending_join_request_count=0,
                current_user_role=SeasonParticipantRole.COMMISSIONER,
                user_is_participant=True,
                user_has_pending_invite=False,
                user_has_pending_join_request=False,
                lifecycle=SeasonLifecycleState(
                    status=SeasonStatus.DRAFT,
                    phase="draft",
                    can_publish=True,
                    publish_blockers=(),
                    can_archive=False,
                    auto_archive_due_at=None,
                ),
            )
        )

    monkeypatch.setattr(season_services, "create_season", fake_create_season)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("season_settings.write",),
        user=admin,
    )
    client = TestClient(app)

    response = client.post(
        "/api/v1/seasons",
        json={
            "name": " Season One ",
            "description": " A private description for participants. ",
            "selected_set_id": str(set_record.id),
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "join_policy": "request_to_join",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "visibility": "public",
        },
    )

    assert response.status_code == 201
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["actor_user_id"] == admin.id
    assert calls[0]["name"] == "Season One"
    assert calls[0]["visibility"] is SeasonVisibility.PUBLIC
    assert calls[0]["week_start_day"] is WeekDay.SATURDAY
    assert calls[0]["business_timezone"] == "America/New_York"
    assert calls[0]["join_policy"] is SeasonJoinPolicy.REQUEST_TO_JOIN
    assert response.json() == {
        "season": {
            "id": str(season.id),
            "name": "Season One",
            "description": "A private description for participants.",
            "status": "draft",
            "visibility": "public",
            "selected_set": {
                "id": str(set_record.id),
                "code": "tst",
                "name": "Test Set",
            },
            "selected_set_id": str(set_record.id),
            "season_start_date": "2026-06-01",
            "week_start_day": "saturday",
            "business_timezone": "America/New_York",
            "join_policy": "request_to_join",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "max_copies_per_card": None,
            "active_participant_count": 1,
            "pending_invite_count": 0,
            "pending_join_request_count": 0,
            "current_user_role": "commissioner",
            "user_is_participant": True,
            "user_has_pending_invite": False,
            "user_has_pending_join_request": False,
            "lifecycle_phase": "draft",
            "can_publish": True,
            "publish_blockers": [],
            "can_archive": False,
            "auto_archive_due_at": None,
        }
    }
    assert "token" not in response.text
    assert "password" not in response.text


def test_create_season_adds_creator_commissioner_participant_and_audit_event() -> None:
    actor = _user()
    set_record = _set_record()
    db = FakeSeasonSession(execute_results=[[set_record]])

    result = asyncio.run(
        create_season(
            db,
            actor_user_id=actor.id,
            name="Season One",
            description=None,
            selected_set_id=set_record.id,
            season_start_date=date(2026, 6, 1),
            season_end_date=date(2026, 8, 31),
            playoff_start_date=None,
            playoff_end_date=None,
            playoff_slots=4,
            participant_limit=8,
            deck_minimum_size=40,
            max_copies_per_card=None,
            visibility=SeasonVisibility.PUBLIC,
            week_start_day=WeekDay.SATURDAY,
            business_timezone="America/New_York",
            join_policy=SeasonJoinPolicy.REQUEST_TO_JOIN,
            request_id="request-123",
        )
    )

    created_seasons = [item for item in db.added if isinstance(item, Season)]
    participants = [item for item in db.added if isinstance(item, SeasonParticipant)]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.detail.season is created_seasons[0]
    assert result.detail.selected_set is set_record
    assert result.detail.current_user_role is SeasonParticipantRole.COMMISSIONER
    assert participants[0].season_id == created_seasons[0].id
    assert participants[0].user_id == actor.id
    assert participants[0].role is SeasonParticipantRole.COMMISSIONER
    assert participants[0].status is SeasonParticipantStatus.ACTIVE
    assert participants[0].joined_via == "commissioner_action"
    assert audit_logs[0].action == "season.create"
    assert audit_logs[0].outcome is AuditOutcome.SUCCEEDED
    assert audit_logs[0].season_id == created_seasons[0].id
    assert audit_logs[0].request_id == "request-123"
    assert db.commit_count == 1
    assert db.rollback_count == 0
