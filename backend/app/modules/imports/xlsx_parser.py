"""XLSX import parser (#102).

Reads one worksheet of an .xlsx workbook into `ImportRow`s with the same header
aliases and row rules as CSV/TSV (`csv_parser.parse_records`). Takes the raw file
bytes; no card lookup, database or network access.

Safety (openpyxl never reads the uploaded archive itself):
- The central directory's size is checked before `zipfile` indexes it, then the
  entry count. Every part must be stored or deflated (the only methods `zipfile`
  can unpack with a bounded output), must unpack to exactly its declared size and
  must fit the expanded-byte budget. openpyxl gets an uncompressed copy of these
  validated parts.
- No part may declare a DTD, so XML entities can never expand.
- The workbook part is resolved from the parsed manifest the way openpyxl resolves
  it. Only plain .xlsx is accepted: legacy .xls and macro-enabled or template
  workbooks are `import_unsupported_format`. Its sheet count is checked before
  openpyxl initializes any worksheet.
- openpyxl runs read-only with `data_only=True`, `keep_links=False` and
  `keep_vba=False`: formulas are never evaluated (a formula cell gives its cached
  value or nothing), and external links and macros are never loaded.
- Declared sheet dimensions are ignored, so a forged `<dimension>` cannot pad rows.
  Every stored or gap row counts toward MAX_ROWS. Any value past MAX_XLSX_COLUMNS,
  and any cell longer than MAX_XLSX_CELL_CHARS, is fatal.

Several worksheets with data return a `SheetChoice`; the caller picks one by index.
Sheet names are display data only. Fatal errors never include workbook content.
"""

from __future__ import annotations

import io
import zipfile
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from xml.etree import ElementTree
from xml.parsers import expat

from fastapi import status
from openpyxl import load_workbook
from openpyxl.worksheet._read_only import ReadOnlyWorksheet
from openpyxl.xml.constants import ARC_CONTENT_TYPES, ARC_WORKBOOK, XLSM, XLSX, XLTM, XLTX

from app.core.errors import ApiError
from app.modules.imports import limits
from app.modules.imports.csv_parser import parse_records
from app.modules.imports.domain import ImportKind, ParseResult

_XLS_SIGNATURE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"  # OLE2 compound file (legacy .xls)
# openpyxl prefers these workbook types over plain .xlsx (`reader.excel._find_workbook_part`).
_OTHER_WORKBOOK_TYPES = {XLTM, XLTX, XLSM}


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
        budget = limits.MAX_XLSX_EXPANDED_BYTES
        for entry in entries:
            if entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise _invalid_file()
            if entry.file_size > budget:
                raise _too_large()
            budget -= entry.file_size
            with archive.open(entry) as part:
                # A sized read inflates in small bounded steps; a whole read can inflate
                # up to 2 GiB in one step before trimming to the declared size.
                content = part.read(entry.file_size)
            if len(content) != entry.file_size:
                raise _invalid_file()
            _reject_dtd(content)
            repacked.writestr(entry.filename, content)
    package.seek(0)
    return package


class _PrologEnd(Exception):
    """The root element started, so no DTD can follow."""


def _reject_dtd(part: bytes) -> None:
    """Workbook parts never declare a DTD; refusing one rules out entity expansion."""

    def doctype(*_: object) -> None:
        raise _invalid_file()

    def root(*_: object) -> None:
        raise _PrologEnd

    parser = expat.ParserCreate()
    parser.StartDoctypeDeclHandler = doctype
    parser.StartElementHandler = root
    try:
        parser.Parse(part, True)
    except _PrologEnd, expat.ExpatError:
        # A non-XML part (media) fails before any DTD, and fails the same way in openpyxl.
        pass


def _check_workbook(package: io.BytesIO) -> None:
    with zipfile.ZipFile(package) as archive:
        workbook = ElementTree.fromstring(archive.read(_workbook_part(archive)))
    if sum(_local_name(element) == "sheet" for element in workbook.iter()) > limits.MAX_XLSX_SHEETS:
        raise _workbook_limit(f"Workbook must have {limits.MAX_XLSX_SHEETS} worksheets or fewer.")


def _workbook_part(archive: zipfile.ZipFile) -> str:
    """The part openpyxl will load as the workbook; it must be plain .xlsx."""
    children = list(ElementTree.fromstring(archive.read(ARC_CONTENT_TYPES)))
    overrides = [child for child in children if _local_name(child) == "Override"]
    defaults = {child.get("ContentType") for child in children if _local_name(child) == "Default"}
    if any(child.get("ContentType") in _OTHER_WORKBOOK_TYPES for child in overrides):
        raise _unsupported_format()
    part = next(
        (child.get("PartName") for child in overrides if child.get("ContentType") == XLSX), None
    )
    if part is None and defaults & (_OTHER_WORKBOOK_TYPES | {XLSX}) == {XLSX}:
        part = "/" + ARC_WORKBOOK
    if not part:
        raise _unsupported_format()
    return part.removeprefix("/")


def _local_name(element: ElementTree.Element) -> str:
    return element.tag.rpartition("}")[2]


def _parse_workbook(
    sheets: Sequence[ReadOnlyWorksheet], *, kind: ImportKind, sheet_index: int | None
) -> ParseResult | SheetChoice:
    with_data = [
        index
        for index, sheet in enumerate(sheets)
        if any(any(_cell_text(value).strip() for value in row) for _, row in _rows(sheet))
    ]
    if not with_data:
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="import_empty_workbook",
            message="Workbook has no worksheet with data.",
        )
    if sheet_index is None:
        if len(with_data) > 1:
            return SheetChoice(
                sheets=tuple(
                    (index, sheets[index].title[: limits.MAX_FIELD_CHARS]) for index in with_data
                )
            )
        sheet_index = with_data[0]
    if not 0 <= sheet_index < len(sheets):
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="import_invalid_sheet",
            message="Selected worksheet does not exist.",
        )
    return parse_records(
        (
            (row_number, [_cell_text(value) for value in row])
            for row_number, row in _rows(sheets[sheet_index])
        ),
        kind=kind,
        separator="\t",
    )


def _rows(sheet: ReadOnlyWorksheet) -> Iterator[tuple[int, Sequence[object]]]:
    sheet.reset_dimensions()
    for row_number, row in enumerate(sheet.values, start=1):
        # Row 1 is usually the header; gap rows that openpyxl pads in count too.
        limits.check_row_count(row_number - 1)
        # 0 and False are values too. openpyxl pads a row out to its last cell, even a
        # formatting-only one, so count() keeps this check cheap.
        beyond = row[limits.MAX_XLSX_COLUMNS :]
        if beyond.count(None) != len(beyond):
            raise _workbook_limit(
                f"Worksheets must have {limits.MAX_XLSX_COLUMNS} columns or fewer."
            )
        row = row[: limits.MAX_XLSX_COLUMNS]
        if any(isinstance(value, str) and len(value) > limits.MAX_XLSX_CELL_CHARS for value in row):
            raise _workbook_limit(
                f"Cells must have {limits.MAX_XLSX_CELL_CHARS:,} characters or fewer."
            )
        yield row_number, row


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
