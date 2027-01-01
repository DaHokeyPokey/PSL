"""Export routes (#274, D-167, AID-490, AID-491): the owner's Vault, decks and Season Pool as files.

Run through the real vault and deck services on the SQLite season world (the deck
rename tests' world), with an in-memory stand-in for the shared rate-limit counter.
"""

from __future__ import annotations

import asyncio
import csv
import io
import uuid
from collections.abc import Generator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import ANY

import pytest
from httpx import ASGITransport, AsyncClient, Response
from openpyxl import load_workbook
from sqlalchemy import Table

from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth import dependencies as auth_dependencies
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSyncRun
from app.modules.decks.models import (
    ProfileDeck,
    ProfileDeckCard,
    ProfileDeckCollectionSet,
    SeasonDeckCard,
)
from app.modules.imports import routes
from app.modules.seasons.models import SeasonParticipantStatus
from app.modules.vault.models import ProfileVaultEntry, SeasonCardPoolEntry
from tests.support.import_fakes import FakeImportRateLimiter, SlotsThatSeeTransactions
from tests.support.season_api_fixtures import (
    _create_cancel_cleanup_sqlite_tables,
    _season_deck,
    _verified_context,
)
from tests.test_deck_services import _rename_world
from tests.test_profile_services import _store_rows

READ_PERMISSIONS = (
    "profile_vault.read",
    "profile_decks.read",
    "season_vault.read",
    "season_decks.read",
)
# The import preview the round trip goes through.
WRITE_PERMISSIONS = ("profile_vault.write", "profile_decks.write")
FORMATS = ("csv", "xlsx", "moxfield", "archidekt")
CSV_TYPE = "text/csv; charset=utf-8"
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
TEXT_TYPE = "text/plain; charset=utf-8"
CREATED = datetime(2026, 6, 4, 12, 0, tzinfo=UTC)


def _deck_cards(model: type[Any], link: str, deck_id: uuid.UUID, *cards: Any) -> list[Any]:
    """One deck-card row per copy, as decks store them."""
    return [
        model(id=uuid.uuid4(), card_printing_id=card.id, created_at=CREATED, **{link: deck_id})
        for card in cards
    ]


@pytest.fixture
def world() -> Generator[SimpleNamespace]:
    world = _rename_world()
    me, ash = world.me, world.ash
    cards = _cards(world)
    for card in cards:
        # The fixture printings are bare; a real one always has what the import preview shows.
        card.finishes = ["nonfoil"]
    shock = next(card for card in cards if card.name == "Shock")
    burn = ProfileDeck(
        id=uuid.uuid4(),
        user_id=me.id,
        name="Mono-Red Aggro",
        minimum_legal_card_count=60,
        created_at=CREATED,
        updated_at=CREATED,
    )
    ash_deck = ProfileDeck(
        id=uuid.uuid4(),
        user_id=ash.id,
        name="Ash Deck",
        minimum_legal_card_count=60,
        created_at=CREATED,
        updated_at=CREATED,
    )
    season_burn = _season_deck(season_id=world.season.id, user_id=me.id, name="Season Burn")
    ash_season_deck = _season_deck(season_id=world.season.id, user_id=ash.id, name="Ash Season")
    _store_rows(
        world,
        burn,
        ash_deck,
        season_burn,
        ash_season_deck,
        ProfileVaultEntry(
            id=uuid.uuid4(),
            user_id=me.id,
            card_printing_id=world.bolt.id,
            personal_quantity=2,
            season_floor_quantity=1,
        ),
        # Another player's Vault never shows in an export.
        ProfileVaultEntry(
            id=uuid.uuid4(),
            user_id=ash.id,
            card_printing_id=shock.id,
            personal_quantity=5,
            season_floor_quantity=0,
        ),
    )
    _store_rows(
        world,
        *_deck_cards(ProfileDeckCard, "profile_deck_id", burn.id, world.bolt, world.bolt, shock),
        *_deck_cards(ProfileDeckCard, "profile_deck_id", ash_deck.id, shock),
        *_deck_cards(SeasonDeckCard, "season_deck_id", season_burn.id, world.bolt),
        *_deck_cards(SeasonDeckCard, "season_deck_id", ash_season_deck.id, shock),
    )
    world.shock = shock
    world.burn = burn
    world.ash_deck = ash_deck
    world.season_burn = season_burn
    world.ash_season_deck = ash_season_deck
    world.limiter = FakeImportRateLimiter()

    # Async overrides and an in-thread client: the SQLite world cannot cross threads.
    async def world_db() -> object:
        return world.db

    async def me_signed_in() -> AuthenticatedSessionContext:
        return _verified_context(permissions=(*READ_PERMISSIONS, *WRITE_PERMISSIONS), user=me)

    app.dependency_overrides.clear()
    app.dependency_overrides[get_db_session] = world_db
    app.dependency_overrides[require_verified_user] = me_signed_in
    app.dependency_overrides[routes.get_import_rate_limiter] = lambda: world.limiter
    yield world
    app.dependency_overrides.clear()


def _cards(world: SimpleNamespace) -> list[CardPrinting]:
    return list(world.db.session.query(CardPrinting).all())


def _send(method: str, path: str, **kwargs: Any) -> Response:
    async def send() -> Response:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            return await client.request(method, path, **kwargs)

    return asyncio.run(send())


def _urls(world: SimpleNamespace) -> dict[str, str]:
    season_id = world.season.id
    return {
        "vault": "/api/v1/profile/me/vault/download",
        "profile_deck": f"/api/v1/profile/me/decks/{world.burn.id}/download",
        "season_pool": f"/api/v1/seasons/{season_id}/card-pool/download",
        "season_deck": f"/api/v1/seasons/{season_id}/decks/{world.season_burn.id}/download",
    }


def _export(world: SimpleNamespace, source: str, export_format: str = "csv") -> Response:
    return _send("GET", _urls(world)[source], params={"format": export_format})


def _audits(world: SimpleNamespace) -> list[tuple[object, ...]]:
    return [
        (
            item.action,
            item.outcome,
            item.actor_user_id,
            item.resource_type,
            item.resource_id,
            item.season_id,
            item.metadata_json,
        )
        for item in world.db.added
        if isinstance(item, AuditLog)
    ]


STEMS = {
    "vault": "psl-vault",
    "profile_deck": "mono-red-aggro",
    "season_pool": "season-one-season-pool",
    "season_deck": "season-burn",
}


@pytest.mark.parametrize("source", list(STEMS))
@pytest.mark.parametrize("export_format", FORMATS)
def test_each_source_and_format_downloads_a_file_of_its_type(
    world: SimpleNamespace, source: str, export_format: str
) -> None:
    deck = source.endswith("_deck")
    suffix, media_type = {
        "csv": (".csv", CSV_TYPE),
        "xlsx": (".xlsx", XLSX_TYPE),
        "moxfield": ("-moxfield.txt" if deck else "-moxfield.csv", TEXT_TYPE if deck else CSV_TYPE),
        "archidekt": (
            "-archidekt.txt" if deck else "-archidekt.csv",
            TEXT_TYPE if deck else CSV_TYPE,
        ),
    }[export_format]

    response = _export(world, source, export_format)

    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == media_type
    assert response.headers["content-disposition"] == (
        f'attachment; filename="{STEMS[source]}{suffix}"'
    )
    assert response.content


@pytest.mark.parametrize("source", list(STEMS))
def test_an_export_takes_its_import_slot_before_reading_its_rows(
    world: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, source: str
) -> None:
    # As the app's sessions do (`app/db/session.py`): a commit keeps loaded rows, so reading
    # the signed-in user after the limiter's commit opens no new transaction.
    monkeypatch.setattr(world.db.session, "expire_on_commit", False)
    slots = SlotsThatSeeTransactions(world.db.session)
    monkeypatch.setattr(routes, "_import_parse_slots", slots)

    assert _export(world, source).status_code == 200
    # Slot, then connection: loading the rows is part of the heavy job, and a request never
    # waits for a slot holding a pool connection the slot holders need (#923).
    assert slots.transaction_open == [False]


def test_each_export_holds_only_the_owners_cards(world: SimpleNamespace) -> None:
    def lines(source: str) -> list[str]:
        return _export(world, source, "moxfield").content.decode("utf-8").splitlines()

    # The Vault shows the total copies: personal plus season floor.
    assert lines("vault")[1:] == [
        '"3","0","Lightning Bolt","mst","Near Mint","English","","","","1","False","False",""'
    ]
    assert lines("profile_deck") == ["2 Lightning Bolt (MST) 1", "1 Shock (SST) 1"]
    # Every pool row the Season Pool shows: no 0-copy row, nothing outside the season's sets.
    assert [line.split(",")[0:3] + [line.split(",")[9]] for line in lines("season_pool")[1:]] == [
        ['"1"', '"0"', '"Lightning Bolt"', '"1"'],
        ['"2"', '"0"', '"Lightning Bolt"', '"301"'],
        ['"1"', '"0"', '"Shock"', '"1"'],
    ]
    assert lines("season_deck") == ["1 Lightning Bolt (MST) 1"]
    assert "Ash" not in "".join(
        _export(world, source, "csv").content.decode("utf-8-sig") for source in STEMS
    )


@pytest.mark.parametrize("export_format", ["csv", "xlsx"])
@pytest.mark.parametrize(
    ("source", "destination"), [("vault", "profile_vault"), ("profile_deck", "profile_deck")]
)
def test_a_psl_export_reimports_through_the_import_preview(
    world: SimpleNamespace, source: str, destination: str, export_format: str
) -> None:
    exported = _export(world, source, export_format)
    filename = exported.headers["content-disposition"].split('filename="')[1].rstrip('"')

    preview = _send(
        "POST",
        "/api/v1/imports/preview/file",
        params={"destination": destination, "filename": filename},
        content=exported.content,
        headers={"content-type": "application/octet-stream"},
    )

    assert preview.status_code == 200, preview.text
    rows = preview.json()["preview"]["rows"]
    assert {row["status"] for row in rows} == {"exact"}
    expected = (
        [(str(world.bolt.id), 3)]
        if source == "vault"
        else [(str(world.bolt.id), 2), (str(world.shock.id), 1)]
    )
    assert [(row["printing"]["id"], row["quantity"]) for row in rows] == expected


def test_a_player_cannot_export_another_players_decks(world: SimpleNamespace) -> None:
    season_id = world.season.id
    responses = [
        _send(
            "GET",
            f"/api/v1/profile/me/decks/{world.ash_deck.id}/download",
            params={"format": "csv"},
        ),
        _send(
            "GET",
            f"/api/v1/seasons/{season_id}/decks/{world.ash_season_deck.id}/download",
            params={"format": "csv"},
        ),
    ]

    assert [response.status_code for response in responses] == [404, 404]
    assert [response.json()["error"]["code"] for response in responses] == [
        "profile_deck_not_found",
        "season_deck_not_found",
    ]
    assert _audits(world) == []


def test_a_player_cannot_export_from_a_season_they_do_not_belong_to(
    world: SimpleNamespace,
) -> None:
    world.seats[world.me.id].status = SeasonParticipantStatus.REMOVED
    world.db.session.commit()

    responses = [_export(world, "season_pool"), _export(world, "season_deck")]
    unknown_season = _send(
        "GET", f"/api/v1/seasons/{uuid.uuid4()}/card-pool/download", params={"format": "csv"}
    )

    assert [response.status_code for response in [*responses, unknown_season]] == [404] * 3
    assert _audits(world) == []


def test_each_export_needs_the_read_permission_of_its_source(world: SimpleNamespace) -> None:
    async def no_permissions() -> AuthenticatedSessionContext:
        return _verified_context(user=world.me)

    app.dependency_overrides[require_verified_user] = no_permissions

    responses = [_export(world, source) for source in STEMS]

    assert [response.status_code for response in responses] == [403] * 4
    assert _audits(world) == []


def test_an_unknown_format_is_refused(world: SimpleNamespace) -> None:
    response = _export(world, "vault", "pdf")

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_each_export_writes_one_audit_entry_with_its_format_and_row_count(
    world: SimpleNamespace,
) -> None:
    season_id = world.season.id
    for source, export_format in zip(STEMS, FORMATS, strict=True):
        assert _export(world, source, export_format).status_code == 200

    assert _audits(world) == [
        (
            "profile.vault_export",
            AuditOutcome.SUCCEEDED,
            world.me.id,
            "user",
            world.me.id,
            None,
            {"format": "csv", "row_count": 1},
        ),
        (
            "profile_deck.export",
            AuditOutcome.SUCCEEDED,
            world.me.id,
            "profile_deck",
            world.burn.id,
            None,
            {"format": "xlsx", "row_count": 2, "deck_id": str(world.burn.id)},
        ),
        (
            "card_pool.export",
            AuditOutcome.SUCCEEDED,
            world.me.id,
            "season",
            season_id,
            season_id,
            {"format": "moxfield", "row_count": 3, "season_id": str(season_id)},
        ),
        (
            "season_deck.export",
            AuditOutcome.SUCCEEDED,
            world.me.id,
            "season_deck",
            world.season_burn.id,
            season_id,
            {
                "format": "archidekt",
                "row_count": 1,
                "season_id": str(season_id),
                "deck_id": str(world.season_burn.id),
            },
        ),
    ]
    # No card names or file content in the audit.
    assert "Bolt" not in str(_audits(world))


@pytest.mark.parametrize(
    ("export_format", "quantities"),
    [
        ("csv", [10_000, 1]),
        ("xlsx", [10_000, 1]),
        ("moxfield", [10_001]),
        ("archidekt", [10_001]),
    ],
)
def test_an_export_audits_the_rows_in_its_file(
    world: SimpleNamespace, export_format: str, quantities: list[int]
) -> None:
    # A split entry counts each of its rows (#816, D-247). My Bolt has a floor copy too:
    # 10,001 in total. Ash's large stack stays out.
    world.db.session.query(ProfileVaultEntry).update({"personal_quantity": 10_000})

    content = _export(world, "vault", export_format).content

    records: list[Any] = (
        list(load_workbook(io.BytesIO(content)).worksheets[0].iter_rows(values_only=True))
        if export_format == "xlsx"
        else list(csv.reader(io.StringIO(content.decode("utf-8-sig"))))
    )
    assert [int(record[0]) for record in records[1:]] == quantities
    assert [audit[-1] for audit in _audits(world)] == [
        {"format": export_format, "row_count": len(quantities)}
    ]


TOO_MANY_EXPORTS = {
    "error": {
        "code": "export_rate_limit_exceeded",
        "message": "Too many exports. Wait a minute and try again.",
        "request_id": ANY,
    }
}


def test_exports_share_one_budget_of_ten_a_minute(world: SimpleNamespace) -> None:
    sources = list(STEMS)
    responses = [_export(world, sources[index % 4]) for index in range(10)]

    assert [response.status_code for response in responses] == [200] * 10
    for source in sources:
        refused = _export(world, source)
        assert refused.status_code == 429
        assert refused.json() == TOO_MANY_EXPORTS
    assert world.limiter.counts == {("export", world.me.id): 14}
    assert len(_audits(world)) == 10
    # Imports keep their own budget.
    preview = _send(
        "POST",
        "/api/v1/imports/preview",
        json={"destination": "profile_vault", "text": "1 Lightning Bolt (MST) 1"},
    )
    assert preview.status_code == 200, preview.text


def test_an_unreachable_counter_fails_closed(
    world: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    del app.dependency_overrides[routes.get_import_rate_limiter]

    def no_database() -> object:
        raise RuntimeError("database down")

    monkeypatch.setattr(auth_dependencies, "get_engine", no_database)

    response = _export(world, "vault")

    assert response.status_code == 503
    assert response.json() == {
        "error": {
            "code": "export_rate_limiter_unavailable",
            "message": "Exports are temporarily unavailable.",
            "request_id": ANY,
        }
    }
    assert _audits(world) == []


def test_the_season_pool_export_holds_every_row_the_pool_shows_across_pages(
    world: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Pages of one row: every stored row once, a foil and a non-foil of one printing each
    # once, then the included basic lands; a 0-copy row nowhere (#333, #334, #335, #535).
    monkeypatch.setattr(routes, "_POOL_EXPORT_PAGE", 1)
    mountain = CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        set_id=world.main_set.id,
        name="Mountain",
        search_name="mountain",
        collector_number="250",
        type_line="Basic Land — Mountain",
        is_allowed_for_beta=True,
    )
    _store_rows(
        world,
        mountain,
        SeasonCardPoolEntry(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=world.me.id,
            card_printing_id=world.bolt.id,
            finish=CardFinish.FOIL,
            quantity=2,
        ),
        SeasonCardPoolEntry(
            id=uuid.uuid4(),
            season_id=world.season.id,
            user_id=world.me.id,
            card_printing_id=world.shock.id,
            finish=CardFinish.FOIL,
            quantity=0,
        ),
    )

    exported = _export(world, "season_pool")

    records = list(csv.reader(io.StringIO(exported.content.decode("utf-8-sig"))))
    assert [(record[0], record[1], record[4], record[5]) for record in records[1:]] == [
        ("2", "Lightning Bolt", "1", "foil"),
        ("1", "Lightning Bolt", "1", "nonfoil"),
        ("2", "Lightning Bolt", "301", "nonfoil"),
        ("1", "Shock", "1", "nonfoil"),
        ("1", "Mountain", "250", "nonfoil"),
    ]
    assert _audits(world)[0][-1] == {
        "format": "csv",
        "row_count": 5,
        "season_id": str(world.season.id),
    }


@pytest.mark.parametrize("export_format", FORMATS)
def test_the_vault_export_writes_each_rows_finish(
    world: SimpleNamespace, export_format: str
) -> None:
    # One Vault row per printing and finish (#577): the foil copy reads back as foil.
    world.bolt.finishes = ["nonfoil", "foil"]
    _store_rows(
        world,
        world.bolt,
        ProfileVaultEntry(
            id=uuid.uuid4(),
            user_id=world.me.id,
            card_printing_id=world.bolt.id,
            finish=CardFinish.FOIL,
            personal_quantity=4,
            season_floor_quantity=0,
        ),
    )
    exported = _export(world, "vault", export_format)
    filename = exported.headers["content-disposition"].split('filename="')[1].rstrip('"')

    preview = _send(
        "POST",
        "/api/v1/imports/preview/file",
        params={"destination": "profile_vault", "filename": filename},
        content=exported.content,
        headers={"content-type": "application/octet-stream"},
    )

    assert preview.status_code == 200, preview.text
    rows = preview.json()["preview"]["rows"]
    assert sorted((row["quantity"], row["finish_hint"] == "foil") for row in rows) == [
        (3, False),
        (4, True),
    ]


def test_a_collection_exports_its_sets_vault_cards_as_vault_rows(world: SimpleNamespace) -> None:
    # A Collection's cards are its sets' Vault cards (#283, AID-500): Vault rows with their
    # finish, as the Vault export writes them, not deck rows.
    cast(Table, ProfileDeckCollectionSet.__table__).create(world.db.session.connection())
    # The Collection names the last card sync; this table's PostgreSQL defaults need the helper.
    _create_cancel_cleanup_sqlite_tables(world.db.session, models=(ScryfallSyncRun,))
    collection = ProfileDeck(
        id=uuid.uuid4(),
        user_id=world.me.id,
        name="Mirage Set",
        minimum_legal_card_count=None,
        is_collection=True,
        created_at=CREATED,
        updated_at=CREATED,
    )
    _store_rows(
        world,
        collection,
        ProfileDeckCollectionSet(profile_deck_id=collection.id, set_id=world.bolt.set_id),
        ProfileVaultEntry(
            id=uuid.uuid4(),
            user_id=world.me.id,
            card_printing_id=world.bolt.id,
            finish=CardFinish.FOIL,
            personal_quantity=4,
            season_floor_quantity=0,
        ),
    )
    url = f"/api/v1/profile/me/decks/{collection.id}/download"

    csv_file = _send("GET", url, params={"format": "csv"})
    moxfield = _send("GET", url, params={"format": "moxfield"})

    assert csv_file.status_code == 200, csv_file.text
    records = list(csv.reader(io.StringIO(csv_file.content.decode("utf-8-sig"))))
    # The Vault's columns, with no deck Section; only the owner's cards from the set (no Shock).
    assert records[0] == [
        "Quantity",
        "Name",
        "Set code",
        "Set name",
        "Collector number",
        "Finish",
        "Scryfall ID",
    ]
    assert sorted((row[0], row[1], row[5]) for row in records[1:]) == [
        ("3", "Lightning Bolt", "nonfoil"),
        ("4", "Lightning Bolt", "foil"),
    ]
    assert moxfield.headers["content-disposition"] == (
        'attachment; filename="mirage-set-moxfield.csv"'
    )
