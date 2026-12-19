from __future__ import annotations

import asyncio
import uuid
from collections import Counter
from dataclasses import dataclass
from datetime import UTC, datetime

import pytest
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks.models import SeasonDeck
from app.modules.decks.services import (
    SeasonDeckResult,
    SeasonDeckValidationError,
    get_season_deck,
    save_season_deck_cards,
)
from app.modules.sandbox import week_adds
from app.modules.sandbox.week_adds import (
    SANDBOX_DECK_NAME,
    SandboxDeckOutcome,
    WeekAddsOutcome,
    fill_weekly_adds,
    update_sandbox_deck,
)
from app.modules.seasons.models import (
    Season,
    SeasonAdditionalSet,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.users.models import User
from app.modules.vault.models import ProfileVaultEntry, SeasonCardPoolEntry
from app.modules.vault.services import upsert_weekly_submission, weekly_submission_version
from tests.support.season_api_fixtures import (
    SQLITE_CANCEL_MODELS,
    SQLiteSeasonSession,
    _cancel_cleanup_engine,
    _create_cancel_cleanup_sqlite_tables,
    _season,
    _set_record,
)

PLAYER_ID = uuid.uuid4()
OPPONENT_ID = uuid.uuid4()
# The fixture season starts on 2026-06-01; 16:00 UTC is midday in the business timezone.
WEEK_ONE = datetime(2026, 6, 3, 16, 0, tzinfo=UTC)
WEEK_ONE_CLOSED = datetime(2026, 6, 8, 16, 0, tzinfo=UTC)
WEEK_TWO = datetime(2026, 6, 10, 16, 0, tzinfo=UTC)


class OrmSeasonSession(SQLiteSeasonSession):
    # The base helper only records added rows; the real services need them stored.
    def add(self, value: object) -> None:
        self.session.add(value)

    async def flush(self) -> None:
        self.session.flush()


@dataclass(frozen=True)
class World:
    db: OrmSeasonSession
    season: Season
    printings: dict[str, CardPrinting]

    @property
    def session(self) -> Session:
        return self.db.session


def _printing(
    set_id: uuid.UUID,
    name: str,
    finishes: list[str],
    **overrides: object,
) -> CardPrinting:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "scryfall_id": uuid.uuid4(),
        "set_id": set_id,
        "name": name,
        "search_name": name.casefold(),
        "collector_number": "1",
        "type_line": "Creature",
        "finishes": finishes,
        "color_identity": [],
        "is_allowed_for_beta": True,
    }
    values.update(overrides)
    return CardPrinting(**values)


def _world(**season_overrides: object) -> World:
    base = _set_record(code="bas")
    extra = _set_record(code="ext")
    blocked = _set_record(code="blk", is_allowed_for_beta=False)
    outside = _set_record(code="out")
    season = _season(base.id, uuid.uuid4(), status=SeasonStatus.ACTIVE, **season_overrides)
    printings = {
        # Nonfoil is listed second, so the rule has to look for it.
        "nonfoil": _printing(base.id, "Nonfoil Card", ["foil", "nonfoil"]),
        "foil": _printing(base.id, "Foil Card", ["foil", "etched"]),
        "etched": _printing(extra.id, "Etched Card", ["etched"]),
        "blocked_card": _printing(base.id, "Blocked Card", ["nonfoil"], is_allowed_for_beta=False),
        "blocked_set": _printing(blocked.id, "Blocked Set Card", ["nonfoil"]),
        "outside_set": _printing(outside.id, "Outside Card", ["nonfoil"]),
    }
    session = Session(_cancel_cleanup_engine())
    _create_cancel_cleanup_sqlite_tables(
        session,
        models=(
            *SQLITE_CANCEL_MODELS,
            ScryfallSet,
            CardPrinting,
            SeasonAdditionalSet,
            ProfileVaultEntry,
        ),
    )
    # The deck's match list names opponents from users; created alone, it adds no foreign keys.
    _create_cancel_cleanup_sqlite_tables(session, models=(User,))
    layers: list[list[object]] = [
        [base, extra, blocked, outside],
        [season, *printings.values()],
        [
            SeasonAdditionalSet(season_id=season.id, set_id=extra.id, position=0),
            SeasonAdditionalSet(season_id=season.id, set_id=blocked.id, position=1),
            *(
                SeasonParticipant(
                    season_id=season.id,
                    user_id=user_id,
                    role=SeasonParticipantRole.MEMBER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_via="invite",
                )
                for user_id in (PLAYER_ID, OPPONENT_ID)
            ),
        ],
    ]
    for rows in layers:
        # The models declare no relationship(), so each layer is flushed before rows that
        # reference it.
        session.add_all(rows)
        session.flush()
    session.commit()
    return World(db=OrmSeasonSession(session), season=season, printings=printings)


def _report_round_one(world: World, *, winner_user_id: uuid.UUID) -> None:
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=world.season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
    )
    round_record = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Week 1",
        round_start_date=world.season.season_start_date,
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=schedule.id,
        round_id=round_record.id,
        is_bye=False,
        player_one_user_id=PLAYER_ID,
        player_two_user_id=OPPONENT_ID,
    )
    result = SeasonMatchResult(
        season_id=world.season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        winner_user_id=winner_user_id,
    )
    for row in (schedule, round_record, match, result):
        world.session.add(row)
        world.session.flush()
    world.session.commit()


def _fill(world: World, week_number: int, now: datetime, *, seed: int = 194) -> WeekAddsOutcome:
    return asyncio.run(
        fill_weekly_adds(
            world.db,
            season_id=world.season.id,
            user_id=PLAYER_ID,
            week_number=week_number,
            random_seed=seed,
            now=now,
        )
    )


def _pool(world: World) -> Counter[tuple[uuid.UUID, CardFinish]]:
    entries = world.session.execute(
        select(SeasonCardPoolEntry).where(SeasonCardPoolEntry.user_id == PLAYER_ID)
    ).scalars()
    return Counter({(entry.card_printing_id, entry.finish): entry.quantity for entry in entries})


def test_week_one_adds_the_initial_packs_from_allowed_beta_printings() -> None:
    world = _world()

    assert _fill(world, 1, WEEK_ONE) == WeekAddsOutcome(added_cards=84)

    pool = _pool(world)
    printings = world.printings
    assert pool.total() == 84
    # Base and additional sets only, never a blocked card, a blocked set or an outside set;
    # nonfoil when the printing has it, otherwise its first finish.
    assert set(pool) == {
        (printings["nonfoil"].id, CardFinish.NONFOIL),
        (printings["foil"].id, CardFinish.FOIL),
        (printings["etched"].id, CardFinish.ETCHED),
    }


@pytest.mark.parametrize(
    ("winner_user_id", "expected_cards"),
    [
        pytest.param(PLAYER_ID, 14, id="after-a-win"),
        pytest.param(OPPONENT_ID, 28, id="after-a-loss"),
    ],
)
def test_later_weeks_add_one_pack_after_a_win_and_two_after_a_loss(
    winner_user_id: uuid.UUID,
    expected_cards: int,
) -> None:
    world = _world()
    _report_round_one(world, winner_user_id=winner_user_id)

    assert _fill(world, 2, WEEK_TWO) == WeekAddsOutcome(added_cards=expected_cards)
    assert _pool(world).total() == expected_cards


def test_a_bye_week_fill_waits_for_the_result_before_it() -> None:
    world = _world()
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=world.season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
    )
    round_one, round_two = (
        SeasonScheduleRound(
            id=uuid.uuid4(), schedule_id=schedule.id, round_number=number, label=f"Week {number}"
        )
        for number in (1, 2)
    )
    # A round 1 match with no result yet, then the round 2 bye.
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=schedule.id,
        round_id=round_one.id,
        is_bye=False,
        player_one_user_id=PLAYER_ID,
        player_two_user_id=OPPONENT_ID,
    )
    bye = SeasonMatch(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=schedule.id,
        round_id=round_two.id,
        is_bye=True,
        bye_user_id=PLAYER_ID,
    )
    for row in (schedule, round_one, round_two, match, bye):
        world.session.add(row)
        world.session.flush()
    world.session.commit()

    # The round 2 bye is its own Week 2 (stored week 3), which opens with the round 1 result.
    # With none in, the week has nothing to add yet, which is no failure (#451).
    assert _fill(world, 3, WEEK_TWO) == WeekAddsOutcome()
    assert _pool(world).total() == 0


def test_a_bye_week_fill_adds_the_bye_pack_in_its_own_week() -> None:
    world = _world()
    _report_round_one(world, winner_user_id=OPPONENT_ID)
    regular_schedule_id = world.session.execute(select(SeasonSchedule.id)).scalar_one()
    round_two = SeasonScheduleRound(
        id=uuid.uuid4(), schedule_id=regular_schedule_id, round_number=2, label="Week 2"
    )
    bye = SeasonMatch(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=regular_schedule_id,
        round_id=round_two.id,
        is_bye=True,
        bye_user_id=PLAYER_ID,
    )
    for row in (round_two, bye):
        world.session.add(row)
        world.session.flush()
    world.session.commit()

    # 2 packs for the round 1 loss in Week 1, and the round 2 bye pack in Week 2.
    assert _fill(world, 2, WEEK_TWO) == WeekAddsOutcome(added_cards=28)
    assert _fill(world, 3, WEEK_TWO) == WeekAddsOutcome(added_cards=14)
    assert _pool(world).total() == 42


def test_the_season_cap_limits_the_adds() -> None:
    world = _world(season_pack_count=7)  # a 98-card cap
    _report_round_one(world, winner_user_id=OPPONENT_ID)

    assert _fill(world, 1, WEEK_ONE) == WeekAddsOutcome(added_cards=84)
    # The loss allows 28 cards, but only 14 are left under the cap.
    assert _fill(world, 2, WEEK_TWO) == WeekAddsOutcome(added_cards=14)
    assert _pool(world).total() == 98


def test_a_closed_window_is_returned_in_the_outcome_not_raised() -> None:
    world = _world()

    outcome = _fill(world, 1, WEEK_ONE_CLOSED)

    assert outcome == WeekAddsOutcome(error_code="weekly_intake_window_closed", remaining_cards=84)
    assert _pool(world).total() == 0


def test_rerunning_a_week_adds_only_the_remaining_allowance_and_keeps_existing_items() -> None:
    world = _world()
    hand_picked = world.printings["foil"]
    asyncio.run(
        upsert_weekly_submission(
            world.db,
            season_id=world.season.id,
            actor_user_id=PLAYER_ID,
            week_number=1,
            items=[
                {"card_printing_id": hand_picked.id, "finish": CardFinish.ETCHED, "quantity": 10}
            ],
            version=weekly_submission_version({}),
            now=WEEK_ONE,
        )
    )

    assert _fill(world, 1, WEEK_ONE) == WeekAddsOutcome(added_cards=74)
    assert _fill(world, 1, WEEK_ONE, seed=7) == WeekAddsOutcome(added_cards=0)

    pool = _pool(world)
    assert pool.total() == 84
    assert pool[(hand_picked.id, CardFinish.ETCHED)] == 10


def test_no_allowed_printings_is_returned_in_the_outcome() -> None:
    world = _world()
    world.session.execute(update(CardPrinting).values(is_allowed_for_beta=False))
    world.session.commit()

    assert _fill(world, 1, WEEK_ONE) == WeekAddsOutcome(
        error_code="no_allowed_card_printings", remaining_cards=84
    )
    assert _pool(world).total() == 0


def test_an_edit_committed_after_the_allowance_read_is_kept(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _world()
    _report_round_one(world, winner_user_id=PLAYER_ID)  # week 2 allows 14 cards
    hand_picked = world.printings["foil"]
    read_printings = week_adds._allowed_printings

    async def printings_then_players_own_edit(db: object, *, season: Season) -> list[CardPrinting]:
        printings = await read_printings(world.db, season=season)
        # The player's own edit to the same week commits after the helper read the week.
        await upsert_weekly_submission(
            world.db,
            season_id=world.season.id,
            actor_user_id=PLAYER_ID,
            week_number=2,
            items=[
                {"card_printing_id": hand_picked.id, "finish": CardFinish.ETCHED, "quantity": 3}
            ],
            version=weekly_submission_version({}),
            now=WEEK_TWO,
        )
        return printings

    monkeypatch.setattr(week_adds, "_allowed_printings", printings_then_players_own_edit)

    outcome = _fill(world, 2, WEEK_TWO)

    pool = _pool(world)
    assert pool[(hand_picked.id, CardFinish.ETCHED)] == 3
    assert pool.total() <= 14
    assert outcome.added_cards == pool.total() - 3


def _deck_cards(world: World) -> dict[str, CardPrinting]:
    set_id = world.season.selected_set_id
    assert set_id is not None
    cards = {
        # Two printings of one card share its copy limit.
        "alpha_1": _printing(set_id, "Alpha", ["nonfoil", "foil"]),
        "alpha_2": _printing(set_id, "Alpha", ["nonfoil"], collector_number="2"),
        "bravo": _printing(set_id, "Bravo", ["nonfoil"]),
        "charlie": _printing(set_id, "Charlie", ["nonfoil"]),
        "forest": _printing(set_id, "Forest", ["nonfoil"], type_line="Basic Land — Forest"),
    }
    world.session.add_all(cards.values())
    world.session.commit()
    return cards


def _give_pool(world: World, *entries: tuple[CardPrinting, CardFinish, int]) -> None:
    world.session.add_all(
        SeasonCardPoolEntry(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=PLAYER_ID,
            card_printing_id=card.id,
            finish=finish,
            quantity=quantity,
            created_at=WEEK_ONE,
            updated_at=WEEK_ONE,
        )
        for card, finish, quantity in entries
    )
    world.session.commit()


def _update_deck(world: World) -> SandboxDeckOutcome:
    return asyncio.run(
        update_sandbox_deck(world.db, season_id=world.season.id, user_id=PLAYER_ID, now=WEEK_ONE)
    )


def _saved_deck(world: World, outcome: SandboxDeckOutcome) -> SeasonDeckResult:
    assert outcome.deck_id is not None
    return asyncio.run(
        get_season_deck(
            world.db,
            season_id=world.season.id,
            owner_user_id=PLAYER_ID,
            actor_user_id=PLAYER_ID,
            deck_id=outcome.deck_id,
        )
    )


def _assert_legal(deck: SeasonDeckResult) -> None:
    assert deck.deck.name == SANDBOX_DECK_NAME
    assert deck.card_count == deck.minimum_legal_card_count
    assert not deck.has_minimum_size_warning
    assert not deck.has_ownership_warnings
    assert not deck.has_copy_limit_warnings


@pytest.mark.parametrize(
    ("minimum_size", "expected_copies"),
    [
        pytest.param(4, {"Alpha": 1, "Bravo": 1, "Charlie": 1, "Forest": 1}, id="distinct-first"),
        # Two copies at most, except basic lands; both Alpha printings count toward its limit.
        pytest.param(9, {"Alpha": 2, "Bravo": 2, "Charlie": 1, "Forest": 4}, id="then-copies"),
    ],
)
def test_the_deck_meets_the_minimum_size_and_copy_limit(
    minimum_size: int,
    expected_copies: dict[str, int],
) -> None:
    world = _world(deck_minimum_size=minimum_size, max_copies_per_card=2)
    cards = _deck_cards(world)
    _give_pool(
        world,
        (cards["alpha_1"], CardFinish.NONFOIL, 1),
        (cards["alpha_1"], CardFinish.FOIL, 1),
        (cards["alpha_2"], CardFinish.NONFOIL, 2),
        (cards["bravo"], CardFinish.NONFOIL, 3),
        (cards["charlie"], CardFinish.NONFOIL, 1),
        (cards["forest"], CardFinish.NONFOIL, 4),
    )

    outcome = _update_deck(world)

    assert outcome.error_code is None
    deck = _saved_deck(world, outcome)
    _assert_legal(deck)
    assert {group.name: group.total_quantity for group in deck.groups} == expected_copies


def test_updating_the_deck_keeps_the_same_deck() -> None:
    world = _world(deck_minimum_size=3)
    cards = _deck_cards(world)
    _give_pool(world, (cards["bravo"], CardFinish.NONFOIL, 3))
    first = _update_deck(world)
    _give_pool(
        world,
        (cards["alpha_1"], CardFinish.NONFOIL, 1),
        (cards["charlie"], CardFinish.NONFOIL, 1),
    )

    second = _update_deck(world)

    assert second == first
    assert world.session.execute(select(SeasonDeck.id)).scalars().all() == [first.deck_id]
    deck = _saved_deck(world, second)
    _assert_legal(deck)
    assert {group.name: group.total_quantity for group in deck.groups} == {
        "Alpha": 1,
        "Bravo": 1,
        "Charlie": 1,
    }


def test_a_failed_save_after_the_create_is_reported_and_the_next_run_fills_that_deck(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _world(deck_minimum_size=3)
    cards = _deck_cards(world)
    _give_pool(world, (cards["bravo"], CardFinish.NONFOIL, 3))

    async def failing_save(*_args: object, **_kwargs: object) -> object:
        raise SeasonDeckValidationError(code="card_printing_not_available", message="Gone.")

    monkeypatch.setattr(week_adds, "save_season_deck_cards", failing_save)
    failed = _update_deck(world)
    [created_id] = world.session.execute(select(SeasonDeck.id)).scalars().all()

    assert failed == SandboxDeckOutcome(
        deck_id=created_id, error_code="card_printing_not_available"
    )

    monkeypatch.setattr(week_adds, "save_season_deck_cards", save_season_deck_cards)
    retried = _update_deck(world)

    assert retried.deck_id == created_id
    assert retried.error_code is None
    _assert_legal(_saved_deck(world, retried))


@pytest.mark.parametrize(
    "max_copies_per_card",
    [pytest.param(None, id="too-few-cards"), pytest.param(2, id="too-few-legal-copies")],
)
def test_too_small_a_pool_returns_not_enough_cards_without_a_deck(
    max_copies_per_card: int | None,
) -> None:
    world = _world(deck_minimum_size=5, max_copies_per_card=max_copies_per_card)
    cards = _deck_cards(world)
    # Four cards in all; with a two-copy limit only three of them count.
    _give_pool(
        world,
        (cards["bravo"], CardFinish.NONFOIL, 3),
        (cards["charlie"], CardFinish.NONFOIL, 1),
    )

    assert _update_deck(world) == SandboxDeckOutcome(error_code="not_enough_cards")
    assert world.session.execute(select(SeasonDeck.id)).scalars().all() == []


def test_pool_cards_outside_the_season_sets_are_left_out_of_the_deck() -> None:
    world = _world(deck_minimum_size=3)
    cards = _deck_cards(world)
    # Beta-allowed, but from a set the season no longer uses (removed while it was a draft).
    _give_pool(
        world,
        (cards["bravo"], CardFinish.NONFOIL, 2),
        (cards["charlie"], CardFinish.NONFOIL, 1),
        (world.printings["outside_set"], CardFinish.NONFOIL, 5),
    )

    outcome = _update_deck(world)

    assert outcome.error_code is None
    deck = _saved_deck(world, outcome)
    _assert_legal(deck)
    assert {group.name: group.total_quantity for group in deck.groups} == {
        "Bravo": 2,
        "Charlie": 1,
    }


def test_off_list_pool_cards_do_not_make_up_a_short_pool() -> None:
    world = _world(deck_minimum_size=3)
    cards = _deck_cards(world)
    _give_pool(
        world,
        (cards["bravo"], CardFinish.NONFOIL, 2),
        (world.printings["outside_set"], CardFinish.NONFOIL, 5),
    )

    assert _update_deck(world) == SandboxDeckOutcome(error_code="not_enough_cards")
    assert world.session.execute(select(SeasonDeck.id)).scalars().all() == []


def test_a_week_one_pool_makes_a_legal_default_deck() -> None:
    world = _world()
    _fill(world, 1, WEEK_ONE)

    deck = _saved_deck(world, _update_deck(world))

    _assert_legal(deck)
    assert deck.card_count == 40
