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
- Before openpyxl opens the copy, the parts it reads whole are checked. The workbook
  is found through the package relationship and the shared-string table through the
  workbook's, never through an external target; a part's type is its own manifest
  Override, else its extension's Default. openpyxl finds parts by Override only, so it
  reads a rewritten manifest with one workbook Override and no shared-string table. A plain-workbook Override must
  name that workbook, and manifest entries may hold no child elements (openpyxl would
  read them as attributes). The manifest and workbook part have a small byte budget.
  Only plain .xlsx is accepted: legacy .xls, macro-enabled or template workbooks and
  Strict Open XML workbooks (by package relationship or workbook namespace) are
  `import_unsupported_format`. The stylesheet must be
  the only one openpyxl reads, `xl/styles.xml`, or there must be none.
  The workbook's one sheet list may hold only `<sheet>` entries, at most
  MAX_XLSX_SHEETS. The shared-string table is streamed with count and
  total-character caps: its items must be the table's own children, and their text
  may only come from `<t>` elements. The parser then builds the table itself,
  decoding each item and capping its decoded length; a negative index is invalid.
- Every declared sheet must load: openpyxl skips a sheet whose part it can't find,
  which would shift every later index.
- openpyxl runs read-only with `data_only=True`, `keep_links=False` and
  `keep_vba=False`: formulas are never evaluated (a formula cell gives its cached
  value or nothing), and external links and macros are never loaded.
- Declared sheet dimensions are ignored, so a forged `<dimension>` cannot pad rows.
  Rows are built from the stored cells, never padded past MAX_XLSX_COLUMNS. Every
  row up to the imported sheet's last stored row counts toward MAX_ROWS. Any value
  past MAX_XLSX_COLUMNS, and any cell longer than MAX_XLSX_CELL_CHARS, is fatal.
  Each text element decodes Excel's `_xHHHH_` escapes on its own, before formatting
  runs are joined, the same way for discovery, headers and rows. A cached formula
  error, or a date serial openpyxl can't convert, is a `CellError`: a value that
  keeps its row and counts toward the column cap, but never names a card.
  Such a date cell is typed `#VALUE!` before openpyxl reads it, so openpyxl never
  reaches its warning naming the cell and its serial.

A sheet has data when it stores a non-blank value; formatting alone never counts.
A shared string's blankness is found once, however many cells use it.
Several worksheets with data return a `SheetChoice`; the caller picks one by index.
A parsed workbook's `ParseResult` lists every worksheet and the index it read.
Finding the sheets with data applies no import limits, so one sheet never affects
another; the limits apply to the sheet being imported. An explicit selection reads
other sheets only while it is blank. Sheet names are display data only. Fatal
errors never include workbook content.
"""

from __future__ import annotations

import io
import posixpath
import re
import string
import zipfile
import zlib
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, replace
from typing import IO, Any
from xml.etree import ElementTree
from xml.parsers import expat

from fastapi import status
from openpyxl import load_workbook
from openpyxl.cell.text import Text
from openpyxl.packaging.relationship import RelationshipList, get_dependents, get_rels_path
from openpyxl.utils.datetime import from_excel
from openpyxl.worksheet._read_only import ReadOnlyWorksheet
from openpyxl.worksheet._reader import WorkSheetParser
from openpyxl.xml.constants import (
    ARC_CONTENT_TYPES,
    ARC_ROOT_RELS,
    ARC_STYLE,
    CONTYPES_NS,
    REL_NS,
    SHARED_STRINGS,
    SHEET_MAIN_NS,
    XLSM,
    XLSX,
    XLTM,
    XLTX,
)

from app.core.errors import ApiError
from app.modules.imports import limits
from app.modules.imports.csv_parser import CellError, parse_records
from app.modules.imports.domain import ImportKind, ParseResult

_XLS_SIGNATURE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"  # OLE2 compound file (legacy .xls)
# openpyxl prefers these workbook types over plain .xlsx (`reader.excel._find_workbook_part`).
_OTHER_WORKBOOK_TYPES = {XLTM, XLTX, XLSM}
# A Strict Open XML package names its workbook with this relationship type.
_STRICT_DOCUMENT = "http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument"
# Worksheet rows and cells as expat names them (`namespace_separator="}"`).
_ROW = f"{SHEET_MAIN_NS}}}row"
_ROW_EXTENSIONS = f"{SHEET_MAIN_NS}}}extLst"
_STRING_ITEM = f"{SHEET_MAIN_NS}}}si"
_WORKBOOK = f"{{{SHEET_MAIN_NS}}}workbook"
_INLINE_STRING = f"{{{SHEET_MAIN_NS}}}is"
_VALUE = f"{{{SHEET_MAIN_NS}}}v"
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
        package, manifest, last_rows = _unpacked(data)
        sheet_count, strings = _check_workbook(package, manifest)
        workbook = load_workbook(
            package, read_only=True, data_only=True, keep_links=False, keep_vba=False
        )
        try:
            # openpyxl skips a sheet it can't find, which would shift every later index.
            if len(workbook.worksheets) + len(workbook.chartsheets) != sheet_count:
                raise _invalid_file()
            return _parse_workbook(
                workbook.worksheets, last_rows, strings, kind=kind, sheet_index=sheet_index
            )
        finally:
            workbook.close()
    except ApiError:
        raise
    except Exception:
        # zipfile, expat and openpyxl raise many exception types for a malformed workbook.
        raise _invalid_file() from None


def _unpacked(data: bytes) -> tuple[io.BytesIO, bytes | None, _LastRows]:
    """Unpack every part within the limits and repack them uncompressed for openpyxl.

    The manifest is held back for `_check_workbook`, which writes the one openpyxl
    reads. Also returns each part's last row number, taken before openpyxl reads a row.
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
        manifest: bytes | None = None
        last_rows: _LastRows = {}
        for entry in entries:
            if entry.file_size > budget:
                raise _too_large()
            budget -= entry.file_size
            # Opening runs CPython's header checks: the local name, and no overlapping range.
            archive.open(entry).close()
            content = _member(data, entry)
            elements, last_rows[entry.filename] = _check_part(content, elements)
            if entry.filename == ARC_CONTENT_TYPES:
                manifest = content
            else:
                repacked.writestr(entry.filename, content)
    package.seek(0)
    return package, manifest, last_rows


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


def _check_workbook(package: io.BytesIO, manifest: bytes | None) -> tuple[int, _StringTable]:
    """Check the parts openpyxl reads whole, then add the manifest it will read.

    The workbook is found through the package relationship and the shared-string table
    through the workbook's; a part's type is its own Override, else its extension's
    Default. openpyxl finds them by Override only, so its manifest names the workbook
    and no shared-string table: sheets read ours. Returns the declared sheet count and
    the shared strings.
    """
    if manifest is None:
        raise _invalid_file()
    if len(manifest) > limits.MAX_XLSX_METADATA_BYTES:
        raise _too_large()
    types = ElementTree.fromstring(manifest)
    # openpyxl lets a child element override an entry's attribute; valid entries have none.
    if any(len(child) for child in types):
        raise _invalid_file()
    overrides = [child for child in types if _local_name(child) == "Override"]
    if any(child.get("ContentType") in _OTHER_WORKBOOK_TYPES for child in overrides):
        raise _unsupported_format()  # openpyxl prefers these to a plain workbook
    by_part = {
        child.get("PartName", "").translate(_ASCII_FOLD): child.get("ContentType")
        for child in overrides
    }
    by_extension = {
        child.get("Extension", "").translate(_ASCII_FOLD): child.get("ContentType")
        for child in types
        if _local_name(child) == "Default"
    }

    def content_type(part: str) -> str | None:
        extension = posixpath.splitext(part)[1][1:].translate(_ASCII_FOLD)
        return by_part.get(f"/{part}".translate(_ASCII_FOLD), by_extension.get(extension))

    with zipfile.ZipFile(package) as archive:
        package_relationships = get_dependents(archive, ARC_ROOT_RELS)
        workbook_part = _related(package_relationships, "officeDocument")
        if workbook_part is None and any(
            relationship.Type == _STRICT_DOCUMENT for relationship in package_relationships
        ):
            raise _unsupported_format()
        # openpyxl opens the first plain-workbook Override as the workbook.
        if workbook_part is None or any(
            child.get("ContentType") == XLSX and child.get("PartName") != f"/{workbook_part}"
            for child in overrides
        ):
            raise _invalid_file()
        if content_type(workbook_part) != XLSX:
            raise _unsupported_format()
        workbook = _metadata(archive, workbook_part)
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
        rels_path = get_rels_path(workbook_part)  # type: ignore[no-untyped-call]
        relationships = get_dependents(archive, rels_path)
        # openpyxl reads only xl/styles.xml, whatever the workbook declares.
        stylesheet = ARC_STYLE if ARC_STYLE in archive.namelist() else None
        if _related(relationships, "styles") != stylesheet:
            raise _invalid_file()
        strings = _StringTable((), {})
        strings_part = _related(relationships, "sharedStrings")
        if strings_part is not None:
            if content_type(strings_part) != SHARED_STRINGS:
                raise _invalid_file()
            with archive.open(strings_part) as table:
                _check_shared_strings(table)
            with archive.open(strings_part) as table:
                strings = _string_table(table)
    for child in overrides:
        # openpyxl gets one workbook Override, added below, and no shared-string table.
        if child.get("ContentType") in (XLSX, SHARED_STRINGS):
            types.remove(child)
    ElementTree.SubElement(
        types, f"{{{CONTYPES_NS}}}Override", PartName=f"/{workbook_part}", ContentType=XLSX
    )
    with zipfile.ZipFile(package, "a") as archive:
        archive.writestr(ARC_CONTENT_TYPES, ElementTree.tostring(types))
    return len(sheet_lists[0]), strings


def _related(relationships: RelationshipList, kind: str) -> str | None:
    """The one package part a relationship of this kind points at, if any."""
    found = list(relationships.find(f"{REL_NS}/{kind}"))
    # An external target is a URI, not a part, even when it looks like a part name.
    if len(found) > 1 or any(relationship.TargetMode == "External" for relationship in found):
        raise _invalid_file()
    return found[0].target if found else None


def _metadata(archive: zipfile.ZipFile, name: str) -> ElementTree.Element:
    """The workbook part; openpyxl also parses it into a full tree."""
    if archive.getinfo(name).file_size > limits.MAX_XLSX_METADATA_BYTES:
        raise _too_large()
    return ElementTree.fromstring(archive.read(name))


def _check_shared_strings(table: IO[bytes]) -> None:
    """Stream the table before `_string_table` builds it.

    openpyxl reads an `si` element at any depth as an item, so items must be the table's
    own children. Each item's decoded length is checked as the table is built.
    """
    count = total = in_text = depth = 0

    def start(name: str, attributes: dict[str, str]) -> None:
        nonlocal count, in_text, depth
        depth += 1
        if "t" in attributes:
            raise _invalid_file()  # openpyxl reads a `t` attribute as text; Excel never writes one
        if name == _STRING_ITEM:
            if depth != 2:
                raise _invalid_file()  # an item inside another element
            count += 1
            if count > limits.MAX_XLSX_SHARED_STRINGS:
                raise _workbook_limit(
                    f"Workbooks must have {limits.MAX_XLSX_SHARED_STRINGS:,} different text values "
                    "or fewer."
                )
        elif name.rpartition("}")[2] == "t":
            in_text += 1

    def end(name: str) -> None:
        nonlocal in_text, depth
        depth -= 1
        if name.rpartition("}")[2] == "t":
            in_text -= 1

    def text(data: str) -> None:
        nonlocal total
        if not in_text:
            return
        total += len(data)
        if total > limits.MAX_XLSX_SHARED_STRING_CHARS:
            raise _workbook_limit(
                f"A workbook's text must have {limits.MAX_XLSX_SHARED_STRING_CHARS:,} characters "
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
    # Whether each entry has text, found once: one long entry can fill many cells.
    filled: dict[str, bool]

    def __getitem__(self, index: int) -> str:
        if index < 0:
            raise IndexError(index)
        return self.strings[index]

    def has_text(self, value: str) -> bool:
        """Whether a cell value is not blank; a shared string is never scanned again.

        Equal entries are one object, so finding one in `filled` is its cached hash and
        an identity check.
        """
        filled = self.filled.get(value)
        return bool(value.strip()) if filled is None else filled


def _string_table(table: IO[bytes]) -> _StringTable:
    """The shared strings, each decoded once (`_text`); `_check_shared_strings` ran first."""
    strings = []
    distinct: dict[str, str] = {}
    for _, element in ElementTree.iterparse(table):
        if element.tag == f"{{{_STRING_ITEM}":  # ElementTree spells expat's `ns}si` as `{ns}si`
            text = _text(element)
            if len(text) > limits.MAX_XLSX_CELL_CHARS:
                raise _cell_too_long()
            strings.append(distinct.setdefault(text, text))  # equal entries share one object
            element.clear()
    return _StringTable(tuple(strings), {text: bool(text.strip()) for text in distinct})


def _text(element: ElementTree.Element) -> str:
    """openpyxl's `Text.content`, with each text element decoded before runs are joined.

    Excel escapes within one `<t>`; runs can split an escape-like literal such as
    `Opt_x00` + `0D_`, which must stay text.
    """
    text = Text.from_tree(element)  # type: ignore[arg-type]  # stubs expect lxml's tree type
    if text is None:
        raise _invalid_file()
    pieces = [text.plain, *(run.t for run in text.formatted)]
    return "".join(_ESCAPES.sub(_unescaped, piece) for piece in pieces if piece is not None)


class _SheetParser(WorkSheetParser):
    """openpyxl's row parser, with cell text decoded by `_text` and errors kept as `CellError`.

    openpyxl types a cached formula error such as `#N/A` (`t="e"`), and a date serial
    it can't convert (`#VALUE!`), as an error: a value, but never a card name.
    """

    def parse_cell(self, element: ElementTree.Element) -> dict[str, Any]:
        inline = element.find(_INLINE_STRING) if element.get("t") == "inlineStr" else None
        if inline is not None:
            element.remove(inline)  # `_text` parses it; openpyxl would parse it too
        elif (serial := self._unconvertible_date(element)) is not None:
            # openpyxl's own result, without its warning naming the cell and serial.
            element.set("t", "e")
            serial.text = "#VALUE!"
        cell: dict[str, Any] = super().parse_cell(element)
        if inline is not None:
            cell["value"] = _text(inline)
        elif cell["data_type"] == "e" and cell["value"] is not None:
            cell["value"] = CellError(cell["value"])
        elif element.get("t") == "str" and isinstance(cell["value"], str):
            cell["value"] = _ESCAPES.sub(_unescaped, cell["value"])
        return cell

    def _unconvertible_date(self, element: ElementTree.Element) -> ElementTree.Element | None:
        """The `<v>` of a date cell whose serial openpyxl can't convert, else None.

        The checks openpyxl's `parse_cell` makes before it warns (openpyxl is pinned <4;
        `data_only` is always on): a numeric cell with a value and a date style, whose
        serial `from_excel` rejects. A missing style is 0; an empty one is never a date.
        """
        value = element.find(_VALUE)
        style = element.get("s", "0")
        if element.get("t", "n") != "n" or value is None or not value.text or not style:
            return None
        style_id = int(style)
        if style_id not in self.date_formats:
            return None
        text = value.text
        # openpyxl's private `_cast_number`, outside the `try` as there.
        number = float(text) if "." in text or "E" in text or "e" in text else int(text)
        try:
            from_excel(number, self.epoch, timedelta=style_id in self.timedelta_formats)
        except OverflowError, ValueError:
            return value
        return None


def _local_name(element: ElementTree.Element) -> str:
    return element.tag.rpartition("}")[2]


def _parse_workbook(
    sheets: Sequence[ReadOnlyWorksheet],
    last_rows: _LastRows,
    strings: _StringTable,
    *,
    kind: ImportKind,
    sheet_index: int | None,
) -> ParseResult | SheetChoice:
    if sheet_index is None:
        with_data = [
            index for index, sheet in enumerate(sheets) if _has_data(sheet, last_rows, strings)
        ]
        if not with_data:
            raise _empty_workbook()
        if len(with_data) > 1:
            return SheetChoice(
                sheets=tuple(
                    (index, sheets[index].title[: limits.MAX_FIELD_CHARS]) for index in with_data
                )
            )
        index = with_data[0]  # not always 0: earlier tabs may be blank
        selected = sheets[index]
        _check_row_cap(selected, last_rows)
    elif not 0 <= sheet_index < len(sheets):
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="import_invalid_sheet",
            message="Selected worksheet does not exist.",
        )
    else:
        index = sheet_index
        selected = sheets[index]
        _check_row_cap(selected, last_rows)  # before openpyxl reads any of its rows
        if not _has_data(selected, last_rows, strings) and not any(
            _has_data(sheet, last_rows, strings) for sheet in sheets if sheet is not selected
        ):
            raise _empty_workbook()
    result = parse_records(
        (
            (row_number, [_cell_text(value) for value in row])
            for row_number, row in _rows(selected, strings)
        ),
        kind=kind,
        separator="\t",
        has_text=strings.has_text,
    )
    return replace(
        result,
        worksheets=tuple(
            (position, sheet.title[: limits.MAX_FIELD_CHARS])
            for position, sheet in enumerate(sheets)
        ),
        worksheet=index,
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


def _has_data(sheet: ReadOnlyWorksheet, last_rows: _LastRows, strings: _StringTable) -> bool:
    """Whether a sheet stores a non-blank value; formatting and row gaps never count.

    No import limits apply, so other sheets never matter. Only stored rows are read.
    """
    _last_row(sheet, last_rows)
    cells = (cell for _, row in _stored_rows(sheet, strings) for cell in row)
    return any(strings.has_text(_cell_text(cell["value"])) for cell in cells)


def _stored_rows(
    sheet: ReadOnlyWorksheet, strings: _StringTable
) -> Iterator[tuple[int, list[dict[str, Any]]]]:
    """The sheet's stored rows as `_SheetParser` reads them, with the workbook's number formats."""
    workbook = sheet.parent
    # shortcut: openpyxl's private sheet source and format lists (openpyxl is pinned <4); recheck on upgrade.
    with sheet._get_source() as source:  # type: ignore[attr-defined]
        yield from _SheetParser(
            source,
            strings,
            data_only=True,
            epoch=workbook.epoch,
            date_formats=workbook._date_formats,  # type: ignore[attr-defined]
            timedelta_formats=workbook._timedelta_formats,  # type: ignore[attr-defined]
        ).parse()


def _rows(
    sheet: ReadOnlyWorksheet, strings: _StringTable
) -> Iterator[tuple[int, Sequence[object]]]:
    """Every row up to the last stored one; a gap between stored rows is an empty row."""
    expected = 1
    for row_number, cells in _stored_rows(sheet, strings):
        # Row numbers increase (`_check_part`), and `_check_row_cap` has bounded them.
        limits.check_row_count(row_number - 1)
        for gap in range(expected, row_number):
            yield gap, ()
        expected = row_number + 1
        row = _bounded_row(cells)
        if any(isinstance(value, str) and len(value) > limits.MAX_XLSX_CELL_CHARS for value in row):
            raise _cell_too_long()
        yield row_number, row


def _bounded_row(cells: list[dict[str, Any]]) -> tuple[object, ...]:
    """A row's values from its stored cells, never wider than MAX_XLSX_COLUMNS.

    openpyxl's own row builder pads a row out to its last stored cell (up to column
    16,384), even a formatting-only one. 0 and False are values.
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
    if isinstance(value, str):
        return value  # a CellError stays one
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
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
