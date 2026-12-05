from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Self

from pydantic import BaseModel

from app.modules.cards.models import ScryfallSet
from app.modules.cards.services import CardSearchPage, CardSearchResult, SetSearchPage


class SearchPagination(BaseModel):
    limit: int
    offset: int
    has_more: bool


class CardSearchPagination(SearchPagination):
    total_count: int


class CardSetSummary(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    released_at: date | None
    icon_svg_uri: str | None
    # The set's top-level Scryfall parent, which the set filters group by; null until synced.
    group_code: str | None
    group_name: str | None

    @classmethod
    def from_set(cls, set_record: ScryfallSet) -> Self:
        return cls(
            id=set_record.id,
            code=set_record.code,
            name=set_record.name,
            released_at=set_record.released_at,
            icon_svg_uri=set_record.icon_svg_uri,
            group_code=set_record.group_code,
            group_name=set_record.group_name,
        )


class CardSearchItem(BaseModel):
    id: uuid.UUID
    name: str
    set: CardSetSummary
    collector_number: str
    rarity: str | None
    mana_cost: str | None
    cmc: Decimal | None
    type_line: str | None
    oracle_text: str | None
    power: str | None
    toughness: str | None
    colors: list[str]
    color_identity: list[str]
    keywords: list[str]
    layout: str | None
    image_uris: dict[str, object]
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
            mana_cost=card.mana_cost,
            cmc=card.cmc,
            type_line=card.type_line,
            oracle_text=card.oracle_text,
            power=card.power,
            toughness=card.toughness,
            colors=card.colors,
            color_identity=card.color_identity,
            keywords=card.keywords,
            layout=card.layout,
            image_uris=card.image_uris,
            finishes=card.finishes,
        )


class CardDetailResponse(BaseModel):
    card: CardSearchItem

    @classmethod
    def from_result(cls, result: CardSearchResult) -> Self:
        return cls(card=CardSearchItem.from_result(result))


class CardSearchResponse(BaseModel):
    items: list[CardSearchItem]
    pagination: SearchPagination

    @classmethod
    def from_page(cls, page: CardSearchPage) -> Self:
        return cls(
            items=[CardSearchItem.from_result(result) for result in page.results],
            pagination=SearchPagination(
                limit=page.limit,
                offset=page.offset,
                has_more=page.has_more,
            ),
        )


class GlobalCardSearchResponse(BaseModel):
    items: list[CardSearchItem]
    pagination: CardSearchPagination

    @classmethod
    def from_page(cls, page: CardSearchPage) -> Self:
        return cls(
            items=[CardSearchItem.from_result(result) for result in page.results],
            pagination=CardSearchPagination(
                limit=page.limit,
                offset=page.offset,
                has_more=page.has_more,
                total_count=page.total_count if page.total_count is not None else len(page.results),
            ),
        )


class SetSearchItem(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    set_type: str
    released_at: date | None
    card_count: int | None
    icon_svg_uri: str | None
    group_code: str | None
    group_name: str | None

    @classmethod
    def from_set(cls, set_record: ScryfallSet) -> Self:
        return cls(
            id=set_record.id,
            code=set_record.code,
            name=set_record.name,
            set_type=set_record.set_type,
            released_at=set_record.released_at,
            card_count=set_record.card_count,
            icon_svg_uri=set_record.icon_svg_uri,
            group_code=set_record.group_code,
            group_name=set_record.group_name,
        )


class SetSearchResponse(BaseModel):
    items: list[SetSearchItem]
    pagination: SearchPagination

    @classmethod
    def from_page(cls, page: SetSearchPage) -> Self:
        return cls(
            items=[SetSearchItem.from_set(set_record) for set_record in page.results],
            pagination=SearchPagination(
                limit=page.limit,
                offset=page.offset,
                has_more=page.has_more,
            ),
        )


__all__ = [
    "CardSearchItem",
    "CardSearchPagination",
    "CardSearchResponse",
    "CardSetSummary",
    "GlobalCardSearchResponse",
    "SearchPagination",
    "SetSearchItem",
    "SetSearchResponse",
]
