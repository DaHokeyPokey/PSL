from __future__ import annotations

from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status

from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards import services as card_services
from app.modules.cards.schemas import CardSearchResponse, SetSearchResponse

router = APIRouter(prefix="/cards", tags=["cards"])

_ALLOWED_COLOR_FILTERS = frozenset({"W", "U", "B", "R", "G"})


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
    if not normalized:
        raise _validation_error()
    return normalized


def _normalize_required_query(query: str) -> str:
    normalized = _normalize_query(query)
    if normalized is None:
        raise _validation_error()
    return normalized


def _normalize_optional_text(value: str | None) -> str | None:
    normalized = value.strip() if value is not None else ""
    return normalized or None


def _normalize_rarity(value: str | None) -> str | None:
    normalized = _normalize_optional_text(value)
    return normalized.casefold() if normalized is not None else None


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


def _has_any_filter(filters: card_services.CardSearchFilters) -> bool:
    return (
        filters.set_query is not None
        or bool(filters.colors)
        or filters.rarity is not None
        or filters.mana_value is not None
    )


@router.get("/search", response_model=CardSearchResponse)
async def search_cards(
    q: Annotated[str | None, Query(min_length=1, max_length=120)] = None,
    set_filter: Annotated[str | None, Query(alias="set", max_length=120)] = None,
    colors: Annotated[str | None, Query(max_length=32)] = None,
    rarity: Annotated[str | None, Query(max_length=32)] = None,
    mana_value: Annotated[Decimal | None, Query(ge=0, le=30)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    _context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: card_services.SearchDbSession = Depends(get_db_session),
) -> CardSearchResponse:
    normalized_query = _normalize_query(q)
    filters = card_services.CardSearchFilters(
        set_query=_normalize_optional_text(set_filter),
        colors=_normalize_colors(colors),
        rarity=_normalize_rarity(rarity),
        mana_value=mana_value,
    )
    if normalized_query is None and not _has_any_filter(filters):
        raise _validation_error()
    page = await card_services.search_cards(
        db,
        query=normalized_query,
        filters=filters,
        limit=limit,
        offset=offset,
    )
    return CardSearchResponse.from_page(page)


@router.get("/sets/search", response_model=SetSearchResponse)
async def search_sets(
    q: Annotated[str, Query(min_length=1, max_length=120)],
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    _context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: card_services.SearchDbSession = Depends(get_db_session),
) -> SetSearchResponse:
    page = await card_services.search_sets(
        db,
        query=_normalize_required_query(q),
        limit=limit,
        offset=offset,
    )
    return SetSearchResponse.from_page(page)


__all__ = ["router"]
