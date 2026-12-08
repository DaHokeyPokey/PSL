"""Card file exports (#274, AID-490, AID-492): the files the four export routes send.

Every format is read back with the existing import parsers: PSL CSV and Excel through
format dispatch, the Moxfield and Archidekt layouts through the compatibility parsers.
"""

from __future__ import annotations

import csv
import io
import uuid
import zipfile

import pytest
from openpyxl import load_workbook

from app.modules.cards.models import CardFinish
from app.modules.imports.csv_parser import parse_csv
from app.modules.imports.dispatch import parse_import_source
from app.modules.imports.domain import ImportKind, ParseResult, SourceSection
from app.modules.imports.exports import ExportFormat, ExportRow, build_export
from app.modules.imports.text_parser import parse_text

BOLT = ExportRow(
    quantity=4,
    name="Lightning Bolt",
    set_code="mst",
    set_name="Main Set",
    collector_number="1",
    scryfall_id=uuid.UUID("00000000-0000-4000-8000-000000000001"),
    finish=CardFinish.FOIL,
)
DELVER = ExportRow(
    quantity=2,
    name="Delver of Secrets // Insectile Aberration",
    set_code="isd",
    set_name="Innistrad",
    collector_number="51★",
    scryfall_id=uuid.UUID("00000000-0000-4000-8000-000000000002"),
    finish=CardFinish.NONFOIL,
)
# The Vault and decks keep no finish.
ERASE = ExportRow(
    quantity=1,
    name="Erase (Not the Urza's Legacy One)",
    set_code="unh",
    set_name="Unhinged",
    collector_number="5",
    scryfall_id=uuid.UUID("00000000-0000-4000-8000-000000000003"),
)
ROWS = (BOLT, DELVER, ERASE)
DECK_ROWS = tuple(
    ExportRow(
        quantity=row.quantity,
        name=row.name,
        set_code=row.set_code,
        set_name=row.set_name,
        collector_number=row.collector_number,
        scryfall_id=row.scryfall_id,
    )
    for row in ROWS
)
HEADER = ["Quantity", "Name", "Set code", "Set name", "Collector number", "Finish", "Scryfall ID"]
CSV_TYPE = "text/csv; charset=utf-8"
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
TEXT_TYPE = "text/plain; charset=utf-8"


def _reimported(result: object) -> list[tuple[object, ...]]:
    assert isinstance(result, ParseResult)
    assert result.issues == ()
    return [
        (
            row.quantity,
            row.card_name,
            row.set_code,
            row.collector_number,
            row.scryfall_id,
            row.finish_hint,
            row.section,
        )
        for row in result.rows
    ]


def _csv_records(content: bytes) -> list[list[str]]:
    return list(csv.reader(io.StringIO(content.decode("utf-8-sig"), newline="")))


@pytest.mark.parametrize("export_format", [ExportFormat.CSV, ExportFormat.XLSX])
def test_a_psl_collection_export_reimports_with_the_same_cards_and_quantities(
    export_format: ExportFormat,
) -> None:
    exported = build_export(ROWS, export_format=export_format, title="Psl Vault", deck=False)

    parsed = parse_import_source(
        kind=ImportKind.COLLECTION, data=exported.content, filename=exported.filename
    )

    assert _reimported(parsed) == [
        (4, "Lightning Bolt", "mst", "1", BOLT.scryfall_id, "foil", SourceSection.COLLECTION),
        (
            2,
            "Delver of Secrets // Insectile Aberration",
            "isd",
            "51★",
            DELVER.scryfall_id,
            "nonfoil",
            SourceSection.COLLECTION,
        ),
        (
            1,
            "Erase (Not the Urza's Legacy One)",
            "unh",
            "5",
            ERASE.scryfall_id,
            None,
            SourceSection.COLLECTION,
        ),
    ]


@pytest.mark.parametrize("export_format", [ExportFormat.CSV, ExportFormat.XLSX])
def test_a_psl_deck_export_keeps_every_card_in_the_main_deck(export_format: ExportFormat) -> None:
    # PSL decks have no sideboard: every card is a main deck card, and re-imports as one.
    exported = build_export(DECK_ROWS, export_format=export_format, title="Burn", deck=True)

    parsed = parse_import_source(
        kind=ImportKind.DECK, data=exported.content, filename=exported.filename
    )

    assert [(row[0], row[1], row[4], row[5], row[6]) for row in _reimported(parsed)] == [
        (4, "Lightning Bolt", BOLT.scryfall_id, None, SourceSection.MAINBOARD),
        (
            2,
            "Delver of Secrets // Insectile Aberration",
            DELVER.scryfall_id,
            None,
            SourceSection.MAINBOARD,
        ),
        (1, "Erase (Not the Urza's Legacy One)", ERASE.scryfall_id, None, SourceSection.MAINBOARD),
    ]


def test_the_psl_csv_header_names_the_columns_the_import_reads() -> None:
    collection = _csv_records(
        build_export(ROWS, export_format=ExportFormat.CSV, title="Vault", deck=False).content
    )
    deck = _csv_records(
        build_export(DECK_ROWS, export_format=ExportFormat.CSV, title="Burn", deck=True).content
    )

    assert collection[0] == HEADER
    assert collection[1] == [
        "4",
        "Lightning Bolt",
        "mst",
        "Main Set",
        "1",
        "foil",
        "00000000-0000-4000-8000-000000000001",
    ]
    assert deck[0] == [*HEADER, "Section"]
    assert [record[-1] for record in deck[1:]] == ["Mainboard"] * 3


def test_the_excel_export_is_one_worksheet_with_the_csv_columns() -> None:
    exported = build_export(DECK_ROWS, export_format=ExportFormat.XLSX, title="Burn", deck=True)

    workbook = load_workbook(io.BytesIO(exported.content))

    assert len(workbook.worksheets) == 1
    rows = list(workbook.worksheets[0].iter_rows(values_only=True))
    assert rows[0] == (*HEADER, "Section")
    assert rows[1] == (
        4,
        "Lightning Bolt",
        "mst",
        "Main Set",
        "1",
        None,
        "00000000-0000-4000-8000-000000000001",
        "Mainboard",
    )


def test_the_moxfield_collection_csv_parses_with_the_moxfield_compatibility() -> None:
    exported = build_export(ROWS, export_format=ExportFormat.MOXFIELD, title="Vault", deck=False)
    records = _csv_records(exported.content)

    # Moxfield's own collection export header (AID-492).
    assert records[0] == [
        "Count",
        "Tradelist Count",
        "Name",
        "Edition",
        "Condition",
        "Language",
        "Foil",
        "Tags",
        "Last Modified",
        "Collector Number",
        "Alter",
        "Proxy",
        "Purchase Price",
    ]
    parsed = parse_csv(exported.content.decode("utf-8"), kind=ImportKind.COLLECTION)
    assert [(row[0], row[1], row[2], row[3], row[5]) for row in _reimported(parsed)] == [
        (4, "Lightning Bolt", "mst", "1", "foil"),
        (2, "Delver of Secrets // Insectile Aberration", "isd", "51★", None),
        (1, "Erase (Not the Urza's Legacy One)", "unh", "5", None),
    ]


def test_the_archidekt_collection_csv_parses_with_the_csv_import() -> None:
    exported = build_export(ROWS, export_format=ExportFormat.ARCHIDEKT, title="Vault", deck=False)
    records = _csv_records(exported.content)

    assert records[0] == [
        "Quantity",
        "Name",
        "Finish",
        "Set code",
        "Collector number",
        "Scryfall ID",
    ]
    assert [record[2] for record in records[1:]] == ["Foil", "Normal", ""]
    parsed = parse_csv(exported.content.decode("utf-8"), kind=ImportKind.COLLECTION)
    assert [(row[0], row[1], row[2], row[3], row[4]) for row in _reimported(parsed)] == [
        (row.quantity, row.name, row.set_code, row.collector_number, row.scryfall_id)
        for row in ROWS
    ]


def test_the_moxfield_deck_text_parses_with_the_moxfield_compatibility() -> None:
    exported = build_export(DECK_ROWS, export_format=ExportFormat.MOXFIELD, title="Burn", deck=True)

    assert exported.content.decode("utf-8").splitlines() == [
        "4 Lightning Bolt (MST) 1",
        "2 Delver of Secrets // Insectile Aberration (ISD) 51★",
        "1 Erase (Not the Urza's Legacy One) (UNH) 5",
    ]
    parsed = parse_text(exported.content.decode("utf-8"), kind=ImportKind.DECK)
    assert [(row[0], row[1], row[2], row[3], row[6]) for row in _reimported(parsed)] == [
        (row.quantity, row.name, row.set_code, row.collector_number, SourceSection.MAINBOARD)
        for row in DECK_ROWS
    ]


def test_the_archidekt_deck_text_parses_with_the_archidekt_compatibility() -> None:
    exported = build_export(
        DECK_ROWS, export_format=ExportFormat.ARCHIDEKT, title="Burn", deck=True
    )

    assert exported.content.decode("utf-8").splitlines() == [
        "4x Lightning Bolt (mst) 1",
        "2x Delver of Secrets // Insectile Aberration (isd) 51★",
        "1x Erase (Not the Urza's Legacy One) (unh) 5",
    ]
    parsed = parse_text(exported.content.decode("utf-8"), kind=ImportKind.DECK)
    assert [(row[0], row[1], row[2], row[3], row[6]) for row in _reimported(parsed)] == [
        (row.quantity, row.name, row.set_code, row.collector_number, SourceSection.MAINBOARD)
        for row in DECK_ROWS
    ]


@pytest.mark.parametrize(
    ("export_format", "deck", "filename", "media_type"),
    [
        (ExportFormat.CSV, False, "star-trek-season-pool.csv", CSV_TYPE),
        (ExportFormat.XLSX, False, "star-trek-season-pool.xlsx", XLSX_TYPE),
        (ExportFormat.MOXFIELD, False, "star-trek-season-pool-moxfield.csv", CSV_TYPE),
        (ExportFormat.ARCHIDEKT, False, "star-trek-season-pool-archidekt.csv", CSV_TYPE),
        (ExportFormat.CSV, True, "star-trek-season-pool.csv", CSV_TYPE),
        (ExportFormat.XLSX, True, "star-trek-season-pool.xlsx", XLSX_TYPE),
        (ExportFormat.MOXFIELD, True, "star-trek-season-pool-moxfield.txt", TEXT_TYPE),
        (ExportFormat.ARCHIDEKT, True, "star-trek-season-pool-archidekt.txt", TEXT_TYPE),
    ],
)
def test_each_format_names_its_file_and_type(
    export_format: ExportFormat, deck: bool, filename: str, media_type: str
) -> None:
    exported = build_export(
        DECK_ROWS if deck else ROWS,
        export_format=export_format,
        title="Star Trek Season Pool",
        deck=deck,
    )

    assert (exported.filename, exported.media_type) == (filename, media_type)


@pytest.mark.parametrize(
    ("title", "stem"),
    [
        ("Mono-Red Aggro", "mono-red-aggro"),
        ("../../etc/passwd", "etc-passwd"),
        ('Évil "deck"; rm -rf /\r\nX-Header: 1', "evil-deck-rm-rf-x-header-1"),
        ("龍", "export"),
        ("   ", "export"),
        ("a" * 300, "a" * 80),
    ],
)
def test_filenames_use_only_safe_characters(title: str, stem: str) -> None:
    exported = build_export(ROWS, export_format=ExportFormat.CSV, title=title, deck=False)

    assert exported.filename == f"{stem}.csv"


FORMULAS = ('=HYPERLINK("https://example.com")', "+2 Mace", "-1", "@SUM(A1)")


def _formula_rows() -> tuple[ExportRow, ...]:
    return tuple(
        ExportRow(
            quantity=1,
            name=value,
            set_code=value,
            set_name=value,
            collector_number=value,
            scryfall_id=uuid.uuid4(),
        )
        for value in FORMULAS
    )


@pytest.mark.parametrize(
    "export_format", [ExportFormat.CSV, ExportFormat.MOXFIELD, ExportFormat.ARCHIDEKT]
)
def test_csv_cells_that_start_like_a_formula_are_written_as_text(
    export_format: ExportFormat,
) -> None:
    exported = build_export(_formula_rows(), export_format=export_format, title="Vault", deck=False)

    cells = [cell for record in _csv_records(exported.content)[1:] for cell in record]
    for value in FORMULAS:
        assert value not in cells
        assert f"'{value}" in cells
    assert not any(cell.startswith(("=", "+", "-", "@")) for cell in cells)


def test_excel_cells_that_start_like_a_formula_are_stored_as_text() -> None:
    exported = build_export(
        _formula_rows(), export_format=ExportFormat.XLSX, title="Vault", deck=True
    )

    sheet = load_workbook(io.BytesIO(exported.content)).worksheets[0]
    cells = [cell for row in sheet.iter_rows(min_row=2) for cell in row if cell.value in FORMULAS]
    assert len(cells) == 4 * len(FORMULAS)
    assert {cell.data_type for cell in cells} == {"s"}
    with zipfile.ZipFile(io.BytesIO(exported.content)) as package:
        sheet_xml = package.read("xl/worksheets/sheet1.xml").decode("utf-8")
    assert "<f>" not in sheet_xml and "<f " not in sheet_xml
