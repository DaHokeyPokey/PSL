from __future__ import annotations

import asyncio
import uuid
from collections.abc import Callable, Coroutine
from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sqlalchemy import Delete
from sqlalchemy.exc import IntegrityError

from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks import profile_decks
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, ProfileDeckCard, SeasonDeck, SeasonDeckCard
from app.modules.decks.profile_decks import deck_cards_version
from app.modules.decks.schemas import (
    ProfileDeckListEnvelope,
    ProfileDeckResponse,
    SeasonDeckDetailEnvelope,
    SeasonDeckListEnvelope,
)
from app.modules.profile import dashboard as profile_dashboard
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonScheduleKind,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.vault.models import ProfileVaultEntry, SeasonCardPoolEntry
from tests.support.db_fakes import FakeExecuteResult
from tests.support.sandbox_fakes import POSTGRESQL_DIALECT
from tests.support.season_api_fixtures import _create_cancel_cleanup_sqlite_tables, _season_deck
from tests.test_profile_services import (
    _season_progress_world,
    _store_rows,
    _world_match,
    _world_result,
    _world_submission,
)


class FakeDeckSession:
    def __init__(self, execute_results: list[list[object]] | None = None) -> None:
        self.execute_results = execute_results or []
        self.executed_statements: list[object] = []
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.executed_statements.append(statement)
        if not self.execute_results:
            return FakeExecuteResult([])
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


def make_deck(
    *,
    user_id: uuid.UUID,
    name: str = "Starter Deck",
    minimum_legal_card_count: int = 60,
    sort_order: int = 0,
) -> ProfileDeck:
    return ProfileDeck(
        id=uuid.uuid4(),
        user_id=user_id,
        name=name,
        minimum_legal_card_count=minimum_legal_card_count,
        is_collection=False,
        sort_order=sort_order,
        created_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_season(
    *,
    selected_set_id: uuid.UUID,
    created_by_user_id: uuid.UUID,
    deck_minimum_size: int = 40,
    max_copies_per_card: int | None = None,
) -> Season:
    return Season(
        id=uuid.uuid4(),
        name="Season One",
        status=SeasonStatus.DRAFT,
        created_by_user_id=created_by_user_id,
        selected_set_id=selected_set_id,
        season_start_date=datetime(2026, 6, 7, tzinfo=UTC).date(),
        week_start_day=WeekDay.SATURDAY,
        business_timezone="America/New_York",
        season_end_date=None,
        playoff_start_date=None,
        playoff_end_date=None,
        playoff_slots=4,
        participant_limit=8,
        deck_minimum_size=deck_minimum_size,
        max_copies_per_card=max_copies_per_card,
    )


def make_participant(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    role: SeasonParticipantRole = SeasonParticipantRole.MEMBER,
) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=role,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_season_deck(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    name: str = "Season Build",
    sort_order: int = 0,
) -> SeasonDeck:
    return SeasonDeck(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        name=name,
        sort_order=sort_order,
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
    )


def make_season_pool_entry(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    quantity: int,
) -> SeasonCardPoolEntry:
    return SeasonCardPoolEntry(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        card_printing_id=card_printing_id,
        quantity=quantity,
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
    )


def make_set() -> ScryfallSet:
    return ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code="lea",
        name="Limited Edition Alpha",
        set_type="core",
        released_at=datetime(1993, 8, 5, tzinfo=UTC).date(),
        card_count=295,
        digital=False,
        is_allowed_for_beta=True,
        imported_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_card(
    set_id: uuid.UUID,
    *,
    name: str,
    collector_number: str,
    type_line: str | None = "Instant",
) -> CardPrinting:
    return CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        oracle_id=uuid.uuid4(),
        set_id=set_id,
        name=name,
        search_name=name.casefold(),
        collector_number=collector_number,
        rarity="common",
        mana_cost="{R}" if name != "Plains" else None,
        cmc=Decimal("1") if name != "Plains" else Decimal("0"),
        type_line=type_line,
        oracle_text="Deal 3 damage to any target." if name != "Plains" else None,
        power=None,
        toughness=None,
        colors=["R"] if name != "Plains" else [],
        color_identity=["R"] if name != "Plains" else [],
        keywords=[],
        layout="normal",
        image_uris={"small": "https://example.com/card.png"},
        legalities={"modern": "legal"},
        games=["paper"],
        finishes=["nonfoil", "foil"],
        digital=False,
        oversized=False,
        promo=False,
        is_allowed_for_beta=True,
        imported_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def test_list_season_decks_includes_visual_metadata() -> None:
    user_id = uuid.uuid4()
    set_record = make_set()
    season = make_season(selected_set_id=set_record.id, created_by_user_id=user_id)
    participant = make_participant(season_id=season.id, user_id=user_id)
    deck = make_season_deck(season_id=season.id, user_id=user_id)
    card = make_card(set_record.id, name="Season Card", collector_number="100")
    card.color_identity = ["B", "W"]
    deck_card = SeasonDeckCard(
        id=uuid.uuid4(),
        season_deck_id=deck.id,
        card_printing_id=card.id,
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
    )
    db = FakeDeckSession(
        execute_results=[
            [season],
            [participant],
            [deck],
            [(deck.id, 1)],
            [(deck_card, card, set_record, None)],
        ]
    )

    results = asyncio.run(
        deck_services.list_season_decks(
            db,
            season_id=season.id,
            owner_user_id=user_id,
            actor_user_id=user_id,
        )
    )

    assert results[0].representative_card is card
    assert results[0].representative_set is set_record
    assert results[0].color_identity == ("W", "B")
    assert results[0].key_cards == ((card, set_record),)
    assert results[0].mana_curve == (0, 1, 0, 0, 0, 0, 0, 0)
    assert len(db.executed_statements) == 6
    payload = SeasonDeckListEnvelope.from_results(results).model_dump(mode="json")["decks"][0]
    assert [key_card["id"] for key_card in payload["key_cards"]] == [str(card.id)]
    assert payload["mana_curve"] == [0, 1, 0, 0, 0, 0, 0, 0]


DeckMatchRow = tuple[
    SeasonResultSubmission,
    SeasonMatchResult,
    SeasonMatch,
    SeasonScheduleStatus,
    SeasonScheduleKind,
    int,
    str | None,
    str,
    SeasonParticipant,
    SeasonParticipant,
    str | None,
]


def make_deck_match_rows(
    *,
    user_id: uuid.UUID,
    submissions: list[tuple[uuid.UUID | None, int]],
    submitted_at: datetime,
    won: bool = True,
    user_games: int = 2,
    opponent_games: int = 1,
    user_is_player_one: bool = True,
    status: SeasonMatchResultStatus = SeasonMatchResultStatus.CONFIRMED,
    result_attempt: int = 1,
    schedule_status: SeasonScheduleStatus = SeasonScheduleStatus.PUBLISHED,
    opponent_status: SeasonParticipantStatus = SeasonParticipantStatus.ACTIVE,
    schedule_kind: SeasonScheduleKind = SeasonScheduleKind.REGULAR_SEASON,
    round_number: int = 1,
    opponent_username: str = "opponent",
    opponent_display_name: str | None = "Opponent",
    current_deck_name: str | None = None,
) -> list[DeckMatchRow]:
    """One match with the player's submissions, given as (season_deck_id, attempt_number)."""
    season_id = uuid.uuid4()
    user_participant = make_participant(season_id=season_id, user_id=user_id)
    opponent_participant = make_participant(season_id=season_id, user_id=uuid.uuid4())
    opponent_participant.status = opponent_status
    opponent_id = opponent_participant.user_id
    player_one, player_two = (
        (user_participant, opponent_participant)
        if user_is_player_one
        else (opponent_participant, user_participant)
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=uuid.uuid4(),
        round_id=uuid.uuid4(),
        is_bye=False,
        player_one_participant_id=player_one.id,
        player_two_participant_id=player_two.id,
        player_one_user_id=player_one.user_id,
        player_two_user_id=player_two.user_id,
    )
    resolved = status in {SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.FORFEIT}
    player_one_games, player_two_games = (
        (user_games, opponent_games) if user_is_player_one else (opponent_games, user_games)
    )
    result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=match.season_id,
        schedule_id=match.schedule_id,
        match_id=match.id,
        status=status,
        attempt_number=result_attempt,
        winner_user_id=(user_id if won else opponent_id) if resolved else None,
        player_one_game_wins=player_one_games if resolved else None,
        player_two_game_wins=player_two_games if resolved else None,
    )
    return [
        (
            SeasonResultSubmission(
                id=uuid.uuid4(),
                season_id=match.season_id,
                schedule_id=match.schedule_id,
                match_id=match.id,
                user_id=user_id,
                attempt_number=attempt_number,
                winner_user_id=user_id if won else opponent_id,
                player_one_game_wins=player_one_games,
                player_two_game_wins=player_two_games,
                season_deck_id=season_deck_id,
                # A submission stores its deck's name with the link, as the results flow does.
                season_deck_name=None if season_deck_id is None else "Deck",
                submitted_at=submitted_at,
            ),
            result,
            match,
            schedule_status,
            schedule_kind,
            round_number,
            opponent_display_name,
            opponent_username,
            player_one,
            player_two,
            current_deck_name,
        )
        for season_deck_id, attempt_number in submissions
    ]


def list_season_decks_with_match_rows(
    *,
    user_id: uuid.UUID,
    season: Season,
    decks: list[SeasonDeck],
    match_rows: list[DeckMatchRow],
) -> tuple[list[deck_services.SeasonDeckResult], FakeDeckSession]:
    db = FakeDeckSession(
        execute_results=[
            [season],
            [make_participant(season_id=season.id, user_id=user_id)],
            list(decks),
            [],
            [],
            list(match_rows),
        ]
    )
    results = asyncio.run(
        deck_services.list_season_decks(
            db,
            season_id=season.id,
            owner_user_id=user_id,
            actor_user_id=user_id,
        )
    )
    return results, db


def test_list_season_decks_reports_match_stats_across_weeks() -> None:
    user_id = uuid.uuid4()
    season = make_season(selected_set_id=uuid.uuid4(), created_by_user_id=user_id)
    main = make_season_deck(season_id=season.id, user_id=user_id, name="Main")
    spare = make_season_deck(season_id=season.id, user_id=user_id, name="Spare", sort_order=1)
    match_rows = [
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(main.id, 1)],
            submitted_at=datetime(2026, 6, 13, 20, 0, tzinfo=UTC),
            user_games=2,
            opponent_games=1,
        ),
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(main.id, 1)],
            submitted_at=datetime(2026, 6, 27, 20, 0, tzinfo=UTC),
            user_games=2,
            opponent_games=0,
        ),
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(main.id, 1)],
            submitted_at=datetime(2026, 6, 20, 20, 0, tzinfo=UTC),
            won=False,
            user_games=0,
            opponent_games=2,
            user_is_player_one=False,
        ),
    ]

    results, db = list_season_decks_with_match_rows(
        user_id=user_id,
        season=season,
        decks=[main, spare],
        match_rows=match_rows,
    )

    assert [result.deck.id for result in results] == [main.id, spare.id]
    main_stats = SeasonDeckListEnvelope.from_results(results).model_dump(mode="json")["decks"][0][
        "stats"
    ]
    assert main_stats == {
        "matches_played": 3,
        "match_wins": 2,
        "match_losses": 1,
        "game_wins": 4,
        "game_losses": 3,
        "match_win_rate": "67%",
        "game_win_rate": "57%",
        "last_played_at": "2026-06-27T20:00:00Z",
    }
    spare_stats = results[1].stats
    assert (spare_stats.matches_played, spare_stats.match_wins, spare_stats.match_losses) == (
        0,
        0,
        0,
    )
    assert (spare_stats.game_wins, spare_stats.game_losses) == (0, 0)
    assert spare_stats.match_win_rate is None
    assert spare_stats.game_win_rate is None
    assert spare_stats.last_played_at is None
    # One grouped stats query for every deck, scoped to the deck owner's submissions.
    assert len(db.executed_statements) == 6
    stats_params = list(db.executed_statements[5].compile().params.values())  # type: ignore[attr-defined]
    assert user_id in stats_params
    assert [main.id, spare.id] in stats_params


def test_list_season_decks_stats_ignore_results_that_do_not_count() -> None:
    user_id = uuid.uuid4()
    season = make_season(selected_set_id=uuid.uuid4(), created_by_user_id=user_id)
    main = make_season_deck(season_id=season.id, user_id=user_id, name="Main")
    played_at = datetime(2026, 6, 13, 20, 0, tzinfo=UTC)
    match_rows = [
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(main.id, 1)],
            submitted_at=played_at,
        ),
        *[
            row
            for status in (
                SeasonMatchResultStatus.PENDING,
                SeasonMatchResultStatus.DISPUTED,
                SeasonMatchResultStatus.CANCELLED,
                SeasonMatchResultStatus.FORFEIT,
            )
            for row in make_deck_match_rows(
                user_id=user_id,
                submissions=[(main.id, 1)],
                submitted_at=datetime(2026, 6, 20, 20, 0, tzinfo=UTC),
                status=status,
            )
        ],
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(main.id, 1)],
            submitted_at=datetime(2026, 6, 20, 20, 0, tzinfo=UTC),
            schedule_status=SeasonScheduleStatus.REPLACED,
        ),
    ]

    results, _ = list_season_decks_with_match_rows(
        user_id=user_id,
        season=season,
        decks=[main],
        match_rows=match_rows,
    )

    stats = results[0].stats
    assert (stats.matches_played, stats.match_wins, stats.match_losses) == (1, 1, 0)
    assert (stats.game_wins, stats.game_losses) == (2, 1)
    assert stats.last_played_at == played_at


def test_list_season_decks_stats_use_the_resolved_attempt_deck() -> None:
    user_id = uuid.uuid4()
    season = make_season(selected_set_id=uuid.uuid4(), created_by_user_id=user_id)
    main = make_season_deck(season_id=season.id, user_id=user_id, name="Main")
    spare = make_season_deck(season_id=season.id, user_id=user_id, name="Spare", sort_order=1)
    match_rows = [
        # Reset and re-submitted: attempt 1 named Main, the resolved attempt 2 named Spare.
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(main.id, 1), (spare.id, 2)],
            submitted_at=datetime(2026, 6, 13, 20, 0, tzinfo=UTC),
            result_attempt=2,
        ),
        # Reset, but the player never submitted the resolved attempt 2: counts toward no deck.
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(main.id, 1)],
            submitted_at=datetime(2026, 6, 20, 20, 0, tzinfo=UTC),
            result_attempt=2,
        ),
    ]

    results, _ = list_season_decks_with_match_rows(
        user_id=user_id,
        season=season,
        decks=[main, spare],
        match_rows=match_rows,
    )

    main_stats, spare_stats = results[0].stats, results[1].stats
    assert main_stats.matches_played == 0
    assert main_stats.last_played_at is None
    assert (spare_stats.matches_played, spare_stats.match_wins, spare_stats.game_wins) == (1, 1, 2)
    assert spare_stats.last_played_at == datetime(2026, 6, 13, 20, 0, tzinfo=UTC)


def test_list_season_decks_stats_drop_matches_standings_drop() -> None:
    user_id = uuid.uuid4()
    season = make_season(selected_set_id=uuid.uuid4(), created_by_user_id=user_id)
    main = make_season_deck(season_id=season.id, user_id=user_id, name="Main")
    played_at = datetime(2026, 6, 13, 20, 0, tzinfo=UTC)
    match_rows = [
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(main.id, 1)],
            submitted_at=played_at,
        ),
        # Standings drop a match once either player is no longer an active participant.
        *[
            row
            for opponent_status in (
                SeasonParticipantStatus.REMOVED,
                SeasonParticipantStatus.BANNED,
            )
            for row in make_deck_match_rows(
                user_id=user_id,
                submissions=[(main.id, 1)],
                submitted_at=datetime(2026, 6, 20, 20, 0, tzinfo=UTC),
                opponent_status=opponent_status,
            )
        ],
    ]

    results, _ = list_season_decks_with_match_rows(
        user_id=user_id,
        season=season,
        decks=[main],
        match_rows=match_rows,
    )

    stats = results[0].stats
    assert (stats.matches_played, stats.match_wins, stats.game_wins) == (1, 1, 2)
    assert stats.last_played_at == played_at


def test_counted_matches_carry_the_season_submission_and_deck_name() -> None:
    # The profile dashboard (#260) reads every season's counted matches in one call.
    user_id = uuid.uuid4()
    deck_id = uuid.uuid4()
    rows = make_deck_match_rows(
        user_id=user_id,
        submissions=[(deck_id, 1)],
        submitted_at=datetime(2026, 6, 13, 20, 0, tzinfo=UTC),
        # Renamed since (#466).
        current_deck_name="Big Main",
    )
    submission = rows[0][0]
    submission.season_deck_name = "Main"
    db = FakeDeckSession(execute_results=[list(rows)])

    counted = asyncio.run(deck_services._load_counted_matches(db, user_id=user_id))

    assert [
        (
            counted_deck_id,
            deck_match.season_id,
            deck_match.submission_id,
            deck_match.deck_name,
            deck_match.current_deck_name,
        )
        for counted_deck_id, deck_match in counted
    ] == [(deck_id, submission.season_id, submission.id, "Main", "Big Main")]


def test_counted_matches_leave_out_a_side_submitted_without_a_deck() -> None:
    # Deck stats and records count only a decked side; a deckless side counts toward no deck.
    user_id = uuid.uuid4()
    deck_id = uuid.uuid4()
    decked = make_deck_match_rows(
        user_id=user_id,
        submissions=[(deck_id, 1)],
        submitted_at=datetime(2026, 6, 13, 20, 0, tzinfo=UTC),
    )
    deckless = make_deck_match_rows(
        user_id=user_id,
        submissions=[(None, 1)],
        submitted_at=datetime(2026, 6, 20, 20, 0, tzinfo=UTC),
    )
    db = FakeDeckSession(execute_results=[[*decked, *deckless]])

    counted = asyncio.run(deck_services._load_counted_matches(db, user_id=user_id))

    assert [
        (counted_deck_id, deck_match.submission_id) for counted_deck_id, deck_match in counted
    ] == [(deck_id, decked[0][0].id)]


def test_counted_matches_keep_a_deleted_decks_side_under_its_stored_name() -> None:
    # Deleting a deck clears the link but keeps the name it stored (#511, AID-412): the match
    # still counts wherever history shows, with no live deck to count toward.
    user_id = uuid.uuid4()
    rows = make_deck_match_rows(
        user_id=user_id,
        submissions=[(None, 1)],
        submitted_at=datetime(2026, 6, 13, 20, 0, tzinfo=UTC),
    )
    submission = rows[0][0]
    submission.season_deck_name = "Gone"
    # The deck's id the result recorded, which the delete never clears (D-149).
    submission.recorded_season_deck_id = deleted_deck_id = uuid.uuid4()
    db = FakeDeckSession(execute_results=[list(rows)])

    counted = asyncio.run(deck_services._load_counted_matches(db, user_id=user_id))

    assert [
        (
            counted_deck_id,
            deck_match.recorded_deck_id,
            deck_match.submission_id,
            deck_match.deck_name,
        )
        for counted_deck_id, deck_match in counted
    ] == [(None, deleted_deck_id, submission.id, "Gone")]


def test_get_season_deck_lists_its_counted_matches_by_week_then_time() -> None:
    user_id = uuid.uuid4()
    season = make_season(selected_set_id=uuid.uuid4(), created_by_user_id=user_id)
    deck = make_season_deck(season_id=season.id, user_id=user_id, name="Main")
    late_week_three = make_deck_match_rows(
        user_id=user_id,
        submissions=[(deck.id, 1)],
        submitted_at=datetime(2026, 6, 28, 20, 0, tzinfo=UTC),
        round_number=3,
        user_games=2,
        opponent_games=0,
        opponent_display_name="Cara",
    )
    early_week_three = make_deck_match_rows(
        user_id=user_id,
        submissions=[(deck.id, 1)],
        submitted_at=datetime(2026, 6, 27, 20, 0, tzinfo=UTC),
        round_number=3,
        opponent_display_name="Bo",
    )
    week_one = make_deck_match_rows(
        user_id=user_id,
        submissions=[(deck.id, 1)],
        submitted_at=datetime(2026, 6, 13, 20, 0, tzinfo=UTC),
        won=False,
        user_games=1,
        opponent_games=2,
        user_is_player_one=False,
        opponent_username="dan",
        opponent_display_name=None,
    )
    # Playoff rounds restart at 1, so they follow the regular season rather than week 1.
    playoff = make_deck_match_rows(
        user_id=user_id,
        submissions=[(deck.id, 1)],
        submitted_at=datetime(2026, 7, 11, 20, 0, tzinfo=UTC),
        schedule_kind=SeasonScheduleKind.PLAYOFF,
        opponent_display_name="Eve",
    )
    not_counted = [
        *[
            row
            for status in (SeasonMatchResultStatus.PENDING, SeasonMatchResultStatus.FORFEIT)
            for row in make_deck_match_rows(
                user_id=user_id,
                submissions=[(deck.id, 1)],
                submitted_at=datetime(2026, 6, 20, 20, 0, tzinfo=UTC),
                status=status,
                round_number=2,
            )
        ],
        # Reset, and the player never submitted the resolved attempt 2.
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(deck.id, 1)],
            submitted_at=datetime(2026, 6, 20, 20, 0, tzinfo=UTC),
            result_attempt=2,
            round_number=2,
        ),
    ]
    db = FakeDeckSession(
        execute_results=[
            [season],
            [make_participant(season_id=season.id, user_id=user_id)],
            [deck],
            [],
            [*playoff, *late_week_three, *not_counted, *week_one, *early_week_three],
        ]
    )

    result = asyncio.run(
        deck_services.get_season_deck(
            db,
            season_id=season.id,
            owner_user_id=user_id,
            actor_user_id=user_id,
            deck_id=deck.id,
        )
    )

    payload = SeasonDeckDetailEnvelope.from_result(result).model_dump(mode="json")["deck"]

    def entry(
        rows: list[DeckMatchRow],
        *,
        week_number: int,
        opponent: str,
        won: bool,
        games: tuple[int, int],
        played_at: str,
        is_playoff: bool = False,
    ) -> dict[str, object]:
        return {
            "match_id": str(rows[0][2].id),
            "week_number": week_number,
            "is_playoff": is_playoff,
            "opponent_display_name": opponent,
            "won": won,
            "game_wins": games[0],
            "game_losses": games[1],
            "played_at": played_at,
        }

    assert payload["matches"] == [
        # No display name, so the opponent shows by username, as elsewhere in the app.
        entry(
            week_one,
            week_number=1,
            opponent="dan",
            won=False,
            games=(1, 2),
            played_at="2026-06-13T20:00:00Z",
        ),
        entry(
            early_week_three,
            week_number=3,
            opponent="Bo",
            won=True,
            games=(2, 1),
            played_at="2026-06-27T20:00:00Z",
        ),
        entry(
            late_week_three,
            week_number=3,
            opponent="Cara",
            won=True,
            games=(2, 0),
            played_at="2026-06-28T20:00:00Z",
        ),
        entry(
            playoff,
            week_number=1,
            opponent="Eve",
            won=True,
            games=(2, 1),
            played_at="2026-07-11T20:00:00Z",
            is_playoff=True,
        ),
    ]
    # The stats count exactly the listed matches.
    assert payload["stats"] == {
        "matches_played": 4,
        "match_wins": 3,
        "match_losses": 1,
        "game_wins": 7,
        "game_losses": 4,
        "match_win_rate": "75%",
        "game_win_rate": "64%",
        "last_played_at": "2026-07-11T20:00:00Z",
    }
    # Only the deck owner's own submissions name the deck.
    matches_params = list(db.executed_statements[-1].compile().params.values())  # type: ignore[attr-defined]
    assert user_id in matches_params
    assert [deck.id] in matches_params
    # The list stays on the deck detail; deck summaries carry the stats only.
    assert "matches" not in SeasonDeckListEnvelope.from_results([result]).model_dump()["decks"][0]


def test_save_season_deck_cards_uses_season_settings_and_owned_cards() -> None:
    user_id = uuid.uuid4()
    set_record = make_set()
    season = make_season(
        selected_set_id=set_record.id,
        created_by_user_id=user_id,
        deck_minimum_size=40,
        max_copies_per_card=2,
    )
    membership = make_participant(season_id=season.id, user_id=user_id)
    deck = make_season_deck(season_id=season.id, user_id=user_id, name="Burn")
    owned_bolt = make_card(set_record.id, name="Lightning Bolt", collector_number="100")
    alt_bolt = make_card(set_record.id, name="Lightning Bolt", collector_number="250")
    plains = make_card(
        set_record.id,
        name="Plains",
        collector_number="1",
        type_line="Basic Land - Plains",
    )
    pool_entry = make_season_pool_entry(
        season_id=season.id,
        user_id=user_id,
        card_printing_id=owned_bolt.id,
        quantity=1,
    )
    timestamp = datetime(2026, 6, 5, 13, 0, tzinfo=UTC)
    db = FakeDeckSession(
        execute_results=[
            [season],
            [membership],
            [deck],
            [],
            [
                (owned_bolt, set_record),
                (alt_bolt, set_record),
                (plains, set_record),
            ],
            [],
            [pool_entry],
        ]
    )

    result = asyncio.run(
        deck_services.save_season_deck_cards(
            db,
            season_id=season.id,
            actor_user_id=user_id,
            deck_id=deck.id,
            cards=[
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=owned_bolt.id,
                ),
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=owned_bolt.id,
                ),
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=alt_bolt.id,
                ),
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=plains.id,
                ),
            ],
            version=deck_cards_version({}),
            request_id="req-season-save",
            now=timestamp,
        )
    )

    assert result.card_count == 4
    assert result.minimum_legal_card_count == 40
    assert result.has_minimum_size_warning is True
    assert result.minimum_size_shortfall == 36
    assert result.has_ownership_warnings is True
    assert result.has_copy_limit_warnings is True
    lightning_bolt_group = result.groups[0]
    assert lightning_bolt_group.name == "Lightning Bolt"
    assert lightning_bolt_group.total_quantity == 3
    assert lightning_bolt_group.owned_quantity == 1
    assert lightning_bolt_group.uncovered_quantity == 2
    assert lightning_bolt_group.allowed_quantity == 2
    assert lightning_bolt_group.excess_quantity == 1
    assert [key_card.name for key_card, _ in result.key_cards] == ["Lightning Bolt"]
    assert result.mana_curve == (0, 3, 0, 0, 0, 0, 0, 0)
    saved_cards = [value for value in db.added if isinstance(value, SeasonDeckCard)]
    assert len(saved_cards) == 4
    audit = next(value for value in db.added if isinstance(value, AuditLog))
    assert audit.action == "deck.save"
    assert audit.resource_type == "season_deck"


def test_save_season_deck_cards_accepts_card_from_additional_season_set() -> None:
    user_id = uuid.uuid4()
    selected_set = make_set()
    additional_set = make_set()
    season = make_season(selected_set_id=selected_set.id, created_by_user_id=user_id)
    membership = make_participant(season_id=season.id, user_id=user_id)
    deck = make_season_deck(season_id=season.id, user_id=user_id)
    additional_card = make_card(additional_set.id, name="Shock", collector_number="7")
    db = FakeDeckSession(
        execute_results=[
            [season],
            [membership],
            [deck],
            [],
            [(additional_card, additional_set)],
            [additional_set.id],
            [],
        ]
    )

    result = asyncio.run(
        deck_services.save_season_deck_cards(
            db,
            season_id=season.id,
            actor_user_id=user_id,
            deck_id=deck.id,
            cards=[
                deck_services.ProfileDeckSaveCard(
                    selected_card_id=None,
                    card_printing_id=additional_card.id,
                ),
            ],
            version=deck_cards_version({}),
            request_id="req-season-save-additional-set",
            now=datetime(2026, 6, 5, 13, 0, tzinfo=UTC),
        )
    )

    assert result.card_count == 1
    saved_cards = [value for value in db.added if isinstance(value, SeasonDeckCard)]
    assert [card.card_printing_id for card in saved_cards] == [additional_card.id]


def test_save_season_deck_cards_rejects_card_outside_season_sets() -> None:
    user_id = uuid.uuid4()
    selected_set = make_set()
    additional_set = make_set()
    unrelated_set = make_set()
    season = make_season(selected_set_id=selected_set.id, created_by_user_id=user_id)
    membership = make_participant(season_id=season.id, user_id=user_id)
    deck = make_season_deck(season_id=season.id, user_id=user_id)
    unrelated_card = make_card(unrelated_set.id, name="Shock", collector_number="7")
    db = FakeDeckSession(
        execute_results=[
            [season],
            [membership],
            [deck],
            [],
            [(unrelated_card, unrelated_set)],
            [additional_set.id],
        ]
    )

    with pytest.raises(deck_services.SeasonDeckValidationError) as exc_info:
        asyncio.run(
            deck_services.save_season_deck_cards(
                db,
                season_id=season.id,
                actor_user_id=user_id,
                deck_id=deck.id,
                cards=[
                    deck_services.ProfileDeckSaveCard(
                        selected_card_id=None,
                        card_printing_id=unrelated_card.id,
                    ),
                ],
                version=deck_cards_version({}),
                request_id="req-season-save-unrelated-set",
                now=datetime(2026, 6, 5, 13, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "card_not_in_selected_set"
    assert not [value for value in db.added if isinstance(value, SeasonDeckCard)]


def test_save_season_deck_cards_accepts_fallback_set_basic_lands() -> None:
    # The season's set has no basic lands, so every pool includes the fallback set's (#333).
    user_id = uuid.uuid4()
    selected_set = make_set()
    fallback_set = make_set()
    season = make_season(selected_set_id=selected_set.id, created_by_user_id=user_id)
    membership = make_participant(season_id=season.id, user_id=user_id)
    deck = make_season_deck(season_id=season.id, user_id=user_id)
    plains = make_card(
        fallback_set.id, name="Plains", collector_number="272", type_line="Basic Land — Plains"
    )
    db = FakeDeckSession(
        execute_results=[
            [season],
            [membership],
            [deck],
            [],
            [(plains, fallback_set)],
            [],
            [],
            [fallback_set],
        ]
    )

    result = asyncio.run(
        deck_services.save_season_deck_cards(
            db,
            season_id=season.id,
            actor_user_id=user_id,
            deck_id=deck.id,
            cards=[
                deck_services.ProfileDeckSaveCard(selected_card_id=None, card_printing_id=plains.id)
                for _ in range(2)
            ],
            version=deck_cards_version({}),
            request_id="req-season-save-fallback-basics",
            now=datetime(2026, 6, 5, 13, 0, tzinfo=UTC),
        )
    )

    assert [
        value.card_printing_id for value in db.added if isinstance(value, SeasonDeckCard)
    ] == [plains.id, plains.id]
    assert result.card_count == 2
    assert result.has_ownership_warnings is False


def test_save_season_deck_cards_rejects_a_fallback_set_card_that_is_not_a_basic_land() -> None:
    user_id = uuid.uuid4()
    selected_set = make_set()
    fallback_set = make_set()
    season = make_season(selected_set_id=selected_set.id, created_by_user_id=user_id)
    membership = make_participant(season_id=season.id, user_id=user_id)
    deck = make_season_deck(season_id=season.id, user_id=user_id)
    plains = make_card(
        fallback_set.id, name="Plains", collector_number="272", type_line="Basic Land — Plains"
    )
    shock = make_card(fallback_set.id, name="Shock", collector_number="7")
    db = FakeDeckSession(
        execute_results=[
            [season],
            [membership],
            [deck],
            [],
            [(plains, fallback_set), (shock, fallback_set)],
            [],
            [],
            [fallback_set],
        ]
    )

    with pytest.raises(deck_services.SeasonDeckValidationError) as exc_info:
        asyncio.run(
            deck_services.save_season_deck_cards(
                db,
                season_id=season.id,
                actor_user_id=user_id,
                deck_id=deck.id,
                cards=[
                    deck_services.ProfileDeckSaveCard(
                        selected_card_id=None, card_printing_id=card.id
                    )
                    for card in (plains, shock)
                ],
                version=deck_cards_version({}),
                request_id="req-season-save-fallback-nonbasic",
                now=datetime(2026, 6, 5, 13, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "card_not_in_selected_set"
    assert db.commit_count == 1
    assert db.rollback_count == 1


@pytest.mark.parametrize(
    ("plains_set_role", "type_line", "season_sets_have_basic_lands"),
    [
        pytest.param("unrelated", "Basic Land — Plains", False, id="unrelated-set-plains"),
        pytest.param("fallback", "Basic Land — Plains", True, id="season-sets-have-basic-lands"),
        pytest.param("fallback", "Basic Snow Land — Plains", False, id="fallback-set-snow-basic"),
    ],
)
def test_save_season_deck_cards_rejects_a_basic_land_no_pool_includes(
    plains_set_role: str, type_line: str, season_sets_have_basic_lands: bool
) -> None:
    user_id = uuid.uuid4()
    selected_set, fallback_set, unrelated_set = make_set(), make_set(), make_set()
    season = make_season(selected_set_id=selected_set.id, created_by_user_id=user_id)
    membership = make_participant(season_id=season.id, user_id=user_id)
    deck = make_season_deck(season_id=season.id, user_id=user_id)
    shock = make_card(selected_set.id, name="Shock", collector_number="7")
    saved_shock = SeasonDeckCard(
        id=uuid.uuid4(),
        season_deck_id=deck.id,
        card_printing_id=shock.id,
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
    )
    plains_set = fallback_set if plains_set_role == "fallback" else unrelated_set
    plains = make_card(plains_set.id, name="Plains", collector_number="272", type_line=type_line)
    db = FakeDeckSession(
        execute_results=[
            [season],
            [membership],
            [deck],
            [(saved_shock, shock, selected_set)],
            [(plains, plains_set)],
            [],
            # A basic land in the season's own sets, or none.
            [uuid.uuid4()] if season_sets_have_basic_lands else [],
            [fallback_set],
        ]
    )

    with pytest.raises(deck_services.SeasonDeckValidationError) as exc_info:
        asyncio.run(
            deck_services.save_season_deck_cards(
                db,
                season_id=season.id,
                actor_user_id=user_id,
                deck_id=deck.id,
                cards=[
                    deck_services.ProfileDeckSaveCard(
                        selected_card_id=saved_shock.id, card_printing_id=shock.id
                    ),
                    deck_services.ProfileDeckSaveCard(
                        selected_card_id=None, card_printing_id=plains.id
                    ),
                ],
                version=deck_cards_version({saved_shock.id: shock.id}),
                request_id="req-season-save-basic-outside-pool",
                now=datetime(2026, 6, 5, 13, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "card_not_in_selected_set"
    # The deck keeps its saved Shock and gains nothing.
    assert not [value for value in db.added if isinstance(value, SeasonDeckCard)]
    assert not [statement for statement in db.executed_statements if isinstance(statement, Delete)]
    assert db.rollback_count == 1


@pytest.mark.parametrize(
    ("write", "deck_lock"),
    [
        # FOR NO KEY UPDATE still waits for a delete, and lets a result entry naming the deck
        # take its foreign key lock: FOR UPDATE would deadlock the save with that entry.
        ("save", "FOR NO KEY UPDATE"),
        ("copy", "FOR NO KEY UPDATE"),
        ("delete", "FOR UPDATE"),
    ],
)
def test_season_deck_writes_lock_the_deck_after_the_owner_intake_lock(
    monkeypatch: pytest.MonkeyPatch, write: str, deck_lock: str
) -> None:
    # A delete racing a save or copy of the same deck: the later one waits on these locks, then
    # finds no deck, not a database error (#598). One lock order, so no deadlock between them.
    user_id = uuid.uuid4()
    season = make_season(selected_set_id=uuid.uuid4(), created_by_user_id=user_id)
    membership = make_participant(season_id=season.id, user_id=user_id)
    db = FakeDeckSession(execute_results=[[season], [membership], []])

    async def lock_owner_intake(*args: object, **kwargs: object) -> None:
        db.executed_statements.append("owner intake lock")

    monkeypatch.setattr(deck_services, "_lock_owner_intake", lock_owner_intake)
    ids: dict[str, Any] = {
        "season_id": season.id,
        "actor_user_id": user_id,
        "deck_id": uuid.uuid4(),
    }
    calls: dict[str, Callable[[], Coroutine[object, object, object]]] = {
        "save": lambda: deck_services.save_season_deck_cards(db, cards=[], **ids),
        "copy": lambda: deck_services.copy_season_deck(db, **ids),
        "delete": lambda: deck_services.delete_season_deck(db, **ids),
    }

    with pytest.raises(deck_services.SeasonDeckNotFoundError):
        asyncio.run(calls[write]())

    intake_lock = db.executed_statements.index("owner intake lock")
    deck_load = str(
        cast(Any, db.executed_statements[intake_lock + 1]).compile(dialect=POSTGRESQL_DIALECT)
    )
    assert "FROM season_decks" in deck_load
    assert deck_load.rstrip().endswith(f" {deck_lock}")


@pytest.mark.parametrize("write", ["delete", "rename", "cover"])
def test_a_season_deck_write_holding_the_deck_key_share_locks_its_season_first(
    write: str,
) -> None:
    # A result entry holds the season FOR UPDATE, then takes a key-share lock on the deck it
    # names; these writes hold the deck FOR UPDATE, then their audit row takes one on the season.
    # Locked first, the season queues the two, so neither holds what the other waits for (#598).
    user_id = uuid.uuid4()
    season = make_season(selected_set_id=uuid.uuid4(), created_by_user_id=user_id)
    db = FakeDeckSession(execute_results=[[season], [], []])
    ids: dict[str, Any] = {
        "season_id": season.id,
        "actor_user_id": user_id,
        "deck_id": uuid.uuid4(),
    }
    calls: dict[str, Callable[[], Coroutine[object, object, object]]] = {
        "delete": lambda: deck_services.delete_season_deck(db, **ids),
        "rename": lambda: deck_services.rename_season_deck(db, name="Burn", **ids),
        "cover": lambda: deck_services.set_season_deck_cover(
            db, cover_card_printing_id=None, **ids
        ),
    }

    with pytest.raises(deck_services.SeasonDeckNotFoundError):
        asyncio.run(calls[write]())

    season_lock = str(cast(Any, db.executed_statements[0]).compile(dialect=POSTGRESQL_DIALECT))
    assert "FROM seasons" in season_lock
    assert season_lock.rstrip().endswith("FOR KEY SHARE")


@pytest.mark.parametrize(
    ("write", "season_lock"),
    [
        ("create", " FOR KEY SHARE"),
        ("save", " FOR KEY SHARE"),
        ("copy", " FOR KEY SHARE"),
        ("reorder", " FOR KEY SHARE"),
        ("delete", " FOR KEY SHARE"),
        ("rename", " FOR KEY SHARE"),
        ("cover", " FOR KEY SHARE"),
        # Allowed on an archived season (D-286), so they don't wait for an archive.
        ("export", "seasons.id = %(id_1)s::UUID"),
        ("ownership", "seasons.id = %(id_1)s::UUID"),
    ],
)
def test_a_season_deck_write_reads_the_season_status_under_a_lock_an_archive_waits_for(
    write: str, season_lock: str
) -> None:
    # An archive holds the season FOR UPDATE until it commits: a write reading the status under
    # FOR KEY SHARE waits for it and sees the season archived, not the status before (#914).
    user_id = uuid.uuid4()
    season = make_season(selected_set_id=uuid.uuid4(), created_by_user_id=user_id)
    db = FakeDeckSession(execute_results=[[season], [], []])
    ids: dict[str, Any] = {"season_id": season.id, "actor_user_id": user_id}
    deck_id = uuid.uuid4()
    calls: dict[str, Callable[[], Coroutine[object, object, object]]] = {
        "create": lambda: deck_services.create_season_deck(db, name="Burn", **ids),
        "save": lambda: deck_services.save_season_deck_cards(db, deck_id=deck_id, cards=[], **ids),
        "copy": lambda: deck_services.copy_season_deck(db, deck_id=deck_id, **ids),
        "reorder": lambda: deck_services.reorder_season_decks(db, deck_ids=[], **ids),
        "delete": lambda: deck_services.delete_season_deck(db, deck_id=deck_id, **ids),
        "rename": lambda: deck_services.rename_season_deck(db, deck_id=deck_id, name="Burn", **ids),
        "cover": lambda: deck_services.set_season_deck_cover(
            db, deck_id=deck_id, cover_card_printing_id=None, **ids
        ),
        "export": lambda: deck_services.export_season_deck_to_profile(db, deck_id=deck_id, **ids),
        "ownership": lambda: deck_services.check_season_deck_ownership(db, quantities={}, **ids),
    }

    with pytest.raises(deck_services.SeasonDeckNotFoundError):
        asyncio.run(calls[write]())

    season_read = str(cast(Any, db.executed_statements[0]).compile(dialect=POSTGRESQL_DIALECT))
    assert "FROM seasons" in season_read
    assert season_read.rstrip().endswith(season_lock)


def test_season_deck_with_seventeen_plains_has_no_ownership_or_copy_limit_warning() -> None:
    # Guard on _build_group_results: an included basic land is one pool copy, and a deck
    # may still play any number of it under the season's copy limit.
    user_id = uuid.uuid4()
    set_record = make_set()
    season = make_season(
        selected_set_id=set_record.id, created_by_user_id=user_id, max_copies_per_card=4
    )
    deck = make_season_deck(season_id=season.id, user_id=user_id)
    plains = make_card(
        set_record.id, name="Plains", collector_number="272", type_line="Basic Land — Plains"
    )
    detail_rows = [
        (
            SeasonDeckCard(
                id=uuid.uuid4(),
                season_deck_id=deck.id,
                card_printing_id=plains.id,
                created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
            ),
            plains,
            set_record,
        )
        for _ in range(17)
    ]

    result = deck_services._build_season_deck_result(
        deck,
        season=season,
        detail_rows=detail_rows,
        season_pool_entries=[],
        matches=[],
    )

    assert result.card_count == 17
    assert result.has_ownership_warnings is False
    assert result.has_copy_limit_warnings is False


def test_export_season_deck_to_profile_uses_collision_safe_name() -> None:
    user_id = uuid.uuid4()
    set_record = make_set()
    season = make_season(selected_set_id=set_record.id, created_by_user_id=user_id)
    membership = make_participant(season_id=season.id, user_id=user_id)
    season_deck = make_season_deck(season_id=season.id, user_id=user_id, name="Burn")
    existing_profile = make_deck(user_id=user_id, name="Burn", sort_order=0)
    existing_copy = make_deck(user_id=user_id, name="Burn (Season Copy)", sort_order=1)
    first_card = make_card(set_record.id, name="Lightning Bolt", collector_number="100")
    second_card = make_card(
        set_record.id,
        name="Plains",
        collector_number="1",
        type_line="Basic Land - Plains",
    )
    season_card_one = SeasonDeckCard(
        id=uuid.uuid4(),
        season_deck_id=season_deck.id,
        card_printing_id=first_card.id,
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
    )
    season_card_two = SeasonDeckCard(
        id=uuid.uuid4(),
        season_deck_id=season_deck.id,
        card_printing_id=second_card.id,
        created_at=datetime(2026, 6, 5, 12, 1, tzinfo=UTC),
    )
    timestamp = datetime(2026, 6, 5, 14, 0, tzinfo=UTC)
    db = FakeDeckSession(
        execute_results=[
            [season],
            [membership],
            [season_deck],
            [existing_profile, existing_copy],
            [
                (season_card_one, first_card, set_record),
                (season_card_two, second_card, set_record),
            ],
        ]
    )

    result = asyncio.run(
        deck_services.export_season_deck_to_profile(
            db,
            season_id=season.id,
            actor_user_id=user_id,
            deck_id=season_deck.id,
            request_id="req-season-export",
            now=timestamp,
        )
    )

    assert result.deck.name == "Burn (Season Copy 2)"
    assert result.deck.minimum_legal_card_count == season.deck_minimum_size
    assert result.card_count == 2
    copied_cards = [value for value in db.added if isinstance(value, ProfileDeckCard)]
    assert len(copied_cards) == 2
    audit = next(value for value in db.added if isinstance(value, AuditLog))
    assert audit.action == "deck.export"
    assert audit.resource_type == "season_deck"


def test_export_season_deck_to_profile_trims_a_long_name_so_the_copy_fits() -> None:
    user_id = uuid.uuid4()
    set_record = make_set()
    season = make_season(selected_set_id=set_record.id, created_by_user_id=user_id)
    membership = make_participant(season_id=season.id, user_id=user_id)
    long_name = "B" * 120
    season_deck = make_season_deck(season_id=season.id, user_id=user_id, name=long_name)
    existing_profile = make_deck(user_id=user_id, name=long_name, sort_order=0)
    db = FakeDeckSession(
        execute_results=[
            [season],
            [membership],
            [season_deck],
            [existing_profile],
            [],
        ]
    )

    result = asyncio.run(
        deck_services.export_season_deck_to_profile(
            db,
            season_id=season.id,
            actor_user_id=user_id,
            deck_id=season_deck.id,
            now=datetime(2026, 6, 5, 14, 0, tzinfo=UTC),
        )
    )

    assert result.deck.name == "B" * 106 + " (Season Copy)"
    assert len(result.deck.name) == profile_decks.DECK_NAME_MAX_LENGTH


def test_get_season_deck_allows_commissioner_to_read_member_deck() -> None:
    commissioner_id = uuid.uuid4()
    member_id = uuid.uuid4()
    set_record = make_set()
    season = make_season(selected_set_id=set_record.id, created_by_user_id=commissioner_id)
    commissioner = make_participant(
        season_id=season.id,
        user_id=commissioner_id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    member = make_participant(season_id=season.id, user_id=member_id)
    season_deck = make_season_deck(season_id=season.id, user_id=member_id, name="Member Deck")
    card = make_card(set_record.id, name="Lightning Bolt", collector_number="100")
    season_card = SeasonDeckCard(
        id=uuid.uuid4(),
        season_deck_id=season_deck.id,
        card_printing_id=card.id,
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
    )
    pool_entry = make_season_pool_entry(
        season_id=season.id,
        user_id=member_id,
        card_printing_id=card.id,
        quantity=1,
    )
    db = FakeDeckSession(
        execute_results=[
            [season],
            [commissioner],
            [member],
            [season_deck],
            [(season_card, card, set_record)],
            [pool_entry],
            list(
                make_deck_match_rows(
                    user_id=member_id,
                    submissions=[(season_deck.id, 1)],
                    submitted_at=datetime(2026, 6, 13, 20, 0, tzinfo=UTC),
                )
            ),
        ]
    )

    result = asyncio.run(
        deck_services.get_season_deck(
            db,
            season_id=season.id,
            owner_user_id=member_id,
            actor_user_id=commissioner_id,
            deck_id=season_deck.id,
            actor_permissions=("season_settings.write",),
        )
    )

    assert result.deck.id == season_deck.id
    assert result.deck.user_id == member_id
    assert result.card_count == 1
    assert (result.stats.matches_played, result.stats.match_win_rate) == (1, "100%")


def test_profile_deck_service_facade_reexports_profile_module() -> None:
    exported_names = (
        "DeckDbSession",
        "ProfileDeckCardGroupResult",
        "ProfileDeckCardResult",
        "ProfileDeckDbSession",
        "ProfileDeckNotFoundError",
        "ProfileDeckResult",
        "ProfileDeckSaveCard",
        "ProfileDeckServiceError",
        "ProfileDeckValidationError",
        "copy_profile_deck",
        "create_profile_deck",
        "delete_profile_deck",
        "get_profile_deck",
        "list_profile_decks",
        "reorder_profile_decks",
        "save_profile_deck_cards",
    )

    for name in exported_names:
        assert getattr(deck_services, name) is getattr(profile_decks, name)


def test_list_profile_deck_card_usage_counts_each_deck_by_card_name() -> None:
    user_id = uuid.uuid4()
    main = make_deck(user_id=user_id, name="Main")
    spare = make_deck(user_id=user_id, name="Spare", sort_order=1)
    db = FakeDeckSession(execute_results=[[(main.id, "Main", 3), (spare.id, "Spare", 1)]])

    usage = asyncio.run(
        deck_services.list_profile_deck_card_usage(
            db,
            user_id=user_id,
            card_name="Lightning BOLT",
        )
    )

    assert usage == [
        deck_services.DeckCardUsage(deck_id=main.id, name="Main", copy_count=3),
        deck_services.DeckCardUsage(deck_id=spare.id, name="Spare", copy_count=1),
    ]
    assert deck_services.list_profile_deck_card_usage is profile_decks.list_profile_deck_card_usage
    # One grouped query, scoped to the owner, matching every printing by its search name.
    assert len(db.executed_statements) == 1
    params = list(db.executed_statements[0].compile().params.values())  # type: ignore[attr-defined]
    assert user_id in params
    assert "lightning bolt" in params


def test_get_season_card_usage_lists_decks_and_counts_the_card_record() -> None:
    user_id = uuid.uuid4()
    season = make_season(selected_set_id=uuid.uuid4(), created_by_user_id=user_id)
    main = make_season_deck(season_id=season.id, user_id=user_id, name="Main")
    match_rows = [
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(main.id, 1)],
            submitted_at=datetime(2026, 6, 13, 20, 0, tzinfo=UTC),
        ),
        # Playoff matches count.
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(main.id, 1)],
            submitted_at=datetime(2026, 7, 11, 20, 0, tzinfo=UTC),
            won=False,
            user_games=0,
            opponent_games=2,
            schedule_kind=SeasonScheduleKind.PLAYOFF,
        ),
        # Left out, as deck stats leave them out: a forfeit, a pending result and an attempt a
        # reset replaced.
        *[
            row
            for status in (SeasonMatchResultStatus.FORFEIT, SeasonMatchResultStatus.PENDING)
            for row in make_deck_match_rows(
                user_id=user_id,
                submissions=[(main.id, 1)],
                submitted_at=datetime(2026, 6, 20, 20, 0, tzinfo=UTC),
                status=status,
            )
        ],
        *make_deck_match_rows(
            user_id=user_id,
            submissions=[(main.id, 1)],
            submitted_at=datetime(2026, 6, 27, 20, 0, tzinfo=UTC),
            result_attempt=2,
        ),
    ]
    db = FakeDeckSession(
        execute_results=[
            [season],
            [make_participant(season_id=season.id, user_id=user_id)],
            [(main.id, "Main", 2)],
            list(match_rows),
        ]
    )

    result = asyncio.run(
        deck_services.get_season_card_usage(
            db,
            season_id=season.id,
            actor_user_id=user_id,
            card_name="Lightning Bolt",
        )
    )

    assert result.decks == (deck_services.DeckCardUsage(deck_id=main.id, name="Main", copy_count=2),)
    assert result.record == deck_services.SeasonDeckStats(
        match_wins=1,
        match_losses=1,
        game_wins=2,
        game_losses=3,
        last_played_at=datetime(2026, 7, 11, 20, 0, tzinfo=UTC),
    )
    assert (result.record.match_win_rate, result.record.game_win_rate) == ("50%", "40%")
    # The deck list and the record both match the card by name, within the player's own data.
    deck_params = list(db.executed_statements[2].compile().params.values())  # type: ignore[attr-defined]
    assert {season.id, user_id, "lightning bolt"} <= set(deck_params)
    record_params = list(db.executed_statements[3].compile().params.values())  # type: ignore[attr-defined]
    assert {season.id, user_id, "lightning bolt"} <= set(record_params)


def test_get_season_card_usage_hides_seasons_the_player_is_not_in() -> None:
    user_id = uuid.uuid4()
    season = make_season(selected_set_id=uuid.uuid4(), created_by_user_id=uuid.uuid4())
    db = FakeDeckSession(execute_results=[[season], []])

    with pytest.raises(deck_services.SeasonDeckNotFoundError):
        asyncio.run(
            deck_services.get_season_card_usage(
                db,
                season_id=season.id,
                actor_user_id=user_id,
                card_name="Lightning Bolt",
            )
        )

    # Nothing about the season's decks or matches is read.
    assert len(db.executed_statements) == 2


def test_ownership_checks_answer_a_printing_that_lost_beta_permission_and_refuse_an_unknown_one() -> None:
    # A saved deck can keep a printing that lost beta permission and the builder still needs its
    # tags, so the checks refuse only a printing that does not exist (AID-383).
    world = _season_progress_world()
    _create_cancel_cleanup_sqlite_tables(world.db.session, models=(ProfileVaultEntry,))
    world.bolt.is_allowed_for_beta = False
    _store_rows(
        world,
        world.bolt,
        ProfileVaultEntry(
            id=uuid.uuid4(),
            user_id=world.me.id,
            card_printing_id=world.bolt.id,
            personal_quantity=1,
            season_floor_quantity=0,
        ),
    )

    def check_profile(quantities: dict[uuid.UUID, int]) -> deck_services.DeckOwnershipCheckResult:
        return asyncio.run(
            deck_services.check_profile_deck_ownership(
                world.db, user_id=world.me.id, quantities=quantities
            )
        )

    def check_season(quantities: dict[uuid.UUID, int]) -> deck_services.DeckOwnershipCheckResult:
        return asyncio.run(
            deck_services.check_season_deck_ownership(
                world.db, season_id=world.season.id, actor_user_id=world.me.id, quantities=quantities
            )
        )

    # The Vault and the Season Pool each hold 1 of the 2 copies played.
    for check in (check_profile, check_season):
        answer = check({world.bolt.id: 2})
        assert [(group.name, group.owned_quantity, group.total_quantity) for group in answer.groups] == [
            ("Lightning Bolt", 1, 2)
        ]

    with pytest.raises(deck_services.ProfileDeckValidationError) as profile_refusal:
        check_profile({uuid.uuid4(): 1})
    with pytest.raises(deck_services.SeasonDeckValidationError) as season_refusal:
        check_season({uuid.uuid4(): 1})
    assert profile_refusal.value.code == season_refusal.value.code == "card_printing_not_available"
    assert profile_refusal.value.status_code == season_refusal.value.status_code == 422


# Renames (#466) run real SQL: the season progress world plus the deck card tables.
def _rename_world(status: SeasonStatus = SeasonStatus.ACTIVE) -> SimpleNamespace:
    world = _season_progress_world(status=status)
    _create_cancel_cleanup_sqlite_tables(
        world.db.session,
        models=(
            SeasonDeckCard,
            ProfileDeck,
            ProfileDeckCard,
            SeasonResultSubmissionDeckCard,
            # A profile deck copy reads the owner's Vault.
            ProfileVaultEntry,
        ),
    )
    return world


def _rename_audits(world: SimpleNamespace) -> list[tuple[str, str | None, uuid.UUID | None, object]]:
    return [
        (item.action, item.resource_type, item.resource_id, item.metadata_json)
        for item in world.db.added
        if isinstance(item, AuditLog) and item.action.endswith(".rename")
    ]


def test_the_owner_renames_a_profile_deck_and_the_audit_keeps_both_names() -> None:
    world = _rename_world()
    burn = make_deck(user_id=world.me.id, name="Burn")
    _store_rows(world, burn)

    result = asyncio.run(
        deck_services.rename_profile_deck(
            world.db, user_id=world.me.id, deck_id=burn.id, name="  Big Burn  "
        )
    )

    assert result.deck.name == "Big Burn"
    world.db.session.expire_all()
    assert world.db.session.get(ProfileDeck, burn.id).name == "Big Burn"
    assert _rename_audits(world) == [
        ("profile_deck.rename", "profile_deck", burn.id, {"old_name": "Burn", "new_name": "Big Burn"})
    ]


@pytest.mark.parametrize(
    ("name", "code"),
    [
        # The name another of the player's decks has: deck creation's conflict error.
        ("Control", "profile_deck_name_exists"),
        ("   ", "invalid_profile_deck_name"),
        ("x" * 121, "invalid_profile_deck_name"),
    ],
)
def test_a_profile_deck_rename_refuses_a_taken_blank_or_long_name(name: str, code: str) -> None:
    world = _rename_world()
    burn = make_deck(user_id=world.me.id, name="Burn")
    _store_rows(world, burn, make_deck(user_id=world.me.id, name="Control", sort_order=1))

    with pytest.raises(deck_services.ProfileDeckValidationError) as refusal:
        asyncio.run(
            deck_services.rename_profile_deck(world.db, user_id=world.me.id, deck_id=burn.id, name=name)
        )

    assert (refusal.value.status_code, refusal.value.code) == (422, code)
    world.db.session.expire_all()
    assert world.db.session.get(ProfileDeck, burn.id).name == "Burn"
    assert _rename_audits(world) == []


@pytest.mark.parametrize("kind", ["profile", "season"])
@pytest.mark.parametrize(
    ("constraint", "is_name_clash"),
    [
        # A racing rename took the name after the check (#466, AID-414): the usual clash error.
        ("{kind}_name_uq", True),
        # Any other database error is no name clash and still raises.
        ("profile_decks_sort_order_ck", False),
    ],
)
def test_a_rename_maps_only_the_name_constraint_to_the_name_clash(
    monkeypatch: pytest.MonkeyPatch, kind: str, constraint: str, is_name_clash: bool
) -> None:
    world = _rename_world()
    name_constraint = (
        "profile_decks_user_name_uq" if kind == "profile" else "season_decks_scope_name_uq"
    )
    violated = constraint.replace("{kind}_name_uq", name_constraint)

    async def racing_flush() -> None:
        raise IntegrityError(
            "UPDATE", {}, Exception(f'duplicate key value violates unique constraint "{violated}"')
        )

    rename: Coroutine[object, object, object]
    if kind == "profile":
        deck = make_deck(user_id=world.me.id, name="Burn")
        _store_rows(world, deck)
        rename = deck_services.rename_profile_deck(
            world.db, user_id=world.me.id, deck_id=deck.id, name="Control"
        )
        clash: type[Exception] = deck_services.ProfileDeckValidationError
    else:
        season_deck = _season_deck(season_id=world.season.id, user_id=world.me.id, name="Burn")
        _store_rows(world, season_deck)
        rename = deck_services.rename_season_deck(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.me.id,
            deck_id=season_deck.id,
            name="Control",
        )
        clash = deck_services.SeasonDeckValidationError
    monkeypatch.setattr(world.db, "flush", racing_flush)

    with pytest.raises(clash if is_name_clash else IntegrityError) as refusal:
        asyncio.run(rename)

    if is_name_clash:
        assert isinstance(
            refusal.value,
            deck_services.ProfileDeckServiceError | deck_services.SeasonDeckServiceError,
        )
        assert refusal.value.code == f"{kind}_deck_name_exists"
    assert _rename_audits(world) == []


def test_a_profile_deck_keeps_its_own_name_and_only_its_owner_renames_it() -> None:
    world = _rename_world()
    burn = make_deck(user_id=world.me.id, name="Burn")
    _store_rows(world, burn)

    # Its own name is no clash.
    kept = asyncio.run(
        deck_services.rename_profile_deck(world.db, user_id=world.me.id, deck_id=burn.id, name="Burn")
    )
    with pytest.raises(deck_services.ProfileDeckNotFoundError):
        asyncio.run(
            deck_services.rename_profile_deck(
                world.db, user_id=world.ash.id, deck_id=burn.id, name="Ash's now"
            )
        )

    assert kept.deck.name == "Burn"
    world.db.session.expire_all()
    assert world.db.session.get(ProfileDeck, burn.id).name == "Burn"


def test_the_owner_renames_a_season_deck_and_its_results_keep_the_name_used_then() -> None:
    world = _rename_world()
    me = world.me
    izzet = _season_deck(season_id=world.season.id, user_id=me.id, name="Izzet Tempo")
    week_one = _world_match(world, world.weeks[0], world.ash)
    _store_rows(world, izzet, week_one)
    week_one_result = _world_result(world, week_one, winner=me, games=(2, 1))
    _store_rows(
        world,
        week_one_result,
        _world_submission(world, week_one_result, izzet, datetime(2026, 6, 6, 20, tzinfo=UTC)),
    )

    result = asyncio.run(
        deck_services.rename_season_deck(
            world.db,
            season_id=world.season.id,
            actor_user_id=me.id,
            deck_id=izzet.id,
            name=" Izzet Control ",
        )
    )

    assert result.deck.name == "Izzet Control"
    # The summary a deck library shows, its record included.
    assert (result.card_count, result.stats.matches_played) == (0, 1)
    assert _rename_audits(world) == [
        (
            "season_deck.rename",
            "season_deck",
            izzet.id,
            {"old_name": "Izzet Tempo", "new_name": "Izzet Control"},
        )
    ]

    world.db.session.expire_all()
    progress = asyncio.run(
        profile_dashboard.build_season_progress(world.db, user_id=me.id, season=world.season)
    )
    dashboard = asyncio.run(profile_dashboard.build_profile_dashboard(world.db, user_id=me.id))
    progress_match = next(row for row in progress.matches if row.match_id == week_one.id)
    recent_match = dashboard.recent_matches[0]

    # The result keeps the name it was submitted with, and carries the deck's name now.
    assert (progress_match.deck_name, progress_match.current_deck_name) == (
        "Izzet Tempo",
        "Izzet Control",
    )
    assert (recent_match.deck_name, recent_match.current_deck_name) == (
        "Izzet Tempo",
        "Izzet Control",
    )
    # The deck spotlight, also the most-played deck insight, describes the deck as it is now.
    assert dashboard.deck_spotlight is not None
    assert (dashboard.deck_spotlight.deck_id, dashboard.deck_spotlight.name) == (
        izzet.id,
        "Izzet Control",
    )


@pytest.mark.parametrize(
    ("name", "code"),
    [
        ("Golgari Grind", "season_deck_name_exists"),
        ("", "invalid_season_deck_name"),
        ("x" * 121, "invalid_season_deck_name"),
    ],
)
def test_a_season_deck_rename_refuses_a_taken_blank_or_long_name(name: str, code: str) -> None:
    world = _rename_world()
    izzet = _season_deck(season_id=world.season.id, user_id=world.me.id, name="Izzet Tempo")
    golgari = _season_deck(
        season_id=world.season.id, user_id=world.me.id, name="Golgari Grind", sort_order=1
    )
    _store_rows(world, izzet, golgari)

    with pytest.raises(deck_services.SeasonDeckValidationError) as refusal:
        asyncio.run(
            deck_services.rename_season_deck(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.me.id,
                deck_id=izzet.id,
                name=name,
            )
        )

    assert (refusal.value.status_code, refusal.value.code) == (422, code)
    world.db.session.expire_all()
    assert world.db.session.get(SeasonDeck, izzet.id).name == "Izzet Tempo"
    assert _rename_audits(world) == []


# Owner only, with the season rule saving the deck's cards has (D-143): whoever that save
# refuses, the rename refuses alike.
@pytest.mark.parametrize(
    "season_status", [SeasonStatus.ACTIVE, SeasonStatus.COMPLETED, SeasonStatus.ARCHIVED]
)
@pytest.mark.parametrize(
    ("actor", "seat_status"),
    [
        ("me", SeasonParticipantStatus.ACTIVE),
        ("me", SeasonParticipantStatus.REMOVED),
        # Another player in the season.
        ("ash", SeasonParticipantStatus.ACTIVE),
    ],
)
def test_a_season_deck_rename_follows_the_card_save_rule(
    season_status: SeasonStatus, actor: str, seat_status: SeasonParticipantStatus
) -> None:
    world = _rename_world(status=season_status)
    izzet = _season_deck(season_id=world.season.id, user_id=world.me.id, name="Izzet Tempo")
    actor_id = getattr(world, actor).id
    world.seats[actor_id].status = seat_status
    _store_rows(world, izzet, world.seats[actor_id])

    def outcome(write: Coroutine[object, object, object]) -> str:
        try:
            asyncio.run(write)
        except deck_services.SeasonDeckServiceError as exc:
            return exc.code
        return "written"

    saved = outcome(
        deck_services.save_season_deck_cards(
            world.db, season_id=world.season.id, actor_user_id=actor_id, deck_id=izzet.id, cards=[]
        )
    )
    renamed = outcome(
        deck_services.rename_season_deck(
            world.db,
            season_id=world.season.id,
            actor_user_id=actor_id,
            deck_id=izzet.id,
            name="Izzet Control",
        )
    )

    owner_may_write = actor == "me" and seat_status is SeasonParticipantStatus.ACTIVE
    expected = "written" if owner_may_write else "season_deck_not_found"
    # An archived season refuses every seat holder's deck write (D-281, #914).
    if season_status is SeasonStatus.ARCHIVED and seat_status is SeasonParticipantStatus.ACTIVE:
        expected = "season_archived"
    assert renamed == saved == expected
    covered = outcome(
        deck_services.set_season_deck_cover(
            world.db,
            season_id=world.season.id,
            actor_user_id=actor_id,
            deck_id=izzet.id,
            cover_card_printing_id=None,
        )
    )
    assert covered == saved


# Covers (#467) run real SQL like renames.
def _cover_cards(world: SimpleNamespace) -> tuple[CardPrinting, CardPrinting, CardPrinting]:
    """A land first by name, a common spell, and a rare spell: the top key card."""
    mesa = make_card(world.main_set.id, name="Arid Mesa", collector_number="901", type_line="Land")
    burst = make_card(world.main_set.id, name="Burst Lightning", collector_number="902")
    zap = make_card(world.main_set.id, name="Zap", collector_number="903")
    zap.rarity = "rare"
    for card in (mesa, burst, zap):
        # SQLite reads a stored mana value back as text, which a reload refuses.
        card.cmc = None
    _store_rows(world, mesa, burst, zap)
    return mesa, burst, zap


def _store_deck_cards(
    world: SimpleNamespace, deck: ProfileDeck | SeasonDeck, *cards: CardPrinting
) -> None:
    created_at = datetime(2026, 6, 5, 12, tzinfo=UTC)
    _store_rows(
        world,
        *(
            ProfileDeckCard(
                id=uuid.uuid4(), profile_deck_id=deck.id, card_printing_id=card.id, created_at=created_at
            )
            if isinstance(deck, ProfileDeck)
            else SeasonDeckCard(
                id=uuid.uuid4(), season_deck_id=deck.id, card_printing_id=card.id, created_at=created_at
            )
            for card in cards
        ),
    )


def _cover_audits(world: SimpleNamespace) -> list[tuple[str, uuid.UUID | None, object]]:
    return [
        (item.action, item.resource_id, item.metadata_json)
        for item in world.db.added
        if isinstance(item, AuditLog) and item.action.endswith(".cover")
    ]


def _cover_change(old: CardPrinting | None, new: CardPrinting | None) -> dict[str, str | None]:
    return {
        "old_cover_card_printing_id": str(old.id) if old else None,
        "new_cover_card_printing_id": str(new.id) if new else None,
    }


def test_the_default_cover_is_the_top_key_card_and_a_chosen_cover_wins_while_in_the_deck() -> None:
    set_record = make_set()
    mesa = make_card(set_record.id, name="Arid Mesa", collector_number="1", type_line="Land")
    burst = make_card(set_record.id, name="Burst Lightning", collector_number="2")
    zap = make_card(set_record.id, name="Zap", collector_number="3")
    zap.rarity = "rare"
    # By name, as the loaders order them: the land is the first row.
    cards = [(mesa, set_record), (burst, set_record), (zap, set_record)]

    def cover(
        deck_cards: list[tuple[CardPrinting, ScryfallSet]], chosen: uuid.UUID | None = None
    ) -> CardPrinting | None:
        return profile_decks._summary_metadata_from_cards(
            deck_cards, cover_card_printing_id=chosen
        ).representative_card

    assert cover(cards) is zap
    assert cover(cards, burst.id) is burst
    assert cover(cards, mesa.id) is mesa
    # A chosen card no longer in the deck falls back to the default.
    assert cover(cards, uuid.uuid4()) is zap
    # An all-land or empty deck has no default cover: the deck box draws its empty box.
    assert cover([(mesa, set_record)]) is None
    assert cover([]) is None


def test_the_owner_chooses_and_clears_a_profile_deck_cover_and_each_change_is_audited() -> None:
    world = _rename_world()
    mesa, burst, zap = _cover_cards(world)
    burn = make_deck(user_id=world.me.id, name="Burn")
    _store_rows(world, burn)
    _store_deck_cards(world, burn, mesa, burst, zap)

    def set_cover(card: CardPrinting | None) -> ProfileDeckResponse:
        result = asyncio.run(
            deck_services.set_profile_deck_cover(
                world.db,
                user_id=world.me.id,
                deck_id=burn.id,
                cover_card_printing_id=card.id if card else None,
            )
        )
        return ProfileDeckResponse.from_result(result)

    chosen = set_cover(burst)
    assert chosen.representative_card is not None
    assert (chosen.representative_card.id, chosen.cover_card_printing_id) == (burst.id, burst.id)
    assert (chosen.name, chosen.card_count) == ("Burn", 3)
    listed = ProfileDeckListEnvelope.from_results(
        asyncio.run(deck_services.list_profile_decks(world.db, user_id=world.me.id))
    ).decks[0]
    assert listed.representative_card is not None
    assert (listed.representative_card.id, listed.cover_card_printing_id) == (burst.id, burst.id)

    # Use default: the top key card again.
    cleared = set_cover(None)
    assert cleared.representative_card is not None
    assert (cleared.representative_card.id, cleared.cover_card_printing_id) == (zap.id, None)
    world.db.session.expire_all()
    assert world.db.session.get(ProfileDeck, burn.id).cover_card_printing_id is None
    assert _cover_audits(world) == [
        ("profile_deck.cover", burn.id, _cover_change(None, burst)),
        ("profile_deck.cover", burn.id, _cover_change(burst, None)),
    ]


@pytest.mark.parametrize("kind", ["profile", "season"])
def test_a_cover_must_be_a_card_in_the_deck(kind: str) -> None:
    world = _rename_world()
    _, burst, zap = _cover_cards(world)
    cover: Coroutine[object, object, object]
    deck: ProfileDeck | SeasonDeck
    if kind == "profile":
        deck = make_deck(user_id=world.me.id, name="Burn")
        _store_rows(world, deck)
        cover = deck_services.set_profile_deck_cover(
            world.db, user_id=world.me.id, deck_id=deck.id, cover_card_printing_id=zap.id
        )
    else:
        deck = _season_deck(season_id=world.season.id, user_id=world.me.id, name="Burn")
        _store_rows(world, deck)
        cover = deck_services.set_season_deck_cover(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.me.id,
            deck_id=deck.id,
            cover_card_printing_id=zap.id,
        )
    _store_deck_cards(world, deck, burst)

    with pytest.raises(
        (deck_services.ProfileDeckServiceError, deck_services.SeasonDeckServiceError)
    ) as refusal:
        asyncio.run(cover)

    assert isinstance(
        refusal.value, deck_services.ProfileDeckServiceError | deck_services.SeasonDeckServiceError
    )
    assert (refusal.value.status_code, refusal.value.code) == (422, "cover_card_not_in_deck")
    world.db.session.expire_all()
    assert world.db.session.get(type(deck), deck.id).cover_card_printing_id is None
    assert _cover_audits(world) == []


def test_the_owner_chooses_a_season_deck_cover_and_it_falls_back_once_the_card_leaves() -> None:
    world = _rename_world()
    mesa, burst, zap = _cover_cards(world)
    izzet = _season_deck(season_id=world.season.id, user_id=world.me.id, name="Izzet Tempo")
    _store_rows(world, izzet)
    _store_deck_cards(world, izzet, mesa, burst, zap)

    chosen = asyncio.run(
        deck_services.set_season_deck_cover(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.me.id,
            deck_id=izzet.id,
            cover_card_printing_id=burst.id,
        )
    )

    assert chosen.representative_card is not None
    assert chosen.representative_card.id == burst.id
    assert _cover_audits(world) == [("season_deck.cover", izzet.id, _cover_change(None, burst))]
    # The card leaves the deck: the default cover shows, and no cover reads as chosen.
    world.db.session.query(SeasonDeckCard).filter_by(card_printing_id=burst.id).delete()
    world.db.session.commit()
    listed = SeasonDeckListEnvelope.from_results(
        asyncio.run(
            deck_services.list_season_decks(
                world.db, season_id=world.season.id, owner_user_id=world.me.id, actor_user_id=world.me.id
            )
        )
    ).decks[0]
    assert listed.representative_card is not None
    assert (listed.representative_card.id, listed.cover_card_printing_id) == (zap.id, None)
    detail = asyncio.run(
        deck_services.get_season_deck(
            world.db,
            season_id=world.season.id,
            owner_user_id=world.me.id,
            actor_user_id=world.me.id,
            deck_id=izzet.id,
        )
    )
    assert detail.representative_card is not None
    assert detail.representative_card.id == zap.id


def test_copies_and_exports_keep_the_cover_their_cards_carry() -> None:
    world = _rename_world()
    mesa, burst, zap = _cover_cards(world)
    burn = make_deck(user_id=world.me.id, name="Burn")
    izzet = _season_deck(season_id=world.season.id, user_id=world.me.id, name="Izzet Tempo")
    _store_rows(world, burn, izzet)
    _store_deck_cards(world, burn, mesa, burst, zap)
    _store_deck_cards(world, izzet, mesa, burst, zap)
    burn.cover_card_printing_id = burst.id
    izzet.cover_card_printing_id = burst.id
    _store_rows(world, burn, izzet)
    season_ids = {"season_id": world.season.id, "actor_user_id": world.me.id, "deck_id": izzet.id}

    copies: list[profile_decks.ProfileDeckResult | deck_services.SeasonDeckResult] = [
        asyncio.run(deck_services.copy_profile_deck(world.db, user_id=world.me.id, deck_id=burn.id)),
        asyncio.run(deck_services.copy_season_deck(world.db, **season_ids)),
        asyncio.run(deck_services.export_season_deck_to_profile(world.db, **season_ids)),
    ]

    for copy in copies:
        assert copy.deck.id not in (burn.id, izzet.id)
        assert copy.deck.cover_card_printing_id == burst.id
        assert copy.representative_card is not None
        assert copy.representative_card.id == burst.id


def test_copies_and_exports_of_a_deck_with_no_chosen_cover_carry_none() -> None:
    world = _rename_world()
    mesa, burst, zap = _cover_cards(world)
    burn = make_deck(user_id=world.me.id, name="Burn")
    izzet = _season_deck(season_id=world.season.id, user_id=world.me.id, name="Izzet Tempo")
    _store_rows(world, burn, izzet)
    _store_deck_cards(world, burn, mesa, burst, zap)
    _store_deck_cards(world, izzet, mesa, burst, zap)
    season_ids = {"season_id": world.season.id, "actor_user_id": world.me.id, "deck_id": izzet.id}

    copies: list[profile_decks.ProfileDeckResult | deck_services.SeasonDeckResult] = [
        asyncio.run(deck_services.copy_profile_deck(world.db, user_id=world.me.id, deck_id=burn.id)),
        asyncio.run(deck_services.copy_season_deck(world.db, **season_ids)),
        asyncio.run(deck_services.export_season_deck_to_profile(world.db, **season_ids)),
    ]

    for copy in copies:
        assert copy.deck.cover_card_printing_id is None
        assert copy.representative_card is not None
        assert copy.representative_card.id == zap.id


def _cover_setter(
    world: SimpleNamespace, kind: str, deck: ProfileDeck | SeasonDeck
) -> Callable[[CardPrinting | None], profile_decks.ProfileDeckResult | deck_services.SeasonDeckResult]:
    def set_cover(
        card: CardPrinting | None,
    ) -> profile_decks.ProfileDeckResult | deck_services.SeasonDeckResult:
        card_id = card.id if card else None
        if kind == "profile":
            return asyncio.run(
                deck_services.set_profile_deck_cover(
                    world.db, user_id=world.me.id, deck_id=deck.id, cover_card_printing_id=card_id
                )
            )
        return asyncio.run(
            deck_services.set_season_deck_cover(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.me.id,
                deck_id=deck.id,
                cover_card_printing_id=card_id,
            )
        )

    return set_cover


def _cover_kind_deck(world: SimpleNamespace, kind: str) -> ProfileDeck | SeasonDeck:
    deck: ProfileDeck | SeasonDeck = (
        make_deck(user_id=world.me.id, name="Burn")
        if kind == "profile"
        else _season_deck(season_id=world.season.id, user_id=world.me.id, name="Burn")
    )
    deck.updated_at = datetime(2026, 6, 5, 12, tzinfo=UTC)
    _store_rows(world, deck)
    return deck


@pytest.mark.parametrize("kind", ["profile", "season"])
def test_use_default_clears_a_chosen_cover_whose_card_left_the_deck(kind: str) -> None:
    # A chosen card that left the deck shows the default, yet stays stored: re-adding the card brings
    # it back, unless Use default cleared it while the default showed (#467 R1, AID-430).
    world = _rename_world()
    mesa, burst, zap = _cover_cards(world)
    deck = _cover_kind_deck(world, kind)
    _store_deck_cards(world, deck, mesa, burst, zap)
    set_cover = _cover_setter(world, kind, deck)
    card_model = ProfileDeckCard if kind == "profile" else SeasonDeckCard

    def shown_cover() -> uuid.UUID | None:
        results: list[profile_decks.ProfileDeckResult] | list[deck_services.SeasonDeckResult] = (
            asyncio.run(deck_services.list_profile_decks(world.db, user_id=world.me.id))
            if kind == "profile"
            else asyncio.run(
                deck_services.list_season_decks(
                    world.db,
                    season_id=world.season.id,
                    owner_user_id=world.me.id,
                    actor_user_id=world.me.id,
                )
            )
        )
        cover = results[0].representative_card
        return cover.id if cover else None

    def remove_burst() -> None:
        world.db.session.query(card_model).filter_by(card_printing_id=burst.id).delete()
        world.db.session.commit()

    set_cover(burst)
    remove_burst()
    assert shown_cover() == zap.id
    # Not cleared: the card comes back, and so does its cover.
    _store_deck_cards(world, deck, burst)
    assert shown_cover() == burst.id

    remove_burst()
    cleared = set_cover(None)
    assert cleared.representative_card is not None
    assert cleared.representative_card.id == zap.id
    _store_deck_cards(world, deck, burst)
    assert shown_cover() == zap.id
    world.db.session.expire_all()
    assert world.db.session.get(type(deck), deck.id).cover_card_printing_id is None
    action = f"{kind}_deck.cover"
    assert _cover_audits(world) == [
        (action, deck.id, _cover_change(None, burst)),
        (action, deck.id, _cover_change(burst, None)),
    ]


@pytest.mark.parametrize("kind", ["profile", "season"])
def test_use_default_with_no_chosen_cover_changes_nothing_and_writes_no_audit(kind: str) -> None:
    # Use default is always offered (AID-430), so with nothing chosen it leaves the deck as it is.
    world = _rename_world()
    mesa, burst, zap = _cover_cards(world)
    deck = _cover_kind_deck(world, kind)
    _store_deck_cards(world, deck, mesa, burst, zap)
    updated_at = world.db.session.get(type(deck), deck.id).updated_at

    kept = _cover_setter(world, kind, deck)(None)

    assert kept.representative_card is not None
    assert kept.representative_card.id == zap.id
    world.db.session.expire_all()
    stored = world.db.session.get(type(deck), deck.id)
    assert (stored.cover_card_printing_id, stored.updated_at) == (None, updated_at)
    assert _cover_audits(world) == []


type _DeckResult = profile_decks.ProfileDeckResult | deck_services.SeasonDeckResult


def _load_kind_deck(world: SimpleNamespace, deck: ProfileDeck | SeasonDeck) -> _DeckResult:
    if isinstance(deck, ProfileDeck):
        return asyncio.run(
            deck_services.get_profile_deck(world.db, user_id=world.me.id, deck_id=deck.id)
        )
    return asyncio.run(
        deck_services.get_season_deck(
            world.db,
            season_id=world.season.id,
            owner_user_id=world.me.id,
            actor_user_id=world.me.id,
            deck_id=deck.id,
        )
    )


def _save_kind_deck(
    world: SimpleNamespace,
    deck: ProfileDeck | SeasonDeck,
    cards: list[profile_decks.ProfileDeckSaveCard],
    version: str | None,
) -> _DeckResult:
    already_added = len(world.db.added)
    result: _DeckResult = (
        asyncio.run(
            deck_services.save_profile_deck_cards(
                world.db, user_id=world.me.id, deck_id=deck.id, cards=cards, version=version
            )
        )
        if isinstance(deck, ProfileDeck)
        else asyncio.run(
            deck_services.save_season_deck_cards(
                world.db,
                season_id=world.season.id,
                actor_user_id=world.me.id,
                deck_id=deck.id,
                cards=cards,
                version=version,
            )
        )
    )
    # The world's session only lists what a save adds, so its new cards are stored here.
    _store_rows(
        world,
        *(
            row
            for row in world.db.added[already_added:]
            if isinstance(row, ProfileDeckCard | SeasonDeckCard)
        ),
    )
    return result


def _draft_of(result: _DeckResult) -> list[profile_decks.ProfileDeckSaveCard]:
    """The save list of a page that loaded the deck and changed nothing."""
    return [
        profile_decks.ProfileDeckSaveCard(selected.selected_card_id, selected.card.id)
        for group in result.groups
        for selected in group.selected_cards
    ]


def _added(card: CardPrinting) -> profile_decks.ProfileDeckSaveCard:
    return profile_decks.ProfileDeckSaveCard(selected_card_id=None, card_printing_id=card.id)


def _deck_names(result: _DeckResult) -> list[str]:
    return [group.name for group in result.groups for _ in group.selected_cards]


@pytest.mark.parametrize("kind", ["profile", "season"])
def test_a_deck_save_built_on_older_cards_is_refused_and_the_newer_card_stays(kind: str) -> None:
    # Two tabs load a deck of Arid Mesa; the first adds Burst Lightning, the second Zap (#810).
    world = _rename_world()
    mesa, burst, zap = _cover_cards(world)
    deck = _cover_kind_deck(world, kind)
    _store_deck_cards(world, deck, mesa)
    loaded = _load_kind_deck(world, deck)
    draft = _draft_of(loaded)
    first = _save_kind_deck(world, deck, [*draft, _added(burst)], loaded.version)
    assert _deck_names(first) == ["Arid Mesa", "Burst Lightning"]

    # A missing version counts as an old one.
    for version in (loaded.version, None):
        with pytest.raises(
            (deck_services.ProfileDeckServiceError, deck_services.SeasonDeckServiceError)
        ) as refusal:
            _save_kind_deck(world, deck, [*draft, _added(zap)], version)
        assert isinstance(
            refusal.value,
            deck_services.ProfileDeckServiceError | deck_services.SeasonDeckServiceError,
        )
        assert (refusal.value.status_code, refusal.value.code, refusal.value.message) == (
            409,
            f"{kind}_deck_stale",
            "This deck changed since you opened it. Reload it, then make your changes again.",
        )

    kept = _load_kind_deck(world, deck)
    assert (_deck_names(kept), kept.version) == (_deck_names(first), first.version)
    assert [
        item.metadata_json
        for item in world.db.added
        if isinstance(item, AuditLog) and item.outcome is AuditOutcome.FAILED
    ] == [{"reason": f"{kind}_deck_stale", "card_count": 2}] * 2
    # A draft of the deck as it is now still removes a card.
    removed = _save_kind_deck(
        world, deck, [card for card in _draft_of(kept) if card.card_printing_id != mesa.id], kept.version
    )
    assert _deck_names(removed) == ["Burst Lightning"]
    # The old draft names a card that left the deck: it still hears the deck changed.
    with pytest.raises(
        (deck_services.ProfileDeckServiceError, deck_services.SeasonDeckServiceError)
    ) as older:
        _save_kind_deck(world, deck, [*draft, _added(burst)], loaded.version)
    assert getattr(older.value, "code", None) == f"{kind}_deck_stale"


@pytest.mark.parametrize("kind", ["profile", "season"])
def test_a_deck_save_of_the_cards_the_deck_holds_can_be_repeated(kind: str) -> None:
    # A retry after a lost answer sends the same list and the version from before the save (#810).
    world = _rename_world()
    mesa, burst, _ = _cover_cards(world)
    deck = _cover_kind_deck(world, kind)
    _store_deck_cards(world, deck, mesa, mesa)
    loaded = _load_kind_deck(world, deck)
    cards = [*_draft_of(loaded), _added(burst)]

    first = _save_kind_deck(world, deck, cards, loaded.version)
    all_added = [_added(mesa), _added(mesa), _added(burst)]
    for version in (loaded.version, None):
        for repeated in (cards, all_added):
            saved = _save_kind_deck(world, deck, repeated, version)
            assert _deck_names(saved) == ["Arid Mesa", "Arid Mesa", "Burst Lightning"]
            # The entries stay, so the page that saved first still holds the current version.
            assert set(_draft_of(saved)) == set(_draft_of(first))
            assert saved.version == first.version == _load_kind_deck(world, deck).version


def _refused_deck_save(
    world: SimpleNamespace,
    deck: ProfileDeck | SeasonDeck,
    cards: list[profile_decks.ProfileDeckSaveCard],
    version: str | None,
) -> tuple[int, str]:
    try:
        _save_kind_deck(world, deck, cards, version)
    except (deck_services.ProfileDeckServiceError, deck_services.SeasonDeckServiceError) as refusal:
        return refusal.status_code, refusal.code
    pytest.fail("The save went through.")


@pytest.mark.parametrize("kind", ["profile", "season"])
def test_a_deck_save_naming_an_entry_twice_is_refused_whatever_its_version(kind: str) -> None:
    world = _rename_world()
    mesa, burst, _ = _cover_cards(world)
    deck = _cover_kind_deck(world, kind)
    _store_deck_cards(world, deck, mesa, mesa)
    loaded = _load_kind_deck(world, deck)
    first = _save_kind_deck(world, deck, [*_draft_of(loaded), _added(burst)], loaded.version)
    one_mesa, _other_mesa, saved_burst = _draft_of(first)

    # As many Arid Mesa as the deck holds, but one entry named twice in place of the other.
    for version in (first.version, loaded.version, None):
        assert _refused_deck_save(world, deck, [one_mesa, one_mesa, saved_burst], version) == (
            422,
            f"duplicate_{kind}_deck_selected_card",
        )
    # A list that differs from the deck still hears the deck changed first.
    assert _refused_deck_save(world, deck, [one_mesa, one_mesa], loaded.version) == (
        409,
        f"{kind}_deck_stale",
    )

    kept = _load_kind_deck(world, deck)
    assert (set(_draft_of(kept)), kept.version) == (set(_draft_of(first)), first.version)
    audits = [item for item in world.db.added if isinstance(item, AuditLog)]
    assert [(audit.outcome, (audit.metadata_json or {}).get("reason")) for audit in audits] == [
        (AuditOutcome.SUCCEEDED, None),
        *[(AuditOutcome.FAILED, f"duplicate_{kind}_deck_selected_card")] * 3,
        (AuditOutcome.FAILED, f"{kind}_deck_stale"),
    ]


@pytest.mark.parametrize("kind", ["profile", "season"])
def test_an_old_deck_save_with_equal_counts_but_a_wrong_entry_is_stale(kind: str) -> None:
    world = _rename_world()
    mesa, burst, _ = _cover_cards(world)
    deck = _cover_kind_deck(world, kind)
    _store_deck_cards(world, deck, mesa, mesa)
    loaded = _load_kind_deck(world, deck)
    first = _save_kind_deck(world, deck, [*_draft_of(loaded), _added(burst)], loaded.version)
    one_mesa, _other_mesa, saved_burst = _draft_of(first)

    unknown_entry = profile_decks.ProfileDeckSaveCard(uuid.uuid4(), mesa.id)
    wrong_printing = profile_decks.ProfileDeckSaveCard(saved_burst.selected_card_id, mesa.id)
    for wrong in (unknown_entry, wrong_printing):
        for version in (loaded.version, None):
            assert _refused_deck_save(world, deck, [one_mesa, wrong, _added(burst)], version) == (
                409,
                f"{kind}_deck_stale",
            )
    assert _load_kind_deck(world, deck).version == first.version


@pytest.mark.parametrize("kind", ["profile", "season"])
def test_a_deck_version_changes_with_its_cards_and_not_with_its_name(kind: str) -> None:
    world = _rename_world()
    mesa, burst, _ = _cover_cards(world)
    deck = _cover_kind_deck(world, kind)
    _store_deck_cards(world, deck, mesa)
    loaded = _load_kind_deck(world, deck)

    renamed = (
        deck_services.rename_profile_deck(
            world.db, user_id=world.me.id, deck_id=deck.id, name="Burn Again"
        )
        if kind == "profile"
        else deck_services.rename_season_deck(
            world.db,
            season_id=world.season.id,
            actor_user_id=world.me.id,
            deck_id=deck.id,
            name="Burn Again",
        )
    )
    asyncio.run(cast(Coroutine[object, object, object], renamed))
    assert _load_kind_deck(world, deck).version == loaded.version

    _store_deck_cards(world, deck, burst)
    assert _load_kind_deck(world, deck).version != loaded.version


def test_a_deck_version_names_each_entry_with_its_printing() -> None:
    first, second, mesa, burst = (uuid.uuid4() for _ in range(4))
    version = deck_cards_version({first: mesa, second: burst})

    assert version == deck_cards_version({second: burst, first: mesa})
    # A pool change can swap an entry's printing in place.
    assert version != deck_cards_version({first: mesa, second: mesa})
    assert version != deck_cards_version({uuid.uuid4(): mesa, second: burst})
