"""PostgreSQL coverage of paged lists' sort order (#535).

Each paged list ends its sort on a unique key, so pages never repeat or skip a row. The
selected-set card list sorts collector numbers by their digits with regexp_replace, which
SQLite lacks. Card Search's color filter reads the colors the sync saves, in JSONB (#835).

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from typing import cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import session as db_session
from app.modules.auth.models import GlobalRole
from app.modules.cards import scryfall_sync
from app.modules.cards import services as card_services
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.seasons.models import (
    Season,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
)
from app.modules.users.models import User
from app.modules.vault import services as vault_services
from app.modules.vault.models import SeasonCardPoolEntry
from tests.integration.test_postgres import _drop_test_schema, _run_alembic, _test_schema
from tests.integration.test_postgres_deck_rename import _seed, _user
from tests.test_deck_services import make_card, make_set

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


def _paged_set() -> ScryfallSet:
    set_record = make_set()
    set_record.code = f"p{uuid4().hex[:6]}"
    return set_record


async def _season_on(set_record: ScryfallSet) -> tuple[User, Season]:
    owner = _user()
    season = Season(
        id=uuid4(),
        name=f"Paged Lists {uuid4().hex[:12]}",
        status=SeasonStatus.DRAFT,
        created_by_user_id=owner.id,
        participant_limit=8,
        selected_set_id=set_record.id,
    )
    seat = SeasonParticipant(
        id=uuid4(),
        season_id=season.id,
        user_id=owner.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
    )
    await _seed(owner, season, seat)
    return owner, season


def test_the_selected_set_card_list_sorts_collector_numbers_by_their_digits(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    set_record = _paged_set()
    cards = [
        make_card(set_record.id, name="Numbered Card", collector_number=number)
        for number in ("10a", "2", "★", "10", "1")
    ]
    run(_seed(set_record, *cards))
    _, season = run(_season_on(set_record))

    async def numbers(limit: int, offset: int) -> list[str]:
        async with db_session.get_sessionmaker()() as db:
            page = await card_services.search_selected_set_cards(
                cast(card_services.SearchDbSession, db),
                season_id=season.id,
                actor_user_id=uuid4(),
                actor_global_roles=(GlobalRole.ADMIN,),
                query=None,
                limit=limit,
                offset=offset,
            )
        return [result.card.collector_number for result in page.results]

    # Text order would be 1, 10, 10a, 2, ★.
    in_order = ["1", "2", "10", "10a", "★"]
    assert run(numbers(25, 0)) == in_order
    for limit in (1, 2):
        pages = [run(numbers(limit, offset)) for offset in range(0, len(in_order), limit)]
        assert [number for page in pages for number in page] == in_order


def test_the_season_pool_pages_a_foil_and_a_nonfoil_of_one_printing_once_each(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    set_record = _paged_set()
    alpha = make_card(set_record.id, name="Alpha Card", collector_number="1")
    beta = make_card(set_record.id, name="Beta Card", collector_number="2")
    run(_seed(set_record, alpha, beta))
    owner, season = run(_season_on(set_record))
    # The foil is stored before the non-foil, so the finish, not the storage order, sorts them.
    run(
        _seed(
            *(
                SeasonCardPoolEntry(
                    id=uuid4(),
                    season_id=season.id,
                    user_id=owner.id,
                    card_printing_id=card.id,
                    finish=finish,
                    quantity=1,
                )
                for card, finish in (
                    (alpha, CardFinish.NONFOIL),
                    (beta, CardFinish.FOIL),
                    (beta, CardFinish.NONFOIL),
                )
            )
        )
    )

    async def rows(limit: int, offset: int) -> list[tuple[str, CardFinish, UUID]]:
        async with db_session.get_sessionmaker()() as db:
            page = await vault_services.list_card_pool(
                db,
                season_id=season.id,
                owner_user_id=owner.id,
                actor_user_id=owner.id,
                limit=limit,
                offset=offset,
            )
        return [(result.card.name, result.entry.finish, result.entry.id) for result in page.results]

    whole_pool = run(rows(100, 0))
    # Beta Card's two finishes are rows 2 and 3, so a page of 2 splits them.
    paged = [row for offset in (0, 2) for row in run(rows(2, offset))]
    repeat = [row for offset in (0, 2) for row in run(rows(2, offset))]

    assert [(name, finish) for name, finish, _ in paged] == [
        ("Alpha Card", CardFinish.NONFOIL),
        ("Beta Card", CardFinish.NONFOIL),
        ("Beta Card", CardFinish.FOIL),
    ]
    assert paged == whole_pool == repeat
    assert len({entry_id for _, _, entry_id in paged}) == 3


@pytest.mark.parametrize(
    "order",
    [
        card_services.CardSearchOrder.MANA_ASC,
        card_services.CardSearchOrder.MANA_DESC,
        card_services.CardSearchOrder.RARITY_ASC,
        card_services.CardSearchOrder.RARITY_DESC,
    ],
)
def test_card_search_pages_printings_tied_on_mana_value_or_rarity_in_id_order(
    order: card_services.CardSearchOrder,
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    set_record = _paged_set()
    # One name, set, mana value and rarity, like a card's normal and showcase printings.
    printings: list[CardPrinting] = [
        make_card(set_record.id, name="Tied Card", collector_number=number)
        for number in ("1", "2", "3")
    ]
    run(_seed(set_record, *printings))

    async def printing_ids(offset: int) -> list[UUID]:
        async with db_session.get_sessionmaker()() as db:
            page = await card_services.search_cards(
                cast(card_services.SearchDbSession, db),
                query=None,
                filters=card_services.CardSearchFilters(set_codes=(set_record.code,)),
                order=order,
                limit=1,
                offset=offset,
            )
        return [result.card.id for result in page.results]

    paged = [printing_id for offset in range(3) for printing_id in run(printing_ids(offset))]
    assert paged == sorted(printing.id for printing in printings)


def test_card_search_finds_a_two_faced_card_by_its_front_faces_color_not_by_colorless(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    run = integration_loop.run_until_complete
    set_record = _paged_set()
    name = "Ojer Taq, Deepest Foundation // Temple of Civilization"
    # Saved as the sync saves Scryfall's card, which has its colors on each face only.
    fields = scryfall_sync._map_card_fields(
        {
            "id": str(uuid4()),
            "set": set_record.code,
            "name": name,
            "collector_number": "1",
            "card_faces": [
                {"name": "Ojer Taq, Deepest Foundation", "mana_cost": "{4}{W}{W}", "colors": ["W"]},
                {"name": "Temple of Civilization", "mana_cost": "", "colors": []},
            ],
        },
        set_by_code={set_record.code: set_record},
        is_allowed=True,
    )
    assert fields is not None
    run(_seed(set_record, CardPrinting(id=uuid4(), **fields)))

    async def names(color: str) -> list[str]:
        async with db_session.get_sessionmaker()() as db:
            page = await card_services.search_cards(
                cast(card_services.SearchDbSession, db),
                query=None,
                filters=card_services.CardSearchFilters(
                    set_codes=(set_record.code,), colors=(color,)
                ),
                limit=25,
                offset=0,
            )
        return [result.card.name for result in page.results]

    assert (run(names("W")), run(names("C"))) == ([name], [])
