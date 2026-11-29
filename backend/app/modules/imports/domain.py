"""Provider-neutral import data contracts (#99).

Every import source (pasted text, TXT, CSV/TSV, XLSX, provider exports) is
normalized into `ImportRow` values before resolution or persistence. Nothing
here parses files, queries the database, makes HTTP requests, or writes data.

Fatal source errors raise `ApiError` (see `limits`). Recoverable row problems
become `RowIssue` values so one bad row does not fail the whole import.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from types import MappingProxyType
from uuid import UUID

from app.modules.imports import limits


class ImportKind(StrEnum):
    DECK = "deck"
    COLLECTION = "collection"


class ImportDestination(StrEnum):
    """Where resolved rows are headed; it sets the printing policy (#110, AID-048)."""

    PROFILE_VAULT = "profile_vault"
    PROFILE_DECK = "profile_deck"
    # Preview only: the rows join the player's Weekly Add draft, which its own save checks (#248).
    SEASON_WEEKLY_ADD = "season_weekly_add"


class SourceSection(StrEnum):
    MAINBOARD = "mainboard"
    COMMANDER = "commander"
    SIDEBOARD = "sideboard"
    MAYBEBOARD = "maybeboard"
    COLLECTION = "collection"
    # Rows from sections PSL does not support are kept, never dropped.
    UNKNOWN = "unknown"


class ResolutionStatus(StrEnum):
    """Reserved for the resolver (#108-#110); nothing here resolves cards."""

    EXACT = "exact"
    INFERRED = "inferred"
    AMBIGUOUS = "ambiguous"
    UNRESOLVED = "unresolved"
    UNSUPPORTED = "unsupported"


_SECTION_LABELS = {
    "deck": SourceSection.MAINBOARD,
    "mainboard": SourceSection.MAINBOARD,
    "commander": SourceSection.COMMANDER,
    "sideboard": SourceSection.SIDEBOARD,
    "maybeboard": SourceSection.MAYBEBOARD,
    "collection": SourceSection.COLLECTION,
    # A known heading with no PSL section: its rows are kept as unknown.
    "companion": SourceSection.UNKNOWN,
}


def section_from_label(label: str) -> SourceSection | None:
    """Map a source section label (text heading, CSV column value); None if unrecognized."""
    return _SECTION_LABELS.get(label.strip().casefold())


@dataclass(frozen=True, slots=True)
class ImportRow:
    line_number: int
    source_text: str
    quantity: int
    # None only when scryfall_id identifies the card; at least one is always set.
    card_name: str | None
    section: SourceSection
    set_code: str | None = None
    collector_number: str | None = None
    scryfall_id: UUID | None = None
    finish_hint: str | None = None
    # Informational only: must never control resolution or persistence.
    source_metadata: Mapping[str, str] = field(default_factory=lambda: MappingProxyType({}))


@dataclass(frozen=True, slots=True)
class RowIssue:
    line_number: int
    code: str
    message: str


@dataclass(frozen=True, slots=True)
class ParseResult:
    kind: ImportKind
    rows: tuple[ImportRow, ...]
    issues: tuple[RowIssue, ...] = ()
    # XLSX only: every worksheet as `(index, name)`, and the index of the one read.
    worksheets: tuple[tuple[int, str], ...] = ()
    worksheet: int | None = None


class _RowProblem(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def normalize_row(
    *,
    line_number: int,
    source_text: str,
    quantity: int,
    card_name: str | None,
    section: SourceSection,
    set_code: str | None = None,
    collector_number: str | None = None,
    scryfall_id: str | None = None,
    finish_hint: str | None = None,
    source_metadata: Mapping[str, str] | None = None,
) -> ImportRow | RowIssue:
    """Validate and normalize one parsed row; return a `RowIssue` instead of raising."""
    try:
        if quantity < 1:
            raise _RowProblem("import_invalid_quantity", "Quantity must be at least 1.")
        if quantity > limits.MAX_ROW_QUANTITY:
            raise _RowProblem(
                "import_quantity_too_large",
                f"Quantity must be {limits.MAX_ROW_QUANTITY:,} or fewer.",
            )
        card_id = _scryfall_id(scryfall_id)
        name = _optional_field(card_name)
        if name is None and card_id is None:
            raise _RowProblem(
                "import_missing_card_identity", "Card name or Scryfall ID is required."
            )
        return ImportRow(
            line_number=line_number,
            source_text=source_text[: limits.MAX_DIAGNOSTIC_CHARS],
            quantity=quantity,
            card_name=name,
            section=section,
            set_code=_optional_field(set_code, casefold=True),
            collector_number=_optional_field(collector_number),
            scryfall_id=card_id,
            finish_hint=_optional_field(finish_hint, casefold=True),
            source_metadata=MappingProxyType(
                {
                    key[: limits.MAX_DIAGNOSTIC_CHARS]: value[: limits.MAX_DIAGNOSTIC_CHARS]
                    for key, value in (source_metadata or {}).items()
                }
            ),
        )
    except _RowProblem as problem:
        return RowIssue(line_number=line_number, code=problem.code, message=problem.message)


def _optional_field(value: str | None, *, casefold: bool = False) -> str | None:
    normalized = (value or "").strip()
    if casefold:
        # Check the cap after folding: casefold can lengthen a string ("ß" -> "ss").
        normalized = normalized.casefold()
    if len(normalized) > limits.MAX_FIELD_CHARS:
        raise _RowProblem(
            "import_field_too_long",
            f"Fields must be {limits.MAX_FIELD_CHARS} characters or fewer.",
        )
    return normalized or None


# `UUID()` alone also accepts braces, "urn:uuid:", bare hex, moved hyphens and non-ASCII digits.
_CANONICAL_UUID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")


def _scryfall_id(value: str | None) -> UUID | None:
    stripped = (value or "").strip()
    if not stripped:
        return None
    if _CANONICAL_UUID.fullmatch(stripped) is None:
        raise _RowProblem("import_invalid_scryfall_id", "Scryfall ID is not a valid UUID.")
    return UUID(stripped)
