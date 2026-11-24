"""CSV and TSV import parser (#101).

Maps a header row of common column names onto `ImportRow`s with the standard
library `csv` module. Takes already-decoded text like the text parser; byte
decoding belongs to format dispatch (#103). CSV is always comma-delimited, with
no delimiter sniffing, so a file always parses the same way; TSV passes
`delimiter="\\t"`.

The first non-blank row is the header. It needs a Quantity column and a Name or
Scryfall ID column, with at most one column per field; otherwise the import fails
with `import_invalid_header`. Malformed quoting is fatal too (`import_invalid_file`).
Problems in one row are row issues. Unknown columns are ignored. Fatal messages
never include source content.
"""

from __future__ import annotations

import csv
import io
import re
from collections.abc import Callable, Iterable, Iterator

from fastapi import status

from app.core.errors import ApiError
from app.modules.imports import limits
from app.modules.imports.domain import (
    ImportKind,
    ImportRow,
    ParseResult,
    RowIssue,
    SourceSection,
    normalize_row,
    section_from_label,
)

_FIELD_ALIASES = {
    "card_name": ("name", "card name", "card"),
    "quantity": ("quantity", "qty", "count"),
    "set_code": ("set", "set code", "edition"),
    "collector_number": ("collector number", "collector #", "card number"),
    "scryfall_id": ("scryfall id", "scryfallid", "scryfall uuid"),
    "finish_hint": ("finish", "foil"),
    "section": ("section", "board", "category"),
}
_FIELD_BY_HEADER = {alias: field for field, aliases in _FIELD_ALIASES.items() for alias in aliases}
# The digit bound keeps int() cheap; 20 digits is far above MAX_ROW_QUANTITY.
_QUANTITY = re.compile(r"[+-]?[0-9]{1,20}")


class CellError(str):
    """A spreadsheet cell's cached error, such as `#N/A`: a value, but never a card name."""


def parse_csv(text: str, *, kind: ImportKind, delimiter: str = ",") -> ParseResult:
    reader = csv.reader(
        io.StringIO(text.removeprefix("\N{ZERO WIDTH NO-BREAK SPACE}"), newline=""),
        delimiter=delimiter,
        strict=True,
    )

    def numbered() -> Iterator[tuple[int, list[str]]]:
        previous_end = 0
        for record in reader:
            # A quoted field can span lines: report the line the row starts on.
            start, previous_end = previous_end + 1, reader.line_num
            yield start, record

    try:
        return parse_records(numbered(), kind=kind, separator=delimiter)
    except csv.Error:
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="import_invalid_file",
            message=f"File is not valid CSV or TSV near line {reader.line_num}.",
        ) from None


def parse_records(
    records: Iterable[tuple[int, list[str]]],
    *,
    kind: ImportKind,
    separator: str,
    has_text: Callable[[str], bool] = lambda value: bool(value.strip()),
) -> ParseResult:
    """Map `(line_number, fields)` records, header first, onto rows. Shared with XLSX (#102).

    `has_text` tells whether a value is not blank; XLSX passes one that never rescans a
    shared string.
    """
    default_section = (
        SourceSection.MAINBOARD if kind is ImportKind.DECK else SourceSection.COLLECTION
    )
    columns: dict[str, int] | None = None
    rows: list[ImportRow] = []
    issues: list[RowIssue] = []
    for line_number, record in records:
        if not any(has_text(value) for value in record):
            continue
        if columns is None:
            columns = _header_columns(record)
            continue
        values = {
            field: record[index] if index < len(record) else "" for field, index in columns.items()
        }
        result = _card_row(
            line_number=line_number,
            source_text=_source_text(record, separator),
            values=values,
            default_section=default_section,
        )
        if isinstance(result, ImportRow):
            rows.append(result)
        else:
            issues.append(result)
        limits.check_row_count(len(rows) + len(issues))
    return ParseResult(kind=kind, rows=tuple(rows), issues=tuple(issues))


def _source_text(record: Iterable[str], separator: str) -> str:
    """Fields re-joined for troubleshooting, without the original quoting.

    Builds only the stored prefix: a row can have many fields, or repeat one long
    XLSX shared string.
    """
    remaining = limits.MAX_DIAGNOSTIC_CHARS
    pieces: list[str] = []
    for index, value in enumerate(record):
        piece = ((separator if index else "") + value[:remaining])[:remaining]
        pieces.append(piece)
        remaining -= len(piece)
        if remaining <= 0:
            break
    return "".join(pieces)


def _header_columns(record: list[str]) -> dict[str, int]:
    columns: dict[str, int] = {}
    for index, header in enumerate(record):
        field = _FIELD_BY_HEADER.get(header.strip().casefold())
        if field is None:
            continue
        if field in columns:
            raise _header_error("Header has more than one column for the same field.")
        columns[field] = index
    if "quantity" not in columns or columns.keys().isdisjoint({"card_name", "scryfall_id"}):
        raise _header_error("Header needs a Quantity column and a Name or Scryfall ID column.")
    return columns


def _header_error(message: str) -> ApiError:
    return ApiError(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        code="import_invalid_header",
        message=message,
    )


def _card_row(
    *,
    line_number: int,
    source_text: str,
    values: dict[str, str],
    default_section: SourceSection,
) -> ImportRow | RowIssue:
    quantity = values["quantity"].strip()
    if not _QUANTITY.fullmatch(quantity):
        return RowIssue(
            line_number=line_number,
            code="import_invalid_quantity",
            message="Quantity must be a whole number.",
        )
    label = values.get("section", "").strip()
    section = (section_from_label(label) or SourceSection.UNKNOWN) if label else default_section
    card_name = values.get("card_name")
    return normalize_row(
        line_number=line_number,
        source_text=source_text,
        quantity=int(quantity),
        card_name=None if isinstance(card_name, CellError) else card_name,
        section=section,
        set_code=values.get("set_code"),
        collector_number=values.get("collector_number"),
        scryfall_id=values.get("scryfall_id"),
        finish_hint=values.get("finish_hint"),
        source_metadata={"section": label} if section is SourceSection.UNKNOWN else None,
    )
