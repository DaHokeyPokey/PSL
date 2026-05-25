from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

from sqlalchemy import or_, select

from app.modules.cards.models import CardPrinting, ScryfallSet


class SearchDbSession(Protocol):
    async def execute(self, statement: object) -> Any:
        pass


@dataclass(frozen=True)
class CardSearchResult:
    card: CardPrinting
    set_record: ScryfallSet


@dataclass(frozen=True)
class CardSearchPage:
    results: list[CardSearchResult]
    limit: int
    offset: int
    has_more: bool


@dataclass(frozen=True)
class SetSearchPage:
    results: list[ScryfallSet]
    limit: int
    offset: int
    has_more: bool


def _normalized_query(query: str) -> str:
    return query.strip().casefold()


async def search_cards(
    db: SearchDbSession,
    *,
    query: str,
    limit: int,
    offset: int,
) -> CardSearchPage:
    normalized = _normalized_query(query)
    fetch_limit = limit + 1
    statement = (
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(
            CardPrinting.is_allowed_for_beta.is_(True),
            ScryfallSet.is_allowed_for_beta.is_(True),
            or_(
                CardPrinting.search_name.contains(normalized, autoescape=True),
                CardPrinting.collector_number.icontains(normalized, autoescape=True),
                ScryfallSet.code.icontains(normalized, autoescape=True),
                ScryfallSet.name.icontains(normalized, autoescape=True),
            ),
        )
        .order_by(
            CardPrinting.search_name.asc(),
            ScryfallSet.released_at.desc().nullslast(),
            CardPrinting.collector_number.asc(),
        )
        .limit(fetch_limit)
        .offset(offset)
    )
    result = await db.execute(statement)
    rows = result.all()
    return CardSearchPage(
        results=[
            CardSearchResult(card=card, set_record=set_record)
            for card, set_record in rows[:limit]
        ],
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
    )


async def search_sets(
    db: SearchDbSession,
    *,
    query: str,
    limit: int,
    offset: int,
) -> SetSearchPage:
    normalized = _normalized_query(query)
    fetch_limit = limit + 1
    statement = (
        select(ScryfallSet)
        .where(
            ScryfallSet.is_allowed_for_beta.is_(True),
            or_(
                ScryfallSet.code.icontains(normalized, autoescape=True),
                ScryfallSet.name.icontains(normalized, autoescape=True),
            ),
        )
        .order_by(
            ScryfallSet.released_at.desc().nullslast(),
            ScryfallSet.name.asc(),
        )
        .limit(fetch_limit)
        .offset(offset)
    )
    result = await db.execute(statement)
    sets = list(result.scalars().all())
    return SetSearchPage(
        results=sets[:limit],
        limit=limit,
        offset=offset,
        has_more=len(sets) > limit,
    )


__all__ = [
    "CardSearchPage",
    "CardSearchResult",
    "SetSearchPage",
    "SearchDbSession",
    "search_cards",
    "search_sets",
]
