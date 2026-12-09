"""Import preview and commit API schemas (#111, AID-051; #112, AID-056; #113, AID-066)."""

from __future__ import annotations

import uuid
from collections import Counter
from collections.abc import Sequence
from enum import StrEnum
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field

from app.modules.cards.schemas import CardSetSummary
from app.modules.cards.services import CardSearchResult
from app.modules.decks.profile_decks import ProfileDeckImportItem
from app.modules.imports.domain import ImportDestination, ParseResult, RowIssue, SourceSection
from app.modules.imports.limits import MAX_DECK_CARDS
from app.modules.imports.resolution import RowResolution
from app.modules.imports.xlsx_parser import SheetChoice
from app.modules.vault.profile_vault import ProfileVaultImportItem


class ImportSourceFormat(StrEnum):
    TEXT = "text"
    TXT = "txt"
    CSV = "csv"
    TSV = "tsv"
    XLSX = "xlsx"


class ImportPreviewRowStatus(StrEnum):
    """A resolution status, or `parse_error` for a row the parser could not read."""

    EXACT = "exact"
    INFERRED = "inferred"
    AMBIGUOUS = "ambiguous"
    UNRESOLVED = "unresolved"
    UNSUPPORTED = "unsupported"
    PARSE_ERROR = "parse_error"


class ImportTextPreviewRequest(BaseModel):
    text: str
    destination: ImportDestination
    # Required for `season_weekly_add`, whose rows are matched to this season's sets.
    season_id: uuid.UUID | None = None


class ImportCommitRow(BaseModel):
    """A reviewed row: the PSL printing and how many copies to add.

    Card details and Vault quantities are never read from the client; the server
    reloads the printing and checks the bounds itself.
    """

    card_printing_id: uuid.UUID
    quantity: int
    # The preview row's line number, only echoed back to point at rejected rows.
    line_number: int | None = None
    finish_hint: str | None = Field(
        default=None,
        description=(
            "The preview row's finish hint. The copies go in that finish when the printing comes "
            "in it, else in its preferred finish: nonfoil, then foil, then etched."
        ),
    )

    def to_service_item(self) -> ProfileVaultImportItem:
        return ProfileVaultImportItem(
            card_printing_id=self.card_printing_id,
            quantity=self.quantity,
            line_number=self.line_number,
            finish_hint=self.finish_hint,
        )


class ImportCommitRequest(BaseModel):
    rows: list[ImportCommitRow]


class ImportDeckCommitRow(BaseModel):
    """A reviewed deck row: the PSL printing, how many copies, and its source section.

    The section only decides inclusion; card details are never read from the client.
    """

    card_printing_id: uuid.UUID
    quantity: int
    section: SourceSection = Field(
        description=(
            "Only `mainboard` and `commander` rows can be committed; commander rows count "
            "toward the deck. A row from any other section rejects the whole import."
        )
    )
    # The preview row's line number, only echoed back to point at rejected rows.
    line_number: int | None = None

    def to_service_item(self) -> ProfileDeckImportItem:
        return ProfileDeckImportItem(
            card_printing_id=self.card_printing_id,
            quantity=self.quantity,
            section=self.section,
            line_number=self.line_number,
        )


class ImportDeckCommitRequest(BaseModel):
    """A new Profile Deck's name and minimum size, as for any new deck, and its rows.

    Never a Collection (#283): those are made from the Vault, so the size stays required.
    """

    name: str = Field(min_length=1, max_length=120)
    minimum_legal_card_count: int = Field(ge=1, le=MAX_DECK_CARDS)
    rows: list[ImportDeckCommitRow]


class ImportPrintingSummary(BaseModel):
    id: uuid.UUID
    name: str
    set: CardSetSummary
    collector_number: str
    rarity: str | None
    finishes: list[str]

    @classmethod
    def from_result(cls, result: CardSearchResult) -> Self:
        card = result.card
        return cls(
            id=card.id,
            name=card.name,
            set=CardSetSummary.from_set(result.set_record),
            collector_number=card.collector_number,
            rarity=card.rarity,
            finishes=card.finishes,
        )


class ImportRowIssue(BaseModel):
    code: str
    message: str

    @classmethod
    def from_issue(cls, issue: RowIssue) -> Self:
        return cls(code=issue.code, message=issue.message)


class ImportWorksheet(BaseModel):
    index: int
    name: str


class ImportPreviewRow(BaseModel):
    # Defaults keep the builders short; every field is still always in the response.
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    # A parse error has only its line number and issue; the other row fields stay null.
    line_number: int
    status: ImportPreviewRowStatus
    issue: ImportRowIssue | None = None
    source_text: str | None = None
    quantity: int | None = None
    card_name: str | None = None
    section: SourceSection | None = None
    set_code: str | None = None
    collector_number: str | None = None
    scryfall_id: uuid.UUID | None = None
    finish_hint: str | None = None
    source_metadata: dict[str, str] = {}
    printing: ImportPrintingSummary | None = None
    # The index of the row's candidate printings in the preview's `candidate_sets`, or null
    # when it has none; rows with the same card share one set (#584).
    candidate_set: int | None = None
    candidate_count: int = 0

    @classmethod
    def from_resolution(cls, resolution: RowResolution, candidate_set: int | None) -> Self:
        row = resolution.row
        return cls(
            line_number=row.line_number,
            status=ImportPreviewRowStatus(resolution.status),
            issue=None if resolution.issue is None else ImportRowIssue.from_issue(resolution.issue),
            source_text=row.source_text,
            quantity=row.quantity,
            card_name=row.card_name,
            section=row.section,
            set_code=row.set_code,
            collector_number=row.collector_number,
            scryfall_id=row.scryfall_id,
            finish_hint=row.finish_hint,
            source_metadata=dict(row.source_metadata),
            printing=None
            if resolution.printing is None
            else ImportPrintingSummary.from_result(resolution.printing),
            candidate_set=candidate_set,
            candidate_count=resolution.candidate_count,
        )

    @classmethod
    def from_parse_issue(cls, issue: RowIssue) -> Self:
        return cls(
            line_number=issue.line_number,
            status=ImportPreviewRowStatus.PARSE_ERROR,
            issue=ImportRowIssue.from_issue(issue),
        )


class ImportPreviewCounts(BaseModel):
    exact: int = 0
    inferred: int = 0
    ambiguous: int = 0
    unresolved: int = 0
    unsupported: int = 0
    parse_error: int = 0


class ImportPreviewResponse(BaseModel):
    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    # `worksheet_required`: a workbook with several data sheets; resend with `worksheet`.
    status: Literal["ready", "worksheet_required"]
    destination: ImportDestination
    source_format: ImportSourceFormat
    filename: str | None
    # Informational only; no parser detects a provider yet, so it is always null.
    provider_hint: str | None = None
    # XLSX only. `worksheet_required` lists the sheets with data to choose from; a
    # ready preview lists every worksheet and the index of the one it read.
    worksheets: list[ImportWorksheet] = []
    selected_worksheet: int | None = None
    total_rows: int = 0
    counts: ImportPreviewCounts = ImportPreviewCounts()
    rows: list[ImportPreviewRow] = []
    # The ambiguous and inferred rows' candidate printings, in candidate order and at most
    # 20 each, listed once per card however many rows name it (#584).
    candidate_sets: list[list[ImportPrintingSummary]] = []

    @classmethod
    def worksheet_required(
        cls, *, destination: ImportDestination, filename: str | None, choice: SheetChoice
    ) -> Self:
        return cls(
            status="worksheet_required",
            destination=destination,
            source_format=ImportSourceFormat.XLSX,
            filename=filename,
            worksheets=[ImportWorksheet(index=index, name=name) for index, name in choice.sheets],
        )

    @classmethod
    def ready(
        cls,
        *,
        destination: ImportDestination,
        source_format: ImportSourceFormat,
        filename: str | None,
        parsed: ParseResult,
        resolutions: Sequence[RowResolution],
    ) -> Self:
        # Rows that share a match share its candidates, so each set gets one index.
        set_indexes: dict[tuple[CardSearchResult, ...], int] = {}
        for resolution in resolutions:
            if resolution.candidates:
                set_indexes.setdefault(resolution.candidates, len(set_indexes))
        rows = sorted(
            [
                *(
                    ImportPreviewRow.from_resolution(r, set_indexes.get(r.candidates))
                    for r in resolutions
                ),
                *(ImportPreviewRow.from_parse_issue(issue) for issue in parsed.issues),
            ],
            key=lambda row: row.line_number,
        )
        counts = Counter(row.status.value for row in rows)
        return cls(
            status="ready",
            destination=destination,
            source_format=source_format,
            filename=filename,
            worksheets=[
                ImportWorksheet(index=index, name=name) for index, name in parsed.worksheets
            ],
            selected_worksheet=parsed.worksheet,
            total_rows=len(rows),
            counts=ImportPreviewCounts(**counts),
            rows=rows,
            candidate_sets=[
                [ImportPrintingSummary.from_result(c) for c in candidates]
                for candidates in set_indexes
            ],
        )


class ImportPreviewEnvelope(BaseModel):
    preview: ImportPreviewResponse
