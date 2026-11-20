"""XLSX import parser (#102).

Reads one worksheet of an .xlsx workbook into `ImportRow`s with the same header
aliases and row rules as CSV/TSV (`csv_parser.parse_records`). Takes the raw file
bytes; no card lookup, database or network access.

Safety (openpyxl never reads the uploaded archive itself):
- The central directory's size is checked before `zipfile` indexes it, then the
  entry count. Every part is unpacked here from its raw bytes: its local header
  must match its directory entry (name, method, no overlapping range), it must be
  unencrypted and stored or deflated, its stream must end exactly at its declared
  size with a matching CRC, and it must fit the expanded-byte budget. openpyxl
  gets an uncompressed copy of these validated parts.
- Every part is streamed once: none may declare a DTD, so XML entities can never
  expand, and no row may hold more cells than Excel has columns, because openpyxl
  materializes a whole row, even while loading the workbook.
- Before openpyxl opens the copy, the parts it reads whole are checked the way it
  resolves them (an absolute part name, read as `PartName[1:]`; manifest entries
  without child elements, which openpyxl would read as attributes). The manifest
  and workbook part have a small byte budget. Only plain .xlsx is accepted: legacy
  .xls and macro-enabled or template workbooks are `import_unsupported_format`.
  The workbook's one sheet list may hold only `<sheet>` entries, at most
  MAX_XLSX_SHEETS. The shared-string table is streamed with per-string, count and
  total-character caps, and its text may only come from `<t>` elements.
- openpyxl runs read-only with `data_only=True`, `keep_links=False` and
  `keep_vba=False`: formulas are never evaluated (a formula cell gives its cached
  value or nothing), and external links and macros are never loaded.
- Declared sheet dimensions are ignored, so a forged `<dimension>` cannot pad rows.
  Rows are built from the stored cells, never padded past MAX_XLSX_COLUMNS. Every
  physical, stored or gap row of the imported sheet counts toward MAX_ROWS. Any
  value past MAX_XLSX_COLUMNS, and any cell longer than MAX_XLSX_CELL_CHARS, is fatal.

Several worksheets with data return a `SheetChoice`; the caller picks one by index.
Finding the sheets with data applies no import limits, so one sheet never affects
another; the limits apply to the sheet being imported. An explicit selection reads
other sheets only while it is blank. Sheet names are display data only. Fatal
errors never include workbook content.
"""

from __future__ import annotations

import io
import zipfile
import zlib
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import IO, Any
from xml.etree import ElementTree
from xml.parsers import expat

from fastapi import status
from openpyxl import load_workbook
from openpyxl.worksheet._read_only import ReadOnlyWorksheet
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
_CELL = f"{SHEET_MAIN_NS}}}c"
_EXCEL_COLUMNS = 16_384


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
        package = _unpacked(data)
        _check_workbook(package)
        workbook = load_workbook(
            package, read_only=True, data_only=True, keep_links=False, keep_vba=False
        )
        try:
            return _parse_workbook(workbook.worksheets, kind=kind, sheet_index=sheet_index)
        finally:
            workbook.close()
    except ApiError:
        raise
    except Exception:
        # zipfile, expat and openpyxl raise many exception types for a malformed workbook.
        raise _invalid_file() from None


def _unpacked(data: bytes) -> io.BytesIO:
    """Unpack every part within the limits and repack them uncompressed for openpyxl."""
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
        budget = limits.MAX_XLSX_EXPANDED_BYTES
        for entry in entries:
            if entry.file_size > budget:
                raise _too_large()
            budget -= entry.file_size
            # Opening runs CPython's header checks: the local name, and no overlapping range.
            archive.open(entry).close()
            content = _member(data, entry)
            _check_part(content)
            repacked.writestr(entry.filename, content)
    package.seek(0)
    return package


def _member(data: bytes, entry: zipfile.ZipInfo) -> bytes:
    """A part's exact content: its stream must end at its declared size and match its CRC.

    `zipfile` trims output to the declared size, so it cannot tell where a stream ends.
    """
    if entry.flag_bits & 0x1 or entry.compress_type not in (
        zipfile.ZIP_STORED,
        zipfile.ZIP_DEFLATED,
    ):
        raise _invalid_file()  # encrypted, or a method this check cannot bound
    # Local file header: 30 fixed bytes, then the name and extra field (lengths at 26 and 28).
    header = data[entry.header_offset : entry.header_offset + 30]
    if (
        len(header) != 30
        or not header.startswith(b"PK\x03\x04")
        or int.from_bytes(header[6:8], "little") & 0x1  # encrypted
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


def _check_part(part: bytes) -> None:
    """Stream a part before openpyxl sees it.

    Workbook parts never declare a DTD; refusing one rules out entity expansion. A row
    may hold at most one cell per Excel column: openpyxl builds a whole row in memory,
    even when it scans a sheet for its dimensions while loading the workbook.
    """
    cells = 0

    def doctype(*_: object) -> None:
        raise _invalid_file()

    def start(name: str, _: object) -> None:
        nonlocal cells
        if name == _ROW:
            cells = 0
        elif name == _CELL:
            cells += 1
            if cells > _EXCEL_COLUMNS:
                raise _workbook_limit(f"Rows must have {_EXCEL_COLUMNS:,} cells or fewer.")

    parser = expat.ParserCreate(namespace_separator="}")
    parser.StartDoctypeDeclHandler = doctype
    parser.StartElementHandler = start
    try:
        parser.Parse(part, True)
    except expat.ExpatError:
        # A non-XML part (media) fails at once; openpyxl fails the same way on bad XML.
        pass


def _check_workbook(package: io.BytesIO) -> None:
    """Check the parts openpyxl reads whole before it reads them."""
    with zipfile.ZipFile(package) as archive:
        manifest = list(_metadata(archive, ARC_CONTENT_TYPES))
        # openpyxl lets a child element override an entry's attribute; valid entries have none.
        if any(len(child) for child in manifest):
            raise _invalid_file()
        overrides = [child for child in manifest if _local_name(child) == "Override"]
        workbook = _metadata(archive, _workbook_part(manifest, overrides))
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
        if strings is not None:
            with archive.open(_part_path(strings)) as table:
                _check_shared_strings(table)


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
    """Stream the table openpyxl loads in full before reading any row."""
    count = total = length = in_text = 0

    def start(name: str, attributes: dict[str, str]) -> None:
        nonlocal count, length, in_text
        if "t" in attributes:
            raise _invalid_file()  # openpyxl reads a `t` attribute as text; Excel never writes one
        tag = name.rpartition("}")[2]
        if tag == "si":
            count += 1
            length = 0
            if count > limits.MAX_XLSX_SHARED_STRINGS:
                raise _workbook_limit(
                    f"Workbooks must have {limits.MAX_XLSX_SHARED_STRINGS:,} shared strings or fewer."
                )
        elif tag == "t":
            in_text += 1

    def end(name: str) -> None:
        nonlocal in_text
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


def _local_name(element: ElementTree.Element) -> str:
    return element.tag.rpartition("}")[2]


def _parse_workbook(
    sheets: Sequence[ReadOnlyWorksheet], *, kind: ImportKind, sheet_index: int | None
) -> ParseResult | SheetChoice:
    if sheet_index is None:
        with_data = [index for index, sheet in enumerate(sheets) if _has_data(sheet)]
        if not with_data:
            raise _empty_workbook()
        if len(with_data) > 1:
            return SheetChoice(
                sheets=tuple(
                    (index, sheets[index].title[: limits.MAX_FIELD_CHARS]) for index in with_data
                )
            )
        sheet_index = with_data[0]
    elif not 0 <= sheet_index < len(sheets):
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="import_invalid_sheet",
            message="Selected worksheet does not exist.",
        )
    elif not _has_data(sheets[sheet_index]) and not any(
        _has_data(sheet) for index, sheet in enumerate(sheets) if index != sheet_index
    ):
        raise _empty_workbook()
    return parse_records(
        (
            (row_number, [_cell_text(value) for value in row])
            for row_number, row in _rows(sheets[sheet_index])
        ),
        kind=kind,
        separator="\t",
    )


def _has_data(sheet: ReadOnlyWorksheet) -> bool:
    """Whether a sheet has a value. No import limits apply, so other sheets never matter."""
    sheet.reset_dimensions()
    sheet._get_row = _stored_values  # type: ignore[attr-defined]
    for row_number, row in enumerate(sheet.values, start=1):
        # A sheet longer than the row cap counts as data, so importing it reports the limit.
        if row_number > limits.MAX_ROWS + 1 or any(_cell_text(value).strip() for value in row):
            return True
    return False


def _stored_values(cells: list[dict[str, Any]], *_: object) -> tuple[object, ...]:
    """Stands in for openpyxl's `_get_row` while finding data: the stored values, unpadded."""
    return tuple(cell["value"] for cell in cells)


def _rows(sheet: ReadOnlyWorksheet) -> Iterator[tuple[int, Sequence[object]]]:
    _check_physical_rows(sheet)
    sheet.reset_dimensions()
    # shortcut: replaces openpyxl's private row builder (openpyxl is pinned <4); recheck on upgrade.
    sheet._get_row = _bounded_row  # type: ignore[attr-defined]
    for row_number, row in enumerate(sheet.values, start=1):
        # Row 1 is usually the header; gap rows that openpyxl yields as empty count too.
        limits.check_row_count(row_number - 1)
        if any(isinstance(value, str) and len(value) > limits.MAX_XLSX_CELL_CHARS for value in row):
            raise _cell_too_long()
        yield row_number, row


def _check_physical_rows(sheet: ReadOnlyWorksheet) -> None:
    """Count every stored row toward MAX_ROWS before openpyxl parses the sheet.

    openpyxl parses a row with a repeated or decreasing number, then drops it, so
    counting the rows it yields would miss it.
    """
    rows = 0

    def start(name: str, _: object) -> None:
        nonlocal rows
        if name == _ROW:
            rows += 1
            limits.check_row_count(rows - 1)  # row 1 is usually the header

    parser = expat.ParserCreate(namespace_separator="}")
    parser.StartElementHandler = start
    # shortcut: openpyxl's private sheet source (openpyxl is pinned <4); recheck on upgrade.
    with sheet._get_source() as source:  # type: ignore[attr-defined]
        parser.ParseFile(source)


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
    return str(value)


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
        message="Only .xlsx workbooks are supported; save .xls or .xlsm files as .xlsx.",
    )


def _workbook_limit(message: str) -> ApiError:
    return ApiError(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        code="import_workbook_limit_exceeded",
        message=message,
    )


def _cell_too_long() -> ApiError:
    return _workbook_limit(f"Cells must have {limits.MAX_XLSX_CELL_CHARS:,} characters or fewer.")
