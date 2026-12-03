from __future__ import annotations

import uuid
from datetime import UTC, datetime
from unittest.mock import ANY

import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_verified_user
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck
from tests.support.season_api_fixtures import (
    FakeDb,
    _season,
    _season_deck,
    _set_record,
    _user,
    _verified_context,
    clear_dependency_overrides,  # noqa: F401
)


def test_create_season_deck_route_uses_current_user_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    deck = _season_deck(season_id=season.id, user_id=actor.id, name="Season Build")
    calls: list[dict[str, object]] = []

    async def fake_create_season_deck(
        *args: object,
        **kwargs: object,
    ) -> deck_services.SeasonDeckResult:
        calls.append({"args": args, **kwargs})
        return deck_services.SeasonDeckResult(
            deck=deck,
            season=season,
            card_count=0,
            minimum_legal_card_count=season.deck_minimum_size,
            max_copies_per_card=season.max_copies_per_card,
        )

    monkeypatch.setattr(
        deck_services,
        "create_season_deck",
        fake_create_season_deck,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/{season.id}/decks",
        json={"name": "Season Build"},
    )

    assert response.status_code == 201
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "actor_global_roles": (),
            "name": "Season Build",
            "request_id": ANY,
        }
    ]
    assert response.json()["deck"]["id"] == str(deck.id)
    assert response.json()["deck"]["minimum_legal_card_count"] == 40

def test_export_season_deck_route_returns_profile_deck_summary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    season_deck = _season_deck(season_id=season.id, user_id=actor.id, name="Season Build")
    exported_profile = deck_services.ProfileDeckResult(
        deck=ProfileDeck(
            id=uuid.uuid4(),
            user_id=actor.id,
            name="Season Build",
            minimum_legal_card_count=season.deck_minimum_size,
            sort_order=0,
            created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
            updated_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
        ),
        card_count=12,
    )
    calls: list[dict[str, object]] = []

    async def fake_export(*args: object, **kwargs: object) -> deck_services.ProfileDeckResult:
        calls.append({"args": args, **kwargs})
        return exported_profile

    monkeypatch.setattr(
        deck_services,
        "export_season_deck_to_profile",
        fake_export,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.write",),
        user=actor,
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{season.id}/decks/{season_deck.id}/export")

    assert response.status_code == 201
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "deck_id": season_deck.id,
            "request_id": ANY,
        }
    ]
    assert response.json()["deck"]["name"] == "Season Build"
    assert response.json()["deck"]["card_count"] == 12


def test_season_card_usage_route_reads_the_current_users_decks_and_card_record(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    season_deck = _season_deck(season_id=season.id, user_id=actor.id, name="Season Build")
    calls: list[dict[str, object]] = []

    async def fake_card_usage(
        *args: object,
        **kwargs: object,
    ) -> deck_services.SeasonCardUsageResult:
        calls.append({"args": args, **kwargs})
        return deck_services.SeasonCardUsageResult(
            decks=(
                deck_services.DeckCardUsage(
                    deck_id=season_deck.id,
                    name="Season Build",
                    copy_count=2,
                ),
            ),
            record=deck_services.SeasonDeckStats(
                match_wins=2,
                match_losses=1,
                game_wins=4,
                game_losses=3,
                last_played_at=datetime(2026, 6, 27, 20, 0, tzinfo=UTC),
            ),
        )

    monkeypatch.setattr(deck_services, "get_season_card_usage", fake_card_usage, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.read",),
        user=actor,
    )
    client = TestClient(app)

    response = client.get(
        f"/api/v1/seasons/{season.id}/card-usage",
        params={"name": "Lightning Bolt"},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "season_id": season.id,
            "actor_user_id": actor.id,
            "card_name": "Lightning Bolt",
        }
    ]
    assert response.json() == {
        "decks": [{"id": str(season_deck.id), "name": "Season Build", "copy_count": 2}],
        "record": {
            "matches_played": 3,
            "match_wins": 2,
            "match_losses": 1,
            "game_wins": 4,
            "game_losses": 3,
            "match_win_rate": "67%",
            "game_win_rate": "57%",
            "last_played_at": "2026-06-27T20:00:00Z",
        },
    }


def test_season_card_usage_route_needs_deck_read_permission_and_a_card_name() -> None:
    actor = _user(username="member")
    season_id = uuid.uuid4()
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    assert client.get(
        f"/api/v1/seasons/{season_id}/card-usage", params={"name": "Lightning Bolt"}
    ).status_code == 403

    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_decks.read",),
        user=actor,
    )
    assert client.get(f"/api/v1/seasons/{season_id}/card-usage").status_code == 422
    assert client.get(
        f"/api/v1/seasons/{season_id}/card-usage", params={"name": ""}
    ).status_code == 422

