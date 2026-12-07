"""PostgreSQL coverage of deck covers (#467, D-147).

The migration adds a nullable cover card link to profile and season decks. Its downgrade drops
them, and refuses while any deck has a chosen cover, so no choice is lost (D-146, AID-417).

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
import subprocess
import sys
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import session as db_session
from app.modules.cards.models import CardPrinting
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeckCard, SeasonDeckCard
from tests.integration.test_postgres import (
    BACKEND_ROOT,
    _alembic_head,
    _drop_test_schema,
    _run_alembic,
    _test_schema,
)
from tests.integration.test_postgres_deck_rename import _profile_world, _season_world, _seed
from tests.test_deck_services import make_card, make_set

pytestmark = pytest.mark.integration

_COVER_REVISION = "20261207_0042"
_BEFORE_COVER_REVISION = "20261205_0041"
_REFUSAL = f"Restore a database backup taken before {_COVER_REVISION}"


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


async def _cover_columns(engine: AsyncEngine) -> dict[str, tuple[str, str | None]]:
    """Each deck table's cover column: whether it is nullable, and its link's delete rule."""
    async with engine.connect() as connection:
        rows = await connection.execute(
            text(
                """
                SELECT columns.table_name, columns.is_nullable, rules.delete_rule
                FROM information_schema.columns AS columns
                LEFT JOIN information_schema.key_column_usage AS usage
                  ON usage.table_schema = columns.table_schema
                 AND usage.table_name = columns.table_name
                 AND usage.column_name = columns.column_name
                LEFT JOIN information_schema.referential_constraints AS rules
                  ON rules.constraint_schema = usage.constraint_schema
                 AND rules.constraint_name = usage.constraint_name
                WHERE columns.table_schema = current_schema()
                  AND columns.column_name = 'cover_card_printing_id'
                """
            )
        )
        return {table: (nullable, rule) for table, nullable, rule in rows.all()}


_COLUMNS_AT_HEAD = {
    "profile_decks": ("YES", "SET NULL"),
    "season_decks": ("YES", "SET NULL"),
}


async def _card() -> CardPrinting:
    set_record = make_set()
    set_record.code = f"c{uuid4().hex[:6]}"
    card = make_card(set_record.id, name="Zap", collector_number="1")
    await _seed(set_record, card)
    return card


async def _set_covers(
    profile: tuple[Any, Any, UUID | None], season: tuple[Any, Any, Any, UUID | None]
) -> None:
    """Sets (or with a None card, clears) a profile deck's and a season deck's cover."""
    owner, deck, card_id = profile
    async with db_session.get_sessionmaker()() as db:
        await deck_services.set_profile_deck_cover(
            db, user_id=owner.id, deck_id=deck.id, cover_card_printing_id=card_id
        )
    season_owner, season_record, season_deck, season_card_id = season
    async with db_session.get_sessionmaker()() as db:
        await deck_services.set_season_deck_cover(
            db,
            season_id=season_record.id,
            actor_user_id=season_owner.id,
            deck_id=season_deck.id,
            cover_card_printing_id=season_card_id,
        )


async def _stored_cover(table: str, deck_id: UUID) -> UUID | None:
    async with db_session.get_sessionmaker()() as db:
        cover: UUID | None = await db.scalar(
            text(f"SELECT cover_card_printing_id FROM {table} WHERE id = :deck_id"),
            {"deck_id": deck_id},
        )
        return cover


def test_the_cover_migration_adds_nullable_links_and_the_downgrade_drops_them(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    assert run(_cover_columns(postgres_engine)) == _COLUMNS_AT_HEAD
    run(postgres_engine.dispose())

    downgraded = _run_alembic("downgrade", _BEFORE_COVER_REVISION)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        assert run(_cover_columns(postgres_engine)) == {}
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert run(_cover_columns(postgres_engine)) == _COLUMNS_AT_HEAD


def test_the_cover_downgrade_refuses_while_any_deck_has_a_chosen_cover(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    card = run(_card())
    owner, [profile_deck] = run(_profile_world("Covered Burn"))
    season_owner, season, [season_deck] = run(_season_world("Covered Izzet"))
    run(
        _seed(
            ProfileDeckCard(id=uuid4(), profile_deck_id=profile_deck.id, card_printing_id=card.id),
            SeasonDeckCard(id=uuid4(), season_deck_id=season_deck.id, card_printing_id=card.id),
        )
    )

    # A profile deck's cover, then a season deck's alone: each blocks the downgrade.
    for profile_cover, season_cover, table, deck_id in (
        (card.id, None, "profile_decks", profile_deck.id),
        (None, card.id, "season_decks", season_deck.id),
    ):
        run(
            _set_covers(
                (owner, profile_deck, profile_cover),
                (season_owner, season, season_deck, season_cover),
            )
        )
        run(postgres_engine.dispose())
        refused = _run_alembic("downgrade", _BEFORE_COVER_REVISION)
        try:
            assert refused.returncode != 0
            assert _REFUSAL in refused.stderr
            # Nothing changed: the revision, the columns and the chosen cover are as they were.
            assert _alembic_head() in _run_alembic("current").stdout
            assert run(_cover_columns(postgres_engine)) == _COLUMNS_AT_HEAD
            assert run(_stored_cover(table, deck_id)) == card.id
        finally:
            rerun = _run_alembic("upgrade", "head")
        assert rerun.returncode == 0, rerun.stderr

    # Use default on both: nothing is chosen, so the downgrade drops the columns.
    run(_set_covers((owner, profile_deck, None), (season_owner, season, season_deck, None)))
    run(postgres_engine.dispose())
    downgraded = _run_alembic("downgrade", _BEFORE_COVER_REVISION)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        assert run(_cover_columns(postgres_engine)) == {}
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr


@pytest.mark.parametrize("table", ["profile_decks", "season_decks"])
def test_the_cover_downgrade_waits_for_a_cover_write_then_refuses(
    table: str,
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # A cover write still open when the downgrade starts. Had the guard run before the downgrade
    # locked both deck tables, it would miss the write and drop the choice once it committed
    # (#467 R2, AID-431). The downgrade must wait for the write, then see it and refuse.
    run = integration_loop.run_until_complete
    card = run(_card())
    deck_id: UUID
    if table == "profile_decks":
        _, [profile_deck] = run(_profile_world("Racing Burn"))
        deck_id = profile_deck.id
        run(_seed(ProfileDeckCard(id=uuid4(), profile_deck_id=deck_id, card_printing_id=card.id)))
    else:
        _, _, [season_deck] = run(_season_world("Racing Izzet"))
        deck_id = season_deck.id
        run(_seed(SeasonDeckCard(id=uuid4(), season_deck_id=deck_id, card_printing_id=card.id)))
    run(postgres_engine.dispose())

    async def migration_waits_for_the_write() -> bool:
        # On any lock the write holds: without the deck tables' locks, the season deck link's drop
        # waits on card_printings, which the write's link check holds.
        async with postgres_engine.connect() as observer:
            waiting = await observer.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() AND wait_event_type = 'Lock'"
                )
            )
            return bool(waiting)

    async def downgrade_during_a_cover_write() -> tuple[int, str]:
        migration: subprocess.Popen[str] | None = None
        async with postgres_engine.connect() as writer:
            async with writer.begin():
                await writer.execute(
                    text(
                        f"UPDATE {table} SET cover_card_printing_id = :card_id WHERE id = :deck_id"
                    ),
                    {"card_id": card.id, "deck_id": deck_id},
                )
                migration = subprocess.Popen(
                    [sys.executable, "-m", "alembic", "downgrade", _BEFORE_COVER_REVISION],
                    cwd=BACKEND_ROOT,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                )
                # Until the downgrade waits for the write, or finishes without waiting.
                for _ in range(600):
                    if migration.poll() is not None or await migration_waits_for_the_write():
                        break
                    await asyncio.sleep(0.05)
                else:
                    migration.kill()
                    pytest.fail("The downgrade neither waited for the cover write nor finished.")
            # The write commits here, while the downgrade waits.
        _, stderr = migration.communicate(timeout=120)
        return migration.returncode, stderr

    try:
        returncode, stderr = run(downgrade_during_a_cover_write())
        assert returncode != 0
        assert _REFUSAL in stderr
        assert _alembic_head() in _run_alembic("current").stdout
        assert run(_cover_columns(postgres_engine)) == _COLUMNS_AT_HEAD
        assert run(_stored_cover(table, deck_id)) == card.id
    finally:
        rerun = _run_alembic("upgrade", "head")
        run(postgres_engine.dispose())

        async def clear_the_cover() -> None:
            # So no later downgrade in this schema meets this deck's cover.
            async with postgres_engine.begin() as connection:
                await connection.execute(
                    text(f"UPDATE {table} SET cover_card_printing_id = NULL WHERE id = :deck_id"),
                    {"deck_id": deck_id},
                )

        run(clear_the_cover())
    assert rerun.returncode == 0, rerun.stderr
