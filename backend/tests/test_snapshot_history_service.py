from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any, cast

from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.seasons.models import (
    Season,
    SeasonFinalSnapshot,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    SeasonWeeklySnapshot,
    WeekDay,
)
from app.modules.seasons.snapshots import (
    _build_leaderboard_snapshot,
    capture_final_snapshot,
    capture_weekly_snapshot,
    get_weekly_snapshot_standings,
)
from app.modules.seasons.standings import StandingRow
from app.modules.users.models import User, UserStatus
from app.modules.vault.models import SeasonCardPoolEntry, SeasonCardPoolWeeklyIntakeEntry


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


class NoCardPoolQueriesSession(FakeSnapshotSession):
    async def execute(self, statement: object) -> FakeExecuteResult:
        assert "season_card_pool" not in str(statement)
        return await super().execute(statement)


class QueryAwareSnapshotSession(FakeSnapshotSession):
    def __init__(self, *, query_results: dict[str, list[object]], fallback_results: list[list[object]]) -> None:
        super().__init__(fallback_results)
        self.query_results = query_results

    async def execute(self, statement: object) -> FakeExecuteResult:
        statement_text = str(statement)
        for needle, rows in self.query_results.items():
            if needle in statement_text:
                return FakeExecuteResult(rows)
        return await super().execute(statement)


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
        "status": SeasonStatus.ACTIVE,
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
    quantity: int = 4,
) -> SeasonCardPoolEntry:
    return SeasonCardPoolEntry(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        card_printing_id=card_printing_id,
        finish=CardFinish.NONFOIL,
        quantity=quantity,
        created_at=datetime(2026, 3, 7, 15, 0, tzinfo=UTC),
        updated_at=datetime(2026, 3, 8, 15, 0, tzinfo=UTC),
    )


def _weekly_intake_entry(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    week_number: int,
    quantity_delta: int,
    entry_type: str = "player_add",
) -> SeasonCardPoolWeeklyIntakeEntry:
    return SeasonCardPoolWeeklyIntakeEntry(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        week_number=week_number,
        card_printing_id=card_printing_id,
        finish=CardFinish.NONFOIL,
        quantity_delta=quantity_delta,
        entry_type=entry_type,
        created_by_user_id=user_id,
        created_at=datetime(2026, 3, 7 + (week_number - 1) * 7, 15, 0, tzinfo=UTC),
    )


def test_weekly_snapshot_uses_new_york_business_boundary_across_dst() -> None:
    actor = _user(username="commissioner")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    db = FakeSnapshotSession(execute_results=[[season], [], [], [], [], []])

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
    entry = _weekly_intake_entry(
        season_id=season.id,
        user_id=owner.id,
        card_printing_id=card.id,
        week_number=1,
        quantity_delta=4,
    )
    db = FakeSnapshotSession(
        execute_results=[
            [season],
            [],
            [(participant, owner)],
            [(entry, card, set_record, owner)],
            [],
            [],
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


def test_weekly_snapshot_card_pools_only_include_intake_through_week() -> None:
    actor = _user(username="commissioner")
    owner = _user(username="owner", email="owner@example.com", display_name="Pool Owner")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    participant = _participant(season_id=season.id, user_id=owner.id)
    card = _card_record(set_record.id)
    current_entry = _pool_entry(
        season_id=season.id,
        user_id=owner.id,
        card_printing_id=card.id,
        quantity=6,
    )
    week_one_intake = _weekly_intake_entry(
        season_id=season.id,
        user_id=owner.id,
        card_printing_id=card.id,
        week_number=1,
        quantity_delta=2,
    )
    week_two_intake = _weekly_intake_entry(
        season_id=season.id,
        user_id=owner.id,
        card_printing_id=card.id,
        week_number=2,
        quantity_delta=4,
    )
    db = QueryAwareSnapshotSession(
        query_results={
            "season_card_pool_entries": [(current_entry, card, set_record, owner)],
            "season_card_pool_weekly_intake_entries": [
                (week_one_intake, card, set_record, owner),
                (week_two_intake, card, set_record, owner),
            ],
        },
        fallback_results=[[season], [], [(participant, owner)], [], []],
    )

    snapshot = asyncio.run(
        capture_weekly_snapshot(
            db,
            season_id=season.id,
            captured_by_user_id=actor.id,
            captured_at=datetime(2026, 3, 14, 4, 5, tzinfo=UTC),
        )
    )

    assert snapshot.week_number == 1
    assert snapshot.snapshot_json["card_pools"] == [
        {
            "owner_user_id": str(owner.id),
            "owner_username": "owner",
            "card_printing_id": str(card.id),
            "card_name": "Test Card",
            "set_code": "tst",
            "collector_number": "42",
            "finish": "nonfoil",
            "quantity": 2,
        }
    ]


def test_weekly_snapshot_includes_imported_pool_baseline() -> None:
    actor = _user(username="commissioner")
    owner = _user(username="owner", email="owner@example.com", display_name="Pool Owner")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    participant = _participant(season_id=season.id, user_id=owner.id)
    card = _card_record(set_record.id)
    baseline = _weekly_intake_entry(
        season_id=season.id,
        user_id=owner.id,
        card_printing_id=card.id,
        week_number=3,
        quantity_delta=6,
        entry_type="commissioner_adjustment",
    )
    db = QueryAwareSnapshotSession(
        query_results={
            "season_card_pool_weekly_intake_entries": [(baseline, card, set_record, owner)],
        },
        fallback_results=[[season], [], [(participant, owner)], [], []],
    )

    snapshot = asyncio.run(
        capture_weekly_snapshot(
            db,
            season_id=season.id,
            captured_by_user_id=actor.id,
            captured_at=datetime(2026, 3, 21, 4, 5, tzinfo=UTC),
            week_number=3,
        )
    )

    assert snapshot.snapshot_json["card_pools"] == [
        {
            "owner_user_id": str(owner.id),
            "owner_username": "owner",
            "card_printing_id": str(card.id),
            "card_name": "Test Card",
            "set_code": "tst",
            "collector_number": "42",
            "finish": "nonfoil",
            "quantity": 6,
        }
    ]


def test_weekly_snapshot_standings_only_include_results_through_week_window() -> None:
    actor = _user(username="commissioner")
    owner = _user(username="owner", email="owner@example.com", display_name="Pool Owner")
    challenger = _user(username="challenger", display_name="Challenger")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    owner_participant = _participant(season_id=season.id, user_id=owner.id)
    challenger_participant = _participant(season_id=season.id, user_id=challenger.id)
    regular_schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
        published_at=datetime(2026, 3, 7, 15, 0, tzinfo=UTC),
    )
    week_one = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=regular_schedule.id,
        round_number=1,
        label="Week 1",
        round_start_date=date(2026, 3, 7),
    )
    week_two = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=regular_schedule.id,
        round_number=2,
        label="Week 2",
        round_start_date=date(2026, 3, 14),
    )
    week_one_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        round_id=week_one.id,
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_participant_id=owner_participant.id,
        player_two_participant_id=challenger_participant.id,
        player_one_user_id=owner.id,
        player_two_user_id=challenger.id,
    )
    week_two_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        round_id=week_two.id,
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_participant_id=owner_participant.id,
        player_two_participant_id=challenger_participant.id,
        player_one_user_id=owner.id,
        player_two_user_id=challenger.id,
    )
    week_one_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        match_id=week_one_match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=owner.id,
        player_one_game_wins=2,
        player_two_game_wins=1,
        resolved_at=datetime(2026, 3, 13, 22, 0, tzinfo=UTC),
        resolution_source="automatic_confirmation",
    )
    week_two_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        match_id=week_two_match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=challenger.id,
        player_one_game_wins=0,
        player_two_game_wins=2,
        resolved_at=datetime(2026, 3, 20, 22, 0, tzinfo=UTC),
        resolution_source="automatic_confirmation",
    )
    db = FakeSnapshotSession(
        execute_results=[
            [season],
            [],
            [(challenger_participant, challenger), (owner_participant, owner)],
            [],
            [regular_schedule],
            [week_one, week_two],
            [week_one_match, week_two_match],
            [week_one_result, week_two_result],
            [],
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

    assert snapshot.week_number == 1
    assert snapshot.snapshot_json["standings"] == [
        {
            "rank": 1,
            "user_id": str(owner.id),
            "username": "owner",
            "display_name": "Pool Owner",
            "match_record": "1-0",
            "game_wins": 2,
            "total_points": 3,
            "power_ranking": "-",
        },
        {
            "rank": 2,
            "user_id": str(challenger.id),
            "username": "challenger",
            "display_name": "Challenger",
            "match_record": "0-1",
            "game_wins": 1,
            "total_points": 1,
            "power_ranking": "-",
        },
    ]


def test_weekly_standings_are_computed_through_that_week_when_no_snapshot_is_stored() -> None:
    owner = _user(username="owner", email="owner@example.com", display_name="Pool Owner")
    challenger = _user(username="challenger", display_name="Challenger")
    set_record = _set_record()
    season = _season(set_record.id, owner.id)
    owner_participant = _participant(season_id=season.id, user_id=owner.id)
    challenger_participant = _participant(season_id=season.id, user_id=challenger.id)
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    rounds = [
        SeasonScheduleRound(
            id=uuid.uuid4(),
            schedule_id=schedule.id,
            round_number=week,
            label=f"Week {week}",
            round_start_date=date(2026, 3, 7 * week),
        )
        for week in (1, 2)
    ]
    matches = [
        SeasonMatch(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            round_id=round_row.id,
            status=SeasonMatchStatus.COMPLETED,
            is_bye=False,
            player_one_participant_id=owner_participant.id,
            player_two_participant_id=challenger_participant.id,
            player_one_user_id=owner.id,
            player_two_user_id=challenger.id,
        )
        for round_row in rounds
    ]
    results = [
        SeasonMatchResult(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            match_id=match.id,
            status=SeasonMatchResultStatus.CONFIRMED,
            attempt_number=1,
            winner_user_id=winner.id,
            player_one_game_wins=owner_games,
            player_two_game_wins=challenger_games,
            resolved_at=datetime(2026, 3, 13, 22, 0, tzinfo=UTC),
            resolution_source="automatic_confirmation",
        )
        for match, winner, owner_games, challenger_games in (
            (matches[0], owner, 2, 1),
            (matches[1], challenger, 0, 2),
        )
    ]
    db = NoCardPoolQueriesSession(
        execute_results=[
            [season],
            [owner_participant],
            [],
            [(challenger_participant, challenger), (owner_participant, owner)],
            [schedule],
            [*rounds],
            [*matches],
            [*results],
            # The players' current pictures, in one lookup for the whole table.
            [(owner.id, f"{owner.id}-0f1e2d3c4b5a6978.png"), (challenger.id, None)],
        ]
    )

    standings = asyncio.run(
        get_weekly_snapshot_standings(
            db,
            season_id=season.id,
            week_number=1,
            actor_user_id=owner.id,
            actor_global_roles=(),
        )
    )

    assert [(row["username"], row["match_record"], row["avatar_path"]) for row in standings] == [
        ("owner", "1-0", f"{owner.id}-0f1e2d3c4b5a6978.png"),
        ("challenger", "0-1", None),
    ]
    assert db.execute_results == []


def test_weekly_snapshot_can_recalculate_existing_week_after_late_result() -> None:
    actor = _user(username="commissioner")
    owner = _user(username="owner", email="owner@example.com", display_name="Pool Owner")
    challenger = _user(username="challenger", display_name="Challenger")
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    owner_participant = _participant(season_id=season.id, user_id=owner.id)
    challenger_participant = _participant(season_id=season.id, user_id=challenger.id)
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
        snapshot_json={"standings": []},
    )
    regular_schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    week_one = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=regular_schedule.id,
        round_number=1,
        label="Week 1",
        round_start_date=date(2026, 3, 7),
    )
    week_one_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        round_id=week_one.id,
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_participant_id=owner_participant.id,
        player_two_participant_id=challenger_participant.id,
        player_one_user_id=owner.id,
        player_two_user_id=challenger.id,
    )
    late_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        match_id=week_one_match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=owner.id,
        player_one_game_wins=2,
        player_two_game_wins=0,
        resolved_at=datetime(2026, 3, 16, 22, 0, tzinfo=UTC),
        resolution_source="manager_resolution",
    )
    db = FakeSnapshotSession(
        execute_results=[
            [season],
            [existing],
            [(challenger_participant, challenger), (owner_participant, owner)],
            [],
            [regular_schedule],
            [week_one],
            [week_one_match],
            [late_result],
            [],
        ]
    )

    snapshot = asyncio.run(
        capture_weekly_snapshot(
            db,
            season_id=season.id,
            captured_by_user_id=actor.id,
            captured_at=datetime(2026, 3, 20, 16, 0, tzinfo=UTC),
            week_number=1,
            recalculate=True,
        )
    )

    standings = cast(list[dict[str, Any]], snapshot.snapshot_json["standings"])

    assert snapshot is existing
    assert standings[0]["username"] == "owner"
    assert standings[0]["match_record"] == "1-0"
    assert snapshot.captured_at == datetime(2026, 3, 20, 16, 0, tzinfo=UTC)
    assert db.flush_count == 1
    assert db.commit_count == 1


def test_final_snapshot_captures_regular_season_matches_standings_and_seed_preview() -> None:
    actor = _user(username="commissioner")
    owner = _user(username="owner", email="owner@example.com", display_name="Pool Owner")
    challenger = _user(username="challenger", display_name="Challenger")
    set_record = _set_record()
    finalized_at = datetime(2026, 8, 31, 4, 0, tzinfo=UTC)
    season = _season(
        set_record.id,
        actor.id,
        regular_season_finalized_at=finalized_at,
    )
    owner_participant = _participant(season_id=season.id, user_id=owner.id)
    challenger_participant = _participant(season_id=season.id, user_id=challenger.id)
    card = _card_record(set_record.id)
    owner_entry = _pool_entry(season_id=season.id, user_id=owner.id, card_printing_id=card.id)
    challenger_entry = _pool_entry(
        season_id=season.id,
        user_id=challenger.id,
        card_printing_id=card.id,
    )
    regular_schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
        published_at=finalized_at,
    )
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=regular_schedule.id,
        round_number=1,
        label="Week 1",
        round_start_date=date(2026, 3, 7),
    )
    regular_match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        round_id=round_record.id,
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_participant_id=owner_participant.id,
        player_two_participant_id=challenger_participant.id,
        player_one_user_id=owner.id,
        player_two_user_id=challenger.id,
        result_activity_started_at=finalized_at,
        # A date agreed without a time (D-155).
        agreed_match_date=date(2026, 8, 30),
    )
    final_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=regular_schedule.id,
        match_id=regular_match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=owner.id,
        player_one_game_wins=2,
        player_two_game_wins=1,
        resolved_at=finalized_at,
        resolution_source="manager_resolution",
    )
    db = FakeSnapshotSession(
        execute_results=[
            [season],
            [],
            [(challenger_participant, challenger), (owner_participant, owner)],
            [
                (challenger_entry, card, set_record, challenger),
                (owner_entry, card, set_record, owner),
            ],
            [regular_schedule],
            [round_record],
            [regular_match],
            [final_result],
            [],
        ]
    )

    snapshot = asyncio.run(
        capture_final_snapshot(
            db,
            season_id=season.id,
            captured_by_user_id=actor.id,
            captured_at=datetime(2026, 9, 1, 5, 5, tzinfo=UTC),
        )
    )

    assert snapshot.regular_season_finalized_at == finalized_at
    assert snapshot.snapshot_json["matches"] == [
        {
            "id": str(regular_match.id),
            "round_number": 1,
            "round_label": "Week 1",
            "status": "completed",
            "is_bye": False,
            "player_one_user_id": str(owner.id),
            "player_one_username": "owner",
            "player_two_user_id": str(challenger.id),
            "player_two_username": "challenger",
            "bye_user_id": None,
            "bye_username": None,
            "agreed_match_time_at": None,
            "agreed_match_date": "2026-08-30",
            "result_activity_started_at": "2026-08-31T04:00:00+00:00",
            "result_status": "confirmed",
            "winner_user_id": str(owner.id),
            "winner_username": "owner",
            "player_one_game_wins": 2,
            "player_two_game_wins": 1,
            "resolution_source": "manager_resolution",
        }
    ]
    assert snapshot.snapshot_json["standings"] == [
        {
            "rank": 1,
            "user_id": str(owner.id),
            "username": "owner",
            "display_name": "Pool Owner",
            "match_record": "1-0",
            "game_wins": 2,
            "total_points": 3,
            "power_ranking": "-",
        },
        {
            "rank": 2,
            "user_id": str(challenger.id),
            "username": "challenger",
            "display_name": "Challenger",
            "match_record": "0-1",
            "game_wins": 1,
            "total_points": 1,
            "power_ranking": "-",
        },
    ]
    assert snapshot.snapshot_json["leaderboard"] == [
        {
            "seed_number": 1,
            "user_id": str(owner.id),
            "username": "owner",
            "display_name": "Pool Owner",
            "match_record": "1-0",
            "total_points": 3,
            "power_ranking": "-",
        },
        {
            "seed_number": 2,
            "user_id": str(challenger.id),
            "username": "challenger",
            "display_name": "Challenger",
            "match_record": "0-1",
            "total_points": 1,
            "power_ranking": "-",
        },
    ]
    assert "owner@example.com" not in str(snapshot.snapshot_json)
    assert db.commit_count == 1



def test_final_snapshot_seed_preview_takes_seeds_from_the_published_bracket() -> None:
    actor = _user(username="commissioner")
    players = [_user(username=username) for username in ("first", "second", "third")]
    first, second, _third = players
    set_record = _set_record()
    season = _season(set_record.id, actor.id)
    regular_schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    db = FakeSnapshotSession(
        execute_results=[
            [season],
            [],
            [(_participant(season_id=season.id, user_id=player.id), player) for player in players],
            [],
            [regular_schedule],
            [],
            [],
            [],
            [],
        ]
    )

    snapshot = asyncio.run(
        capture_final_snapshot(
            db,
            season_id=season.id,
            # The commissioner swapped seeds 1 and 2 before publishing; "third" has no bracket seed.
            seed_number_by_user_id={first.id: 2, second.id: 1},
        )
    )

    standings = cast(list[dict[str, Any]], snapshot.snapshot_json["standings"])
    leaderboard = cast(list[dict[str, Any]], snapshot.snapshot_json["leaderboard"])
    assert [row["username"] for row in standings] == ["first", "second", "third"]
    assert [(entry["seed_number"], entry["username"]) for entry in leaderboard] == [
        (1, "second"),
        (2, "first"),
        (3, "third"),
    ]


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


def test_snapshot_leaderboard_seeds_every_player_regardless_of_playoff_slots() -> None:
    rows = tuple(
        StandingRow(
            rank=rank,
            user=_user(username=f"player-{rank}"),
            match_wins=3 - rank,
            match_losses=rank - 1,
            game_wins=0,
            total_points=3 * (3 - rank),
        )
        for rank in range(1, 4)
    )

    leaderboard = _build_leaderboard_snapshot(rows)

    assert [(entry["seed_number"], entry["username"]) for entry in leaderboard] == [
        (1, "player-1"),
        (2, "player-2"),
        (3, "player-3"),
    ]
