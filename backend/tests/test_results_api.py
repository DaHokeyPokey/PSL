from __future__ import annotations

import uuid
from collections.abc import Generator
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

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
    SeasonResultSubmissionKind,
)
from app.modules.seasons.results import (
    MatchPlayerTimeZone,
    MatchResultContext,
    MatchResultScore,
    MatchResultView,
)
from app.modules.seasons.standings import StandingRow
from app.modules.users.models import User, UserStatus
from tests.support.season_api_fixtures import SEASON_MANAGERS, _season_manager_context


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
        kind=SeasonResultSubmissionKind.ENTRY,
        winner_user_id=actor.id,
        player_one_game_wins=2,
        player_two_game_wins=1,
        note="Close match.",
        submitted_at=datetime(2099, 6, 2, 12, 0, tzinfo=UTC),
        updated_at=datetime(2099, 6, 2, 12, 0, 0, 123456, tzinfo=UTC),
    )
    return MatchResultContext(
        result=result,
        all_submissions=(submission,),
        visible_submissions=(submission,),
        auto_confirm_at=datetime(2099, 6, 8, 4, 0, tzinfo=UTC),
    )


def test_submit_result_requires_results_write_permission() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("results.read",)
    )
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{uuid.uuid4()}/matches/{uuid.uuid4()}/result",
        json={
            "winner_user_id": str(uuid.uuid4()),
            "player_one_game_wins": 2,
            "player_two_game_wins": 1,
            "note": "Close match.",
        },
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


# The commissioner's result actions: what follows the result's path, and the body.
_COMMISSIONER_ACTIONS: dict[str, tuple[str, dict[str, object] | None]] = {
    "resolve_match_result": ("/resolve", {"submission_id": str(uuid.uuid4())}),
    "reset_match_result": ("/reset", None),
    "forfeit_match": ("/forfeit", {"winner_user_id": str(uuid.uuid4())}),
    "cancel_match": ("/cancel", None),
}


@pytest.mark.parametrize("manager", list(SEASON_MANAGERS))
@pytest.mark.parametrize("action", list(_COMMISSIONER_ACTIONS))
def test_commissioner_result_actions_need_matches_write(
    monkeypatch: pytest.MonkeyPatch, action: str, manager: str
) -> None:
    # Every member holds results.write, so the route checks matches.write (#902).
    suffix, body = _COMMISSIONER_ACTIONS[action]
    calls: list[object] = []

    async def fake_action(*args: object, **kwargs: object) -> None:
        calls.append(kwargs)
        raise result_services.ResultNotFoundError()

    monkeypatch.setattr(result_services, action, fake_action)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _season_manager_context(manager)

    response = TestClient(app).post(
        f"/api/v1/seasons/{uuid.uuid4()}/matches/{uuid.uuid4()}/result{suffix}", json=body
    )

    # The service checks the season seat; the route lets only the key through to it.
    reaches_service = SEASON_MANAGERS[manager][2]
    assert (response.status_code, response.json()["error"]["code"]) == (
        (404, "result_not_found") if reaches_service else (403, "permission_required")
    )
    assert len(calls) == int(reaches_service)


_VERSION = "2099-06-01T12:00:00Z"
_SCORE = {"winner_user_id": str(uuid.uuid4()), "player_one_game_wins": 2, "player_two_game_wins": 0}
_RESULT_RESPONSES: dict[str, tuple[str, str, dict[str, object] | None]] = {
    "submit_match_result": ("POST", "", _SCORE),
    "edit_match_result": ("PATCH", "", {**_SCORE, "entry_version": _VERSION}),
    "withdraw_match_result": ("DELETE", f"?entry_version={_VERSION}", None),
    "confirm_match_result": ("POST", "/confirm", {"entry_version": _VERSION}),
    "dispute_match_result": ("POST", "/dispute", {"entry_version": _VERSION}),
    "get_match_result_view": ("GET", "", None),
}


@pytest.mark.parametrize("service", list(_RESULT_RESPONSES))
def test_every_result_response_passes_the_callers_keys_to_the_service(
    monkeypatch: pytest.MonkeyPatch, service: str
) -> None:
    # The manager-only fields need matches.write next to the season seat (#902).
    method, suffix, body = _RESULT_RESPONSES[service]
    calls: list[dict[str, object]] = []

    async def fake_service(*args: object, **kwargs: object) -> None:
        calls.append(kwargs)
        raise result_services.ResultNotFoundError()

    monkeypatch.setattr(result_services, service, fake_service)
    keys = ("results.read", "results.write", "matches.write")
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(permissions=keys)

    response = TestClient(app).request(
        method,
        f"/api/v1/seasons/{uuid.uuid4()}/matches/{uuid.uuid4()}/result{suffix}",
        json=body,
    )

    assert response.status_code == 404
    assert [call["actor_permissions"] for call in calls] == [keys]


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
        f"/api/v1/seasons/{season_id}/matches/{match_id}/result",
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
            "auto_confirm_at": "2099-06-08T04:00:00Z",
            "resolved_by_user_id": None,
            "resolved_at": None,
            "resolution_source": None,
            "submissions": [
                {
                    "id": str(context.visible_submissions[0].id),
                    "user_id": str(actor.id),
                    "kind": "entry",
                    "winner_user_id": str(actor.id),
                    "player_one_game_wins": 2,
                    "player_two_game_wins": 1,
                    "note": "Close match.",
                    "season_deck_id": None,
                    "season_deck_name": None,
                    "current_deck_name": None,
                    "has_deck": False,
                    "submitted_deck": None,
                    "submitted_at": "2099-06-02T12:00:00Z",
                    "updated_at": "2099-06-02T12:00:00.123456Z",
                }
            ],
        },
        # Only the result's own page reads why it's locked; a change that succeeded wasn't.
        "locked_reason": None,
    }


def _player_client(actor: User, permissions: tuple[str, ...] = ("results.write",)) -> TestClient:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=permissions, user=actor
    )
    return TestClient(app)


# Each action on an existing entry: its method, what follows the result's path, and its body.
_ENTRY_ACTIONS: dict[str, tuple[str, str, dict[str, object] | None]] = {
    "edit": (
        "PATCH",
        "",
        {
            "winner_user_id": str(uuid.uuid4()),
            "player_one_game_wins": 2,
            "player_two_game_wins": 0,
            "entry_version": "2099-06-02T12:00:00Z",
        },
    ),
    "withdraw": ("DELETE", "?entry_version=2099-06-02T12:00:00Z", None),
    "confirm": ("POST", "/confirm", {"entry_version": "2099-06-02T12:00:00Z"}),
    "dispute": ("POST", "/dispute", {"entry_version": "2099-06-02T12:00:00Z"}),
}


@pytest.mark.parametrize("action", list(_ENTRY_ACTIONS))
def test_result_entry_actions_require_results_write_permission(action: str) -> None:
    method, suffix, body = _ENTRY_ACTIONS[action]
    client = _player_client(_user(), permissions=("results.read",))

    response = client.request(
        method,
        f"/api/v1/seasons/{uuid.uuid4()}/matches/{uuid.uuid4()}/result{suffix}",
        json=body,
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"


def test_editing_and_withdrawing_an_entry_reach_the_entering_players_services(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="player-one")
    season_id, match_id = uuid.uuid4(), uuid.uuid4()
    context = _result_context(season_id=season_id, match_id=match_id, actor=actor)
    calls: dict[str, dict[str, object]] = {}

    async def fake_edit(*_args: object, **kwargs: object) -> MatchResultContext:
        calls["edit"] = kwargs
        return context

    async def fake_withdraw(*_args: object, **kwargs: object) -> MatchResultContext:
        calls["withdraw"] = kwargs
        return MatchResultContext(result=context.result, all_submissions=(), visible_submissions=())

    monkeypatch.setattr(result_services, "edit_match_result", fake_edit)
    monkeypatch.setattr(result_services, "withdraw_match_result", fake_withdraw)
    client = _player_client(actor)
    path = f"/api/v1/seasons/{season_id}/matches/{match_id}/result"

    edited = client.patch(
        path,
        json={
            "winner_user_id": str(actor.id),
            "player_one_game_wins": 2,
            "player_two_game_wins": 0,
            "note": "  Fixed the score.  ",
            "season_deck_id": None,
            "entry_version": "2099-06-02T12:00:00.123456Z",
        },
    )
    withdrawn = client.delete(path, params={"entry_version": "2099-06-02T12:00:00.123456+00:00"})

    assert edited.status_code == 200
    assert edited.json()["result"]["submissions"][0]["kind"] == "entry"
    assert calls["edit"]["actor_user_id"] == actor.id
    assert calls["edit"]["score"] == MatchResultScore(
        winner_user_id=actor.id, player_one_game_wins=2, player_two_game_wins=0
    )
    assert (calls["edit"]["note"], calls["edit"]["season_deck_id"]) == ("Fixed the score.", None)
    assert withdrawn.status_code == 200
    assert withdrawn.json()["result"]["submissions"] == []
    assert calls["withdraw"]["match_id"] == match_id
    # Both name the entry as the player saw it, to the microsecond (#811).
    seen = datetime(2099, 6, 2, 12, 0, 0, 123456, tzinfo=UTC)
    assert (calls["edit"]["entry_version"], calls["withdraw"]["entry_version"]) == (seen, seen)


@pytest.mark.parametrize("method", ["PATCH", "DELETE"])
def test_editing_or_withdrawing_without_the_entry_version_is_refused(
    monkeypatch: pytest.MonkeyPatch, method: str
) -> None:
    # No fallback to a write that can't tell whether the entry changed (#811).
    async def unreachable(*_args: object, **_kwargs: object) -> MatchResultContext:
        raise AssertionError("The service must not run without a version.")

    monkeypatch.setattr(result_services, "edit_match_result", unreachable)
    monkeypatch.setattr(result_services, "withdraw_match_result", unreachable)
    score = {
        "winner_user_id": str(uuid.uuid4()),
        "player_one_game_wins": 2,
        "player_two_game_wins": 0,
    }

    response = _player_client(_user()).request(
        method,
        f"/api/v1/seasons/{uuid.uuid4()}/matches/{uuid.uuid4()}/result",
        json=score if method == "PATCH" else None,
    )

    assert response.status_code == 422


@pytest.mark.parametrize("answer", ["confirm", "dispute"])
def test_the_other_player_answers_with_the_entry_version_they_saw(
    monkeypatch: pytest.MonkeyPatch,
    answer: str,
) -> None:
    actor = _user(username="player-two")
    season_id, match_id = uuid.uuid4(), uuid.uuid4()
    context = _result_context(season_id=season_id, match_id=match_id, actor=actor)
    calls: list[dict[str, object]] = []

    async def fake_answer(*_args: object, **kwargs: object) -> MatchResultContext:
        calls.append(kwargs)
        return context

    monkeypatch.setattr(result_services, f"{answer}_match_result", fake_answer)
    client = _player_client(actor)
    deck_id = uuid.uuid4()
    body: dict[str, object] = {
        "entry_version": "2099-06-02T12:00:00.123456Z",
        "season_deck_id": str(deck_id),
    }
    if answer == "dispute":
        body["note"] = "  He conceded game three.  "

    response = client.post(
        f"/api/v1/seasons/{season_id}/matches/{match_id}/result/{answer}", json=body
    )

    assert response.status_code == 200
    [call] = calls
    assert call["entry_version"] == datetime(2099, 6, 2, 12, 0, 0, 123456, tzinfo=UTC)
    assert (call["actor_user_id"], call["season_deck_id"]) == (actor.id, deck_id)
    if answer == "dispute":
        assert call["note"] == "He conceded game three."
    else:
        assert "note" not in call


@pytest.mark.parametrize("action", list(_ENTRY_ACTIONS))
def test_a_changed_entry_answers_409_with_its_code(
    monkeypatch: pytest.MonkeyPatch, action: str
) -> None:
    async def refuse(*_args: object, **_kwargs: object) -> MatchResultContext:
        raise result_services.ResultConflictError(
            code="result_entry_changed", message="The result was changed. Check it again."
        )

    monkeypatch.setattr(result_services, f"{action}_match_result", refuse)
    method, suffix, body = _ENTRY_ACTIONS[action]

    response = _player_client(_user()).request(
        method,
        f"/api/v1/seasons/{uuid.uuid4()}/matches/{uuid.uuid4()}/result{suffix}",
        json=body,
    )

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "result_entry_changed"


def test_a_confirmation_takes_no_note() -> None:
    client = _player_client(_user())

    response = client.post(
        f"/api/v1/seasons/{uuid.uuid4()}/matches/{uuid.uuid4()}/result/confirm",
        json={"entry_version": "2099-06-02T12:00:00Z", "note": "Sneaky."},
    )

    assert response.status_code == 422


def test_a_result_shows_a_deleted_decks_stored_deck_with_no_deck_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Deleting a deck clears the link (#511); the result still names the deck it stored (D-145).
    actor = _user(username="player-one")
    season_id, match_id = uuid.uuid4(), uuid.uuid4()
    context = _result_context(season_id=season_id, match_id=match_id, actor=actor)
    submission = context.visible_submissions[0]
    submission.season_deck_name = "Burn"
    context = replace(
        context,
        submitted_deck_cards={submission.id: ()},
        current_deck_names={submission.id: None},
    )

    async def fake_get_match_result_view(*args: object, **kwargs: object) -> MatchResultView:
        return MatchResultView(context=context, locked_reason=None, player_one=None, player_two=None)

    monkeypatch.setattr(result_services, "get_match_result_view", fake_get_match_result_view)

    response = _player_client(actor, ("results.read",)).get(
        f"/api/v1/seasons/{season_id}/matches/{match_id}/result"
    )

    assert response.status_code == 200
    [shown] = response.json()["result"]["submissions"]
    assert (shown["season_deck_id"], shown["season_deck_name"], shown["has_deck"]) == (
        None,
        "Burn",
        True,
    )
    assert shown["submitted_deck"] == {
        "season_deck_id": None,
        "season_deck_name": "Burn",
        "current_deck_name": None,
        "cards": [],
    }


def test_a_match_with_no_result_answers_200_with_no_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Not a 404, which the browser logs as an error on every unplayed match (#740). The players agree
    # a time before any result, so the answer still carries them and their time zones (#795).
    player_one_id, player_two_id = uuid.uuid4(), uuid.uuid4()

    async def fake_get_match_result_view(*args: object, **kwargs: object) -> MatchResultView:
        return MatchResultView(
            context=None,
            locked_reason=None,
            player_one=MatchPlayerTimeZone(user_id=player_one_id, time_zone="America/Chicago"),
            player_two=MatchPlayerTimeZone(user_id=player_two_id, time_zone=None),
        )

    monkeypatch.setattr(result_services, "get_match_result_view", fake_get_match_result_view)

    response = _player_client(_user(), ("results.read",)).get(
        f"/api/v1/seasons/{uuid.uuid4()}/matches/{uuid.uuid4()}/result"
    )

    assert response.status_code == 200
    assert response.json() == {
        "result": None,
        "locked_reason": None,
        "player_one": {"id": str(player_one_id), "time_zone": "America/Chicago"},
        "player_two": {"id": str(player_two_id), "time_zone": None},
    }


def _response_fields(schema: object, components: dict[str, Any], seen: set[str]) -> set[str]:
    """Every field name an answer can carry, at any depth."""
    if isinstance(schema, list):
        return {name for item in schema for name in _response_fields(item, components, seen)}
    if not isinstance(schema, dict):
        return set()
    names = set(schema.get("properties", {}))
    reference = str(schema.get("$ref", "")).removeprefix("#/components/schemas/")
    if reference and reference not in seen:
        seen.add(reference)
        names |= _response_fields(components[reference], components, seen)
    return names | {
        name for value in schema.values() for name in _response_fields(value, components, seen)
    }


def test_only_the_match_result_read_carries_the_players_time_zones() -> None:
    # No result write, schedule, playoff, standings, participant, home or notification answer does
    # (D-214, AID-728).
    spec = app.openapi()
    carriers = {
        (method, path)
        for path, operations in spec["paths"].items()
        for method, operation in operations.items()
        for response in operation["responses"].values()
        if "time_zone"
        in _response_fields(response.get("content", {}), spec["components"]["schemas"], set())
    }

    assert carriers == {("get", "/api/v1/seasons/{season_id}/matches/{match_id}/result")}


def test_a_result_names_who_settled_it_and_why_it_cant_change(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The match page's "How it was decided" and its locked box read these (#733, #736).
    actor = _user(username="player-one")
    commissioner_id = uuid.uuid4()
    season_id, match_id = uuid.uuid4(), uuid.uuid4()
    context = _result_context(season_id=season_id, match_id=match_id, actor=actor)
    context.result.status = SeasonMatchResultStatus.CONFIRMED
    context.result.resolved_by_user_id = commissioner_id
    context.result.resolved_at = datetime(2099, 6, 3, 12, 0, tzinfo=UTC)
    context.result.resolution_source = "submission_chosen"
    locked = "Regular-season results can't change once the playoff bracket is published."

    async def fake_get_match_result_view(*args: object, **kwargs: object) -> MatchResultView:
        return MatchResultView(
            context=context, locked_reason=locked, player_one=None, player_two=None
        )

    monkeypatch.setattr(result_services, "get_match_result_view", fake_get_match_result_view)

    response = _player_client(actor, ("results.read",)).get(
        f"/api/v1/seasons/{season_id}/matches/{match_id}/result"
    )

    assert response.status_code == 200
    body = response.json()
    assert body["locked_reason"] == locked
    assert (
        body["result"]["resolved_by_user_id"],
        body["result"]["resolved_at"],
        body["result"]["resolution_source"],
    ) == (str(commissioner_id), "2099-06-03T12:00:00Z", "submission_chosen")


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
