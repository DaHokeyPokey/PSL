"""PostgreSQL coverage of the Vault finish migration (#577, D-172 to D-174).

The migration gives every Vault row a finish. Season-held copies take their running Season Pool
rows' finishes; the player's own copies take the printing's only finish, else nonfoil. Every
printing keeps its total. The downgrade refuses while any row would lose its finish (D-146).

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import session as db_session
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.seasons.models import SeasonStatus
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


# Each card's finishes, and its Vault row before the migration: (personal, season floor).
_CARDS: dict[str, tuple[list[str], tuple[int, int]]] = {
    "two_finishes": (["nonfoil", "foil"], (2, 3)),
    "foil_only": (["foil"], (1, 0)),
    "etched_only": (["etched"], (1, 1)),
    "no_finishes": ([], (4, 0)),
    "held_in_foil": (["nonfoil", "foil"], (0, 2)),
    # A stored floor its running pools no longer add up to: it stays as it is.
    "drifted_floor": (["nonfoil", "foil"], (1, 3)),
}

# Running Season Pool rows; the ended season's foil copies of two_finishes are the player's own.
_RUNNING_POOL = (
    ("two_finishes", CardFinish.NONFOIL, 1),
    ("two_finishes", CardFinish.FOIL, 2),
    ("etched_only", CardFinish.ETCHED, 1),
    ("held_in_foil", CardFinish.FOIL, 2),
    ("drifted_floor", CardFinish.FOIL, 1),
)

# Each (card, finish) Vault row after the migration: (personal, season floor).
_ROWS_AFTER = {
    ("two_finishes", "nonfoil"): (2, 1),
    ("two_finishes", "foil"): (0, 2),
    ("foil_only", "foil"): (1, 0),
    ("etched_only", "etched"): (1, 1),
    ("no_finishes", "nonfoil"): (4, 0),
    ("held_in_foil", "foil"): (0, 2),
    ("drifted_floor", "nonfoil"): (1, 3),
}


async def _seed_vault_before_finishes() -> SimpleNamespace:
    """A Vault at the revision before finishes, seeded with SQL that names only its columns."""
    owner_id = uuid4()
    set_id = uuid4()
    running_id = uuid4()
    ended_id = uuid4()
    card_ids = {name: uuid4() for name in _CARDS}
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
                    for number, (name, (finishes, _)) in enumerate(_CARDS.items())
                ]
            )
        )
        session.add_all(
            [
                *(
                    SeasonCardPoolEntry(
                        id=uuid4(),
                        season_id=running_id,
                        user_id=owner_id,
                        card_printing_id=card_ids[name],
                        finish=finish,
                        quantity=quantity,
                    )
                    for name, finish, quantity in _RUNNING_POOL
                ),
                SeasonCardPoolEntry(
                    id=uuid4(),
                    season_id=ended_id,
                    user_id=owner_id,
                    card_printing_id=card_ids["two_finishes"],
                    finish=CardFinish.FOIL,
                    quantity=5,
                ),
            ]
        )
        await session.flush()
        for name, (_, (personal, floor)) in _CARDS.items():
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
    return SimpleNamespace(owner_id=owner_id, card_ids=card_ids)


async def _vault_rows(owner_id: UUID, card_names: dict[UUID, str]) -> dict[tuple[str, str], tuple[int, int]]:
    async with db_session.get_sessionmaker()() as session:
        rows = await session.execute(
            text(
                "SELECT card_printing_id, finish::text, personal_quantity, season_floor_quantity "
                "FROM profile_vault_entries WHERE user_id = :owner_id"
            ),
            {"owner_id": owner_id},
        )
        return {
            (card_names[card_id], finish): (personal, floor)
            for card_id, finish, personal, floor in rows.all()
        }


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


def test_the_finish_migration_splits_season_copies_and_keeps_every_printings_total(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    run(postgres_engine.dispose())
    downgraded = _run_alembic("downgrade", _BEFORE_FINISH_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    world = run(_seed_vault_before_finishes())
    card_names = {card_id: name for name, card_id in world.card_ids.items()}

    upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    run(postgres_engine.dispose())

    rows = run(_vault_rows(world.owner_id, card_names))
    assert rows == _ROWS_AFTER
    # No copy is lost or gained: every printing keeps its total (D-146).
    assert _totals(rows) == {
        name: personal + floor for name, (_, (personal, floor)) in _CARDS.items()
    }
    assert run(_unique_keys(postgres_engine)) == {"profile_vault_entries_user_card_finish_uq"}

    # A foil or etched row would lose its finish: the downgrade refuses and changes nothing.
    refused = _run_alembic("downgrade", _BEFORE_FINISH_REVISION)
    try:
        assert refused.returncode != 0
        assert _REFUSAL in refused.stderr
        assert _alembic_head() in _run_alembic("current").stdout
        assert run(_vault_rows(world.owner_id, card_names)) == _ROWS_AFTER
    finally:
        rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr

    async def keep_only_nonfoil_rows() -> None:
        async with postgres_engine.begin() as connection:
            await connection.execute(
                text("DELETE FROM profile_vault_entries WHERE finish <> 'nonfoil'")
            )

    # Nonfoil rows only, one per printing: the downgrade restores the key per printing.
    run(keep_only_nonfoil_rows())
    run(postgres_engine.dispose())
    downgraded = _run_alembic("downgrade", _BEFORE_FINISH_REVISION)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        assert run(_unique_keys(postgres_engine)) == {"profile_vault_entries_user_card_printing_uq"}

        async def rows_without_finish() -> dict[str, tuple[int, int]]:
            async with postgres_engine.connect() as connection:
                result = await connection.execute(
                    text(
                        "SELECT card_printing_id, personal_quantity, season_floor_quantity "
                        "FROM profile_vault_entries WHERE user_id = :owner_id"
                    ),
                    {"owner_id": world.owner_id},
                )
                return {card_names[card_id]: (p, f) for card_id, p, f in result.all()}

        assert run(rows_without_finish()) == {
            name: quantities for (name, finish), quantities in _ROWS_AFTER.items()
            if finish == "nonfoil"
        }
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
