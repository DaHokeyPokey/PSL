"""PostgreSQL coverage of Collections (#283, D-168, D-170, AID-500).

A Collection is a profile deck with no size whose cards are the player's Vault cards from the
sets chosen at creation. Every read works its sets (X out of Y), card count and value out of the
Vault, so a Vault change shows at once. The migration adds the flag, the nullable size and the
set links; its downgrade refuses while any Collection exists and never deletes one (D-146).

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import session as db_session
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import (
    CardPrinting,
    ScryfallSet,
    ScryfallSyncRun,
    ScryfallSyncRunStatus,
)
from app.modules.decks import profile_decks
from app.modules.decks.models import ProfileDeck, ProfileDeckCollectionSet
from app.modules.users.models import User
from app.modules.vault.models import ProfileVaultEntry
from tests.integration.test_postgres import (
    _alembic_head,
    _drop_test_schema,
    _run_alembic,
    _test_schema,
)
from tests.integration.test_postgres_deck_rename import _seed, _user
from tests.test_deck_services import make_card, make_set

pytestmark = pytest.mark.integration

_COLLECTION_REVISION = "20261209_0046"
_BEFORE_COLLECTION_REVISION = "20261208_0045"
_REFUSAL = f"Restore a database backup taken before {_COLLECTION_REVISION}"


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


def _set(name: str, card_count: int | None) -> ScryfallSet:
    set_record = make_set()
    set_record.code = f"s{uuid4().hex[:8]}"
    set_record.name = name
    set_record.card_count = card_count
    return set_record


def _card(set_record: ScryfallSet, number: str, **prices: str) -> CardPrinting:
    card = make_card(set_record.id, name=f"Card {number}", collector_number=number)
    for price_field, amount in prices.items():
        setattr(card, price_field, Decimal(amount))
    return card


def _vault(
    owner: User, card: CardPrinting, finish: CardFinish, personal: int, floor: int = 0
) -> ProfileVaultEntry:
    return ProfileVaultEntry(
        id=uuid4(),
        user_id=owner.id,
        card_printing_id=card.id,
        finish=finish,
        personal_quantity=personal,
        season_floor_quantity=floor,
    )


async def _create(owner: User, *sets: ScryfallSet) -> profile_decks.ProfileDeckResult:
    async with db_session.get_sessionmaker()() as db:
        return await profile_decks.create_profile_deck(
            db,
            user_id=owner.id,
            name=f"Collection {uuid4().hex[:8]}",
            minimum_legal_card_count=None,
            is_collection=True,
            set_ids=[set_record.id for set_record in sets],
        )


async def _get(owner: User, deck_id: UUID) -> profile_decks.ProfileDeckResult:
    async with db_session.get_sessionmaker()() as db:
        return await profile_decks.get_profile_deck(db, user_id=owner.id, deck_id=deck_id)


async def _list_counts(owner: User) -> dict[UUID, int]:
    async with db_session.get_sessionmaker()() as db:
        results = await profile_decks.list_profile_decks(db, user_id=owner.id)
    return {result.deck.id: result.card_count for result in results}


async def _execute(statement: object) -> None:
    async with db_session.get_sessionmaker()() as db:
        await db.execute(statement)  # type: ignore[call-overload]
        await db.commit()


def _progress(result: profile_decks.ProfileDeckResult) -> list[tuple[str, int, int | None]]:
    assert result.collection is not None
    return [
        (item.set_record.name, item.owned_printing_count, item.set_record.card_count)
        for item in result.collection.sets
    ]


def _value(result: profile_decks.ProfileDeckResult) -> tuple[str, Decimal, int]:
    assert result.collection is not None
    collection = result.collection
    return (collection.price_currency, collection.value, collection.unpriced_card_count)


def test_a_collection_reads_its_sets_cards_count_and_value_from_the_vault(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    owner, other = _user(), _user()
    edge = _set("Edge Set", 276)
    promos = _set("Edge Promos", None)
    elsewhere = _set("Elsewhere", 100)
    shared = _card(edge, "1", price_usd="1.00", price_usd_foil="5.00", price_eur="0.90")
    no_foil_usd = _card(edge, "2", price_usd="2.00", price_eur_foil="1.50")
    etched = _card(promos, "3", price_usd="99.00", price_usd_etched="10.00")
    outside = _card(elsewhere, "4", price_usd="100.00")
    run(
        _seed(
            owner,
            other,
            edge,
            promos,
            elsewhere,
            shared,
            no_foil_usd,
            etched,
            outside,
            # One printing in two finishes counts once in X; 3 + 1 copies.
            _vault(owner, shared, CardFinish.NONFOIL, 2, floor=1),
            _vault(owner, shared, CardFinish.FOIL, 1),
            # No USD foil price: left out of the USD value, counted as 2 cards.
            _vault(owner, no_foil_usd, CardFinish.FOIL, 2),
            # The etched price, not the nonfoil one.
            _vault(owner, etched, CardFinish.ETCHED, 1),
            # Not in the Collection's sets, or not the owner's.
            _vault(owner, outside, CardFinish.NONFOIL, 4),
            _vault(other, shared, CardFinish.NONFOIL, 9),
        )
    )

    created = run(_create(owner, edge, promos))

    assert created.deck.is_collection is True
    assert created.deck.minimum_legal_card_count is None
    # N cards: every copy, personal and season-held, every finish.
    assert created.card_count == 7
    collection = run(_get(owner, created.deck.id))
    assert collection.card_count == 7
    assert collection.groups == ()
    # By set name; a set Scryfall has no card count for keeps None.
    assert _progress(collection) == [("Edge Promos", 1, None), ("Edge Set", 2, 276)]
    # 3 x 1.00 + 1 x 5.00 + 1 x 10.00.
    assert _value(collection) == ("usd", Decimal("18.00"), 2)
    assert collection.collection is not None
    assert sorted(
        (card.card.collector_number, card.finish, card.quantity)
        for card in collection.collection.cards
    ) == [
        ("1", CardFinish.FOIL, 1),
        ("1", CardFinish.NONFOIL, 3),
        ("2", CardFinish.FOIL, 2),
        ("3", CardFinish.ETCHED, 1),
    ]
    assert run(_list_counts(owner)) == {created.deck.id: 7}

    # EUR uses Scryfall's EUR prices, no conversion: 3 x 0.90 + 2 x 1.50; the EUR-less foil
    # and etched copies are left out.
    run(_execute(update(User).where(User.id == owner.id).values(price_currency="eur")))
    assert _value(run(_get(owner, created.deck.id))) == ("eur", Decimal("5.70"), 2)


def test_a_collection_names_the_last_successful_card_sync(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    owner = _user()
    edge = _set("Sync Set", 10)
    run(_seed(owner, edge))
    created = run(_create(owner, edge))

    def synced_at() -> datetime | None:
        collection = run(_get(owner, created.deck.id)).collection
        assert collection is not None
        return collection.prices_synced_at

    assert synced_at() is None
    succeeded = datetime(2099, 1, 2, 3, 0, tzinfo=UTC)
    run(
        _seed(
            ScryfallSyncRun(
                id=uuid4(),
                status=ScryfallSyncRunStatus.SUCCEEDED,
                started_at=datetime(2099, 1, 1, tzinfo=UTC),
                finished_at=datetime(2099, 1, 1, 1, 0, tzinfo=UTC),
            ),
            ScryfallSyncRun(
                id=uuid4(),
                status=ScryfallSyncRunStatus.SUCCEEDED,
                started_at=datetime(2099, 1, 2, tzinfo=UTC),
                finished_at=succeeded,
            ),
            # A later failed run wrote no prices.
            ScryfallSyncRun(
                id=uuid4(),
                status=ScryfallSyncRunStatus.FAILED,
                started_at=datetime(2099, 1, 3, tzinfo=UTC),
                finished_at=datetime(2099, 1, 3, 1, 0, tzinfo=UTC),
            ),
        )
    )
    assert synced_at() == succeeded


def test_vault_changes_show_in_the_collection_at_once(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    owner = _user()
    edge = _set("Live Set", 50)
    card = _card(edge, "7", price_usd="3.00")
    run(_seed(owner, edge, card))
    created = run(_create(owner, edge))
    assert created.card_count == 0
    assert _progress(run(_get(owner, created.deck.id))) == [("Live Set", 0, 50)]

    entry = _vault(owner, card, CardFinish.NONFOIL, 2)
    run(_seed(entry))
    added = run(_get(owner, created.deck.id))
    assert (added.card_count, _progress(added), _value(added)) == (
        2,
        [("Live Set", 1, 50)],
        ("usd", Decimal("6.00"), 0),
    )

    run(_execute(delete(ProfileVaultEntry).where(ProfileVaultEntry.id == entry.id)))
    removed = run(_get(owner, created.deck.id))
    assert (removed.card_count, _progress(removed), _value(removed)) == (
        0,
        [("Live Set", 0, 50)],
        ("usd", Decimal("0.00"), 0),
    )
    assert run(_list_counts(owner)) == {created.deck.id: 0}


async def _set_ids(deck_id: UUID) -> list[UUID]:
    async with db_session.get_sessionmaker()() as db:
        rows = await db.scalars(
            select(ProfileDeckCollectionSet.set_id)
            .where(ProfileDeckCollectionSet.profile_deck_id == deck_id)
            .order_by(ProfileDeckCollectionSet.set_id)
        )
        return list(rows)


def test_a_collection_refuses_card_saves_and_covers_and_its_copy_keeps_its_sets(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    owner = _user()
    first, second = _set("Copy Set A", 5), _set("Copy Set B", 6)
    card = _card(first, "1")
    run(_seed(owner, first, second, card, _vault(owner, card, CardFinish.NONFOIL, 1)))
    created = run(_create(owner, first, second))

    async def save() -> None:
        async with db_session.get_sessionmaker()() as db:
            await profile_decks.save_profile_deck_cards(
                db,
                user_id=owner.id,
                deck_id=created.deck.id,
                cards=[
                    profile_decks.ProfileDeckSaveCard(
                        selected_card_id=None, card_printing_id=card.id
                    )
                ],
            )

    async def cover() -> None:
        async with db_session.get_sessionmaker()() as db:
            await profile_decks.set_profile_deck_cover(
                db, user_id=owner.id, deck_id=created.deck.id, cover_card_printing_id=card.id
            )

    with pytest.raises(profile_decks.ProfileDeckValidationError) as saved:
        run(save())
    assert saved.value.code == "collection_cards_from_vault"
    with pytest.raises(profile_decks.ProfileDeckValidationError) as covered:
        run(cover())
    assert covered.value.code == "cover_card_not_in_deck"
    stored = run(_get(owner, created.deck.id))
    assert (stored.card_count, stored.groups, stored.representative_card) == (1, (), None)

    async def copy() -> profile_decks.ProfileDeckResult:
        async with db_session.get_sessionmaker()() as db:
            return await profile_decks.copy_profile_deck(
                db, user_id=owner.id, deck_id=created.deck.id
            )

    copied = run(copy())
    assert (copied.deck.is_collection, copied.deck.minimum_legal_card_count) == (True, None)
    assert copied.card_count == 1
    assert run(_set_ids(copied.deck.id)) == sorted([first.id, second.id])
    assert _progress(run(_get(owner, copied.deck.id))) == [
        ("Copy Set A", 1, 5),
        ("Copy Set B", 0, 6),
    ]


def test_deleting_a_collection_removes_only_its_set_links(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    owner = _user()
    edge = _set("Delete Set", 5)
    run(_seed(owner, edge))
    doomed, kept = run(_create(owner, edge)), run(_create(owner, edge))

    async def remove() -> None:
        async with db_session.get_sessionmaker()() as db:
            await profile_decks.delete_profile_deck(db, user_id=owner.id, deck_id=doomed.deck.id)

    run(remove())

    assert run(_set_ids(doomed.deck.id)) == []
    assert run(_set_ids(kept.deck.id)) == [edge.id]

    async def set_still_stored() -> bool:
        async with db_session.get_sessionmaker()() as db:
            return await db.get(ScryfallSet, edge.id) is not None

    assert run(set_still_stored())


async def _deck_count(owner: User) -> int:
    async with db_session.get_sessionmaker()() as db:
        count = await db.scalar(
            select(func.count(ProfileDeck.id)).where(ProfileDeck.user_id == owner.id)
        )
        return count or 0


async def _deck_row(deck_id: UUID) -> tuple[str, int | None, int, bool] | None:
    async with db_session.get_sessionmaker()() as db:
        row = (
            await db.execute(
                select(
                    ProfileDeck.name,
                    ProfileDeck.minimum_legal_card_count,
                    ProfileDeck.sort_order,
                    ProfileDeck.is_collection,
                ).where(ProfileDeck.id == deck_id)
            )
        ).first()
        return None if row is None else (row[0], row[1], row[2], row[3])


def test_a_collection_with_an_unknown_set_is_refused_and_the_database_keeps_the_shapes_apart(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    owner = _user()
    edge = _set("Known Set", 5)
    run(_seed(owner, edge))
    missing = _set("Never Stored", 5)

    with pytest.raises(profile_decks.ProfileDeckValidationError) as refused:
        run(_create(owner, edge, missing))
    assert refused.value.code == "collection_set_not_found"
    assert run(_deck_count(owner)) == 0

    # A Collection with a size, and a deck without one, are both refused by the database.
    for is_collection, minimum in ((True, 60), (False, None)):
        with pytest.raises(IntegrityError):
            run(
                _seed(
                    ProfileDeck(
                        id=uuid4(),
                        user_id=owner.id,
                        name=f"Wrong Shape {uuid4().hex[:8]}",
                        minimum_legal_card_count=minimum,
                        is_collection=is_collection,
                    )
                )
            )
    assert run(_deck_count(owner)) == 0


async def _collection_columns(engine: AsyncEngine) -> dict[str, str]:
    """profile_decks' size and Collection columns: whether each is nullable."""
    async with engine.connect() as connection:
        rows = await connection.execute(
            text(
                """
                SELECT column_name, is_nullable
                FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND table_name = 'profile_decks'
                  AND column_name IN ('minimum_legal_card_count', 'is_collection')
                """
            )
        )
        return {str(name): str(nullable) for name, nullable in rows.all()}


async def _has_set_links_table(engine: AsyncEngine) -> bool:
    async with engine.connect() as connection:
        found: bool = await connection.scalar(
            text("SELECT to_regclass('profile_deck_collection_sets') IS NOT NULL")
        )
        return found


def test_the_collection_downgrade_refuses_while_a_collection_exists_and_deletes_nothing(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    at_head = {"minimum_legal_card_count": "YES", "is_collection": "NO"}
    assert run(_collection_columns(postgres_engine)) == at_head
    assert run(_has_set_links_table(postgres_engine))
    owner = _user()
    edge = _set("Downgrade Set", 5)
    run(_seed(owner, edge))
    deck = ProfileDeck(
        id=uuid4(), user_id=owner.id, name="Kept Deck", minimum_legal_card_count=40, sort_order=9
    )
    run(_seed(deck))
    created = run(_create(owner, edge))
    # Earlier tests in this module left Collections too; only an empty table lets it through.
    run(postgres_engine.dispose())

    refused = _run_alembic("downgrade", _BEFORE_COLLECTION_REVISION)
    try:
        assert refused.returncode != 0
        assert _REFUSAL in refused.stderr
        # Nothing changed: the revision, the columns, the Collection and its sets.
        assert _alembic_head() in _run_alembic("current").stdout
        assert run(_collection_columns(postgres_engine)) == at_head
        assert run(_set_ids(created.deck.id)) == [edge.id]
    finally:
        rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr

    run(_execute(delete(ProfileDeck).where(ProfileDeck.is_collection.is_(True))))
    run(postgres_engine.dispose())
    downgraded = _run_alembic("downgrade", _BEFORE_COLLECTION_REVISION)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        assert run(_collection_columns(postgres_engine)) == {"minimum_legal_card_count": "NO"}
        assert not run(_has_set_links_table(postgres_engine))
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert run(_collection_columns(postgres_engine)) == at_head
    # The plain deck kept its name, size and place through both directions, and is still a deck.
    assert run(_deck_count(owner)) == 1
    assert run(_deck_row(deck.id)) == ("Kept Deck", 40, 9, False)
