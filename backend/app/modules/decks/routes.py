from __future__ import annotations

import uuid
from typing import Annotated, NoReturn

from fastapi import APIRouter, Depends, Query, Request, Response, status

from app.core.errors import ApiError
from app.db.session import get_db_session
from app.modules.auth.dependencies import request_context_from_request, require_permission
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.decks import services as deck_services
from app.modules.decks.schemas import (
    CreateProfileDeckRequest,
    DeckOwnershipCheckRequest,
    DeckOwnershipCheckResponse,
    ProfileDeckCardUsageEnvelope,
    ProfileDeckDetailEnvelope,
    ProfileDeckEnvelope,
    ProfileDeckListEnvelope,
    ReorderProfileDecksRequest,
    SaveProfileDeckCardsRequest,
    UpdateDeckRequest,
)

router = APIRouter(prefix="/profile/me/decks", tags=["profile-decks"])


def _raise_api_error(exc: deck_services.ProfileDeckServiceError) -> NoReturn:
    raise ApiError(
        status_code=exc.status_code,
        code=exc.code,
        message=exc.message,
    ) from exc


@router.get("", response_model=ProfileDeckListEnvelope)
async def list_profile_decks(
    context: AuthenticatedSessionContext = Depends(require_permission("profile_decks.read")),
    db: deck_services.ProfileDeckDbSession = Depends(get_db_session),
) -> ProfileDeckListEnvelope:
    try:
        results = await deck_services.list_profile_decks(db, user_id=context.user.id)
    except deck_services.ProfileDeckServiceError as exc:
        _raise_api_error(exc)
    return ProfileDeckListEnvelope.from_results(results)


@router.post("", response_model=ProfileDeckEnvelope, status_code=status.HTTP_201_CREATED)
async def create_profile_deck(
    payload: CreateProfileDeckRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("profile_decks.write")),
    db: deck_services.ProfileDeckDbSession = Depends(get_db_session),
) -> ProfileDeckEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await deck_services.create_profile_deck(
            db,
            user_id=context.user.id,
            name=payload.name,
            minimum_legal_card_count=payload.minimum_legal_card_count,
            is_collection=payload.is_collection,
            set_ids=payload.set_ids,
            request_id=request_context.request_id,
        )
    except deck_services.ProfileDeckServiceError as exc:
        _raise_api_error(exc)
    return ProfileDeckEnvelope.from_result(result)


@router.put("/reorder", response_model=ProfileDeckListEnvelope)
async def reorder_profile_decks(
    payload: ReorderProfileDecksRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("profile_decks.write")),
    db: deck_services.ProfileDeckDbSession = Depends(get_db_session),
) -> ProfileDeckListEnvelope:
    request_context = request_context_from_request(request)
    try:
        results = await deck_services.reorder_profile_decks(
            db,
            user_id=context.user.id,
            deck_ids=payload.deck_ids,
            request_id=request_context.request_id,
        )
    except deck_services.ProfileDeckServiceError as exc:
        _raise_api_error(exc)
    return ProfileDeckListEnvelope.from_results(results)


# Saves nothing; it takes the deck save permission because only the deck builder asks (#495).
@router.post("/ownership-check", response_model=DeckOwnershipCheckResponse)
async def check_profile_deck_ownership(
    payload: DeckOwnershipCheckRequest,
    context: AuthenticatedSessionContext = Depends(require_permission("profile_decks.write")),
    db: deck_services.ProfileDeckDbSession = Depends(get_db_session),
) -> DeckOwnershipCheckResponse:
    try:
        result = await deck_services.check_profile_deck_ownership(
            db,
            user_id=context.user.id,
            quantities=payload.to_quantities(),
        )
    except deck_services.ProfileDeckServiceError as exc:
        _raise_api_error(exc)
    return DeckOwnershipCheckResponse.from_result(result)


@router.post(
    "/{deck_id}/copy",
    response_model=ProfileDeckEnvelope,
    status_code=status.HTTP_201_CREATED,
)
async def copy_profile_deck(
    deck_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("profile_decks.write")),
    db: deck_services.ProfileDeckDbSession = Depends(get_db_session),
) -> ProfileDeckEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await deck_services.copy_profile_deck(
            db,
            user_id=context.user.id,
            deck_id=deck_id,
            request_id=request_context.request_id,
        )
    except deck_services.ProfileDeckServiceError as exc:
        _raise_api_error(exc)
    return ProfileDeckEnvelope.from_result(result)


# Declared before /{deck_id}, which would otherwise read "card-usage" as a deck id.
@router.get("/card-usage", response_model=ProfileDeckCardUsageEnvelope)
async def list_profile_deck_card_usage(
    name: Annotated[str, Query(min_length=1, max_length=255)],
    context: AuthenticatedSessionContext = Depends(require_permission("profile_decks.read")),
    db: deck_services.ProfileDeckDbSession = Depends(get_db_session),
) -> ProfileDeckCardUsageEnvelope:
    try:
        usages = await deck_services.list_profile_deck_card_usage(
            db,
            user_id=context.user.id,
            card_name=name,
        )
    except deck_services.ProfileDeckServiceError as exc:
        _raise_api_error(exc)
    return ProfileDeckCardUsageEnvelope.from_usages(usages)


@router.get("/{deck_id}", response_model=ProfileDeckDetailEnvelope)
async def get_profile_deck(
    deck_id: uuid.UUID,
    context: AuthenticatedSessionContext = Depends(require_permission("profile_decks.read")),
    db: deck_services.ProfileDeckDbSession = Depends(get_db_session),
) -> ProfileDeckDetailEnvelope:
    try:
        result = await deck_services.get_profile_deck(
            db,
            user_id=context.user.id,
            deck_id=deck_id,
        )
    except deck_services.ProfileDeckServiceError as exc:
        _raise_api_error(exc)
    return ProfileDeckDetailEnvelope.from_result(result)


@router.put("/{deck_id}/cards", response_model=ProfileDeckDetailEnvelope)
async def save_profile_deck_cards(
    deck_id: uuid.UUID,
    payload: SaveProfileDeckCardsRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("profile_decks.write")),
    db: deck_services.ProfileDeckDbSession = Depends(get_db_session),
) -> ProfileDeckDetailEnvelope:
    request_context = request_context_from_request(request)
    try:
        result = await deck_services.save_profile_deck_cards(
            db,
            user_id=context.user.id,
            deck_id=deck_id,
            cards=[card.to_service_card() for card in payload.cards],
            version=payload.version,
            request_id=request_context.request_id,
        )
    except deck_services.ProfileDeckServiceError as exc:
        _raise_api_error(exc)
    return ProfileDeckDetailEnvelope.from_result(result)


@router.patch("/{deck_id}", response_model=ProfileDeckEnvelope)
async def update_profile_deck(
    deck_id: uuid.UUID,
    payload: UpdateDeckRequest,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("profile_decks.write")),
    db: deck_services.ProfileDeckDbSession = Depends(get_db_session),
) -> ProfileDeckEnvelope:
    """Renames the deck (#466) or chooses its cover (#467): one change per request."""
    request_context = request_context_from_request(request)
    try:
        if payload.name is not None:
            result = await deck_services.rename_profile_deck(
                db,
                user_id=context.user.id,
                deck_id=deck_id,
                name=payload.name,
                request_id=request_context.request_id,
            )
        else:
            result = await deck_services.set_profile_deck_cover(
                db,
                user_id=context.user.id,
                deck_id=deck_id,
                cover_card_printing_id=payload.cover_card_printing_id,
                request_id=request_context.request_id,
            )
    except deck_services.ProfileDeckServiceError as exc:
        _raise_api_error(exc)
    return ProfileDeckEnvelope.from_result(result)


@router.delete("/{deck_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_profile_deck(
    deck_id: uuid.UUID,
    request: Request,
    context: AuthenticatedSessionContext = Depends(require_permission("profile_decks.write")),
    db: deck_services.ProfileDeckDbSession = Depends(get_db_session),
) -> Response:
    request_context = request_context_from_request(request)
    try:
        await deck_services.delete_profile_deck(
            db,
            user_id=context.user.id,
            deck_id=deck_id,
            request_id=request_context.request_id,
        )
    except deck_services.ProfileDeckServiceError as exc:
        _raise_api_error(exc)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


__all__ = ["router"]
