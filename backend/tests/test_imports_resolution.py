from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from dataclasses import dataclass
from typing import Any

import pytest
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.imports import limits
from app.modules.imports.domain import ImportRow, ResolutionStatus, SourceSection
from app.modules.imports.resolution import RowResolution, resolve_exact_printings
from tests.support.season_api_fixtures import (
    SQLiteSeasonSession,
    _cancel_cleanup_engine,
    _create_cancel_cleanup_sqlite_tables,
    _set_record,
)


@dataclass(frozen=True)
class Catalog:
    session: Session
    printings: dict[str, CardPrinting]
    statements: list[str]


def _printing(set_id: uuid.UUID, collector_number: str, **overrides: object) -> CardPrinting:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "scryfall_id": uuid.uuid4(),
        "set_id": set_id,
        "name": "Test Bolt",
        "search_name": "test bolt",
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


@pytest.fixture
def catalog() -> Generator[Catalog]:
    tst = _set_record(code="tst")
    blocked = _set_record(code="blk", is_allowed_for_beta=False)
    dup = _set_record(code="dup")
    printings = {
        "bolt": _printing(tst.id, "42"),
        "letter": _printing(tst.id, "123a"),
        "zero": _printing(tst.id, "007"),
        "seven": _printing(tst.id, "7"),
        "star": _printing(tst.id, "12★"),
        "prefixed": _printing(tst.id, "A-12"),
        "disallowed": _printing(tst.id, "99", is_allowed_for_beta=False),
        "blocked_set": _printing(blocked.id, "1"),
        "dup_en": _printing(dup.id, "5", lang="en"),
        "dup_ja": _printing(dup.id, "5", lang="ja"),
    }
    engine = _cancel_cleanup_engine()
    statements: list[str] = []

    @event.listens_for(engine, "before_cursor_execute")
    def _count(*args: Any) -> None:
        statements.append(args[2])

    with Session(engine, expire_on_commit=False) as session:
        _create_cancel_cleanup_sqlite_tables(session, models=(ScryfallSet, CardPrinting))
        session.add_all([tst, blocked, dup])
        session.flush()
        session.add_all(printings.values())
        session.commit()
        # Results must come from the resolver's queries, not the identity map.
        session.expunge_all()
        yield Catalog(session=session, printings=printings, statements=statements)


def _row(
    line_number: int = 1,
    *,
    scryfall_id: uuid.UUID | None = None,
    set_code: str | None = None,
    collector_number: str | None = None,
    card_name: str | None = "Test Bolt",
) -> ImportRow:
    return ImportRow(
        line_number=line_number,
        source_text="1 Test Bolt",
        quantity=1,
        card_name=card_name,
        section=SourceSection.MAINBOARD,
        set_code=set_code,
        collector_number=collector_number,
        scryfall_id=scryfall_id,
    )


def _resolve(catalog: Catalog, *rows: ImportRow) -> tuple[RowResolution, ...]:
    catalog.statements.clear()
    return asyncio.run(resolve_exact_printings(SQLiteSeasonSession(catalog.session), rows))


def _printing_id(resolution: RowResolution) -> uuid.UUID | None:
    return None if resolution.printing is None else resolution.printing.card.id


def _code(resolution: RowResolution) -> str | None:
    return None if resolution.issue is None else resolution.issue.code


def test_a_scryfall_id_resolves_to_the_local_printing_with_preview_metadata(
    catalog: Catalog,
) -> None:
    bolt = catalog.printings["bolt"]
    row = _row(7, scryfall_id=bolt.scryfall_id)

    (resolution,) = _resolve(catalog, row)

    assert resolution.row is row
    assert resolution.status is ResolutionStatus.EXACT
    assert resolution.issue is None
    assert resolution.printing is not None
    assert resolution.printing.card.id == bolt.id
    assert resolution.printing.card.name == "Test Bolt"
    assert resolution.printing.set_record.code == "tst"
    assert resolution.printing.set_record.name == "Test Set"


def test_set_code_and_collector_number_match_case_insensitively_after_trimming(
    catalog: Catalog,
) -> None:
    resolutions = _resolve(
        catalog,
        _row(1, set_code=" TST ", collector_number=" 42 "),
        _row(2, set_code="tst", collector_number="123A"),
        _row(3, set_code="Tst", collector_number="a-12"),
    )

    assert [r.status for r in resolutions] == [ResolutionStatus.EXACT] * 3
    assert [_printing_id(r) for r in resolutions] == [
        catalog.printings["bolt"].id,
        catalog.printings["letter"].id,
        catalog.printings["prefixed"].id,
    ]


def test_collector_numbers_keep_leading_zeros_and_symbols(catalog: Catalog) -> None:
    resolutions = _resolve(
        catalog,
        _row(1, set_code="tst", collector_number="007"),
        _row(2, set_code="tst", collector_number="7"),
        _row(3, set_code="tst", collector_number="12★"),
        _row(4, set_code="tst", collector_number="07"),
        _row(5, set_code="tst", collector_number="12"),
        _row(6, set_code="tst", collector_number="123"),
    )

    assert [_printing_id(r) for r in resolutions[:3]] == [
        catalog.printings["zero"].id,
        catalog.printings["seven"].id,
        catalog.printings["star"].id,
    ]
    assert [(r.status, _code(r)) for r in resolutions[3:]] == [
        (ResolutionStatus.UNRESOLVED, "import_unknown_printing")
    ] * 3


def test_unknown_exact_identifiers_stay_unresolved_without_name_fallback(
    catalog: Catalog,
) -> None:
    bolt = catalog.printings["bolt"]
    resolutions = _resolve(
        catalog,
        _row(1, scryfall_id=uuid.uuid4()),
        _row(2, set_code="tst", collector_number="404"),
        _row(3, set_code="zzz", collector_number="42"),
        # The Scryfall ID takes precedence: an unknown one is not replaced by the set/number.
        _row(4, scryfall_id=uuid.uuid4(), set_code="tst", collector_number="42"),
    )

    assert [(r.status, _code(r)) for r in resolutions] == [
        (ResolutionStatus.UNRESOLVED, "import_unknown_scryfall_id"),
        (ResolutionStatus.UNRESOLVED, "import_unknown_printing"),
        (ResolutionStatus.UNRESOLVED, "import_unknown_printing"),
        (ResolutionStatus.UNRESOLVED, "import_unknown_scryfall_id"),
    ]
    assert all(r.printing is None for r in resolutions)
    # Every row names a local card, so a name fallback would have matched it.
    assert all(bolt.name == r.row.card_name for r in resolutions)


def test_rows_without_a_full_exact_identifier_are_left_unqueried(catalog: Catalog) -> None:
    resolutions = _resolve(
        catalog,
        _row(1),
        _row(2, set_code="tst"),
        _row(3, collector_number="42"),
        _row(4, set_code="  ", collector_number="42"),
    )

    assert [(r.status, _code(r)) for r in resolutions] == [
        (ResolutionStatus.UNRESOLVED, "import_no_exact_identifier")
    ] * 4
    assert catalog.statements == []


def test_identifiers_naming_different_printings_are_a_conflict_not_a_pick(
    catalog: Catalog,
) -> None:
    bolt = catalog.printings["bolt"]
    resolutions = _resolve(
        catalog,
        _row(1, scryfall_id=bolt.scryfall_id, set_code="tst", collector_number="007"),
        _row(2, scryfall_id=bolt.scryfall_id, set_code="TST", collector_number="42"),
        # A set/number with no local printing does not override a known Scryfall ID.
        _row(3, scryfall_id=bolt.scryfall_id, set_code="tst", collector_number="404"),
    )

    conflict = resolutions[0]
    assert conflict.status is ResolutionStatus.AMBIGUOUS
    assert conflict.printing is None
    assert conflict.issue is not None
    assert conflict.issue.code == "import_conflicting_identifiers"
    assert conflict.issue.line_number == 1
    # Diagnostics never echo source content.
    assert str(bolt.scryfall_id) not in conflict.issue.message
    assert "007" not in conflict.issue.message
    assert [_printing_id(r) for r in resolutions[1:]] == [bolt.id, bolt.id]


def test_printings_card_search_hides_are_unresolved_as_not_allowed(catalog: Catalog) -> None:
    disallowed = catalog.printings["disallowed"]
    blocked_set = catalog.printings["blocked_set"]
    resolutions = _resolve(
        catalog,
        _row(1, scryfall_id=disallowed.scryfall_id),
        _row(2, set_code="tst", collector_number="99"),
        _row(3, scryfall_id=blocked_set.scryfall_id),
        _row(4, set_code="blk", collector_number="1"),
    )

    assert [(r.status, _code(r)) for r in resolutions] == [
        (ResolutionStatus.UNRESOLVED, "import_printing_not_allowed")
    ] * 4
    assert all(r.printing is None for r in resolutions)


def test_a_set_and_number_shared_by_two_printings_is_ambiguous(catalog: Catalog) -> None:
    dup_en = catalog.printings["dup_en"]
    resolutions = _resolve(
        catalog,
        _row(1, set_code="dup", collector_number="5"),
        # The Scryfall ID picks one of them, so there is nothing to choose.
        _row(2, scryfall_id=dup_en.scryfall_id, set_code="dup", collector_number="5"),
    )

    assert (resolutions[0].status, _code(resolutions[0])) == (
        ResolutionStatus.AMBIGUOUS,
        "import_ambiguous_printing",
    )
    assert resolutions[0].printing is None
    assert _printing_id(resolutions[1]) == dup_en.id


def test_duplicate_identifiers_resolve_every_row_in_input_order(catalog: Catalog) -> None:
    bolt = catalog.printings["bolt"]
    rows = (
        _row(1, scryfall_id=bolt.scryfall_id),
        _row(2, set_code="tst", collector_number="42"),
        _row(3, scryfall_id=bolt.scryfall_id),
        _row(4, set_code="TST", collector_number="42"),
    )

    resolutions = _resolve(catalog, *rows)

    assert [r.row for r in resolutions] == list(rows)
    assert [_printing_id(r) for r in resolutions] == [bolt.id] * 4
    assert len(catalog.statements) == 2


def test_set_numbers_the_database_cannot_hold_stay_row_local(catalog: Catalog) -> None:
    bolt = catalog.printings["bolt"]
    resolutions = _resolve(
        catalog,
        # PostgreSQL text cannot hold NUL; UTF-8 cannot encode a lone surrogate.
        _row(1, set_code="tst", collector_number="4\x002"),
        _row(2, set_code="t\ud800st", collector_number="42"),
        # The Scryfall ID still decides; the unusable set/number is not queried.
        _row(3, scryfall_id=bolt.scryfall_id, set_code="tst", collector_number="7\x00"),
        _row(4, set_code="tst", collector_number="42"),
    )

    invalid = (ResolutionStatus.UNRESOLVED, "import_invalid_set_or_collector_number", None)
    assert [(r.status, _code(r), _printing_id(r)) for r in resolutions] == [
        invalid,
        invalid,
        (ResolutionStatus.EXACT, None, bolt.id),
        (ResolutionStatus.EXACT, None, bolt.id),
    ]
    assert len(catalog.statements) == 2


def test_the_query_count_does_not_grow_with_the_row_count(catalog: Catalog) -> None:
    bolt = catalog.printings["bolt"]
    _resolve(catalog, _row(1, scryfall_id=bolt.scryfall_id))
    assert len(catalog.statements) == 1
    _resolve(catalog, _row(1, set_code="tst", collector_number="42"))
    assert len(catalog.statements) == 1

    small = _resolve(
        catalog,
        _row(1, scryfall_id=bolt.scryfall_id),
        _row(2, set_code="tst", collector_number="7"),
    )
    small_count = len(catalog.statements)
    rows = [
        _row(line, scryfall_id=uuid.uuid4())
        if line % 2
        else _row(line, set_code=f"s{line % 50}", collector_number=str(line))
        for line in range(1, limits.MAX_ROWS - 1)
    ]
    large = _resolve(
        catalog,
        _row(0, scryfall_id=bolt.scryfall_id),
        _row(limits.MAX_ROWS, set_code="tst", collector_number="7"),
        *rows,
    )

    assert small_count == len(catalog.statements) == 2
    assert len(large) == limits.MAX_ROWS
    expected = [bolt.id, catalog.printings["seven"].id]
    assert [_printing_id(r) for r in small] == [_printing_id(r) for r in large[:2]] == expected
    assert {r.status for r in large[2:]} == {ResolutionStatus.UNRESOLVED}
