"""XLSX import parser (#102).

Reads one worksheet of an .xlsx workbook into `ImportRow`s with the same header
aliases and row rules as CSV/TSV (`csv_parser.parse_records`). Takes the raw file
bytes; no card lookup, database or network access.

Safety:
- Before openpyxl opens the file, the ZIP's byte size, entry count and declared
  expanded size are checked. `zipfile` never expands an entry past its declared
  size, so the declared total bounds decompression.
- Only plain .xlsx is accepted. Legacy .xls and macro-enabled or template
  workbooks are `import_unsupported_format`.
- openpyxl runs read-only with `data_only=True`, `keep_links=False` and
  `keep_vba=False`: formulas are never evaluated (a formula cell gives its cached
  value or nothing), and external links and macros are never loaded. Its XML parser
  is the standard library's expat, which rejects entity-expansion bombs.
- Declared sheet dimensions are ignored, so a forged `<dimension>` cannot pad rows.
  Every stored or gap row counts toward MAX_ROWS, and any value past
  MAX_XLSX_COLUMNS is fatal.

Several worksheets with data return a `SheetChoice`; the caller picks one by index.
Sheet names are display data only. Fatal errors never include workbook content.
"""

from __future__ import annotations

import io
import zipfile
from collections.abc import Iterator, Sequence
from dataclasses import dataclass

from fastapi import status
from openpyxl import load_workbook
from openpyxl.worksheet._read_only import ReadOnlyWorksheet

from app.core.errors import ApiError
from app.modules.imports import limits
from app.modules.imports.csv_parser import parse_records
from app.modules.imports.domain import ImportKind, ParseResult

_XLS_SIGNATURE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"  # OLE2 compound file (legacy .xls)
_XLSX_MAIN_CONTENT_TYPE = (
    b"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
)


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
        _check_package(data)
        workbook = load_workbook(
            io.BytesIO(data), read_only=True, data_only=True, keep_links=False, keep_vba=False
        )
        try:
            return _parse_workbook(workbook.worksheets, kind=kind, sheet_index=sheet_index)
        finally:
            workbook.close()
    except ApiError:
        raise
    except Exception:
        # zipfile, expat and openpyxl raise many exception types for a malformed workbook.
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="import_invalid_file",
            message="File is not a readable .xlsx workbook.",
        ) from None


def _check_package(data: bytes) -> None:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        expanded = sum(entry.file_size for entry in entries)
        if len(entries) > limits.MAX_XLSX_ENTRIES or expanded > limits.MAX_XLSX_EXPANDED_BYTES:
            raise ApiError(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                code="import_too_large",
                message="Workbook has too many parts or is too large when expanded.",
            )
        if _XLSX_MAIN_CONTENT_TYPE not in archive.read("[Content_Types].xml"):
            raise _unsupported_format()


def _parse_workbook(
    sheets: Sequence[ReadOnlyWorksheet], *, kind: ImportKind, sheet_index: int | None
) -> ParseResult | SheetChoice:
    if len(sheets) > limits.MAX_XLSX_SHEETS:
        raise _workbook_limit(f"Workbook must have {limits.MAX_XLSX_SHEETS} worksheets or fewer.")
    if sheet_index is None:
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


def _rows(sheet: ReadOnlyWorksheet) -> Iterator[tuple[int, tuple[object, ...]]]:
    sheet.reset_dimensions()
    for row_number, row in enumerate(sheet.values, start=1):
        # Row 1 is usually the header; gap rows that openpyxl pads in count too.
        limits.check_row_count(row_number - 1)
        if any(row[limits.MAX_XLSX_COLUMNS :]):
            raise _workbook_limit(
                f"Worksheets must have {limits.MAX_XLSX_COLUMNS} columns or fewer."
            )
        yield row_number, row


def _cell_text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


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
