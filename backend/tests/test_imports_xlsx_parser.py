from __future__ import annotations

import io
import struct
import tracemalloc
import zipfile
from collections.abc import Sequence

import pytest
from openpyxl import Workbook

from app.core.errors import ApiError
from app.modules.imports import limits, xlsx_parser
from app.modules.imports.domain import ImportKind, ParseResult, SourceSection
from app.modules.imports.xlsx_parser import SheetChoice, parse_xlsx

SHEET_XML = "xl/worksheets/sheet1.xml"
SHARED_STRINGS = "xl/sharedStrings.xml"
CONTENT_TYPES = "[Content_Types].xml"
MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
XLSX_MAIN = b"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
XLSM_MAIN = b"application/vnd.ms-excel.sheet.macroEnabled.main+xml"
SHARED_STRINGS_TYPE = (
    b"application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"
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


def _declare_size(data: bytes, name: str, size: int) -> bytes:
    """Change the uncompressed size the central directory records for one part."""
    patched = bytearray(data)
    entry = data.rindex(name.encode()) - 46  # the central directory holds the last copy of a name
    assert patched[entry : entry + 4] == b"PK\x01\x02"
    struct.pack_into("<I", patched, entry + 24, size)
    return bytes(patched)


def _with_sheet_xml(rows: str, doctype: str = "") -> bytes:
    xml = f'<?xml version="1.0"?>{doctype}<worksheet xmlns="{MAIN_NS}"><sheetData>{rows}</sheetData></worksheet>'
    return _rewrite(_workbook(("Cards", [["placeholder"]])), {SHEET_XML: xml.encode()})


def _with_shared_strings(rows: str, strings: Sequence[str]) -> bytes:
    """A one-sheet workbook whose `t="s"` cells index into a shared-string table."""
    data = _with_sheet_xml(rows)
    content_types = zipfile.ZipFile(io.BytesIO(data)).read(CONTENT_TYPES)
    override = (
        b'<Override PartName="/xl/sharedStrings.xml" ContentType="' + SHARED_STRINGS_TYPE + b'"/>'
    )
    table = f'<?xml version="1.0"?><sst xmlns="{MAIN_NS}">' + "".join(
        f"<si><t>{text}</t></si>" for text in strings
    )
    return _rewrite(
        data,
        {
            CONTENT_TYPES: content_types.replace(b"</Types>", override + b"</Types>"),
            SHARED_STRINGS: f"{table}</sst>".encode(),
        },
    )


def _text_cell(ref: str, text: str) -> str:
    return f'<c r="{ref}" t="inlineStr"><is><t>{text}</t></is></c>'


def _shared_cell(ref: str, index: int) -> str:
    return f'<c r="{ref}" t="s"><v>{index}</v></c>'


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


@pytest.mark.parametrize("sheet", [-1, 3])
def test_missing_sheet_index_is_fatal(sheet: int) -> None:
    data = _workbook(("Deck", [["Card", "Qty"]]), ("B", []), ("C", []))

    assert _fatal(data, sheet) == (422, "import_invalid_sheet")


@pytest.mark.parametrize("sheet", [None, 0])
def test_workbook_without_data_is_fatal_with_or_without_a_selection(sheet: int | None) -> None:
    data = _workbook(("Sheet", []), ("Other", [[None, ""]]))

    assert _fatal(data, sheet) == (422, "import_empty_workbook")


def test_header_rules_match_csv() -> None:
    assert _fatal(_workbook(("Deck", [["Name"], ["Opt"]]))) == (422, "import_invalid_header")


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


def test_understated_parts_are_never_fully_inflated() -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(CONTENT_TYPES, bytes(32 * 1024 * 1024))
    data = _declare_size(buffer.getvalue(), CONTENT_TYPES, 1_024)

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


@pytest.mark.parametrize("value", [0, False, "extra"])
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
    # A formatting-only cell in the last column pads the row openpyxl yields to 16,384 cells.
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
