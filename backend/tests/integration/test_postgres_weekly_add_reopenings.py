"""PostgreSQL coverage of a commissioner reopening and closing a player's Weekly Add week (#871).

Reopening and closing take the player's intake lock, and a save reads the reopening under it. So
a save either finishes before the week closes or finds it closed, and of two commissioners
reopening one week at once, the later finds it open. Migration 0047's downgrade refuses while a
week is reopened.

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Coroutine, Iterator
from datetime import timedelta
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.security import utc_now
from app.db import session as db_session
from app.modules.cards.enums import CardFinish
from app.modules.seasons.models import (
    Notification,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
)
from app.modules.vault import services as vault_services
from app.modules.vault.models import SeasonCardPoolEntry, SeasonWeeklyAddReopening
from tests.integration.test_postgres import (
    _alembic_head,
    _drop_test_schema,
    _run_alembic,
    _test_schema,
)
from tests.integration.test_postgres_deck_rename import _race, _seed, _user
from tests.integration.test_postgres_racing_inserts import (
    _hold_the_first,
    _pool_world,
    _run,
    _weekly_add,
)

pytestmark = pytest.mark.integration

_BEFORE_REOPENINGS = "20261209_0046"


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


async def _locked_world() -> SimpleNamespace:
    """The racing inserts' world a week on, with every player's Pre-Week 1 locked, and a second
    commissioner."""
    world = await _pool_world()
    world.now += timedelta(days=8)
    other = _user()
    await _seed(other)
    await _seed(
        SeasonParticipant(
            season_id=world.season_id,
            user_id=other.id,
            role=SeasonParticipantRole.COMMISSIONER,
            status=SeasonParticipantStatus.ACTIVE,
            joined_at=utc_now(),
        )
    )
    world.other_commissioner_id = other.id
    return world


def _change(world: SimpleNamespace, service: Any, by: UUID) -> Coroutine[Any, Any, Any]:
    """That commissioner reopens or closes the first player's Pre-Week 1."""
    return _run(
        service,
        season_id=world.season_id,
        actor_user_id=by,
        owner_user_id=world.one_id,
        week_number=1,
        now=world.now,
    )


def _reopen(world: SimpleNamespace, by: UUID | None = None) -> Coroutine[Any, Any, Any]:
    return _change(world, vault_services.reopen_weekly_add_week, by or world.commissioner_id)


def _close(world: SimpleNamespace) -> Coroutine[Any, Any, Any]:
    return _change(world, vault_services.close_weekly_add_week, world.commissioner_id)


def _single_add(world: SimpleNamespace) -> Coroutine[Any, Any, Any]:
    return _run(
        vault_services.record_weekly_intake,
        season_id=world.season_id,
        actor_user_id=world.one_id,
        week_number=1,
        card_printing_id=world.card,
        finish=CardFinish.NONFOIL,
        quantity_delta=1,
        now=world.now,
    )


async def _stored(world: SimpleNamespace) -> tuple[int, list[int], list[str]]:
    """The first player's reopened weeks, their pool's copies of the card, and their notices."""
    async with db_session.get_sessionmaker()() as db:
        reopenings = await db.scalars(
            select(SeasonWeeklyAddReopening).where(
                SeasonWeeklyAddReopening.season_id == world.season_id
            )
        )
        copies = await db.scalars(
            select(SeasonCardPoolEntry.quantity).where(
                SeasonCardPoolEntry.season_id == world.season_id,
                SeasonCardPoolEntry.user_id == world.one_id,
            )
        )
        notices = await db.scalars(
            select(Notification.title)
            .where(Notification.user_id == world.one_id)
            .order_by(Notification.created_at)
        )
        return len(reopenings.all()), list(copies), list(notices)


@pytest.mark.parametrize("save", [_weekly_add, _single_add], ids=["weekly add", "single add"])
def test_a_save_that_waited_for_the_week_to_close_is_refused(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    save: Any,
) -> None:
    async def scenario() -> None:
        world = await _locked_world()
        await _reopen(world)
        held = _hold_the_first(monkeypatch, vault_services, "card_pool.weekly_add_close")

        closed, saved = await _race(_close(world), save(world), held)

        assert closed.locked_weeks == (1,)
        assert isinstance(saved, vault_services.CardPoolValidationError)
        assert saved.code == "weekly_intake_window_closed"
        assert await _stored(world) == (0, [], ["Weekly Add reopened", "Weekly Add closed"])

    integration_loop.run_until_complete(scenario())


@pytest.mark.parametrize("save", [_weekly_add, _single_add], ids=["weekly add", "single add"])
def test_a_close_waits_for_a_save_that_came_first_and_keeps_it(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    save: Any,
) -> None:
    async def scenario() -> None:
        world = await _locked_world()
        await _reopen(world)
        held = _hold_the_first(monkeypatch, vault_services, "card_pool.weekly_intake")

        saved, closed = await _race(save(world), _close(world), held)

        assert not isinstance(saved, BaseException), saved
        assert closed.locked_weeks == (1,)
        assert await _stored(world) == (0, [1], ["Weekly Add reopened", "Weekly Add closed"])

    integration_loop.run_until_complete(scenario())


def test_two_commissioners_reopening_one_week_reopen_it_once(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        world = await _locked_world()
        held = _hold_the_first(monkeypatch, vault_services, "card_pool.weekly_add_reopen")

        first, second = await _race(
            _reopen(world), _reopen(world, by=world.other_commissioner_id), held
        )

        assert [row.week_number for row in first.reopenings] == [1]
        assert isinstance(second, vault_services.CardPoolValidationError)
        assert second.code == "weekly_add_already_open"
        assert await _stored(world) == (1, [], ["Weekly Add reopened"])

    integration_loop.run_until_complete(scenario())


def test_two_commissioners_closing_one_week_close_it_once(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        world = await _locked_world()
        await _reopen(world)
        held = _hold_the_first(monkeypatch, vault_services, "card_pool.weekly_add_close")

        first, second = await _race(_close(world), _close(world), held)

        assert first.reopenings == ()
        assert isinstance(second, vault_services.CardPoolValidationError)
        assert second.code == "weekly_add_not_reopened"
        assert await _stored(world) == (0, [], ["Weekly Add reopened", "Weekly Add closed"])

    integration_loop.run_until_complete(scenario())


def test_the_database_keeps_one_reopening_per_player_and_week(
    postgres_engine: AsyncEngine, integration_loop: asyncio.AbstractEventLoop
) -> None:
    run = integration_loop.run_until_complete
    world = run(_locked_world())
    run(_reopen(world))

    # The same week again, and a week that can't be.
    for week_number in (1, 0):
        with pytest.raises(IntegrityError):
            run(
                _seed(
                    SeasonWeeklyAddReopening(
                        id=uuid4(),
                        season_id=world.season_id,
                        user_id=world.one_id,
                        week_number=week_number,
                        reopened_by_user_id=world.commissioner_id,
                    )
                )
            )


async def _has_table(engine: AsyncEngine) -> bool:
    async with engine.connect() as connection:
        found: bool = await connection.scalar(
            text("SELECT to_regclass('season_weekly_add_reopenings') IS NOT NULL")
        )
        return found


async def _notice_types(engine: AsyncEngine, user_id: UUID) -> set[str]:
    """The player's notification types as stored, whatever the app's enum knows."""
    async with engine.connect() as connection:
        rows = await connection.execute(
            text("SELECT type::text FROM notifications WHERE user_id = :user_id"),
            {"user_id": user_id},
        )
        return set(rows.scalars())


def test_the_reopenings_downgrade_refuses_while_a_week_is_reopened_and_deletes_nothing(
    postgres_engine: AsyncEngine, integration_loop: asyncio.AbstractEventLoop
) -> None:
    run = integration_loop.run_until_complete
    world = run(_locked_world())
    run(_reopen(world))
    run(postgres_engine.dispose())

    refused = _run_alembic("downgrade", _BEFORE_REOPENINGS)
    try:
        assert refused.returncode != 0
        assert "Refusing to drop reopened Weekly Add weeks" in refused.stderr
        # Nothing changed: the revision, the reopened week and the player's notice.
        assert _alembic_head() in _run_alembic("current").stdout
        assert run(_stored(world))[0] == 1
        assert run(_notice_types(postgres_engine, world.one_id)) == {"weekly_add_reopened"}
    finally:
        rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr

    # Earlier tests in this module left reopened weeks too; only an empty table lets it through.
    async def close_every_week() -> None:
        async with db_session.get_sessionmaker().begin() as db:
            await db.execute(delete(SeasonWeeklyAddReopening))

    run(close_every_week())
    run(postgres_engine.dispose())
    downgraded = _run_alembic("downgrade", _BEFORE_REOPENINGS)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        assert not run(_has_table(postgres_engine))
        assert run(_notice_types(postgres_engine, world.one_id)) == {"system"}
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert run(_has_table(postgres_engine))
    assert run(_notice_types(postgres_engine, world.one_id)) == {"weekly_add_reopened"}
