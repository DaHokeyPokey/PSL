"""The single import input-limit policy (#114).

Upload readers, parsers, preview and commit all use these values; do not
define import limits anywhere else. Request bodies must be bounded with
`check_source_size` while streaming, before the whole body is buffered.
Commit re-checks limits instead of trusting preview. Like the avatar and admin
import limits, these are code constants: change them here. The network bounds of
provider-URL fetches (timeouts, retries, response bytes) are in `providers/fetch.py`.

Error codes: `import_too_large` (413, also for the XLSX central directory, entry
count, expanded size, XML element count and metadata parts), `import_row_limit_exceeded` (422),
`import_workbook_limit_exceeded` (422, XLSX worksheets, columns, cell length and
the shared-string table) and `import_deck_too_large` (422, a Profile Deck commit's
summed card total) are fatal for the whole import. Row-level quantity and field limits are recoverable
row issues (see `domain.normalize_row`). Error details never include source
content.

Request rate (#115, D-037) is limited per signed-in user in the shared PostgreSQL
counters the auth limiter uses, so every worker counts alike: text and file previews
share `import.preview`, Vault and deck commits share `import.commit`. Over the limit is
429 `rate_limit_exceeded`; a counter that cannot be used is 503
`import_rate_limiter_unavailable` (fail closed). Exports (#274, D-167) share `export`, on
the same counters: 429 `export_rate_limit_exceeded`, 503 `export_rate_limiter_unavailable`.
"""

from __future__ import annotations

from fastapi import status

from app.core.errors import ApiError

MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_TEXT_BYTES = 1024 * 1024
MAX_ROWS = 10_000
MAX_ROW_QUANTITY = 10_000
# A Profile Deck import's card total after duplicate rows are summed (#113, AID-067):
# each copy is one deck-card row.
MAX_DECK_CARDS = 10_000
MAX_FIELD_CHARS = 200
# Longer diagnostic strings (source text, provider metadata) are truncated, not rejected.
MAX_DIAGNOSTIC_CHARS = 500
# XLSX workbooks (#102): the central directory, entry count, unpacked bytes and
# declared worksheets are checked before openpyxl opens the file; columns and cell
# length while reading rows.
MAX_XLSX_DIRECTORY_BYTES = 256 * 1024
MAX_XLSX_ENTRIES = 1_000
MAX_XLSX_EXPANDED_BYTES = 50 * 1024 * 1024
MAX_XLSX_SHEETS = 25
MAX_XLSX_COLUMNS = 100
MAX_XLSX_CELL_CHARS = 32_767  # Excel's own maximum cell length
# Parts openpyxl parses whole, checked before it opens the file: the manifest and
# workbook part (each), and the shared-string table it loads before reading any row.
MAX_XLSX_METADATA_BYTES = 1024 * 1024
MAX_XLSX_SHARED_STRINGS = 200_000
MAX_XLSX_SHARED_STRING_CHARS = 10 * 1024 * 1024
# XML elements in all parts together, counted before openpyxl opens the file: it
# holds the elements it scans in memory. Measured: 500,000 elements with an attribute
# that openpyxl never frees peaked at ~229 MiB.
MAX_XLSX_ELEMENTS = 500_000
# Requests per signed-in user in one fixed window, by rate-limit scope.
RATE_LIMITS = {"import.preview": 30, "import.commit": 10, "export": 10}
RATE_LIMIT_WINDOW_SECONDS = 60.0


def check_source_size(size: int, *, limit: int) -> None:
    if size > limit:
        raise ApiError(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            code="import_too_large",
            message=f"Import must be {limit:,} bytes or smaller.",
        )


def check_row_count(count: int) -> None:
    if count > MAX_ROWS:
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="import_row_limit_exceeded",
            message=f"Import must have {MAX_ROWS:,} rows or fewer.",
        )
