"""Profile Vault import commit API (#112, AID-056): reviewed rows merge into the
caller's own Vault, all of them or none.

Route tests run on SQLite, like the preview's. The PostgreSQL behaviour (row locks,
concurrent commits, rollback of flushed writes) is in tests/integration/test_postgres.py.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Generator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, func, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool
from starlette.types import Message

from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.audit.service import AuditWriteError, write_audit_event
from app.modules.auth.dependencies import get_current_auth_context, require_verified_user
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.imports import limits, routes
from app.modules.imports.exports import ExportFormat, ExportRow, build_export
from app.modules.seasons.models import Season
from app.modules.users.models import User
from app.modules.vault import profile_vault
from app.modules.vault.models import ProfileVaultEntry, SeasonCardPoolEntry
from tests.support.import_fakes import FakeImportRateLimiter
from tests.support.season_api_fixtures import (
    SQLiteSeasonSession,
    _create_cancel_cleanup_sqlite_tables,
    _set_record,
    _user,
    _verified_context,
)

URL = "/api/v1/imports/commit/profile-vault"
NO_CHANGES = "No changes were made."
SEEDED_AT = datetime(2026, 11, 1, 12, 0, tzinfo=UTC)
Quantities = dict[tuple[uuid.UUID, uuid.UUID], tuple[int, int]]


class OrmSession(SQLiteSeasonSession):
    # The base helper only records added rows; the commit needs them stored.
    def add(self, value: object) -> None:
        self.session.add(value)

    async def flush(self) -> None:
        self.session.flush()


@dataclass(frozen=True)
class Vault:
    session: Session
    user: User
    other: User
    printings: dict[str, CardPrinting]


def _printing(
    set_id: uuid.UUID, collector_number: str, name: str, **overrides: Any
) -> CardPrinting:
    values: dict[str, Any] = {
        "id": uuid.uuid4(),
        "scryfall_id": uuid.uuid4(),
        "set_id": set_id,
        "name": name,
        "search_name": name.casefold(),
        "collector_number": collector_number,
        "colors": [],
        "color_identity": [],
        "keywords": [],
        "image_uris": {},
        "legalities": {},
        "games": ["paper"],
        "finishes": ["nonfoil"],
        "is_allowed_for_beta": True,
    }
    values.update(overrides)
    return CardPrinting(**values)


def _entry(user: User, printing: CardPrinting, personal: int, floor: int = 0) -> ProfileVaultEntry:
    return ProfileVaultEntry(
        id=uuid.uuid4(),
        user_id=user.id,
        card_printing_id=printing.id,
        personal_quantity=personal,
        season_floor_quantity=floor,
        # The SQLite tables have no server defaults.
        created_at=SEEDED_AT,
        updated_at=SEEDED_AT,
    )


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    limiter = FakeImportRateLimiter()
    app.dependency_overrides[routes.get_import_rate_limiter] = lambda: limiter
    yield
    app.dependency_overrides.clear()


@pytest.fixture
def vault() -> Generator[Vault]:
    shown = _set_record(code="new", name="New Set")
    hidden = _set_record(code="hid", name="Hidden Set", is_allowed_for_beta=False)
    printings = {
        "opt": _printing(shown.id, "1", "Opt"),
        "bolt": _printing(shown.id, "2", "Lightning Bolt"),
        "pyroblast": _printing(shown.id, "3", "Pyroblast"),
        "not_allowed": _printing(shown.id, "4", "Banned Card", is_allowed_for_beta=False),
        "hidden_set": _printing(hidden.id, "5", "Hidden Card"),
    }
    user = _user()
    other = _user(email="other@example.com", username="other")
    engine = create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    )
    with Session(engine, expire_on_commit=False) as session:
        _create_cancel_cleanup_sqlite_tables(
            session,
            models=(
                ScryfallSet,
                CardPrinting,
                User,
                ProfileVaultEntry,
                # The Vault read lists each card's holds by running season.
                Season,
                SeasonCardPoolEntry,
                AuditLog,
            ),
        )
        session.add_all([shown, hidden, user, other])
        session.flush()
        session.add_all(printings.values())
        session.flush()
        session.add_all(
            [
                _entry(user, printings["opt"], personal=2, floor=4),
                _entry(user, printings["pyroblast"], personal=1),
                _entry(other, printings["opt"], personal=7),
                SeasonCardPoolEntry(
                    id=uuid.uuid4(),
                    season_id=uuid.uuid4(),
                    user_id=user.id,
                    card_printing_id=printings["opt"].id,
                    quantity=3,
                ),
            ]
        )
        session.commit()
        session.expunge_all()
        app.dependency_overrides[get_db_session] = lambda: OrmSession(session)
        app.dependency_overrides[require_verified_user] = lambda: _verified_context(
            user=user, permissions=("profile_vault.write",)
        )
        yield Vault(session=session, user=user, other=other, printings=printings)
    engine.dispose()


def _row(printing: CardPrinting, quantity: int, line_number: int | None = None) -> dict[str, Any]:
    row: dict[str, Any] = {"card_printing_id": str(printing.id), "quantity": quantity}
    if line_number is not None:
        row["line_number"] = line_number
    return row


def _commit(*rows: dict[str, Any], request_id: str = "req-112") -> Any:
    return TestClient(app).post(
        URL, json={"rows": list(rows)}, headers={"x-request-id": request_id}
    )


def _quantities(session: Session) -> Quantities:
    rows = session.execute(
        select(
            ProfileVaultEntry.user_id,
            ProfileVaultEntry.card_printing_id,
            ProfileVaultEntry.personal_quantity,
            ProfileVaultEntry.season_floor_quantity,
        )
    ).all()
    return {(user_id, card_id): (personal, floor) for user_id, card_id, personal, floor in rows}


def _audits(session: Session) -> list[tuple[str, AuditOutcome, str | None, dict[str, Any]]]:
    return [
        (audit.action, audit.outcome, audit.request_id, audit.metadata_json)
        for audit in session.scalars(select(AuditLog))
    ]


def _assert_rejected(
    vault: Vault,
    response: Any,
    before: Quantities,
    *,
    code: str,
    status_code: int = 422,
    line_numbers: list[int] | None = None,
) -> None:
    assert response.status_code == status_code, response.text
    error = response.json()["error"]
    assert error["code"] == code
    assert error["message"].endswith(NO_CHANGES)
    assert error.get("details") == (
        None if line_numbers is None else {"line_numbers": line_numbers}
    )
    assert _quantities(vault.session) == before
    assert [
        (action, outcome, metadata["reason"])
        for action, outcome, _, metadata in _audits(vault.session)
    ] == [("user.profile_vault_import", AuditOutcome.FAILED, code)]


def test_reviewed_rows_add_to_personal_quantities_and_keep_the_season_floor(vault: Vault) -> None:
    opt, bolt, pyroblast = (vault.printings[key] for key in ("opt", "bolt", "pyroblast"))
    response = TestClient(app).post(
        URL,
        json={
            # The request names no owner or season, and the server reads nothing else from a row.
            "user_id": str(vault.other.id),
            "season_id": str(uuid.uuid4()),
            "rows": [
                {**_row(opt, 3), "season_floor_quantity": 99, "personal_quantity": 50, "name": "X"},
                _row(bolt, 1),
            ],
        },
    )

    assert response.status_code == 200, response.text
    items = {item["card"]["id"]: item for item in response.json()["vault"]["items"]}
    assert {
        card_id: (item["personal_quantity"], item["season_floor_quantity"], item["total_quantity"])
        for card_id, item in items.items()
    } == {str(opt.id): (5, 4, 9), str(bolt.id): (1, 0, 1), str(pyroblast.id): (1, 0, 1)}
    assert items[str(opt.id)]["card"]["name"] == "Opt"
    assert _quantities(vault.session) == {
        (vault.user.id, opt.id): (5, 4),
        (vault.user.id, bolt.id): (1, 0),
        (vault.user.id, pyroblast.id): (1, 0),
        (vault.other.id, opt.id): (7, 0),
    }
    assert vault.session.scalar(select(func.sum(SeasonCardPoolEntry.quantity))) == 3


def test_duplicate_rows_for_one_printing_are_summed_before_the_merge(vault: Vault) -> None:
    opt = vault.printings["opt"]

    response = _commit(_row(opt, 1, line_number=1), _row(opt, 2, line_number=4))

    assert response.status_code == 200, response.text
    assert _quantities(vault.session)[(vault.user.id, opt.id)] == (5, 4)


def test_a_rows_finish_is_kept_and_a_missing_or_impossible_one_takes_the_preferred_finish(
    vault: Vault,
) -> None:
    opt = vault.printings["opt"]
    set_id = opt.set_id
    two_finishes = _printing(set_id, "10", "Shock", finishes=["nonfoil", "foil"])
    foil_first = _printing(set_id, "11", "Spark", finishes=["etched", "foil"])
    no_finishes = _printing(set_id, "12", "Ember", finishes=[])
    vault.session.add_all([two_finishes, foil_first, no_finishes])
    vault.session.commit()

    def hinted(printing: CardPrinting, quantity: int, hint: str | None) -> dict[str, Any]:
        return {**_row(printing, quantity), "finish_hint": hint}

    response = _commit(
        hinted(two_finishes, 2, "foil"),
        hinted(two_finishes, 1, None),
        # Rows for one printing and finish are summed.
        hinted(two_finishes, 1, "foil"),
        # A finish the printing doesn't come in: its preferred one, foil before etched.
        hinted(foil_first, 1, "nonfoil"),
        hinted(foil_first, 1, "etched"),
        hinted(no_finishes, 1, "foil"),
        # Opt comes in nonfoil only, so its foil and etched copies join the saved nonfoil row.
        hinted(opt, 1, "foil"),
        hinted(opt, 1, "etched"),
    )

    assert response.status_code == 200, response.text
    rows = vault.session.execute(
        select(
            ProfileVaultEntry.card_printing_id,
            ProfileVaultEntry.finish,
            ProfileVaultEntry.personal_quantity,
            ProfileVaultEntry.season_floor_quantity,
        ).where(ProfileVaultEntry.user_id == vault.user.id)
    ).all()
    assert {(card_id, finish.value): (personal, floor) for card_id, finish, personal, floor in rows} == {
        (opt.id, "nonfoil"): (4, 4),
        (vault.printings["pyroblast"].id, "nonfoil"): (1, 0),
        (two_finishes.id, "foil"): (3, 0),
        (two_finishes.id, "nonfoil"): (1, 0),
        (foil_first.id, "foil"): (1, 0),
        (foil_first.id, "etched"): (1, 0),
        (no_finishes.id, "nonfoil"): (1, 0),
    }
    # The response lists each printing and finish as its own entry.
    assert sorted(
        (item["card"]["name"], item["finish"], item["personal_quantity"])
        for item in response.json()["vault"]["items"]
        if item["card"]["name"] in {"Shock", "Spark"}
    ) == [("Shock", "foil", 3), ("Shock", "nonfoil", 1), ("Spark", "etched", 1), ("Spark", "foil", 1)]


@pytest.mark.parametrize("export_format", [ExportFormat.CSV, ExportFormat.XLSX])
@pytest.mark.parametrize("quantity", [10_000, 10_001, 100_000])
def test_a_psl_vault_export_commits_back_into_an_empty_vault_with_its_totals(
    vault: Vault, export_format: ExportFormat, quantity: int
) -> None:
    # A Vault entry holds more copies than one import row may add (#816).
    set_record = vault.session.get_one(ScryfallSet, vault.printings["opt"].set_id)
    shock = _printing(set_record.id, "10", "Shock", finishes=["nonfoil", "foil"])
    vault.session.add(shock)
    vault.session.execute(delete(ProfileVaultEntry))
    vault.session.commit()
    exported = build_export(
        [
            ExportRow.of(shock, set_record, quantity, CardFinish.FOIL),
            ExportRow.of(shock, set_record, quantity - 1, CardFinish.NONFOIL),
        ],
        export_format=export_format,
        title="PSL Vault",
        deck=False,
    )

    preview = TestClient(app).post(
        "/api/v1/imports/preview/file",
        params={"destination": "profile_vault", "filename": exported.filename},
        content=exported.content,
        headers={"content-type": "application/octet-stream"},
    )
    assert preview.status_code == 200, preview.text
    rows = preview.json()["preview"]["rows"]
    assert {row["status"] for row in rows} == {"exact"}
    response = _commit(
        *(
            {
                "card_printing_id": row["printing"]["id"],
                "quantity": row["quantity"],
                "line_number": row["line_number"],
                "finish_hint": row["finish_hint"],
            }
            for row in rows
        )
    )

    assert response.status_code == 200, response.text
    stored = vault.session.execute(
        select(
            ProfileVaultEntry.user_id,
            ProfileVaultEntry.card_printing_id,
            ProfileVaultEntry.finish,
            ProfileVaultEntry.personal_quantity,
        )
    ).all()
    assert sorted(tuple(entry) for entry in stored) == [
        (vault.user.id, shock.id, CardFinish.FOIL, quantity),
        (vault.user.id, shock.id, CardFinish.NONFOIL, quantity - 1),
    ]


def test_a_commit_writes_one_summary_audit_event_without_the_card_list(vault: Vault) -> None:
    opt, bolt = vault.printings["opt"], vault.printings["bolt"]

    response = _commit(_row(opt, 3), _row(opt, 1), _row(bolt, 2), request_id="req-112-audit")

    assert response.status_code == 200, response.text
    assert _audits(vault.session) == [
        (
            "user.profile_vault_import",
            AuditOutcome.SUCCEEDED,
            "req-112-audit",
            {"printing_count": 2, "total_quantity": 6},
        )
    ]


def test_a_request_without_a_request_id_shares_a_generated_one_with_its_audit_row(
    vault: Vault,
) -> None:
    response = TestClient(app).post(URL, json={"rows": []})

    assert response.status_code == 422, response.text
    request_id = response.json()["error"].get("request_id")
    assert isinstance(request_id, str) and request_id
    assert [audit_request_id for _, _, audit_request_id, _ in _audits(vault.session)] == [
        request_id
    ]


def test_an_empty_import_is_rejected(vault: Vault) -> None:
    before = _quantities(vault.session)

    _assert_rejected(vault, _commit(), before, code="import_no_rows")


@pytest.mark.parametrize("valid_rows", [True, False], ids=["valid_rows", "empty_objects"])
def test_more_rows_than_the_import_limit_are_rejected_before_the_service_runs(
    vault: Vault, monkeypatch: pytest.MonkeyPatch, valid_rows: bool
) -> None:
    calls: list[object] = []

    async def record(*args: Any, **kwargs: Any) -> None:
        calls.append(kwargs)

    monkeypatch.setattr(limits, "MAX_ROWS", 2)
    monkeypatch.setattr("app.modules.vault.profile_vault.import_profile_vault", record)
    row = _row(vault.printings["opt"], 1) if valid_rows else {}
    before = _quantities(vault.session)

    response = _commit(row, row, row)

    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["code"] == "import_row_limit_exceeded"
    assert error["message"] == f"Import must have 2 rows or fewer. {NO_CHANGES}"
    # The count is checked before any row is validated, so no row errors come back.
    assert "details" not in error
    assert calls == []
    assert _quantities(vault.session) == before
    assert _audits(vault.session) == []


def _raw_post(chunks: list[bytes], *, content_length: int | None = None) -> tuple[int, Any, int]:
    """Drive the app with these body chunks; TestClient would buffer the whole body first.

    Returns the status, the JSON body and how many chunks the app pulled.
    """
    pulled = 0
    sent: list[Message] = []

    async def receive() -> Message:
        nonlocal pulled
        if pulled == len(chunks):
            return {"type": "http.disconnect"}
        pulled += 1
        return {
            "type": "http.request",
            "body": chunks[pulled - 1],
            "more_body": pulled < len(chunks),
        }

    async def send(message: Message) -> None:
        sent.append(message)

    headers = [(b"host", b"testserver"), (b"content-type", b"application/json")]
    if content_length is not None:
        headers.append((b"content-length", str(content_length).encode()))
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": URL,
        "raw_path": URL.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": headers,
        "server": ("testserver", 80),
        "client": ("testclient", 50000),
    }
    asyncio.run(app(scope, receive, send))
    status = next(message["status"] for message in sent if message["type"] == "http.response.start")
    body = b"".join(
        message.get("body", b"") for message in sent if message["type"] == "http.response.body"
    )
    return status, json.loads(body), pulled


def test_a_declared_length_over_the_cap_is_rejected_before_reading(vault: Vault) -> None:
    before = _quantities(vault.session)

    status, body, pulled = _raw_post([b'{"rows": []}'], content_length=limits.MAX_FILE_BYTES + 1)

    assert (status, body["error"]["code"], pulled) == (413, "import_too_large", 0)
    assert _quantities(vault.session) == before
    assert _audits(vault.session) == []


def test_a_streamed_body_over_the_cap_stops_at_the_chunk_that_crosses_it(vault: Vault) -> None:
    chunk = b" " * (limits.MAX_FILE_BYTES // 4 + 1)  # each under the cap; the fourth crosses it

    status, body, pulled = _raw_post([b'{"rows": [', *[chunk] * 6, b"]}"])

    # The opening chunk, then four padding chunks.
    assert (status, body["error"]["code"], pulled) == (413, "import_too_large", 5)
    assert _audits(vault.session) == []


def test_an_understated_length_still_stops_at_the_chunk_that_crosses_the_cap(
    vault: Vault,
) -> None:
    chunk = b" " * (limits.MAX_FILE_BYTES // 4 + 1)

    status, body, pulled = _raw_post([b'{"rows": [', *[chunk] * 6, b"]}"], content_length=10)

    assert (status, body["error"]["code"], pulled) == (413, "import_too_large", 5)
    assert _audits(vault.session) == []


def test_a_body_streamed_in_chunks_under_the_cap_is_replayed_and_committed(vault: Vault) -> None:
    opt = vault.printings["opt"]
    row = json.dumps(_row(opt, 3)).encode()

    status, body, pulled = _raw_post([b'{"rows": [', row[:20], row[20:], b"]}"])

    assert (status, pulled) == (200, 4)
    totals = {item["card"]["id"]: item["personal_quantity"] for item in body["vault"]["items"]}
    assert totals[str(opt.id)] == 5
    assert _quantities(vault.session)[(vault.user.id, opt.id)] == (5, 4)


def test_one_row_with_a_huge_ignored_field_over_the_cap_is_rejected(vault: Vault) -> None:
    row = {**_row(vault.printings["opt"], 1), "note": "x" * limits.MAX_FILE_BYTES}

    response = _commit(row)

    assert response.status_code == 413, response.text
    assert response.json()["error"]["code"] == "import_too_large"
    assert _audits(vault.session) == []


def test_a_full_pretty_printed_import_fits_under_the_cap(vault: Vault) -> None:
    opt = vault.printings["opt"]
    rows = [_row(opt, 1, line_number=line) for line in range(1, limits.MAX_ROWS + 1)]
    body = json.dumps({"rows": rows}, indent=4).encode()
    assert len(body) <= limits.MAX_FILE_BYTES

    response = TestClient(app).post(URL, content=body, headers={"content-type": "application/json"})

    assert response.status_code == 200, response.text
    assert _quantities(vault.session)[(vault.user.id, opt.id)] == (2 + limits.MAX_ROWS, 4)


@pytest.mark.parametrize(
    "body",
    [
        b'{"rows": [',
        b'{"rows": "all of them"}',
        b"{}",
        b'{"rows": [{"card_printing_id": "not-a-uuid", "quantity": 1}]}',
        b'{"rows": [{"card_printing_id": "00000000-0000-0000-0000-000000000001", "quantity": "x"}]}',
    ],
    ids=["malformed", "rows_not_a_list", "no_rows", "bad_printing_id", "bad_quantity"],
)
def test_a_malformed_or_invalid_body_is_a_safe_validation_error(vault: Vault, body: bytes) -> None:
    before = _quantities(vault.session)

    response = TestClient(app).post(URL, content=body, headers={"content-type": "application/json"})

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "validation_error"
    assert _quantities(vault.session) == before
    assert _audits(vault.session) == []


@pytest.mark.parametrize("quantity", [0, -1, limits.MAX_ROW_QUANTITY + 1])
def test_a_row_quantity_out_of_bounds_rejects_the_whole_import(vault: Vault, quantity: int) -> None:
    before = _quantities(vault.session)

    response = _commit(
        _row(vault.printings["bolt"], 1, line_number=1),
        _row(vault.printings["opt"], quantity, line_number=2),
    )

    _assert_rejected(vault, response, before, code="import_invalid_quantity", line_numbers=[2])


@pytest.mark.parametrize("printing", ["unknown", "not_allowed", "hidden_set"])
def test_an_unavailable_printing_rejects_the_whole_import(vault: Vault, printing: str) -> None:
    card_id = uuid.uuid4() if printing == "unknown" else vault.printings[printing].id
    before = _quantities(vault.session)

    response = _commit(
        _row(vault.printings["bolt"], 1, line_number=1),
        {"card_printing_id": str(card_id), "quantity": 1, "line_number": 3},
    )

    _assert_rejected(
        vault, response, before, code="import_printing_not_available", line_numbers=[3]
    )


@pytest.mark.parametrize(("added", "accepted"), [(1, True), (2, False)])
def test_an_entry_total_past_the_vault_bound_rejects_the_whole_import(
    vault: Vault, added: int, accepted: bool
) -> None:
    opt = vault.printings["opt"]
    entry = vault.session.scalars(
        select(ProfileVaultEntry).where(
            ProfileVaultEntry.user_id == vault.user.id, ProfileVaultEntry.card_printing_id == opt.id
        )
    ).one()
    # The floor is 4, so the entry totals one copy under the bound.
    entry.personal_quantity = profile_vault.MAX_PROFILE_VAULT_QUANTITY - 5
    vault.session.commit()
    before = _quantities(vault.session)

    response = _commit(
        _row(vault.printings["bolt"], 1, line_number=1), _row(opt, added, line_number=2)
    )

    if accepted:
        assert response.status_code == 200, response.text
        totals = {
            item["card"]["id"]: item["total_quantity"] for item in response.json()["vault"]["items"]
        }
        assert totals[str(opt.id)] == profile_vault.MAX_PROFILE_VAULT_QUANTITY
    else:
        _assert_rejected(
            vault, response, before, code="import_vault_quantity_exceeded", line_numbers=[2]
        )


def test_a_new_entry_past_the_vault_bound_rejects_the_whole_import(vault: Vault) -> None:
    # Bolt is not in the Vault yet; its summed rows alone pass the bound (#304).
    line_numbers = list(
        range(1, profile_vault.MAX_PROFILE_VAULT_QUANTITY // limits.MAX_ROW_QUANTITY + 2)
    )
    before = _quantities(vault.session)

    response = _commit(
        *(
            _row(vault.printings["bolt"], limits.MAX_ROW_QUANTITY, line_number=line_number)
            for line_number in line_numbers
        )
    )

    _assert_rejected(
        vault, response, before, code="import_vault_quantity_exceeded", line_numbers=line_numbers
    )


def test_a_database_failure_rolls_back_every_row(
    vault: Vault, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fail_on_success(db: Any, **kwargs: Any) -> Any:
        if kwargs["outcome"] is AuditOutcome.SUCCEEDED:
            raise AuditWriteError("Audit event could not be written.")
        return await write_audit_event(db, **kwargs)

    monkeypatch.setattr("app.modules.vault.profile_vault.write_audit_event", fail_on_success)
    before = _quantities(vault.session)

    # One row updates an entry and one inserts an entry; both writes were flushed.
    response = _commit(_row(vault.printings["opt"], 3), _row(vault.printings["bolt"], 1))

    _assert_rejected(vault, response, before, code="import_commit_failed", status_code=500)


def test_commit_requires_authentication(vault: Vault) -> None:
    del app.dependency_overrides[require_verified_user]

    response = _commit(_row(vault.printings["opt"], 1))

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthenticated"


def test_commit_requires_a_verified_email(vault: Vault) -> None:
    del app.dependency_overrides[require_verified_user]
    unverified = _verified_context(user=_user(id=vault.user.id, email_verified_at=None))
    app.dependency_overrides[get_current_auth_context] = lambda: unverified

    response = _commit(_row(vault.printings["opt"], 1))

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "email_verification_required"


def test_commit_requires_the_profile_vault_write_permission(vault: Vault) -> None:
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        user=vault.user, permissions=("profile_decks.write", "profile_vault.read")
    )
    before = _quantities(vault.session)

    response = _commit(_row(vault.printings["opt"], 1))

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"
    assert _quantities(vault.session) == before
    assert _audits(vault.session) == []


def test_openapi_commit_rows_carry_only_a_printing_quantity_line_number_and_finish_hint() -> None:
    schemas = app.openapi()["components"]["schemas"]

    assert set(schemas["ImportCommitRequest"]["properties"]) == {"rows"}
    assert set(schemas["ImportCommitRow"]["properties"]) == {
        "card_printing_id",
        "quantity",
        "line_number",
        # The file's finish (#577); the server checks it against the printing.
        "finish_hint",
    }
    assert schemas["ImportCommitRow"]["required"] == ["card_printing_id", "quantity"]
