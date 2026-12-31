from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.imports import limits
from app.modules.imports import resolution as resolution_module
from app.modules.imports.domain import (
    ImportDestination,
    ImportKind,
    ImportRow,
    ResolutionStatus,
    SourceSection,
)
from app.modules.imports.resolution import (
    RowResolution,
    resolve_exact_printings,
    resolve_for_destination,
    resolve_printings,
)
from app.modules.imports.text_parser import parse_text
from tests.support.real_world import (
    CARD_NAMES,
    CURLY_APOSTROPHE,
    NO_BREAK_SPACE,
    TYPED_CARD_NAMES,
)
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


def _named(
    set_id: uuid.UUID, collector_number: str, name: str, **overrides: object
) -> CardPrinting:
    # search_name is the Scryfall name casefolded, as the sync stores it.
    return _printing(set_id, collector_number, name=name, search_name=name.casefold(), **overrides)


@pytest.fixture
def catalog() -> Generator[Catalog]:
    tst = _set_record(code="tst")
    blocked = _set_record(code="blk", is_allowed_for_beta=False)
    dup = _set_record(code="dup")
    old = _set_record(code="old", name="Old Set", released_at=date(2020, 1, 1))
    undated = _set_record(code="nul", name="Undated Set", released_at=None)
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
        # Name-stage cards; the Opt printings are inserted out of candidate order.
        "opt_undated_en": _named(undated.id, "1", "Opt", lang="en"),
        "opt_old": _named(old.id, "9", "Opt"),
        "opt_tst_31": _named(tst.id, "31", "Opt"),
        "opt_undated_ja": _named(undated.id, "1", "Opt", lang="ja"),
        "opt_dup": _named(dup.id, "9", "Opt"),
        "opt_tst_30": _named(tst.id, "30", "Opt"),
        "opt_disallowed": _named(tst.id, "32", "Opt", is_allowed_for_beta=False),
        "opt_blocked_set": _named(blocked.id, "9", "Opt"),
        "helix": _named(tst.id, "50", "Lightning Helix"),
        "fire_ice": _named(tst.id, "60", "Fire // Ice", layout="split"),
        "delver": _named(
            tst.id, "61", "Delver of Secrets // Insectile Aberration", layout="transform"
        ),
        "bonecrusher": _named(tst.id, "64", "Bonecrusher Giant // Stomp", layout="adventure"),
        "hans": _named(tst.id, "62", "Ach! Hans, Run!"),
        "forbidden": _named(tst.id, "63", "Forbidden Card", is_allowed_for_beta=False),
        "forbidden_blocked_set": _named(blocked.id, "63", "Forbidden Card"),
        # Real-world names (#950), keyed by name.
        **{
            name: _named(tst.id, f"7{number}", name)
            for number, name in enumerate((*CARD_NAMES, "Lim-Dûl's Vault"))
        },
    }
    engine = _cancel_cleanup_engine()
    statements: list[str] = []

    @event.listens_for(engine, "before_cursor_execute")
    def _count(*args: Any) -> None:
        statements.append(args[2])

    with Session(engine, expire_on_commit=False) as session:
        _create_cancel_cleanup_sqlite_tables(session, models=(ScryfallSet, CardPrinting))
        session.add_all([tst, blocked, dup, old, undated])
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


def _resolve_all(catalog: Catalog, *rows: ImportRow) -> tuple[RowResolution, ...]:
    catalog.statements.clear()
    return asyncio.run(resolve_printings(SQLiteSeasonSession(catalog.session), rows))


def _named_row(line_number: int, card_name: str | None, set_code: str | None = None) -> ImportRow:
    return _row(line_number, card_name=card_name, set_code=set_code)


def _candidate_ids(resolution: RowResolution) -> list[uuid.UUID]:
    return [candidate.card.id for candidate in resolution.candidates]


def _printing_id(resolution: RowResolution) -> uuid.UUID | None:
    return None if resolution.printing is None else resolution.printing.card.id


def _code(resolution: RowResolution) -> str | None:
    return None if resolution.issue is None else resolution.issue.code


def _resolve_for(
    catalog: Catalog, destination: ImportDestination, *rows: ImportRow
) -> tuple[RowResolution, ...]:
    catalog.statements.clear()
    return asyncio.run(
        resolve_for_destination(SQLiteSeasonSession(catalog.session), rows, destination)
    )


def _summary(resolution: RowResolution) -> tuple[object, ...]:
    return (
        resolution.status,
        _printing_id(resolution),
        _code(resolution),
        _candidate_ids(resolution),
        resolution.candidate_count,
    )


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


def test_arena_and_mtgo_set_codes_match_when_no_scryfall_set_has_the_code(
    catalog: Catalog,
) -> None:
    dom = _set_record(code="dom", name="Dominaria", arena_code="dar", mtgo_code="dar")
    con = _set_record(code="con", name="Conflux", mtgo_code="cfx")
    arena = _set_record(code="ar1", arena_code="pre")
    mtgo = _set_record(code="mo1", mtgo_code="pre")
    # Its Arena code is another set's Scryfall code, so that code never means this set.
    clash = _set_record(code="cl1", arena_code="tst")
    printings = {
        "elves": _named(dom.id, "168", "Llanowar Elves"),
        "conflux": _named(con.id, "1", "Conflux Card"),
        "arena": _named(arena.id, "7", "Arena Card"),
        "mtgo": _named(mtgo.id, "7", "MTGO Card"),
        "clash": _named(clash.id, "404", "Clash Card"),
    }
    catalog.session.add_all([dom, con, arena, mtgo, clash])
    catalog.session.flush()
    catalog.session.add_all(printings.values())
    catalog.session.commit()
    catalog.session.expunge_all()

    resolutions = _resolve_all(
        catalog,
        _row(1, set_code=" DAR ", collector_number="168"),
        _row(2, set_code="cfx", collector_number="1"),
        # The Arena code is tried before the MTGO code.
        _row(3, set_code="pre", collector_number="7"),
        _row(4, set_code="tst", collector_number="404"),
        _row(5, set_code="zzz", collector_number="168"),
        _row(6, set_code="dom", collector_number="168"),
    )

    # AID-043: an unknown code keeps its result; the row's name ("Test Bolt") is never tried.
    unknown = (ResolutionStatus.UNRESOLVED, "import_unknown_printing", None)
    assert [(r.status, _code(r), _printing_id(r)) for r in resolutions] == [
        (ResolutionStatus.EXACT, None, printings["elves"].id),
        (ResolutionStatus.EXACT, None, printings["conflux"].id),
        (ResolutionStatus.EXACT, None, printings["arena"].id),
        unknown,
        unknown,
        (ResolutionStatus.EXACT, None, printings["elves"].id),
    ]
    # One query for the Scryfall set codes, one for the Arena and MTGO codes it did not find.
    assert len(catalog.statements) == 2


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

    # Plus one for the Arena and MTGO codes of the set codes no Scryfall set has (#591).
    assert (small_count, len(catalog.statements)) == (2, 3)
    assert len(large) == limits.MAX_ROWS
    expected = [bolt.id, catalog.printings["seven"].id]
    assert [_printing_id(r) for r in small] == [_printing_id(r) for r in large[:2]] == expected
    assert {r.status for r in large[2:]} == {ResolutionStatus.UNRESOLVED}


# Name stage (#109, AID-043).


def _opt_candidate_ids(catalog: Catalog) -> list[uuid.UUID]:
    # Newest set first (nulls last), then set code, collector number and printing id.
    p = catalog.printings
    undated = sorted([p["opt_undated_en"].id, p["opt_undated_ja"].id])
    return [p["opt_dup"].id, p["opt_tst_30"].id, p["opt_tst_31"].id, p["opt_old"].id, *undated]


def test_a_name_with_one_allowed_printing_resolves_after_case_and_space_folding(
    catalog: Catalog,
) -> None:
    rows = (
        _named_row(1, "  LIGHTNING HELIX "),
        _named_row(2, "ach! HANS, run!"),
        # Punctuation is compared as written, never stripped.
        _named_row(3, "Ach Hans Run"),
    )

    resolutions = _resolve_all(catalog, *rows)

    assert [r.row for r in resolutions] == list(rows)
    assert [(r.status, _code(r), _printing_id(r)) for r in resolutions] == [
        (ResolutionStatus.EXACT, None, catalog.printings["helix"].id),
        (ResolutionStatus.EXACT, None, catalog.printings["hans"].id),
        (ResolutionStatus.UNRESOLVED, "import_unknown_card_name", None),
    ]
    helix = resolutions[0]
    assert helix.printing is not None
    assert helix.printing.card.name == "Lightning Helix"
    assert helix.printing.set_record.code == "tst"
    assert (helix.candidates, helix.candidate_count) == ((), 0)


_FAILS_925 = pytest.mark.xfail(
    strict=True,
    reason="#925: a curly apostrophe or a no-break space in a card name finds no card",
)


@pytest.mark.parametrize(
    ("typed", "name"),
    [
        pytest.param(
            typed,
            name,
            marks=[_FAILS_925] if CURLY_APOSTROPHE in typed or NO_BREAK_SPACE in typed else [],
        )
        for typed, name in TYPED_CARD_NAMES
    ],
)
def test_a_card_name_as_a_player_types_it_resolves_to_the_card(
    catalog: Catalog, typed: str, name: str
) -> None:
    (resolution,) = _resolve_all(catalog, _named_row(1, typed))

    assert (resolution.status, _code(resolution), _printing_id(resolution)) == (
        ResolutionStatus.EXACT,
        None,
        catalog.printings[name].id,
    )


@_FAILS_925
def test_a_card_list_copied_from_a_phone_resolves_every_card(catalog: Catalog) -> None:
    fixture = Path(__file__).parent / "fixtures" / "imports" / "text" / "phone-names.txt"
    rows = parse_text(fixture.read_text(encoding="utf-8"), kind=ImportKind.DECK).rows

    resolutions = _resolve_all(catalog, *rows)

    assert [_printing_id(r) for r in resolutions] == [
        catalog.printings["Urza's Saga"].id,
        catalog.printings["Lightning Bolt"].id,
        catalog.printings["Lim-Dûl's Vault"].id,
    ]


def test_full_names_and_front_faces_match_but_split_halves_and_back_faces_do_not(
    catalog: Catalog,
) -> None:
    resolutions = _resolve_all(
        catalog,
        _named_row(1, "FIRE // ICE"),
        _named_row(2, "Delver of Secrets // Insectile Aberration"),
        # Arena and MTGO exports name a double-faced or adventure card by its front face (#591).
        _named_row(3, "Delver of Secrets"),
        _named_row(4, " bonecrusher GIANT "),
        # A split card's half, or any back face, is not the card.
        _named_row(5, "Fire"),
        _named_row(6, "Ice"),
        _named_row(7, "Insectile Aberration"),
        _named_row(8, "Stomp"),
    )

    p = catalog.printings
    unknown = (ResolutionStatus.UNRESOLVED, "import_unknown_card_name", None)
    assert [(r.status, _code(r), _printing_id(r)) for r in resolutions] == [
        (ResolutionStatus.EXACT, None, p["fire_ice"].id),
        (ResolutionStatus.EXACT, None, p["delver"].id),
        (ResolutionStatus.EXACT, None, p["delver"].id),
        (ResolutionStatus.EXACT, None, p["bonecrusher"].id),
        *[unknown] * 4,
    ]
    # One query for the full names, one for the front faces of the names it did not find.
    assert len(catalog.statements) == 2


def test_a_full_name_match_wins_over_a_front_face(catalog: Catalog) -> None:
    # A card whose whole name is another card's front face.
    giant = _named(catalog.printings["bolt"].set_id, "70", "Bonecrusher Giant")
    catalog.session.add(giant)
    catalog.session.commit()
    catalog.session.expunge_all()

    resolutions = _resolve_all(
        catalog, _named_row(1, "Bonecrusher Giant"), _named_row(2, "Delver of Secrets")
    )

    assert [(r.status, _printing_id(r)) for r in resolutions] == [
        (ResolutionStatus.EXACT, giant.id),
        (ResolutionStatus.EXACT, catalog.printings["delver"].id),
    ]


def test_a_name_with_several_allowed_printings_is_ambiguous_with_ordered_candidates(
    catalog: Catalog,
) -> None:
    (resolution,) = _resolve_all(catalog, _named_row(4, "Opt"))

    assert resolution.status is ResolutionStatus.AMBIGUOUS
    assert resolution.printing is None
    assert resolution.issue is not None
    assert resolution.issue.code == "import_ambiguous_card_name"
    assert resolution.issue.line_number == 4
    assert "Opt" not in resolution.issue.message
    # Allowed printings only: the disallowed printing and the blocked set's are left out.
    assert _candidate_ids(resolution) == _opt_candidate_ids(catalog)
    assert resolution.candidate_count == 6
    first = resolution.candidates[0]
    assert (first.card.name, first.card.collector_number) == ("Opt", "9")
    assert (first.set_record.code, first.set_record.name) == ("dup", "Test Set")


def test_a_set_code_limits_the_name_match_and_falls_back_when_it_finds_nothing(
    catalog: Catalog,
) -> None:
    resolutions = _resolve_all(
        catalog,
        _named_row(1, "Opt", " OLD "),
        _named_row(2, "Opt", "TST"),
        # The only Opt in "blk" is not allowed, so every allowed Opt is a candidate.
        _named_row(3, "Opt", "blk"),
        _named_row(4, "Opt", "zzz"),
        _named_row(5, "Lightning Helix", "old"),
    )

    p = catalog.printings
    assert [(r.status, _printing_id(r)) for r in resolutions] == [
        (ResolutionStatus.EXACT, p["opt_old"].id),
        (ResolutionStatus.AMBIGUOUS, None),
        (ResolutionStatus.AMBIGUOUS, None),
        (ResolutionStatus.AMBIGUOUS, None),
        (ResolutionStatus.EXACT, p["helix"].id),
    ]
    assert _candidate_ids(resolutions[1]) == [p["opt_tst_30"].id, p["opt_tst_31"].id]
    assert resolutions[1].candidate_count == 2
    assert _candidate_ids(resolutions[2]) == _candidate_ids(resolutions[3])
    assert _candidate_ids(resolutions[2]) == _opt_candidate_ids(catalog)


def test_names_with_no_allowed_printing_or_no_printing_are_unresolved(catalog: Catalog) -> None:
    resolutions = _resolve_all(
        catalog,
        _named_row(1, "Forbidden Card"),
        _named_row(2, "Forbidden Card", "tst"),
        _named_row(3, "Nonexistent Card"),
    )

    assert [(r.status, _code(r)) for r in resolutions] == [
        (ResolutionStatus.UNRESOLVED, "import_printing_not_allowed"),
        (ResolutionStatus.UNRESOLVED, "import_printing_not_allowed"),
        (ResolutionStatus.UNRESOLVED, "import_unknown_card_name"),
    ]
    assert all(r.printing is None and r.candidates == () for r in resolutions)


def test_duplicate_imported_names_resolve_every_row_from_one_query(catalog: Catalog) -> None:
    rows = (
        _named_row(1, "Opt"),
        _named_row(2, "Lightning Helix"),
        _named_row(3, " OPT"),
        _named_row(4, "lightning helix"),
    )

    resolutions = _resolve_all(catalog, *rows)

    helix = catalog.printings["helix"].id
    assert [r.row for r in resolutions] == list(rows)
    assert [(r.status, _printing_id(r)) for r in resolutions] == [
        (ResolutionStatus.AMBIGUOUS, None),
        (ResolutionStatus.EXACT, helix),
        (ResolutionStatus.AMBIGUOUS, None),
        (ResolutionStatus.EXACT, helix),
    ]
    assert _candidate_ids(resolutions[0]) == _candidate_ids(resolutions[2])
    assert _candidate_ids(resolutions[0]) == _opt_candidate_ids(catalog)
    assert len(catalog.statements) == 1


def test_rows_with_one_ambiguous_name_share_one_match_and_one_sort(
    catalog: Catalog, monkeypatch: pytest.MonkeyPatch
) -> None:
    (single,) = _resolve_all(catalog, _named_row(1, "Opt"))
    ordered: list[object] = []
    candidate_order = resolution_module._candidate_order

    def counted_order(candidate: Any) -> Any:
        ordered.append(candidate)
        return candidate_order(candidate)

    monkeypatch.setattr(resolution_module, "_candidate_order", counted_order)
    rows = [_named_row(line, " opt" if line % 2 else "Opt") for line in range(1, 1001)]

    resolutions = _resolve_all(catalog, *rows)

    # One sort of Opt's six allowed printings for the whole batch, not one per row (#584).
    assert len(ordered) == single.candidate_count == 6
    assert [r.row for r in resolutions] == rows
    assert all(_summary(r) == _summary(single) for r in resolutions)
    assert [r.issue.line_number if r.issue else None for r in resolutions] == list(range(1, 1001))


def test_only_rows_without_any_exact_identifier_fall_back_to_the_name(catalog: Catalog) -> None:
    bolt = catalog.printings["bolt"]
    helix = "Lightning Helix"
    rows = (
        _row(1, scryfall_id=uuid.uuid4(), card_name=helix),
        _row(2, set_code="tst", collector_number="404", card_name=helix),
        _row(3, set_code="tst", collector_number="4\x002", card_name=helix),
        _row(
            4, scryfall_id=bolt.scryfall_id, set_code="tst", collector_number="007", card_name=helix
        ),
        _row(5, set_code="tst", collector_number="99", card_name=helix),
        _row(6, scryfall_id=bolt.scryfall_id, card_name=helix),
        # A blank name has nothing to match.
        _named_row(7, None),
        _named_row(8, ""),
        _named_row(9, "   ", "tst"),
    )

    resolutions = _resolve_all(catalog, *rows)

    no_identifier = (ResolutionStatus.UNRESOLVED, "import_no_exact_identifier", None)
    assert [(r.status, _code(r), _printing_id(r)) for r in resolutions] == [
        (ResolutionStatus.UNRESOLVED, "import_unknown_scryfall_id", None),
        (ResolutionStatus.UNRESOLVED, "import_unknown_printing", None),
        (ResolutionStatus.UNRESOLVED, "import_invalid_set_or_collector_number", None),
        (ResolutionStatus.AMBIGUOUS, "import_conflicting_identifiers", None),
        (ResolutionStatus.UNRESOLVED, "import_printing_not_allowed", None),
        (ResolutionStatus.EXACT, None, bolt.id),
        no_identifier,
        no_identifier,
        no_identifier,
    ]
    # The exact stage's two queries only; no name was sent.
    assert len(catalog.statements) == 2


def test_names_the_database_cannot_hold_are_unresolved_without_a_query(catalog: Catalog) -> None:
    resolutions = _resolve_all(
        catalog,
        # PostgreSQL text cannot hold NUL; UTF-8 cannot encode a lone surrogate.
        _named_row(1, "Opt\x00"),
        _named_row(2, "Op\ud800t", "tst"),
    )

    assert [(r.status, _code(r)) for r in resolutions] == [
        (ResolutionStatus.UNRESOLVED, "import_invalid_card_name")
    ] * 2
    assert catalog.statements == []


def test_candidates_are_capped_at_twenty_with_the_total_count(catalog: Catalog) -> None:
    tst_id = catalog.printings["bolt"].set_id
    plains = [_named(tst_id, f"P{number}", "Plains") for number in reversed(range(10, 35))]
    catalog.session.add_all(plains)
    catalog.session.commit()
    catalog.session.expunge_all()

    (resolution,) = _resolve_all(catalog, _named_row(1, "plains"))

    expected = [card.id for card in sorted(plains, key=lambda card: card.collector_number)]
    assert resolution.status is ResolutionStatus.AMBIGUOUS
    assert resolution.candidate_count == 25
    assert _candidate_ids(resolution) == expected[:20]


def test_the_full_resolution_stays_at_five_queries_for_large_batches(catalog: Catalog) -> None:
    bolt = catalog.printings["bolt"]
    first_rows = (
        _row(1, scryfall_id=bolt.scryfall_id),
        _row(2, set_code="tst", collector_number="7"),
        _named_row(3, "Lightning Helix"),
    )
    small = _resolve_all(catalog, *first_rows)
    small_count = len(catalog.statements)
    rows = [
        _row(line, scryfall_id=uuid.uuid4())
        if line % 3 == 0
        else _row(line, set_code=f"s{line % 50}", collector_number=str(line))
        if line % 3 == 1
        else _named_row(line, f"Unknown Card {line}")
        for line in range(4, limits.MAX_ROWS + 1)
    ]
    large = _resolve_all(catalog, *first_rows, *rows)

    # Plus one each for the unknown set codes' Arena and MTGO codes and the unknown names'
    # front faces (#591).
    assert (small_count, len(catalog.statements)) == (3, 5)
    assert len(large) == limits.MAX_ROWS
    expected = [bolt.id, catalog.printings["seven"].id, catalog.printings["helix"].id]
    assert [_printing_id(r) for r in small] == [_printing_id(r) for r in large[:3]] == expected
    assert {_code(r) for r in large[3:]} == {
        "import_unknown_scryfall_id",
        "import_unknown_printing",
        "import_unknown_card_name",
    }


def _destination_rows(catalog: Catalog) -> tuple[ImportRow, ...]:
    bolt = catalog.printings["bolt"]
    return (
        _row(1, scryfall_id=bolt.scryfall_id),
        _named_row(2, "Lightning Helix"),
        _named_row(3, "Opt"),
        _named_row(4, "Opt", "tst"),
        _row(5, set_code="dup", collector_number="5"),
        _row(6, scryfall_id=bolt.scryfall_id, set_code="tst", collector_number="7"),
        _named_row(7, "Unknown Card"),
        _row(8, scryfall_id=uuid.uuid4()),
    )


def test_a_vault_import_never_selects_a_printing_for_an_ambiguous_row(catalog: Catalog) -> None:
    rows = _destination_rows(catalog)
    strict = [_summary(r) for r in _resolve_all(catalog, *rows)]

    resolutions = _resolve_for(catalog, ImportDestination.PROFILE_VAULT, *rows)

    exact, ambiguous, unresolved = (
        ResolutionStatus.EXACT,
        ResolutionStatus.AMBIGUOUS,
        ResolutionStatus.UNRESOLVED,
    )
    assert [r.status for r in resolutions] == [exact, exact, *[ambiguous] * 4, *[unresolved] * 2]
    assert [r.printing for r in resolutions if r.status is not exact] == [None] * 6
    assert [_summary(r) for r in resolutions] == strict


def test_a_deck_import_infers_the_first_candidate_for_name_ambiguity_only(
    catalog: Catalog,
) -> None:
    p = catalog.printings
    rows = _destination_rows(catalog)
    strict = [_summary(r) for r in _resolve_all(catalog, *rows)]

    resolutions = _resolve_for(catalog, ImportDestination.PROFILE_DECK, *rows)

    assert [r.row for r in resolutions] == list(rows)
    assert [(r.status, _printing_id(r), _code(r)) for r in resolutions] == [
        (ResolutionStatus.EXACT, p["bolt"].id, None),
        (ResolutionStatus.EXACT, p["helix"].id, None),
        (ResolutionStatus.INFERRED, p["opt_dup"].id, "import_inferred_printing"),
        (ResolutionStatus.INFERRED, p["opt_tst_30"].id, "import_inferred_printing"),
        (ResolutionStatus.AMBIGUOUS, None, "import_ambiguous_printing"),
        (ResolutionStatus.AMBIGUOUS, None, "import_conflicting_identifiers"),
        (ResolutionStatus.UNRESOLVED, None, "import_unknown_card_name"),
        (ResolutionStatus.UNRESOLVED, None, "import_unknown_scryfall_id"),
    ]
    # Inferred rows keep the strict candidates and count, so the user can pick another.
    for inferred, ambiguous in zip(resolutions[2:4], strict[2:4], strict=True):
        assert (_candidate_ids(inferred), inferred.candidate_count) == ambiguous[3:]
        assert inferred.issue is not None
        assert inferred.issue.line_number == inferred.row.line_number
    # Every other row is what the strict policy returns.
    assert [_summary(r) for r in resolutions[:2] + resolutions[4:]] == strict[:2] + strict[4:]


def test_deck_inference_picks_the_same_printing_on_every_run_and_row_order(
    catalog: Catalog,
) -> None:
    rows = _destination_rows(catalog)

    runs = [
        [_summary(r) for r in _resolve_for(catalog, ImportDestination.PROFILE_DECK, *rows)]
        for _ in range(3)
    ]
    reversed_run = _resolve_for(catalog, ImportDestination.PROFILE_DECK, *reversed(rows))

    assert runs[0] == runs[1] == runs[2]
    assert [_summary(r) for r in reversed(reversed_run)] == runs[0]


def _resolve_for_season(
    catalog: Catalog, season_set_ids: set[uuid.UUID], *rows: ImportRow
) -> list[tuple[ResolutionStatus, uuid.UUID | None, str | None, list[uuid.UUID], int]]:
    catalog.statements.clear()
    resolutions = asyncio.run(
        resolve_for_destination(
            SQLiteSeasonSession(catalog.session),
            rows,
            ImportDestination.SEASON_WEEKLY_ADD,
            season_set_ids=season_set_ids,
        )
    )
    return [
        (r.status, _printing_id(r), _code(r), _candidate_ids(r), r.candidate_count)
        for r in resolutions
    ]


def test_a_weekly_add_import_only_matches_printings_in_the_season_sets(catalog: Catalog) -> None:
    p = catalog.printings
    tst, old = p["bolt"].set_id, p["opt_old"].set_id
    exact, ambiguous, unresolved = (
        ResolutionStatus.EXACT,
        ResolutionStatus.AMBIGUOUS,
        ResolutionStatus.UNRESOLVED,
    )
    not_in_season = "import_printing_not_in_season"
    rows = (
        _row(1, scryfall_id=p["bolt"].scryfall_id),
        _row(2, set_code="tst", collector_number="99"),
        _named_row(3, "Opt"),
        _named_row(4, "Opt", "dup"),
        _named_row(5, "Lightning Helix"),
        _named_row(6, "Forbidden Card"),
        _named_row(7, "Unknown Card"),
    )

    # Only season printings are candidates and counted; one left is exact, as for any name.
    assert _resolve_for_season(catalog, {old}, *rows) == [
        (unresolved, None, not_in_season, [], 0),
        (unresolved, None, "import_printing_not_allowed", [], 0),
        (exact, p["opt_old"].id, None, [], 0),
        (exact, p["opt_old"].id, None, [], 0),
        (unresolved, None, not_in_season, [], 0),
        (unresolved, None, "import_printing_not_allowed", [], 0),
        (unresolved, None, "import_unknown_card_name", [], 0),
    ]
    season_opts = [p["opt_tst_30"].id, p["opt_tst_31"].id, p["opt_old"].id]
    assert _resolve_for_season(catalog, {tst, old}, *rows) == [
        (exact, p["bolt"].id, None, [], 0),
        (unresolved, None, "import_printing_not_allowed", [], 0),
        (ambiguous, None, "import_ambiguous_card_name", season_opts, 3),
        # A set code outside the season falls back to every season set.
        (ambiguous, None, "import_ambiguous_card_name", season_opts, 3),
        (exact, p["helix"].id, None, [], 0),
        (unresolved, None, "import_printing_not_allowed", [], 0),
        (unresolved, None, "import_unknown_card_name", [], 0),
    ]
    (row,) = asyncio.run(
        resolve_for_destination(
            SQLiteSeasonSession(catalog.session),
            rows[:1],
            ImportDestination.SEASON_WEEKLY_ADD,
            season_set_ids={old},
        )
    )
    assert row.issue is not None
    assert row.issue.message == "Not in this season's sets."
