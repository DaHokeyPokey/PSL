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
from app.modules.seasons import playoffs as playoff_services
from app.modules.seasons import snapshots as snapshot_services
from app.modules.seasons.models import (
    SeasonFinalSnapshot,
    SeasonParticipantRole,
    SeasonPlayoffBracket,
    SeasonPlayoffBracketStatus,
    SeasonPlayoffMatch,
    SeasonPlayoffSeed,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleStatus,
)
from app.modules.seasons.playoffs import PlayoffBracketResult
from app.modules.users.models import User, UserStatus
from tests.test_playoff_services import (
    FakePlayoffSession,
    _bracket,
    _participant,
    _playoff_schedule,
    _season,
    publish_after_a_reordering_correction,
    reopen_blocked_by_result_activity,
)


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


def _playoff_result(season_id: uuid.UUID) -> PlayoffBracketResult:
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season_id,
        kind=SeasonScheduleKind.PLAYOFF,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
        published_at=datetime(2099, 9, 2, 12, 0, tzinfo=UTC),
    )
    bracket = SeasonPlayoffBracket(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=schedule.id,
        status=SeasonPlayoffBracketStatus.PUBLISHED,
        size=6,
        generated_at=datetime(2099, 9, 1, 12, 0, tzinfo=UTC),
        generated_by_user_id=uuid.uuid4(),
        published_at=datetime(2099, 9, 2, 12, 0, tzinfo=UTC),
        published_by_user_id=uuid.uuid4(),
    )
    seed = SeasonPlayoffSeed(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        seed_number=1,
        season_participant_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        final_place=1,
        final_label="Champion",
    )
    match = SeasonPlayoffMatch(
        id=uuid.uuid4(),
        bracket_id=bracket.id,
        schedule_id=schedule.id,
        round_number=1,
        match_number=1,
        label="Championship",
        bracket_stage="championship",
        player_one_seed_number=1,
        player_one_user_id=seed.user_id,
        winner_place=1,
        loser_place=2,
    )
    return PlayoffBracketResult(
        bracket=bracket,
        schedule=schedule,
        seeds=(seed,),
        matches=(match,),
        warnings=(),
    )


def test_generate_playoff_bracket_requires_playoff_write_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.read",)
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{uuid.uuid4()}/playoffs/generate", json={})

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


def test_generate_playoff_bracket_returns_draft_bracket(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    actor = _user(username="commissioner")
    season_id = uuid.uuid4()
    result = _playoff_result(season_id)
    result.bracket.status = SeasonPlayoffBracketStatus.DRAFT
    result.schedule.status = SeasonScheduleStatus.DRAFT
    result.schedule.published_at = None
    calls: list[dict[str, object]] = []

    async def fake_generate_playoff_bracket(
        *args: object,
        **kwargs: object,
    ) -> PlayoffBracketResult:
        calls.append({"args": args, **kwargs})
        return result

    monkeypatch.setattr(
        playoff_services,
        "generate_playoff_bracket",
        fake_generate_playoff_bracket,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{season_id}/playoffs/generate", json={})

    assert response.status_code == 201
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season_id
    assert calls[0]["actor_user_id"] == actor.id
    assert calls[0]["actor_global_roles"] == ()
    assert response.json()["playoff_bracket"]["status"] == "draft"
    assert response.json()["playoff_bracket"]["size"] == 6
    assert response.json()["playoff_bracket"]["schedule"]["kind"] == "playoff"
    assert response.json()["playoff_bracket"]["seeds"][0]["final_label"] == "Champion"
    assert response.json()["playoff_bracket"]["matches"][0]["label"] == "Championship"


def test_adjust_playoff_seed_order_requires_playoff_write_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.read",)
    )
    client = TestClient(app)

    response = client.put(
        f"/api/v1/seasons/{uuid.uuid4()}/playoffs/draft/seeds",
        json={"seed_user_ids": [str(uuid.uuid4()), str(uuid.uuid4())]},
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


def test_adjust_playoff_seed_order_returns_draft_bracket(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    actor = _user(username="commissioner")
    season_id = uuid.uuid4()
    result = _playoff_result(season_id)
    result.bracket.status = SeasonPlayoffBracketStatus.DRAFT
    result.schedule.status = SeasonScheduleStatus.DRAFT
    seed_user_ids = (uuid.uuid4(), uuid.uuid4())
    calls: list[dict[str, object]] = []

    async def fake_adjust_draft_playoff_seeds(
        *args: object,
        **kwargs: object,
    ) -> PlayoffBracketResult:
        calls.append({"args": args, **kwargs})
        return result

    monkeypatch.setattr(
        playoff_services,
        "adjust_draft_playoff_seeds",
        fake_adjust_draft_playoff_seeds,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.put(
        f"/api/v1/seasons/{season_id}/playoffs/draft/seeds",
        json={"seed_user_ids": [str(user_id) for user_id in seed_user_ids]},
    )

    assert response.status_code == 200
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season_id
    assert calls[0]["seed_user_ids"] == seed_user_ids
    assert calls[0]["actor_user_id"] == actor.id
    assert response.json()["playoff_bracket"]["status"] == "draft"


def test_get_published_playoff_bracket_requires_playoff_read_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("standings.read",)
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{uuid.uuid4()}/playoffs")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


def test_get_published_playoff_bracket_returns_bracket(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    season_id = uuid.uuid4()
    result = _playoff_result(season_id)
    calls: list[dict[str, object]] = []

    async def fake_get_playoff_bracket(*args: object, **kwargs: object) -> PlayoffBracketResult:
        calls.append({"args": args, **kwargs})
        return result

    monkeypatch.setattr(playoff_services, "get_playoff_bracket", fake_get_playoff_bracket)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.read",),
        user=actor,
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{season_id}/playoffs")

    assert response.status_code == 200
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season_id
    assert calls[0]["actor_user_id"] == actor.id
    assert response.json()["playoff_bracket"]["status"] == "published"
    # Each match's games won and round dates (#746), null while unknown.
    match = response.json()["playoff_bracket"]["matches"][0]
    for key in (
        "player_one_game_wins",
        "player_two_game_wins",
        "round_start_date",
        "round_end_date",
    ):
        assert match[key] is None


def test_get_playoff_bracket_by_id_returns_bracket(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    actor = _user(username="commissioner")
    season_id = uuid.uuid4()
    playoff_id = uuid.uuid4()
    result = _playoff_result(season_id)
    result.bracket.id = playoff_id
    calls: list[dict[str, object]] = []

    async def fake_get_playoff_bracket_by_id(*args: object, **kwargs: object) -> PlayoffBracketResult:
        calls.append({"args": args, **kwargs})
        return result

    monkeypatch.setattr(playoff_services, "get_playoff_bracket_by_id", fake_get_playoff_bracket_by_id)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.read",),
        user=actor,
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{season_id}/playoffs/{playoff_id}")

    assert response.status_code == 200
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season_id
    assert calls[0]["playoff_id"] == playoff_id
    assert calls[0]["actor_user_id"] == actor.id
    assert response.json()["playoff_bracket"]["id"] == str(playoff_id)


def test_get_regular_season_snapshot_for_playoff_returns_snapshot(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    season_id = uuid.uuid4()
    playoff_id = uuid.uuid4()
    captured_at = datetime(2099, 9, 2, 12, 0, tzinfo=UTC)
    snapshot = SeasonFinalSnapshot(
        id=uuid.uuid4(),
        season_id=season_id,
        regular_season_finalized_at=datetime(2099, 9, 2, 10, 0, tzinfo=UTC),
        playoffs_finalized_at=None,
        captured_at=captured_at,
        captured_by_user_id=uuid.uuid4(),
        boundary_timezone="America/New_York",
        snapshot_json={
            "season": {"id": str(season_id), "name": "Friday Sealed"},
            "standings": [{"rank": 1, "username": "player"}],
            "leaderboard": [{"seed_number": 1, "username": "player"}],
            "matches": [{"id": "match-1", "status": "completed"}],
        },
    )
    calls: list[dict[str, object]] = []

    async def fake_get_regular_season_snapshot_for_playoff(
        *args: object,
        **kwargs: object,
    ) -> SeasonFinalSnapshot:
        calls.append({"args": args, **kwargs})
        return snapshot

    monkeypatch.setattr(
        playoff_services,
        "get_regular_season_snapshot_for_playoff",
        fake_get_regular_season_snapshot_for_playoff,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.read",),
        user=actor,
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{season_id}/playoffs/{playoff_id}/regular-season")

    assert response.status_code == 200
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season_id
    assert calls[0]["playoff_id"] == playoff_id
    assert calls[0]["actor_user_id"] == actor.id
    assert response.json()["captured_at"] == captured_at.isoformat().replace("+00:00", "Z")
    assert response.json()["regular_season_snapshot"]["season"]["name"] == "Friday Sealed"
    assert response.json()["regular_season_snapshot"]["leaderboard"][0]["seed_number"] == 1


def test_finalize_playoff_bracket_requires_lifecycle_write_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.write",)
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{uuid.uuid4()}/playoffs/finalize")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


def test_reopen_playoff_bracket_says_why_it_is_refused_after_playoff_result_activity() -> None:
    actor, season, db = reopen_blocked_by_result_activity()
    app.dependency_overrides[get_db_session] = lambda: db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_lifecycle.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{season.id}/playoffs/reopen")

    assert response.status_code == 422
    error = response.json()["error"]
    assert (error["code"], error["message"]) == (
        "playoff_result_activity_started",
        "Playoff approval can't be reopened once a playoff result or submission is recorded.",
    )


def test_publish_playoff_bracket_answers_a_snapshot_refusal_as_a_422(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Approval saves the regular-season standings; a refusal there is a 422, not a 500 (#563).
    async def fake_publish_playoff_bracket(*args: object, **kwargs: object) -> PlayoffBracketResult:
        raise snapshot_services.SnapshotValidationError(
            code="timezone_required", message="Try again."
        )

    monkeypatch.setattr(playoff_services, "publish_playoff_bracket", fake_publish_playoff_bracket)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.write",)
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{uuid.uuid4()}/playoffs/publish")

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "timezone_required"


def test_publish_playoff_bracket_says_when_the_seed_order_differs_from_the_standings() -> None:
    actor, season, _, _, db = publish_after_a_reordering_correction()
    app.dependency_overrides[get_db_session] = lambda: db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.write",),
        user=actor,
    )
    client = TestClient(app)

    # No body means check the order.
    response = client.post(f"/api/v1/seasons/{season.id}/playoffs/publish")

    assert response.status_code == 422
    error = response.json()["error"]
    assert (error["code"], error["message"]) == (
        "playoff_seed_order_differs",
        "The seeds differ from the current standings. Regenerate the bracket, or publish with "
        "these seeds.",
    )


def test_publish_playoff_bracket_with_keep_seed_order_publishes_the_drafts_seeds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_capture_final_snapshot(*args: object, **kwargs: object) -> object:
        return object()

    monkeypatch.setattr(playoff_services, "capture_final_snapshot", fake_capture_final_snapshot)
    actor, season, _, seeds, db = publish_after_a_reordering_correction()
    app.dependency_overrides[get_db_session] = lambda: db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{season.id}/playoffs/publish", json={"keep_seed_order": True}
    )

    assert response.status_code == 200
    bracket = response.json()["playoff_bracket"]
    assert bracket["status"] == "published"
    assert [seed["user_id"] for seed in bracket["seeds"]] == [str(seed.user_id) for seed in seeds]


@pytest.mark.parametrize("view", ["", "/regular-season"])
@pytest.mark.parametrize(
    ("role", "status", "code"),
    [
        (SeasonParticipantRole.MEMBER, 404, "playoff_not_published"),
        (SeasonParticipantRole.COMMISSIONER, None, None),
        (None, 403, "playoff_permission_denied"),
    ],
)
def test_a_draft_bracket_tells_only_a_member_that_it_is_not_published(
    view: str,
    role: SeasonParticipantRole | None,
    status: int | None,
    code: str | None,
) -> None:
    actor = _user()
    season = _season(uuid.uuid4())
    schedule = _playoff_schedule(season.id, SeasonScheduleStatus.DRAFT)
    bracket = _bracket(season, schedule)
    participants: list[object] = (
        [] if role is None else [_participant(season_id=season.id, user_id=actor.id, role=role)]
    )
    db = FakePlayoffSession(
        execute_results=[[season], participants, [bracket], [schedule], [], [], [], []]
    )
    app.dependency_overrides[get_db_session] = lambda: db
    # The Commissioner role's keys: only the season seat decides (#902).
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.read", "playoffs.write"),
        user=actor,
    )

    response = TestClient(app).get(f"/api/v1/seasons/{season.id}/playoffs/{bracket.id}{view}")

    if role is SeasonParticipantRole.COMMISSIONER:
        # The commissioner still gets the draft; it has no regular-season snapshot yet.
        if view:
            assert response.json()["error"]["code"] == "season_snapshot_not_found"
        else:
            assert response.status_code == 200
            assert response.json()["playoff_bracket"]["status"] == "draft"
        return
    assert response.status_code == status
    assert response.json()["error"]["code"] == code
    # Nothing about the draft beyond that it isn't published.
    if role is SeasonParticipantRole.MEMBER:
        assert response.json()["error"]["message"] == "The playoff bracket isn't published yet."


def test_a_missing_bracket_answers_a_member_as_before() -> None:
    actor = _user()
    season = _season(uuid.uuid4())
    db = FakePlayoffSession(
        execute_results=[[season], [_participant(season_id=season.id, user_id=actor.id)], []]
    )
    app.dependency_overrides[get_db_session] = lambda: db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("playoffs.read",),
        user=actor,
    )

    response = TestClient(app).get(f"/api/v1/seasons/{season.id}/playoffs/{uuid.uuid4()}")

    assert response.status_code == 404
    error = response.json()["error"]
    assert (error["code"], error["message"]) == ("playoff_not_found", "Playoff not found.")
