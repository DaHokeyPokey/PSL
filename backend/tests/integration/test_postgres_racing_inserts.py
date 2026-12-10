"""PostgreSQL coverage of inserts that race on a unique key (#546, AID-456) and other racing
writes (#598).

Two requests that make a deck with one name both pass the name check before either commits.
The later insert meets the unique name constraint and gets the name clash error, not a server
error; two username changes to one free name do the same. Two first saves of an empty Vault
queue on the owner's row, so the later one sees the first one's cards and gets the stale-Vault
refusal; that row lock, and the Vault import's, still lets a writer holding the owner's Vault rows
finish, so the two never deadlock. A season deck save racing the deck's delete waits on the
delete's locks, then finds no deck; a result entry naming the deck queues with the delete, or a
rename, on the season row, so it either finds no deck or keeps the name once the delete clears
its link, and a rename and an entry both save.

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Coroutine, Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import Settings
from app.db import session as db_session
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.decks import profile_decks
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, SeasonDeck
from app.modules.imports.domain import SourceSection
from app.modules.profile import services as profile_services
from app.modules.seasons import results as result_services
from app.modules.seasons.models import SeasonResultSubmission
from app.modules.users.models import User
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
    _user,
)
from tests.integration.test_postgres_results import (
    DURING_WEEK_ONE,
    _ann_wins,
    _player,
    _with_decks,
)
from tests.integration.test_postgres_results import _seed as _seed_results_world
from tests.integration.test_postgres_results import _world as _results_world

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


def test_a_season_deck_save_racing_its_delete_gets_the_not_found_refusal(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The delete holds the owner's intake lock and the deck row; the save, in another tab, waits
    # on them and then finds no deck, not a database error (#598).
    async def scenario() -> None:
        owner, season, (burn,) = await _season_world("Burn")
        held = _hold_the_first(monkeypatch, deck_services, "deck.delete")
        deck = {"season_id": season.id, "actor_user_id": owner.id, "deck_id": burn.id}

        first, second = await _race(
            _run(deck_services.delete_season_deck, **deck),
            _run(deck_services.save_season_deck_cards, cards=[], **deck),
            held,
        )

        assert first is None
        assert isinstance(second, deck_services.SeasonDeckNotFoundError)
        assert second.code == "season_deck_not_found"
        assert await _names(SeasonDeck, owner.id) == []

    integration_loop.run_until_complete(scenario())


@pytest.mark.parametrize("first", ["delete", "entry"])
def test_a_result_entry_racing_its_decks_delete_never_fails(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    # The entry holds the season FOR UPDATE and takes a key-share lock on its deck; the delete
    # takes the season's key-share lock first, so the two queue there and never deadlock (#598).
    # An entry after the delete gets season_deck_not_found; a delete after the entry clears its
    # deck link and keeps the name it stored, as for any deleted deck (#511).
    async def scenario() -> None:
        world = _results_world()
        await _seed_results_world(world, *_with_decks(world))
        deck = world.ann_deck
        delete = _run(
            deck_services.delete_season_deck,
            season_id=world.season.id,
            actor_user_id=world.ann.id,
            deck_id=deck.id,
        )
        entry = _run(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            season_deck_id=deck.id,
            now=DURING_WEEK_ONE,
        )

        if first == "delete":
            held = _hold_the_first(monkeypatch, deck_services, "deck.delete")
            deleted, entered = await _race(delete, entry, held)
            assert isinstance(entered, result_services.ResultValidationError), entered
            assert entered.code == "season_deck_not_found"
        else:
            held = _hold_the_first(monkeypatch, result_services, "match.result_submit")
            entered, deleted = await _race(entry, delete, held)
            assert not isinstance(entered, BaseException), entered
        assert deleted is None
        assert await _names(SeasonDeck, world.ann.id) == []
        async with db_session.get_sessionmaker()() as db:
            links = await db.execute(
                select(
                    SeasonResultSubmission.season_deck_id, SeasonResultSubmission.season_deck_name
                ).where(SeasonResultSubmission.match_id == world.matches[0].id)
            )
            assert [tuple(link) for link in links] == (
                [] if first == "delete" else [(None, "Ann Red")]
            )

    integration_loop.run_until_complete(scenario())


@pytest.mark.parametrize("first", ["rename", "entry"])
def test_a_result_entry_racing_its_decks_rename_never_fails(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    # A name change holds the deck FOR UPDATE; the entry holds the season FOR UPDATE and needs a
    # key-share lock on the deck it names. The rename takes the season's key-share lock first, so
    # the two queue there and both save (#598). The entry stores the name the deck had then.
    async def scenario() -> None:
        world = _results_world()
        await _seed_results_world(world, *_with_decks(world))
        deck = world.ann_deck
        rename = _run(
            deck_services.rename_season_deck,
            season_id=world.season.id,
            actor_user_id=world.ann.id,
            deck_id=deck.id,
            name="Ann Renamed",
        )
        entry = _run(
            result_services.submit_match_result,
            **_player(world, world.ann),
            score=_ann_wins(world),
            season_deck_id=deck.id,
            now=DURING_WEEK_ONE,
        )

        if first == "rename":
            held = _hold_the_first(monkeypatch, deck_services, "season_deck.rename")
            renamed, entered = await _race(rename, entry, held)
        else:
            held = _hold_the_first(monkeypatch, result_services, "match.result_submit")
            entered, renamed = await _race(entry, rename, held)
        assert not isinstance(renamed, BaseException), renamed
        assert not isinstance(entered, BaseException), entered
        assert renamed.deck.name == "Ann Renamed"
        async with db_session.get_sessionmaker()() as db:
            links = await db.execute(
                select(
                    SeasonResultSubmission.season_deck_id, SeasonResultSubmission.season_deck_name
                ).where(SeasonResultSubmission.match_id == world.matches[0].id)
            )
            assert [tuple(link) for link in links] == [
                (deck.id, "Ann Renamed" if first == "rename" else "Ann Red")
            ]

    integration_loop.run_until_complete(scenario())


def test_two_username_changes_to_one_free_name_give_the_later_the_unavailable_refusal(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        first_user, second_user = _user(), _user()
        await _seed(first_user, second_user)
        held = _hold_the_first(monkeypatch, profile_services, "user.profile_update")
        name = f"Racer{uuid4().hex[:10]}"

        def change(user: User) -> Coroutine[Any, Any, Any]:
            return _run(
                profile_services.update_profile,
                user_id=user.id,
                settings=Settings(),
                username=name,
                update_username=True,
            )

        first, second = await _race(change(first_user), change(second_user), held)

        assert first.user.username == name
        # The name check's own refusal: the later change meets the unique index instead.
        assert isinstance(second, profile_services.ProfileValidationError)
        assert (second.code, second.message) == (
            "username_unavailable",
            "Username is not available.",
        )
        async with db_session.get_sessionmaker()() as db:
            holders = await db.scalars(
                select(User.id).where(func.lower(User.username) == name.lower())
            )
            assert list(holders) == [first_user.id]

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


@pytest.mark.parametrize("write", ["save", "import"])
def test_a_vault_write_waiting_on_a_vault_row_does_not_deadlock_with_its_writer(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    write: str,
) -> None:
    # Weekly Add, finalize and pool edits lock the owner's Vault rows, then insert rows naming the
    # owner (audit, pool and new Vault rows); each insert's foreign key check takes a key-share
    # lock on the owner's user row. The save's and the import's user row lock must let that
    # through, or the write, waiting on a Vault row, and the writer, waiting on the user row,
    # deadlock (#546, #598).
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
        loaded = await _run(profile_vault.get_profile_vault, user_id=owner.id)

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

        # Either way the held card ends at 2 personal copies and the new card at 1.
        vault_write = (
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
                vault_version=loaded.version,
            )
            if write == "save"
            else _run(
                profile_vault.import_profile_vault,
                user_id=owner.id,
                items=[
                    profile_vault.ProfileVaultImportItem(card_printing_id=held_card, quantity=1),
                    profile_vault.ProfileVaultImportItem(card_printing_id=new_card, quantity=1),
                ],
            )
        )

        first, second = await _race(vault_row_writer(), vault_write, (reached, release))

        assert first == "written"
        assert not isinstance(second, BaseException), second
        assert [(item.card.id, item.entry.personal_quantity) for item in second.items] == [
            (held_card, 2),
            (new_card, 1),
        ]

    integration_loop.run_until_complete(scenario())
