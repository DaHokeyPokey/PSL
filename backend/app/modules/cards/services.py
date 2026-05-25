from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any, Protocol, cast

from sqlalchemy import or_, select

from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.leagues.models import League, LeagueMembership, LeagueMembershipStatus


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


class SelectedSetBrowseServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class SelectedSetBrowseNotFoundError(SelectedSetBrowseServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=404, code="league_not_found", message="League not found.")


def _normalized_query(query: str) -> str:
    return query.strip().casefold()


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


async def _load_league(db: SearchDbSession, *, league_id: uuid.UUID) -> League | None:
    result = await db.execute(select(League).where(League.id == league_id))
    return cast(League | None, result.scalars().first())


async def _load_active_membership(
    db: SearchDbSession,
    *,
    league_id: uuid.UUID,
    user_id: uuid.UUID,
) -> LeagueMembership | None:
    result = await db.execute(
        select(LeagueMembership).where(
            LeagueMembership.league_id == league_id,
            LeagueMembership.user_id == user_id,
            LeagueMembership.status == LeagueMembershipStatus.ACTIVE,
        )
    )
    return cast(LeagueMembership | None, result.scalars().first())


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


async def search_selected_set_cards(
    db: SearchDbSession,
    *,
    league_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    query: str | None,
    limit: int,
    offset: int,
) -> CardSearchPage:
    league = await _load_league(db, league_id=league_id)
    if league is None:
        raise SelectedSetBrowseNotFoundError()

    if not _is_admin(actor_global_roles):
        membership = await _load_active_membership(
            db,
            league_id=league.id,
            user_id=actor_user_id,
        )
        if membership is None:
            raise SelectedSetBrowseNotFoundError()

    fetch_limit = limit + 1
    statement = (
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(
            CardPrinting.set_id == league.selected_set_id,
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
