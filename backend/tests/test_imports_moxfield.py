"""Moxfield export compatibility (#105) through the generic text and CSV parsers.

Fixtures under `fixtures/imports/providers/moxfield/` are made-up decks and
collections with sanitized tags, prices and timestamps.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.modules.imports.csv_parser import parse_csv
from app.modules.imports.domain import ImportKind, SourceSection
from app.modules.imports.text_parser import parse_text

FIXTURES = Path(__file__).parent / "fixtures" / "imports" / "providers" / "moxfield"
MAIN = SourceSection.MAINBOARD
SIDE = SourceSection.SIDEBOARD


def _fixture(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def test_copy_for_moxfield_keeps_printings_foils_and_the_sideboard() -> None:
    # Moxfield "Copy for Moxfield" deck export, verified 2026-11-24 from public sources.
    result = parse_text(_fixture("copy-for-moxfield.txt"), kind=ImportKind.DECK)

    assert result.issues == ()
    assert [
        (
            row.line_number,
            row.quantity,
            row.card_name,
            row.set_code,
            row.collector_number,
            row.finish_hint,
            row.section,
        )
        for row in result.rows
    ] == [
        (1, 1, "Winota, Joiner of Forces", "iko", "349", "foil", MAIN),
        (2, 1, "Needleverge Pathway // Pillarverge Pathway", "znr", "288", "foil", MAIN),
        (3, 3, "Plains", "pss2", "1", "foil", MAIN),
        (4, 1, "Zurzoth, Chaos Rider", "jmp", "27", None, MAIN),
        (5, 1, "Swamp", "7ed", "349★", None, MAIN),
        (6, 1, "Arcane Signet", "plst", "ODY-315", None, MAIN),
        (9, 1, "Blood Moon", "2xm", "118", None, SIDE),
    ]
    assert all(dict(row.source_metadata) == {} for row in result.rows)


def test_single_slash_split_name_passes_through_as_written() -> None:
    row = parse_text("1 Cut / Ribbons (AKH) 223", kind=ImportKind.DECK).rows[0]

    assert (row.card_name, row.set_code, row.collector_number) == (
        "Cut / Ribbons",
        "akh",
        "223",
    )


def test_copy_for_arena_maps_sections_and_keeps_the_about_block_visible() -> None:
    # Moxfield "Copy for Arena" deck export, verified 2026-11-24 from public sources.
    result = parse_text(_fixture("copy-for-arena.txt"), kind=ImportKind.DECK)

    # The About block is neither a card nor a heading: row issues, never dropped.
    assert [(issue.line_number, issue.code) for issue in result.issues] == [
        (1, "import_invalid_row"),
        (2, "import_invalid_row"),
    ]
    assert [(row.line_number, row.card_name, row.section) for row in result.rows] == [
        (5, "Winota, Joiner of Forces", SourceSection.COMMANDER),
        (8, "Zurzoth, Chaos Rider", MAIN),
        (11, "Blood Moon", SIDE),
    ]


def test_copy_for_mtgo_parses_cards_and_the_sideboard() -> None:
    # Moxfield "Copy for MTGO" deck export, verified 2026-11-24 from public sources.
    # Copy for MTGO: cards and sideboard parse; the trailing commander block is not detected yet (#103).
    result = parse_text(_fixture("copy-for-mtgo.txt"), kind=ImportKind.DECK)

    assert result.issues == ()
    assert [(row.line_number, row.quantity, row.card_name) for row in result.rows] == [
        (1, 1, "Zurzoth, Chaos Rider"),
        (2, 1, "Arcane Signet"),
        (3, 3, "Plains"),
        (6, 1, "Blood Moon"),
        (8, 1, "Winota, Joiner of Forces"),
    ]
    assert [row.section for row in result.rows[:4]] == [MAIN, MAIN, MAIN, SIDE]


@pytest.mark.xfail(
    strict=True,
    reason="Copy for MTGO doesn't mark its commander; needs format detection (#103)",
)
def test_copy_for_mtgo_marks_the_trailing_commander_block() -> None:
    result = parse_text(_fixture("copy-for-mtgo.txt"), kind=ImportKind.DECK)

    assert [(row.card_name, row.section) for row in result.rows] == [
        ("Zurzoth, Chaos Rider", MAIN),
        ("Arcane Signet", MAIN),
        ("Plains", MAIN),
        ("Blood Moon", SIDE),
        ("Winota, Joiner of Forces", SourceSection.COMMANDER),
    ]


def test_collection_csv_maps_count_printing_and_foil_only() -> None:
    # Moxfield collection CSV export, verified 2026-11-24 from public sources.
    # Moxfield writes CRLF; git may check the fixture out with either line ending.
    text = _fixture("collection.csv").replace("\n", "\r\n")

    result = parse_csv(text, kind=ImportKind.COLLECTION)

    assert result.issues == ()
    assert [
        (
            row.line_number,
            row.quantity,
            row.card_name,
            row.set_code,
            row.collector_number,
            row.finish_hint,
        )
        for row in result.rows
    ] == [
        (2, 1, "Aragorn, the Uniter", "ltr", "741z", "foil"),
        (3, 2, "Delver of Secrets // Insectile Aberration", "isd", "51", None),
    ]
    assert all(row.section is SourceSection.COLLECTION for row in result.rows)
    # Tradelist count, condition, language, tags, price and alter/proxy never reach the row.
    assert all(dict(row.source_metadata) == {} for row in result.rows)


def test_unverified_maybeboard_and_companion_headings_keep_their_rows() -> None:
    # Unverified: Moxfield-style MAYBEBOARD: and Companion headings not seen in a real export.
    text = "1 Opt\n\nMAYBEBOARD:\n1 Brainstorm\n\nCompanion\n1 Lurrus of the Dream-Den"

    result = parse_text(text, kind=ImportKind.DECK)

    assert result.issues == ()
    assert [(row.line_number, row.card_name, row.section) for row in result.rows] == [
        (1, "Opt", MAIN),
        (4, "Brainstorm", SourceSection.MAYBEBOARD),
        (7, "Lurrus of the Dream-Den", SourceSection.UNKNOWN),
    ]
    assert dict(result.rows[2].source_metadata) == {"section": "Companion"}
