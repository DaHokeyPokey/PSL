from __future__ import annotations

from pathlib import Path

import pytest

from app.core.errors import ApiError
from app.modules.imports import limits
from app.modules.imports.domain import ImportKind, ParseResult, SourceSection
from app.modules.imports.text_parser import parse_text

FIXTURES = Path(__file__).parent / "fixtures" / "imports" / "text"
MAIN = SourceSection.MAINBOARD


def _fixture(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def _issues(result: ParseResult) -> list[tuple[int, str]]:
    return [(issue.line_number, issue.code) for issue in result.issues]


def test_simple_deck_parses_quantities_names_and_printing_hints() -> None:
    result = parse_text(_fixture("simple-deck.txt"), kind=ImportKind.DECK)

    assert result.kind is ImportKind.DECK
    assert result.issues == ()
    assert [
        (row.line_number, row.quantity, row.card_name, row.set_code, row.collector_number)
        for row in result.rows
    ] == [
        (1, 4, "Lightning Bolt", None, None),
        (2, 2, "Counterspell", None, None),
        (3, 1, "Sol Ring", "c21", "263"),
    ]
    assert all(row.section is MAIN for row in result.rows)
    assert result.rows[2].source_text == "1 Sol Ring (C21) 263"


def test_section_headings_apply_to_following_rows_and_unknown_sections_are_kept() -> None:
    result = parse_text(_fixture("sections-deck.txt"), kind=ImportKind.DECK)

    assert result.issues == ()
    assert [(row.line_number, row.card_name, row.section) for row in result.rows] == [
        (2, "Atraxa, Praetors' Voice", SourceSection.COMMANDER),
        (5, "Lightning Bolt", MAIN),
        (6, "Counterspell", MAIN),
        (9, "Pyroblast", SourceSection.SIDEBOARD),
        (12, "Lurrus of the Dream-Den", SourceSection.UNKNOWN),
        (15, "Treasure", SourceSection.UNKNOWN),
    ]
    assert dict(result.rows[1].source_metadata) == {}
    assert dict(result.rows[4].source_metadata) == {"section": "Companion"}
    assert dict(result.rows[5].source_metadata) == {"section": "Tokens"}


@pytest.mark.parametrize(
    ("kind", "section"),
    [(ImportKind.DECK, MAIN), (ImportKind.COLLECTION, SourceSection.COLLECTION)],
)
def test_rows_before_any_heading_use_the_import_kind_default(
    kind: ImportKind, section: SourceSection
) -> None:
    assert parse_text("1 Opt", kind=kind).rows[0].section is section


def test_malformed_rows_are_line_issues_and_valid_siblings_still_parse() -> None:
    result = parse_text(_fixture("malformed-rows.txt"), kind=ImportKind.DECK)

    assert [(row.line_number, row.card_name) for row in result.rows] == [
        (1, "Lightning Bolt"),
        (7, "Opt"),
    ]
    assert _issues(result) == [
        (2, "import_invalid_quantity"),
        (3, "import_invalid_quantity"),
        (4, "import_missing_card_identity"),
        (5, "import_invalid_row"),
        (6, "import_invalid_printing_hint"),
    ]


@pytest.mark.parametrize("heading", ["About", "about:", "ABOUT :"])
def test_an_arena_about_block_is_skipped(heading: str) -> None:
    result = parse_text(
        f"{heading}\nName My Deck\n\nDeck\n4 Lightning Bolt (M11) 149", kind=ImportKind.DECK
    )

    assert result.issues == ()
    assert [(row.line_number, row.card_name, row.section) for row in result.rows] == [
        (5, "Lightning Bolt", MAIN)
    ]


def test_a_card_line_in_an_about_block_keeps_the_current_section() -> None:
    result = parse_text("Sideboard\nAbout\nName My Deck\n1 Opt", kind=ImportKind.DECK)

    assert result.issues == ()
    assert [(row.card_name, row.section) for row in result.rows] == [
        ("Opt", SourceSection.SIDEBOARD)
    ]


@pytest.mark.parametrize("closing_heading", ["Deck", "Sideboard:", "Tokens:"])
def test_a_name_line_outside_an_about_block_is_an_invalid_row(closing_heading: str) -> None:
    result = parse_text(
        f"Name Early\nAbout\nName My Deck\n{closing_heading}\nName Late\n1 Opt",
        kind=ImportKind.DECK,
    )

    assert _issues(result) == [(1, "import_invalid_row"), (5, "import_invalid_row")]
    assert [row.card_name for row in result.rows] == ["Opt"]


def test_unicode_card_names_are_preserved_exactly() -> None:
    result = parse_text(_fixture("unicode-names.txt"), kind=ImportKind.DECK)

    assert [row.card_name for row in result.rows] == [
        "Jötun Grunt",
        "Lim-Dûl's Vault",
        "Æther Vial",
    ]


def test_curly_apostrophes_and_no_break_spaces_from_a_phone_are_kept_as_written() -> None:
    # Matching them to the cards' names is the resolver's job (#925).
    result = parse_text(_fixture("phone-names.txt"), kind=ImportKind.DECK)

    assert result.issues == ()
    assert [(row.quantity, row.card_name) for row in result.rows] == [
        (1, "Urza\N{RIGHT SINGLE QUOTATION MARK}s Saga"),
        (1, "Lightning\N{NO-BREAK SPACE}Bolt"),
        (2, "Lim-Dûl\N{RIGHT SINGLE QUOTATION MARK}s Vault"),
    ]


@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"])
def test_line_endings_bom_and_blank_lines(newline: str) -> None:
    lines = ["4 Lightning Bolt", "", "   ", "2x  Counterspell  "]
    result = parse_text(
        "\N{ZERO WIDTH NO-BREAK SPACE}" + newline.join(lines) + newline, kind=ImportKind.DECK
    )

    assert [(row.line_number, row.quantity, row.card_name) for row in result.rows] == [
        (1, 4, "Lightning Bolt"),
        (4, 2, "Counterspell"),
    ]
    assert result.rows[0].source_text == "4 Lightning Bolt"
    assert result.rows[1].source_text == "2x  Counterspell  "


def test_duplicate_rows_stay_separate() -> None:
    result = parse_text("4 Lightning Bolt\n4 Lightning Bolt", kind=ImportKind.DECK)

    assert [row.line_number for row in result.rows] == [1, 2]


@pytest.mark.parametrize(
    ("line", "name", "set_code", "collector_number"),
    [
        ("1 Erase (Not the Urza's Legacy One)", "Erase (Not the Urza's Legacy One)", None, None),
        ("1 Lightning Bolt (2XM)", "Lightning Bolt", "2xm", None),
        ("1 Lightning Bolt (2XM) 129a", "Lightning Bolt", "2xm", "129a"),
        (
            "1 Erase (Not the Urza's Legacy One) (UGL) 12",
            "Erase (Not the Urza's Legacy One)",
            "ugl",
            "12",
        ),
    ],
)
def test_printing_hint_only_splits_a_trailing_set_code(
    line: str, name: str, set_code: str | None, collector_number: str | None
) -> None:
    row = parse_text(line, kind=ImportKind.DECK).rows[0]

    assert (row.card_name, row.set_code, row.collector_number) == (
        name,
        set_code,
        collector_number,
    )


@pytest.mark.parametrize(
    ("line", "collector_number", "finish_hint"),
    [
        ("1 Winota, Joiner of Forces (IKO) 349 *F*", "349", "foil"),
        ("1 Winota, Joiner of Forces (IKO) *F*", None, "foil"),
        # Moxfield's etched marker (#590).
        ("1 Winota, Joiner of Forces (IKO) 349 *E*", "349", "etched"),
        ("1 Winota, Joiner of Forces (IKO) *E*", None, "etched"),
        ("1 Winota, Joiner of Forces (IKO) 349", "349", None),
    ],
)
def test_trailing_finish_marker_after_a_printing_hint_sets_the_finish_hint(
    line: str, collector_number: str | None, finish_hint: str | None
) -> None:
    result = parse_text(line, kind=ImportKind.DECK)

    assert result.issues == ()
    row = result.rows[0]
    assert (row.card_name, row.set_code, row.collector_number, row.finish_hint) == (
        "Winota, Joiner of Forces",
        "iko",
        collector_number,
        finish_hint,
    )
    assert row.source_text == line


@pytest.mark.parametrize("marker", ["*F*", "*E*"])
def test_finish_marker_without_a_printing_hint_stays_part_of_the_name(marker: str) -> None:
    row = parse_text(f"1 Winota, Joiner of Forces {marker}", kind=ImportKind.DECK).rows[0]

    assert (row.card_name, row.set_code, row.finish_hint) == (
        f"Winota, Joiner of Forces {marker}",
        None,
        None,
    )


@pytest.mark.parametrize(
    ("line", "code"),
    [
        ("1 (MH2) 267", "import_missing_card_identity"),
        ("1 (MH2)", "import_missing_card_identity"),
        ("1 Lightning Bolt (M21) 140 extra", "import_invalid_printing_hint"),
        ("1 Lightning Bolt (M21) 140 *F* extra", "import_invalid_printing_hint"),
        ("1 Lightning Bolt (M21) 140 *E* extra", "import_invalid_printing_hint"),
        ("1 Lightning Bolt (M21) 140 *X*", "import_invalid_printing_hint"),
        ("1 Lightning Bolt (M21) *F* *F*", "import_invalid_printing_hint"),
        ("1 Lightning Bolt (M21) *F* *E*", "import_invalid_printing_hint"),
        ("1 Lightning Bolt )M21(", "import_invalid_printing_hint"),
    ],
)
def test_malformed_printing_hints_are_row_issues(line: str, code: str) -> None:
    result = parse_text(f"{line}\n1 Opt", kind=ImportKind.DECK)

    assert _issues(result) == [(1, code)]
    assert [(row.line_number, row.card_name) for row in result.rows] == [(2, "Opt")]


def test_line_length_cap_applies_before_parsing() -> None:
    at_limit = "1 " + "x" * (limits.MAX_DIAGNOSTIC_CHARS - 2)
    lines = [at_limit, at_limit + "x", "4" * 5000, "1 Opt"]

    result = parse_text("\n".join(lines), kind=ImportKind.DECK)

    assert _issues(result) == [
        (1, "import_field_too_long"),
        (2, "import_line_too_long"),
        (3, "import_line_too_long"),
    ]
    assert [row.card_name for row in result.rows] == ["Opt"]


@pytest.mark.parametrize("line", ["1 Opt", "Opt"])
def test_processed_line_count_is_capped(line: str) -> None:
    at_limit = "Deck\n\n" + "\n".join([line] * limits.MAX_ROWS)

    result = parse_text(at_limit, kind=ImportKind.DECK)

    assert len(result.rows) + len(result.issues) == limits.MAX_ROWS
    with pytest.raises(ApiError) as caught:
        parse_text(at_limit + "\n" + line, kind=ImportKind.DECK)
    assert caught.value.code == "import_row_limit_exceeded"
