from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Self

from pydantic import BaseModel, ConfigDict, Field

from app.modules.cards.models import CardFinish
from app.modules.cards.schemas import CardSetSummary, SearchPagination
from app.modules.vault.services import CardPoolEntryResult, CardPoolPage, WeeklyIntakeResult


class CardPoolEntryUpdateRequest(BaseModel):
    model_config = ConfigDict(use_enum_values=False)

    owner_user_id: uuid.UUID | None = None
    card_printing_id: uuid.UUID
    finish: CardFinish = CardFinish.NONFOIL
    quantity: int = Field(ge=0)


class WeeklyIntakeRequest(BaseModel):
    model_config = ConfigDict(use_enum_values=False)

    week_number: int = Field(ge=1)
    card_printing_id: uuid.UUID
    finish: CardFinish = CardFinish.NONFOIL
    quantity_delta: int


class CommissionerWeeklyAdjustmentRequest(WeeklyIntakeRequest):
    owner_user_id: uuid.UUID


class CardPoolCardSummary(BaseModel):
    id: uuid.UUID
    name: str
    set: CardSetSummary
    collector_number: str
    rarity: str | None
    mana_cost: str | None
    cmc: Decimal | None
    type_line: str | None
    oracle_text: str | None
    image_uris: dict[str, object]

    @classmethod
    def from_result(cls, result: CardPoolEntryResult) -> Self:
        card = result.card
        return cls(
            id=card.id,
            name=card.name,
            set=CardSetSummary.from_set(result.set_record),
            collector_number=card.collector_number,
            rarity=card.rarity,
            mana_cost=card.mana_cost,
            cmc=card.cmc,
            type_line=card.type_line,
            oracle_text=card.oracle_text,
            image_uris=card.image_uris,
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


class WeeklyIntakeResponse(BaseModel):
    id: uuid.UUID
    week_number: int
    quantity_delta: int
    entry_type: str
    created_at: datetime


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


__all__ = [
    "CardPoolCardSummary",
    "CardPoolDetailResponse",
    "CardPoolEntryEnvelope",
    "CardPoolEntryResponse",
    "CardPoolEntryUpdateRequest",
    "CardPoolOwnerResponse",
    "CardPoolResponse",
    "CommissionerWeeklyAdjustmentRequest",
    "WeeklyIntakeEnvelope",
    "WeeklyIntakeRequest",
    "WeeklyIntakeResponse",
]
