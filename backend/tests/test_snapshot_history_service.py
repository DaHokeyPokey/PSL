from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.seasons.models import (
    Season,
    SeasonFinalSnapshot,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
    SeasonVisibility,
    SeasonWeeklySnapshot,
    WeekDay,
)
from app.modules.seasons.snapshots import (
    capture_final_snapshot,
    capture_weekly_snapshot,
)
from app.modules.users.models import User, UserStatus
from app.modules.vault.models import SeasonCardPoolEntry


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


class FakeSnapshotSession:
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
        "description": "A private description for participants.",
        "status": SeasonStatus.ACTIVE,
        "visibility": SeasonVisibility.PUBLIC,
        "created_by_user_id": creator_id,
        "selected_set_id": set_id,
        "season_start_date": date(2026, 3, 7),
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


def _participant(*, season_id: uuid.UUID, user_id: uuid.UUID) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 3, 7, 15, 0, tzinfo=UTC),
    )


def _pool_entry(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
) -> SeasonCardPoolEntry:
    return SeasonCardPoolEntry(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        card_printing_id=card_printing_id,
        finish=CardFinish.NONFOIL,
        quantity=4,
        created_at=datetime(2026, 3, 7, 15, 0, tzinfo=UTC),
        updated_at=datetime(2026, 3, 8, 15, 0, tzinfo=UTC),
    )


def test_weekly_snapshot_uses_new_york_business_boundary_across_dst() -> None:
    actor = _user(username="commissioner")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    db = FakeSnapshotSession(execute_results=[[season], [], [], []])

    snapshot = asyncio.run(
        capture_weekly_snapshot(
            db,
            season_id=season.id,
            captured_by_user_id=actor.id,
            captured_at=datetime(2026, 3, 14, 4, 5, tzinfo=UTC),
        )
    )

    assert snapshot.week_number == 1
    assert snapshot.window_start_at == datetime(2026, 3, 7, 5, 0, tzinfo=UTC)
    assert snapshot.window_end_at == datetime(2026, 3, 14, 4, 0, tzinfo=UTC)
    assert snapshot.boundary_timezone == "America/New_York"
    assert snapshot.boundary_week_start_day is WeekDay.SATURDAY
    assert snapshot.captured_at == datetime(2026, 3, 14, 4, 5, tzinfo=UTC)
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_weekly_snapshot_is_idempotent_for_season_week() -> None:
    actor = _user(username="commissioner")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    existing = SeasonWeeklySnapshot(
        id=uuid.uuid4(),
        season_id=season.id,
        week_number=1,
        window_start_at=datetime(2026, 3, 7, 5, 0, tzinfo=UTC),
        window_end_at=datetime(2026, 3, 14, 4, 0, tzinfo=UTC),
        boundary_timezone="America/New_York",
        boundary_week_start_day=WeekDay.SATURDAY,
        captured_at=datetime(2026, 3, 14, 4, 5, tzinfo=UTC),
        captured_by_user_id=actor.id,
        snapshot_json={"season": {"id": str(season.id)}},
    )
    db = FakeSnapshotSession(execute_results=[[season], [existing]])

    snapshot = asyncio.run(
        capture_weekly_snapshot(
            db,
            season_id=season.id,
            captured_by_user_id=actor.id,
            captured_at=datetime(2026, 3, 14, 4, 30, tzinfo=UTC),
        )
    )

    assert snapshot is existing
    assert db.added == []
    assert db.flush_count == 0
    assert db.commit_count == 0
    assert db.rollback_count == 0


def test_weekly_snapshot_captures_safe_representative_state() -> None:
    actor = _user(username="commissioner")
    owner = _user(username="owner", email="owner@example.com", display_name="Pool Owner")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    participant = _participant(season_id=season.id, user_id=owner.id)
    card = _card_record(set_record.id)
    entry = _pool_entry(season_id=season.id, user_id=owner.id, card_printing_id=card.id)
    db = FakeSnapshotSession(
        execute_results=[
            [season],
            [],
            [(participant, owner)],
            [(entry, card, set_record, owner)],
        ]
    )

    snapshot = asyncio.run(
        capture_weekly_snapshot(
            db,
            season_id=season.id,
            captured_by_user_id=actor.id,
            captured_at=datetime(2026, 3, 14, 4, 5, tzinfo=UTC),
        )
    )

    assert snapshot.snapshot_json["season"] == {
        "id": str(season.id),
        "name": "Season One",
        "status": "active",
        "visibility": "public",
        "selected_set_id": str(set_record.id),
        "season_start_date": "2026-03-07",
        "season_end_date": "2026-08-31",
        "week_start_day": "saturday",
        "business_timezone": "America/New_York",
        "regular_season_finalized_at": None,
        "playoffs_finalized_at": None,
    }
    assert snapshot.snapshot_json["participants"] == [
        {
            "user_id": str(owner.id),
            "username": "owner",
            "display_name": "Pool Owner",
            "role": "member",
            "status": "active",
            "joined_at": "2026-03-07T15:00:00+00:00",
        }
    ]
    assert snapshot.snapshot_json["card_pools"] == [
        {
            "owner_user_id": str(owner.id),
            "owner_username": "owner",
            "card_printing_id": str(card.id),
            "card_name": "Test Card",
            "set_code": "tst",
            "collector_number": "42",
            "finish": "nonfoil",
            "quantity": 4,
        }
    ]
    assert snapshot.snapshot_json["decks"] == []
    assert snapshot.snapshot_json["matches"] == []
    assert snapshot.snapshot_json["standings"] == []
    assert snapshot.snapshot_json["leaderboard"] == []
    assert snapshot.snapshot_json["history"] == []
    assert "owner@example.com" not in str(snapshot.snapshot_json)
    assert "password" not in str(snapshot.snapshot_json).lower()
    assert db.added == [snapshot]
    assert db.commit_count == 1


def test_final_snapshot_is_idempotent_for_season() -> None:
    actor = _user(username="commissioner")
    set_record = _set_record()
    season = _season(
        set_record.id,
        actor.id,
        status=SeasonStatus.COMPLETED,
        regular_season_finalized_at=datetime(2026, 8, 31, 4, 0, tzinfo=UTC),
    )
    existing = SeasonFinalSnapshot(
        id=uuid.uuid4(),
        season_id=season.id,
        regular_season_finalized_at=season.regular_season_finalized_at,
        playoffs_finalized_at=None,
        captured_at=datetime(2026, 9, 1, 4, 5, tzinfo=UTC),
        captured_by_user_id=actor.id,
        boundary_timezone="America/New_York",
        snapshot_json={"season": {"id": str(season.id)}},
    )
    db = FakeSnapshotSession(execute_results=[[season], [existing]])

    snapshot = asyncio.run(
        capture_final_snapshot(
            db,
            season_id=season.id,
            captured_by_user_id=actor.id,
            captured_at=datetime(2026, 9, 1, 5, 5, tzinfo=UTC),
        )
    )

    assert snapshot is existing
    assert db.added == []
    assert db.flush_count == 0
    assert db.commit_count == 0
    assert db.rollback_count == 0
