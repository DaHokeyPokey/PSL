"""Profile Deck import commit API (#113, AID-066): reviewed rows create one new Profile
Deck for the caller, the deck and all its cards or nothing.

Route tests run on SQLite, like the Vault commit's. The PostgreSQL behaviour (rollback
of flushed writes, ordering) is in tests/integration/test_postgres.py.
"""

from __future__ import annotations

import uuid
from collections import Counter
from collections.abc import Generator
from dataclasses import dataclass
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.audit.service import AuditWriteError, write_audit_event
from app.modules.auth.dependencies import get_current_auth_context, require_verified_user
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks import profile_decks
from app.modules.decks.models import ProfileDeck, ProfileDeckCard, SeasonDeck
from app.modules.imports import limits, routes
from app.modules.users.models import User
from app.modules.vault.models import ProfileVaultEntry
from tests.support.import_fakes import FakeImportRateLimiter
from tests.support.season_api_fixtures import (
    _create_cancel_cleanup_sqlite_tables,
    _set_record,
    _user,
    _verified_context,
)
from tests.test_imports_commit_api import NO_CHANGES, SEEDED_AT, OrmSession, _entry, _printing

URL = "/api/v1/imports/commit/profile-deck"
State = tuple[set[tuple[uuid.UUID, str, int]], Counter[tuple[uuid.UUID, uuid.UUID]], set[Any]]


@dataclass(frozen=True)
class Decks:
    session: Session
    user: User
    other: User
    printings: dict[str, CardPrinting]


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    limiter = FakeImportRateLimiter()
    app.dependency_overrides[routes.get_import_rate_limiter] = lambda: limiter
    yield
    app.dependency_overrides.clear()


@pytest.fixture
def decks() -> Generator[Decks]:
    shown = _set_record(code="new", name="New Set")
    hidden = _set_record(code="hid", name="Hidden Set", is_allowed_for_beta=False)
    printings = {
        "opt": _printing(shown.id, "1", "Opt"),
        "bolt": _printing(shown.id, "2", "Lightning Bolt"),
        "commander": _printing(shown.id, "3", "Krenko, Mob Boss"),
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
                ProfileDeck,
                ProfileDeckCard,
                SeasonDeck,
                AuditLog,
            ),
        )
        session.add_all([shown, hidden, user, other])
        session.flush()
        session.add_all(printings.values())
        session.flush()
        session.add_all(
            [
                # The user owns three Opts and nothing else.
                _entry(user, printings["opt"], personal=2, floor=1),
                _entry(other, printings["bolt"], personal=4),
                ProfileDeck(
                    id=uuid.uuid4(),
                    user_id=user.id,
                    name="Existing",
                    minimum_legal_card_count=40,
                    sort_order=0,
                    created_at=SEEDED_AT,
                    updated_at=SEEDED_AT,
                ),
            ]
        )
        session.commit()
        session.expunge_all()
        app.dependency_overrides[get_db_session] = lambda: OrmSession(session)
        app.dependency_overrides[require_verified_user] = lambda: _verified_context(
            user=user, permissions=("profile_decks.read", "profile_decks.write")
        )
        yield Decks(session=session, user=user, other=other, printings=printings)
    engine.dispose()


def _row(
    printing: CardPrinting,
    quantity: int,
    section: str = "mainboard",
    line_number: int | None = None,
) -> dict[str, Any]:
    row: dict[str, Any] = {
        "card_printing_id": str(printing.id),
        "quantity": quantity,
        "section": section,
    }
    if line_number is not None:
        row["line_number"] = line_number
    return row


def _commit(
    *rows: dict[str, Any],
    name: str = "Imported",
    minimum_legal_card_count: int = 60,
    request_id: str = "req-113",
    client: TestClient | None = None,
) -> Any:
    return (client or TestClient(app)).post(
        URL,
        json={
            "name": name,
            "minimum_legal_card_count": minimum_legal_card_count,
            "rows": list(rows),
        },
        headers={"x-request-id": request_id},
    )


def _state(session: Session) -> State:
    """The decks, deck cards and Vault entries, to show a rejected commit changed nothing."""
    deck_rows = {
        (deck.user_id, deck.name, deck.sort_order) for deck in session.scalars(select(ProfileDeck))
    }
    cards = Counter(
        (deck_id, card_id)
        for deck_id, card_id in session.execute(
            select(ProfileDeckCard.profile_deck_id, ProfileDeckCard.card_printing_id)
        )
    )
    vault = set(
        session.execute(
            select(
                ProfileVaultEntry.user_id,
                ProfileVaultEntry.card_printing_id,
                ProfileVaultEntry.personal_quantity,
                ProfileVaultEntry.season_floor_quantity,
            )
        ).all()
    )
    return deck_rows, cards, vault


def _deck_cards(session: Session, deck_id: str) -> Counter[uuid.UUID]:
    return Counter(
        session.scalars(
            select(ProfileDeckCard.card_printing_id).where(
                ProfileDeckCard.profile_deck_id == uuid.UUID(deck_id)
            )
        )
    )


def _audits(session: Session) -> list[tuple[str, AuditOutcome, str | None, dict[str, Any]]]:
    return [
        (audit.action, audit.outcome, audit.request_id, audit.metadata_json)
        for audit in session.scalars(select(AuditLog))
    ]


def _assert_rejected(
    decks: Decks,
    response: Any,
    before: State,
    *,
    code: str,
    line_numbers: list[int] | None = None,
) -> None:
    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["code"] == code
    assert error["message"].endswith(NO_CHANGES)
    assert error.get("details") == (
        None if line_numbers is None else {"line_numbers": line_numbers}
    )
    assert _state(decks.session) == before
    assert [
        (action, outcome, metadata["reason"])
        for action, outcome, _, metadata in _audits(decks.session)
    ] == [("deck.save", AuditOutcome.FAILED, code)]


def test_reviewed_mainboard_rows_create_one_deck_after_the_existing_ones(decks: Decks) -> None:
    opt, bolt = decks.printings["opt"], decks.printings["bolt"]
    vault_before = _state(decks.session)[2]

    response = TestClient(app).post(
        URL,
        json={
            # The request names no owner or season, and the server reads nothing else from a row.
            "user_id": str(decks.other.id),
            "season_id": str(uuid.uuid4()),
            "name": "  Imported  ",
            "minimum_legal_card_count": 60,
            "rows": [
                {**_row(opt, 4), "name": "Not Opt", "set_code": "xxx"},
                _row(bolt, 2),
            ],
        },
    )

    assert response.status_code == 201, response.text
    deck = response.json()["deck"]
    assert (
        deck["name"],
        deck["minimum_legal_card_count"],
        deck["card_count"],
        deck["position"],
    ) == (
        "Imported",
        60,
        6,
        1,
    )
    assert deck["representative_card"]["name"] in {"Opt", "Lightning Bolt"}
    stored = decks.session.get(ProfileDeck, uuid.UUID(deck["id"]))
    assert stored is not None and stored.user_id == decks.user.id
    assert _deck_cards(decks.session, deck["id"]) == {opt.id: 4, bolt.id: 2}
    # The Vault is never changed, and no season deck is made.
    assert _state(decks.session)[2] == vault_before
    assert decks.session.scalars(select(SeasonDeck)).all() == []


def test_commander_rows_count_toward_the_deck(decks: Decks) -> None:
    opt, commander = decks.printings["opt"], decks.printings["commander"]

    response = _commit(_row(commander, 1, "commander"), _row(opt, 3))

    assert response.status_code == 201, response.text
    deck = response.json()["deck"]
    assert deck["card_count"] == 4
    assert _deck_cards(decks.session, deck["id"]) == {commander.id: 1, opt.id: 3}


def test_duplicate_rows_for_one_printing_are_summed(decks: Decks) -> None:
    opt, bolt = decks.printings["opt"], decks.printings["bolt"]

    response = _commit(
        _row(opt, 1, line_number=1),
        _row(bolt, 1, line_number=2),
        _row(opt, 2, line_number=3),
        _row(opt, 1, "commander", line_number=4),
    )

    assert response.status_code == 201, response.text
    deck = response.json()["deck"]
    assert deck["card_count"] == 5
    assert _deck_cards(decks.session, deck["id"]) == {opt.id: 4, bolt.id: 1}


def test_unowned_cards_are_saved_with_the_existing_ownership_warnings(decks: Decks) -> None:
    opt, bolt = decks.printings["opt"], decks.printings["bolt"]
    vault_before = _state(decks.session)[2]

    response = _commit(_row(opt, 4), _row(bolt, 1))

    assert response.status_code == 201, response.text
    deck_id = response.json()["deck"]["id"]
    detail = TestClient(app).get(f"/api/v1/profile/me/decks/{deck_id}").json()["deck"]
    assert detail["has_ownership_warnings"] is True
    assert {
        group["name"]: (
            group["total_quantity"],
            group["owned_quantity"],
            group["uncovered_quantity"],
        )
        for group in detail["groups"]
    } == {"Opt": (4, 3, 1), "Lightning Bolt": (1, 0, 1)}
    # Another user's Bolts do not cover the caller's, and no card is added to the Vault.
    assert _state(decks.session)[2] == vault_before


def test_a_commit_writes_the_deck_audit_events_without_the_card_list(decks: Decks) -> None:
    opt, bolt = decks.printings["opt"], decks.printings["bolt"]

    response = _commit(_row(opt, 3), _row(bolt, 2), _row(opt, 1), request_id="req-113-audit")

    assert response.status_code == 201, response.text
    assert _audits(decks.session) == [
        (
            "deck.create",
            AuditOutcome.SUCCEEDED,
            "req-113-audit",
            {"name": "Imported", "minimum_legal_card_count": 60, "sort_order": 1},
        ),
        (
            "deck.save",
            AuditOutcome.SUCCEEDED,
            "req-113-audit",
            {
                "card_count": 6,
                "group_count": 2,
                "has_ownership_warnings": True,
                "removed_selected_card_ids": [],
            },
        ),
    ]


@pytest.mark.parametrize("section", ["sideboard", "maybeboard", "collection", "unknown"])
def test_a_row_from_an_excluded_section_rejects_the_whole_import(
    decks: Decks, section: str
) -> None:
    before = _state(decks.session)

    response = _commit(
        _row(decks.printings["opt"], 1, line_number=1),
        _row(decks.printings["bolt"], 1, section, line_number=5),
        _row(decks.printings["bolt"], 2, section, line_number=6),
    )

    _assert_rejected(
        decks, response, before, code="import_section_not_supported", line_numbers=[5, 6]
    )


def test_a_section_that_is_not_a_source_section_is_a_validation_error(decks: Decks) -> None:
    before = _state(decks.session)

    response = _commit(_row(decks.printings["opt"], 1, "side"))

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "validation_error"
    assert _state(decks.session) == before
    assert _audits(decks.session) == []


def test_an_empty_import_is_rejected(decks: Decks) -> None:
    before = _state(decks.session)

    _assert_rejected(decks, _commit(), before, code="import_no_rows")


@pytest.mark.parametrize("quantity", [0, -1, limits.MAX_ROW_QUANTITY + 1])
def test_a_row_quantity_out_of_bounds_rejects_the_whole_import(decks: Decks, quantity: int) -> None:
    before = _state(decks.session)

    response = _commit(
        _row(decks.printings["bolt"], 3, line_number=1),
        _row(decks.printings["opt"], quantity, line_number=2),
    )

    _assert_rejected(decks, response, before, code="import_invalid_quantity", line_numbers=[2])
    # Only the rows with a valid quantity count toward the audited copies.
    assert _audits(decks.session)[0][3]["card_count"] == 3


def test_a_deck_of_exactly_the_card_limit_is_committed(
    decks: Decks, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(limits, "MAX_DECK_CARDS", 5)
    opt, bolt = decks.printings["opt"], decks.printings["bolt"]

    # The deck minimum is bounded by the same limit (#422).
    response = _commit(_row(opt, 3), _row(bolt, 2), minimum_legal_card_count=5)

    assert response.status_code == 201, response.text
    deck = response.json()["deck"]
    assert deck["card_count"] == 5
    assert _deck_cards(decks.session, deck["id"]) == {opt.id: 3, bolt.id: 2}


@pytest.mark.parametrize("same_printing", [False, True], ids=["two_printings", "duplicates"])
def test_a_deck_over_the_card_limit_rejects_the_whole_import(
    decks: Decks, monkeypatch: pytest.MonkeyPatch, same_printing: bool
) -> None:
    monkeypatch.setattr(limits, "MAX_DECK_CARDS", 5)
    opt = decks.printings["opt"]
    second = opt if same_printing else decks.printings["bolt"]
    before = _state(decks.session)

    # Each row is under the limit; their sum is one over it.
    response = _commit(_row(opt, 3, line_number=1), _row(second, 3, "commander", line_number=2))

    _assert_rejected(decks, response, before, code="import_deck_too_large")
    assert response.json()["error"]["message"] == (
        f"The deck must have 5 cards or fewer. {NO_CHANGES}"
    )
    assert decks.session.scalars(select(SeasonDeck)).all() == []


@pytest.mark.parametrize("minimum", [limits.MAX_DECK_CARDS + 1, 3_000_000_000])
def test_a_minimum_over_the_deck_card_limit_rejects_the_import(decks: Decks, minimum: int) -> None:
    # 3,000,000,000 overflowed the INTEGER column and returned 500 (#422).
    before = _state(decks.session)

    response = _commit(_row(decks.printings["opt"], 1), minimum_legal_card_count=minimum)

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "validation_error"
    assert _state(decks.session) == before
    assert _audits(decks.session) == []


def _commit_fields(decks: Decks, **fields: Any) -> Any:
    return TestClient(app).post(
        URL,
        json={"name": "Imported", "rows": [_row(decks.printings["opt"], 1)], **fields},
        headers={"x-request-id": "req-113"},
    )


@pytest.mark.parametrize("fields", [{}, {"minimum_legal_card_count": None}], ids=["none", "null"])
def test_the_import_still_needs_a_deck_size(decks: Decks, fields: dict[str, Any]) -> None:
    # A new deck's size turned optional for Collections (#283); an imported deck still needs one.
    before = _state(decks.session)

    response = _commit_fields(decks, **fields)

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "validation_error"
    assert _state(decks.session) == before
    assert _audits(decks.session) == []


def test_the_import_never_makes_a_collection(decks: Decks) -> None:
    # Collections (#283) are made from the Vault; the import ignores the fields, as before.
    response = _commit_fields(
        decks, minimum_legal_card_count=60, is_collection=True, set_ids=[str(uuid.uuid4())]
    )

    assert response.status_code == 201, response.text
    deck = response.json()["deck"]
    assert (deck["is_collection"], deck["minimum_legal_card_count"]) == (False, 60)


def test_a_minimum_of_the_deck_card_limit_is_committed(decks: Decks) -> None:
    response = _commit(
        _row(decks.printings["opt"], 1), minimum_legal_card_count=limits.MAX_DECK_CARDS
    )

    assert response.status_code == 201, response.text
    assert response.json()["deck"]["minimum_legal_card_count"] == limits.MAX_DECK_CARDS


@pytest.mark.parametrize("printing", ["unknown", "not_allowed", "hidden_set"])
def test_an_unavailable_printing_rejects_the_whole_import(decks: Decks, printing: str) -> None:
    card_id = uuid.uuid4() if printing == "unknown" else decks.printings[printing].id
    before = _state(decks.session)

    response = _commit(
        _row(decks.printings["bolt"], 1, line_number=1),
        {"card_printing_id": str(card_id), "quantity": 1, "section": "mainboard", "line_number": 3},
    )

    _assert_rejected(
        decks, response, before, code="import_printing_not_available", line_numbers=[3]
    )


@pytest.mark.parametrize(
    ("name", "code"),
    [("   ", "invalid_profile_deck_name"), ("Existing", "profile_deck_name_exists")],
    ids=["blank", "taken"],
)
def test_the_deck_name_rules_reject_the_whole_import(decks: Decks, name: str, code: str) -> None:
    before = _state(decks.session)

    opt = decks.printings["opt"]

    response = _commit(_row(opt, 1), _row(opt, 2, "commander"), name=name)

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == code
    assert _state(decks.session) == before
    # The failure audit counts copies, as a deck save does, not rows.
    assert [(action, outcome, meta) for action, outcome, _, meta in _audits(decks.session)] == [
        ("deck.save", AuditOutcome.FAILED, {"reason": code, "card_count": 3})
    ]


def test_a_nul_in_the_deck_name_is_refused_before_the_import_runs(decks: Decks) -> None:
    # PostgreSQL refuses NUL in text, so this commit answered 500 (#635).
    before = _state(decks.session)

    response = _commit(_row(decks.printings["opt"], 1), name="Mono\x00Blue")

    assert response.status_code == 422, response.text
    assert response.json() == {
        "error": {
            "code": "invalid_text_nul",
            "message": "Text can't contain a NUL character.",
            "request_id": "req-113",
        }
    }
    assert _state(decks.session) == before
    assert _audits(decks.session) == []


@pytest.mark.parametrize(
    ("name", "minimum_legal_card_count"),
    [("", 60), ("x" * 121, 60), ("Imported", 0)],
    ids=["empty_name", "long_name", "zero_minimum"],
)
def test_the_create_deck_request_bounds_apply(
    decks: Decks, name: str, minimum_legal_card_count: int
) -> None:
    before = _state(decks.session)

    response = _commit(
        _row(decks.printings["opt"], 1),
        name=name,
        minimum_legal_card_count=minimum_legal_card_count,
    )

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "validation_error"
    assert _state(decks.session) == before
    assert _audits(decks.session) == []


@pytest.mark.parametrize("valid_rows", [True, False], ids=["valid_rows", "empty_objects"])
def test_more_rows_than_the_import_limit_are_rejected_before_the_service_runs(
    decks: Decks, monkeypatch: pytest.MonkeyPatch, valid_rows: bool
) -> None:
    calls: list[object] = []

    async def record(*args: Any, **kwargs: Any) -> None:
        calls.append(kwargs)

    monkeypatch.setattr(limits, "MAX_ROWS", 2)
    monkeypatch.setattr("app.modules.decks.profile_decks.import_profile_deck", record)
    row = _row(decks.printings["opt"], 1) if valid_rows else {}
    before = _state(decks.session)

    response = _commit(row, row, row)

    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["code"] == "import_row_limit_exceeded"
    assert error["message"] == f"Import must have 2 rows or fewer. {NO_CHANGES}"
    # The count is checked before any row is validated, so no row errors come back.
    assert "details" not in error
    assert calls == []
    assert _state(decks.session) == before
    assert _audits(decks.session) == []


def test_a_body_over_the_import_byte_cap_is_rejected(decks: Decks) -> None:
    row = {**_row(decks.printings["opt"], 1), "note": "x" * limits.MAX_FILE_BYTES}

    response = _commit(row)

    assert response.status_code == 413, response.text
    assert response.json()["error"]["code"] == "import_too_large"
    assert _audits(decks.session) == []


def test_a_failure_after_the_writes_rolls_back_the_deck_and_its_cards(
    decks: Decks, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fail_on_card_save(db: Any, **kwargs: Any) -> Any:
        if kwargs["action"] == "deck.save" and kwargs["outcome"] is AuditOutcome.SUCCEEDED:
            raise AuditWriteError("Audit event could not be written.")
        return await write_audit_event(db, **kwargs)

    monkeypatch.setattr("app.modules.decks.profile_decks.write_audit_event", fail_on_card_save)
    before = _state(decks.session)

    # The deck, its create audit and both cards were flushed before the failure.
    response = _commit(
        _row(decks.printings["opt"], 2),
        _row(decks.printings["bolt"], 1),
        client=TestClient(app, raise_server_exceptions=False),
    )

    assert response.status_code == 500, response.text
    assert response.json()["error"]["code"] == "internal_error"
    assert _state(decks.session) == before
    assert _audits(decks.session) == []


def test_a_printing_the_card_save_rejects_after_the_deck_was_made_rolls_it_back(
    decks: Decks, monkeypatch: pytest.MonkeyPatch
) -> None:
    load_card_printings = profile_decks._load_card_printings
    lookups = 0

    async def gone_on_the_second_lookup(db: Any, **kwargs: Any) -> Any:
        # The import's own check finds the printing; the card save's check, later in the
        # same transaction, does not.
        nonlocal lookups
        lookups += 1
        return await load_card_printings(db, **kwargs) if lookups == 1 else {}

    monkeypatch.setattr(profile_decks, "_load_card_printings", gone_on_the_second_lookup)
    before = _state(decks.session)

    response = _commit(_row(decks.printings["opt"], 2), request_id="req-113-race")

    assert lookups == 2
    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "card_printing_not_available"
    # The deck and its create audit were flushed; neither survives, nor does any card.
    assert _state(decks.session) == before
    assert _audits(decks.session) == [
        (
            "deck.save",
            AuditOutcome.FAILED,
            "req-113-race",
            {"reason": "card_printing_not_available", "card_count": 2},
        )
    ]


def test_commit_requires_authentication(decks: Decks) -> None:
    del app.dependency_overrides[require_verified_user]

    response = _commit(_row(decks.printings["opt"], 1))

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthenticated"


def test_commit_requires_a_verified_email(decks: Decks) -> None:
    del app.dependency_overrides[require_verified_user]
    unverified = _verified_context(user=_user(id=decks.user.id, email_verified_at=None))
    app.dependency_overrides[get_current_auth_context] = lambda: unverified

    response = _commit(_row(decks.printings["opt"], 1))

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "email_verification_required"


def test_commit_requires_the_profile_decks_write_permission(decks: Decks) -> None:
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        user=decks.user, permissions=("profile_decks.read", "profile_vault.write")
    )
    before = _state(decks.session)

    response = _commit(_row(decks.printings["opt"], 1))

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"
    assert _state(decks.session) == before
    assert _audits(decks.session) == []


def test_openapi_deck_commit_carries_the_deck_fields_and_sectioned_rows() -> None:
    document = app.openapi()
    schemas = document["components"]["schemas"]

    assert set(schemas["ImportDeckCommitRequest"]["properties"]) == {
        "name",
        "minimum_legal_card_count",
        "rows",
    }
    assert set(schemas["ImportDeckCommitRow"]["properties"]) == {
        "card_printing_id",
        "quantity",
        "section",
        "line_number",
    }
    assert schemas["ImportDeckCommitRow"]["required"] == ["card_printing_id", "quantity", "section"]
    operation = document["paths"]["/api/v1/imports/commit/profile-deck"]["post"]
    assert operation["responses"]["201"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ProfileDeckEnvelope"
    }
    # The schema lists every source section; the descriptions say which ones commit.
    for description in (
        schemas["ImportDeckCommitRow"]["properties"]["section"]["description"],
        operation["description"],
    ):
        assert "Only `mainboard` and `commander` rows" in description
        assert "any other section rejects the whole import" in description
