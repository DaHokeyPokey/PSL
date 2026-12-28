"""Card file exports (#274, AID-490, AID-492): the writers next to the import readers.

The owner's Profile Vault, a profile deck, a Season Pool or a season deck becomes one
file. Nothing here reads the database: the export routes pass the rows they read through
the vault and deck services.

- PSL CSV and Excel: the columns the CSV import reads (`csv_parser._FIELD_ALIASES`), so a
  PSL export re-imports through the import preview; decks add a Section column. A quantity
  over the import's row limit (`limits.MAX_ROW_QUANTITY`) takes several rows, which the
  import sums (#816). No copy is dropped: a file past `limits.MAX_ROWS` is still written,
  and the import refuses it whole.
- Moxfield and Archidekt: for a collection, a CSV in the layout the CSV import reads
  (Moxfield's own collection export header; Archidekt's plain columns); for a deck, the
  deck text `text_parser` reads (`1 Name (SET) 123`, `1x Name (set) 123`). Not checked
  against the live sites (AID-492).

PSL decks have no sideboard, so every deck card is written as a main deck card.
CSV cells that start like a spreadsheet formula get a leading `'`; Excel cells are always
stored as text. Filenames are built from `[a-z0-9-]` only.
"""

from __future__ import annotations

import csv
import io
import re
import unicodedata
import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from enum import StrEnum

from openpyxl import Workbook

from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.decks.profile_decks import ProfileDeckCardGroupResult
from app.modules.imports import limits


class ExportFormat(StrEnum):
    CSV = "csv"
    XLSX = "xlsx"
    MOXFIELD = "moxfield"
    ARCHIDEKT = "archidekt"


@dataclass(frozen=True, slots=True)
class ExportRow:
    quantity: int
    name: str
    set_code: str
    set_name: str
    collector_number: str
    scryfall_id: uuid.UUID
    # A Season Pool or Vault row's finish (#577); decks keep none.
    finish: CardFinish | None = None

    @classmethod
    def of(
        cls,
        card: CardPrinting,
        set_record: ScryfallSet,
        quantity: int,
        finish: CardFinish | None = None,
    ) -> ExportRow:
        return cls(
            quantity=quantity,
            name=card.name,
            set_code=set_record.code,
            set_name=set_record.name,
            collector_number=card.collector_number,
            scryfall_id=card.scryfall_id,
            finish=finish,
        )


@dataclass(frozen=True, slots=True)
class ExportFile:
    filename: str
    media_type: str
    content: bytes
    # Data rows (deck text: lines) in the file, without its header.
    row_count: int


def deck_rows(groups: Iterable[ProfileDeckCardGroupResult]) -> list[ExportRow]:
    """A deck's cards, one row per printing: decks store one row per copy."""
    counts: dict[uuid.UUID, int] = {}
    printings: dict[uuid.UUID, tuple[CardPrinting, ScryfallSet]] = {}
    for group in groups:
        for selected in group.selected_cards:
            counts[selected.card.id] = counts.get(selected.card.id, 0) + 1
            printings[selected.card.id] = (selected.card, selected.set_record)
    return [ExportRow.of(*printings[card_id], quantity) for card_id, quantity in counts.items()]


_CSV_TYPE = "text/csv; charset=utf-8"
_XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_TEXT_TYPE = "text/plain; charset=utf-8"
_PSL_HEADER = (
    "Quantity",
    "Name",
    "Set code",
    "Set name",
    "Collector number",
    "Finish",
    "Scryfall ID",
)
_MOXFIELD_HEADER = (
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
)
_ARCHIDEKT_HEADER = ("Quantity", "Name", "Finish", "Set code", "Collector number", "Scryfall ID")
_ARCHIDEKT_FINISHES = {
    CardFinish.NONFOIL: "Normal",
    CardFinish.FOIL: "Foil",
    CardFinish.ETCHED: "Etched",
}
# Spreadsheets run a cell that starts with one of these as a formula (OWASP CSV injection).
_FORMULA_STARTS = ("=", "+", "-", "@", "\t", "\r")
_MAX_STEM_CHARS = 80


def build_export(
    rows: Sequence[ExportRow], *, export_format: ExportFormat, title: str, deck: bool
) -> ExportFile:
    """Write `rows` as one file named after `title`; `deck` picks the deck layouts."""
    stem = _filename_stem(title)
    if export_format is ExportFormat.XLSX:
        records = _psl_records(rows, deck=deck)
        return ExportFile(f"{stem}.xlsx", _XLSX_TYPE, _xlsx(records), len(records) - 1)
    if export_format is ExportFormat.CSV:
        records = _psl_records(rows, deck=deck)
        # A BOM so Excel reads the CSV as UTF-8; the import strips it.
        content = _csv(records).encode("utf-8-sig")
        return ExportFile(f"{stem}.csv", _CSV_TYPE, content, len(records) - 1)
    site = export_format.value
    if deck:
        lines = [
            _moxfield_line(row) if export_format is ExportFormat.MOXFIELD else _archidekt_line(row)
            for row in rows
        ]
        content = "".join(lines).encode("utf-8")
        return ExportFile(f"{stem}-{site}.txt", _TEXT_TYPE, content, len(lines))
    if export_format is ExportFormat.MOXFIELD:
        records = _moxfield_records(rows)
        # Moxfield quotes every field in its own export.
        text = _csv(records, quote_all=True)
    else:
        records = _archidekt_records(rows)
        text = _csv(records)
    return ExportFile(f"{stem}-{site}.csv", _CSV_TYPE, text.encode("utf-8"), len(records) - 1)


def _filename_stem(title: str) -> str:
    ascii_title = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii")
    stem = re.sub(r"[^a-z0-9]+", "-", ascii_title.casefold()).strip("-")
    return stem[:_MAX_STEM_CHARS].rstrip("-") or "export"


def _psl_records(rows: Sequence[ExportRow], *, deck: bool) -> list[list[str | int]]:
    header: list[str | int] = [*_PSL_HEADER, "Section"] if deck else [*_PSL_HEADER]
    records = [header]
    for row in rows:
        for written in range(0, row.quantity, limits.MAX_ROW_QUANTITY):
            record: list[str | int] = [
                min(row.quantity - written, limits.MAX_ROW_QUANTITY),
                row.name,
                row.set_code,
                row.set_name,
                row.collector_number,
                row.finish.value if row.finish else "",
                str(row.scryfall_id),
            ]
            # The label `section_from_label` reads as the main deck.
            records.append([*record, "Mainboard"] if deck else record)
    return records


def _moxfield_records(rows: Sequence[ExportRow]) -> list[list[str | int]]:
    records: list[list[str | int]] = [list(_MOXFIELD_HEADER)]
    for row in rows:
        foil = row.finish.value if row.finish and row.finish is not CardFinish.NONFOIL else ""
        # PSL keeps no condition or language: Moxfield's defaults.
        records.append(
            [
                row.quantity,
                0,
                row.name,
                row.set_code,
                "Near Mint",
                "English",
                foil,
                "",
                "",
                row.collector_number,
                "False",
                "False",
                "",
            ]
        )
    return records


def _archidekt_records(rows: Sequence[ExportRow]) -> list[list[str | int]]:
    records: list[list[str | int]] = [list(_ARCHIDEKT_HEADER)]
    for row in rows:
        records.append(
            [
                row.quantity,
                row.name,
                _ARCHIDEKT_FINISHES[row.finish] if row.finish else "",
                row.set_code,
                row.collector_number,
                str(row.scryfall_id),
            ]
        )
    return records


# Deck cards keep no finish, so no `*F*` foil marker.
def _moxfield_line(row: ExportRow) -> str:
    return f"{row.quantity} {row.name} ({row.set_code.upper()}) {row.collector_number}\n"


def _archidekt_line(row: ExportRow) -> str:
    return f"{row.quantity}x {row.name} ({row.set_code.lower()}) {row.collector_number}\n"


def _csv(records: list[list[str | int]], *, quote_all: bool = False) -> str:
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, quoting=csv.QUOTE_ALL if quote_all else csv.QUOTE_MINIMAL)
    for record in records:
        writer.writerow(
            [_text_cell(value) if isinstance(value, str) else value for value in record]
        )
    return buffer.getvalue()


def _text_cell(value: str) -> str:
    # A leading ' makes a spreadsheet show the cell as text instead of running it.
    return f"'{value}" if value.startswith(_FORMULA_STARTS) else value


def _xlsx(records: list[list[str | int]]) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    assert sheet is not None  # a new workbook always has one worksheet
    sheet.title = "Cards"
    for record in records:
        sheet.append([value if value != "" else None for value in record])
    for row in sheet.iter_rows():
        for cell in row:
            if isinstance(cell.value, str):
                # openpyxl reads a leading "=" as a formula; a string cell is never run.
                cell.data_type = "s"
                cell.quotePrefix = cell.value.startswith(_FORMULA_STARTS)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()
