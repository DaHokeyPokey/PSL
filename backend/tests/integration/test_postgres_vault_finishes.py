"""PostgreSQL coverage of the Vault finish migration (#577, D-172 to D-174).

The migration gives every Vault row a finish. Season-held copies take their running Season Pool
rows' finishes; the player's own copies take the printing's only finish, else nonfoil. Every
printing keeps its total. The upgrade refuses while a stored season floor differs from the
running pools' copies (AID-499), and the downgrade while any row would lose its finish (D-146).

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import insert, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import session as db_session
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.seasons import services as season_services
from app.modules.seasons.models import SeasonStatus
from app.modules.vault import services as vault_services
from app.modules.vault.models import SeasonCardPoolEntry
from tests.integration.test_postgres import (
    _alembic_head,
    _drop_test_schema,
    _insert_players,
    _insert_season,
    _run_alembic,
    _test_schema,
)

pytestmark = pytest.mark.integration

_FINISH_REVISION = "20261208_0045"
_BEFORE_FINISH_REVISION = "20261208_0044"
_REFUSAL = f"Restore a database backup taken before {_FINISH_REVISION}"

# Each card's finishes, and its Vault row before the migration: (personal, season floor), or
# None for no row.
type _Cards = dict[str, tuple[list[str], tuple[int, int] | None]]
# Running Season Pool rows: (card, finish, quantity).
type _Pool = tuple[tuple[str, CardFinish, int], ...]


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


_CARDS: _Cards = {
    "two_finishes": (["nonfoil", "foil"], (2, 3)),
    "foil_only": (["foil"], (1, 0)),
    "etched_only": (["etched"], (1, 1)),
    "no_finishes": ([], (4, 0)),
    "held_in_foil": (["nonfoil", "foil"], (0, 2)),
}

# The ended season's foil copies of two_finishes are the player's own.
_RUNNING_POOL: _Pool = (
    ("two_finishes", CardFinish.NONFOIL, 1),
    ("two_finishes", CardFinish.FOIL, 2),
    ("etched_only", CardFinish.ETCHED, 1),
    ("held_in_foil", CardFinish.FOIL, 2),
)

# Each (card, finish) Vault row after the migration: (personal, season floor).
_ROWS_AFTER = {
    ("two_finishes", "nonfoil"): (2, 1),
    ("two_finishes", "foil"): (0, 2),
    ("foil_only", "foil"): (1, 0),
    ("etched_only", "etched"): (1, 1),
    ("no_finishes", "nonfoil"): (4, 0),
    ("held_in_foil", "foil"): (0, 2),
}

# Stored season floors the running pools don't add up to (AID-499): (cards, running pool).
_MISMATCHES: dict[str, tuple[_Cards, _Pool]] = {
    "floor_above_the_pools": (
        {"drifted_floor": (["nonfoil", "foil"], (1, 3))},
        (("drifted_floor", CardFinish.FOIL, 1),),
    ),
    "floor_below_the_pools": (
        {"short_floor": (["nonfoil", "foil"], (1, 1))},
        (("short_floor", CardFinish.NONFOIL, 1), ("short_floor", CardFinish.FOIL, 2)),
    ),
    "floor_with_no_running_pools": ({"orphan_floor": (["nonfoil"], (0, 2))}, ()),
    "pool_copies_with_no_vault_row": (
        {"unrecorded": (["nonfoil", "foil"], None)},
        (("unrecorded", CardFinish.FOIL, 2),),
    ),
}


async def _seed_vault_before_finishes(cards: _Cards, running_pool: _Pool) -> SimpleNamespace:
    """A Vault at the revision before finishes, seeded with SQL that names only its columns."""
    owner_id = uuid4()
    set_id = uuid4()
    running_id = uuid4()
    ended_id = uuid4()
    card_ids = {name: uuid4() for name in cards}
    async with db_session.get_sessionmaker().begin() as session:
        await _insert_players(session, owner_id)
        await _insert_season(session, running_id, owner_id, SeasonStatus.ACTIVE)
        await _insert_season(session, ended_id, owner_id, SeasonStatus.COMPLETED)
        await session.execute(
            insert(ScryfallSet).values(
                id=set_id,
                scryfall_id=uuid4(),
                code=f"v{uuid4().hex[:8]}",
                name="Vault Finish Set",
                set_type="expansion",
                is_allowed_for_beta=True,
            )
        )
        await session.execute(
            insert(CardPrinting).values(
                [
                    {
                        "id": card_ids[name],
                        "scryfall_id": uuid4(),
                        "set_id": set_id,
                        "name": f"Finish {name}",
                        "search_name": f"finish {name}",
                        "collector_number": str(number),
                        "finishes": finishes,
                        "is_allowed_for_beta": True,
                    }
                    for number, (name, (finishes, _)) in enumerate(cards.items())
                ]
            )
        )
        session.add_all(
            [
                SeasonCardPoolEntry(
                    id=uuid4(),
                    season_id=running_id,
                    user_id=owner_id,
                    card_printing_id=card_ids[name],
                    finish=finish,
                    quantity=quantity,
                )
                for name, finish, quantity in running_pool
            ]
        )
        if "two_finishes" in card_ids:
            session.add(
                SeasonCardPoolEntry(
                    id=uuid4(),
                    season_id=ended_id,
                    user_id=owner_id,
                    card_printing_id=card_ids["two_finishes"],
                    finish=CardFinish.FOIL,
                    quantity=5,
                )
            )
        await session.flush()
        for name, (_, vault_row) in cards.items():
            if vault_row is None:
                continue
            personal, floor = vault_row
            await session.execute(
                text(
                    "INSERT INTO profile_vault_entries "
                    "(id, user_id, card_printing_id, personal_quantity, season_floor_quantity) "
                    "VALUES (:id, :user_id, :card_id, :personal, :floor)"
                ),
                {
                    "id": uuid4(),
                    "user_id": owner_id,
                    "card_id": card_ids[name],
                    "personal": personal,
                    "floor": floor,
                },
            )
    return SimpleNamespace(
        owner_id=owner_id,
        running_id=running_id,
        card_ids=card_ids,
        card_names={card_id: name for name, card_id in card_ids.items()},
    )


async def _vault_rows(world: SimpleNamespace) -> dict[tuple[str, str], tuple[int, int]]:
    async with db_session.get_sessionmaker()() as session:
        rows = await session.execute(
            text(
                "SELECT card_printing_id, finish::text, personal_quantity, season_floor_quantity "
                "FROM profile_vault_entries WHERE user_id = :owner_id"
            ),
            {"owner_id": world.owner_id},
        )
        return {
            (world.card_names[card_id], finish): (personal, floor)
            for card_id, finish, personal, floor in rows.all()
        }


async def _rows_without_finish(world: SimpleNamespace) -> dict[str, tuple[int, int]]:
    """The owner's Vault rows below the finish revision: card -> (personal, season floor)."""
    async with db_session.get_sessionmaker()() as session:
        result = await session.execute(
            text(
                "SELECT card_printing_id, personal_quantity, season_floor_quantity "
                "FROM profile_vault_entries WHERE user_id = :owner_id"
            ),
            {"owner_id": world.owner_id},
        )
        return {world.card_names[card_id]: (personal, floor) for card_id, personal, floor in result}


async def _delete_owner_cards(world: SimpleNamespace) -> None:
    """Clears the owner's Vault and pool rows, so the next migration run finds them gone."""
    async with db_session.get_sessionmaker().begin() as session:
        for table in ("profile_vault_entries", "season_card_pool_entries"):
            await session.execute(
                text(f"DELETE FROM {table} WHERE user_id = :owner_id"),
                {"owner_id": world.owner_id},
            )


async def _unique_keys(engine: AsyncEngine) -> set[str]:
    async with engine.connect() as connection:
        rows = await connection.execute(
            text(
                "SELECT conname FROM pg_constraint "
                "WHERE conrelid = 'profile_vault_entries'::regclass AND contype = 'u'"
            )
        )
        return set(rows.scalars())


def _totals(rows: dict[tuple[str, str], tuple[int, int]]) -> dict[str, int]:
    totals: dict[str, int] = {}
    for (name, _), (personal, floor) in rows.items():
        totals[name] = totals.get(name, 0) + personal + floor
    return totals


def _downgrade_and_seed(
    engine: AsyncEngine,
    loop: asyncio.AbstractEventLoop,
    cards: _Cards,
    running_pool: _Pool,
) -> SimpleNamespace:
    loop.run_until_complete(engine.dispose())
    downgraded = _run_alembic("downgrade", _BEFORE_FINISH_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    return loop.run_until_complete(_seed_vault_before_finishes(cards, running_pool))


def test_the_finish_migration_splits_season_copies_and_keeps_every_printings_total(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    world = _downgrade_and_seed(postgres_engine, integration_loop, _CARDS, _RUNNING_POOL)

    upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    run(postgres_engine.dispose())

    rows = run(_vault_rows(world))
    assert rows == _ROWS_AFTER
    # No copy is lost or gained: every printing keeps its total (D-146).
    assert _totals(rows) == {
        name: sum(vault_row or (0, 0)) for name, (_, vault_row) in _CARDS.items()
    }
    assert run(_unique_keys(postgres_engine)) == {"profile_vault_entries_user_card_finish_uq"}

    # A foil or etched row would lose its finish: the downgrade refuses and changes nothing.
    refused = _run_alembic("downgrade", _BEFORE_FINISH_REVISION)
    try:
        assert refused.returncode != 0
        assert _REFUSAL in refused.stderr
        assert _alembic_head() in _run_alembic("current").stdout
        assert run(_vault_rows(world)) == _ROWS_AFTER
    finally:
        rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr

    async def keep_only_nonfoil_copies() -> None:
        # The pools' foil and etched copies go too, so every floor still matches its pools.
        async with postgres_engine.begin() as connection:
            for table in ("profile_vault_entries", "season_card_pool_entries"):
                await connection.execute(
                    text(f"DELETE FROM {table} WHERE user_id = :owner_id AND finish <> 'nonfoil'"),
                    {"owner_id": world.owner_id},
                )

    # Nonfoil rows only, one per printing: the downgrade restores the key per printing.
    run(keep_only_nonfoil_copies())
    run(postgres_engine.dispose())
    downgraded = _run_alembic("downgrade", _BEFORE_FINISH_REVISION)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        assert run(_unique_keys(postgres_engine)) == {"profile_vault_entries_user_card_printing_uq"}
        assert run(_rows_without_finish(world)) == {
            name: quantities
            for (name, finish), quantities in _ROWS_AFTER.items()
            if finish == "nonfoil"
        }
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr


@pytest.mark.parametrize("mismatch", list(_MISMATCHES))
def test_the_finish_migration_refuses_a_season_floor_the_running_pools_dont_add_up_to(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    mismatch: str,
) -> None:
    # Every later sync is per finish, so a floor no pool finish holds would stay locked for good.
    run = integration_loop.run_until_complete
    cards, running_pool = _MISMATCHES[mismatch]
    world = _downgrade_and_seed(postgres_engine, integration_loop, cards, running_pool)
    before = run(_rows_without_finish(world))

    refused = _run_alembic("upgrade", "head")
    try:
        assert refused.returncode != 0
        assert "1 Vault card holds a season-held count" in refused.stderr
        assert "AID-499" in refused.stderr
        # Nothing changed: still the revision before, with the same rows.
        current = _run_alembic("current").stdout
        assert _BEFORE_FINISH_REVISION in current
        assert _FINISH_REVISION not in current
        assert run(_rows_without_finish(world)) == before
    finally:
        run(_delete_owner_cards(world))
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr


def test_split_season_copies_sync_per_finish_and_a_cancel_releases_every_one(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    cards: _Cards = {"two_finishes": (["nonfoil", "foil"], (2, 3))}
    world = _downgrade_and_seed(postgres_engine, integration_loop, cards, _RUNNING_POOL[:2])

    upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    run(postgres_engine.dispose())
    split = {("two_finishes", "nonfoil"): (2, 1), ("two_finishes", "foil"): (0, 2)}
    assert run(_vault_rows(world)) == split

    async def sync_then_cancel() -> None:
        card_id = world.card_ids["two_finishes"]
        # A pool write's sync of each finish finds the split rows already right.
        async with db_session.get_sessionmaker().begin() as session:
            for finish in (CardFinish.NONFOIL, CardFinish.FOIL):
                await vault_services._sync_profile_vault_floor(
                    session,
                    owner_user_id=world.owner_id,
                    card_printing_id=card_id,
                    finish=finish,
                    timestamp=datetime.now(UTC),
                )
        assert await _vault_rows(world) == split
        async with db_session.get_sessionmaker()() as session:
            await season_services.cancel_upcoming_season(
                session,
                season_id=world.running_id,
                actor_user_id=world.owner_id,
                actor_is_admin=True,
            )

    run(sync_then_cancel())

    # The cancel released every season copy in every finish: no locked copy is left.
    assert run(_vault_rows(world)) == {("two_finishes", "nonfoil"): (2, 0)}
