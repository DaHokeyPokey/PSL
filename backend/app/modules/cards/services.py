from __future__ import annotations

import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Protocol, cast

from sqlalchemy import or_, select

from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.seasons.models import Season, SeasonParticipant, SeasonParticipantStatus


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
class CardSearchFilters:
    set_query: str | None = None
    colors: tuple[str, ...] = ()
    rarity: str | None = None
    mana_value: Decimal | None = None


@dataclass(frozen=True)
class SetSearchPage:
    results: list[ScryfallSet]
    limit: int
    offset: int
    has_more: bool


class SelectedSetBrowseServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class SelectedSetBrowseNotFoundError(SelectedSetBrowseServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=404, code="season_not_found", message="Season not found.")


def _normalized_query(query: str) -> str:
    return query.strip().casefold()


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


async def _load_season(db: SearchDbSession, *, season_id: uuid.UUID) -> Season | None:
    result = await db.execute(select(Season).where(Season.id == season_id))
    return cast(Season | None, result.scalars().first())


async def _load_active_membership(
    db: SearchDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> SeasonParticipant | None:
    result = await db.execute(
        select(SeasonParticipant).where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.user_id == user_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
    )
    return cast(SeasonParticipant | None, result.scalars().first())


async def search_cards(
    db: SearchDbSession,
    *,
    query: str | None,
    filters: CardSearchFilters | None = None,
    limit: int,
    offset: int,
) -> CardSearchPage:
    normalized = _normalized_query(query) if query is not None else None
    active_filters = filters or CardSearchFilters()
    fetch_limit = limit + 1
    statement = (
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(
            CardPrinting.is_allowed_for_beta.is_(True),
            ScryfallSet.is_allowed_for_beta.is_(True),
        )
        .order_by(
            CardPrinting.search_name.asc(),
            ScryfallSet.released_at.desc().nullslast(),
            CardPrinting.collector_number.asc(),
        )
        .limit(fetch_limit)
        .offset(offset)
    )
    if normalized is not None:
        statement = statement.where(
            or_(
                CardPrinting.search_name.contains(normalized, autoescape=True),
                CardPrinting.collector_number.icontains(normalized, autoescape=True),
                ScryfallSet.code.icontains(normalized, autoescape=True),
                ScryfallSet.name.icontains(normalized, autoescape=True),
            )
        )
    if active_filters.set_query is not None:
        normalized_set = _normalized_query(active_filters.set_query)
        statement = statement.where(
            or_(
                ScryfallSet.code.icontains(normalized_set, autoescape=True),
                ScryfallSet.name.icontains(normalized_set, autoescape=True),
            )
        )
    if active_filters.colors:
        statement = statement.where(
            or_(*(CardPrinting.colors.contains([color]) for color in active_filters.colors))
        )
    if active_filters.rarity is not None:
        statement = statement.where(CardPrinting.rarity == active_filters.rarity)
    if active_filters.mana_value is not None:
        statement = statement.where(CardPrinting.cmc == active_filters.mana_value)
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


async def search_selected_set_cards(
    db: SearchDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    query: str | None,
    limit: int,
    offset: int,
) -> CardSearchPage:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SelectedSetBrowseNotFoundError()

    if not _is_admin(actor_global_roles):
        membership = await _load_active_membership(
            db,
            season_id=season.id,
            user_id=actor_user_id,
        )
        if membership is None:
            raise SelectedSetBrowseNotFoundError()

    fetch_limit = limit + 1
    statement = (
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(
            CardPrinting.set_id == season.selected_set_id,
            CardPrinting.is_allowed_for_beta.is_(True),
            ScryfallSet.is_allowed_for_beta.is_(True),
        )
        .order_by(CardPrinting.collector_number.asc(), CardPrinting.search_name.asc())
        .limit(fetch_limit)
        .offset(offset)
    )
    if query is not None:
        normalized = _normalized_query(query)
        statement = statement.where(
            or_(
                CardPrinting.search_name.contains(normalized, autoescape=True),
                CardPrinting.collector_number.icontains(normalized, autoescape=True),
                CardPrinting.name.icontains(normalized, autoescape=True),
            )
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
    "CardSearchFilters",
    "CardSearchPage",
    "CardSearchResult",
    "SelectedSetBrowseNotFoundError",
    "SelectedSetBrowseServiceError",
    "SetSearchPage",
    "SearchDbSession",
    "search_cards",
    "search_selected_set_cards",
    "search_sets",
]
