"""PostgreSQL coverage of inserts that race on a unique key (#546, AID-456).

Two requests that make a deck with one name both pass the name check before either commits.
The later insert meets the unique name constraint and gets the name clash error, not a server
error. Two first saves of an empty Vault queue on the owner's row, so the later one sees the
first one's cards and gets the stale-Vault refusal; that row lock still lets a writer holding the
owner's Vault rows finish, so the two never deadlock.

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Coroutine, Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import session as db_session
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.decks import profile_decks
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, SeasonDeck
from app.modules.imports.domain import SourceSection
from app.modules.vault import profile_vault
from app.modules.vault.models import ProfileVaultEntry
from tests.integration.test_postgres import (
    _drop_test_schema,
    _run_alembic,
    _seed_vault_floor_printings,
    _test_schema,
)
from tests.integration.test_postgres_deck_rename import (
    _profile_world,
    _race,
    _season_world,
    _seed,
)

pytestmark = pytest.mark.integration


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


def _hold_the_first(
    monkeypatch: pytest.MonkeyPatch, module: Any, action: str
) -> tuple[asyncio.Event, asyncio.Event]:
    """Pauses the first `action` at its audit event, its rows flushed and its transaction open,
    until the returned release event is set. Returns (reached, release)."""
    reached, release = asyncio.Event(), asyncio.Event()
    write_audit = module.write_audit_event

    async def held(*args: Any, **kwargs: Any) -> Any:
        if kwargs["action"] == action and not reached.is_set():
            reached.set()
            await release.wait()
        return await write_audit(*args, **kwargs)

    monkeypatch.setattr(module, "write_audit_event", held)
    return reached, release


async def _run(call: Callable[..., Awaitable[Any]], **kwargs: Any) -> Any:
    async with db_session.get_sessionmaker()() as db:
        return await call(db, **kwargs)


async def _names(model: type[ProfileDeck] | type[SeasonDeck], owner_id: UUID) -> list[str]:
    async with db_session.get_sessionmaker()() as db:
        rows = await db.scalars(
            select(model.name).where(model.user_id == owner_id).order_by(model.name)
        )
        return list(rows)


def test_two_profile_deck_creates_with_one_name_give_the_later_the_name_clash(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        owner, _ = await _profile_world()
        held = _hold_the_first(monkeypatch, profile_decks, "deck.create")
        create = {"user_id": owner.id, "name": "Burn", "minimum_legal_card_count": 60}

        first, second = await _race(
            _run(profile_decks.create_profile_deck, **create),
            _run(profile_decks.create_profile_deck, **create),
            held,
        )

        assert first.deck.name == "Burn"
        assert isinstance(second, profile_decks.ProfileDeckValidationError)
        assert second.code == "profile_deck_name_exists"
        assert await _names(ProfileDeck, owner.id) == ["Burn"]

    integration_loop.run_until_complete(scenario())


def test_two_profile_deck_imports_with_one_name_give_the_later_the_name_clash(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        owner, _ = await _profile_world()
        (card_id,) = await _seed_vault_floor_printings(db_session.get_sessionmaker(), 1)
        held = _hold_the_first(monkeypatch, profile_decks, "deck.create")
        deck_import = {
            "user_id": owner.id,
            "name": "Burn",
            "minimum_legal_card_count": 60,
            "items": [
                profile_decks.ProfileDeckImportItem(
                    card_printing_id=card_id, quantity=4, section=SourceSection.MAINBOARD
                )
            ],
        }

        first, second = await _race(
            _run(profile_decks.import_profile_deck, **deck_import),
            _run(profile_decks.import_profile_deck, **deck_import),
            held,
        )

        assert (first.deck.name, first.card_count) == ("Burn", 4)
        assert isinstance(second, profile_decks.ProfileDeckValidationError)
        assert second.code == "profile_deck_name_exists"
        assert await _names(ProfileDeck, owner.id) == ["Burn"]

    integration_loop.run_until_complete(scenario())


def test_two_copies_of_one_profile_deck_give_the_later_the_name_clash(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        owner, (burn,) = await _profile_world("Burn")
        held = _hold_the_first(monkeypatch, profile_decks, "deck.copy")
        copy = {"user_id": owner.id, "deck_id": burn.id}

        first, second = await _race(
            _run(profile_decks.copy_profile_deck, **copy),
            _run(profile_decks.copy_profile_deck, **copy),
            held,
        )

        assert first.deck.name == "Burn (Copy)"
        assert isinstance(second, profile_decks.ProfileDeckValidationError)
        assert second.code == "profile_deck_name_exists"
        assert await _names(ProfileDeck, owner.id) == ["Burn", "Burn (Copy)"]

    integration_loop.run_until_complete(scenario())


def test_two_season_deck_creates_with_one_name_give_the_later_the_name_clash(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        owner, season, _ = await _season_world()
        held = _hold_the_first(monkeypatch, deck_services, "deck.create")
        create = {"season_id": season.id, "actor_user_id": owner.id, "name": "Burn"}

        first, second = await _race(
            _run(deck_services.create_season_deck, **create),
            _run(deck_services.create_season_deck, **create),
            held,
        )

        assert first.deck.name == "Burn"
        assert isinstance(second, deck_services.SeasonDeckValidationError)
        assert second.code == "season_deck_name_exists"
        assert await _names(SeasonDeck, owner.id) == ["Burn"]

    integration_loop.run_until_complete(scenario())


def test_two_copies_of_one_season_deck_queue_and_take_the_next_free_names(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A season deck copy takes the owner's intake lock before it reads the deck names, so the
    # later copy waits and names itself after the earlier one's commit.
    async def scenario() -> None:
        owner, season, (burn,) = await _season_world("Burn")
        held = _hold_the_first(monkeypatch, deck_services, "deck.copy")
        copy = {"season_id": season.id, "actor_user_id": owner.id, "deck_id": burn.id}

        first, second = await _race(
            _run(deck_services.copy_season_deck, **copy),
            _run(deck_services.copy_season_deck, **copy),
            held,
        )

        assert (first.deck.name, second.deck.name) == ("Burn (Copy)", "Burn (Copy 2)")

    integration_loop.run_until_complete(scenario())


def test_a_season_deck_copy_racing_a_create_of_its_name_gets_the_name_clash(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        owner, season, (burn,) = await _season_world("Burn")
        held = _hold_the_first(monkeypatch, deck_services, "deck.create")

        first, second = await _race(
            _run(
                deck_services.create_season_deck,
                season_id=season.id,
                actor_user_id=owner.id,
                name="Burn (Copy)",
            ),
            _run(
                deck_services.copy_season_deck,
                season_id=season.id,
                actor_user_id=owner.id,
                deck_id=burn.id,
            ),
            held,
        )

        assert first.deck.name == "Burn (Copy)"
        assert isinstance(second, deck_services.SeasonDeckValidationError)
        assert second.code == "season_deck_name_exists"
        assert await _names(SeasonDeck, owner.id) == ["Burn", "Burn (Copy)"]

    integration_loop.run_until_complete(scenario())


def test_two_exports_of_one_season_deck_give_the_later_the_profile_name_clash(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        owner, season, (burn,) = await _season_world("Burn")
        held = _hold_the_first(monkeypatch, deck_services, "deck.export")
        export = {"season_id": season.id, "actor_user_id": owner.id, "deck_id": burn.id}

        first, second = await _race(
            _run(deck_services.export_season_deck_to_profile, **export),
            _run(deck_services.export_season_deck_to_profile, **export),
            held,
        )

        assert first.deck.name == "Burn"
        # The season routes answer season deck errors; the clash is with a Profile deck name.
        assert isinstance(second, deck_services.SeasonDeckValidationError)
        assert second.code == "profile_deck_name_exists"
        assert await _names(ProfileDeck, owner.id) == ["Burn"]

    integration_loop.run_until_complete(scenario())


def test_two_first_vault_saves_queue_and_the_later_gets_the_stale_refusal(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        owner, _ = await _profile_world()
        (card_id,) = await _seed_vault_floor_printings(db_session.get_sessionmaker(), 1)
        held = _hold_the_first(monkeypatch, profile_vault, "user.profile_vault_save")
        empty_vault = profile_vault.profile_vault_version([])

        def save(quantity: int) -> Coroutine[Any, Any, Any]:
            return _run(
                profile_vault.save_profile_vault,
                user_id=owner.id,
                items=[
                    profile_vault.ProfileVaultSaveItem(
                        card_printing_id=card_id, personal_quantity=quantity
                    )
                ],
                vault_version=empty_vault,
            )

        first, second = await _race(save(2), save(3), held)

        assert [(item.card.id, item.entry.personal_quantity) for item in first.items] == [
            (card_id, 2)
        ]
        assert isinstance(second, profile_vault.ProfileVaultStaleError)
        async with db_session.get_sessionmaker()() as db:
            rows = await db.execute(
                select(
                    ProfileVaultEntry.card_printing_id, ProfileVaultEntry.personal_quantity
                ).where(ProfileVaultEntry.user_id == owner.id)
            )
            assert [tuple(row) for row in rows] == [(card_id, 2)]

    integration_loop.run_until_complete(scenario())


def test_a_vault_save_waiting_on_a_vault_row_does_not_deadlock_with_its_writer(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Weekly Add, finalize and pool edits lock the owner's Vault rows, then insert rows naming the
    # owner (audit, pool and new Vault rows); each insert's foreign key check takes a key-share
    # lock on the owner's user row. The save's user row lock must let that through, or the save,
    # waiting on a Vault row, and the writer, waiting on the user row, deadlock.
    async def scenario() -> None:
        owner, _ = await _profile_world()
        held_card, new_card = await _seed_vault_floor_printings(db_session.get_sessionmaker(), 2)
        await _seed(
            ProfileVaultEntry(
                id=uuid4(),
                user_id=owner.id,
                card_printing_id=held_card,
                personal_quantity=1,
                season_floor_quantity=0,
            )
        )
        reached, release = asyncio.Event(), asyncio.Event()

        async def vault_row_writer() -> str:
            async with db_session.get_sessionmaker()() as db:
                await profile_vault._lock_profile_vault_entries(
                    db, ProfileVaultEntry.user_id == owner.id
                )
                reached.set()
                await release.wait()
                await write_audit_event(
                    db,
                    action="card_pool.update_quantity",
                    outcome=AuditOutcome.SUCCEEDED,
                    actor_user_id=owner.id,
                    resource_type="user",
                    resource_id=owner.id,
                )
                await db.commit()
                return "written"

        first, second = await _race(
            vault_row_writer(),
            _run(
                profile_vault.save_profile_vault,
                user_id=owner.id,
                items=[
                    profile_vault.ProfileVaultSaveItem(
                        card_printing_id=held_card, personal_quantity=2
                    ),
                    profile_vault.ProfileVaultSaveItem(
                        card_printing_id=new_card, personal_quantity=1
                    ),
                ],
            ),
            (reached, release),
        )

        assert first == "written"
        assert not isinstance(second, BaseException), second
        assert [(item.card.id, item.entry.personal_quantity) for item in second.items] == [
            (held_card, 2),
            (new_card, 1),
        ]

    integration_loop.run_until_complete(scenario())
