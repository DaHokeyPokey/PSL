from __future__ import annotations

import io
import re
import struct
import tracemalloc
import warnings
import zipfile
import zlib
from collections.abc import Sequence
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path
from uuid import UUID
from xml.etree import ElementTree

import pytest
from openpyxl import Workbook, load_workbook
from openpyxl.cell.text import Text
from openpyxl.chart import BarChart, Reference
from openpyxl.styles import Font
from openpyxl.utils.datetime import CALENDAR_MAC_1904, CALENDAR_WINDOWS_1900
from openpyxl.worksheet._read_only import ReadOnlyWorksheet
from openpyxl.worksheet._reader import WorkSheetParser

from app.core.errors import ApiError
from app.modules.imports import limits, xlsx_parser
from app.modules.imports.csv_parser import parse_csv
from app.modules.imports.domain import ImportKind, ParseResult, SourceSection
from app.modules.imports.xlsx_parser import SheetChoice, parse_xlsx
from tests.fixtures.imports.xlsx import workbooks

CORPUS = Path(__file__).parent / "fixtures" / "imports"
WORKBOOK_XML = "xl/workbook.xml"
SHEET_XML = "xl/worksheets/sheet1.xml"
SHARED_STRINGS = "xl/sharedStrings.xml"
CONTENT_TYPES = "[Content_Types].xml"
MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
XLSX_MAIN = b"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
XLSM_MAIN = b"application/vnd.ms-excel.sheet.macroEnabled.main+xml"
SHARED_STRINGS_TYPE = (
    b"application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"
)
WORKBOOK_RELS = "xl/_rels/workbook.xml.rels"
STRINGS_RELATIONSHIP = (
    b'<Relationship Id="rIdStrings" Target="sharedStrings.xml" Type="http://schemas.'
    b'openxmlformats.org/officeDocument/2006/relationships/sharedStrings"/>'
)
LIMIT_EXCEEDED = (422, "import_workbook_limit_exceeded")


def _workbook(*sheets: tuple[str, Sequence[Sequence[object]]]) -> bytes:
    workbook = Workbook()
    workbook.remove(workbook.active)  # type: ignore[arg-type]
    for title, rows in sheets:
        sheet = workbook.create_sheet(title)
        for row in rows:
            sheet.append(row)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _rewrite(
    data: bytes, replacements: dict[str, bytes], compression: int = zipfile.ZIP_DEFLATED
) -> bytes:
    """Copy a package, replacing or adding the given parts."""
    source = zipfile.ZipFile(io.BytesIO(data))
    parts = {name: source.read(name) for name in source.namelist()} | replacements
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression) as target:
        for name, content in parts.items():
            target.writestr(name, content)
    return buffer.getvalue()


def _parts(data: bytes) -> dict[str, bytes]:
    archive = zipfile.ZipFile(io.BytesIO(data))
    return {name: archive.read(name) for name in archive.namelist()}


def _package(parts: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in parts.items():
            archive.writestr(name, content)
    return buffer.getvalue()


def _declare_size(data: bytes, name: str, size: int, crc: int | None = None) -> bytes:
    """Change the uncompressed size (and CRC) the central directory records for one part."""
    patched = bytearray(data)
    entry = data.rindex(name.encode()) - 46  # the central directory holds the last copy of a name
    assert patched[entry : entry + 4] == b"PK\x01\x02"
    struct.pack_into("<I", patched, entry + 24, size)
    if crc is not None:
        struct.pack_into("<I", patched, entry + 16, crc)
    return bytes(patched)


def _with_sheet_xml(rows: str, doctype: str = "") -> bytes:
    xml = f'<?xml version="1.0"?>{doctype}<worksheet xmlns="{MAIN_NS}"><sheetData>{rows}</sheetData></worksheet>'
    return _rewrite(_workbook(("Cards", [["placeholder"]])), {SHEET_XML: xml.encode()})


def _with_shared_strings(rows: str, strings: Sequence[str]) -> bytes:
    """A one-sheet workbook whose `t="s"` cells index into a shared-string table."""
    data = _with_sheet_xml(rows)
    parts = _parts(data)
    override = (
        b'<Override PartName="/xl/sharedStrings.xml" ContentType="' + SHARED_STRINGS_TYPE + b'"/>'
    )
    table = f'<?xml version="1.0"?><sst xmlns="{MAIN_NS}">' + "".join(
        f"<si><t>{text}</t></si>" for text in strings
    )
    return _rewrite(
        data,
        {
            CONTENT_TYPES: parts[CONTENT_TYPES].replace(b"</Types>", override + b"</Types>"),
            WORKBOOK_RELS: parts[WORKBOOK_RELS].replace(
                b"</Relationships>", STRINGS_RELATIONSHIP + b"</Relationships>"
            ),
            SHARED_STRINGS: f"{table}</sst>".encode(),
        },
    )


def _text_cell(ref: str, text: str) -> str:
    return f'<c r="{ref}" t="inlineStr"><is><t>{text}</t></is></c>'


def _shared_cell(ref: str, index: int) -> str:
    return f'<c r="{ref}" t="s"><v>{index}</v></c>'


# A header and one `Opt` row over the shared strings ["Card", "Qty", "Opt", ...].
OPT_ROWS = (
    f'<row r="1">{_shared_cell("A1", 0)}{_shared_cell("B1", 1)}</row>'
    f'<row r="2">{_shared_cell("A2", 2)}<c r="B2"><v>1</v></c></row>'
)


def _parsed(
    data: bytes, *, kind: ImportKind = ImportKind.DECK, sheet: int | None = None
) -> ParseResult:
    result = parse_xlsx(data, kind=kind, sheet_index=sheet)
    assert isinstance(result, ParseResult)
    return result


def _issues(result: ParseResult) -> list[tuple[int, str]]:
    return [(issue.line_number, issue.code) for issue in result.issues]


def _fatal(data: bytes, sheet: int | None = None) -> tuple[int, str]:
    with pytest.raises(ApiError) as caught:
        parse_xlsx(data, kind=ImportKind.DECK, sheet_index=sheet)
    return caught.value.status_code, caught.value.code


def test_single_data_sheet_parses_without_a_selection() -> None:
    data = _workbook(
        (
            "Collection",
            [
                ["Name", "Quantity", "Set", "Collector Number", "Condition", "Foil"],
                ["Lightning Bolt", 4, "2XM", 129, "Near Mint", None],
                ["Jötun Grunt", 1.0, "CSP", "8", None, True],
                [],
                ["Opt", 4.5, None, None, None, None],
            ],
        ),
        ("Empty", []),
    )

    result = _parsed(data, kind=ImportKind.COLLECTION)

    assert result.kind is ImportKind.COLLECTION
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
        (3, 1, "Jötun Grunt", "csp", "8", "true"),
    ]
    assert all(row.section is SourceSection.COLLECTION for row in result.rows)
    assert _issues(result) == [(5, "import_invalid_quantity")]
    assert result.rows[0].source_text == "Lightning Bolt\t4\t2XM\t129\tNear Mint"


def test_several_data_sheets_need_an_explicit_selection() -> None:
    data = _workbook(
        ("Deck", [["Card", "Qty"], ["Lightning Bolt", 4]]),
        ("Notes", []),
        ("Sideboard ✓", [["Card", "Qty", "Board"], ["Pyroblast", 1, "Sideboard"]]),
    )

    assert parse_xlsx(data, kind=ImportKind.DECK) == SheetChoice(
        sheets=((0, "Deck"), (2, "Sideboard ✓"))
    )
    side = _parsed(data, sheet=2)
    assert [(row.card_name, row.section) for row in side.rows] == [
        ("Pyroblast", SourceSection.SIDEBOARD)
    ]
    assert _parsed(data, sheet=1).rows == ()


def test_corpus_single_sheet_is_the_csv_collection_as_a_workbook() -> None:
    collection = (CORPUS / "csv" / "collection.csv").read_text(encoding="utf-8")
    expected = parse_csv(collection, kind=ImportKind.COLLECTION)

    result = _parsed(workbooks.single_sheet(), kind=ImportKind.COLLECTION)

    assert result.issues == ()
    # Numbers stored as numbers read the same as their CSV text.
    assert [replace(row, source_text="") for row in result.rows] == [
        replace(row, source_text="") for row in expected.rows
    ]


def test_corpus_multi_sheet_offers_only_its_data_sheets() -> None:
    data = workbooks.multi_sheet()

    assert parse_xlsx(data, kind=ImportKind.DECK) == SheetChoice(
        sheets=((0, "Deck"), (2, "Sideboard ✓"))
    )
    deck = _parsed(data, sheet=0)
    assert [(row.line_number, row.card_name, row.section) for row in deck.rows] == [
        (2, "Atraxa, Praetors' Voice", SourceSection.COMMANDER),
        (3, "Lightning Bolt", SourceSection.MAINBOARD),
        (4, "Treasure", SourceSection.UNKNOWN),
    ]
    assert dict(deck.rows[2].source_metadata) == {"section": "Tokens"}
    assert [(row.card_name, row.section) for row in _parsed(data, sheet=2).rows] == [
        ("Pyroblast", SourceSection.SIDEBOARD)
    ]


def test_a_parsed_workbook_lists_every_worksheet_and_the_one_it_read() -> None:
    picked = _parsed(workbooks.data_after_blank_sheet())

    assert picked.worksheets == ((0, "Notes"), (1, "Deck"))
    assert picked.worksheet == 1
    assert [row.card_name for row in picked.rows] == ["Opt"]

    chosen = _parsed(workbooks.multi_sheet(), sheet=2)

    assert chosen.worksheets == ((0, "Deck"), (1, "Notes"), (2, "Sideboard ✓"))
    assert chosen.worksheet == 2


def test_corpus_formula_cells_without_cached_values_are_row_issues() -> None:
    result = _parsed(workbooks.formula_cells())

    assert [(row.line_number, row.card_name, row.quantity) for row in result.rows] == [
        (2, "Opt", 1)
    ]
    assert _issues(result) == [(3, "import_missing_card_identity"), (4, "import_invalid_quantity")]


def test_corpus_saved_three_sheet_workbook_matches_its_builder() -> None:
    # The Playwright journey (#125) uploads the saved copy, so it must stay the builder's.
    saved = (CORPUS / "xlsx" / "three-sheets.xlsx").read_bytes()

    def cells(data: bytes) -> dict[str, list[tuple[object, ...]]]:
        workbook = load_workbook(io.BytesIO(data))
        return {sheet.title: list(sheet.iter_rows(values_only=True)) for sheet in workbook}

    assert cells(saved) == cells(workbooks.three_sheets())
    assert parse_xlsx(saved, kind=ImportKind.COLLECTION) == SheetChoice(
        sheets=((0, "Collection"), (1, "Decks"), (2, "Wishlist"))
    )
    collection = _parsed(saved, kind=ImportKind.COLLECTION, sheet=0)
    assert collection.issues == ()
    assert [(row.card_name, row.quantity) for row in collection.rows] == [
        ("Lightning Bolt", 4),
        ("Counterspell", 2),
        ("Llanowar Elves", 3),
    ]
    # The journey's second sheet previews too, with rows that match no card.
    decks = _parsed(saved, kind=ImportKind.COLLECTION, sheet=1)
    assert [row.card_name for row in decks.rows] == ["Mono-Red Burn", "Elf Tribal"]


@pytest.mark.parametrize("sheet", [-1, 3])
def test_missing_sheet_index_is_fatal(sheet: int) -> None:
    data = _workbook(("Deck", [["Card", "Qty"]]), ("B", []), ("C", []))

    assert _fatal(data, sheet) == (422, "import_invalid_sheet")


@pytest.mark.parametrize("sheet", [None, 0])
def test_workbook_without_data_is_fatal_with_or_without_a_selection(sheet: int | None) -> None:
    data = _workbook(("Sheet", []), ("Other", [[None, ""]]))

    assert _fatal(data, sheet) == (422, "import_empty_workbook")


def test_formatting_alone_is_not_data(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(limits, "MAX_ROWS", 3)

    def with_template(*sheets: tuple[str, Sequence[Sequence[object]]]) -> bytes:
        """The sheets plus a blank template tab with one formatted cell below the row cap."""
        workbook = load_workbook(io.BytesIO(_workbook(*sheets, ("Template", []))))
        workbook["Template"].cell(row=limits.MAX_ROWS + 3, column=1).font = Font(bold=True)
        buffer = io.BytesIO()
        workbook.save(buffer)
        return buffer.getvalue()

    deck = with_template(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    assert [row.card_name for row in _parsed(deck).rows] == ["Opt"]
    blank = with_template(("Blank", []))
    for sheet in (None, 0):
        assert _fatal(blank, sheet) == (422, "import_empty_workbook")
    # Importing the template itself counts its formatted rows against the row cap.
    assert _fatal(blank, 1) == (422, "import_row_limit_exceeded")


def test_every_declared_sheet_is_loaded() -> None:
    data = _workbook(
        ("Deck", [["Card", "Qty"], ["Opt", 1]]), ("Sideboard", [["Card", "Qty"], ["Bolt", 2]])
    )
    # openpyxl matches a relationship target to a ZIP name exactly and skips a miss silently.
    source = zipfile.ZipFile(io.BytesIO(data))
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as target:
        for name in source.namelist():
            target.writestr(
                "xl/worksheets/Sheet1.xml" if name == SHEET_XML else name, source.read(name)
            )
    for sheet in (None, 0, 1):
        assert _fatal(buffer.getvalue(), sheet) == (422, "import_invalid_file")

    # A chartsheet is loaded too, and is never offered as a worksheet.
    workbook = Workbook()
    cards = workbook.active
    assert cards is not None
    cards.append(["Card", "Qty"])
    cards.append(["Opt", 1])
    chart = BarChart()
    chart.add_data(Reference(cards, min_col=2, min_row=1, max_row=2), titles_from_data=True)
    workbook.create_chartsheet("Chart").add_chart(chart)
    with_chart = io.BytesIO()
    workbook.save(with_chart)
    assert [row.card_name for row in _parsed(with_chart.getvalue()).rows] == ["Opt"]


def test_strict_workbooks_are_unsupported() -> None:
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    parts = _parts(data)
    transitional = b"http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    strict_relationships = b"http://purl.oclc.org/ooxml/officeDocument/relationships"
    strict_ids = parts[WORKBOOK_XML].replace(transitional, strict_relationships)
    strict = strict_ids.replace(MAIN_NS.encode(), b"http://purl.oclc.org/ooxml/spreadsheetml/main")
    # A Strict package names its workbook with a Strict relationship type too.
    strict_package = parts["_rels/.rels"].replace(transitional, strict_relationships)
    assert strict_package != parts["_rels/.rels"]

    assert _fatal(_rewrite(data, {WORKBOOK_XML: strict})) == (422, "import_unsupported_format")
    assert _fatal(_rewrite(data, {WORKBOOK_XML: strict, "_rels/.rels": strict_package})) == (
        422,
        "import_unsupported_format",
    )
    # openpyxl drops a sheet whose relationship id it can't read.
    assert _fatal(_rewrite(data, {WORKBOOK_XML: strict_ids})) == (422, "import_invalid_file")


def test_import_limits_apply_only_to_the_selected_sheet() -> None:
    deck: tuple[str, list[list[object]]] = ("Deck", [["Card", "Qty"], ["Opt", 1]])
    # A value past the column cap: fatal only when this sheet is imported.
    wide_notes: tuple[str, list[list[object]]] = (
        "Notes",
        [[*[None] * limits.MAX_XLSX_COLUMNS, "x"]],
    )
    data = _workbook(deck, wide_notes)

    # Discovery only asks whether a sheet has data, so a sheet over a limit is still offered.
    assert parse_xlsx(data, kind=ImportKind.DECK) == SheetChoice(sheets=((0, "Deck"), (1, "Notes")))
    assert [row.card_name for row in _parsed(data, sheet=0).rows] == ["Opt"]
    assert _fatal(data, 1) == LIMIT_EXCEEDED
    assert _fatal(data, 2) == (422, "import_invalid_sheet")
    # A blank selection gives the same answer whatever order the other sheets are in.
    for others in ((deck, wide_notes), (wide_notes, deck)):
        assert _parsed(_workbook(("Blank", []), *others), sheet=0).rows == ()


def test_header_rules_match_csv() -> None:
    assert _fatal(_workbook(("Deck", [["Name"], ["Opt"]]))) == (422, "import_invalid_header")


def test_scryfall_id_column_matches_csv() -> None:
    card_id = "00000000-0000-4000-8000-000000000006"
    data = _workbook(
        (
            "Deck",
            [
                ["Quantity", "SCRYFALL ID", "Name", "Set", "Collector Number"],
                [1, card_id, "Opt", "XLN", 65],
                [1, card_id.replace("-", ""), "Ponder", None, None],
                [2, card_id.upper(), None, None, None],
            ],
        )
    )

    result = _parsed(data)

    assert _issues(result) == [(3, "import_invalid_scryfall_id")]
    assert [
        (row.line_number, row.card_name, row.set_code, row.collector_number, row.scryfall_id)
        for row in result.rows
    ] == [
        (2, "Opt", "xln", "65", UUID(card_id)),
        (4, None, None, None, UUID(card_id)),
    ]


def test_formulas_are_never_evaluated() -> None:
    cached = _parsed(
        _with_sheet_xml(
            f'<row r="1">{_text_cell("A1", "Name")}{_text_cell("B1", "Quantity")}</row>'
            f'<row r="2">{_text_cell("A2", "Opt")}<c r="B2"><f>1+1</f><v>3</v></c></row>'
            f'<row r="3">{_text_cell("A3", "Ponder")}<c r="B3"><f>1+1</f></c></row>'
        )
    )
    assert [(row.card_name, row.quantity) for row in cached.rows] == [("Opt", 3)]
    assert _issues(cached) == [(3, "import_invalid_quantity")]

    uncached = _parsed(
        _workbook(("Deck", [["Name", "Quantity"], ['=CONCAT("O","pt")', 1], ["Ponder", "=1+1"]]))
    )
    assert (uncached.rows, _issues(uncached)) == (
        (),
        [(2, "import_missing_card_identity"), (3, "import_invalid_quantity")],
    )


def test_blank_rows_between_xml_rows_keep_sheet_row_numbers() -> None:
    result = _parsed(
        _with_sheet_xml(
            f'<row r="1">{_text_cell("A1", "Name")}{_text_cell("B1", "Qty")}</row>'
            f'<row r="4">{_text_cell("A4", "Opt")}<c r="B4"><v>2</v></c></row>'
        )
    )

    assert [(row.line_number, row.card_name, row.quantity) for row in result.rows] == [
        (4, "Opt", 2)
    ]


def test_row_numbers_must_increase() -> None:
    header = f'<row r="1">{_text_cell("A1", "Card")}{_text_cell("B1", "Qty")}</row>'

    def card(name: str, number: str | None) -> str:
        attribute = "" if number is None else f' r="{number}"'
        return f'<row{attribute}><c t="inlineStr"><is><t>{name}</t></is></c><c><v>1</v></c></row>'

    # Gaps, implicit numbers and the schema's spellings (a plus sign, XML whitespace) all work.
    rows = (
        card("Opt", "3") + card("Bolt", None) + card("Shock", "+6") + card("Ponder", "&#9;7 &#10;")
    )
    result = _parsed(_with_sheet_xml(header + rows))
    assert [(row.line_number, row.card_name) for row in result.rows] == [
        (3, "Opt"),
        (4, "Bolt"),
        (6, "Shock"),
        (7, "Ponder"),
    ]
    # openpyxl would keep the first row of each and drop the others without a row issue.
    for rows in (
        header + card("Opt", "2") + card("Bolt", "2") + card("Shock", "2"),  # repeated
        header + card("Opt", "3") + card("Bolt", "2"),  # decreasing
        card("Bolt", "0") + header + card("Opt", "2"),  # before row 1
        header + card("Opt", "2.0"),  # not a plain row number
    ):
        assert _fatal(_with_sheet_xml(rows)) == (422, "import_invalid_file")


def test_cell_addresses_must_not_conflict() -> None:
    header = f'<row r="1">{_text_cell("A1", "Card")}{_text_cell("B1", "Qty")}</row>'

    def sheet(cells: str) -> bytes:
        return _with_sheet_xml(f'{header}<row r="2">{_text_cell("A2", "Opt")}{cells}</row>')

    # An implicit address follows the previous cell; gaps and formatting-only padding are fine.
    for cells in (
        "<c><v>2</v></c>",
        '<c r="B2"><v>2</v></c><c r="XFD2" s="0"/>',
        '<c r="b2"><v>2</v></c><c s="0"/>',
    ):
        assert [(row.card_name, row.quantity) for row in _parsed(sheet(cells)).rows] == [("Opt", 2)]
    # openpyxl would let the later cell win, or put another row's cell in this one.
    for cells in (
        '<c r="B2"><v>1</v></c><c r="B2"><v>4</v></c>',  # two values at one address
        '<c r="B2"><v>4</v></c><c r="B2" s="0"/>',  # formatting that would erase the value
        '<c r="B3"><v>3</v></c>',  # a cell from another row
        '<c r="C2"><v>1</v></c><c r="B2"/><c><v>4</v></c>',  # an implicit C2 again
    ):
        assert _fatal(sheet(cells)) == (422, "import_invalid_file")


def test_xls_and_xlsm_are_rejected() -> None:
    xls = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 512
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    content_types = zipfile.ZipFile(io.BytesIO(data)).read(CONTENT_TYPES)
    xlsm = _rewrite(data, {CONTENT_TYPES: content_types.replace(XLSX_MAIN, XLSM_MAIN)})

    assert _fatal(xls) == (422, "import_unsupported_format")
    assert _fatal(xlsm) == (422, "import_unsupported_format")


def test_workbook_format_is_read_from_the_manifest_xml() -> None:
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    content_types = zipfile.ZipFile(io.BytesIO(data)).read(CONTENT_TYPES)
    utf16 = '<?xml version="1.0" encoding="UTF-16"?>' + content_types.decode()
    # The workbook part is macro-enabled; the plain .xlsx type only appears in a comment.
    masked = content_types.replace(XLSX_MAIN, XLSM_MAIN) + b"<!-- " + XLSX_MAIN + b" -->"

    utf16_rows = _parsed(_rewrite(data, {CONTENT_TYPES: utf16.encode("utf-16")})).rows
    assert [row.card_name for row in utf16_rows] == ["Opt"]
    assert _fatal(_rewrite(data, {CONTENT_TYPES: masked})) == (422, "import_unsupported_format")


@pytest.mark.parametrize("part", [WORKBOOK_XML, SHARED_STRINGS])
def test_part_names_must_be_absolute(part: str) -> None:
    data = _with_shared_strings(OPT_ROWS, ["Card", "Qty", "Opt"])
    archive = zipfile.ZipFile(io.BytesIO(data))
    manifest = archive.read(CONTENT_TYPES).replace(f'"/{part}"'.encode(), f'"{part}"'.encode())
    # openpyxl reads `PartName[1:]`, so a relative name would load this copy, not the checked part.
    copies = {part[1:]: archive.read(part)}
    if part == WORKBOOK_XML:
        copies["l/_rels/workbook.xml.rels"] = archive.read("xl/_rels/workbook.xml.rels")

    assert _fatal(_rewrite(data, {CONTENT_TYPES: manifest, **copies})) == (
        422,
        "import_invalid_file",
    )


@pytest.mark.parametrize("part", [WORKBOOK_XML, SHARED_STRINGS])
def test_manifest_entries_hold_no_child_elements(part: str) -> None:
    data = _with_shared_strings(OPT_ROWS, ["Card", "Qty", "Opt"])
    archive = zipfile.ZipFile(io.BytesIO(data))
    manifest = archive.read(CONTENT_TYPES).decode()
    entry = re.search(rf'<Override PartName="/{re.escape(part)}"[^>]*?/>', manifest)
    assert entry is not None
    # openpyxl lets a child element replace the attribute, so it would load this copy instead.
    changed = manifest.replace(
        entry[0], entry[0][:-2] + "><PartName>/xl/copy.xml</PartName></Override>"
    )
    copies = {"xl/copy.xml": archive.read(part)}
    if part == WORKBOOK_XML:
        copies["xl/_rels/copy.xml.rels"] = archive.read("xl/_rels/workbook.xml.rels")

    assert _fatal(_rewrite(data, {CONTENT_TYPES: changed.encode(), **copies})) == (
        422,
        "import_invalid_file",
    )


@pytest.mark.parametrize("part", [CONTENT_TYPES, WORKBOOK_XML])
def test_manifest_and_workbook_parts_have_a_small_budget(
    monkeypatch: pytest.MonkeyPatch, part: str
) -> None:
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    archive = zipfile.ZipFile(io.BytesIO(data))
    budget = max(archive.getinfo(name).file_size for name in (CONTENT_TYPES, WORKBOOK_XML))
    monkeypatch.setattr(limits, "MAX_XLSX_METADATA_BYTES", budget)

    assert [row.card_name for row in _parsed(data).rows] == ["Opt"]
    padded = archive.read(part) + b" " * budget  # trailing whitespace is still valid XML
    assert _fatal(_rewrite(data, {part: padded})) == (413, "import_too_large")


def _zip(entries: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, content in entries.items():
            archive.writestr(name, content)
    return buffer.getvalue()


@pytest.mark.parametrize(
    "data",
    [
        b"not a workbook",
        _zip({"hello.txt": b"hi"}),
        _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))[:-200],
        _rewrite(_workbook(("Deck", [["Card"]])), {SHEET_XML: b"<worksheet><sheetData><row>"}),
        _rewrite(_workbook(("Deck", [["Card"]])), {"xl/workbook.xml": b"<workbook"}),
    ],
    ids=["not-zip", "zip-without-workbook", "truncated", "bad-sheet-xml", "bad-workbook-xml"],
)
def test_malformed_zip_or_xml_is_an_invalid_file(data: bytes) -> None:
    with pytest.raises(ApiError) as caught:
        parse_xlsx(data, kind=ImportKind.DECK)

    assert (caught.value.status_code, caught.value.code) == (422, "import_invalid_file")
    assert "Card" not in caught.value.message


@pytest.mark.parametrize("part", [SHEET_XML, SHARED_STRINGS, CONTENT_TYPES])
def test_xml_parts_with_a_dtd_are_rejected(part: str) -> None:
    data = _with_shared_strings(
        f'<row r="1">{_shared_cell("A1", 0)}{_shared_cell("B1", 1)}</row>'
        f'<row r="2">{_shared_cell("A2", 2)}<c r="B2"><v>1</v></c></row>',
        ["Card", "Qty", "Opt"],
    )
    assert [row.card_name for row in _parsed(data).rows] == ["Opt"]
    xml = zipfile.ZipFile(io.BytesIO(data)).read(part)
    prolog_end = xml.index(b"?>") + 2 if xml.startswith(b"<?xml") else 0
    # Harmless on its own: refusing every DTD is what keeps entities from expanding.
    dtd = b'<!DOCTYPE x [<!ENTITY n "Opt">]>'

    assert _fatal(_rewrite(data, {part: xml[:prolog_end] + dtd + xml[prolog_end:]})) == (
        422,
        "import_invalid_file",
    )


def test_parts_must_unpack_to_exactly_their_declared_size() -> None:
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    size = zipfile.ZipFile(io.BytesIO(data)).getinfo(SHEET_XML).file_size

    assert _fatal(_declare_size(data, SHEET_XML, size + 10)) == (422, "import_invalid_file")


def test_part_streams_must_end_exactly_at_their_declared_size() -> None:
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    sheet = zipfile.ZipFile(io.BytesIO(data)).read(SHEET_XML)
    crc = zlib.crc32(sheet)
    encrypted = bytearray(data)
    encrypted[data.rindex(SHEET_XML.encode()) - 46 + 8] |= 0x1  # central directory flag bits

    for case in (
        # The stream runs on past a declared prefix that is itself a valid sheet.
        _declare_size(
            _rewrite(data, {SHEET_XML: sheet + b" " * 5_000}), SHEET_XML, len(sheet), crc
        ),
        _declare_size(
            _rewrite(data, {SHEET_XML: sheet + b" " * 10}, zipfile.ZIP_STORED),
            SHEET_XML,
            len(sheet),
            crc,
        ),
        # A zero-length part whose stream still holds data.
        _declare_size(
            _rewrite(data, {"docProps/extra.xml": b"<x>" + b"a" * 4_000 + b"</x>"}),
            "docProps/extra.xml",
            0,
            0,
        ),
        bytes(encrypted),
    ):
        assert _fatal(case) == (422, "import_invalid_file")


def test_zip_entries_must_match_their_local_headers() -> None:
    first, second = "docProps/x1.xml", "docProps/x2.xml"
    data = _rewrite(
        _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]])),
        {first: b"<a/>", second: b"<b/>"},
        zipfile.ZIP_STORED,
    )
    archive = zipfile.ZipFile(io.BytesIO(data))
    one, two = archive.getinfo(first), archive.getinfo(second)
    central = data.rindex(first.encode()) - 46  # the central directory holds the last copy
    assert struct.unpack("<HH", data[central + 30 : central + 34]) == (0, 0)  # no extra, comment
    end_record = data.rindex(b"PK\x05\x06")

    def payload_start(info: zipfile.ZipInfo) -> int:
        name, extra = struct.unpack("<HH", data[info.header_offset + 26 : info.header_offset + 30])
        return int(info.header_offset + 30 + name + extra)

    # The directory names a different part from the local header it points at.
    at = data.rindex(second.encode())
    renamed = data[:at] + b"docProps/x3.xml" + data[at + len(second) :]
    # The first entry's range runs on over the second's header and data, with a matching CRC.
    span = data[payload_start(one) : payload_start(two) + two.compress_size]
    overlapping = bytearray(data)
    struct.pack_into("<III", overlapping, central + 16, zlib.crc32(span), len(span), len(span))
    # Two directory entries for one local header.
    entry = data[central : central + 46 + len(first)]
    duplicated = bytearray(data[:end_record] + entry + data[end_record:])
    count = len(archive.infolist()) + 1
    (size,) = struct.unpack("<I", data[end_record + 12 : end_record + 16])
    struct.pack_into(
        "<HHI", duplicated, end_record + len(entry) + 8, count, count, size + len(entry)
    )
    # The local header disagrees with the directory on the method or on encryption.
    method = bytearray(data)
    struct.pack_into("<H", method, one.header_offset + 8, zipfile.ZIP_DEFLATED)
    encrypted = bytearray(data)
    encrypted[one.header_offset + 6] |= 0x1
    # Only the local header asks for patched data (0x20) or strong encryption (0x40).
    flagged = [bytearray(data) for _ in range(2)]
    flagged[0][one.header_offset + 6] |= 0x20
    flagged[1][one.header_offset + 6] |= 0x40
    # A second part whose name differs only in ASCII case.
    twin = _rewrite(data, {first.upper(): b"<a/>"}, zipfile.ZIP_STORED)
    # Part names fold ASCII letters only, so these two are distinct parts.
    distinct = _rewrite(data, {"docProps/Straße.xml": b"<a/>", "docProps/Strasse.xml": b"<b/>"})

    assert [row.card_name for row in _parsed(data).rows] == ["Opt"]
    assert [row.card_name for row in _parsed(distinct).rows] == ["Opt"]
    for case in (renamed, overlapping, duplicated, method, encrypted, *flagged, twin):
        assert _fatal(bytes(case)) == (422, "import_invalid_file")


class _Unseekable:
    """A write-only target, so `zipfile` writes each size in a trailing data descriptor."""

    def __init__(self, buffer: io.BytesIO) -> None:
        self.buffer = buffer

    def write(self, data: bytes) -> int:
        return self.buffer.write(data)

    def flush(self) -> None:
        pass

    def close(self) -> None:
        pass


@pytest.mark.parametrize("form", ["data-descriptor", "zip64"])
def test_data_descriptor_and_zip64_entries_still_unpack(form: str) -> None:
    source = zipfile.ZipFile(io.BytesIO(_workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))))
    buffer = io.BytesIO()
    target = _Unseekable(buffer) if form == "data-descriptor" else buffer
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for name in source.namelist():
            with archive.open(name, "w", force_zip64=form == "zip64") as part:
                part.write(source.read(name))
    data = buffer.getvalue()
    info = zipfile.ZipFile(io.BytesIO(data)).getinfo(SHEET_XML)
    assert info.flag_bits & 0x8 if form == "data-descriptor" else info.extract_version >= 45

    assert [row.card_name for row in _parsed(data).rows] == ["Opt"]


def test_understated_parts_are_never_fully_inflated() -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(CONTENT_TYPES, bytes(32 * 1024 * 1024))
    data = _declare_size(buffer.getvalue(), CONTENT_TYPES, 1_024)
    if tracemalloc.is_tracing():
        # Measuring would reset the running tracer's peak.
        pytest.skip("another tracemalloc trace is already running")

    tracemalloc.start()
    try:
        assert _fatal(data) == (422, "import_invalid_file")
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert peak < 8 * 1024 * 1024


@pytest.mark.parametrize("compression", [zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA])
def test_only_stored_or_deflated_parts_are_unpacked(compression: int) -> None:
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    stored = _rewrite(data, {}, zipfile.ZIP_STORED)

    assert [row.card_name for row in _parsed(stored).rows] == ["Opt"]
    assert _fatal(_rewrite(data, {}, compression)) == (422, "import_invalid_file")


@pytest.mark.parametrize(
    ("limit", "value"),
    [("MAX_FILE_BYTES", 1_000), ("MAX_XLSX_ENTRIES", 3), ("MAX_XLSX_EXPANDED_BYTES", 1_000)],
)
def test_byte_and_zip_limits_are_checked_before_parsing(
    monkeypatch: pytest.MonkeyPatch, limit: str, value: int
) -> None:
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    monkeypatch.setattr(limits, limit, value)

    assert _fatal(data) == (413, "import_too_large")


def test_central_directory_size_is_checked_before_indexing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    monkeypatch.setattr(limits, "MAX_XLSX_DIRECTORY_BYTES", 100)
    indexed: list[object] = []
    monkeypatch.setattr(zipfile, "ZipFile", lambda *args, **kwargs: indexed.append(args))

    assert _fatal(data) == (413, "import_too_large")
    assert indexed == []


def test_worksheet_count_is_capped_before_loading(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(limits, "MAX_XLSX_SHEETS", 2)
    assert _parsed(_workbook(("A", [["Card", "Qty"]]), ("B", []))).rows == ()

    loads: list[object] = []
    monkeypatch.setattr(xlsx_parser, "load_workbook", lambda *args, **kwargs: loads.append(args))
    three_sheets = _workbook(("A", [["Card", "Qty"]]), ("B", []), ("C", []))

    assert _fatal(three_sheets) == LIMIT_EXCEEDED
    assert loads == []


@pytest.mark.parametrize("extra", ["entry", "sheet-list"])
def test_sheet_list_must_hold_only_sheet_entries(extra: str) -> None:
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    workbook = zipfile.ZipFile(io.BytesIO(data)).read(WORKBOOK_XML).decode()
    sheet = re.search(r"<sheet [^>]*/>", workbook)
    assert sheet is not None
    # openpyxl turns every child of <sheets> into a worksheet, whatever its tag.
    other = sheet[0].replace("<sheet ", "<x ").replace('name="Deck"', 'name="Hidden"')
    changed = (
        workbook.replace(sheet[0], sheet[0] + other)
        if extra == "entry"
        else workbook.replace("</sheets>", "</sheets><sheets/>")
    )

    assert _fatal(_rewrite(data, {WORKBOOK_XML: changed.encode()})) == (422, "import_invalid_file")


@pytest.mark.parametrize("value", [0, False, "extra", "#N/A"])  # openpyxl writes "#N/A" as an error
def test_any_value_beyond_the_column_cap_is_fatal(
    monkeypatch: pytest.MonkeyPatch, value: object
) -> None:
    monkeypatch.setattr(limits, "MAX_XLSX_COLUMNS", 3)

    assert _parsed(_workbook(("A", [["Card", "Qty", "Set", "", ""], ["Opt", 1]]))).rows
    assert _fatal(_workbook(("A", [["Card", "Qty", "Set"], ["Opt", 1, "XLN", value]]))) == (
        LIMIT_EXCEEDED
    )


def test_rows_are_cut_to_the_column_cap_before_mapping(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(limits, "MAX_XLSX_COLUMNS", 3)

    def dense_row(*_: object, **__: object) -> tuple[object, ...]:
        raise AssertionError("openpyxl padded the row")

    # openpyxl's own row builder would pad this row to the formatting-only cell in column 16,384.
    monkeypatch.setattr(ReadOnlyWorksheet, "_get_row", dense_row)
    result = _parsed(
        _with_sheet_xml(
            f'<row r="1">{_text_cell("A1", "Card")}{_text_cell("B1", "Qty")}</row>'
            f'<row r="2">{_text_cell("A2", "Opt")}<c r="B2"><v>1</v></c><c r="XFD2" s="0"/></row>'
        )
    )

    assert [row.source_text for row in result.rows] == ["Opt\t1\t"]


def test_cells_longer_than_the_cell_cap_are_fatal(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(limits, "MAX_XLSX_CELL_CHARS", 300)

    def sheet(notes_header: str, name: str, note: str) -> bytes:
        return _with_shared_strings(
            f'<row r="1">{_shared_cell("A1", 0)}{_shared_cell("B1", 1)}{_shared_cell("C1", 2)}</row>'
            f'<row r="2">{_shared_cell("A2", 3)}<c r="B2"><v>1</v></c>{_shared_cell("C2", 4)}</row>',
            ["Card", "Qty", notes_header, name, note],
        )

    # Within the cap a long card name is a row issue and a long note in an unknown column is ignored.
    within = _parsed(sheet("Notes", "x" * 201, "y" * 300))
    assert (within.rows, _issues(within)) == ((), [(2, "import_field_too_long")])
    assert _fatal(sheet("Notes", "Opt", "y" * 301)) == LIMIT_EXCEEDED
    assert _fatal(sheet("N" * 301, "Opt", "")) == LIMIT_EXCEEDED


def test_shared_string_table_is_bounded_before_loading(monkeypatch: pytest.MonkeyPatch) -> None:
    strings = ["Card", "Qty", "Opt", "y" * 300]
    monkeypatch.setattr(limits, "MAX_XLSX_CELL_CHARS", 300)
    monkeypatch.setattr(limits, "MAX_XLSX_SHARED_STRINGS", len(strings))
    monkeypatch.setattr(limits, "MAX_XLSX_SHARED_STRING_CHARS", sum(map(len, strings)))
    # At every limit; the long entry is never referenced by a cell.
    assert [row.card_name for row in _parsed(_with_shared_strings(OPT_ROWS, strings)).rows] == [
        "Opt"
    ]

    loads: list[object] = []
    monkeypatch.setattr(xlsx_parser, "load_workbook", lambda *args, **kwargs: loads.append(args))
    for over in (
        ["Card", "Qty", "Opt", "y" * 301],  # one string past the cell cap
        [*strings, ""],  # one entry too many
        ["Card", "Qty", "Opts", "y" * 300],  # one character too many in total
    ):
        assert _fatal(_with_shared_strings(OPT_ROWS, over)) == LIMIT_EXCEEDED
    assert loads == []


@pytest.mark.parametrize("entry", ['<si t="Opt"/>', '<si><r t="Opt"/></si>'])
def test_shared_string_text_comes_only_from_t_elements(entry: str) -> None:
    data = _with_shared_strings(OPT_ROWS, ["Card", "Qty", "Opt"])
    table = zipfile.ZipFile(io.BytesIO(data)).read(SHARED_STRINGS)
    # openpyxl also reads a `t` attribute as text, which the character budgets would not count.
    changed = table.replace(b"</sst>", entry.encode() + b"</sst>")

    assert _fatal(_rewrite(data, {SHARED_STRINGS: changed})) == (422, "import_invalid_file")


@pytest.mark.parametrize(
    ("entry", "error"),
    [
        # openpyxl reads a nested item, and joins the runs around it into one string.
        (
            "<si><r><t>{half}</t></r><si><t>x</t></si><r><t>{half}</t></r></si>",
            (422, "import_invalid_file"),
        ),
        # An `si` from another namespace is not an item boundary.
        (
            '<si><r><t>{half}</t></r><o:si xmlns:o="urn:x"/><r><t>{half}</t></r></si>',
            LIMIT_EXCEEDED,
        ),
        # openpyxl reads an item at any depth, outside the table's list too.
        ("<x><si><t>Opt</t></si></x>", (422, "import_invalid_file")),
    ],
)
def test_shared_string_items_are_measured_whole(
    monkeypatch: pytest.MonkeyPatch, entry: str, error: tuple[int, str]
) -> None:
    monkeypatch.setattr(limits, "MAX_XLSX_CELL_CHARS", 300)
    data = _with_shared_strings(OPT_ROWS, ["Card", "Qty", "Opt"])
    table = zipfile.ZipFile(io.BytesIO(data)).read(SHARED_STRINGS)
    changed = table.replace(b"</sst>", entry.format(half="y" * 200).encode() + b"</sst>")
    loads: list[object] = []
    monkeypatch.setattr(xlsx_parser, "load_workbook", lambda *args, **kwargs: loads.append(args))

    assert _fatal(_rewrite(data, {SHARED_STRINGS: changed})) == error
    assert loads == []


@pytest.mark.parametrize("index", ["-1", "4"])
def test_shared_string_references_must_be_in_the_table(index: str) -> None:
    header = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
    card = f'<row r="2"><c r="A2" t="s"><v>{index}</v></c><c r="B2"><v>1</v></c></row>'
    data = _with_shared_strings(header + card, ["Card", "Qty", "Opt", "Bolt"])

    # Python list indexing would read -1 as the last string.
    for sheet in (None, 0):
        assert _fatal(data, sheet) == (422, "import_invalid_file")


def test_excel_escapes_are_decoded_once() -> None:
    header = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
    runs = "<r><t>Opt_x00</t></r><r><t>0D_</t></r>"
    rows = (
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>'
        '<row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3"><v>1</v></c></row>'
        f'<row r="4">{_text_cell("A4", "Shock_x000D_")}<c r="B4"><v>1</v></c></row>'
        '<row r="5"><c r="A5" t="s"><v>5</v></c><c r="B5"><v>1</v></c></row>'
        '<row r="6"><c r="A6" t="s"><v>6</v></c><c r="B6"><v>1</v></c></row>'
        f'<row r="7"><c r="A7" t="inlineStr"><is>{runs}</is></c><c r="B7"><v>1</v></c></row>'
    )
    strings = [
        *("Card", "Qty_x000D_", "Opt_x000D_", "2_x000D_", "Opt_x005F_x000D_"),
        *("_xD83D__xDE00_", "RUNS"),
    ]
    data = _with_shared_strings(header + rows, strings)
    table = _parts(data)[SHARED_STRINGS].replace(
        b"<si><t>RUNS</t></si>", f"<si>{runs}</si>".encode()
    )
    result = _parsed(_rewrite(data, {SHARED_STRINGS: table}))

    assert [(row.card_name, row.quantity) for row in result.rows] == [
        ("Opt", 2),  # encoded carriage returns, stripped like any whitespace
        ("Opt_x000D_", 1),  # `_x005F_` encodes `_`, so this is literal text
        ("Shock", 1),  # inline strings too
        ("\N{GRINNING FACE}", 1),  # a UTF-16 surrogate pair is one character
        # Each text element is decoded on its own, so runs never form an escape.
        ("Opt_x000D_", 1),
        ("Opt_x000D_", 1),
    ]
    # Discovery sees the decoded value: an encoded carriage return alone is blank.
    blank = _with_shared_strings('<row r="1"><c r="A1" t="s"><v>0</v></c></row>', ["_x000D_"])
    assert _fatal(blank) == (422, "import_empty_workbook")


def test_formula_errors_are_values_but_never_card_names() -> None:
    header = "".join(
        _text_cell(f"{column}1", text)
        for column, text in zip("ABCD", ("Card", "Qty", "Scryfall ID", "Notes"), strict=True)
    )
    error = '<c r="{}" t="e"><v>{}</v></c>'
    na = "#N/A"
    card_id = "0000579f-7b35-4ed3-b44c-db2a538066fe"
    rows = (
        f'<row r="2">{error.format("A2", na)}<c r="B2"><v>2</v></c></row>'
        f'<row r="3">{_text_cell("A3", na)}<c r="B3"><v>2</v></c></row>'
        f'<row r="4">{error.format("A4", na)}<c r="B4"><v>1</v></c>{_text_cell("C4", card_id)}</row>'
        f'<row r="5">{_text_cell("A5", "Opt")}<c r="B5"><v>1</v></c>{error.format("D5", na)}</row>'
        f'<row r="6">{error.format("A6", na)}{error.format("B6", "#DIV/0!")}</row>'
        '<row r="7"/>'
        f'<row r="8">{_text_cell("A8", "Ponder")}<c r="B8"><v>1</v></c></row>'
    )
    result = _parsed(_with_sheet_xml(f'<row r="1">{header}</row>{rows}'))

    # A cached error is a value: it keeps its row, but never names a card.
    assert _issues(result) == [(2, "import_missing_card_identity"), (6, "import_invalid_quantity")]
    assert [(row.line_number, row.card_name, row.scryfall_id) for row in result.rows] == [
        (3, na, None),  # literal text stays text
        (4, None, UUID(card_id)),
        (5, "Opt", None),  # an error in an ignored column changes nothing
        (8, "Ponder", None),  # a blank row is still skipped
    ]
    only_errors = _with_sheet_xml('<row r="1"><c r="A1" t="e"><v>#REF!</v></c></row>')
    assert _fatal(only_errors) == (422, "import_invalid_header")


def _dated(epoch: datetime, serials: Sequence[tuple[int, str]]) -> bytes:
    """A Card/Qty sheet whose Card cells are serials shown with the given number formats."""
    workbook = Workbook()
    workbook.epoch = epoch
    sheet = workbook.active
    assert sheet is not None
    sheet.append(["Card", "Qty"])
    for serial, number_format in serials:
        sheet.append([serial, 1])
        sheet.cell(row=sheet.max_row, column=1).number_format = number_format
    data = io.BytesIO()
    workbook.save(data)
    return data.getvalue()


def test_dates_openpyxl_cannot_convert_are_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    # openpyxl's warning for such a date names the cell and its uploaded serial.
    warned: list[str] = []
    monkeypatch.setattr("openpyxl.worksheet._reader.warn", warned.append)
    date, duration = "yyyy-mm-dd", "[h]:mm:ss"
    serials = [
        (45_292, date),
        (2_958_000, date),  # 9998-09-22 from 1900, past year 9999 from 1904
        (99_999_999, date),
        (99_999_999, duration),  # a duration may be far longer than a date range
        (10**10, duration),
    ]
    with warnings.catch_warnings():
        warnings.simplefilter("error")  # any other warning fails the parse too
        windows, mac = (
            _parsed(_dated(epoch, serials)) for epoch in (CALENDAR_WINDOWS_1900, CALENDAR_MAC_1904)
        )
    assert warned == []

    # A serial openpyxl can't convert is the error `#VALUE!`: a value, but never a card name.
    missing = "import_missing_card_identity"
    assert [(row.line_number, row.card_name) for row in windows.rows] == [
        (2, "2024-01-01 00:00:00"),
        (3, "9998-09-22 00:00:00"),
        (5, "99999999 days, 0:00:00"),
    ]
    assert _issues(windows) == [(4, missing), (6, missing)]
    assert [(row.line_number, row.card_name) for row in mac.rows] == [
        (2, "2028-01-02 00:00:00"),
        (5, "99999999 days, 0:00:00"),
    ]
    assert _issues(mac) == [(3, missing), (4, missing), (6, missing)]


def test_the_cell_cap_counts_decoded_text(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(limits, "MAX_XLSX_CELL_CHARS", 300)
    header = "".join(
        f'<c r="{column}1" t="s"><v>{index}</v></c>' for index, column in enumerate("ABC")
    )
    card = '<c r="A2" t="s"><v>3</v></c><c r="B2"><v>1</v></c>'
    strings = ["Card", "Qty", "Notes", "Opt"]

    def workbooks(notes: str) -> list[bytes]:
        """The same Notes cell as a shared and as an inline string."""
        shared = f'<row r="2">{card}<c r="C2" t="s"><v>4</v></c></row>'
        inline = f'<row r="2">{card}{_text_cell("C2", notes)}</row>'
        return [
            _with_shared_strings(f'<row r="1">{header}</row>{shared}', [*strings, notes]),
            _with_shared_strings(f'<row r="1">{header}</row>{inline}', strings),
        ]

    # An escaped carriage return is one character of the cell, whichever way it is stored.
    for data in workbooks("y" * 299 + "_x000D_"):
        assert [row.card_name for row in _parsed(data).rows] == ["Opt"]
    for data in workbooks("y" * 300 + "_x000D_"):
        assert _fatal(data) == LIMIT_EXCEEDED


def test_only_the_declared_stylesheet_is_read() -> None:
    workbook = Workbook()
    cards = workbook.active
    assert cards is not None
    cards.append(["Card", "Qty"])
    cards.append(["Opt", timedelta(hours=48)])
    buffer = io.BytesIO()
    workbook.save(buffer)
    parts = _parts(buffer.getvalue())
    styles, rels, types = "xl/styles.xml", parts[WORKBOOK_RELS], parts[CONTENT_TYPES]
    # The stylesheet makes this cell a duration, not a quantity of 2.
    assert _issues(_parsed(buffer.getvalue())) == [(2, "import_invalid_quantity")]

    # openpyxl reads only xl/styles.xml, so it would skip a stylesheet declared anywhere else.
    for name in ("xl/cell-formats.xml", "xl/Styles.xml"):
        moved = {key: value for key, value in parts.items() if key != styles} | {
            name: parts[styles],
            WORKBOOK_RELS: rels.replace(b'Target="styles.xml"', f'Target="{name[3:]}"'.encode()),
            CONTENT_TYPES: types.replace(b"/xl/styles.xml", f"/{name}".encode()),
        }
        assert _fatal(_package(moved)) == (422, "import_invalid_file")
    # It would also apply one the workbook never declared.
    relationship = re.search(rb"<Relationship [^>]*relationships/styles\"[^>]*/>", rels)
    assert relationship is not None
    undeclared = parts | {WORKBOOK_RELS: rels.replace(relationship[0], b"")}
    assert _fatal(_package(undeclared)) == (422, "import_invalid_file")
    # A workbook without a stylesheet reads plain numbers.
    unstyled = {key: value for key, value in undeclared.items() if key != styles}
    assert [(row.card_name, row.quantity) for row in _parsed(_package(unstyled)).rows] == [
        ("Opt", 2)
    ]


def test_parts_are_found_through_their_relationships() -> None:
    rows = (
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>2</v></c></row>'
    )
    parts = _parts(_with_shared_strings(rows, ["Card", "Qty", "Opt"]))
    types = parts[CONTENT_TYPES]

    def moved(old: str, new: str, content_type: bytes, related: dict[str, bytes]) -> list[bytes]:
        """`old` moved to `new`, declared by its own Override and then by its extension."""
        package = {name: content for name, content in parts.items() if name != old}
        entry = re.search(rf'<Override PartName="/{re.escape(old)}"[^>]*/>'.encode(), types)
        assert entry is not None
        by_override = entry[0].replace(f"/{old}".encode(), f"/{new}".encode())
        extension = new.rpartition(".")[2].encode()
        by_default = (
            b'<Default Extension="' + extension + b'" ContentType="' + content_type + b'"/>'
        )
        return [
            _package(
                package
                | related
                | {new: parts[old], CONTENT_TYPES: types.replace(entry[0], declared)}
            )
            for declared in (by_override, by_default)
        ]

    strings = moved(
        SHARED_STRINGS,
        "xl/text.sst",
        SHARED_STRINGS_TYPE,
        {WORKBOOK_RELS: parts[WORKBOOK_RELS].replace(b'"sharedStrings.xml"', b'"text.sst"')},
    )
    workbook = moved(
        WORKBOOK_XML,
        "xl/cards.main",
        XLSX_MAIN,
        {
            "xl/_rels/cards.main.rels": parts[WORKBOOK_RELS],
            "_rels/.rels": parts["_rels/.rels"].replace(b"xl/workbook.xml", b"xl/cards.main"),
        },
    )
    for data in (*strings, *workbook):
        assert [(row.card_name, row.quantity) for row in _parsed(data).rows] == [("Opt", 2)]


def test_external_relationship_targets_are_invalid() -> None:
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))
    root = _parts(data)["_rels/.rels"]
    target = b'Target="xl/workbook.xml"'
    external = root.replace(target, target + b' TargetMode="External"')
    assert external != root

    # An external target names no part in the package, even when it looks like one.
    assert _fatal(_rewrite(data, {"_rels/.rels": external})) == (422, "import_invalid_file")


def test_openpyxl_reads_one_workbook_override(monkeypatch: pytest.MonkeyPatch) -> None:
    manifests: list[bytes] = []

    def recording(package: io.BytesIO, **options: bool) -> object:
        manifests.append(zipfile.ZipFile(package).read(CONTENT_TYPES))
        return load_workbook(package, **options)

    monkeypatch.setattr(xlsx_parser, "load_workbook", recording)
    assert _parsed(_workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]))).rows

    assert [manifest.count(XLSX_MAIN) for manifest in manifests] == [1]


def test_inline_text_is_parsed_once_per_cell(monkeypatch: pytest.MonkeyPatch) -> None:
    parsed: list[object] = []
    from_tree = Text.from_tree

    def recording(cls: type[Text], node: object) -> Text | None:
        parsed.append(node)
        return from_tree(node)  # type: ignore[arg-type]

    monkeypatch.setattr(Text, "from_tree", classmethod(recording))
    rows = (
        f'<row r="1">{_text_cell("A1", "Card")}{_text_cell("B1", "Qty")}</row>'
        f'<row r="2">{_text_cell("A2", "Opt")}<c r="B2"><v>1</v></c></row>'
    )
    assert [row.card_name for row in _parsed(_with_sheet_xml(rows)).rows] == ["Opt"]

    # `parsed` keeps every node alive, so a repeated id is the same element parsed twice.
    assert parsed
    assert len({id(node) for node in parsed}) == len(parsed)


def test_a_shared_string_is_checked_for_blankness_once(monkeypatch: pytest.MonkeyPatch) -> None:
    padding = " " * 1_000
    padded = f"{padding}Note{padding}"
    stripped: list[str] = []

    class Recorded(str):
        def strip(self, chars: str | None = None, /) -> str:
            stripped.append(str(self))
            return super().strip(chars)

    # Every shared-string entry is the object `_text` returns, so each scan of it is recorded.
    text = xlsx_parser._text
    monkeypatch.setattr(xlsx_parser, "_text", lambda element: Recorded(text(element)))
    blank_rows = "".join(
        f'<row r="{row}">'
        + "".join(_shared_cell(f"{column}{row}", 3) for column in "ABCDEFGHIJ")
        + "</row>"
        for row in (1, 2, 3)
    )
    header = (
        f'<row r="4">{_shared_cell("A4", 4)}{_shared_cell("B4", 0)}{_shared_cell("C4", 1)}</row>'
    )
    card_rows = "".join(
        f'<row r="{row}">{_shared_cell(f"A{row}", 4)}{_shared_cell(f"B{row}", 2)}'
        f'<c r="C{row}"><v>1</v></c></row>'
        for row in range(5, 10)
    )
    data = _with_shared_strings(
        blank_rows + header + card_rows, ["Card", "Qty", "Opt", padding, padded]
    )

    # Thirty cells reference the blank entry and six the padded one, which starts each
    # row after the blank ones; discovery and import both read them.
    for sheet in (None, 0):
        stripped.clear()
        result = _parsed(data, sheet=sheet)
        assert [(row.line_number, row.card_name) for row in result.rows] == [
            (row, "Opt") for row in range(5, 10)
        ]
        assert stripped.count(padding) == 1
        assert stripped.count(padded) == 2  # its blankness once, and once as a header name


def test_forged_dimension_does_not_pad_rows() -> None:
    data = _with_sheet_xml(
        f'<row r="1">{_text_cell("A1", "Card")}{_text_cell("B1", "Qty")}</row>'
        f'<row r="2">{_text_cell("A2", "Opt")}<c r="B2"><v>1</v></c></row>'
    )
    sheet = zipfile.ZipFile(io.BytesIO(data)).read(SHEET_XML)
    forged = _rewrite(
        data,
        {SHEET_XML: sheet.replace(b"<sheetData>", b'<dimension ref="A1:XFD1048576"/><sheetData>')},
    )

    assert [row.card_name for row in _parsed(forged).rows] == ["Opt"]


def test_every_sheet_row_counts_toward_the_row_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(limits, "MAX_ROWS", 3)
    header, card = ["Card", "Qty"], ["Opt", 1]
    limit_exceeded = (422, "import_row_limit_exceeded")

    assert len(_parsed(_workbook(("A", [header, card, card, card]))).rows) == 3
    assert _fatal(_workbook(("A", [header, card, card, card, card]))) == limit_exceeded
    # Blank rows count too: openpyxl pads every gap between stored rows.
    assert _fatal(_workbook(("A", [header, [], card, card, card]))) == limit_exceeded
    # A tall sheet with data is offered, and its import reports the limit.
    tall = _workbook(("A", [header, card]), ("B", [[], [], [], [], ["Notes"]]))
    assert parse_xlsx(tall, kind=ImportKind.DECK) == SheetChoice(sheets=((0, "A"), (1, "B")))
    assert _fatal(tall, 1) == limit_exceeded


def test_row_cap_is_checked_before_openpyxl_reads_the_sheet(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(limits, "MAX_ROWS", 3)
    card: list[object] = ["Opt", 1]
    data = _workbook(
        ("Deck", [["Card", "Qty"], card]), ("Inventory", [["Card", "Qty"], *[card] * 4])
    )
    assert parse_xlsx(data, kind=ImportKind.DECK) == SheetChoice(
        sheets=((0, "Deck"), (1, "Inventory"))
    )
    assert [row.card_name for row in _parsed(data, sheet=0).rows] == ["Opt"]

    def unread(*_: object) -> None:
        raise AssertionError("openpyxl read the selected sheet's rows")

    monkeypatch.setattr(WorkSheetParser, "parse", unread)
    assert _fatal(data, 1) == (422, "import_row_limit_exceeded")


def test_xml_elements_are_counted_before_loading(monkeypatch: pytest.MonkeyPatch) -> None:
    data = _workbook(("Deck", [["Card", "Qty"], ["Opt", 1]]), ("Notes", [["x"]]))
    archive = zipfile.ZipFile(io.BytesIO(data))
    elements = sum(
        sum(1 for _ in ElementTree.iterparse(archive.open(name))) for name in archive.namelist()
    )
    monkeypatch.setattr(limits, "MAX_XLSX_ELEMENTS", elements)
    assert [row.card_name for row in _parsed(data, sheet=0).rows] == ["Opt"]

    # openpyxl holds the elements of every sheet it scans while loading, even one never imported.
    notes = "xl/worksheets/sheet2.xml"
    extra = _rewrite(data, {notes: archive.read(notes).replace(b"<sheetData>", b"<x/><sheetData>")})
    loads: list[object] = []
    monkeypatch.setattr(xlsx_parser, "load_workbook", lambda *args, **kwargs: loads.append(args))
    assert _fatal(extra, 0) == (413, "import_too_large")
    assert loads == []


def test_rows_hold_at_most_one_cell_per_excel_column(monkeypatch: pytest.MonkeyPatch) -> None:
    def sheet(children: str) -> bytes:
        return _with_sheet_xml(
            f'<row r="1">{_text_cell("A1", "Card")}{_text_cell("B1", "Qty")}</row>'
            f'<row r="2">{_text_cell("A2", "Opt")}<c r="B2"><v>1</v></c>{children}</row>'
        )

    blank = '<c s="0"/>'  # implicit addresses: C2, D2, … up to XFD2
    for within in (blank * 16_382, blank * 16_382 + "<extLst/>"):
        assert [row.card_name for row in _parsed(sheet(within)).rows] == ["Opt"]
    # openpyxl turns every child of a row into a cell dict, even when it loads the workbook.
    loads: list[object] = []
    monkeypatch.setattr(xlsx_parser, "load_workbook", lambda *args, **kwargs: loads.append(args))
    assert _fatal(sheet(blank * 16_383)) == LIMIT_EXCEEDED
    assert _fatal(sheet(blank * 16_382 + "<x/>")) == LIMIT_EXCEEDED
    # A row inside a row would restart the count, and its number would be out of order.
    assert _fatal(sheet('<row r="3"/>')) == (422, "import_invalid_file")
    assert loads == []
