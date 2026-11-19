"""The single import input-limit policy (#114).

Upload readers, parsers, preview and commit all use these values; do not
define import limits anywhere else. Request bodies must be bounded with
`check_source_size` while streaming, before the whole body is buffered.
Commit re-checks limits instead of trusting preview. Like the avatar and admin
import limits, these are code constants: change them here.

Error codes: `import_too_large` (413, also for XLSX entry count and expanded
size), `import_row_limit_exceeded` (422) and `import_workbook_limit_exceeded`
(422, XLSX worksheets and columns) are fatal for the whole import. Row-level quantity and field limits are recoverable
row issues (see `domain.normalize_row`). Error details never include source
content.
"""

from __future__ import annotations

from fastapi import status

from app.core.errors import ApiError

MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_TEXT_BYTES = 1024 * 1024
MAX_ROWS = 10_000
MAX_ROW_QUANTITY = 10_000
MAX_FIELD_CHARS = 200
# Longer diagnostic strings (source text, provider metadata) are truncated, not rejected.
MAX_DIAGNOSTIC_CHARS = 500
# XLSX workbooks (#102): ZIP entries and declared expanded bytes are checked before
# openpyxl opens the file; worksheet and column counts while reading it.
MAX_XLSX_ENTRIES = 1_000
MAX_XLSX_EXPANDED_BYTES = 50 * 1024 * 1024
MAX_XLSX_SHEETS = 25
MAX_XLSX_COLUMNS = 100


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
