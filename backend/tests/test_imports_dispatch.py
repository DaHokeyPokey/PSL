from __future__ import annotations

import builtins
import gzip
import io
import os
import zipfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, NoReturn

import pytest
from openpyxl import Workbook

from app.core.errors import ApiError
from app.modules.imports import dispatch, limits
from app.modules.imports.csv_parser import parse_csv
from app.modules.imports.dispatch import parse_import_source
from app.modules.imports.domain import ImportKind, ParseResult
from app.modules.imports.text_parser import parse_text
from app.modules.imports.xlsx_parser import parse_xlsx

FIXTURES = Path(__file__).parent / "fixtures" / "imports"
DECK = ImportKind.DECK
COLLECTION = ImportKind.COLLECTION
UNSUPPORTED = (422, "import_unsupported_format")
INVALID_ENCODING = (422, "import_invalid_encoding")
TOO_LARGE = (413, "import_too_large")
BOM = b"\xef\xbb\xbf"

type Call = tuple[str, object, dict[str, object]]


def _workbook(rows: list[list[object]]) -> bytes:
    workbook = Workbook()
    workbook.remove(workbook.active)  # type: ignore[arg-type]
    sheet = workbook.create_sheet("Deck")
    for row in rows:
        sheet.append(row)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _zip(entries: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, content in entries.items():
            archive.writestr(name, content)
    return buffer.getvalue()


XLSX = _workbook([["Name", "Quantity"], ["Opt", 4]])
CSV = b"Name,Quantity\nOpt,4\n"


def _fatal(**source: Any) -> tuple[int, str]:
    with pytest.raises(ApiError) as caught:
        parse_import_source(kind=DECK, **source)
    assert "Opt" not in caught.value.message  # error details never echo source content
    return caught.value.status_code, caught.value.code


def _spy(monkeypatch: pytest.MonkeyPatch) -> list[Call]:
    """Replace the three parsers with recorders: (parser, source, options) per call."""
    calls: list[Call] = []
    for name in ("parse_text", "parse_csv", "parse_xlsx"):

        def record(source: object, *, _name: str = name, **options: object) -> ParseResult:
            calls.append((_name, source, options))
            return ParseResult(kind=DECK, rows=())

        monkeypatch.setattr(dispatch, name, record)
    return calls


@contextmanager
def _filesystem_blocked(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    def blocked(*args: object, **kwargs: object) -> NoReturn:
        raise AssertionError("import dispatch touched the filesystem")

    with monkeypatch.context() as patch:
        for module, name in [
            (builtins, "open"),
            (io, "open"),
            (os, "open"),
            (os, "stat"),
            (os, "lstat"),
        ]:
            patch.setattr(module, name, blocked)
        yield


@pytest.mark.parametrize(
    ("source", "call"),
    [
        ({"text": "4 Opt"}, ("parse_text", "4 Opt", {"kind": COLLECTION})),
        (
            {"data": b"4 Opt", "filename": "deck.txt"},
            ("parse_text", "4 Opt", {"kind": COLLECTION}),
        ),
        (
            {"data": CSV, "filename": "deck.csv"},
            ("parse_csv", CSV.decode(), {"kind": COLLECTION, "delimiter": ","}),
        ),
        (
            {"data": b"Name\tQuantity", "filename": "deck.tsv"},
            ("parse_csv", "Name\tQuantity", {"kind": COLLECTION, "delimiter": "\t"}),
        ),
        (
            {"data": XLSX, "filename": "deck.xlsx"},
            ("parse_xlsx", XLSX, {"kind": COLLECTION, "sheet_index": None}),
        ),
        (
            {"data": XLSX, "filename": "deck.xlsx", "sheet_index": 2},
            ("parse_xlsx", XLSX, {"kind": COLLECTION, "sheet_index": 2}),
        ),
    ],
    ids=["pasted-text", "txt", "csv", "tsv", "xlsx", "xlsx-sheet"],
)
def test_each_source_type_reaches_exactly_one_parser(
    monkeypatch: pytest.MonkeyPatch, source: dict[str, Any], call: Call
) -> None:
    calls = _spy(monkeypatch)

    parse_import_source(kind=COLLECTION, **source)

    assert calls == [call]


def test_fixtures_parse_the_same_as_calling_their_parser() -> None:
    def dispatched(name: str) -> object:
        data = (FIXTURES / name).read_bytes()
        return parse_import_source(kind=DECK, data=data, filename=name)

    def text(name: str) -> str:
        return (FIXTURES / name).read_bytes().decode("utf-8")

    expected = {
        "text/sections-deck.txt": parse_text(text("text/sections-deck.txt"), kind=DECK),
        "providers/moxfield/copy-for-arena.txt": parse_text(
            text("providers/moxfield/copy-for-arena.txt"), kind=DECK
        ),
        "csv/collection.csv": parse_csv(text("csv/collection.csv"), kind=DECK),
        "tsv/deck.tsv": parse_csv(text("tsv/deck.tsv"), kind=DECK, delimiter="\t"),
    }
    for name, result in expected.items():
        assert result.rows, name
        assert dispatched(name) == result, name

    pasted = text("text/simple-deck.txt")
    assert parse_import_source(kind=DECK, text=pasted) == parse_text(pasted, kind=DECK)
    workbook = parse_import_source(kind=DECK, data=XLSX, filename="deck.xlsx")
    assert workbook == parse_xlsx(XLSX, kind=DECK)
    assert isinstance(workbook, ParseResult)
    assert [(row.card_name, row.quantity) for row in workbook.rows] == [("Opt", 4)]


@pytest.mark.parametrize(
    "content_type",
    [None, "application/octet-stream", "text/csv", "application/vnd.ms-excel", "text/plain"],
)
def test_content_type_never_accepts_rejects_or_routes(content_type: str | None) -> None:
    def dispatched(data: bytes, filename: str) -> object:
        return parse_import_source(
            kind=DECK, data=data, filename=filename, content_type=content_type
        )

    assert dispatched(XLSX, "deck.xlsx") == parse_xlsx(XLSX, kind=DECK)
    assert dispatched(CSV, "deck.csv") == parse_csv(CSV.decode(), kind=DECK)
    assert _fatal(data=CSV, filename="deck.pdf", content_type=content_type) == UNSUPPORTED
    assert _fatal(data=CSV, filename="deck.xlsx", content_type=content_type) == UNSUPPORTED


@pytest.mark.parametrize(
    ("data", "filename"),
    [
        (XLSX, "deck.csv"),
        (_zip({"deck.txt": b"4 Opt"}), "deck.txt"),
        (CSV, "deck.xlsx"),
        (b"4 Opt", "deck.xlsx"),
        (b"%PDF-1.7\n4 Opt\n", "deck.txt"),
        (BOM + b"%PDF-1.7\n4 Opt\n", "deck.txt"),
        (BOM + b"PK\x03\x04" + CSV, "deck.csv"),
        (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + CSV, "deck.csv"),
        (gzip.compress(CSV), "deck.csv"),
        (b"\x89PNG\r\n\x1a\n4 Opt", "deck.txt"),
        (b"\xff\xd8\xff\xe0" + b"4 Opt", "deck.tsv"),
        (b"GIF89a4 Opt", "deck.txt"),
        (b"7z\xbc\xaf\x27\x1c4 Opt", "deck.txt"),
        (b"Rar!\x1a\x07\x004 Opt", "deck.txt"),
    ],
    ids=[
        "xlsx-as-csv",
        "zip-as-txt",
        "csv-as-xlsx",
        "text-as-xlsx",
        "pdf-as-txt",
        "bom-pdf-as-txt",
        "bom-zip-as-csv",
        "xls-as-csv",
        "gzip-as-csv",
        "png-as-txt",
        "jpeg-as-tsv",
        "gif-as-txt",
        "7z-as-txt",
        "rar-as-txt",
    ],
)
def test_content_that_contradicts_the_extension_is_unsupported(data: bytes, filename: str) -> None:
    assert _fatal(data=data, filename=filename) == UNSUPPORTED


@pytest.mark.parametrize(
    "data",
    [_zip({"hello.txt": b"hi"}), XLSX[:-200], b"PK\x03\x04" + b"\x00" * 64],
    ids=["zip-without-workbook", "truncated", "zip-signature-only"],
)
def test_zip_that_is_not_a_workbook_keeps_the_xlsx_parser_error(data: bytes) -> None:
    assert _fatal(data=data, filename="deck.xlsx") == (422, "import_invalid_file")


@pytest.mark.parametrize("filename", ["deck.txt", "deck.csv", "deck.tsv"])
def test_text_files_with_nul_bytes_are_unsupported(filename: str) -> None:
    for data in (b"4 Opt\n\x00\x001 Island\n", BOM + b"4 Opt\n\x00\x001 Island\n"):
        assert _fatal(data=data, filename=filename) == UNSUPPORTED


@pytest.mark.parametrize("filename", ["deck.txt", "deck.csv", "deck.tsv"])
@pytest.mark.parametrize("encoding", ["utf-16-le", "utf-16-be"])
def test_utf16_text_files_with_a_byte_order_mark_get_the_utf8_message(
    encoding: str, filename: str
) -> None:
    # Excel's "Unicode Text" and Notepad's "UTF-16" saves start with a byte order mark (#647).
    data = "﻿4 Opt\r\n".encode(encoding)

    assert _fatal(data=data, filename=filename) == INVALID_ENCODING
    assert _fatal(data=data, filename="deck.pdf") == UNSUPPORTED
    assert _fatal(data=data[2:], filename=filename) == UNSUPPORTED  # without a BOM: no guessing


@pytest.mark.parametrize("filename", ["deck.txt", "deck.csv", "deck.tsv"])
def test_text_files_must_be_utf8(filename: str) -> None:
    with pytest.raises(ApiError) as caught:
        parse_import_source(kind=DECK, data=b"4 \x93quote\x94 Opt\n", filename=filename)

    assert (caught.value.status_code, caught.value.code) == INVALID_ENCODING
    assert "quote" not in caught.value.message
    assert "UTF-8" in caught.value.message


def test_pasted_text_that_cannot_be_utf8_is_an_invalid_encoding() -> None:
    assert _fatal(text="4 Opt \ud800") == INVALID_ENCODING


@pytest.mark.parametrize(
    ("data", "filename"),
    [
        (b"\xef\xbb\xbf4 Opt", "deck.txt"),
        (b"\xef\xbb\xbf" + CSV, "deck.csv"),
        (b"\xef\xbb\xbfName\tQuantity\r\nOpt\t4\r\n", "deck.tsv"),
    ],
)
def test_utf8_with_or_without_a_byte_order_mark_parses(data: bytes, filename: str) -> None:
    for source in (data, data.removeprefix(b"\xef\xbb\xbf")):
        result = parse_import_source(kind=DECK, data=source, filename=filename)

        assert isinstance(result, ParseResult)
        assert result.issues == ()
        assert [(row.card_name, row.quantity) for row in result.rows] == [("Opt", 4)]


@pytest.mark.parametrize(
    "filename",
    ["deck.xls", "deck.xlsm", "deck.pdf", "deck.zip", "deck", "deck.", "deck.json", "a.tar.gz"],
)
def test_unsupported_extensions_are_rejected_whatever_the_content(filename: str) -> None:
    for data in (b"4 Opt", CSV, XLSX):
        assert _fatal(data=data, filename=filename) == UNSUPPORTED

    with pytest.raises(ApiError) as caught:
        parse_import_source(kind=DECK, data=CSV, filename=filename)
    assert all(suffix in caught.value.message for suffix in (".txt", ".csv", ".tsv", ".xlsx"))


@pytest.mark.parametrize(
    ("filename", "parser"),
    [
        ("../../etc/passwd.csv", "parse_csv"),
        ("..\\..\\deck.txt", "parse_text"),
        ("C:\\x\\deck.txt", "parse_text"),
        ("/etc/deck.tsv", "parse_csv"),
        ("a" * 296 + ".csv", "parse_csv"),
        ("DECK.CSV", "parse_csv"),
        ("deck.TxT", "parse_text"),
    ],
)
def test_odd_filenames_route_by_their_last_suffix_only(
    monkeypatch: pytest.MonkeyPatch, filename: str, parser: str
) -> None:
    calls = _spy(monkeypatch)

    with _filesystem_blocked(monkeypatch):
        parse_import_source(kind=DECK, data=b"4 Opt", filename=filename)

    assert [name for name, _, _ in calls] == [parser]


@pytest.mark.parametrize(
    "filename",
    ["deck.csv\x00.exe", "deck.txt\x00", "", "deck.csv/", "deck.csv ", "../deck.csv/.."],
)
def test_odd_filenames_without_a_supported_last_suffix_are_rejected(
    monkeypatch: pytest.MonkeyPatch, filename: str
) -> None:
    with _filesystem_blocked(monkeypatch), pytest.raises(ApiError) as caught:
        parse_import_source(kind=DECK, data=b"4 Opt", filename=filename)

    assert (caught.value.status_code, caught.value.code) == UNSUPPORTED


@pytest.mark.parametrize("filename", ["deck.txt", "deck.csv", "deck.tsv", "deck.xlsx"])
def test_files_over_the_file_limit_are_too_large_before_any_content_check(
    filename: str,
) -> None:
    assert _fatal(data=b"\x00" * (limits.MAX_FILE_BYTES + 1), filename=filename) == TOO_LARGE


def test_pasted_text_is_limited_in_utf8_bytes() -> None:
    # Under the limit in characters, over it in UTF-8 bytes.
    assert _fatal(text="é" * (limits.MAX_TEXT_BYTES // 2 + 1)) == TOO_LARGE
    assert _fatal(text="a" * (limits.MAX_TEXT_BYTES + 1)) == TOO_LARGE


def test_pasted_text_over_the_limit_in_characters_is_rejected_before_encoding() -> None:
    class NeverEncoded(str):
        def encode(self, encoding: str = "utf-8", errors: str = "strict") -> bytes:
            raise AssertionError("oversized pasted text was encoded")

    assert _fatal(text=NeverEncoded("a" * (limits.MAX_TEXT_BYTES + 1))) == TOO_LARGE


def test_uploaded_text_files_get_the_file_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _spy(monkeypatch)

    parse_import_source(kind=DECK, data=b"a" * (limits.MAX_TEXT_BYTES + 1), filename="deck.txt")

    assert [name for name, _, _ in calls] == ["parse_text"]


@pytest.mark.parametrize(
    "source",
    [{}, {"text": "4 Opt", "data": b"4 Opt", "filename": "deck.txt"}, {"data": b"4 Opt"}],
    ids=["no-source", "both-sources", "data-without-filename"],
)
def test_callers_give_exactly_one_source_and_a_filename_with_data(
    source: dict[str, Any],
) -> None:
    with pytest.raises(ValueError):
        parse_import_source(kind=DECK, **source)
