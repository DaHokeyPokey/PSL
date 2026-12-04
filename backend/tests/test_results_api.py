from __future__ import annotations

import uuid
from collections.abc import Generator
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole, UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.seasons import results as result_services
from app.modules.seasons import snapshots as snapshot_services
from app.modules.seasons.models import (
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonResultSubmission,
)
from app.modules.seasons.results import MatchResultContext, MatchResultScore
from app.modules.seasons.standings import StandingRow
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


def _result_context(
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
    actor: User,
) -> MatchResultContext:
    result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=uuid.uuid4(),
        match_id=match_id,
        status=SeasonMatchResultStatus.PENDING,
        attempt_number=1,
    )
    submission = SeasonResultSubmission(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=result.schedule_id,
        match_id=match_id,
        user_id=actor.id,
        attempt_number=1,
        winner_user_id=actor.id,
        player_one_game_wins=2,
        player_two_game_wins=1,
        note="Close match.",
        submitted_at=datetime(2099, 6, 2, 12, 0, tzinfo=UTC),
    )
    return MatchResultContext(
        result=result,
        all_submissions=(submission,),
        visible_submissions=(submission,),
    )


def test_submit_result_requires_results_write_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("results.read",)
    )
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{uuid.uuid4()}/matches/{uuid.uuid4()}/result-submissions",
        json={
            "winner_user_id": str(uuid.uuid4()),
            "player_one_game_wins": 2,
            "player_two_game_wins": 1,
            "note": "Close match.",
        },
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


def test_submit_result_returns_privacy_filtered_submission(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="player-one")
    season_id = uuid.uuid4()
    match_id = uuid.uuid4()
    context = _result_context(season_id=season_id, match_id=match_id, actor=actor)
    calls: list[dict[str, object]] = []

    async def fake_submit_match_result(*args: object, **kwargs: object) -> MatchResultContext:
        calls.append({"args": args, **kwargs})
        return context

    monkeypatch.setattr(result_services, "submit_match_result", fake_submit_match_result)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("results.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{season_id}/matches/{match_id}/result-submissions",
        json={
            "winner_user_id": str(actor.id),
            "player_one_game_wins": 2,
            "player_two_game_wins": 1,
            "note": "Close match.",
            "season_deck_id": str(uuid.UUID("00000000-0000-0000-0000-000000000123")),
        },
    )

    assert response.status_code == 201
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season_id
    assert calls[0]["match_id"] == match_id
    assert calls[0]["actor_user_id"] == actor.id
    assert calls[0]["actor_global_roles"] == ()
    assert calls[0]["score"] == MatchResultScore(
        winner_user_id=actor.id,
        player_one_game_wins=2,
        player_two_game_wins=1,
    )
    assert calls[0]["season_deck_id"] == uuid.UUID("00000000-0000-0000-0000-000000000123")
    assert response.json() == {
        "result": {
            "id": str(context.result.id),
            "match_id": str(match_id),
            "status": "pending",
            "winner_user_id": None,
            "player_one_game_wins": None,
            "player_two_game_wins": None,
            "attempt_number": 1,
            "submissions": [
                {
                    "id": str(context.visible_submissions[0].id),
                    "user_id": str(actor.id),
                    "winner_user_id": str(actor.id),
                    "player_one_game_wins": 2,
                    "player_two_game_wins": 1,
                    "note": "Close match.",
                    "season_deck_id": None,
                    "season_deck_name": None,
                    "submitted_deck": None,
                    "submitted_at": "2099-06-02T12:00:00Z",
                }
            ],
        }
    }


def test_list_standings_requires_standings_read_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("results.read",)
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{uuid.uuid4()}/standings")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


def test_list_weekly_standings_returns_stored_snapshot(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    actor = _user(username="viewer")
    season_id = uuid.uuid4()
    calls: list[dict[str, object]] = []
    snapshot_user_id = uuid.uuid4()
    plain_user_id = uuid.uuid4()

    async def fake_get_weekly_standings(*args: object, **kwargs: object) -> list[dict[str, object]]:
        calls.append({"args": args, **kwargs})
        return [
            {
                "rank": 1,
                "user_id": str(snapshot_user_id),
                "username": "alice",
                "display_name": "Alice",
                "match_record": "2-0",
                "game_wins": 4,
                "total_points": 10,
                "power_ranking": "-",
                "avatar_path": f"{snapshot_user_id}-0f1e2d3c4b5a6978.png",
            },
            {
                "rank": 2,
                "user_id": str(plain_user_id),
                "username": "bob",
                "display_name": None,
                "match_record": "0-2",
                "game_wins": 0,
                "total_points": 0,
                "power_ranking": "-",
                "avatar_path": None,
            },
        ]

    monkeypatch.setattr(
        snapshot_services,
        "get_weekly_snapshot_standings",
        fake_get_weekly_standings,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("standings.read",),
        user=actor,
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{season_id}/standings?week=2")

    assert response.status_code == 200
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season_id
    assert calls[0]["week_number"] == 2
    assert calls[0]["actor_user_id"] == actor.id
    assert calls[0]["actor_global_roles"] == ()
    assert response.json()["standings"][0] == {
        "rank": 1,
        "member": {
            "id": str(snapshot_user_id),
            "username": "alice",
            "display_name": "Alice",
            "avatar_url": (
                f"/api/v1/seasons/{season_id}/members/{snapshot_user_id}/avatar?v=0f1e2d3c4b5a6978"
            ),
        },
        "match_record": "2-0",
        "game_wins": 4,
        "total_points": 10,
        "power_ranking": "-",
    }
    assert response.json()["standings"][1]["member"]["avatar_url"] is None


def test_list_standings_returns_member_columns(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    actor = _user(username="viewer")
    season_id = uuid.uuid4()
    alice = _user(username="alice", display_name="Alice")
    alice.avatar_path = f"{alice.id}-0f1e2d3c4b5a6978.png"
    bob = _user(username="bob", display_name="Bob")
    row = StandingRow(
        rank=1,
        user=alice,
        match_wins=1,
        match_losses=0,
        game_wins=2,
        total_points=5,
        power_ranking="-",
    )
    bob_row = StandingRow(
        rank=2,
        user=bob,
        match_wins=0,
        match_losses=1,
        game_wins=1,
        total_points=1,
        power_ranking="-",
    )
    calls: list[dict[str, object]] = []

    async def fake_get_standings(*args: object, **kwargs: object) -> tuple[StandingRow, ...]:
        calls.append({"args": args, **kwargs})
        return (row, bob_row)

    monkeypatch.setattr(result_services, "get_regular_season_standings", fake_get_standings)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("standings.read",),
        user=actor,
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{season_id}/standings")

    assert response.status_code == 200
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season_id
    assert calls[0]["actor_user_id"] == actor.id
    assert calls[0]["actor_global_roles"] == ()
    assert response.json() == {
        "standings": [
            {
                "rank": 1,
                "member": {
                    "id": str(alice.id),
                    "username": "alice",
                    "display_name": "Alice",
                    "avatar_url": (
                        f"/api/v1/seasons/{season_id}/members/{alice.id}/avatar?v=0f1e2d3c4b5a6978"
                    ),
                },
                "match_record": "1-0",
                "game_wins": 2,
                "total_points": 5,
                "power_ranking": "-",
            },
            {
                "rank": 2,
                "member": {
                    "id": str(bob.id),
                    "username": "bob",
                    "display_name": "Bob",
                    "avatar_url": None,
                },
                "match_record": "0-1",
                "game_wins": 1,
                "total_points": 1,
                "power_ranking": "-",
            },
        ]
    }


def test_standings_route_caps_the_week(monkeypatch: pytest.MonkeyPatch) -> None:
    # A huge week reached SQL and returned 500 (#450); the cap is 1,000 (AID-351).
    weeks: list[object] = []

    async def fake_get_weekly_standings(*args: object, **kwargs: object) -> None:
        weeks.append(kwargs["week_number"])
        raise snapshot_services.SnapshotNotFoundError()

    monkeypatch.setattr(
        snapshot_services,
        "get_weekly_snapshot_standings",
        fake_get_weekly_standings,
    )
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("standings.read",)
    )
    client = TestClient(app)
    path = f"/api/v1/seasons/{uuid.uuid4()}/standings"

    over = client.get(path, params={"week": 1_001})
    at_limit = client.get(path, params={"week": 1_000})

    assert over.status_code == 422
    assert over.json()["error"]["details"][0]["loc"] == ["query", "week"]
    assert at_limit.status_code == 404
    assert weeks == [1_000]
