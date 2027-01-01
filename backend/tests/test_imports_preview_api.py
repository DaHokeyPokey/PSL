"""Import preview API (#111): text and file previews that never write anything.

Route tests run on SQLite (AID-051). The engine shares one connection across
threads because TestClient runs the app in its own thread.
"""

from __future__ import annotations

import asyncio
import re
import threading
import time
import uuid
from collections.abc import Generator
from dataclasses import dataclass
from datetime import date
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import Message, Receive

from app.core.errors import ApiError
from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import get_current_auth_context, require_verified_user
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.cards.services import CardSearchResult
from app.modules.decks.models import ProfileDeck, ProfileDeckCard
from app.modules.imports import limits, routes
from app.modules.imports.dispatch import parse_import_source
from app.modules.imports.domain import ImportDestination, ParseResult
from app.modules.imports.exports import ExportFile, ExportFormat
from app.modules.imports.schemas import ImportPrintingSummary
from app.modules.seasons.models import (
    Season,
    SeasonAdditionalSet,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
)
from app.modules.users.models import User
from app.modules.vault.models import ProfileVaultEntry, SeasonCardPoolEntry
from tests.fixtures.imports.xlsx import workbooks
from tests.support.import_fakes import FakeImportRateLimiter, SlotsThatSeeTransactions
from tests.support.season_api_fixtures import (
    SQLiteSeasonSession,
    _create_cancel_cleanup_sqlite_tables,
    _insert_sqlite_row,
    _season,
    _set_record,
    _user,
    _uuid_sql,
    _verified_context,
    add_sqlite_split_part,
)

TEXT_URL = "/api/v1/imports/preview"
FILE_URL = "/api/v1/imports/preview/file"
BOTH_PERMISSIONS = ("profile_vault.write", "profile_decks.write")
WRITE_TABLES = (
    "profile_vault_entries",
    "profile_decks",
    "profile_deck_cards",
    "season_card_pool_entries",
)
PASTED = "4 Lightning Bolt\n1 Opt\n2 Missing Card\nnot a card line\n1 Opt (NEW) 3\n"


@dataclass(frozen=True)
class Catalog:
    session: Session
    db: SQLiteSeasonSession
    printings: dict[str, CardPrinting]
    statements: list[str]


def _printing(set_id: uuid.UUID, collector_number: str, name: str) -> CardPrinting:
    return CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        set_id=set_id,
        name=name,
        search_name=name.casefold(),
        collector_number=collector_number,
        colors=[],
        color_identity=[],
        keywords=[],
        image_uris={},
        legalities={},
        games=["paper"],
        finishes=["nonfoil"],
        is_allowed_for_beta=True,
    )


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    limiter = FakeImportRateLimiter()
    app.dependency_overrides[routes.get_import_rate_limiter] = lambda: limiter
    yield
    app.dependency_overrides.clear()


@pytest.fixture
def catalog() -> Generator[Catalog]:
    new = _set_record(code="new", name="New Set", released_at=date(2026, 5, 24))
    old = _set_record(code="old", name="Old Set", released_at=date(2020, 1, 1))
    printings = {
        "bolt_new": _printing(new.id, "1", "Lightning Bolt"),
        "bolt_old": _printing(old.id, "2", "Lightning Bolt"),
        "opt": _printing(new.id, "3", "Opt"),
        "pyroblast": _printing(old.id, "4", "Pyroblast"),
    }
    engine = create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    )
    event.listen(engine, "connect", lambda connection, _: add_sqlite_split_part(connection))
    statements: list[str] = []

    @event.listens_for(engine, "before_cursor_execute")
    def _record(*args: Any) -> None:
        statements.append(args[2])

    with Session(engine, expire_on_commit=False) as session:
        _create_cancel_cleanup_sqlite_tables(
            session,
            models=(
                ScryfallSet,
                CardPrinting,
                ProfileVaultEntry,
                ProfileDeck,
                ProfileDeckCard,
                SeasonCardPoolEntry,
                Season,
                SeasonParticipant,
                SeasonAdditionalSet,
            ),
        )
        session.add_all([new, old])
        session.flush()
        session.add_all(printings.values())
        session.commit()
        session.expunge_all()
        db = SQLiteSeasonSession(session)
        app.dependency_overrides[get_db_session] = lambda: db
        app.dependency_overrides[require_verified_user] = lambda: _verified_context(
            permissions=BOTH_PERMISSIONS
        )
        yield Catalog(session=session, db=db, printings=printings, statements=statements)
    engine.dispose()


@pytest.fixture
def parse_calls(monkeypatch: pytest.MonkeyPatch) -> list[object]:
    """Replace the parser with a recorder, for tests that must never reach it."""
    calls: list[object] = []
    monkeypatch.setattr(routes, "parse_import_source", lambda **kwargs: calls.append(kwargs))
    return calls


def _preview(response: Any) -> dict[str, Any]:
    assert response.status_code == 200, response.text
    preview: dict[str, Any] = response.json()["preview"]
    return preview


def _candidates(preview: dict[str, Any], row: dict[str, Any]) -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = preview["candidate_sets"][row["candidate_set"]]
    return candidates


def _post_text(
    destination: str = "profile_vault", body: str = PASTED, *, season_id: uuid.UUID | None = None
) -> Any:
    payload = {"text": body, "destination": destination}
    if season_id is not None:
        payload["season_id"] = str(season_id)
    return TestClient(app).post(TEXT_URL, json=payload)


def _post_file(
    data: bytes,
    filename: str,
    *,
    destination: str = "profile_vault",
    worksheet: int | None = None,
    season_id: uuid.UUID | None = None,
) -> Any:
    params: dict[str, object] = {"destination": destination, "filename": filename}
    if worksheet is not None:
        params["worksheet"] = worksheet
    if season_id is not None:
        params["season_id"] = str(season_id)
    return TestClient(app).post(
        FILE_URL,
        params=params,
        content=data,
        headers={"content-type": "application/octet-stream"},
    )


def _counts(**overrides: int) -> dict[str, int]:
    counts = dict.fromkeys(
        ("exact", "inferred", "ambiguous", "unresolved", "unsupported", "parse_error"), 0
    )
    counts.update(overrides)
    return counts


def test_text_preview_for_the_vault_keeps_ambiguous_names_and_counts_every_status(
    catalog: Catalog,
) -> None:
    preview = _preview(_post_text("profile_vault"))

    assert preview["status"] == "ready"
    assert preview["destination"] == "profile_vault"
    assert preview["source_format"] == "text"
    assert preview["filename"] is None
    assert preview["provider_hint"] is None
    assert preview["worksheets"] == []
    assert preview["selected_worksheet"] is None
    assert preview["total_rows"] == 5
    assert preview["counts"] == _counts(exact=2, ambiguous=1, unresolved=1, parse_error=1)
    rows = preview["rows"]
    assert [row["line_number"] for row in rows] == [1, 2, 3, 4, 5]
    assert [row["status"] for row in rows] == [
        "ambiguous",
        "exact",
        "unresolved",
        "parse_error",
        "exact",
    ]

    bolt = rows[0]
    assert bolt["source_text"] == "4 Lightning Bolt"
    assert bolt["quantity"] == 4
    assert bolt["card_name"] == "Lightning Bolt"
    assert bolt["section"] == "collection"
    assert bolt["printing"] is None
    assert bolt["issue"]["code"] == "import_ambiguous_card_name"
    assert bolt["candidate_count"] == 2
    candidates = _candidates(preview, bolt)
    assert [candidate["id"] for candidate in candidates] == [
        str(catalog.printings["bolt_new"].id),
        str(catalog.printings["bolt_old"].id),
    ]
    assert candidates[0]["set"]["code"] == "new"
    assert candidates[0]["collector_number"] == "1"

    opt = rows[1]
    assert opt["printing"]["id"] == str(catalog.printings["opt"].id)
    assert opt["issue"] is None
    assert opt["candidate_set"] is None
    assert opt["candidate_count"] == 0
    assert rows[4]["set_code"] == "new"
    assert rows[4]["collector_number"] == "3"

    # A parse error and an unresolved card are told apart by status and code.
    assert rows[2]["issue"]["code"] == "import_unknown_card_name"
    assert rows[2]["card_name"] == "Missing Card"
    assert rows[3]["issue"]["code"] == "import_invalid_row"
    assert rows[3]["quantity"] is None
    assert rows[3]["card_name"] is None
    assert rows[3]["printing"] is None


def test_text_preview_for_a_deck_infers_the_newest_printing(catalog: Catalog) -> None:
    preview = _preview(_post_text("profile_deck"))

    assert preview["destination"] == "profile_deck"
    assert preview["counts"] == _counts(exact=2, inferred=1, unresolved=1, parse_error=1)
    bolt = preview["rows"][0]
    assert bolt["status"] == "inferred"
    assert bolt["section"] == "mainboard"
    assert bolt["issue"]["code"] == "import_inferred_printing"
    assert bolt["printing"]["id"] == str(catalog.printings["bolt_new"].id)
    assert bolt["candidate_count"] == 2
    assert len(_candidates(preview, bolt)) == 2


def test_rows_with_the_same_card_share_one_candidate_set(catalog: Catalog) -> None:
    body = "4 Lightning Bolt\n1 Opt\n2 lightning bolt\n1 Lightning Bolt\n"

    for destination in ("profile_vault", "profile_deck"):
        preview = _preview(_post_text(destination, body))

        # Each card's printings are listed once; its rows point at them (#584).
        bolts = [row for row in preview["rows"] if row["card_name"] != "Opt"]
        assert [row["candidate_set"] for row in bolts] == [0, 0, 0]
        assert [[c["id"] for c in s] for s in preview["candidate_sets"]] == [
            [str(catalog.printings["bolt_new"].id), str(catalog.printings["bolt_old"].id)]
        ]
        assert all("candidates" not in row for row in preview["rows"])


@pytest.mark.parametrize(
    "body",
    [
        # Arena writes its own set codes: Dominaria is DAR there, DOM on Scryfall (#591).
        "Deck\n4 Llanowar Elves (DAR) 168\n4 Delver of Secrets (DAR) 51\n"
        "2 Bonecrusher Giant (DAR) 115\n",
        # MTGO's text export has no sets and names a double-faced or adventure card by its
        # front face.
        "4 Llanowar Elves\n4 Delver of Secrets\n2 Bonecrusher Giant\n",
    ],
    ids=["arena", "mtgo"],
)
def test_arena_and_mtgo_exports_preview_with_every_row_resolved(
    catalog: Catalog, body: str
) -> None:
    dom = _set_record(code="dom", name="Dominaria", arena_code="dar", mtgo_code="dar")
    elves = _printing(dom.id, "168", "Llanowar Elves")
    delver = _printing(dom.id, "51", "Delver of Secrets // Insectile Aberration")
    giant = _printing(dom.id, "115", "Bonecrusher Giant // Stomp")
    delver.layout, giant.layout = "transform", "adventure"
    catalog.session.add(dom)
    catalog.session.flush()
    catalog.session.add_all([elves, delver, giant])
    catalog.session.commit()
    catalog.session.expunge_all()

    preview = _preview(_post_text("profile_deck", body))

    assert [row["status"] for row in preview["rows"]] == ["exact"] * 3
    assert [row["printing"]["id"] for row in preview["rows"]] == [
        str(card.id) for card in (elves, delver, giant)
    ]


@pytest.mark.parametrize(
    ("filename", "data", "source_format"),
    [
        ("deck.txt", b"1 Opt\n", "txt"),
        ("cards.CSV", b"Name,Quantity,Set,Collector Number\nOpt,1,new,3\n", "csv"),
        ("cards.tsv", b"Name\tQuantity\nOpt\t1\n", "tsv"),
    ],
)
def test_file_preview_reads_text_files(
    catalog: Catalog, filename: str, data: bytes, source_format: str
) -> None:
    preview = _preview(_post_file(data, filename))

    assert preview["status"] == "ready"
    assert preview["source_format"] == source_format
    assert preview["filename"] == filename
    assert preview["worksheets"] == []
    assert preview["selected_worksheet"] is None
    assert preview["counts"] == _counts(exact=1)
    assert preview["rows"][0]["printing"]["id"] == str(catalog.printings["opt"].id)


def test_file_preview_reads_a_single_sheet_workbook(catalog: Catalog) -> None:
    preview = _preview(_post_file(workbooks.single_sheet(), "collection.xlsx"))

    assert preview["status"] == "ready"
    assert preview["source_format"] == "xlsx"
    assert preview["worksheets"] == [{"index": 0, "name": "Collection"}]
    assert preview["selected_worksheet"] == 0
    assert preview["total_rows"] == 5
    assert preview["counts"] == _counts(unresolved=5)


def test_file_preview_reports_the_sheet_it_picked_after_a_blank_tab(catalog: Catalog) -> None:
    preview = _preview(_post_file(workbooks.data_after_blank_sheet(), "deck.xlsx"))

    assert preview["status"] == "ready"
    assert preview["worksheets"] == [{"index": 0, "name": "Notes"}, {"index": 1, "name": "Deck"}]
    assert preview["selected_worksheet"] == 1
    assert preview["rows"][0]["printing"]["id"] == str(catalog.printings["opt"].id)


def test_multi_sheet_workbook_without_a_worksheet_asks_for_one(catalog: Catalog) -> None:
    preview = _preview(_post_file(workbooks.multi_sheet(), "deck.xlsx", destination="profile_deck"))

    assert preview["status"] == "worksheet_required"
    assert preview["source_format"] == "xlsx"
    assert preview["filename"] == "deck.xlsx"
    assert preview["worksheets"] == [
        {"index": 0, "name": "Deck"},
        {"index": 2, "name": "Sideboard ✓"},
    ]
    assert preview["selected_worksheet"] is None
    assert preview["total_rows"] == 0
    assert preview["counts"] == _counts()
    assert preview["rows"] == []


def test_multi_sheet_workbook_previews_the_selected_worksheet(catalog: Catalog) -> None:
    preview = _preview(
        _post_file(workbooks.multi_sheet(), "deck.xlsx", destination="profile_deck", worksheet=2)
    )

    assert preview["status"] == "ready"
    assert preview["worksheets"] == [
        {"index": 0, "name": "Deck"},
        {"index": 1, "name": "Notes"},
        {"index": 2, "name": "Sideboard ✓"},
    ]
    assert preview["selected_worksheet"] == 2
    assert [row["card_name"] for row in preview["rows"]] == ["Pyroblast"]
    assert preview["rows"][0]["section"] == "sideboard"
    assert preview["rows"][0]["printing"]["id"] == str(catalog.printings["pyroblast"].id)


@pytest.mark.parametrize(
    ("filename", "data", "code"),
    [
        ("deck.pdf", b"1 Opt\n", "import_unsupported_format"),
        ("deck.csv", b"%PDF-1.7\n", "import_unsupported_format"),
        ("deck.csv", b"Colour,Shape\nred,round\n", "import_invalid_header"),
        ("deck.xlsx", b"PK\x03\x04 not a workbook", "import_invalid_file"),
        ("deck.txt", b"1 Opt\xff\n", "import_invalid_encoding"),
    ],
)
def test_unsupported_or_malformed_files_get_a_safe_4xx(
    catalog: Catalog, filename: str, data: bytes, code: str
) -> None:
    response = _post_file(data, filename)

    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == code
    assert "Opt" not in error["message"]


def test_missing_worksheet_index_is_a_safe_4xx(catalog: Catalog) -> None:
    response = _post_file(workbooks.multi_sheet(), "deck.xlsx", worksheet=9)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "import_invalid_sheet"


def test_file_over_the_limit_is_rejected_while_streaming(
    catalog: Catalog, parse_calls: list[object]
) -> None:
    response = _post_file(b"x" * (limits.MAX_FILE_BYTES + 1), "deck.txt")

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "import_too_large"
    assert parse_calls == []


def test_a_file_at_the_limit_is_previewed(catalog: Catalog) -> None:
    # Guard for the app-wide body cap (#310): it sits above the 5 MB file limit.
    data = b"1 Opt\n".ljust(limits.MAX_FILE_BYTES, b" ")

    preview = _preview(_post_file(data, "deck.txt"))

    assert [row["card_name"] for row in preview["rows"]] == ["Opt"]


def _request(receive: Receive) -> Request:
    # TestClient buffers the whole body first, so these tests call the route directly.
    return Request({"type": "http", "method": "POST", "headers": [], "query_string": b""}, receive)


def test_file_body_stops_at_the_chunk_that_crosses_the_limit(
    catalog: Catalog, parse_calls: list[object]
) -> None:
    chunk = b"x" * (limits.MAX_FILE_BYTES // 4 + 1)  # each under the cap; the fourth crosses it
    pulled = 0

    async def receive() -> Message:
        nonlocal pulled
        pulled += 1
        return {"type": "http.request", "body": chunk, "more_body": True}

    with pytest.raises(ApiError) as caught:
        asyncio.run(
            routes.preview_file_import(
                _request(receive),
                ImportDestination.PROFILE_VAULT,
                filename="deck.txt",
                worksheet=None,
                context=_verified_context(permissions=BOTH_PERMISSIONS),
                db=catalog.db,
            )
        )

    assert (caught.value.status_code, caught.value.code) == (413, "import_too_large")
    assert pulled == 4
    assert parse_calls == []


def test_file_preview_checks_the_permission_before_reading_the_body(
    catalog: Catalog, parse_calls: list[object]
) -> None:
    async def receive() -> Message:
        raise AssertionError("the request body was read")

    with pytest.raises(ApiError) as caught:
        asyncio.run(
            routes.preview_file_import(
                _request(receive),
                ImportDestination.PROFILE_DECK,
                filename="deck.txt",
                worksheet=None,
                context=_verified_context(permissions=("profile_vault.write",)),
                db=catalog.db,
            )
        )

    assert (caught.value.status_code, caught.value.code) == (403, "permission_required")
    assert parse_calls == []


def test_three_workbook_previews_at_once_parse_at_most_two_together(
    catalog: Catalog, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Fresh slots: an asyncio.Semaphore binds to the first event loop that waits on it.
    monkeypatch.setattr(
        routes, "_import_parse_slots", asyncio.Semaphore(routes.IMPORT_PARSE_MAX_CONCURRENCY)
    )
    lock = threading.Lock()
    active = peak = 0

    def slow_parse(**kwargs: Any) -> Any:
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.05)
        with lock:
            active -= 1
        return parse_import_source(**kwargs)

    monkeypatch.setattr(routes, "parse_import_source", slow_parse)
    workbook = workbooks.single_sheet()

    async def receive() -> Message:
        return {"type": "http.request", "body": workbook, "more_body": False}

    async def preview_three() -> list[Any]:
        return await asyncio.gather(
            *(
                routes.preview_file_import(
                    _request(receive),
                    ImportDestination.PROFILE_VAULT,
                    filename="collection.xlsx",
                    worksheet=None,
                    context=_verified_context(permissions=BOTH_PERMISSIONS),
                    db=catalog.db,
                )
                for _ in range(3)
            )
        )

    envelopes = asyncio.run(preview_three())

    # The third request waits for a slot instead of holding a third workbook in memory (#584).
    assert routes.IMPORT_PARSE_MAX_CONCURRENCY == 2
    assert peak == 2
    assert [envelope.preview.total_rows for envelope in envelopes] == [5, 5, 5]


# #923: a preview holds its slot through the card lookup and the answer build, and an export
# build takes one of the same slots (AID-997).


@pytest.fixture
def slots(monkeypatch: pytest.MonkeyPatch) -> asyncio.Semaphore:
    # Fresh slots: an asyncio.Semaphore binds to the first event loop that waits on it.
    fresh = asyncio.Semaphore(routes.IMPORT_PARSE_MAX_CONCURRENCY)
    monkeypatch.setattr(routes, "_import_parse_slots", fresh)
    return fresh


def _no_rows(**kwargs: Any) -> ParseResult:
    return ParseResult(kind=kwargs["kind"], rows=())


async def _text_preview(catalog: Catalog) -> Any:
    return await routes._preview(catalog.db, ImportDestination.PROFILE_VAULT, text="1 Opt")


async def _until_threads_end() -> None:
    """Wait for the worker-thread tasks a cancelled request left running, and their callbacks."""
    if pending := asyncio.all_tasks() - {asyncio.current_task()}:
        await asyncio.wait(pending)
    await asyncio.sleep(0)


def test_four_previews_at_once_look_up_cards_at_most_two_together(
    catalog: Catalog, slots: asyncio.Semaphore, monkeypatch: pytest.MonkeyPatch
) -> None:
    active = peak = 0

    async def slow_lookup(*args: Any, **kwargs: Any) -> tuple[()]:
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.1)
        active -= 1
        return ()

    monkeypatch.setattr(routes, "parse_import_source", _no_rows)
    monkeypatch.setattr(routes, "resolve_for_destination", slow_lookup)

    async def preview_four() -> list[Any]:
        return await asyncio.gather(*(_text_preview(catalog) for _ in range(4)))

    envelopes = asyncio.run(preview_four())

    assert peak <= routes.IMPORT_PARSE_MAX_CONCURRENCY
    assert [envelope.preview.status for envelope in envelopes] == ["ready"] * 4


def test_a_preview_cancelled_during_the_parse_frees_its_slot_when_the_parse_ends(
    catalog: Catalog, slots: asyncio.Semaphore, monkeypatch: pytest.MonkeyPatch
) -> None:
    parsing, finish = threading.Event(), threading.Event()

    def blocked_parse(**kwargs: Any) -> ParseResult:
        parsing.set()
        finish.wait(5)
        return _no_rows(**kwargs)

    monkeypatch.setattr(routes, "parse_import_source", blocked_parse)

    async def cancel_mid_parse() -> tuple[int, int]:
        request = asyncio.create_task(_text_preview(catalog))
        await asyncio.to_thread(parsing.wait, 5)
        request.cancel()
        with pytest.raises(asyncio.CancelledError):
            await request
        held = slots._value
        finish.set()
        await _until_threads_end()
        return held, slots._value

    # A thread cannot be stopped: its slot stays taken until the parse ends, then frees once.
    assert asyncio.run(cancel_mid_parse()) == (1, routes.IMPORT_PARSE_MAX_CONCURRENCY)


def test_a_preview_cancelled_during_the_card_lookup_frees_its_slot(
    catalog: Catalog, slots: asyncio.Semaphore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(routes, "parse_import_source", _no_rows)

    async def cancel_mid_lookup() -> tuple[int, int]:
        looking = asyncio.Event()

        async def endless_lookup(*args: Any, **kwargs: Any) -> tuple[()]:
            looking.set()
            await asyncio.Event().wait()
            return ()

        monkeypatch.setattr(routes, "resolve_for_destination", endless_lookup)
        request = asyncio.create_task(_text_preview(catalog))
        await looking.wait()
        held = slots._value
        request.cancel()
        with pytest.raises(asyncio.CancelledError):
            await request
        return held, slots._value

    assert asyncio.run(cancel_mid_lookup()) == (1, routes.IMPORT_PARSE_MAX_CONCURRENCY)


async def _no_audit(*args: Any, **kwargs: Any) -> None:
    return None


def _export_file(*args: Any, **kwargs: Any) -> ExportFile:
    return ExportFile("psl-vault.csv", "text/csv; charset=utf-8", b"", 0)


async def _export() -> Response:
    async def commit() -> None:
        return None

    async def receive() -> Message:
        raise AssertionError("an export reads no request body")

    async with routes._ImportSlot() as slot:
        return await routes._export_file(
            slot,
            cast(AsyncSession, SimpleNamespace(commit=commit)),
            _request(receive),
            _verified_context(),
            rows=[],
            export_format=ExportFormat.CSV,
            title="PSL Vault",
            deck=False,
            action="profile.vault_export",
            resource_type="user",
            resource_id=uuid.uuid4(),
        )


def test_four_exports_at_once_build_at_most_two_together(
    slots: asyncio.Semaphore, monkeypatch: pytest.MonkeyPatch
) -> None:
    lock = threading.Lock()
    active = peak = 0

    def slow_build(*args: Any, **kwargs: Any) -> ExportFile:
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.2)
        with lock:
            active -= 1
        return _export_file()

    monkeypatch.setattr(routes, "build_export", slow_build)
    monkeypatch.setattr(routes, "write_audit_event", _no_audit)

    async def export_four() -> list[Response]:
        return await asyncio.gather(*(_export() for _ in range(4)))

    responses = asyncio.run(export_four())

    assert peak <= routes.IMPORT_PARSE_MAX_CONCURRENCY
    assert [response.status_code for response in responses] == [200] * 4


def test_an_export_cancelled_mid_build_frees_its_slot_when_the_build_ends(
    slots: asyncio.Semaphore, monkeypatch: pytest.MonkeyPatch
) -> None:
    building, finish = threading.Event(), threading.Event()

    def blocked_build(*args: Any, **kwargs: Any) -> ExportFile:
        building.set()
        finish.wait(5)
        return _export_file()

    monkeypatch.setattr(routes, "build_export", blocked_build)
    monkeypatch.setattr(routes, "write_audit_event", _no_audit)

    async def cancel_mid_build() -> tuple[int, int]:
        request = asyncio.create_task(_export())
        await asyncio.to_thread(building.wait, 5)
        request.cancel()
        with pytest.raises(asyncio.CancelledError):
            await request
        held = slots._value
        finish.set()
        await _until_threads_end()
        return held, slots._value

    assert asyncio.run(cancel_mid_build()) == (1, routes.IMPORT_PARSE_MAX_CONCURRENCY)


@pytest.mark.parametrize("destination", ["profile_vault", "season_weekly_add"])
def test_a_preview_waits_for_an_import_slot_with_no_read_transaction_open(
    catalog: Catalog,
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    destination: str,
) -> None:
    weekly_add = destination == "season_weekly_add"
    season_id = request.getfixturevalue("season").id if weekly_add else None
    slots = SlotsThatSeeTransactions(catalog.session)
    monkeypatch.setattr(routes, "_import_parse_slots", slots)

    _preview(_post_text(destination, "1 Opt", season_id=season_id))
    _preview(_post_file(b"1 Opt\n", "cards.txt", destination=destination, season_id=season_id))

    # Slot, then connection: a request never waits for a slot holding a pool connection that
    # the two slot holders need for their card lookups (#923).
    assert slots.transaction_open == [False, False]


def test_a_preview_reads_only_the_card_columns_its_answer_shows(catalog: Catalog) -> None:
    grouped = _set_record(
        code="grp",
        name="Grouped Set",
        released_at=date(2024, 2, 9),
        arena_code="ags",
        icon_svg_uri="https://svgs.scryfall.io/sets/grp.svg",
        group_code="blk",
        group_name="Block",
    )
    later = _set_record(
        code="ltr",
        name="Later Set",
        released_at=date(2025, 8, 1),
        icon_svg_uri="https://svgs.scryfall.io/sets/ltr.svg",
        group_code="ltr",
        group_name="Later Set",
    )
    sets = {grouped.id: grouped, later.id: later}
    growth = _printing(grouped.id, "5", "Giant Growth")
    shock = _printing(grouped.id, "7", "Shock")
    later_shock = _printing(later.id, "8", "Shock")
    giant = _printing(later.id, "9", "Bonecrusher Giant // Stomp")
    giant.layout = "adventure"
    for card, rarity in ((growth, "common"), (shock, "uncommon"), (later_shock, "rare")):
        card.rarity, card.finishes = rarity, ["nonfoil", "foil"]
    giant.rarity = "mythic"
    catalog.session.add_all([grouped, later])
    catalog.session.flush()
    catalog.session.add_all([growth, shock, later_shock, giant])
    catalog.session.commit()
    catalog.session.expunge_all()
    body = (
        "Quantity,Name,Set code,Collector number,Scryfall ID\n"
        f"1,Giant Growth,,,{growth.scryfall_id}\n"
        "1,Shock,GRP,7,\n"
        "1,Shock,AGS,7,\n"
        "1,Shock,,,\n"
        "1,Bonecrusher Giant,,,\n"
    )

    def shown(card: CardPrinting) -> dict[str, Any]:
        result = CardSearchResult(card=card, set_record=sets[card.set_id])
        return ImportPrintingSummary.from_result(result).model_dump(mode="json")

    catalog.statements.clear()
    preview = _preview(_post_file(body.encode(), "cards.csv"))

    # The answer shows every field of the fully loaded printings (#923: byte for byte).
    rows = preview["rows"]
    assert [row["status"] for row in rows] == ["exact", "exact", "exact", "ambiguous", "exact"]
    assert [row["printing"] for row in rows] == [
        shown(growth),
        shown(shock),
        shown(shock),
        None,
        shown(giant),
    ]
    assert preview["candidate_sets"] == [[shown(later_shock), shown(shock)]]
    # The lookups read only the columns the answer shows or the match needs, not whole rows.
    needed = {
        "card_printings": {
            *("id", "scryfall_id", "set_id", "name", "search_name", "collector_number"),
            *("rarity", "finishes", "layout", "is_allowed_for_beta"),
        },
        "scryfall_sets": {
            *("id", "code", "arena_code", "mtgo_code", "name", "released_at"),
            *("icon_svg_uri", "group_code", "group_name", "is_allowed_for_beta"),
        },
    }
    read = {
        (table, column)
        for statement in catalog.statements
        for table, column in re.findall(r"\b(card_printings|scryfall_sets)\.(\w+)", statement)
    }
    assert {(table, column) for table, column in read if column not in needed[table]} == set()


def test_text_over_the_limit_is_rejected(catalog: Catalog) -> None:
    response = _post_text(body="x" * (limits.MAX_TEXT_BYTES + 1))

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "import_too_large"


def test_unknown_destination_is_a_validation_error(catalog: Catalog) -> None:
    assert _post_text("season_pool").status_code == 422
    assert _post_file(b"1 Opt\n", "deck.txt", destination="season_pool").status_code == 422


def test_preview_requires_authentication(catalog: Catalog) -> None:
    del app.dependency_overrides[require_verified_user]

    for response in (_post_text(), _post_file(b"1 Opt\n", "deck.txt")):
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "unauthenticated"


def test_preview_requires_a_verified_email(catalog: Catalog) -> None:
    del app.dependency_overrides[require_verified_user]
    unverified = _verified_context(user=_user(email_verified_at=None))
    app.dependency_overrides[get_current_auth_context] = lambda: unverified

    for response in (_post_text(), _post_file(b"1 Opt\n", "deck.txt")):
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "email_verification_required"


@pytest.mark.parametrize(
    ("destination", "granted"),
    [
        ("profile_vault", "profile_decks.write"),
        ("profile_deck", "profile_vault.write"),
        ("season_weekly_add", "profile_vault.write"),
    ],
)
def test_preview_requires_the_destination_write_permission(
    catalog: Catalog, parse_calls: list[object], destination: str, granted: str
) -> None:
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=(granted,)
    )

    for response in (
        _post_text(destination),
        _post_file(b"1 Opt\n", "deck.txt", destination=destination),
    ):
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "permission_required"
    assert parse_calls == []


def _snapshot(session: Session) -> dict[str, list[Any]]:
    return {
        table: list(session.execute(text(f'SELECT * FROM "{table}" ORDER BY id')).all())
        for table in WRITE_TABLES
    }


def test_preview_never_changes_the_vault_decks_or_season_pools(catalog: Catalog) -> None:
    session = catalog.session
    user_id = _uuid_sql(uuid.uuid4())
    card_id = _uuid_sql(catalog.printings["opt"].id)
    deck_id = _uuid_sql(uuid.uuid4())
    _insert_sqlite_row(
        session,
        "profile_vault_entries",
        id=_uuid_sql(uuid.uuid4()),
        user_id=user_id,
        card_printing_id=card_id,
        personal_quantity=2,
    )
    _insert_sqlite_row(session, "profile_decks", id=deck_id, user_id=user_id, name="Deck")
    _insert_sqlite_row(
        session,
        "profile_deck_cards",
        id=_uuid_sql(uuid.uuid4()),
        profile_deck_id=deck_id,
        card_printing_id=card_id,
    )
    _insert_sqlite_row(
        session,
        "season_card_pool_entries",
        id=_uuid_sql(uuid.uuid4()),
        user_id=user_id,
        card_printing_id=card_id,
    )
    session.commit()
    before = _snapshot(session)
    catalog.statements.clear()

    for destination in ("profile_vault", "profile_deck"):
        _preview(_post_text(destination))
        _preview(_post_file(b"Name,Quantity\nOpt,1\n", "cards.csv", destination=destination))
        _preview(_post_file(workbooks.multi_sheet(), "deck.xlsx", destination=destination))

    assert catalog.statements
    assert all(statement.lstrip().upper().startswith("SELECT") for statement in catalog.statements)
    assert catalog.db.added == []
    # One commit per request: the limiter ending auth's read transaction (AID-077), with
    # nothing added or flushed to commit.
    assert catalog.db.commit_count == 6
    assert catalog.db.flush_count == 0
    assert _snapshot(session) == before
    assert all(before[table] for table in WRITE_TABLES)


# Size (#950): a preview runs the same statements for one row or 1,000, and its answer stays
# small at the row cap. A 10,000-line preview answered 21 MiB on the audit's data (#923).


def _lines(count: int, kind: str = "both") -> str:
    """Rows a real list mixes: names only and set and number hints, none known here."""
    return "".join(
        f"1 Card Number {line}\n"
        if kind == "names" or (kind == "both" and line % 2)
        else f"1 Opt (NEW) {line + 100}\n"
        for line in range(count)
    )


def _preview_statements(catalog: Catalog, post: Any, kind: str, count: int) -> int:
    body = _lines(count, kind)
    catalog.statements.clear()
    preview = _preview(post(body))
    assert len(preview["rows"]) == count
    return len(catalog.statements)


@pytest.mark.parametrize("kind", ["names", "printings"])
@pytest.mark.parametrize(
    "post",
    [
        lambda body: _post_text("profile_vault", body),
        lambda body: _post_file(body.encode(), "cards.txt", destination="profile_deck"),
    ],
    ids=["text", "file"],
)
def test_a_preview_runs_the_same_statements_for_one_row_or_a_thousand(
    catalog: Catalog, post: Any, kind: str
) -> None:
    assert _preview_statements(catalog, post, kind, 1) == _preview_statements(
        catalog, post, kind, 1_000
    )


class AnswerTooLarge(Exception):
    """Raised only at the answer-size comparison, so the strict xfail for #983 never hides a
    refused or cut-short preview: those stay plain assertions."""


@pytest.mark.xfail(
    strict=True,
    raises=AnswerTooLarge,
    reason="#983: a preview at the 10,000-row cap answers about 21 MiB",
)
def test_a_preview_at_the_row_cap_answers_under_two_mib(catalog: Catalog) -> None:
    response = _post_text("profile_vault", _lines(limits.MAX_ROWS))

    assert len(_preview(response)["rows"]) == 10_000
    # Twice the largest text a preview takes (1 MiB): #950's chosen bound (#983).
    if len(response.content) > 2 * 1024 * 1024:
        raise AnswerTooLarge(f"{len(response.content):,} bytes")


def test_openapi_documents_the_raw_file_body() -> None:
    operation = app.openapi()["paths"][FILE_URL]["post"]

    assert operation["requestBody"]["required"] is True
    assert list(operation["requestBody"]["content"]) == ["application/octet-stream"]
    assert {parameter["name"] for parameter in operation["parameters"]} == {
        "destination",
        "filename",
        "worksheet",
        "season_id",
    }


@dataclass(frozen=True)
class WeeklyAddSeason:
    id: uuid.UUID
    member: User
    printings: dict[str, CardPrinting]


@pytest.fixture
def season(catalog: Catalog) -> WeeklyAddSeason:
    """An active season on the catalog's New Set, with an additional Extra Set (#248)."""
    session = catalog.session
    extra = _set_record(code="ext", name="Extra Set", released_at=date(2024, 1, 1))
    member = _user()
    record = _season(catalog.printings["opt"].set_id, member.id, status=SeasonStatus.ACTIVE)
    printings = {
        "counterspell": _printing(extra.id, "5", "Counterspell"),
        "bolt_extra": _printing(extra.id, "6", "Lightning Bolt"),
    }
    session.add_all([extra, record])
    session.flush()
    session.add_all(
        [
            *printings.values(),
            SeasonAdditionalSet(season_id=record.id, set_id=extra.id, position=0),
            SeasonParticipant(
                season_id=record.id,
                user_id=member.id,
                role=SeasonParticipantRole.MEMBER,
                status=SeasonParticipantStatus.ACTIVE,
                joined_via="invite",
            ),
        ]
    )
    session.commit()
    session.expunge_all()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_vault.write",), user=member
    )
    return WeeklyAddSeason(id=record.id, member=member, printings=printings)


WEEKLY_ADD = "4 Lightning Bolt\n1 Opt\n2 Counterspell\n1 Pyroblast\n"
NOT_IN_SEASON = {"code": "import_printing_not_in_season", "message": "Not in this season's sets."}


def test_weekly_add_text_preview_matches_only_the_season_sets(
    catalog: Catalog, season: WeeklyAddSeason
) -> None:
    catalog.statements.clear()

    preview = _preview(_post_text("season_weekly_add", WEEKLY_ADD, season_id=season.id))

    assert preview["destination"] == "season_weekly_add"
    assert preview["counts"] == _counts(exact=2, ambiguous=1, unresolved=1)
    bolt, opt, counterspell, pyroblast = preview["rows"]
    assert bolt["section"] == "collection"
    # Ambiguous names offer only season printings: the Old Set bolt is never a candidate.
    assert bolt["status"] == "ambiguous"
    assert bolt["printing"] is None
    assert bolt["candidate_count"] == 2
    assert [candidate["id"] for candidate in _candidates(preview, bolt)] == [
        str(catalog.printings["bolt_new"].id),
        str(season.printings["bolt_extra"].id),
    ]
    # The primary set and the additional set both count.
    assert opt["printing"]["id"] == str(catalog.printings["opt"].id)
    assert counterspell["printing"]["id"] == str(season.printings["counterspell"].id)
    assert pyroblast["status"] == "unresolved"
    assert pyroblast["printing"] is None
    assert pyroblast["issue"] == NOT_IN_SEASON
    # Preview only: nothing is written to the season pool or anywhere else.
    assert all(statement.lstrip().upper().startswith("SELECT") for statement in catalog.statements)
    assert catalog.db.added == []
    assert catalog.db.flush_count == 0


def test_weekly_add_file_preview_matches_only_the_season_sets(
    catalog: Catalog, season: WeeklyAddSeason
) -> None:
    data = b"Name,Quantity,Set,Collector Number\nPyroblast,1,old,4\nCounterspell,2,ext,5\n"

    preview = _preview(
        _post_file(data, "cards.csv", destination="season_weekly_add", season_id=season.id)
    )

    assert preview["destination"] == "season_weekly_add"
    pyroblast, counterspell = preview["rows"]
    assert (pyroblast["status"], pyroblast["issue"]) == ("unresolved", NOT_IN_SEASON)
    assert counterspell["status"] == "exact"
    assert counterspell["printing"]["id"] == str(season.printings["counterspell"].id)


def test_weekly_add_preview_needs_a_season_id(
    catalog: Catalog, season: WeeklyAddSeason, parse_calls: list[object]
) -> None:
    for response in (
        _post_text("season_weekly_add", WEEKLY_ADD),
        _post_file(b"1 Opt\n", "deck.txt", destination="season_weekly_add"),
    ):
        assert response.status_code == 422
        assert response.json()["error"]["code"] == "import_season_required"
    assert parse_calls == []


def test_weekly_add_preview_is_not_found_for_a_non_member(
    catalog: Catalog, season: WeeklyAddSeason, parse_calls: list[object]
) -> None:
    outsider = _verified_context(permissions=("season_vault.write",))
    app.dependency_overrides[require_verified_user] = lambda: outsider

    for season_id in (season.id, uuid.uuid4()):
        for response in (
            _post_text("season_weekly_add", WEEKLY_ADD, season_id=season_id),
            _post_file(
                b"1 Opt\n", "deck.txt", destination="season_weekly_add", season_id=season_id
            ),
        ):
            assert response.status_code == 404
            assert response.json()["error"]["code"] == "card_pool_not_found"
    assert parse_calls == []


def test_weekly_add_file_preview_checks_the_membership_before_reading_the_body(
    catalog: Catalog, season: WeeklyAddSeason, parse_calls: list[object]
) -> None:
    async def receive() -> Message:
        raise AssertionError("the request body was read")

    with pytest.raises(ApiError) as caught:
        asyncio.run(
            routes.preview_file_import(
                _request(receive),
                ImportDestination.SEASON_WEEKLY_ADD,
                filename="deck.txt",
                worksheet=None,
                season_id=season.id,
                # The write permission, but neither an active member nor an admin (D-040).
                context=_verified_context(permissions=("season_vault.write",)),
                db=catalog.db,
            )
        )

    assert (caught.value.status_code, caught.value.code) == (404, "card_pool_not_found")
    assert parse_calls == []


def test_weekly_add_preview_is_open_to_an_admin_outside_the_season(
    catalog: Catalog, season: WeeklyAddSeason
) -> None:
    admin = _verified_context(roles=(GlobalRole.ADMIN,), permissions=("season_vault.write",))
    app.dependency_overrides[require_verified_user] = lambda: admin

    preview = _preview(_post_text("season_weekly_add", WEEKLY_ADD, season_id=season.id))

    assert preview["rows"][3]["issue"] == NOT_IN_SEASON
