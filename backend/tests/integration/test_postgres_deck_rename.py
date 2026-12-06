"""PostgreSQL coverage of deck renames that race (#466, AID-414).

A rename locks its deck row before it reads the old name, so two renames of one deck queue and
their audit events chain in commit order. Two renames to one name meet the unique name
constraint: the later one gets the name clash error, not a server error.

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Coroutine, Iterator
from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import session as db_session
from app.modules.audit.models import AuditLog
from app.modules.decks import profile_decks
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, SeasonDeck
from app.modules.seasons.models import (
    Season,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
)
from app.modules.users.models import User, UserStatus
from tests.integration.test_postgres import _drop_test_schema, _run_alembic, _test_schema
from tests.support.season_api_fixtures import _season_deck

pytestmark = pytest.mark.integration

_HOLD_TIMEOUT = 30.0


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


def _user() -> User:
    user_id = uuid4()
    return User(
        id=user_id,
        email=f"deck-rename-{user_id}@example.test",
        username=f"rename_{user_id.hex[:20]}",
        password_hash="integration-only",
        status=UserStatus.ACTIVE,
    )


async def _seed(*rows: Any) -> None:
    async with db_session.get_sessionmaker()() as db:
        for row in rows:
            db.add(row)
            await db.flush()
        await db.commit()


async def _profile_world(*names: str) -> tuple[User, list[ProfileDeck]]:
    owner = _user()
    decks = [
        ProfileDeck(
            id=uuid4(),
            user_id=owner.id,
            name=name,
            minimum_legal_card_count=60,
            sort_order=position,
        )
        for position, name in enumerate(names)
    ]
    await _seed(owner, *decks)
    return owner, decks


async def _season_world(*names: str) -> tuple[User, Season, list[SeasonDeck]]:
    owner = _user()
    season = Season(
        id=uuid4(),
        name=f"Deck Rename {uuid4().hex[:12]}",
        status=SeasonStatus.ACTIVE,
        created_by_user_id=owner.id,
        season_start_date=date(2026, 6, 13),
        season_end_date=date(2026, 7, 4),
        playoff_start_date=date(2026, 7, 11),
        playoff_end_date=date(2026, 7, 18),
        participant_limit=8,
    )
    seat = SeasonParticipant(
        id=uuid4(),
        season_id=season.id,
        user_id=owner.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_at=datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
    )
    decks = [
        _season_deck(season_id=season.id, user_id=owner.id, name=name, sort_order=position)
        for position, name in enumerate(names)
    ]
    await _seed(owner, season, seat, *decks)
    return owner, season, decks


def _hold_the_first_rename(
    monkeypatch: pytest.MonkeyPatch, module: Any
) -> tuple[asyncio.Event, asyncio.Event]:
    """Pauses the first rename at its audit event, its new name flushed and its locks held, until
    the returned release event is set. Returns (reached, release)."""
    reached, release = asyncio.Event(), asyncio.Event()
    write_audit = module.write_audit_event

    async def held(*args: Any, **kwargs: Any) -> Any:
        if kwargs["action"].endswith(".rename") and not reached.is_set():
            reached.set()
            await release.wait()
        return await write_audit(*args, **kwargs)

    monkeypatch.setattr(module, "write_audit_event", held)
    return reached, release


async def _waiting_on_a_lock_or_done(task: asyncio.Task[Any]) -> None:
    async with db_session.get_sessionmaker()() as observer:
        for _ in range(200):
            if task.done():
                return
            waiting = await observer.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() AND wait_event_type = 'Lock'"
                )
            )
            # A new transaction is needed for a fresh view of pg_stat_activity.
            await observer.rollback()
            if waiting:
                return
            await asyncio.sleep(0.05)
    pytest.fail("The second rename neither waited on a lock nor finished.")


async def _race(
    first: Coroutine[Any, Any, Any],
    second: Coroutine[Any, Any, Any],
    held: tuple[asyncio.Event, asyncio.Event],
) -> tuple[Any, Any]:
    """Runs `first` until it holds its locks, starts `second`, and lets `first` commit once
    `second` waits on them. Returns each outcome: its value, or the error that refused it."""
    reached, release = held
    tasks = [asyncio.create_task(first)]
    try:
        await asyncio.wait_for(reached.wait(), timeout=_HOLD_TIMEOUT)
        tasks.append(asyncio.create_task(second))
        await _waiting_on_a_lock_or_done(tasks[1])
    except BaseException:
        release.set()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if len(tasks) == 1:
            second.close()
        raise
    release.set()
    first_outcome, second_outcome = await asyncio.gather(*tasks, return_exceptions=True)
    return first_outcome, second_outcome


async def _rename_profile_deck(owner: User, deck: ProfileDeck, name: str) -> Any:
    async with db_session.get_sessionmaker()() as db:
        return await profile_decks.rename_profile_deck(
            db, user_id=owner.id, deck_id=deck.id, name=name
        )


async def _rename_season_deck(owner: User, season: Season, deck: SeasonDeck, name: str) -> Any:
    async with db_session.get_sessionmaker()() as db:
        return await deck_services.rename_season_deck(
            db, season_id=season.id, actor_user_id=owner.id, deck_id=deck.id, name=name
        )


async def _rename_audits(deck_ids: list[UUID]) -> list[tuple[UUID | None, object, object]]:
    async with db_session.get_sessionmaker()() as db:
        rows = await db.execute(
            select(AuditLog)
            .where(AuditLog.resource_id.in_(deck_ids), AuditLog.action.like("%.rename"))
            .order_by(AuditLog.created_at)
        )
        return [
            (audit.resource_id, audit.metadata_json["old_name"], audit.metadata_json["new_name"])
            for audit in rows.scalars().all()
        ]


async def _names(model: type[ProfileDeck] | type[SeasonDeck], deck_ids: list[UUID]) -> list[str]:
    async with db_session.get_sessionmaker()() as db:
        rows = await db.execute(select(model.name).where(model.id.in_(deck_ids)).order_by(model.name))
        return list(rows.scalars().all())


def test_two_renames_of_one_profile_deck_queue_and_audit_in_commit_order(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        owner, (deck,) = await _profile_world("Alpha")
        held = _hold_the_first_rename(monkeypatch, profile_decks)

        first, second = await _race(
            _rename_profile_deck(owner, deck, "Bravo"),
            _rename_profile_deck(owner, deck, "Charlie"),
            held,
        )

        assert (first.deck.name, second.deck.name) == ("Bravo", "Charlie")
        # The second rename waited for the first, so it renamed Bravo, not Alpha.
        assert sorted(await _rename_audits([deck.id]), key=lambda row: str(row[1])) == [
            (deck.id, "Alpha", "Bravo"),
            (deck.id, "Bravo", "Charlie"),
        ]
        assert await _names(ProfileDeck, [deck.id]) == ["Charlie"]

    integration_loop.run_until_complete(scenario())


def test_two_renames_of_one_season_deck_queue_and_audit_in_commit_order(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        owner, season, (deck,) = await _season_world("Alpha")
        held = _hold_the_first_rename(monkeypatch, deck_services)

        first, second = await _race(
            _rename_season_deck(owner, season, deck, "Bravo"),
            _rename_season_deck(owner, season, deck, "Charlie"),
            held,
        )

        assert (first.deck.name, second.deck.name) == ("Bravo", "Charlie")
        assert sorted(await _rename_audits([deck.id]), key=lambda row: str(row[1])) == [
            (deck.id, "Alpha", "Bravo"),
            (deck.id, "Bravo", "Charlie"),
        ]
        assert await _names(SeasonDeck, [deck.id]) == ["Charlie"]

    integration_loop.run_until_complete(scenario())


def test_a_profile_rename_racing_another_to_one_name_gets_the_name_clash(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        owner, (burn, angels) = await _profile_world("Burn", "Angels")
        held = _hold_the_first_rename(monkeypatch, profile_decks)

        first, second = await _race(
            _rename_profile_deck(owner, burn, "Control"),
            _rename_profile_deck(owner, angels, "Control"),
            held,
        )

        assert first.deck.name == "Control"
        assert isinstance(second, profile_decks.ProfileDeckValidationError)
        assert second.code == "profile_deck_name_exists"
        assert await _names(ProfileDeck, [burn.id, angels.id]) == ["Angels", "Control"]
        assert await _rename_audits([burn.id, angels.id]) == [(burn.id, "Burn", "Control")]

    integration_loop.run_until_complete(scenario())


def test_a_season_rename_racing_another_to_one_name_gets_the_name_clash(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        owner, season, (burn, angels) = await _season_world("Burn", "Angels")
        held = _hold_the_first_rename(monkeypatch, deck_services)

        first, second = await _race(
            _rename_season_deck(owner, season, burn, "Control"),
            _rename_season_deck(owner, season, angels, "Control"),
            held,
        )

        assert first.deck.name == "Control"
        assert isinstance(second, deck_services.SeasonDeckValidationError)
        assert second.code == "season_deck_name_exists"
        assert await _names(SeasonDeck, [burn.id, angels.id]) == ["Angels", "Control"]
        assert await _rename_audits([burn.id, angels.id]) == [(burn.id, "Burn", "Control")]

    integration_loop.run_until_complete(scenario())
