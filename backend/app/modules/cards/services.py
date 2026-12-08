from __future__ import annotations

import uuid
from dataclasses import dataclass
from decimal import Decimal
from enum import StrEnum
from typing import Any, Protocol, cast

from sqlalchemy import Integer, case, func, or_, select
from sqlalchemy.orm import aliased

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
    total_count: int | None = None


class CardSearchOrder(StrEnum):
    NAME_ASC = "name_asc"
    NAME_DESC = "name_desc"
    COLLECTOR_NUMBER_ASC = "collector_number_asc"
    COLLECTOR_NUMBER_DESC = "collector_number_desc"
    MANA_ASC = "mana_asc"
    MANA_DESC = "mana_desc"
    RARITY_ASC = "rarity_asc"
    RARITY_DESC = "rarity_desc"


@dataclass(frozen=True)
class CardSearchFilters:
    set_query: str | None = None
    set_codes: tuple[str, ...] = ()
    colors: tuple[str, ...] = ()
    rarities: tuple[str, ...] = ()
    mana_values: tuple[Decimal, ...] = ()
    mana_value_min: Decimal | None = None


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


def _rarity_rank() -> Any:
    return case(
        (CardPrinting.rarity == "common", 1),
        (CardPrinting.rarity == "uncommon", 2),
        (CardPrinting.rarity == "rare", 3),
        (CardPrinting.rarity == "mythic", 4),
        else_=None,
    )


def _collector_number_rank() -> Any:
    return func.nullif(
        func.regexp_replace(CardPrinting.collector_number, r"\D.*$", ""),
        "",
    ).cast(Integer)


def _card_search_order_by(order: CardSearchOrder) -> tuple[Any, ...]:
    release_tiebreaker = ScryfallSet.released_at.desc().nullslast()
    number_tiebreaker = CardPrinting.collector_number.asc()
    display_name_asc = CardPrinting.name.collate("C").asc()
    display_name_desc = CardPrinting.name.collate("C").desc()
    name_tiebreaker = display_name_asc
    collector_number_rank = _collector_number_rank()
    # Searches are paged, so the sort ends on a unique key or a tied row can show twice.
    id_tiebreaker = CardPrinting.id.asc()

    match order:
        case CardSearchOrder.NAME_DESC:
            return (display_name_desc, release_tiebreaker, number_tiebreaker, id_tiebreaker)
        case CardSearchOrder.COLLECTOR_NUMBER_ASC:
            return (
                collector_number_rank.asc().nullslast(),
                number_tiebreaker,
                name_tiebreaker,
                release_tiebreaker,
                id_tiebreaker,
            )
        case CardSearchOrder.COLLECTOR_NUMBER_DESC:
            return (
                collector_number_rank.desc().nullslast(),
                CardPrinting.collector_number.desc(),
                name_tiebreaker,
                release_tiebreaker,
                id_tiebreaker,
            )
        case CardSearchOrder.MANA_ASC:
            return (
                CardPrinting.cmc.asc().nullslast(),
                name_tiebreaker,
                release_tiebreaker,
                id_tiebreaker,
            )
        case CardSearchOrder.MANA_DESC:
            return (
                CardPrinting.cmc.desc().nullslast(),
                name_tiebreaker,
                release_tiebreaker,
                id_tiebreaker,
            )
        case CardSearchOrder.RARITY_ASC:
            return (
                _rarity_rank().asc().nullslast(),
                name_tiebreaker,
                release_tiebreaker,
                id_tiebreaker,
            )
        case CardSearchOrder.RARITY_DESC:
            return (
                _rarity_rank().desc().nullslast(),
                name_tiebreaker,
                release_tiebreaker,
                id_tiebreaker,
            )
        case _:
            return (display_name_asc, release_tiebreaker, number_tiebreaker, id_tiebreaker)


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
    order: CardSearchOrder = CardSearchOrder.NAME_ASC,
    limit: int,
    offset: int,
) -> CardSearchPage:
    normalized = _normalized_query(query) if query is not None else None
    active_filters = filters or CardSearchFilters()
    fetch_limit = limit + 1
    conditions: list[Any] = [
        CardPrinting.is_allowed_for_beta.is_(True),
        ScryfallSet.is_allowed_for_beta.is_(True),
    ]
    if normalized is not None:
        conditions.append(CardPrinting.search_name.contains(normalized, autoescape=True))
    if active_filters.set_query is not None:
        normalized_set = _normalized_query(active_filters.set_query)
        conditions.append(
            or_(
                ScryfallSet.code.icontains(normalized_set, autoescape=True),
                ScryfallSet.name.icontains(normalized_set, autoescape=True),
            )
        )
    if active_filters.set_codes:
        conditions.append(ScryfallSet.code.in_(active_filters.set_codes))
    if active_filters.colors:
        color_conditions = [
            CardPrinting.colors == cast(list[str], [])
            if color == "C"
            else CardPrinting.colors.contains([color])
            for color in active_filters.colors
        ]
        conditions.append(
            or_(*color_conditions)
        )
    if active_filters.rarities:
        conditions.append(CardPrinting.rarity.in_(active_filters.rarities))
    if active_filters.mana_values and active_filters.mana_value_min is not None:
        conditions.append(
            or_(
                CardPrinting.cmc.in_(active_filters.mana_values),
                CardPrinting.cmc >= active_filters.mana_value_min,
            )
        )
    elif active_filters.mana_values:
        conditions.append(CardPrinting.cmc.in_(active_filters.mana_values))
    elif active_filters.mana_value_min is not None:
        conditions.append(CardPrinting.cmc >= active_filters.mana_value_min)
    statement = (
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(*conditions)
        .order_by(*_card_search_order_by(order))
        .limit(fetch_limit)
        .offset(offset)
    )
    count_statement = (
        select(func.count())
        .select_from(CardPrinting)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(*conditions)
    )
    result = await db.execute(statement)
    count_result = await db.execute(count_statement)
    rows = result.all()
    return CardSearchPage(
        results=[
            CardSearchResult(card=card, set_record=set_record)
            for card, set_record in rows[:limit]
        ],
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
        total_count=int(count_result.scalar_one()),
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
        # The number's digits first, as card search does: 1, 2, 10, not 1, 10, 2.
        .order_by(
            _collector_number_rank().asc().nullslast(),
            CardPrinting.collector_number.asc(),
            CardPrinting.id.asc(),
        )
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
    query: str | None,
    limit: int,
    offset: int,
) -> SetSearchPage:
    fetch_limit = limit + 1
    statement = (
        select(ScryfallSet)
        .where(ScryfallSet.is_allowed_for_beta.is_(True))
        .order_by(
            ScryfallSet.released_at.desc().nullslast(),
            ScryfallSet.name.asc(),
            ScryfallSet.id.asc(),
        )
        .limit(fetch_limit)
        .offset(offset)
    )
    if query is not None:
        normalized = _normalized_query(query)
        statement = statement.where(
            or_(
                ScryfallSet.code.icontains(normalized, autoescape=True),
                ScryfallSet.name.icontains(normalized, autoescape=True),
            ),
        )
    result = await db.execute(statement)
    sets = list(result.scalars().all())
    return SetSearchPage(
        results=sets[:limit],
        limit=limit,
        offset=offset,
        has_more=len(sets) > limit,
    )


# The deck check's basic land test (decks.profile_decks._is_basic_land). Snow basics say
# "Basic Snow Land", so they stay out.
def _basic_land_printing() -> Any:
    return CardPrinting.type_line.icontains("basic land")


# A fallback set's basic lands also need card search's allowed-printing filter; a season's
# own sets count as held, in play or not (D-118).
def _allowed_basic_land_printing() -> tuple[Any, ...]:
    return (_basic_land_printing(), CardPrinting.is_allowed_for_beta.is_(True))


async def load_included_basic_land_fallback_set(
    db: SearchDbSession,
    *,
    season_set_ids: set[uuid.UUID],
    primary_set_id: uuid.UUID | None,
) -> ScryfallSet | None:
    """The set a season's included basic lands come from when none of its sets has any (#333).

    The most recent core or expansion paper set released on or before the primary set.
    """
    if primary_set_id is None:
        return None
    own_basic_land = await db.execute(
        select(CardPrinting.id)
        .where(CardPrinting.set_id.in_(season_set_ids), _basic_land_printing())
        .limit(1)
    )
    if own_basic_land.scalars().first() is not None:
        return None
    primary_set = aliased(ScryfallSet)
    result = await db.execute(
        select(ScryfallSet)
        .where(
            ScryfallSet.set_type.in_(("core", "expansion")),
            ScryfallSet.digital.is_(False),
            ScryfallSet.is_allowed_for_beta.is_(True),
            ScryfallSet.released_at
            <= select(primary_set.released_at)
            .where(primary_set.id == primary_set_id)
            .scalar_subquery(),
            select(CardPrinting.id)
            .where(CardPrinting.set_id == ScryfallSet.id, *_allowed_basic_land_printing())
            .exists(),
        )
        .order_by(ScryfallSet.released_at.desc(), ScryfallSet.code.asc())
        .limit(1)
    )
    return cast(ScryfallSet | None, result.scalars().first())


async def load_included_basic_lands(
    db: SearchDbSession,
    *,
    season_set_ids: set[uuid.UUID],
    primary_set_id: uuid.UUID | None,
) -> list[CardSearchResult]:
    """Every basic land printing a season's pools include one copy of (#333)."""
    fallback_set = await load_included_basic_land_fallback_set(
        db, season_set_ids=season_set_ids, primary_set_id=primary_set_id
    )
    set_ids = season_set_ids if fallback_set is None else {fallback_set.id}
    if not set_ids:
        return []
    # The fallback set itself was picked in play above.
    printing_filter = (
        (_basic_land_printing(),) if fallback_set is None else _allowed_basic_land_printing()
    )
    result = await db.execute(
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(CardPrinting.set_id.in_(set_ids), *printing_filter)
        .order_by(
            CardPrinting.search_name.asc(),
            CardPrinting.collector_number.asc(),
            CardPrinting.id.asc(),
        )
    )
    return [
        CardSearchResult(card=card, set_record=set_record) for card, set_record in result.all()
    ]


__all__ = [
    "CardSearchFilters",
    "CardSearchOrder",
    "CardSearchPage",
    "CardSearchResult",
    "SelectedSetBrowseNotFoundError",
    "SelectedSetBrowseServiceError",
    "SetSearchPage",
    "SearchDbSession",
    "load_included_basic_land_fallback_set",
    "load_included_basic_lands",
    "search_cards",
    "search_selected_set_cards",
    "search_sets",
]
