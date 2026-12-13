"""Pick the parser for an import source (#103).

Pasted text goes to the text parser. For an uploaded file the last suffix of its
filename picks the parser, and the content must agree with it. The filename is only
read for that suffix: never opened, joined, resolved or stored. Error details never
include source content.
"""

from __future__ import annotations

from fastapi import status

from app.core.errors import ApiError
from app.modules.imports import limits
from app.modules.imports.csv_parser import parse_csv
from app.modules.imports.domain import ImportKind, ParseResult
from app.modules.imports.text_parser import parse_text
from app.modules.imports.xlsx_parser import SheetChoice, parse_xlsx

_ZIP = b"PK\x03\x04"
_UTF8_BOM = b"\xef\xbb\xbf"
_UTF16_BOMS = (b"\xff\xfe", b"\xfe\xff")  # little- and big-endian
_TEXT_SUFFIXES = (".txt", ".csv", ".tsv")
# Content that is never a text import, whatever the file is called.
_BINARY_SIGNATURES = (
    _ZIP,  # ZIP, including XLSX
    b"\xd0\xcf\x11\xe0",  # OLE compound file: XLS, DOC
    b"%PDF-",
    b"\x1f\x8b",  # gzip
    b"\x89PNG",
    b"\xff\xd8\xff",  # JPEG
    b"GIF87a",
    b"GIF89a",
    b"7z\xbc\xaf\x27\x1c",  # 7-Zip
    b"Rar!\x1a\x07",
)


def parse_import_source(
    *,
    kind: ImportKind,
    text: str | None = None,
    data: bytes | None = None,
    filename: str | None = None,
    content_type: str | None = None,
    sheet_index: int | None = None,
) -> ParseResult | SheetChoice:
    """Parse pasted `text`, or the `data` of an uploaded file named `filename`.

    `content_type` is accepted and ignored: it is a client hint, not a security boundary.
    """
    if text is not None and data is None:
        # Every character is at least one UTF-8 byte: reject huge text before encoding it.
        limits.check_source_size(len(text), limit=limits.MAX_TEXT_BYTES)
        try:
            size = len(text.encode("utf-8"))
        except UnicodeEncodeError:  # lone surrogates
            raise _invalid_encoding() from None
        limits.check_source_size(size, limit=limits.MAX_TEXT_BYTES)
        return parse_text(text, kind=kind)
    if data is None or text is not None:
        raise ValueError("Give exactly one of text or data.")
    if filename is None:
        raise ValueError("A filename is required with data.")

    limits.check_source_size(len(data), limit=limits.MAX_FILE_BYTES)
    _, dot, extension = filename.rpartition(".")
    suffix = dot + extension.lower()
    if suffix == ".xlsx":
        if not data.startswith(_ZIP):
            raise _unsupported_format()
        return parse_xlsx(data, kind=kind, sheet_index=sheet_index)
    if suffix not in _TEXT_SUFFIXES:
        raise _unsupported_format()
    # Excel's "Unicode Text" and Notepad's "UTF-16" saves: ask for UTF-8, not another type.
    if data.startswith(_UTF16_BOMS):
        raise _invalid_encoding()
    # The parsers accept one leading BOM, so it must not hide a binary signature.
    body = data.removeprefix(_UTF8_BOM)
    if body.startswith(_BINARY_SIGNATURES) or b"\x00" in body:
        raise _unsupported_format()
    try:
        decoded = data.decode("utf-8")  # keeps a BOM; the parsers strip it
    except UnicodeDecodeError:
        raise _invalid_encoding() from None
    if suffix == ".txt":
        return parse_text(decoded, kind=kind)
    return parse_csv(decoded, kind=kind, delimiter="\t" if suffix == ".tsv" else ",")


def _unsupported_format() -> ApiError:
    return ApiError(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        code="import_unsupported_format",
        message="Upload a .txt, .csv, .tsv or .xlsx file whose content matches its type.",
    )


def _invalid_encoding() -> ApiError:
    return ApiError(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        code="import_invalid_encoding",
        message="Import text must be UTF-8. Save the file as UTF-8 and try again.",
    )
