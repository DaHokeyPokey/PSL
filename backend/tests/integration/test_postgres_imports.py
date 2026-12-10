"""PostgreSQL coverage of the import pipeline (#122, AID-070).

Each source goes through the import routes on a real PostgreSQL schema: parse, local
resolution and preview, a reviewed commit built from the preview rows the way a client
builds it, then a reload. Card data is seeded straight into the database, so nothing
calls Scryfall or a provider. Sign-in is overridden as in the route tests, which cover
the session and permission checks. One test calls the resolver directly to count its
queries (#591).

test_postgres.py drops the schema when its module finishes, so this module migrates it
again first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections import Counter
from collections.abc import AsyncIterator, Iterator, Sequence
from contextlib import asynccontextmanager
from datetime import date
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient, Response
from sqlalchemy import event, func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import session as db_session
from app.main import app
from app.modules.audit.models import AuditLog
from app.modules.auth.dependencies import require_verified_user
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.cards.services import SearchDbSession
from app.modules.decks.models import ProfileDeck, ProfileDeckCard
from app.modules.imports.domain import ImportRow, ResolutionStatus, SourceSection
from app.modules.imports.resolution import RowResolution, resolve_printings
from app.modules.users.models import User, UserStatus
from app.modules.vault.models import ProfileVaultEntry
from tests.integration.test_postgres import _drop_test_schema, _run_alembic, _test_schema
from tests.support.season_api_fixtures import _verified_context

pytestmark = pytest.mark.integration

API = "/api/v1"
VAULT_COMMIT = f"{API}/imports/commit/profile-vault"
DECK_COMMIT = f"{API}/imports/commit/profile-deck"
_PERMISSIONS = (
    "profile_vault.read",
    "profile_vault.write",
    "profile_decks.read",
    "profile_decks.write",
)
_CSV_HEADER = "Quantity,Name,Set,Collector Number,Scryfall ID"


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


def _set(prefix: str, released_at: date) -> ScryfallSet:
    return ScryfallSet(
        id=uuid4(),
        scryfall_id=uuid4(),
        code=f"{prefix}{uuid4().hex[:8]}",
        name=f"Import Pipeline {prefix}",
        set_type="expansion",
        released_at=released_at,
        is_allowed_for_beta=True,
    )


def _printing(
    card_set: ScryfallSet, name: str, number: int, layout: str | None = None
) -> CardPrinting:
    return CardPrinting(
        id=uuid4(),
        scryfall_id=uuid4(),
        set_id=card_set.id,
        name=name,
        search_name=name.casefold(),
        collector_number=str(number),
        layout=layout,
        is_allowed_for_beta=True,
    )


def _import_row(
    line: int,
    name: str,
    set_code: str | None = None,
    number: str | None = None,
    *,
    scryfall_id: UUID | None = None,
) -> ImportRow:
    return ImportRow(
        line_number=line,
        source_text=f"1 {name}",
        quantity=1,
        card_name=name,
        section=SourceSection.COLLECTION,
        set_code=set_code,
        collector_number=number,
        scryfall_id=scryfall_id,
    )


def _user() -> User:
    user_id = uuid4()
    return User(
        id=user_id,
        email=f"pipeline-{user_id}@example.test",
        username=f"pipe_{user_id.hex[:20]}",
        password_hash="integration-only",
        status=UserStatus.ACTIVE,
    )


def _entry(user: User, card: CardPrinting, personal: int, floor: int) -> ProfileVaultEntry:
    return ProfileVaultEntry(
        id=uuid4(),
        user_id=user.id,
        card_printing_id=card.id,
        personal_quantity=personal,
        season_floor_quantity=floor,
    )


async def _seed(*groups: Sequence[object]) -> None:
    # One flush per group, so sets and users exist before the rows that point at them.
    async with db_session.get_sessionmaker().begin() as session:
        for group in groups:
            session.add_all(group)
            await session.flush()


@asynccontextmanager
async def _api_as(user: User) -> AsyncIterator[AsyncClient]:
    """The app on the test schema, signed in as `user`."""
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        user=user, permissions=_PERMISSIONS
    )
    # An unexpected error comes back as the app's 500 response instead of raising here.
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    try:
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            yield client
    finally:
        app.dependency_overrides.pop(require_verified_user, None)


@asynccontextmanager
async def _insert_fails(table: str, condition: str) -> AsyncIterator[None]:
    """Make PostgreSQL raise once a matching row is inserted into `table`, until the block ends."""
    engine = db_session.get_engine()
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "CREATE FUNCTION psl_test_insert_fails() RETURNS trigger LANGUAGE plpgsql "
                "AS $$ BEGIN RAISE EXCEPTION 'forced import failure (#122)'; END $$"
            )
        )
        await connection.execute(
            text(
                f"CREATE TRIGGER psl_test_insert_fails AFTER INSERT ON {table} "
                f"FOR EACH ROW WHEN ({condition}) EXECUTE FUNCTION psl_test_insert_fails()"
            )
        )
    try:
        yield
    finally:
        async with engine.begin() as connection:
            await connection.execute(
                text(f"DROP TRIGGER IF EXISTS psl_test_insert_fails ON {table}")
            )
            await connection.execute(text("DROP FUNCTION IF EXISTS psl_test_insert_fails()"))


def _preview_rows(response: Response) -> dict[int, dict[str, Any]]:
    assert response.status_code == 200, response.text
    return {row["line_number"]: row for row in response.json()["preview"]["rows"]}


def _candidates(response: Response, row: dict[str, Any]) -> list[dict[str, Any]]:
    """A preview row's candidate printings, from the preview's shared `candidate_sets`."""
    candidates: list[dict[str, Any]] = response.json()["preview"]["candidate_sets"][
        row["candidate_set"]
    ]
    return candidates


def _resolved(rows: dict[int, dict[str, Any]]) -> dict[int, tuple[Any, ...]]:
    """Each preview row's status, section, printing and quantity."""
    return {
        line: (row["status"], row["section"], (row["printing"] or {}).get("id"), row["quantity"])
        for line, row in rows.items()
    }


def _commit_row(row: dict[str, Any]) -> dict[str, Any]:
    """The commit row a client sends for a reviewed preview row; the Vault ignores the section."""
    return {
        "card_printing_id": row["printing"]["id"],
        "quantity": row["quantity"],
        "section": row["section"],
        "line_number": row["line_number"],
    }


async def _vault(user_id: UUID) -> dict[UUID, tuple[int, int]]:
    """The user's personal and season-floor quantity per printing."""
    async with db_session.get_sessionmaker()() as session:
        rows = await session.execute(
            select(
                ProfileVaultEntry.card_printing_id,
                ProfileVaultEntry.personal_quantity,
                ProfileVaultEntry.season_floor_quantity,
            ).where(ProfileVaultEntry.user_id == user_id)
        )
        return {card_id: (personal, floor) for card_id, personal, floor in rows}


async def _decks(user_id: UUID) -> dict[str, Counter[UUID]]:
    """The user's decks by name, with each deck's copies per printing."""
    async with db_session.get_sessionmaker()() as session:
        rows = await session.execute(
            select(ProfileDeck.name, ProfileDeckCard.card_printing_id)
            .outerjoin(ProfileDeckCard, ProfileDeckCard.profile_deck_id == ProfileDeck.id)
            .where(ProfileDeck.user_id == user_id)
        )
        decks: dict[str, Counter[UUID]] = {}
        for name, card_id in rows:
            copies = decks.setdefault(name, Counter())
            if card_id is not None:
                copies[card_id] += 1
        return decks


@pytest.mark.usefixtures("postgres_engine")
def test_a_vault_import_commits_the_reviewed_preview_rows_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    tag = uuid4().hex[:8]
    older, newer = _set("va", date(2020, 1, 1)), _set("vb", date(2025, 1, 1))
    opt, bolt, solo, twin = (
        _printing(older, f"Vault {name} {tag}", number)
        for number, name in enumerate(("Opt", "Bolt", "Solo", "Twin"), start=1)
    )
    newer_twin = _printing(newer, twin.name, 1)
    user = _user()
    source = "\n".join(
        [
            _CSV_HEADER,
            f"3,{opt.name},,,{opt.scryfall_id}",
            f"2,{bolt.name},{older.code},2,",
            # The same printing again, its set code in another case.
            f"1,{bolt.name},{older.code.upper()},2,",
            f"1,{opt.name},,,{opt.scryfall_id}",
            f"1,{solo.name},,,",
            f"2,{twin.name},,,",
        ]
    )

    async def scenario() -> None:
        await _seed(
            [user, older, newer],
            [opt, bolt, solo, twin, newer_twin],
            [_entry(user, opt, personal=2, floor=4)],
        )
        before = await _vault(user.id)
        async with _api_as(user) as api:
            preview = await api.post(
                f"{API}/imports/preview/file",
                params={"destination": "profile_vault", "filename": "vault.csv"},
                content=source.encode(),
            )
            rows = _preview_rows(preview)
            assert _resolved(rows) == {
                2: ("exact", "collection", str(opt.id), 3),  # by Scryfall ID
                3: ("exact", "collection", str(bolt.id), 2),  # by set and collector number
                4: ("exact", "collection", str(bolt.id), 1),
                5: ("exact", "collection", str(opt.id), 1),
                6: ("exact", "collection", str(solo.id), 1),  # by its only name match
                # A shared name: the Vault records ownership, so it never picks a printing.
                7: ("ambiguous", "collection", None, 2),
            }
            assert rows[7]["issue"]["code"] == "import_ambiguous_card_name"
            candidates = _candidates(preview, rows[7])
            assert [card["id"] for card in candidates] == [str(newer_twin.id), str(twin.id)]
            assert await _vault(user.id) == before  # A preview writes nothing.

            # Until the user picks a printing the ambiguous row has none: sent as it is, it
            # rejects the whole import.
            reviewed = [_commit_row(row) for line, row in rows.items() if line != 7]
            unpicked = {"card_printing_id": rows[7]["printing"], "quantity": 2, "line_number": 7}
            rejected = await api.post(VAULT_COMMIT, json={"rows": [*reviewed, unpicked]})
            assert rejected.status_code == 422, rejected.text
            assert rejected.json()["error"]["code"] == "validation_error"
            assert await _vault(user.id) == before

            # The user picks the older printing, not the first candidate.
            rows[7]["printing"] = candidates[1]
            committed = await api.post(
                VAULT_COMMIT, json={"rows": [*reviewed, _commit_row(rows[7])]}
            )
            assert committed.status_code == 200, committed.text
            reloaded = await api.get(f"{API}/profile/me/vault")

        # Duplicate rows are summed and added to the personal quantity only.
        merged = {opt.id: (6, 4), bolt.id: (3, 0), solo.id: (1, 0), twin.id: (2, 0)}
        assert reloaded.status_code == 200, reloaded.text
        assert {
            UUID(item["card"]["id"]): (item["personal_quantity"], item["season_floor_quantity"])
            for item in reloaded.json()["vault"]["items"]
        } == merged
        assert await _vault(user.id) == merged

    integration_loop.run_until_complete(scenario())


@pytest.mark.usefixtures("postgres_engine")
def test_a_deck_import_commits_the_reviewed_preview_rows_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    tag = uuid4().hex[:8]
    older, newer = _set("da", date(2020, 1, 1)), _set("db", date(2025, 1, 1))
    scout, bolt, chief, side, maybe = (
        _printing(older, f"Deck {name} {tag}", number)
        for number, name in enumerate(("Scout", "Bolt", "Chief", "Side", "Maybe"), start=1)
    )
    newer_scout = _printing(newer, scout.name, 1)
    user = _user()
    source = "\n".join(
        [
            "Commander",
            f"1 {chief.name}",
            "Deck",
            f"3 {scout.name}",
            f"2 {bolt.name} ({older.code}) 2",
            "Sideboard",
            f"1 {side.name}",
            "Maybeboard",
            f"1 {maybe.name}",
        ]
    )
    deck = {"name": "Imported", "minimum_legal_card_count": 60}

    async def scenario() -> None:
        await _seed(
            [user, older, newer],
            [scout, bolt, chief, side, maybe, newer_scout],
            # Two Scouts (one of them a season floor) and two Bolts owned; no Chief.
            [_entry(user, scout, personal=1, floor=1), _entry(user, bolt, personal=2, floor=0)],
        )
        vault = await _vault(user.id)
        async with _api_as(user) as api:
            preview = await api.post(
                f"{API}/imports/preview", json={"text": source, "destination": "profile_deck"}
            )
            rows = _preview_rows(preview)
            assert _resolved(rows) == {
                2: ("exact", "commander", str(chief.id), 1),
                # A shared name: the deck suggests the newest printing.
                4: ("inferred", "mainboard", str(newer_scout.id), 3),
                5: ("exact", "mainboard", str(bolt.id), 2),
                7: ("exact", "sideboard", str(side.id), 1),
                9: ("exact", "maybeboard", str(maybe.id), 1),
            }
            assert rows[4]["issue"]["code"] == "import_inferred_printing"
            candidates = _candidates(preview, rows[4])
            assert [card["id"] for card in candidates] == [str(newer_scout.id), str(scout.id)]

            # The user swaps the suggestion for the other candidate.
            rows[4]["printing"] = candidates[1]
            sent = [_commit_row(row) for row in rows.values()]
            rejected = await api.post(DECK_COMMIT, json={**deck, "rows": sent})
            # Sideboard and maybeboard rows reject the whole import.
            assert rejected.status_code == 422, rejected.text
            assert rejected.json()["error"]["code"] == "import_section_not_supported"
            assert rejected.json()["error"]["details"] == {"line_numbers": [7, 9]}
            assert await _decks(user.id) == {}

            kept = [row for row in sent if row["section"] in {"mainboard", "commander"}]
            created = await api.post(DECK_COMMIT, json={**deck, "rows": kept})
            assert created.status_code == 201, created.text
            # The commander counts toward the deck.
            assert created.json()["deck"]["card_count"] == 6
            reloaded = await api.get(f"{API}/profile/me/decks/{created.json()['deck']['id']}")

        assert reloaded.status_code == 200, reloaded.text
        detail = reloaded.json()["deck"]
        assert detail["has_ownership_warnings"] is True
        assert [
            (group["name"], group["total_quantity"], group["owned_quantity"])
            for group in detail["groups"]
        ] == [(bolt.name, 2, 2), (chief.name, 1, 0), (scout.name, 3, 2)]
        assert [group["has_ownership_warning"] for group in detail["groups"]] == [
            False,
            True,
            True,
        ]
        assert await _decks(user.id) == {
            "Imported": Counter({scout.id: 3, bolt.id: 2, chief.id: 1})
        }
        assert await _vault(user.id) == vault  # A deck import never changes the Vault.

    integration_loop.run_until_complete(scenario())


@pytest.mark.usefixtures("postgres_engine")
def test_a_vault_import_postgres_fails_partway_changes_no_quantities(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    tag = uuid4().hex[:8]
    card_set = _set("vr", date(2020, 1, 1))
    owned, first, second = (
        _printing(card_set, f"Rollback {name} {tag}", number)
        for number, name in enumerate(("Owned", "First", "Second"), start=1)
    )
    user = _user()
    rows = [{"card_printing_id": str(card.id), "quantity": 1} for card in (owned, first, second)]

    async def scenario() -> None:
        await _seed(
            [user, card_set], [owned, first, second], [_entry(user, owned, personal=2, floor=4)]
        )
        before = await _vault(user.id)
        # The owned entry's update and the new entries reach PostgreSQL before it raises.
        async with (
            _insert_fails("profile_vault_entries", f"NEW.user_id = '{user.id}'"),
            _api_as(user) as api,
        ):
            failed = await api.post(VAULT_COMMIT, json={"rows": rows})
        assert failed.status_code == 500, failed.text
        assert failed.json()["error"]["code"] == "import_commit_failed"
        assert await _vault(user.id) == before

        # Without the trigger the same commit lands: the trigger was the only failure.
        async with _api_as(user) as api:
            retried = await api.post(VAULT_COMMIT, json={"rows": rows})
        assert retried.status_code == 200, retried.text
        assert await _vault(user.id) == {owned.id: (3, 4), first.id: (1, 0), second.id: (1, 0)}

    integration_loop.run_until_complete(scenario())


@pytest.mark.usefixtures("postgres_engine")
def test_a_deck_import_postgres_fails_partway_leaves_no_deck_or_cards(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    tag = uuid4().hex[:8]
    card_set = _set("dr", date(2020, 1, 1))
    opt, bolt = (
        _printing(card_set, f"Rollback {name} {tag}", number)
        for number, name in enumerate(("Opt", "Bolt"), start=1)
    )
    user = _user()
    deck = {
        "name": "Imported",
        "minimum_legal_card_count": 60,
        "rows": [
            {"card_printing_id": str(opt.id), "quantity": 2, "section": "mainboard"},
            {"card_printing_id": str(bolt.id), "quantity": 1, "section": "mainboard"},
        ],
    }

    async def audit_count() -> int | None:
        async with db_session.get_sessionmaker()() as session:
            count: int | None = await session.scalar(
                select(func.count()).select_from(AuditLog).where(AuditLog.actor_user_id == user.id)
            )
            return count

    async def scenario() -> None:
        await _seed([user, card_set], [opt, bolt])
        # The deck, its create audit and the Opt cards reach PostgreSQL before the Bolt fails.
        async with (
            _insert_fails("profile_deck_cards", f"NEW.card_printing_id = '{bolt.id}'"),
            _api_as(user) as api,
        ):
            failed = await api.post(DECK_COMMIT, json=deck)
        assert failed.status_code == 500, failed.text
        assert failed.json()["error"]["code"] == "internal_error"
        assert await _decks(user.id) == {}
        assert await audit_count() == 0  # The deck's create audit is rolled back too.

        async with _api_as(user) as api:
            retried = await api.post(DECK_COMMIT, json=deck)
        assert retried.status_code == 201, retried.text
        assert retried.json()["deck"]["position"] == 0  # The failed attempt took no position.
        assert await _decks(user.id) == {"Imported": Counter({opt.id: 2, bolt.id: 1})}

    integration_loop.run_until_complete(scenario())


@pytest.mark.parametrize(
    ("destination", "deck"),
    [("profile_vault", {}), ("profile_deck", {"name": "Batch", "minimum_legal_card_count": 60})],
)
def test_import_queries_do_not_grow_with_the_batch_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    postgres_engine: AsyncEngine,
    destination: str,
    deck: dict[str, Any],
) -> None:
    tag = uuid4().hex[:8]
    card_set = _set("q", date(2020, 1, 1))
    cards = [_printing(card_set, f"Batch {tag} {number}", number) for number in range(1, 301)]
    small_user, large_user = _user(), _user()
    statements: list[str] = []

    def record(*args: Any) -> None:
        statements.append(args[2])

    def copies(card: CardPrinting) -> int:
        # 1 to 3 per row, so a row saved with the wrong quantity shows.
        return int(card.collector_number) % 3 + 1

    def source(batch: list[CardPrinting]) -> bytes:
        # A third of the rows each by Scryfall ID, by set and collector number, and by name.
        lines = [_CSV_HEADER]
        for index, card in enumerate(batch):
            identifier = (
                f",,,{card.scryfall_id}",
                f",{card_set.code},{card.collector_number},",
                ",,,",
            )[index % 3]
            lines.append(f"{copies(card)},{card.name}{identifier}")
        return "\n".join(lines).encode()

    async def statement_counts(user: User, batch: list[CardPrinting]) -> tuple[int, int]:
        """How many statements the preview of `batch` runs, and then its commit."""
        async with _api_as(user) as api:
            statements.clear()
            preview = await api.post(
                f"{API}/imports/preview/file",
                params={"destination": destination, "filename": "batch.csv"},
                content=source(batch),
            )
            previewed = len(statements)
            rows = _preview_rows(preview)
            # Every row of the batch once, each resolved to its own printing and quantity.
            assert len(preview.json()["preview"]["rows"]) == len(batch)
            assert len(rows) == len(batch)
            assert {row["status"] for row in rows.values()} == {"exact"}
            assert {row["printing"]["id"]: row["quantity"] for row in rows.values()} == {
                str(card.id): copies(card) for card in batch
            }
            statements.clear()
            committed = await api.post(
                f"{API}/imports/commit/{destination.replace('_', '-')}",
                json={**deck, "rows": [_commit_row(row) for row in rows.values()]},
            )
            assert committed.status_code in {200, 201}, committed.text
            return previewed, len(statements)

    async def scenario() -> tuple[tuple[int, int], tuple[int, int]]:
        await _seed([small_user, large_user, card_set], cards)
        event.listen(postgres_engine.sync_engine, "before_cursor_execute", record)
        try:
            small = await statement_counts(small_user, cards[:10])
            large = await statement_counts(large_user, cards)
        finally:
            event.remove(postgres_engine.sync_engine, "before_cursor_execute", record)

        # Outside the counted window: each commit saved its whole batch.
        for user, batch in ((small_user, cards[:10]), (large_user, cards)):
            saved = {card.id: copies(card) for card in batch}
            if destination == "profile_vault":
                assert await _vault(user.id) == {card_id: (n, 0) for card_id, n in saved.items()}
            else:
                assert await _decks(user.id) == {deck["name"]: Counter(saved)}
        return small, large

    small, large = integration_loop.run_until_complete(scenario())

    # The listener saw every request, and the same statements ran for 10 rows as for
    # 300: nothing runs once per row.
    assert all(count > 0 for count in (*small, *large)), (small, large)
    assert large == small


@pytest.mark.usefixtures("postgres_engine")
def test_arena_and_mtgo_front_faces_and_set_codes_resolve_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Arena and MTGO name a multi-face card by its front face and write their own set
    # codes (#591).
    tag = uuid4().hex[:8]
    home, arena, mtgo, clash = (
        _set(prefix, date(2020, 1, 1)) for prefix in ("fa", "fb", "fc", "fd")
    )
    arena_code, mtgo_code = f"ar{tag}", f"mo{tag}"
    arena.arena_code, mtgo.mtgo_code = arena_code, mtgo_code
    # Its Arena code is the home set's Scryfall code, so that code never means this set.
    clash.arena_code = home.code
    delver = _printing(home, f"Delver {tag} // Insectile {tag}", 1, "transform")
    giant = _printing(home, f"Giant {tag} // Stomp {tag}", 2, "adventure")
    fire_ice = _printing(home, f"Fire {tag} // Ice {tag}", 3, "split")
    crusher = _printing(home, f"Crusher {tag}", 4, "normal")
    crusher_adventure = _printing(home, f"Crusher {tag} // Smash {tag}", 5, "adventure")
    elves = _printing(arena, f"Elves {tag}", 168)
    conflux = _printing(mtgo, f"Conflux {tag}", 1)
    clashing = _printing(clash, f"Clash {tag}", 404)
    user = _user()
    source = "\n".join(
        [
            f"1 Delver {tag}",
            f"1 Giant {tag}",
            f"1 Crusher {tag}",
            f"1 Fire {tag}",
            f"1 Insectile {tag}",
            f"1 Elves {tag} ({arena_code.upper()}) 168",
            f"1 Conflux {tag} ({mtgo_code}) 1",
            f"1 Elves {tag} (zz{tag}) 168",
            f"1 Clash {tag} ({home.code}) 404",
        ]
    )

    async def scenario() -> dict[int, dict[str, Any]]:
        await _seed(
            [user, home, arena, mtgo, clash],
            [delver, giant, fire_ice, crusher, crusher_adventure, elves, conflux, clashing],
        )
        async with _api_as(user) as api:
            preview = await api.post(
                f"{API}/imports/preview", json={"text": source, "destination": "profile_vault"}
            )
        return _preview_rows(preview)

    rows = integration_loop.run_until_complete(scenario())

    assert _resolved(rows) == {
        1: ("exact", "collection", str(delver.id), 1),
        2: ("exact", "collection", str(giant.id), 1),
        # A full name match wins over the adventure card's front face.
        3: ("exact", "collection", str(crusher.id), 1),
        # A split card's half and a back face are not the card.
        4: ("unresolved", "collection", None, 1),
        5: ("unresolved", "collection", None, 1),
        6: ("exact", "collection", str(elves.id), 1),  # by its set's Arena code
        7: ("exact", "collection", str(conflux.id), 1),  # by its set's MTGO code
        8: ("unresolved", "collection", None, 1),
        9: ("unresolved", "collection", None, 1),
    }
    assert {line: rows[line]["issue"]["code"] for line in (4, 5, 8, 9)} == {
        4: "import_unknown_card_name",
        5: "import_unknown_card_name",
        8: "import_unknown_printing",
        9: "import_unknown_printing",
    }


def test_each_import_fallback_adds_one_query_whatever_the_batch_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    postgres_engine: AsyncEngine,
) -> None:
    tag = uuid4().hex[:8]
    card_set = _set("fq", date(2020, 1, 1))
    bolt, seven, helix = (
        _printing(card_set, f"Count {name} {tag}", number)
        for number, name in ((1, "Bolt"), (7, "Seven"), (9, "Helix"))
    )
    found = (
        _import_row(1, bolt.name, scryfall_id=bolt.scryfall_id),
        _import_row(2, seven.name, card_set.code, "7"),
        _import_row(3, helix.name),
    )
    # Set codes no set has and names no card has, so both #591 fallbacks run once each.
    unknown = [
        _import_row(line, f"Unknown {tag} {line}", f"z{line % 50}{tag}", str(line))
        if line % 2
        else _import_row(line, f"Unknown {tag} {line}")
        for line in range(4, 304)
    ]
    statements: list[str] = []

    def record(*args: Any) -> None:
        statements.append(args[2])

    async def resolve(rows: Sequence[ImportRow]) -> tuple[tuple[RowResolution, ...], int]:
        statements.clear()
        event.listen(postgres_engine.sync_engine, "before_cursor_execute", record)
        try:
            async with db_session.get_sessionmaker()() as session:
                resolutions = await resolve_printings(cast(SearchDbSession, session), rows)
        finally:
            event.remove(postgres_engine.sync_engine, "before_cursor_execute", record)
        return resolutions, len(statements)

    async def scenario() -> tuple[tuple[tuple[RowResolution, ...], int], ...]:
        await _seed([card_set], [bolt, seven, helix])
        return await resolve(found), await resolve([*found, *unknown])

    (small, small_count), (large, large_count) = integration_loop.run_until_complete(scenario())

    # Scryfall IDs, set and number pairs and names; then Arena and MTGO codes and front faces.
    assert (small_count, large_count) == (3, 5)
    expected = [bolt.id, seven.id, helix.id]
    printed = [None if r.printing is None else r.printing.card.id for r in (*small, *large[:3])]
    assert printed == expected * 2
    assert {r.status for r in large[3:]} == {ResolutionStatus.UNRESOLVED}
    assert {None if r.issue is None else r.issue.code for r in large[3:]} == {
        "import_unknown_printing",
        "import_unknown_card_name",
    }
