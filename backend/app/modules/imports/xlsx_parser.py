"""XLSX import parser (#102).

Reads one worksheet of an .xlsx workbook into `ImportRow`s with the same header
aliases and row rules as CSV/TSV (`csv_parser.parse_records`). Takes the raw file
bytes; no card lookup, database or network access.

Safety (openpyxl never reads the uploaded archive itself):
- The central directory's size is checked before `zipfile` indexes it, then the
  entry count. Every part is unpacked here from its raw bytes: its local header
  must match its directory entry (name, method, no overlapping range), no two part
  names may be equal ignoring ASCII case, it must be unencrypted, unpatched and stored or
  deflated, its stream must end exactly at its declared size with a matching CRC,
  and it must fit the expanded-byte budget. openpyxl gets an uncompressed copy of
  these validated parts.
- Every part is streamed once, before openpyxl reads it: none may declare a DTD, so
  XML entities can never expand; the workbook may hold MAX_XLSX_ELEMENTS elements,
  because openpyxl keeps the elements it scans, even while loading the workbook; a
  row may hold one child per Excel column (openpyxl makes each one a cell) plus its
  extension list, and rows may not nest. Row numbers and cell addresses are worked
  out the way openpyxl assigns them: a worksheet where a row number fails to
  increase, a cell names another row or two cells share a column (openpyxl would
  drop or overwrite one silently) is `import_invalid_file` when read, and the
  imported sheet's last row number is checked against MAX_ROWS before openpyxl
  reads any of its rows.
- Before openpyxl opens the copy, the parts it reads whole are checked the way it
  resolves them (an absolute part name, read as `PartName[1:]`; manifest entries
  without child elements, which openpyxl would read as attributes). The manifest
  and workbook part have a small byte budget. Only plain .xlsx is accepted: legacy
  .xls, macro-enabled or template workbooks and Strict Open XML workbooks are
  `import_unsupported_format`.
  The workbook's one sheet list may hold only `<sheet>` entries, at most
  MAX_XLSX_SHEETS. The shared-string table is streamed with per-item, count and
  total-character caps: its items must be the table's own children, each measured
  whole, and their text may only come from `<t>` elements. Sheets read a copy kept
  as stored, because openpyxl's own copy strips `x005F_`, which makes an escaped
  character and its literal spelling identical; a negative index into it is invalid.
- Every declared sheet must load: openpyxl skips a sheet whose part it can't find,
  which would shift every later index.
- openpyxl runs read-only with `data_only=True`, `keep_links=False` and
  `keep_vba=False`: formulas are never evaluated (a formula cell gives its cached
  value or nothing), and external links and macros are never loaded.
- Declared sheet dimensions are ignored, so a forged `<dimension>` cannot pad rows.
  Rows are built from the stored cells, never padded past MAX_XLSX_COLUMNS. Every
  row up to the imported sheet's last stored row counts toward MAX_ROWS. Any value
  past MAX_XLSX_COLUMNS, and any cell longer than MAX_XLSX_CELL_CHARS, is fatal.
  Text decodes Excel's `_xHHHH_` escapes once, the same way for discovery, headers
  and rows.

A sheet has data when it stores a non-blank value; formatting alone never counts.
Several worksheets with data return a `SheetChoice`; the caller picks one by index.
Finding the sheets with data applies no import limits, so one sheet never affects
another; the limits apply to the sheet being imported. An explicit selection reads
other sheets only while it is blank. Sheet names are display data only. Fatal
errors never include workbook content.
"""

from __future__ import annotations

import io
import re
import string
import zipfile
import zlib
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import IO, Any
from xml.etree import ElementTree
from xml.parsers import expat

from fastapi import status
from openpyxl import load_workbook
from openpyxl.cell.text import Text
from openpyxl.worksheet._read_only import ReadOnlyWorksheet
from openpyxl.worksheet._reader import WorkSheetParser
from openpyxl.xml.constants import (
    ARC_CONTENT_TYPES,
    ARC_WORKBOOK,
    SHARED_STRINGS,
    SHEET_MAIN_NS,
    XLSM,
    XLSX,
    XLTM,
    XLTX,
)

from app.core.errors import ApiError
from app.modules.imports import limits
from app.modules.imports.csv_parser import parse_records
from app.modules.imports.domain import ImportKind, ParseResult

_XLS_SIGNATURE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"  # OLE2 compound file (legacy .xls)
# openpyxl prefers these workbook types over plain .xlsx (`reader.excel._find_workbook_part`).
_OTHER_WORKBOOK_TYPES = {XLTM, XLTX, XLSM}
# Worksheet rows and cells as expat names them (`namespace_separator="}"`).
_ROW = f"{SHEET_MAIN_NS}}}row"
_ROW_EXTENSIONS = f"{SHEET_MAIN_NS}}}extLst"
_STRING_ITEM = f"{SHEET_MAIN_NS}}}si"
_WORKBOOK = f"{{{SHEET_MAIN_NS}}}workbook"
_EXCEL_COLUMNS = 16_384
_CELL_ADDRESS = re.compile(r"([A-Za-z]{1,3})([0-9]+)")
_XML_SPACE = " \t\n\r"
# Excel writes a character XML can't hold as `_xHHHH_`, one per UTF-16 unit.
_ESCAPES = re.compile(r"(?:_x[0-9A-Fa-f]{4}_)+")
# Package part names are equal when they differ only in ASCII case.
_ASCII_FOLD = str.maketrans(string.ascii_uppercase, string.ascii_lowercase)
# ZIP flag bits this check cannot honor: encrypted, patched data, strong encryption.
_UNSUPPORTED_FLAGS = 0x1 | 0x20 | 0x40
# A worksheet part's last row number, or None when its rows or cell addresses conflict.
type _LastRows = dict[str, int | None]


@dataclass(frozen=True, slots=True)
class SheetChoice:
    """Several worksheets have data: `(index, name)` pairs to choose from."""

    sheets: tuple[tuple[int, str], ...]


def parse_xlsx(
    data: bytes, *, kind: ImportKind, sheet_index: int | None = None
) -> ParseResult | SheetChoice:
    limits.check_source_size(len(data), limit=limits.MAX_FILE_BYTES)
    if data.startswith(_XLS_SIGNATURE):
        raise _unsupported_format()
    try:
        package, last_rows = _unpacked(data)
        sheet_count, strings = _check_workbook(package)
        workbook = load_workbook(
            package, read_only=True, data_only=True, keep_links=False, keep_vba=False
        )
        try:
            # openpyxl skips a sheet it can't find, which would shift every later index.
            if len(workbook.worksheets) + len(workbook.chartsheets) != sheet_count:
                raise _invalid_file()
            for sheet in workbook.worksheets:
                # shortcut: openpyxl's private string table (openpyxl is pinned <4); recheck on upgrade.
                sheet._shared_strings = strings  # type: ignore[attr-defined]
            return _parse_workbook(
                workbook.worksheets, last_rows, kind=kind, sheet_index=sheet_index
            )
        finally:
            workbook.close()
    except ApiError:
        raise
    except Exception:
        # zipfile, expat and openpyxl raise many exception types for a malformed workbook.
        raise _invalid_file() from None


def _unpacked(data: bytes) -> tuple[io.BytesIO, _LastRows]:
    """Unpack every part within the limits and repack them uncompressed for openpyxl.

    Also returns each part's last row number, taken before openpyxl reads a row.
    """
    source = io.BytesIO(data)
    # ZipFile's own end-record lookup (ZIP64 included), so this bounds what it will index.
    end_record = zipfile._EndRecData(source)  # type: ignore[attr-defined]
    if end_record and end_record[zipfile._ECD_SIZE] > limits.MAX_XLSX_DIRECTORY_BYTES:  # type: ignore[attr-defined]
        raise _too_large()
    package = io.BytesIO()
    with zipfile.ZipFile(source) as archive, zipfile.ZipFile(package, "w") as repacked:
        entries = archive.infolist()
        if len(entries) > limits.MAX_XLSX_ENTRIES:
            raise _too_large()
        if len({entry.header_offset for entry in entries}) != len(entries):
            raise _invalid_file()  # two directory entries for one local header
        if len({entry.filename.translate(_ASCII_FOLD) for entry in entries}) != len(entries):
            raise _invalid_file()  # two names for one package part
        budget = limits.MAX_XLSX_EXPANDED_BYTES
        elements = limits.MAX_XLSX_ELEMENTS
        last_rows: _LastRows = {}
        for entry in entries:
            if entry.file_size > budget:
                raise _too_large()
            budget -= entry.file_size
            # Opening runs CPython's header checks: the local name, and no overlapping range.
            archive.open(entry).close()
            content = _member(data, entry)
            elements, last_rows[entry.filename] = _check_part(content, elements)
            repacked.writestr(entry.filename, content)
    package.seek(0)
    return package, last_rows


def _member(data: bytes, entry: zipfile.ZipInfo) -> bytes:
    """A part's exact content: its stream must end at its declared size and match its CRC.

    `zipfile` trims output to the declared size, so it cannot tell where a stream ends.
    """
    if entry.flag_bits & _UNSUPPORTED_FLAGS or entry.compress_type not in (
        zipfile.ZIP_STORED,
        zipfile.ZIP_DEFLATED,
    ):
        raise _invalid_file()  # encrypted or patched, or a method this check cannot bound
    # Local file header: 30 fixed bytes, then the name and extra field (lengths at 26 and 28).
    header = data[entry.header_offset : entry.header_offset + 30]
    if (
        len(header) != 30
        or not header.startswith(b"PK\x03\x04")
        or int.from_bytes(header[6:8], "little") & _UNSUPPORTED_FLAGS
        or int.from_bytes(header[8:10], "little") != entry.compress_type
    ):
        raise _invalid_file()
    start = (
        entry.header_offset
        + 30
        + int.from_bytes(header[26:28], "little")
        + int.from_bytes(header[28:30], "little")
    )
    content = data[start : start + entry.compress_size]
    if len(content) != entry.compress_size:
        raise _invalid_file()
    if entry.compress_type == zipfile.ZIP_DEFLATED:
        inflater = zlib.decompressobj(-zlib.MAX_WBITS)
        # One byte past the declared size shows an understated part without inflating it all.
        content = inflater.decompress(content, entry.file_size + 1)
        if not inflater.eof or inflater.unused_data:
            raise _invalid_file()
    if len(content) != entry.file_size or zlib.crc32(content) != entry.CRC:
        raise _invalid_file()
    return content


def _check_part(part: bytes, elements: int) -> tuple[int, int | None]:
    """Stream a part before openpyxl sees it; returns the elements left and its last row.

    Workbook parts never declare a DTD; refusing one rules out entity expansion. Every
    element is charged to the workbook's budget, since openpyxl holds the elements it
    scans, even while loading the workbook. openpyxl turns every child of a row into a
    cell, so a row may hold one per Excel column plus its extension list, and rows may
    not nest. Rows and cells are addressed as openpyxl addresses them (`r`, or one past
    the previous one); the last row is None once a row number fails to increase, a cell
    names another row, or two cells share a column, because openpyxl would drop or
    overwrite one without a trace.
    """
    depth = row_depth = cells = column = 0
    extended = False
    columns: set[int] = set()
    last_row: int | None = 0

    def doctype(*_: object) -> None:
        raise _invalid_file()

    def start(name: str, attributes: dict[str, str]) -> None:
        nonlocal elements, depth, row_depth, cells, column, extended, last_row
        elements -= 1
        if elements < 0:
            raise _too_large()
        depth += 1
        if row_depth and depth == row_depth + 1:  # a child of the open row
            if name == _ROW_EXTENSIONS and not extended:
                extended = True
            else:
                cells += 1
                if cells > _EXCEL_COLUMNS:
                    raise _workbook_limit(f"Rows must have {_EXCEL_COLUMNS:,} cells or fewer.")
            if last_row is not None:
                placed = _cell_column(attributes.get("r"), row=last_row, previous=column)
                if placed is None or placed in columns:
                    last_row = None
                else:
                    column = placed
                    columns.add(placed)
        if name != _ROW:
            return
        if row_depth:
            raise _invalid_file()  # a row inside a row
        row_depth, cells, column, extended = depth, 0, 0, False
        columns.clear()
        if last_row is None:
            return
        number = attributes.get("r")
        if number is None:
            last_row += 1
            return
        # The schema's unsignedInt: optional XML whitespace and plus sign around digits.
        digits = number.strip(_XML_SPACE).removeprefix("+")
        if digits.isascii() and digits.isdigit() and int(digits) > last_row:
            last_row = int(digits)
        else:
            last_row = None

    def end(_: str) -> None:
        nonlocal depth, row_depth
        if depth == row_depth:
            row_depth = 0
        depth -= 1

    parser = expat.ParserCreate(namespace_separator="}")
    parser.StartDoctypeDeclHandler = doctype
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    try:
        parser.Parse(part, True)
    except expat.ExpatError:
        # A non-XML part (media) fails at once; openpyxl fails the same way on bad XML.
        pass
    return elements, last_row


def _cell_column(address: str | None, *, row: int, previous: int) -> int | None:
    """The column openpyxl gives a row's child, or None when its address names another row."""
    if not address:
        return previous + 1
    match = _CELL_ADDRESS.fullmatch(address)
    if match is None or int(match[2]) != row:
        return None
    column = 0
    for letter in match[1].upper():
        column = column * 26 + ord(letter) - ord("A") + 1
    return column


def _check_workbook(package: io.BytesIO) -> tuple[int, _StringTable]:
    """Check the parts openpyxl reads whole before it reads them.

    Returns the declared sheet count and the shared strings as stored.
    """
    with zipfile.ZipFile(package) as archive:
        manifest = list(_metadata(archive, ARC_CONTENT_TYPES))
        # openpyxl lets a child element override an entry's attribute; valid entries have none.
        if any(len(child) for child in manifest):
            raise _invalid_file()
        overrides = [child for child in manifest if _local_name(child) == "Override"]
        workbook = _metadata(archive, _workbook_part(manifest, overrides))
        if workbook.tag != _WORKBOOK:
            raise _unsupported_format()  # Strict Open XML, whose sheets openpyxl drops
        # openpyxl reads every child of the workbook's sheet list as a worksheet.
        sheet_lists = [child for child in workbook if _local_name(child) == "sheets"]
        if len(sheet_lists) != 1 or any(_local_name(sheet) != "sheet" for sheet in sheet_lists[0]):
            raise _invalid_file()
        if len(sheet_lists[0]) > limits.MAX_XLSX_SHEETS:
            raise _workbook_limit(
                f"Workbook must have {limits.MAX_XLSX_SHEETS} worksheets or fewer."
            )
        strings = next(
            (
                child.get("PartName")
                for child in overrides
                if child.get("ContentType") == SHARED_STRINGS
            ),
            None,
        )
        if strings is None:
            return len(sheet_lists[0]), _StringTable(())
        with archive.open(_part_path(strings)) as table:
            _check_shared_strings(table)
        with archive.open(_part_path(strings)) as table:
            return len(sheet_lists[0]), _string_table(table)


def _metadata(archive: zipfile.ZipFile, name: str) -> ElementTree.Element:
    """The manifest or workbook part; openpyxl also parses each into a full tree."""
    if archive.getinfo(name).file_size > limits.MAX_XLSX_METADATA_BYTES:
        raise _too_large()
    return ElementTree.fromstring(archive.read(name))


def _workbook_part(
    manifest: list[ElementTree.Element], overrides: list[ElementTree.Element]
) -> str:
    """The part openpyxl will load as the workbook; it must be plain .xlsx."""
    defaults = {child.get("ContentType") for child in manifest if _local_name(child) == "Default"}
    if any(child.get("ContentType") in _OTHER_WORKBOOK_TYPES for child in overrides):
        raise _unsupported_format()
    part = next(
        (child.get("PartName") for child in overrides if child.get("ContentType") == XLSX), None
    )
    if part is None and defaults & (_OTHER_WORKBOOK_TYPES | {XLSX}) == {XLSX}:
        part = "/" + ARC_WORKBOOK
    if not part:
        raise _unsupported_format()
    return _part_path(part)


def _part_path(part_name: str) -> str:
    """openpyxl opens `PartName[1:]`; only an absolute name maps that to the checked part."""
    if not part_name.startswith("/"):
        raise _invalid_file()
    return part_name[1:]


def _check_shared_strings(table: IO[bytes]) -> None:
    """Stream the table openpyxl loads in full before reading any row.

    openpyxl reads an `si` element at any depth as an item, so items must be the table's
    own children; each one is measured whole, nested runs included.
    """
    count = total = length = in_text = depth = 0

    def start(name: str, attributes: dict[str, str]) -> None:
        nonlocal count, length, in_text, depth
        depth += 1
        if "t" in attributes:
            raise _invalid_file()  # openpyxl reads a `t` attribute as text; Excel never writes one
        if name == _STRING_ITEM:
            if depth != 2:
                raise _invalid_file()  # an item inside another element
            count += 1
            length = 0
            if count > limits.MAX_XLSX_SHARED_STRINGS:
                raise _workbook_limit(
                    f"Workbooks must have {limits.MAX_XLSX_SHARED_STRINGS:,} shared strings or fewer."
                )
        elif name.rpartition("}")[2] == "t":
            in_text += 1

    def end(name: str) -> None:
        nonlocal in_text, depth
        depth -= 1
        if name.rpartition("}")[2] == "t":
            in_text -= 1

    def text(data: str) -> None:
        nonlocal total, length
        if not in_text:
            return
        length += len(data)
        total += len(data)
        if length > limits.MAX_XLSX_CELL_CHARS:
            raise _cell_too_long()
        if total > limits.MAX_XLSX_SHARED_STRING_CHARS:
            raise _workbook_limit(
                f"Shared strings must have {limits.MAX_XLSX_SHARED_STRING_CHARS:,} characters "
                "or fewer in total."
            )

    parser = expat.ParserCreate(namespace_separator="}")
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = text
    parser.ParseFile(table)


@dataclass(frozen=True, slots=True)
class _StringTable:
    """Shared strings for openpyxl's `strings[int(<v>)]`; a negative index never wraps."""

    strings: tuple[str, ...]

    def __getitem__(self, index: int) -> str:
        if index < 0:
            raise IndexError(index)
        return self.strings[index]


def _string_table(table: IO[bytes]) -> _StringTable:
    """openpyxl's own shared-string reading, minus its `x005F_` removal.

    That removal makes an escaped character and its literal spelling identical, so
    `_cell_text` decodes the stored text instead. `_check_shared_strings` ran first.
    """
    strings = []
    for _, element in ElementTree.iterparse(table):
        if element.tag == f"{{{_STRING_ITEM}":  # ElementTree spells expat's `ns}si` as `{ns}si`
            text = Text.from_tree(element)  # type: ignore[arg-type]  # stubs expect lxml's tree type
            if text is None:
                raise _invalid_file()
            strings.append(text.content)
            element.clear()
    return _StringTable(tuple(strings))


def _local_name(element: ElementTree.Element) -> str:
    return element.tag.rpartition("}")[2]


def _parse_workbook(
    sheets: Sequence[ReadOnlyWorksheet],
    last_rows: _LastRows,
    *,
    kind: ImportKind,
    sheet_index: int | None,
) -> ParseResult | SheetChoice:
    if sheet_index is None:
        with_data = [index for index, sheet in enumerate(sheets) if _has_data(sheet, last_rows)]
        if not with_data:
            raise _empty_workbook()
        if len(with_data) > 1:
            return SheetChoice(
                sheets=tuple(
                    (index, sheets[index].title[: limits.MAX_FIELD_CHARS]) for index in with_data
                )
            )
        selected = sheets[with_data[0]]
        _check_row_cap(selected, last_rows)
    elif not 0 <= sheet_index < len(sheets):
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="import_invalid_sheet",
            message="Selected worksheet does not exist.",
        )
    else:
        selected = sheets[sheet_index]
        _check_row_cap(selected, last_rows)  # before openpyxl reads any of its rows
        if not _has_data(selected, last_rows) and not any(
            _has_data(sheet, last_rows) for sheet in sheets if sheet is not selected
        ):
            raise _empty_workbook()
    return parse_records(
        ((row_number, [_cell_text(value) for value in row]) for row_number, row in _rows(selected)),
        kind=kind,
        separator="\t",
    )


def _last_row(sheet: ReadOnlyWorksheet, last_rows: _LastRows) -> int:
    """The sheet's last row number, taken before loading; its rows must be in order."""
    # shortcut: openpyxl's private worksheet path (openpyxl is pinned <4); recheck on upgrade.
    last_row = last_rows[sheet._worksheet_path]  # type: ignore[attr-defined]
    if last_row is None:
        raise _invalid_file()  # openpyxl would drop or overwrite a row or cell silently
    return last_row


def _check_row_cap(sheet: ReadOnlyWorksheet, last_rows: _LastRows) -> None:
    """Every row up to the last stored one counts toward MAX_ROWS; row 1 is usually the header."""
    limits.check_row_count(_last_row(sheet, last_rows) - 1)


def _has_data(sheet: ReadOnlyWorksheet, last_rows: _LastRows) -> bool:
    """Whether a sheet stores a non-blank value; formatting and row gaps never count.

    No import limits apply, so other sheets never matter. Only stored rows are read.
    """
    _last_row(sheet, last_rows)
    # shortcut: openpyxl's private row parser (openpyxl is pinned <4); recheck on upgrade.
    with sheet._get_source() as source:  # type: ignore[attr-defined]
        strings = sheet._shared_strings  # type: ignore[attr-defined]
        rows = WorkSheetParser(source, strings, data_only=True).parse()
        return any(_cell_text(cell["value"]).strip() for _, cells in rows for cell in cells)


def _rows(sheet: ReadOnlyWorksheet) -> Iterator[tuple[int, Sequence[object]]]:
    sheet.reset_dimensions()
    # shortcut: replaces openpyxl's private row builder (openpyxl is pinned <4); recheck on upgrade.
    sheet._get_row = _bounded_row  # type: ignore[attr-defined]
    for row_number, row in enumerate(sheet.values, start=1):
        # Gap rows that openpyxl yields as empty count too; `_check_row_cap` has bounded them.
        limits.check_row_count(row_number - 1)
        if any(isinstance(value, str) and len(value) > limits.MAX_XLSX_CELL_CHARS for value in row):
            raise _cell_too_long()
        yield row_number, row


def _bounded_row(cells: list[dict[str, Any]], *_: object) -> tuple[object, ...]:
    """Stands in for openpyxl's `_get_row` under `sheet.values`, from its stored cells.

    openpyxl pads a row out to its last stored cell (up to column 16,384), even a
    formatting-only one; this row stops at MAX_XLSX_COLUMNS. 0 and False are values.
    """
    if any(
        cell["column"] > limits.MAX_XLSX_COLUMNS and cell["value"] is not None for cell in cells
    ):
        raise _workbook_limit(f"Worksheets must have {limits.MAX_XLSX_COLUMNS} columns or fewer.")
    width = min(max((cell["column"] for cell in cells), default=0), limits.MAX_XLSX_COLUMNS)
    row: list[object] = [None] * width
    for cell in cells:
        if cell["column"] <= width:
            row[cell["column"] - 1] = cell["value"]
    return tuple(row)


def _cell_text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, str):
        return _ESCAPES.sub(_unescaped, value)
    return str(value)


def _unescaped(escapes: re.Match[str]) -> str:
    """A run of `_xHHHH_` escapes as text: `_x005F_` is `_`, and surrogate pairs join."""
    run = escapes[0]
    units = bytes.fromhex("".join(run[start + 2 : start + 6] for start in range(0, len(run), 7)))
    return units.decode("utf-16-be", errors="replace")


def _invalid_file() -> ApiError:
    return ApiError(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        code="import_invalid_file",
        message="File is not a readable .xlsx workbook.",
    )


def _empty_workbook() -> ApiError:
    return ApiError(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        code="import_empty_workbook",
        message="Workbook has no worksheet with data.",
    )


def _too_large() -> ApiError:
    return ApiError(
        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
        code="import_too_large",
        message="Workbook has too many parts or is too large when expanded.",
    )


def _unsupported_format() -> ApiError:
    return ApiError(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        code="import_unsupported_format",
        message=(
            "Only Excel Workbook (.xlsx) files are supported; save .xls, .xlsm or "
            "Strict Open XML files as Excel Workbook (.xlsx)."
        ),
    )


def _workbook_limit(message: str) -> ApiError:
    return ApiError(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        code="import_workbook_limit_exceeded",
        message=message,
    )


def _cell_too_long() -> ApiError:
    return _workbook_limit(f"Cells must have {limits.MAX_XLSX_CELL_CHARS:,} characters or fewer.")
