from __future__ import annotations

import pytest

from app.core.errors import ApiError
from app.modules.imports import limits


def test_limit_defaults_match_the_documented_policy() -> None:
    assert limits.MAX_FILE_BYTES == 5 * 1024 * 1024
    assert limits.MAX_TEXT_BYTES == 1024 * 1024
    assert limits.MAX_ROWS == 10_000
    assert limits.MAX_ROW_QUANTITY == 10_000
    assert limits.MAX_DECK_CARDS == 10_000
    assert limits.MAX_FIELD_CHARS == 200
    assert limits.MAX_DIAGNOSTIC_CHARS == 500
    assert limits.MAX_XLSX_ENTRIES == 1_000
    assert limits.MAX_XLSX_EXPANDED_BYTES == 50 * 1024 * 1024
    assert limits.MAX_XLSX_SHEETS == 25
    assert limits.MAX_XLSX_COLUMNS == 100
    assert limits.MAX_XLSX_DIRECTORY_BYTES == 256 * 1024
    assert limits.MAX_XLSX_CELL_CHARS == 32_767
    assert limits.MAX_XLSX_METADATA_BYTES == 1024 * 1024
    assert limits.MAX_XLSX_SHARED_STRINGS == 200_000
    assert limits.MAX_XLSX_SHARED_STRING_CHARS == 10 * 1024 * 1024
    assert limits.MAX_XLSX_ELEMENTS == 500_000


@pytest.mark.parametrize("limit", [limits.MAX_FILE_BYTES, limits.MAX_TEXT_BYTES])
def test_check_source_size_allows_the_limit_and_rejects_one_over(limit: int) -> None:
    limits.check_source_size(limit, limit=limit)

    with pytest.raises(ApiError) as caught:
        limits.check_source_size(limit + 1, limit=limit)

    assert caught.value.status_code == 413
    assert caught.value.code == "import_too_large"
    assert caught.value.details is None


def test_check_row_count_allows_the_limit_and_rejects_one_over() -> None:
    limits.check_row_count(limits.MAX_ROWS)

    with pytest.raises(ApiError) as caught:
        limits.check_row_count(limits.MAX_ROWS + 1)

    assert caught.value.status_code == 422
    assert caught.value.code == "import_row_limit_exceeded"
    assert caught.value.details is None
