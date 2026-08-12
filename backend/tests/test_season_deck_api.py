from __future__ import annotations

import uuid
from datetime import UTC, datetime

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
            "request_id": None,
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
            "request_id": None,
        }
    ]
    assert response.json()["deck"]["name"] == "Season Build"
    assert response.json()["deck"]["card_count"] == 12

