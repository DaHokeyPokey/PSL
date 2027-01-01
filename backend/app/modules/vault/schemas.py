from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field

from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.cards.schemas import CardSetSummary, SearchPagination
from app.modules.seasons.shared import MAX_WEEK_NUMBER
from app.modules.vault.profile_vault import MAX_PROFILE_VAULT_QUANTITY
from app.modules.vault.services import (
    CardPoolBreakdownRow,
    CardPoolEntryResult,
    CardPoolPage,
    WeeklyAddCloses,
    WeeklyAddReopenings,
    WeeklyIntakeAllowance,
    WeeklyIntakeResult,
    WeeklySubmission,
    WeeklySubmissionItem,
)

EXPECTED_QUANTITY_DESCRIPTION = (
    "The owner's copies of the printing in this finish as the page showed them, 0 for none; a save "
    "from any other count, or with none, is refused with 409 card_pool_entry_stale (#970)."
)


class CardPoolEntryUpdateRequest(BaseModel):
    model_config = ConfigDict(use_enum_values=False)

    owner_user_id: uuid.UUID | None = None
    card_printing_id: uuid.UUID
    finish: CardFinish = CardFinish.NONFOIL
    quantity: int = Field(ge=0, le=MAX_PROFILE_VAULT_QUANTITY)
    # Optional only in the schema: a save without it is refused like an old one (409), as the
    # rules save's rules_version is (#969).
    expected_quantity: int | None = Field(default=None, description=EXPECTED_QUANTITY_DESCRIPTION)


class CommissionerWeeklyAdjustmentRequest(BaseModel):
    model_config = ConfigDict(use_enum_values=False)

    week_number: int = Field(ge=1, le=MAX_WEEK_NUMBER)
    card_printing_id: uuid.UUID
    finish: CardFinish = CardFinish.NONFOIL
    quantity_delta: int = Field(ge=-MAX_PROFILE_VAULT_QUANTITY, le=MAX_PROFILE_VAULT_QUANTITY)
    owner_user_id: uuid.UUID


class WeeklyAddReopenRequest(BaseModel):
    owner_user_id: uuid.UUID
    week_number: int = Field(ge=1, le=MAX_WEEK_NUMBER)


class WeeklySubmissionItemRequest(BaseModel):
    model_config = ConfigDict(use_enum_values=False)

    card_printing_id: uuid.UUID
    finish: CardFinish = CardFinish.NONFOIL
    quantity: int = Field(ge=0)


class WeeklySubmissionRequest(BaseModel):
    items: list[WeeklySubmissionItemRequest]
    week_number: int = Field(ge=1, le=MAX_WEEK_NUMBER)
    # The version of the picks the list was built on; picks changed since refuse the save (409).
    # Optional for older clients. A SHA-256 hex digest is 64 characters.
    version: str | None = Field(default=None, max_length=64)


class CardPoolFinishChangeRequest(BaseModel):
    model_config = ConfigDict(use_enum_values=False)

    card_printing_id: uuid.UUID
    from_finish: CardFinish
    to_finish: CardFinish
    quantity: int = Field(ge=1)


class CardPoolCardSummary(BaseModel):
    id: uuid.UUID
    name: str
    set: CardSetSummary
    collector_number: str
    rarity: str | None
    mana_cost: str | None
    cmc: Decimal | None
    # The saved colors the color filters read, never worked out from the mana cost (#835).
    colors: list[str]
    type_line: str | None
    oracle_text: str | None
    image_uris: dict[str, object]
    # The printing's finishes, so a pick or pool card can change to another one (#334).
    finishes: list[str]

    @classmethod
    def from_result(cls, result: CardPoolEntryResult) -> Self:
        return cls.from_card_set(card=result.card, set_record=result.set_record)

    @classmethod
    def from_card_set(cls, *, card: CardPrinting, set_record: ScryfallSet) -> Self:
        return cls(
            id=card.id,
            name=card.name,
            set=CardSetSummary.from_set(set_record),
            collector_number=card.collector_number,
            rarity=card.rarity,
            mana_cost=card.mana_cost,
            cmc=card.cmc,
            colors=card.colors,
            type_line=card.type_line,
            oracle_text=card.oracle_text,
            image_uris=card.image_uris,
            finishes=card.finishes,
        )


class CardPoolEntryResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    season_id: uuid.UUID
    owner_user_id: uuid.UUID
    card: CardPoolCardSummary
    finish: CardFinish
    quantity: int
    updated_at: datetime
    # One copy of a season basic land every pool includes: not stored, counted or editable (#333).
    included_basic_land: bool = False

    @classmethod
    def from_result(cls, result: CardPoolEntryResult) -> Self:
        entry = result.entry
        return cls(
            id=entry.id,
            season_id=entry.season_id,
            owner_user_id=entry.user_id,
            card=CardPoolCardSummary.from_result(result),
            finish=entry.finish,
            quantity=entry.quantity,
            updated_at=entry.updated_at,
            included_basic_land=result.included_basic_land,
        )


class CardPoolOwnerResponse(BaseModel):
    id: uuid.UUID
    username: str
    display_name: str | None


class CardPoolDetailResponse(BaseModel):
    season_id: uuid.UUID
    owner: CardPoolOwnerResponse
    items: list[CardPoolEntryResponse]
    pagination: SearchPagination

    @classmethod
    def from_page(cls, page: CardPoolPage) -> Self:
        return cls(
            season_id=page.season.id,
            owner=CardPoolOwnerResponse(
                id=page.owner.id,
                username=page.owner.username,
                display_name=page.owner.display_name,
            ),
            items=[CardPoolEntryResponse.from_result(result) for result in page.results],
            pagination=SearchPagination(
                limit=page.limit,
                offset=page.offset,
                has_more=page.has_more,
            ),
        )


class CardPoolEntryEnvelope(BaseModel):
    entry: CardPoolEntryResponse

    @classmethod
    def from_result(cls, result: CardPoolEntryResult) -> Self:
        return cls(entry=CardPoolEntryResponse.from_result(result))


class CardPoolFinishChangeEnvelope(BaseModel):
    from_entry: CardPoolEntryResponse
    to_entry: CardPoolEntryResponse

    @classmethod
    def from_results(cls, from_result: CardPoolEntryResult, to_result: CardPoolEntryResult) -> Self:
        return cls(
            from_entry=CardPoolEntryResponse.from_result(from_result),
            to_entry=CardPoolEntryResponse.from_result(to_result),
        )


class WeeklyIntakeResponse(BaseModel):
    id: uuid.UUID
    week_number: int
    quantity_delta: int
    entry_type: str
    created_at: datetime


class WeeklyIntakeOpenWeekResponse(BaseModel):
    # The stored week: 1 is Pre-Week 1, N + 1 is Week N (#451).
    week_number: int
    # When the week locks, if known (#527): None until the player's next match has an agreed
    # date or time, and while only catch-up or the commissioner's reopening keeps it open.
    closes_at: datetime | None
    closes_with: WeeklyAddCloses
    eligible: bool
    submitted_cards: int


class WeeklyIntakeLockedWeekResponse(BaseModel):
    # A week that opened and has locked: the Weekly Add shows it read-only (#527).
    week_number: int
    submitted_cards: int


class WeeklyIntakeAllowanceResponse(BaseModel):
    week_number: int
    allowance_cards: int
    submitted_cards: int
    remaining_cards: int
    season_card_cap: int
    season_submitted_cards: int
    season_remaining_cards: int
    eligible: bool
    bye_cards: int
    open_weeks: list[WeeklyIntakeOpenWeekResponse]
    locked_weeks: list[WeeklyIntakeLockedWeekResponse]

    @classmethod
    def from_result(cls, result: WeeklyIntakeAllowance) -> Self:
        return cls(
            week_number=result.week_number,
            allowance_cards=result.allowance_cards,
            submitted_cards=result.submitted_cards,
            remaining_cards=result.remaining_cards,
            season_card_cap=result.season_card_cap,
            season_submitted_cards=result.season_submitted_cards,
            season_remaining_cards=result.season_remaining_cards,
            eligible=result.eligible,
            bye_cards=result.bye_cards,
            open_weeks=[
                WeeklyIntakeOpenWeekResponse(
                    week_number=week.week_number,
                    closes_at=week.closes_at,
                    closes_with=week.closes_with,
                    eligible=week.eligible,
                    submitted_cards=week.submitted_cards,
                )
                for week in result.open_weeks
            ],
            locked_weeks=[
                WeeklyIntakeLockedWeekResponse(
                    week_number=week.week_number, submitted_cards=week.submitted_cards
                )
                for week in result.locked_weeks
            ],
        )


class WeeklyIntakeAllowanceEnvelope(BaseModel):
    allowance: WeeklyIntakeAllowanceResponse

    @classmethod
    def from_result(cls, result: WeeklyIntakeAllowance) -> Self:
        return cls(allowance=WeeklyIntakeAllowanceResponse.from_result(result))


class WeeklySubmissionItemResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    card: CardPoolCardSummary
    finish: CardFinish
    quantity: int

    @classmethod
    def from_result(cls, result: WeeklySubmissionItem) -> Self:
        return cls(
            card=CardPoolCardSummary.from_card_set(
                card=result.card,
                set_record=result.set_record,
            ),
            finish=result.finish,
            quantity=result.quantity,
        )


class WeeklySubmissionResponse(BaseModel):
    week_number: int
    items: list[WeeklySubmissionItemResponse]
    allowance: WeeklyIntakeAllowanceResponse
    version: str

    @classmethod
    def from_result(cls, result: WeeklySubmission) -> Self:
        return cls(
            week_number=result.week_number,
            items=[WeeklySubmissionItemResponse.from_result(item) for item in result.items],
            allowance=WeeklyIntakeAllowanceResponse.from_result(result.allowance),
            version=result.version,
        )


class WeeklySubmissionEnvelope(BaseModel):
    submission: WeeklySubmissionResponse

    @classmethod
    def from_result(cls, result: WeeklySubmission) -> Self:
        return cls(submission=WeeklySubmissionResponse.from_result(result))


class SeasonDeckChangeResponse(BaseModel):
    deck_id: uuid.UUID
    deck_name: str
    kind: Literal["replaced", "removed"]
    card_name: str
    from_card_printing_id: uuid.UUID
    to_card_printing_id: uuid.UUID | None
    count: int


class WeeklySubmissionSaveEnvelope(WeeklySubmissionEnvelope):
    # The season deck copies the save moved to another printing or took out (#335).
    deck_changes: list[SeasonDeckChangeResponse]

    @classmethod
    def from_result(cls, result: WeeklySubmission) -> Self:
        return cls(
            submission=WeeklySubmissionResponse.from_result(result),
            deck_changes=[
                SeasonDeckChangeResponse.model_validate(change, from_attributes=True)
                for change in result.deck_changes
            ],
        )


class WeeklyIntakeEnvelope(BaseModel):
    intake: WeeklyIntakeResponse
    entry: CardPoolEntryResponse

    @classmethod
    def from_result(cls, result: WeeklyIntakeResult) -> Self:
        intake = result.intake_entry
        return cls(
            intake=WeeklyIntakeResponse(
                id=intake.id,
                week_number=intake.week_number,
                quantity_delta=intake.quantity_delta,
                entry_type=intake.entry_type,
                created_at=intake.created_at,
            ),
            entry=CardPoolEntryResponse.from_result(
                CardPoolEntryResult(
                    entry=result.pool_entry,
                    card=result.card,
                    set_record=result.set_record,
                )
            ),
        )


class CardPoolResponse(BaseModel):
    pool: CardPoolDetailResponse

    @classmethod
    def from_page(cls, page: CardPoolPage) -> Self:
        return cls(pool=CardPoolDetailResponse.from_page(page))


class WeeklyAddReopeningResponse(BaseModel):
    owner: CardPoolOwnerResponse
    week_number: int
    reopened_at: datetime


class WeeklyAddReopeningsResponse(BaseModel):
    season_id: uuid.UUID
    # Every reopened week of the season, oldest first (#871).
    reopenings: list[WeeklyAddReopeningResponse]
    # The chosen player's weeks a commissioner can reopen; empty without a player.
    locked_weeks: list[int]


class WeeklyAddReopeningsEnvelope(BaseModel):
    weekly_reopenings: WeeklyAddReopeningsResponse

    @classmethod
    def from_result(cls, result: WeeklyAddReopenings) -> Self:
        return cls(
            weekly_reopenings=WeeklyAddReopeningsResponse.model_validate(
                result, from_attributes=True
            )
        )


class CardPoolBreakdownPlayerResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    user_id: uuid.UUID
    common: int
    uncommon: int
    rare: int
    mythic: int
    total: int
    packs_earned: int = Field(
        description=(
            "Packs earned through the week: the initial packs, each final result's packs and a "
            "pack per bye, as the Weekly Add allows them, up to the season's packs."
        )
    )
    season_pack_count: int


class CardPoolBreakdownEnvelope(BaseModel):
    players: list[CardPoolBreakdownPlayerResponse]

    @classmethod
    def from_rows(cls, rows: list[CardPoolBreakdownRow]) -> Self:
        return cls(players=[CardPoolBreakdownPlayerResponse.model_validate(row) for row in rows])


__all__ = [
    "CardPoolBreakdownEnvelope",
    "CardPoolBreakdownPlayerResponse",
    "CardPoolCardSummary",
    "CardPoolDetailResponse",
    "CardPoolEntryEnvelope",
    "CardPoolEntryResponse",
    "CardPoolEntryUpdateRequest",
    "CardPoolFinishChangeEnvelope",
    "CardPoolFinishChangeRequest",
    "CardPoolOwnerResponse",
    "CardPoolResponse",
    "CommissionerWeeklyAdjustmentRequest",
    "SeasonDeckChangeResponse",
    "WeeklyAddReopenRequest",
    "WeeklyAddReopeningResponse",
    "WeeklyAddReopeningsEnvelope",
    "WeeklyAddReopeningsResponse",
    "WeeklyIntakeAllowanceEnvelope",
    "WeeklyIntakeAllowanceResponse",
    "WeeklyIntakeEnvelope",
    "WeeklyIntakeResponse",
    "WeeklySubmissionEnvelope",
    "WeeklySubmissionItemRequest",
    "WeeklySubmissionItemResponse",
    "WeeklySubmissionRequest",
    "WeeklySubmissionResponse",
    "WeeklySubmissionSaveEnvelope",
]
