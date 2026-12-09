from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Delete
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import operators
from sqlalchemy.sql.elements import BinaryExpression, BindParameter, BooleanClauseList

from app.cli.admin import LOCAL_FALLBACK_SET_CODE
from app.core.config import Settings
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.vault.models import ProfileVaultEntry
from scripts import seed_e2e


class _SeedSession:
    """Just enough AsyncSession for the catalog and Vault steps: get by primary key, add, statements."""

    def __init__(self, *, member_id: UUID | None = None) -> None:
        self.member_id = member_id
        self.rows: dict[tuple[type, UUID], Any] = {}
        self.added: list[Any] = []
        self.statements: list[Any] = []

    async def get(self, model: type, ident: UUID) -> Any:
        return self.rows.get((model, ident))

    def add(self, row: Any) -> None:
        self.added.append(row)
        self.rows[(type(row), row.id)] = row

    async def flush(self) -> None:
        pass

    async def scalar(self, statement: Any) -> UUID | None:
        self.statements.append(statement)
        return self.member_id

    async def execute(self, statement: Any) -> None:
        self.statements.append(statement)


def _seed_catalog(session: _SeedSession) -> None:
    asyncio.run(seed_e2e._seed_card_catalog(cast(AsyncSession, session)))


def test_seed_e2e_catalog_adds_two_beta_sets_with_a_name_printed_in_both() -> None:
    session = _SeedSession()
    _seed_catalog(session)

    sets = [row for row in session.added if isinstance(row, ScryfallSet)]
    cards = [row for row in session.added if isinstance(row, CardPrinting)]
    assert len(sets) == 2
    assert all(record.is_allowed_for_beta for record in sets)
    # Alphanumeric, so a pasted `(CODE) 1` printing hint can name them.
    assert all(record.code.isalnum() and record.code != LOCAL_FALLBACK_SET_CODE for record in sets)
    # Different dates, so a deck's inferred printing (newest set first) is the same on every run.
    assert len({record.released_at for record in sets}) == 2
    assert {card.set_id for card in cards} == {record.id for record in sets}
    assert all(card.is_allowed_for_beta for card in cards)
    assert all(card.search_name == card.name.strip().casefold() for card in cards)
    assert len({card.scryfall_id for card in cards}) == len(cards)
    sets_by_name: dict[str, set[UUID]] = {}
    for card in cards:
        sets_by_name.setdefault(card.name, set()).add(card.set_id)
    assert sorted(len(set_ids) for set_ids in sets_by_name.values()) == [1, 1, 2]


def test_seed_e2e_catalog_is_deterministic_and_only_inserts_missing_rows() -> None:
    first, other = _SeedSession(), _SeedSession()
    _seed_catalog(first)
    _seed_catalog(other)
    assert [row.id for row in first.added] == [row.id for row in other.added]
    assert [row.scryfall_id for row in first.added] == [row.scryfall_id for row in other.added]

    added = len(first.added)
    _seed_catalog(first)
    assert len(first.added) == added


def test_seed_e2e_resets_the_reserved_member_vault_to_the_fixture() -> None:
    member_id = uuid4()
    catalog = _SeedSession()
    _seed_catalog(catalog)
    catalog_ids = {row.id for row in catalog.added if isinstance(row, CardPrinting)}
    session = _SeedSession(member_id=member_id)

    asyncio.run(seed_e2e._seed_starting_vault(cast(AsyncSession, session)))

    lookup, reset = session.statements
    assert list(lookup.compile().params.values()) == ["psl_member_03@example.test"]
    # Every catalog entry of that member goes first, so an earlier run's import never carries over.
    assert isinstance(reset, Delete)
    assert str(reset.table) == "profile_vault_entries"
    # One AND of exactly these two predicates, in either order: an OR would delete other members' rows.
    where = reset.whereclause
    assert isinstance(where, BooleanClauseList)
    assert where.operator is operators.and_
    predicates: dict[tuple[str, object], object] = {}
    for clause in where.clauses:
        assert isinstance(clause, BinaryExpression)
        assert isinstance(clause.right, BindParameter)
        value = clause.right.value
        predicates[(str(clause.left), clause.operator)] = (
            set(value) if isinstance(value, list) else value
        )
    assert predicates == {
        ("profile_vault_entries.user_id", operators.eq): member_id,
        ("profile_vault_entries.card_printing_id", operators.in_op): catalog_ids,
    }
    entries = [row for row in session.added if isinstance(row, ProfileVaultEntry)]
    assert entries
    assert all(
        entry.user_id == member_id and entry.card_printing_id in catalog_ids for entry in entries
    )
    assert any(entry.season_floor_quantity > 0 and entry.personal_quantity > 0 for entry in entries)
    # Each Vault row names its finish, one the catalog printing comes in (#577).
    assert all(entry.finish is CardFinish.NONFOIL for entry in entries)


def test_seed_e2e_seeds_the_catalog_after_the_active_season(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []

    @asynccontextmanager
    async def no_session() -> AsyncIterator[object]:
        yield object()

    class FakeSessionmaker:
        def __call__(self) -> AbstractAsyncContextManager[object]:
            return no_session()

        begin = __call__

    def record(name: str) -> Any:
        async def step(*_args: object, **_kwargs: object) -> None:
            calls.append(name)

        return step

    monkeypatch.setenv("PSL_E2E_PASSWORD", "e2e-password")
    monkeypatch.setattr(seed_e2e, "_ensure_e2e_seed_allowed", lambda: None)
    monkeypatch.setattr(seed_e2e, "get_sessionmaker", FakeSessionmaker)
    for name in (
        "_reset_seed_user_identifiers",
        "seed_local_users",
        "_seed_profile_title",
        "_remove_e2e_draft",
        "_remove_e2e_deck",
        "seed_local_active_season",
        "_seed_pending_user",
        "_seed_card_catalog",
        "_seed_starting_vault",
    ):
        monkeypatch.setattr(seed_e2e, name, record(name), raising=False)

    asyncio.run(seed_e2e.main())

    # A fresh database's season picks the newest beta set, so it must exist before the catalog.
    assert calls.index("seed_local_active_season") < calls.index("_seed_card_catalog")
    assert calls.index("_seed_card_catalog") < calls.index("_seed_starting_vault")


@pytest.mark.parametrize(
    ("environment", "schema", "database", "message"),
    [
        ("local", "psl_e2e", "psl_e2e", "PSL_ENVIRONMENT=test"),
        ("test", "psl", "psl_e2e", "PSL_DATABASE_SCHEMA=psl_e2e"),
        ("test", "psl_e2e", "psl", "database named psl_e2e"),
    ],
)
def test_seed_e2e_rejects_unsafe_configuration_before_database_access(
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
    schema: str,
    database: str,
    message: str,
) -> None:
    monkeypatch.setenv("PSL_E2E_PASSWORD", "e2e-password")
    monkeypatch.setattr(
        seed_e2e,
        "get_settings",
        lambda: Settings(
            environment=environment,
            database_schema=schema,
            database_url=f"postgresql+asyncpg://user:password@localhost:5432/{database}",
        ),
        raising=False,
    )
    monkeypatch.setattr(
        seed_e2e,
        "get_sessionmaker",
        lambda: (_ for _ in ()).throw(AssertionError("unexpected database access")),
    )

    with pytest.raises(SystemExit, match=message):
        asyncio.run(seed_e2e.main())


def test_seed_e2e_accepts_dedicated_test_configuration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        seed_e2e,
        "get_settings",
        lambda: Settings(
            environment="test",
            database_schema="psl_e2e",
            database_url="postgresql+asyncpg://user:password@localhost:5432/psl_e2e",
        ),
        raising=False,
    )

    seed_e2e._ensure_e2e_seed_allowed()
