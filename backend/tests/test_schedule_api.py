from __future__ import annotations

import uuid
from collections.abc import Generator
from datetime import UTC, date, datetime
from unittest.mock import ANY

import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole, UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.seasons import schedules as schedule_services
from app.modules.seasons.models import (
    SeasonMatch,
    SeasonMatchStatus,
    SeasonSchedule,
    SeasonScheduleRound,
    SeasonScheduleStatus,
)
from app.modules.seasons.schedules import (
    ScheduleMatchResult,
    ScheduleResult,
    ScheduleResultSummary,
    ScheduleValidationResult,
)
from app.modules.users.models import User, UserStatus


class FakeDb:
    pass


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


def _schedule_result(season_id: uuid.UUID) -> ScheduleResult:
    player_one = _user(username="player-one", display_name="Player One")
    player_two = _user(username="player-two", display_name="Player Two")
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season_id,
        status=SeasonScheduleStatus.DRAFT,
        version=2,
    )
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Round 1",
        round_start_date=date(2099, 6, 1),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_user_id=player_one.id,
        player_two_user_id=player_two.id,
    )
    return ScheduleResult(
        schedule=schedule,
        rounds=(round_record,),
        matches=(
            ScheduleMatchResult(
                match=match,
                round=round_record,
                player_one=player_one,
                player_two=player_two,
                bye_player=None,
                result_summary=ScheduleResultSummary(
                    status="confirmed",
                    winner_user_id=player_one.id,
                    player_one_game_wins=2,
                    player_two_game_wins=1,
                    display_text="Player One wins 2-1",
                ),
            ),
        ),
        validation=ScheduleValidationResult(
            is_valid=True,
            blockers=(),
            expected_rounds=1,
            expected_pairings=1,
        ),
        warnings=("existing_draft_replaced",),
        participants=(player_one, player_two),
    )


def test_generate_schedule_requires_schedule_write_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("schedule.read",)
    )
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{uuid.uuid4()}/schedule/draft/generate",
        json={"replace_existing": True},
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


def test_generate_schedule_allows_admin_wildcard_permission(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="admin")
    season_id = uuid.uuid4()
    result = _schedule_result(season_id)
    calls: list[dict[str, object]] = []

    async def fake_generate_draft_schedule(*args: object, **kwargs: object) -> ScheduleResult:
        calls.append({"args": args, **kwargs})
        return result

    monkeypatch.setattr(schedule_services, "generate_draft_schedule", fake_generate_draft_schedule)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("admin.*",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{season_id}/schedule/draft/generate",
        json={"replace_existing": True},
    )

    assert response.status_code == 201
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season_id
    assert calls[0]["actor_user_id"] == actor.id
    assert calls[0]["actor_global_roles"] == (GlobalRole.ADMIN,)
    assert calls[0]["replace_existing"] is True
    player_one = result.matches[0].player_one
    player_two = result.matches[0].player_two
    assert player_one is not None
    assert player_two is not None
    assert response.json() == {
        "schedule": {
            "id": str(result.schedule.id),
            "season_id": str(season_id),
            "status": "draft",
            "version": 2,
            "published_at": None,
            "rounds": [
                {
                    "id": str(result.rounds[0].id),
                    "round_number": 1,
                    "label": "Round 1",
                    "round_start_date": "2099-06-01",
                }
            ],
            "matches": [
                {
                    "id": str(result.matches[0].match.id),
                    "round_number": 1,
                    "round_label": "Round 1",
                    "round_start_date": "2099-06-01",
                    "status": "scheduled",
                    "is_bye": False,
                    "is_main_table": False,
                    "player_one": {
                        "id": str(player_one.id),
                        "username": "player-one",
                        "display_name": "Player One",
                        "avatar_url": None,
                    },
                    "player_two": {
                        "id": str(player_two.id),
                        "username": "player-two",
                        "display_name": "Player Two",
                        "avatar_url": None,
                    },
                    "bye_player": None,
                    "agreed_match_time_at": None,
                    "agreed_match_date": None,
                    "agreed_match_time_set_by_user_id": None,
                    "result_summary": {
                        "status": "confirmed",
                        "winner_user_id": str(player_one.id),
                        "player_one_game_wins": 2,
                        "player_two_game_wins": 1,
                        "display_text": "Player One wins 2-1",
                    },
                }
            ],
            "validation": {
                "is_valid": True,
                "blockers": [],
                "expected_rounds": 1,
                "expected_pairings": 1,
            },
            "warnings": ["existing_draft_replaced"],
            "participants": [
                {
                    "id": str(player_one.id),
                    "username": "player-one",
                    "display_name": "Player One",
                    "avatar_url": None,
                },
                {
                    "id": str(player_two.id),
                    "username": "player-two",
                    "display_name": "Player Two",
                    "avatar_url": None,
                },
            ],
        }
    }


def test_schedule_gives_each_player_with_a_picture_their_season_avatar_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    season_id = uuid.uuid4()
    result = _schedule_result(season_id)
    pictured = result.matches[0].player_one
    assert pictured is not None
    pictured.avatar_path = f"{pictured.id}-0f1e2d3c4b5a6978.png"
    bye_player = _user(username="bye-player", display_name="Bye Player")
    bye_player.avatar_path = f"{bye_player.id}-a1b2c3d4e5f60718.webp"
    bye_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=result.schedule.id,
        round_id=result.rounds[0].id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=True,
        bye_user_id=bye_player.id,
    )
    result = ScheduleResult(
        schedule=result.schedule,
        rounds=result.rounds,
        matches=(
            *result.matches,
            ScheduleMatchResult(
                match=bye_match,
                round=result.rounds[0],
                player_one=None,
                player_two=None,
                bye_player=bye_player,
            ),
        ),
        validation=result.validation,
        warnings=(),
        participants=(*result.participants, bye_player),
    )

    async def fake_get_schedule(*args: object, **kwargs: object) -> ScheduleResult:
        return result

    monkeypatch.setattr(schedule_services, "get_schedule", fake_get_schedule)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("schedule.read",)
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{season_id}/schedule")

    assert response.status_code == 200
    schedule = response.json()["schedule"]
    pictured_url = f"/api/v1/seasons/{season_id}/members/{pictured.id}/avatar?v=0f1e2d3c4b5a6978"
    bye_url = f"/api/v1/seasons/{season_id}/members/{bye_player.id}/avatar?v=a1b2c3d4e5f60718"
    assert [
        (
            match["player_one"] and match["player_one"]["avatar_url"],
            match["player_two"] and match["player_two"]["avatar_url"],
            match["bye_player"] and match["bye_player"]["avatar_url"],
        )
        for match in schedule["matches"]
    ] == [(pictured_url, None, None), (None, None, bye_url)]
    assert [player["avatar_url"] for player in schedule["participants"]] == [
        pictured_url,
        None,
        bye_url,
    ]


def test_commissioner_can_set_match_as_main_table(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="commish")
    season_id = uuid.uuid4()
    result = _schedule_result(season_id).matches[0]
    setattr(result.match, "is_main_table", True)
    calls: list[dict[str, object]] = []

    async def fake_set_main_table_match(*args: object, **kwargs: object) -> ScheduleMatchResult:
        calls.append({"args": args, **kwargs})
        return result

    monkeypatch.setattr(
        schedule_services,
        "set_main_table_match",
        fake_set_main_table_match,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("schedule.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.put(
        f"/api/v1/seasons/{season_id}/schedule/matches/{result.match.id}/main-table",
        json={"is_main_table": True},
    )

    assert response.status_code == 200
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season_id
    assert calls[0]["match_id"] == result.match.id
    assert calls[0]["actor_user_id"] == actor.id
    assert calls[0]["actor_global_roles"] == ()
    assert calls[0]["is_main_table"] is True
    assert response.json()["match"]["is_main_table"] is True


def test_member_can_set_agreed_match_time_with_schedule_read_permission(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="player-one")
    season_id = uuid.uuid4()
    result = _schedule_result(season_id).matches[0]
    result.match.agreed_match_date = date(2099, 6, 2)
    result.match.agreed_match_time_set_by_user_id = actor.id
    calls: list[dict[str, object]] = []

    async def fake_set_agreed_match_time(*args: object, **kwargs: object) -> ScheduleMatchResult:
        calls.append({"args": args, **kwargs})
        return result

    monkeypatch.setattr(schedule_services, "set_agreed_match_time", fake_set_agreed_match_time)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("schedule.read",),
        user=actor,
    )
    client = TestClient(app)

    response = client.put(
        f"/api/v1/seasons/{season_id}/schedule/matches/{result.match.id}/agreed-time",
        # A date with no time (D-155).
        json={"agreed_match_date": "2099-06-02", "agreed_match_time_at": None},
    )

    assert response.status_code == 200
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season_id
    assert calls[0]["match_id"] == result.match.id
    assert calls[0]["actor_user_id"] == actor.id
    assert calls[0]["actor_global_roles"] == ()
    assert calls[0]["agreed_match_date"] == date(2099, 6, 2)
    assert calls[0]["agreed_match_time_at"] is None
    assert response.json()["match"]["agreed_match_date"] == "2099-06-02"
    assert response.json()["match"]["agreed_match_time_at"] is None


def test_publish_schedule_maps_validation_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="commish")
    season_id = uuid.uuid4()

    async def fake_publish_schedule(*args: object, **kwargs: object) -> ScheduleResult:
        del args, kwargs
        raise schedule_services.ScheduleValidationError(
            ("missing_pairing",),
            code="schedule_publish_blocked",
            message="Schedule cannot be published until it is a valid round robin.",
        )

    monkeypatch.setattr(schedule_services, "publish_schedule", fake_publish_schedule)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("schedule.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{season_id}/schedule/publish")

    assert response.status_code == 422
    assert response.json() == {
        "error": {
            "code": "schedule_publish_blocked",
            "message": "Schedule cannot be published until it is a valid round robin.",
            "request_id": ANY,
        }
    }


def test_edit_published_match_route_caps_the_round_number(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A huge round number reached SQL and returned 500 (#450); the cap is 1,000 (AID-351).
    rounds: list[object] = []

    async def fake_edit_published_match(*args: object, **kwargs: object) -> None:
        rounds.append(kwargs["round_number"])
        raise schedule_services.ScheduleNotFoundError()

    monkeypatch.setattr(schedule_services, "edit_published_match", fake_edit_published_match)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("schedule.write",)
    )
    client = TestClient(app)
    path = f"/api/v1/seasons/{uuid.uuid4()}/schedule/matches/{uuid.uuid4()}"
    players = {"player_one_user_id": str(uuid.uuid4()), "player_two_user_id": str(uuid.uuid4())}

    over = client.put(path, json={"round_number": 1_001, **players})
    at_limit = client.put(path, json={"round_number": 1_000, **players})

    assert over.status_code == 422
    assert over.json()["error"]["details"][0]["loc"] == ["body", "round_number"]
    assert at_limit.status_code == 404
    assert rounds == [1_000]


def test_edit_published_match_route_refuses_a_week_that_has_started(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_edit_published_match(*args: object, **kwargs: object) -> None:
        del args, kwargs
        raise schedule_services.ScheduleValidationError(
            ("target_week_started",),
            code="target_week_started",
            message="You can only move a match to a week that hasn't started.",
        )

    monkeypatch.setattr(schedule_services, "edit_published_match", fake_edit_published_match)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("schedule.write",)
    )
    client = TestClient(app)

    response = client.put(
        f"/api/v1/seasons/{uuid.uuid4()}/schedule/matches/{uuid.uuid4()}",
        json={
            "round_number": 2,
            "player_one_user_id": str(uuid.uuid4()),
            "player_two_user_id": str(uuid.uuid4()),
        },
    )

    assert response.status_code == 422
    assert response.json() == {
        "error": {
            "code": "target_week_started",
            "message": "You can only move a match to a week that hasn't started.",
            "request_id": ANY,
        }
    }
