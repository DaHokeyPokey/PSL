from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query, status

from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards import services as card_services
from app.modules.cards.schemas import CardSearchResponse, SetSearchResponse


router = APIRouter(prefix="/cards", tags=["cards"])


def _normalize_query(query: str) -> str:
    normalized = query.strip()
    if not normalized:
        raise ApiError(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            code="validation_error",
            message="Request validation failed.",
        )
    return normalized


@router.get("/search", response_model=CardSearchResponse)
async def search_cards(
    q: Annotated[str, Query(min_length=1, max_length=120)],
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    _context: AuthenticatedSessionContext = Depends(require_verified_user),
    db: card_services.SearchDbSession = Depends(get_db_session),
) -> CardSearchResponse:
    page = await card_services.search_cards(
        db,
        query=_normalize_query(q),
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
        query=_normalize_query(q),
        limit=limit,
        offset=offset,
    )
    return SetSearchResponse.from_page(page)


__all__ = ["router"]
