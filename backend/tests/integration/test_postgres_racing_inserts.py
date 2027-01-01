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
its link, and a rename and an entry both save. A season deck write and the season's archive queue
on the season row too: a write after the archive gets season_archived and changes nothing, and an
archive after a write waits for it (#914).

A Vault write and a pool write (or two pool writes in two seasons, or a season end) that add
the same new Vault row never fail with a server error (#639): the pool write and the season end
put their copies on the row that is there, and the Vault save or import that comes second gets
the stale-Vault refusal.

Two Accepts of one invite in a full season queue on the season row, and the later one finds the
earlier one's capacity notices, so each commissioner is told once (#843).

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Coroutine, Iterator
from datetime import date, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import Settings
from app.core.security import utc_now
from app.db import session as db_session
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting
from app.modules.decks import profile_decks
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, SeasonDeck, SeasonDeckCard
from app.modules.imports.domain import SourceSection
from app.modules.profile import services as profile_services
from app.modules.seasons import lifecycle as season_lifecycle
from app.modules.seasons import membership as season_membership
from app.modules.seasons import results as result_services
from app.modules.seasons.models import (
    Notification,
    NotificationType,
    Season,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonResultSubmission,
    SeasonStatus,
)
from app.modules.seasons.shared import SeasonInviteCapacityError, season_invite_token_hash
from app.modules.users.models import User
from app.modules.vault import profile_vault
from app.modules.vault import services as vault_services
from app.modules.vault.models import ProfileVaultEntry, SeasonCardPoolEntry
from tests.integration.test_postgres import (
    _drop_test_schema,
    _run_alembic,
    _seed_sandbox_week,
    _seed_season_end_vault,
    _seed_vault_floor_printings,
    _test_schema,
    _vault_quantities,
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
from tests.support.season_api_fixtures import _season_deck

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


def _hold_before(
    monkeypatch: pytest.MonkeyPatch, module: Any, name: str
) -> tuple[asyncio.Event, asyncio.Event]:
    """Pauses the first call of `module.<name>`, its transaction open, until the returned release
    event is set. Returns (reached, release)."""
    reached, release = asyncio.Event(), asyncio.Event()
    call = getattr(module, name)

    async def held(*args: Any, **kwargs: Any) -> Any:
        if not reached.is_set():
            reached.set()
            await release.wait()
        return await call(*args, **kwargs)

    monkeypatch.setattr(module, name, held)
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


# Each season deck write the archive freezes (#914), with the action of its success audit row.
# The scenario adds the save's card and the reorder's decks, so each one changes data.
_ARCHIVE_RACING_DECK_WRITES: dict[
    str, tuple[str, Callable[..., Awaitable[Any]], dict[str, Any]]
] = {
    "create": ("deck.create", deck_services.create_season_deck, {"name": "Sligh"}),
    "save": ("deck.save", deck_services.save_season_deck_cards, {}),
    "copy": ("deck.copy", deck_services.copy_season_deck, {}),
    "reorder": ("deck.reorder", deck_services.reorder_season_decks, {}),
    "rename": ("season_deck.rename", deck_services.rename_season_deck, {"name": "Sligh"}),
}


async def _season_deck_rows(owner_id: UUID) -> list[tuple[str, int]]:
    """The owner's season decks in their order, each with its card count."""
    async with db_session.get_sessionmaker()() as db:
        rows = await db.execute(
            select(SeasonDeck.name, func.count(SeasonDeckCard.id))
            .outerjoin(SeasonDeckCard, SeasonDeckCard.season_deck_id == SeasonDeck.id)
            .where(SeasonDeck.user_id == owner_id)
            .group_by(SeasonDeck.id)
            .order_by(SeasonDeck.sort_order, SeasonDeck.name)
        )
        return [(name, count) for name, count in rows.all()]


async def _deck_successes(owner_id: UUID) -> list[str]:
    actions = [action for action, _, _ in _ARCHIVE_RACING_DECK_WRITES.values()]
    async with db_session.get_sessionmaker()() as db:
        rows = await db.scalars(
            select(AuditLog.action).where(
                AuditLog.actor_user_id == owner_id,
                AuditLog.action.in_(actions),
                AuditLog.outcome == AuditOutcome.SUCCEEDED,
            )
        )
        return list(rows)


@pytest.mark.parametrize("first", ["archive", "write"])
@pytest.mark.parametrize("write", list(_ARCHIVE_RACING_DECK_WRITES))
def test_a_season_deck_write_racing_the_seasons_archive_queues_on_the_season_row(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
    write: str,
) -> None:
    # The archive holds the season FOR UPDATE; a deck write reads its status FOR KEY SHARE. A write
    # after the archive waits, then sees the season archived and changes nothing; an archive
    # after the write waits for it to commit (#914).
    async def scenario() -> None:
        world = await _seed_season_end_vault(db_session.get_sessionmaker())
        burn = _season_deck(season_id=world.season_id, user_id=world.one_id, name="Burn")
        zoo = _season_deck(
            season_id=world.season_id, user_id=world.one_id, name="Zoo", sort_order=1
        )
        await _seed(burn, zoo)
        action, call, extra = _ARCHIVE_RACING_DECK_WRITES[write]
        ids: dict[str, Any] = {"season_id": world.season_id, "actor_user_id": world.one_id}
        if write == "reorder":
            ids["deck_ids"] = [zoo.id, burn.id]
        elif write != "create":
            ids["deck_id"] = burn.id
        if write == "save":
            # A card from the owner's pool, into the empty deck, saved on the version it was opened
            # at: without one, only a repeat of the saved cards passes the stale check (#810).
            ids["cards"] = [
                profile_decks.ProfileDeckSaveCard(
                    selected_card_id=None, card_printing_id=world.season_only
                )
            ]
            ids["version"] = profile_decks.deck_cards_version({})
        before = await _season_deck_rows(world.one_id)
        archive = _run(
            season_lifecycle.archive_season,
            season_id=world.season_id,
            actor_user_id=world.commissioner_id,
            actor_is_admin=False,
        )
        deck_write = _run(call, **ids, **extra)

        if first == "archive":
            held = _hold_the_first(monkeypatch, season_lifecycle, "season.archive")
            archived, refused = await _race(archive, deck_write, held)

            assert isinstance(refused, deck_services.SeasonDeckValidationError), refused
            assert refused.code == "season_archived"
            assert await _season_deck_rows(world.one_id) == before
            assert await _deck_successes(world.one_id) == []
        else:
            held = _hold_the_first(monkeypatch, deck_services, action)
            written, archived = await _race(deck_write, archive, held)

            assert not isinstance(written, BaseException), written
            assert await _deck_successes(world.one_id) == [action]
            assert await _season_deck_rows(world.one_id) != before
        assert not isinstance(archived, BaseException), archived
        assert archived.season.status is SeasonStatus.ARCHIVED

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


async def _pool_world() -> SimpleNamespace:
    """The sandbox week's season, with two cards of its set in nobody's Vault: `card`, which
    both writers add, and `other`, which only the Vault write adds."""
    sessionmaker = db_session.get_sessionmaker()
    world = await _seed_sandbox_week(sessionmaker)
    world.card, world.other = await _seed_vault_floor_printings(sessionmaker, 2)
    async with sessionmaker.begin() as session:
        world.set_id = await session.scalar(
            select(CardPrinting.set_id).where(CardPrinting.id == world.card)
        )
        await session.execute(
            update(Season).where(Season.id == world.season_id).values(selected_set_id=world.set_id)
        )
    return world


async def _second_running_season(world: SimpleNamespace) -> UUID:
    """Another running season, in the same set, for the world's commissioner and first player."""
    season_id = uuid4()
    async with db_session.get_sessionmaker().begin() as session:
        session.add(
            Season(
                id=season_id,
                name=f"Integration Season {season_id.hex[:12]}",
                status=SeasonStatus.ACTIVE,
                created_by_user_id=world.commissioner_id,
                participant_limit=8,
                selected_set_id=world.set_id,
            )
        )
        await session.flush()
        for user_id, role in (
            (world.commissioner_id, SeasonParticipantRole.COMMISSIONER),
            (world.one_id, SeasonParticipantRole.MEMBER),
        ):
            session.add(
                SeasonParticipant(
                    season_id=season_id,
                    user_id=user_id,
                    role=role,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=world.now,
                )
            )
    return season_id


def _weekly_add(world: SimpleNamespace) -> Coroutine[Any, Any, Any]:
    """The first player's Weekly Add of 1 copy of the card."""
    return _run(
        vault_services.upsert_weekly_submission,
        season_id=world.season_id,
        actor_user_id=world.one_id,
        week_number=1,
        items=[{"card_printing_id": world.card, "finish": CardFinish.NONFOIL, "quantity": 1}],
        version=vault_services.weekly_submission_version({}),
        now=world.now,
    )


def _pool_edit(world: SimpleNamespace, season_id: UUID) -> Coroutine[Any, Any, Any]:
    """The commissioner's edit giving the first player 2 copies of the card in the season, where
    they hold none."""
    return _run(
        vault_services.update_card_pool_entry,
        season_id=season_id,
        actor_user_id=world.commissioner_id,
        owner_user_id=world.one_id,
        card_printing_id=world.card,
        finish=CardFinish.NONFOIL,
        quantity=2,
        expected_quantity=0,
    )


def _vault_write(
    write: str, world: SimpleNamespace, vault_version: str
) -> Coroutine[Any, Any, Any]:
    """The first player's Vault save or import of 3 copies of the card and 1 of the other card,
    the card first, so the save reads the other card after adding the card's row."""
    if write == "save":
        return _run(
            profile_vault.save_profile_vault,
            user_id=world.one_id,
            items=[
                profile_vault.ProfileVaultSaveItem(
                    card_printing_id=world.card, personal_quantity=3
                ),
                profile_vault.ProfileVaultSaveItem(
                    card_printing_id=world.other, personal_quantity=1
                ),
            ],
            vault_version=vault_version,
        )
    return _run(
        profile_vault.import_profile_vault,
        user_id=world.one_id,
        items=[
            profile_vault.ProfileVaultImportItem(card_printing_id=world.card, quantity=3),
            profile_vault.ProfileVaultImportItem(card_printing_id=world.other, quantity=1),
        ],
    )


@pytest.mark.parametrize("first", ["pool write", "vault write"])
@pytest.mark.parametrize(
    ("pool_write", "vault_write", "pool_copies"),
    [("weekly add", "save", 1), ("pool edit", "import", 2)],
)
def test_a_vault_write_and_a_pool_write_adding_one_new_card_never_fail_with_a_server_error(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
    pool_write: str,
    vault_write: str,
    pool_copies: int,
) -> None:
    # Neither write sees the other's new Vault row for the card, so both insert one (#639). The
    # pool write always saves and sets the floor on the row that is there; the Vault write saves,
    # or gets the stale refusal when the pool write's row came first.
    async def scenario() -> None:
        world = await _pool_world()
        loaded = await _run(profile_vault.get_profile_vault, user_id=world.one_id)
        pool = (
            _weekly_add(world) if pool_write == "weekly add" else _pool_edit(world, world.season_id)
        )
        vault = _vault_write(vault_write, world, loaded.version)

        if first == "pool write":
            # Held after its audit event, so its Vault row is flushed.
            held = _hold_before(monkeypatch, vault_services, "_fit_owner_season_decks_to_pool")
            pool_outcome, vault_outcome = await _race(pool, vault, held)
        else:
            held = _hold_the_first(monkeypatch, profile_vault, f"user.profile_vault_{vault_write}")
            vault_outcome, pool_outcome = await _race(vault, pool, held)

        assert not isinstance(pool_outcome, BaseException), pool_outcome
        if first == "pool write":
            assert isinstance(vault_outcome, profile_vault.ProfileVaultStaleError), vault_outcome
            expected = {world.card: (0, pool_copies)}
        else:
            assert not isinstance(vault_outcome, BaseException), vault_outcome
            expected = {world.card: (3, pool_copies), world.other: (1, 0)}
        assert await _vault_quantities(db_session.get_sessionmaker(), world.one_id) == expected

    integration_loop.run_until_complete(scenario())


def test_two_pool_writes_adding_one_new_card_in_two_running_seasons_both_save_its_floor(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The intake lock is per season, so neither waits for the other before its Vault row (#639).
    async def scenario() -> None:
        world = await _pool_world()
        second_season_id = await _second_running_season(world)
        held = _hold_before(monkeypatch, vault_services, "_fit_owner_season_decks_to_pool")

        first, second = await _race(_weekly_add(world), _pool_edit(world, second_season_id), held)

        assert not isinstance(first, BaseException), first
        assert not isinstance(second, BaseException), second
        # The later write counts the earlier one's season copy too: 1 + 2.
        assert await _vault_quantities(db_session.get_sessionmaker(), world.one_id) == {
            world.card: (0, 3)
        }

    integration_loop.run_until_complete(scenario())


def test_a_season_end_adding_a_card_a_vault_save_just_added_puts_its_copies_on_that_row(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Finalize and archive move an ended season's pool copies into its players' Vaults (#639).
    async def scenario() -> None:
        world = await _pool_world()
        await _seed(
            SeasonCardPoolEntry(
                id=uuid4(),
                season_id=world.season_id,
                user_id=world.one_id,
                card_printing_id=world.card,
                finish=CardFinish.NONFOIL,
                quantity=2,
            )
        )
        loaded = await _run(profile_vault.get_profile_vault, user_id=world.one_id)
        held = _hold_the_first(monkeypatch, profile_vault, "user.profile_vault_save")

        async def end_the_season() -> str:
            async with db_session.get_sessionmaker()() as db:
                await db.execute(
                    update(Season)
                    .where(Season.id == world.season_id)
                    .values(status=SeasonStatus.COMPLETED)
                )
                await vault_services.move_ended_season_cards_to_profile_vaults(
                    db, season_id=world.season_id, timestamp=utc_now()
                )
                await db.commit()
                return "ended"

        save, season_end = await _race(
            _vault_write("save", world, loaded.version), end_the_season(), held
        )

        assert not isinstance(save, BaseException), save
        assert season_end == "ended"
        # The save's 3 personal copies and the season's 2, on one row.
        assert await _vault_quantities(db_session.get_sessionmaker(), world.one_id) == {
            world.card: (5, 0),
            world.other: (1, 0),
        }

    integration_loop.run_until_complete(scenario())


async def _full_season_invite_world() -> SimpleNamespace:
    """A season held full by one member, two active commissioners, and a pending invite (#843)."""
    commissioner, co_commissioner, member, invitee = _user(), _user(), _user(), _user()
    season = Season(
        id=uuid4(),
        name=f"Full Season {uuid4().hex[:12]}",
        status=SeasonStatus.SCHEDULED,
        created_by_user_id=commissioner.id,
        season_start_date=date(2099, 6, 6),
        season_end_date=date(2099, 8, 29),
        playoff_start_date=date(2099, 9, 5),
        playoff_end_date=date(2099, 9, 12),
        participant_limit=1,
        include_commissioner_as_member=False,
    )
    seats = [
        SeasonParticipant(
            id=uuid4(),
            season_id=season.id,
            user_id=user.id,
            role=role,
            status=SeasonParticipantStatus.ACTIVE,
        )
        for user, role in (
            (commissioner, SeasonParticipantRole.COMMISSIONER),
            (co_commissioner, SeasonParticipantRole.COMMISSIONER),
            (member, SeasonParticipantRole.MEMBER),
        )
    ]
    raw_token = f"capacity-{uuid4().hex}"
    invite = SeasonInvite(
        id=uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash=season_invite_token_hash(raw_token),
        status=SeasonInviteStatus.PENDING,
        expires_at=utc_now() + timedelta(days=7),
        sent_at=utc_now(),
    )
    await _seed(commissioner, co_commissioner, member, invitee, season, *seats, invite)
    return SimpleNamespace(
        commissioner_ids=sorted([commissioner.id, co_commissioner.id]),
        invite=invite,
        invitee=invitee,
        raw_token=raw_token,
    )


def test_two_accepts_of_one_invite_in_a_full_season_tell_each_commissioner_once(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        world = await _full_season_invite_world()
        held = _hold_the_first(monkeypatch, season_membership, "invite.accept")

        # The email link's Accept, and Profile's while the first still holds the season.
        first, second = await _race(
            _run(
                season_membership.accept_season_invite,
                actor_user_id=world.invitee.id,
                raw_invite_token=world.raw_token,
            ),
            _run(
                season_membership.accept_current_user_season_invite,
                actor_user_id=world.invitee.id,
                invite_id=world.invite.id,
            ),
            held,
        )

        assert isinstance(first, SeasonInviteCapacityError), first
        assert isinstance(second, SeasonInviteCapacityError), second
        async with db_session.get_sessionmaker()() as db:
            told = await db.scalars(
                select(Notification.user_id).where(
                    Notification.type == NotificationType.INVITE_CAPACITY_FAILED,
                    Notification.resource_id == world.invite.id,
                )
            )
            assert sorted(told) == world.commissioner_ids
            # Each attempt keeps its refusal.
            refusals = await db.scalar(
                select(func.count())
                .select_from(AuditLog)
                .where(
                    AuditLog.action == "invite.accept",
                    AuditLog.resource_id == world.invite.id,
                    AuditLog.outcome == AuditOutcome.DENIED,
                )
            )
            assert refusals == 2
            status = await db.scalar(
                select(SeasonInvite.status).where(SeasonInvite.id == world.invite.id)
            )
            assert status is SeasonInviteStatus.PENDING

    integration_loop.run_until_complete(scenario())
