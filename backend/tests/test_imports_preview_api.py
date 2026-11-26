"""Import preview API (#111): text and file previews that never write anything.

Route tests run on SQLite (AID-051). The engine shares one connection across
threads because TestClient runs the app in its own thread.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from dataclasses import dataclass
from datetime import date
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool
from starlette.requests import Request
from starlette.types import Message, Receive

from app.core.errors import ApiError
from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import get_current_auth_context, require_verified_user
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks.models import ProfileDeck, ProfileDeckCard
from app.modules.imports import limits, routes
from app.modules.imports.domain import ImportDestination
from app.modules.vault.models import ProfileVaultEntry, SeasonCardPoolEntry
from tests.fixtures.imports.xlsx import workbooks
from tests.support.import_fakes import FakeImportRateLimiter
from tests.support.season_api_fixtures import (
    SQLiteSeasonSession,
    _create_cancel_cleanup_sqlite_tables,
    _insert_sqlite_row,
    _set_record,
    _user,
    _uuid_sql,
    _verified_context,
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


def _post_text(destination: str = "profile_vault", body: str = PASTED) -> Any:
    return TestClient(app).post(TEXT_URL, json={"text": body, "destination": destination})


def _post_file(
    data: bytes,
    filename: str,
    *,
    destination: str = "profile_vault",
    worksheet: int | None = None,
) -> Any:
    params: dict[str, object] = {"destination": destination, "filename": filename}
    if worksheet is not None:
        params["worksheet"] = worksheet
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
    assert [candidate["id"] for candidate in bolt["candidates"]] == [
        str(catalog.printings["bolt_new"].id),
        str(catalog.printings["bolt_old"].id),
    ]
    assert bolt["candidates"][0]["set"]["code"] == "new"
    assert bolt["candidates"][0]["collector_number"] == "1"

    opt = rows[1]
    assert opt["printing"]["id"] == str(catalog.printings["opt"].id)
    assert opt["issue"] is None
    assert opt["candidates"] == []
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
    assert len(bolt["candidates"]) == 2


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
    [("profile_vault", "profile_decks.write"), ("profile_deck", "profile_vault.write")],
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


def test_openapi_documents_the_raw_file_body() -> None:
    operation = app.openapi()["paths"][FILE_URL]["post"]

    assert operation["requestBody"]["required"] is True
    assert list(operation["requestBody"]["content"]) == ["application/octet-stream"]
    assert {parameter["name"] for parameter in operation["parameters"]} == {
        "destination",
        "filename",
        "worksheet",
    }
