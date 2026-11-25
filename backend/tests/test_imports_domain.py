from __future__ import annotations

from uuid import UUID

import pytest

from app.modules.imports import limits
from app.modules.imports.domain import (
    ImportKind,
    ImportRow,
    ParseResult,
    ResolutionStatus,
    RowIssue,
    SourceSection,
    normalize_row,
    section_from_label,
)

SCRYFALL_ID = "0000579F-7B35-4ED3-B44C-DB2A538066FE"


def _row(**overrides: object) -> ImportRow | RowIssue:
    values: dict[str, object] = {
        "line_number": 3,
        "source_text": "4 Lightning Bolt",
        "quantity": 4,
        "card_name": "Lightning Bolt",
        "section": SourceSection.MAINBOARD,
    }
    values.update(overrides)
    return normalize_row(**values)  # type: ignore[arg-type]


def _issue_code(result: ImportRow | RowIssue) -> str:
    assert isinstance(result, RowIssue)
    return result.code


def test_enum_values_are_the_reserved_contract() -> None:
    assert [kind.value for kind in ImportKind] == ["deck", "collection"]
    assert [section.value for section in SourceSection] == [
        "mainboard",
        "commander",
        "sideboard",
        "maybeboard",
        "collection",
        "unknown",
    ]
    assert [status.value for status in ResolutionStatus] == [
        "exact",
        "inferred",
        "ambiguous",
        "unresolved",
        "unsupported",
    ]


@pytest.mark.parametrize(
    ("label", "section"),
    [
        ("Deck", SourceSection.MAINBOARD),
        (" mainboard ", SourceSection.MAINBOARD),
        ("COMMANDER", SourceSection.COMMANDER),
        ("Sideboard", SourceSection.SIDEBOARD),
        ("maybeboard", SourceSection.MAYBEBOARD),
        ("Collection", SourceSection.COLLECTION),
        ("Companion", SourceSection.UNKNOWN),
        ("Tokens", None),
        ("", None),
    ],
)
def test_section_from_label(label: str, section: SourceSection | None) -> None:
    assert section_from_label(label) is section


def test_deck_and_collection_rows_share_one_model_and_keep_provenance() -> None:
    deck_row = _row()
    collection_row = _row(line_number=9, section=SourceSection.COLLECTION)

    assert isinstance(deck_row, ImportRow)
    assert isinstance(collection_row, ImportRow)
    assert deck_row.line_number == 3
    assert deck_row.source_text == "4 Lightning Bolt"
    assert collection_row.line_number == 9
    assert collection_row.section is SourceSection.COLLECTION


def test_unknown_sections_are_kept_as_rows() -> None:
    row = _row(section=SourceSection.UNKNOWN, source_metadata={"section": "Tokens"})

    assert isinstance(row, ImportRow)
    assert row.section is SourceSection.UNKNOWN
    assert row.source_metadata["section"] == "Tokens"


@pytest.mark.parametrize("quantity", [1, limits.MAX_ROW_QUANTITY])
def test_quantity_within_limits_is_accepted(quantity: int) -> None:
    row = _row(quantity=quantity)

    assert isinstance(row, ImportRow)
    assert row.quantity == quantity


@pytest.mark.parametrize("quantity", [0, -1])
def test_non_positive_quantity_is_a_row_issue(quantity: int) -> None:
    result = _row(quantity=quantity)

    assert _issue_code(result) == "import_invalid_quantity"
    assert isinstance(result, RowIssue)
    assert result.line_number == 3


def test_quantity_one_over_the_limit_is_a_row_issue() -> None:
    assert _issue_code(_row(quantity=limits.MAX_ROW_QUANTITY + 1)) == "import_quantity_too_large"


def test_optional_identifiers_are_normalized_but_not_resolved() -> None:
    row = _row(
        set_code=" LEA ",
        collector_number=" 161a ",
        scryfall_id=f" {SCRYFALL_ID} ",
        finish_hint=" Foil ",
    )

    assert isinstance(row, ImportRow)
    assert row.set_code == "lea"
    assert row.collector_number == "161a"
    assert row.scryfall_id == UUID(SCRYFALL_ID)
    assert row.finish_hint == "foil"


def test_blank_optional_identifiers_become_none() -> None:
    row = _row(set_code="  ", collector_number="", scryfall_id=" ", finish_hint=None)

    assert isinstance(row, ImportRow)
    assert row.set_code is None
    assert row.collector_number is None
    assert row.scryfall_id is None
    assert row.finish_hint is None


@pytest.mark.parametrize("card_name", ["Lightning Bolt", None, "   "])
def test_malformed_scryfall_id_is_a_row_issue(card_name: str | None) -> None:
    result = _row(card_name=card_name, scryfall_id="not-a-uuid")

    assert _issue_code(result) == "import_invalid_scryfall_id"


@pytest.mark.parametrize(
    "value",
    [SCRYFALL_ID, SCRYFALL_ID.lower(), f"\t {SCRYFALL_ID.lower()} \n"],
    ids=["uppercase", "lowercase", "surrounding-whitespace"],
)
def test_canonical_scryfall_id_is_accepted(value: str) -> None:
    row = _row(scryfall_id=value)

    assert isinstance(row, ImportRow)
    assert row.scryfall_id == UUID(SCRYFALL_ID)


@pytest.mark.parametrize(
    "value",
    [
        f"{{{SCRYFALL_ID}}}",
        f"urn:uuid:{SCRYFALL_ID}",
        SCRYFALL_ID.replace("-", ""),
        "0000579F7B35-4ED3-B44C-DB2A-538066FE",
        "\N{FULLWIDTH DIGIT ZERO}" + SCRYFALL_ID[1:],
    ],
    ids=["braces", "urn", "unhyphenated", "misplaced-hyphens", "non-ascii-digit"],
)
def test_non_canonical_scryfall_id_is_a_row_issue(value: str) -> None:
    assert _issue_code(_row(scryfall_id=value)) == "import_invalid_scryfall_id"


def test_card_name_is_trimmed() -> None:
    row = _row(card_name="  Lightning Bolt  ")

    assert isinstance(row, ImportRow)
    assert row.card_name == "Lightning Bolt"
    assert row.scryfall_id is None


@pytest.mark.parametrize("card_name", [None, "", "   "])
def test_scryfall_id_alone_identifies_the_card(card_name: str | None) -> None:
    row = _row(card_name=card_name, scryfall_id=SCRYFALL_ID)

    assert isinstance(row, ImportRow)
    assert row.card_name is None
    assert row.scryfall_id == UUID(SCRYFALL_ID)


@pytest.mark.parametrize("card_name", [None, "   "])
def test_row_without_name_or_scryfall_id_is_a_row_issue(card_name: str | None) -> None:
    result = _row(card_name=card_name, scryfall_id=" ")

    assert _issue_code(result) == "import_missing_card_identity"


@pytest.mark.parametrize("field", ["card_name", "set_code", "collector_number", "finish_hint"])
def test_field_length_allows_the_limit_and_rejects_one_over(field: str) -> None:
    assert isinstance(_row(**{field: "x" * limits.MAX_FIELD_CHARS}), ImportRow)
    assert (
        _issue_code(_row(**{field: "x" * (limits.MAX_FIELD_CHARS + 1)})) == "import_field_too_long"
    )


@pytest.mark.parametrize("field", ["set_code", "finish_hint"])
def test_field_length_cap_applies_after_casefold_expansion(field: str) -> None:
    # "ß".casefold() == "ss": half the cap in "ß" folds to exactly the cap.
    at_limit = _row(**{field: "ß" * (limits.MAX_FIELD_CHARS // 2)})

    assert isinstance(at_limit, ImportRow)
    assert getattr(at_limit, field) == "ss" * (limits.MAX_FIELD_CHARS // 2)
    over_limit = _row(**{field: "ß" * (limits.MAX_FIELD_CHARS // 2 + 1)})
    assert _issue_code(over_limit) == "import_field_too_long"


def test_diagnostic_strings_are_truncated_and_metadata_is_read_only() -> None:
    long_text = "y" * (limits.MAX_DIAGNOSTIC_CHARS + 50)
    row = _row(source_text=long_text, source_metadata={"provider": long_text})

    assert isinstance(row, ImportRow)
    assert row.source_text == "y" * limits.MAX_DIAGNOSTIC_CHARS
    assert row.source_metadata["provider"] == "y" * limits.MAX_DIAGNOSTIC_CHARS
    with pytest.raises(TypeError):
        row.source_metadata["provider"] = "changed"  # type: ignore[index]


def test_issue_messages_do_not_echo_source_text() -> None:
    result = _row(source_text="secret-looking source", quantity=0)

    assert isinstance(result, RowIssue)
    assert "secret-looking source" not in result.message


def test_parse_result_keeps_rows_and_recoverable_issues_separate() -> None:
    row = _row()
    issue = _row(line_number=4, quantity=0)
    assert isinstance(row, ImportRow)
    assert isinstance(issue, RowIssue)

    result = ParseResult(kind=ImportKind.DECK, rows=(row,), issues=(issue,))

    assert result.rows == (row,)
    assert result.issues == (issue,)
    assert ParseResult(kind=ImportKind.COLLECTION, rows=()).issues == ()
