"""PostgreSQL coverage of a Weekly Add save's owner lock and allowance reads (#551, AID-844).

A save takes the owner's lock and reads the week's and season's totals the same number of times
for one added card or five, and still refuses exactly what doesn't fit. Two overlapping saves by
one player are covered by test_two_overlapping_weekly_add_saves_apply_one_list_once_in_postgres
(test_postgres.py); here a save overlaps the single intake, which takes the same lock.

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import event, func, select, update
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import session as db_session
from app.modules.audit.models import AuditLog
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting
from app.modules.seasons.models import Season
from app.modules.vault import services as vault_services
from app.modules.vault.models import SeasonCardPoolEntry, SeasonCardPoolWeeklyIntakeEntry
from tests.integration.test_postgres import (
    _drop_test_schema,
    _run_alembic,
    _seed_sandbox_week,
    _seed_vault_floor_printings,
    _test_schema,
    _vault_quantities,
)
from tests.integration.test_postgres_deck_rename import _race
from tests.integration.test_postgres_racing_inserts import _hold_the_first, _run
from tests.test_query_counts import _reads_the_allowance

pytestmark = pytest.mark.integration

# The sandbox season's Pre-Week 1: six packs of 14.
_WEEK_CARDS = 84


@pytest.fixture(scope="module")
def integration_loop() -> Iterator[asyncio.AbstractEventLoop]:
    loop = asyncio.new_event_loop()
    try:
        yield loop
    finally:
        loop.run_until_complete(loop.shutdown_asyncgens())
        loop.close()


@pytest.fixture(scope="module")
def postgres_engine(
    integration_loop: asyncio.AbstractEventLoop,
) -> Iterator[AsyncEngine]:
    schema = _test_schema()
    migrated = _run_alembic("upgrade", "head")
    assert migrated.returncode == 0, migrated.stderr
    db_session.get_engine.cache_clear()
    db_session.get_sessionmaker.cache_clear()
    engine = db_session.get_engine()
    try:
        yield engine
    finally:
        try:
            integration_loop.run_until_complete(_drop_test_schema(engine, schema))
        finally:
            integration_loop.run_until_complete(engine.dispose())
            db_session.get_engine.cache_clear()
            db_session.get_sessionmaker.cache_clear()


async def _weekly_add_world(card_count: int) -> SimpleNamespace:
    """The sandbox week's season on a set of this many cards, none in the player's pool."""
    sessionmaker = db_session.get_sessionmaker()
    world = await _seed_sandbox_week(sessionmaker)
    world.cards = await _seed_vault_floor_printings(sessionmaker, card_count)
    async with sessionmaker.begin() as session:
        set_id = await session.scalar(
            select(CardPrinting.set_id).where(CardPrinting.id == world.cards[0])
        )
        await session.execute(
            update(Season).where(Season.id == world.season_id).values(selected_set_id=set_id)
        )
    return world


async def _save(
    world: SimpleNamespace, picks: dict[UUID, int], *, saved: dict[UUID, int] | None = None
) -> Any:
    """Replaces the player's saved Pre-Week 1 picks with these."""
    return await _run(
        vault_services.upsert_weekly_submission,
        season_id=world.season_id,
        actor_user_id=world.one_id,
        week_number=1,
        items=[
            {"card_printing_id": card_id, "finish": CardFinish.NONFOIL, "quantity": quantity}
            for card_id, quantity in picks.items()
        ],
        version=vault_services.weekly_submission_version(
            {(card_id, CardFinish.NONFOIL): quantity for card_id, quantity in (saved or {}).items()}
        ),
        now=world.now,
    )


async def _stored(world: SimpleNamespace) -> tuple[Any, ...]:
    """What a Weekly Add writes: the player's pool, Vault, intake rows and audit events."""
    sessionmaker = db_session.get_sessionmaker()
    async with sessionmaker() as session:
        pool = await session.execute(
            select(SeasonCardPoolEntry.card_printing_id, SeasonCardPoolEntry.quantity).where(
                SeasonCardPoolEntry.season_id == world.season_id,
                SeasonCardPoolEntry.user_id == world.one_id,
            )
        )
        intake_rows = await session.scalar(
            select(func.count())
            .select_from(SeasonCardPoolWeeklyIntakeEntry)
            .where(SeasonCardPoolWeeklyIntakeEntry.season_id == world.season_id)
        )
        audit_rows = await session.scalar(
            select(func.count()).select_from(AuditLog).where(AuditLog.season_id == world.season_id)
        )
    quantities = {card_id: quantity for card_id, quantity in pool}
    return quantities, await _vault_quantities(sessionmaker, world.one_id), intake_rows, audit_rows


def test_a_weekly_add_save_locks_and_reads_the_allowance_the_same_for_one_card_or_five(
    postgres_engine: AsyncEngine, integration_loop: asyncio.AbstractEventLoop
) -> None:
    async def counts(card_count: int) -> tuple[int, int]:
        world = await _weekly_add_world(card_count)
        ran: list[str] = []

        def record(_connection: Any, _cursor: Any, statement: str, *_: Any) -> None:
            ran.append(statement)

        event.listen(postgres_engine.sync_engine, "before_cursor_execute", record)
        try:
            await _save(world, {card_id: 2 for card_id in world.cards})
        finally:
            event.remove(postgres_engine.sync_engine, "before_cursor_execute", record)
        assert (await _stored(world))[0] == {card_id: 2 for card_id in world.cards}
        return (
            sum("pg_advisory_xact_lock" in sql for sql in ran),
            sum(_reads_the_allowance(sql) for sql in ran),
        )

    one_card = integration_loop.run_until_complete(counts(1))
    five_cards = integration_loop.run_until_complete(counts(5))

    # Before the saved picks are read, and again as the decks are fitted to the pool.
    assert one_card[0] == 2
    assert one_card[1] > 0
    assert one_card == five_cards


def test_a_full_weeks_save_swaps_cards_and_an_over_full_one_changes_nothing(
    postgres_engine: AsyncEngine, integration_loop: asyncio.AbstractEventLoop
) -> None:
    async def scenario() -> None:
        world = await _weekly_add_world(3)
        one, two, three = world.cards
        full = {one: _WEEK_CARDS}
        await _save(world, full)

        swapped = {one: _WEEK_CARDS - 4, two: 3, three: 1}
        await _save(world, swapped, saved=full)

        stored = await _stored(world)
        assert stored[0] == swapped
        assert stored[1] == {card_id: (0, quantity) for card_id, quantity in swapped.items()}

        # Its removal and either addition would fit; both additions are one card too many.
        with pytest.raises(vault_services.CardPoolValidationError) as refused:
            await _save(world, {one: _WEEK_CARDS - 8, two: 6, three: 3}, saved=swapped)

        assert refused.value.code == "weekly_intake_allowance_exceeded"
        assert await _stored(world) == stored

    integration_loop.run_until_complete(scenario())


def test_a_weekly_add_save_and_an_overlapping_intake_cannot_share_one_allowance(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        world = await _weekly_add_world(3)
        one, two, three = world.cards
        # The save has recorded its first card, and none of it is committed, when the intake asks.
        held = _hold_the_first(monkeypatch, vault_services, "card_pool.weekly_intake")

        saved, intake = await _race(
            _save(world, {one: 40, two: 40}),
            _run(
                vault_services.record_weekly_intake,
                season_id=world.season_id,
                actor_user_id=world.one_id,
                week_number=1,
                card_printing_id=three,
                finish=CardFinish.NONFOIL,
                quantity_delta=5,
                now=world.now,
            ),
            held,
        )

        assert isinstance(saved, vault_services.WeeklySubmission), saved
        assert isinstance(intake, vault_services.CardPoolValidationError), intake
        assert intake.code == "weekly_intake_allowance_exceeded"
        assert (await _stored(world))[0] == {one: 40, two: 40}

    integration_loop.run_until_complete(scenario())
