from __future__ import annotations

from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path
from uuid import UUID

import pytest

from app.core.errors import ApiError
from app.modules.imports import limits
from app.modules.imports.csv_parser import parse_csv, parse_records
from app.modules.imports.domain import ImportKind, ImportRow, ParseResult, SourceSection

FIXTURES = Path(__file__).parent / "fixtures" / "imports"
MAIN = SourceSection.MAINBOARD


def _fixture(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def _issues(result: ParseResult) -> list[tuple[int, str]]:
    return [(issue.line_number, issue.code) for issue in result.issues]


def _names(result: ParseResult) -> list[tuple[int, str | None]]:
    return [(row.line_number, row.card_name) for row in result.rows]


def _fatal_code(text: str) -> str:
    with pytest.raises(ApiError) as caught:
        parse_csv(text, kind=ImportKind.DECK)
    assert caught.value.status_code == 422
    return caught.value.code


def test_csv_collection_maps_header_aliases_and_ignores_unknown_columns() -> None:
    result = parse_csv(_fixture("csv/collection.csv"), kind=ImportKind.COLLECTION)

    assert result.kind is ImportKind.COLLECTION
    assert result.issues == ()
    assert [
        (
            row.line_number,
            row.quantity,
            row.card_name,
            row.set_code,
            row.collector_number,
            row.finish_hint,
            row.scryfall_id,
        )
        for row in result.rows
    ] == [
        (2, 4, "Lightning Bolt", "2xm", "129", None, None),
        (3, 2, "Borrowing 100,000 Arrows", "ptk", "26", "foil", None),
        (4, 1, "Jötun Grunt", "csp", "8", None, None),
        (5, 1, None, None, None, None, UUID("00000000-0000-4000-8000-000000000001")),
        (6, 4, "Lightning Bolt", "2xm", "129", None, None),
    ]
    assert all(row.section is SourceSection.COLLECTION for row in result.rows)
    assert all(dict(row.source_metadata) == {} for row in result.rows)
    assert result.rows[0].source_text == "Lightning Bolt,4,2XM,129,,Near Mint,,0.50"


def test_tsv_deck_uses_the_section_column_and_keeps_unknown_sections() -> None:
    result = parse_csv(_fixture("tsv/deck.tsv"), kind=ImportKind.DECK, delimiter="\t")

    assert result.issues == ()
    assert [(row.line_number, row.card_name, row.section) for row in result.rows] == [
        (2, "Atraxa, Praetors' Voice", SourceSection.COMMANDER),
        (3, "Lightning Bolt", MAIN),
        (4, "Counterspell", MAIN),
        (5, "Pyroblast", SourceSection.SIDEBOARD),
        (6, "Treasure", SourceSection.UNKNOWN),
    ]
    assert dict(result.rows[4].source_metadata) == {"section": "Tokens"}
    assert dict(result.rows[2].source_metadata) == {}


@pytest.mark.parametrize(
    ("name", "delimiter"),
    [("csv/reordered-columns.csv", ","), ("tsv/collection.tsv", "\t")],
)
def test_the_generic_collection_parses_the_same_in_every_layout(name: str, delimiter: str) -> None:
    def cards(text: str, delimiter: str = ",") -> list[ImportRow]:
        result = parse_csv(text, kind=ImportKind.COLLECTION, delimiter=delimiter)
        assert result.issues == ()
        # Only the re-joined source text differs between layouts.
        return [replace(row, source_text="") for row in result.rows]

    assert cards(_fixture(name), delimiter) == cards(_fixture("csv/collection.csv"))


def test_quoted_values_keep_commas_quotes_and_line_breaks() -> None:
    result = parse_csv(_fixture("csv/quoted-values.csv"), kind=ImportKind.COLLECTION)

    assert result.issues == ()
    assert [
        (row.line_number, row.quantity, row.card_name, row.set_code) for row in result.rows
    ] == [
        (2, 2, "Borrowing 100,000 Arrows", "ptk"),
        (3, 1, 'Kongming, "Sleeping Dragon"', "ptk"),
        (4, 1, "Fire // Ice", None),
        (6, 4, "Lightning Bolt", "2xm"),
    ]


def test_duplicate_printings_stay_separate_rows_in_order() -> None:
    result = parse_csv(_fixture("csv/duplicate-printings.csv"), kind=ImportKind.COLLECTION)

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
        (2, 4, "Lightning Bolt", "2xm", "129", None),
        (3, 1, "Lightning Bolt", "2xm", "129", "foil"),
        (4, 2, "Lightning Bolt", "2xm", "129", None),
        (5, 1, "Lightning Bolt", "m11", "149", None),
        # Name only: many printings match, so the resolver cannot pick one.
        (6, 3, "Lightning Bolt", None, None, None),
    ]


def test_scryfall_id_collection_identifies_every_row_by_id() -> None:
    result = parse_csv(_fixture("providers/scryfall-id-collection.csv"), kind=ImportKind.COLLECTION)

    assert result.issues == ()
    assert [
        (row.line_number, row.quantity, row.card_name, row.scryfall_id, row.finish_hint)
        for row in result.rows
    ] == [
        (2, 4, None, UUID("00000000-0000-4000-8000-000000000301"), "nonfoil"),
        (3, 1, None, UUID("00000000-0000-4000-8000-000000000302"), "foil"),
        (4, 1, None, UUID("00000000-0000-4000-8000-000000000301"), "foil"),
    ]
    assert all(row.section is SourceSection.COLLECTION for row in result.rows)


@pytest.mark.parametrize(
    "text",
    [
        "Quantity,Name,Set,Collector Number,Finish,Board\n2,Opt,XLN,65,Foil,Sideboard",
        " qty , CARD NAME ,set code,card number,FOIL,category\n2,Opt,XLN,65,Foil,Sideboard",
        "Category,Foil,Card Number,Edition,Card,Count\nSideboard,Foil,65,XLN,Opt,2",
        "Section,Collector #,Finish,Set,Card,Qty\nSideboard,65,Foil,XLN,Opt,2",
    ],
)
def test_header_aliases_are_case_insensitive_trimmed_and_order_independent(text: str) -> None:
    row = parse_csv(text, kind=ImportKind.DECK).rows[0]

    assert (
        row.quantity,
        row.card_name,
        row.set_code,
        row.collector_number,
        row.finish_hint,
        row.section,
    ) == (2, "Opt", "xln", "65", "foil", SourceSection.SIDEBOARD)


@pytest.mark.parametrize("delimiter", [",", "\t"], ids=["csv", "tsv"])
@pytest.mark.parametrize("alias", ["SCRYFALL ID", "ScryfallId", "scryfall uuid"])
def test_scryfall_id_column_alone_identifies_cards(alias: str, delimiter: str) -> None:
    card_id = "00000000-0000-4000-8000-000000000002"
    text = f"{alias}{delimiter}Quantity\n{card_id}{delimiter}1"

    row = parse_csv(text, kind=ImportKind.DECK, delimiter=delimiter).rows[0]

    assert (row.card_name, row.scryfall_id) == (None, UUID(card_id))


def test_scryfall_id_rows_keep_hints_and_bad_ids_fail_only_their_own_line() -> None:
    result = parse_csv(
        "Scryfall ID,Quantity,Name,Set,Collector Number\n"
        "00000000-0000-4000-8000-000000000003,2,Opt,XLN,65\n"
        "{00000000-0000-4000-8000-000000000004},1,Ponder,M21,\n"
        "not-a-uuid,1,Preordain,,\n"
        "00000000-0000-4000-8000-000000000005,1,,,\n",
        kind=ImportKind.DECK,
    )

    # A bad ID never falls back to the name on the same row.
    assert _issues(result) == [(3, "import_invalid_scryfall_id"), (4, "import_invalid_scryfall_id")]
    assert [
        (row.line_number, row.card_name, row.set_code, row.collector_number, row.scryfall_id)
        for row in result.rows
    ] == [
        (2, "Opt", "xln", "65", UUID("00000000-0000-4000-8000-000000000003")),
        (5, None, None, None, UUID("00000000-0000-4000-8000-000000000005")),
    ]


@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"])
def test_quoted_fields_keep_the_physical_start_line(newline: str) -> None:
    text = newline.join(
        [
            "\N{ZERO WIDTH NO-BREAK SPACE}Quantity,Name",
            '1,"Fire, Ice"',
            '1,"Say ""Hi"""',
            f'1,"Line{newline}Break"',
            "1,Opt",
        ]
    )

    result = parse_csv(text, kind=ImportKind.DECK)

    assert result.issues == ()
    assert _names(result) == [
        (2, "Fire, Ice"),
        (3, 'Say "Hi"'),
        (4, f"Line{newline}Break"),
        (6, "Opt"),
    ]


def test_malformed_rows_are_row_issues_and_valid_siblings_still_parse() -> None:
    result = parse_csv(_fixture("csv/malformed-rows.csv"), kind=ImportKind.DECK)

    assert _names(result) == [(2, "Lightning Bolt"), (9, "Preordain")]
    assert _issues(result) == [
        (3, "import_invalid_quantity"),
        (4, "import_invalid_quantity"),
        (5, "import_invalid_quantity"),
        (6, "import_invalid_quantity"),
        (7, "import_missing_card_identity"),
        (8, "import_invalid_scryfall_id"),
    ]


def test_quantity_digits_are_bounded_before_conversion() -> None:
    result = parse_csv(
        f"Quantity,Name\n{'9' * 5000},Opt\n{limits.MAX_ROW_QUANTITY + 1},Opt\n+3,Opt",
        kind=ImportKind.DECK,
    )

    assert _issues(result) == [(2, "import_invalid_quantity"), (3, "import_quantity_too_large")]
    assert [row.quantity for row in result.rows] == [3]


def test_blank_short_and_long_rows() -> None:
    result = parse_csv(
        "\n\nQuantity,Name,Set\n\n1,Opt\n,,\n  ,  \n1,Ponder,M21,extra\n",
        kind=ImportKind.DECK,
    )

    assert result.issues == ()
    assert [(row.line_number, row.card_name, row.set_code) for row in result.rows] == [
        (5, "Opt", None),
        (8, "Ponder", "m21"),
    ]


def test_source_text_stops_at_the_diagnostic_budget() -> None:
    class Fields(list[str]):
        """Fails when read past the fields the stored prefix needs."""

        def __iter__(self) -> Iterator[str]:
            for index, value in enumerate(super().__iter__()):
                assert index < 3, "fields read past the diagnostic budget"
                yield value

    record = Fields(["Opt", "1", "y" * 600, *[""] * 1_000])

    result = parse_records(
        [(1, ["Name", "Quantity"]), (2, record)], kind=ImportKind.DECK, separator=","
    )

    assert [row.source_text for row in result.rows] == [
        ("Opt,1," + "y" * 600)[: limits.MAX_DIAGNOSTIC_CHARS]
    ]


def test_duplicate_rows_stay_separate() -> None:
    result = parse_csv("Quantity,Name\n1,Opt\n1,Opt", kind=ImportKind.DECK)

    assert _names(result) == [(2, "Opt"), (3, "Opt")]


@pytest.mark.parametrize("text", ["", "\N{ZERO WIDTH NO-BREAK SPACE}", "\n\n", "Quantity,Name\n"])
def test_empty_or_header_only_input_has_no_rows(text: str) -> None:
    result = parse_csv(text, kind=ImportKind.DECK)

    assert (result.rows, result.issues) == ((), ())


@pytest.mark.parametrize(
    "text",
    [
        "Name\nOpt",
        "Quantity,Set\n1,XLN",
        "Quantity,Name,Card\n1,Opt,Opt",
        "Qty,Count,Name\n1,1,Opt",
    ],
)
def test_missing_or_ambiguous_header_is_fatal(text: str) -> None:
    assert _fatal_code(text) == "import_invalid_header"


@pytest.mark.parametrize(
    "text",
    [
        'Quantity,Name\n1,"Opt\n1,Ponder',
        'Quantity,Name\n1,"Opt"x',
        "Quantity,Name\n1," + "x" * 200_000,
    ],
    ids=["unterminated-quote", "text-after-quote", "oversized-field"],
)
def test_malformed_csv_is_fatal_without_echoing_content(text: str) -> None:
    with pytest.raises(ApiError) as caught:
        parse_csv(text, kind=ImportKind.DECK)

    assert (caught.value.status_code, caught.value.code) == (422, "import_invalid_file")
    assert "Opt" not in caught.value.message
    assert "xxx" not in caught.value.message


@pytest.mark.parametrize("row", ["1,Opt", "0,Opt"])
def test_processed_row_count_is_capped(row: str) -> None:
    at_limit = "Quantity,Name\n" + "\n".join([row] * limits.MAX_ROWS)

    result = parse_csv(at_limit, kind=ImportKind.DECK)

    assert len(result.rows) + len(result.issues) == limits.MAX_ROWS
    with pytest.raises(ApiError) as caught:
        parse_csv(at_limit + "\n" + row, kind=ImportKind.DECK)
    assert caught.value.code == "import_row_limit_exceeded"
