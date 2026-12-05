from __future__ import annotations

import uuid
from decimal import Decimal, InvalidOperation
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status

from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards import services as card_services
from app.modules.cards.schemas import (
    CardDetailResponse,
    GlobalCardSearchResponse,
    SetSearchResponse,
)

router = APIRouter(prefix="/cards", tags=["cards"])

_ALLOWED_COLOR_FILTERS = frozenset({"W", "U", "B", "R", "G", "C"})
_MAX_CARD_SEARCH_OFFSET = 100_000


def _validation_error() -> ApiError:
    return ApiError(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        code="validation_error",
        message="Request validation failed.",
    )


def _normalize_query(query: str | None) -> str | None:
    if query is None:
        return None
    normalized = query.strip()
    return normalized or None


def _normalize_required_query(query: str) -> str:
    normalized = _normalize_query(query)
    if normalized is None:
        raise _validation_error()
    return normalized


def _normalize_optional_text(value: str | None) -> str | None:
    normalized = value.strip() if value is not None else ""
    return normalized or None


def _normalize_set_codes(value: str | None) -> tuple[str, ...]:
    if value is None:
        return ()
    set_codes: list[str] = []
    for raw_code in value.split(","):
        set_code = raw_code.strip().casefold()
        if set_code and set_code not in set_codes:
            set_codes.append(set_code)
    return tuple(set_codes)


def _normalize_rarities(value: str | None) -> tuple[str, ...]:
    if value is None:
        return ()
    rarities: list[str] = []
    for raw_rarity in value.split(","):
        rarity = raw_rarity.strip().casefold()
        if not rarity:
            continue
        if rarity not in rarities:
            rarities.append(rarity)
    return tuple(rarities)


def _normalize_mana_values(value: str | None) -> tuple[tuple[Decimal, ...], Decimal | None]:
    if value is None:
        return (), None

    exact_values: list[Decimal] = []
    minimum_value: Decimal | None = None
    for raw_value in value.split(","):
        normalized = raw_value.strip()
        if not normalized:
            continue
        if normalized == "10+":
            minimum_value = Decimal("10")
            continue
        try:
            mana_value = Decimal(normalized)
        except InvalidOperation as error:
            raise _validation_error() from error
        if not mana_value.is_finite() or mana_value < 0 or mana_value > 30:
            raise _validation_error()
        if mana_value not in exact_values:
            exact_values.append(mana_value)
    return tuple(exact_values), minimum_value


def _normalize_colors(value: str | None) -> tuple[str, ...]:
    if value is None:
        return ()
    colors: list[str] = []
    for raw_color in value.split(","):
        color = raw_color.strip().upper()
        if not color:
            continue
        if color not in _ALLOWED_COLOR_FILTERS:
            raise _validation_error()
        if color not in colors:
            colors.append(color)
    return tuple(colors)


@router.get("/search", response_model=GlobalCardSearchResponse)
async def search_cards(
    q: Annotated[str | None, Query(min_length=1, max_length=120)] = None,
    set_filter: Annotated[str | None, Query(alias="set", max_length=120)] = None,
    sets_filter: Annotated[str | None, Query(alias="sets", max_length=240)] = None,
    colors: Annotated[str | None, Query(max_length=32)] = None,
    rarity: Annotated[str | None, Query(max_length=32)] = None,
    mana_value: Annotated[str | None, Query(max_length=64)] = None,
    order: Annotated[
        card_services.CardSearchOrder,
        Query(),
    ] = card_services.CardSearchOrder.NAME_ASC,
    limit: Annotated[int, Query(ge=1, le=200)] = 25,
    offset: Annotated[int, Query(ge=0, le=_MAX_CARD_SEARCH_OFFSET)] = 0,
    _context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: card_services.SearchDbSession = Depends(get_db_session),
) -> GlobalCardSearchResponse:
    normalized_query = _normalize_query(q)
    mana_values, mana_value_min = _normalize_mana_values(mana_value)
    filters = card_services.CardSearchFilters(
        set_query=_normalize_optional_text(set_filter),
        set_codes=_normalize_set_codes(sets_filter),
        colors=_normalize_colors(colors),
        rarities=_normalize_rarities(rarity),
        mana_values=mana_values,
        mana_value_min=mana_value_min,
    )
    page = await card_services.search_cards(
        db,
        query=normalized_query,
        filters=filters,
        order=order,
        limit=limit,
        offset=offset,
    )
    return GlobalCardSearchResponse.from_page(page)


@router.get("/sets/search", response_model=SetSearchResponse)
async def search_sets(
    q: Annotated[str | None, Query(min_length=1, max_length=120)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    _context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: card_services.SearchDbSession = Depends(get_db_session),
) -> SetSearchResponse:
    page = await card_services.search_sets(
        db,
        query=_normalize_query(q),
        limit=limit,
        offset=offset,
    )
    return SetSearchResponse.from_page(page)


# After the /search routes, so "search" is never read as a printing id.
@router.get("/{printing_id}", response_model=CardDetailResponse)
async def get_card_printing(
    printing_id: uuid.UUID,
    _context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: card_services.SearchDbSession = Depends(get_db_session),
) -> CardDetailResponse:
    result = await card_services.get_card(db, printing_id=printing_id)
    if result is None:
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="card_not_found",
            message="Card not found.",
        )
    return CardDetailResponse.from_result(result)


__all__ = ["router"]
