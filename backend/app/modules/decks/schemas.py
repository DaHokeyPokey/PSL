from __future__ import annotations

import uuid
from collections import Counter
from datetime import datetime
from decimal import Decimal
from typing import Self

from pydantic import BaseModel, Field, model_validator

from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.cards.schemas import CardSetSummary
from app.modules.decks.models import ProfileDeck, SeasonDeck
from app.modules.decks.profile_decks import CollectionSetResult, ProfileDeckCollectionResult
from app.modules.decks.services import (
    DeckCardUsage,
    DeckOwnershipCheckResult,
    ProfileDeckCardGroupResult,
    ProfileDeckCardResult,
    ProfileDeckResult,
    ProfileDeckSaveCard,
    SeasonCardUsageResult,
    SeasonDeckMatch,
    SeasonDeckResult,
    SeasonDeckStats,
)
from app.modules.imports.limits import MAX_DECK_CARDS
from app.modules.users.models import PriceCurrency


def _shown_chosen_cover(
    deck: ProfileDeck | SeasonDeck, cover: CardPrinting | None
) -> uuid.UUID | None:
    """The chosen cover while it shows; a chosen card that left the deck shows the default."""
    chosen = deck.cover_card_printing_id
    return chosen if cover is not None and cover.id == chosen else None


class ProfileDeckCardSummaryResponse(BaseModel):
    id: uuid.UUID
    name: str
    set: CardSetSummary
    collector_number: str
    rarity: str | None
    mana_cost: str | None
    cmc: Decimal | None
    # The saved colors the color filters read, never worked out from the mana cost (#835).
    colors: list[str]
    type_line: str | None
    oracle_text: str | None
    image_uris: dict[str, object]

    @classmethod
    def from_card_result(cls, result: ProfileDeckCardResult) -> Self:
        card = result.card
        return cls(
            id=card.id,
            name=card.name,
            set=CardSetSummary.from_set(result.set_record),
            collector_number=card.collector_number,
            rarity=card.rarity,
            mana_cost=card.mana_cost,
            cmc=card.cmc,
            colors=card.colors,
            type_line=card.type_line,
            oracle_text=card.oracle_text,
            image_uris=card.image_uris,
        )

    @classmethod
    def from_card(cls, card: CardPrinting, set_record: ScryfallSet) -> Self:
        return cls(
            id=card.id,
            name=card.name,
            set=CardSetSummary.from_set(set_record),
            collector_number=card.collector_number,
            rarity=card.rarity,
            mana_cost=card.mana_cost,
            cmc=card.cmc,
            colors=card.colors,
            type_line=card.type_line,
            oracle_text=card.oracle_text,
            image_uris=card.image_uris,
        )

    @classmethod
    def from_group_result(cls, result: ProfileDeckCardGroupResult) -> Self:
        card = result.representative_card
        return cls(
            id=card.id,
            name=card.name,
            set=CardSetSummary.from_set(result.representative_set),
            collector_number=card.collector_number,
            rarity=card.rarity,
            mana_cost=card.mana_cost,
            cmc=card.cmc,
            colors=card.colors,
            type_line=card.type_line,
            oracle_text=card.oracle_text,
            image_uris=card.image_uris,
        )


class ProfileDeckSelectedCardResponse(BaseModel):
    selected_card_id: uuid.UUID
    card: ProfileDeckCardSummaryResponse
    is_owned: bool
    has_ownership_warning: bool

    @classmethod
    def from_result(cls, result: ProfileDeckCardResult) -> Self:
        return cls(
            selected_card_id=result.selected_card_id,
            card=ProfileDeckCardSummaryResponse.from_card_result(result),
            is_owned=result.is_owned,
            has_ownership_warning=result.has_ownership_warning,
        )


class ProfileDeckCardGroupResponse(BaseModel):
    name: str
    representative_card: ProfileDeckCardSummaryResponse
    total_quantity: int
    owned_quantity: int
    uncovered_quantity: int
    has_ownership_warning: bool
    selected_cards: list[ProfileDeckSelectedCardResponse]

    @classmethod
    def from_result(cls, result: ProfileDeckCardGroupResult) -> Self:
        return cls(
            name=result.name,
            representative_card=ProfileDeckCardSummaryResponse.from_group_result(result),
            total_quantity=result.total_quantity,
            owned_quantity=result.owned_quantity,
            uncovered_quantity=result.uncovered_quantity,
            has_ownership_warning=result.has_ownership_warning,
            selected_cards=[
                ProfileDeckSelectedCardResponse.from_result(selected_card)
                for selected_card in result.selected_cards
            ],
        )


class ProfileDeckResponse(BaseModel):
    id: uuid.UUID
    name: str
    # Null for a Collection, which has no size target (#283).
    minimum_legal_card_count: int | None
    # A Collection's cards are its sets' Vault cards; card_count is their copies.
    is_collection: bool
    card_count: int
    position: int
    # The deck's cover: the chosen card while it is in the deck, else the default (#467).
    representative_card: ProfileDeckCardSummaryResponse | None = None
    # The card the player chose as the cover, while it shows; null while the default shows.
    cover_card_printing_id: uuid.UUID | None = None
    color_identity: list[str] = Field(default_factory=list)
    key_cards: list[ProfileDeckCardSummaryResponse]
    mana_curve: list[int]
    created_at: datetime
    updated_at: datetime

    @classmethod
    def from_result(cls, result: ProfileDeckResult) -> Self:
        return cls(
            id=result.deck.id,
            name=result.deck.name,
            minimum_legal_card_count=result.deck.minimum_legal_card_count,
            is_collection=result.deck.is_collection,
            card_count=result.card_count,
            position=result.deck.sort_order,
            representative_card=(
                ProfileDeckCardSummaryResponse.from_card(
                    result.representative_card,
                    result.representative_set,
                )
                if result.representative_card is not None and result.representative_set is not None
                else None
            ),
            cover_card_printing_id=_shown_chosen_cover(result.deck, result.representative_card),
            color_identity=list(result.color_identity),
            key_cards=[ProfileDeckCardSummaryResponse.from_card(*key_card) for key_card in result.key_cards],
            mana_curve=list(result.mana_curve),
            created_at=result.deck.created_at,
            updated_at=result.deck.updated_at,
        )


class CollectionSetResponse(BaseModel):
    set: CardSetSummary
    # X out of Y (#283): different printings from the set in the Vault, and Scryfall's count.
    owned_printing_count: int
    # Null when Scryfall has no count for the set: the set then shows "X cards".
    card_count: int | None

    @classmethod
    def from_result(cls, result: CollectionSetResult) -> Self:
        return cls(
            set=CardSetSummary.from_set(result.set_record),
            owned_printing_count=result.owned_printing_count,
            card_count=result.set_record.card_count,
        )


class ProfileDeckCollectionResponse(BaseModel):
    """A Collection's sets and value, read from the owner's Vault (#283, D-170)."""

    sets: list[CollectionSetResponse]
    price_currency: PriceCurrency
    # Each priced copy times its finish's Scryfall price in price_currency; no conversion.
    value: Decimal
    # Copies with no price for their finish in price_currency, left out of the value.
    unpriced_card_count: int
    # The last successful card sync, which stored the prices; null before the first.
    prices_synced_at: datetime | None

    @classmethod
    def from_result(cls, result: ProfileDeckCollectionResult) -> Self:
        return cls(
            sets=[CollectionSetResponse.from_result(item) for item in result.sets],
            price_currency=result.price_currency,
            value=result.value,
            unpriced_card_count=result.unpriced_card_count,
            prices_synced_at=result.prices_synced_at,
        )


class ProfileDeckDetailResponse(ProfileDeckResponse):
    has_ownership_warnings: bool
    groups: list[ProfileDeckCardGroupResponse]
    # Of the cards above; a save sends back the one its list was built on (#810).
    version: str
    # A Collection's sets and value; null for a deck.
    collection: ProfileDeckCollectionResponse | None = None

    @classmethod
    def from_result(cls, result: ProfileDeckResult) -> Self:
        return cls(
            id=result.deck.id,
            name=result.deck.name,
            minimum_legal_card_count=result.deck.minimum_legal_card_count,
            is_collection=result.deck.is_collection,
            card_count=result.card_count,
            position=result.deck.sort_order,
            representative_card=(
                ProfileDeckCardSummaryResponse.from_card(
                    result.representative_card,
                    result.representative_set,
                )
                if result.representative_card is not None and result.representative_set is not None
                else None
            ),
            cover_card_printing_id=_shown_chosen_cover(result.deck, result.representative_card),
            color_identity=list(result.color_identity),
            key_cards=[ProfileDeckCardSummaryResponse.from_card(*key_card) for key_card in result.key_cards],
            mana_curve=list(result.mana_curve),
            created_at=result.deck.created_at,
            updated_at=result.deck.updated_at,
            has_ownership_warnings=result.has_ownership_warnings,
            groups=[ProfileDeckCardGroupResponse.from_result(group) for group in result.groups],
            version=result.version,
            collection=(
                ProfileDeckCollectionResponse.from_result(result.collection)
                if result.collection is not None
                else None
            ),
        )


class ProfileDeckEnvelope(BaseModel):
    deck: ProfileDeckResponse

    @classmethod
    def from_result(cls, result: ProfileDeckResult) -> Self:
        return cls(deck=ProfileDeckResponse.from_result(result))


class ProfileDeckDetailEnvelope(BaseModel):
    deck: ProfileDeckDetailResponse

    @classmethod
    def from_result(cls, result: ProfileDeckResult) -> Self:
        return cls(deck=ProfileDeckDetailResponse.from_result(result))


class ProfileDeckListEnvelope(BaseModel):
    decks: list[ProfileDeckResponse]

    @classmethod
    def from_results(cls, results: list[ProfileDeckResult]) -> Self:
        return cls(decks=[ProfileDeckResponse.from_result(result) for result in results])


class CreateProfileDeckRequest(BaseModel):
    """A deck with a size, or a Collection (#283) with its sets and no size; the service checks
    which fields each needs."""

    name: str = Field(min_length=1, max_length=120)
    minimum_legal_card_count: int | None = Field(default=None, ge=1, le=MAX_DECK_CARDS)
    is_collection: bool = False
    # A Collection's sets, fixed at creation; the cap (AID-501) sits well above every Scryfall set.
    set_ids: list[uuid.UUID] = Field(default_factory=list, max_length=2000)


class UpdateDeckRequest(BaseModel):
    """One change to a profile or season deck: a new name, held to deck creation's name rules, or
    its cover (#467), a card in the deck, or null for the default cover."""

    name: str | None = Field(default=None, min_length=1, max_length=120)
    cover_card_printing_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def _one_change(self) -> Self:
        changes = self.model_fields_set & {"name", "cover_card_printing_id"}
        if len(changes) != 1 or ("name" in changes and self.name is None):
            raise ValueError("Send a new name or a cover.")
        return self


class SaveProfileDeckCardRequest(BaseModel):
    selected_card_id: uuid.UUID | None = None
    card_printing_id: uuid.UUID

    def to_service_card(self) -> ProfileDeckSaveCard:
        return ProfileDeckSaveCard(
            selected_card_id=self.selected_card_id,
            card_printing_id=self.card_printing_id,
        )


class SaveProfileDeckCardsRequest(BaseModel):
    cards: list[SaveProfileDeckCardRequest]
    # The version of the deck the list was built on; a deck changed since refuses a different list
    # (409), as does a missing version. A SHA-256 hex digest is 64 characters.
    version: str | None = Field(default=None, max_length=64)


class ReorderProfileDecksRequest(BaseModel):
    deck_ids: list[uuid.UUID]


class SeasonDeckCardGroupResponse(ProfileDeckCardGroupResponse):
    allowed_quantity: int | None = None
    excess_quantity: int = 0
    has_copy_limit_warning: bool = False

    @classmethod
    def from_result(cls, result: ProfileDeckCardGroupResult) -> Self:
        return cls(
            name=result.name,
            representative_card=ProfileDeckCardSummaryResponse.from_group_result(result),
            total_quantity=result.total_quantity,
            owned_quantity=result.owned_quantity,
            uncovered_quantity=result.uncovered_quantity,
            has_ownership_warning=result.has_ownership_warning,
            selected_cards=[
                ProfileDeckSelectedCardResponse.from_result(selected_card)
                for selected_card in result.selected_cards
            ],
            allowed_quantity=result.allowed_quantity,
            excess_quantity=result.excess_quantity,
            has_copy_limit_warning=result.has_copy_limit_warning,
        )


class SeasonDeckStatsResponse(BaseModel):
    matches_played: int
    match_wins: int
    match_losses: int
    game_wins: int
    game_losses: int
    match_win_rate: str | None
    game_win_rate: str | None
    last_played_at: datetime | None

    @classmethod
    def from_stats(cls, stats: SeasonDeckStats) -> Self:
        return cls(
            matches_played=stats.matches_played,
            match_wins=stats.match_wins,
            match_losses=stats.match_losses,
            game_wins=stats.game_wins,
            game_losses=stats.game_losses,
            match_win_rate=stats.match_win_rate,
            game_win_rate=stats.game_win_rate,
            last_played_at=stats.last_played_at,
        )


class SeasonDeckMatchResponse(BaseModel):
    match_id: uuid.UUID
    week_number: int = Field(
        description="The regular-season week, or the playoff round when is_playoff is true."
    )
    is_playoff: bool
    opponent_display_name: str
    won: bool
    game_wins: int
    game_losses: int
    played_at: datetime

    @classmethod
    def from_match(cls, match: SeasonDeckMatch) -> Self:
        return cls(
            match_id=match.match_id,
            week_number=match.week_number,
            is_playoff=match.is_playoff,
            opponent_display_name=match.opponent_display_name,
            won=match.won,
            game_wins=match.game_wins,
            game_losses=match.game_losses,
            played_at=match.played_at,
        )


class SeasonDeckResponse(BaseModel):
    id: uuid.UUID
    season_id: uuid.UUID
    owner_user_id: uuid.UUID
    name: str
    minimum_legal_card_count: int
    max_copies_per_card: int | None
    card_count: int
    position: int
    # The deck's cover: the chosen card while it is in the deck, else the default (#467).
    representative_card: ProfileDeckCardSummaryResponse | None = None
    # The card the player chose as the cover, while it shows; null while the default shows.
    cover_card_printing_id: uuid.UUID | None = None
    color_identity: list[str] = Field(default_factory=list)
    key_cards: list[ProfileDeckCardSummaryResponse]
    mana_curve: list[int]
    stats: SeasonDeckStatsResponse
    created_at: datetime
    updated_at: datetime

    @classmethod
    def from_result(cls, result: SeasonDeckResult) -> Self:
        return cls(
            id=result.deck.id,
            season_id=result.deck.season_id,
            owner_user_id=result.deck.user_id,
            name=result.deck.name,
            minimum_legal_card_count=result.minimum_legal_card_count,
            max_copies_per_card=result.max_copies_per_card,
            card_count=result.card_count,
            position=result.deck.sort_order,
            representative_card=(
                ProfileDeckCardSummaryResponse.from_card(
                    result.representative_card,
                    result.representative_set,
                )
                if result.representative_card is not None and result.representative_set is not None
                else None
            ),
            cover_card_printing_id=_shown_chosen_cover(result.deck, result.representative_card),
            color_identity=list(result.color_identity),
            key_cards=[ProfileDeckCardSummaryResponse.from_card(*key_card) for key_card in result.key_cards],
            mana_curve=list(result.mana_curve),
            stats=SeasonDeckStatsResponse.from_stats(result.stats),
            created_at=result.deck.created_at,
            updated_at=result.deck.updated_at,
        )


class SeasonDeckDetailResponse(SeasonDeckResponse):
    has_minimum_size_warning: bool
    minimum_size_shortfall: int
    has_ownership_warnings: bool
    has_copy_limit_warnings: bool
    groups: list[SeasonDeckCardGroupResponse]
    # As on a profile deck's detail.
    version: str
    matches: list[SeasonDeckMatchResponse]

    @classmethod
    def from_result(cls, result: SeasonDeckResult) -> Self:
        return cls(
            id=result.deck.id,
            season_id=result.deck.season_id,
            owner_user_id=result.deck.user_id,
            name=result.deck.name,
            minimum_legal_card_count=result.minimum_legal_card_count,
            max_copies_per_card=result.max_copies_per_card,
            card_count=result.card_count,
            position=result.deck.sort_order,
            representative_card=(
                ProfileDeckCardSummaryResponse.from_card(
                    result.representative_card,
                    result.representative_set,
                )
                if result.representative_card is not None and result.representative_set is not None
                else None
            ),
            cover_card_printing_id=_shown_chosen_cover(result.deck, result.representative_card),
            color_identity=list(result.color_identity),
            key_cards=[ProfileDeckCardSummaryResponse.from_card(*key_card) for key_card in result.key_cards],
            mana_curve=list(result.mana_curve),
            stats=SeasonDeckStatsResponse.from_stats(result.stats),
            created_at=result.deck.created_at,
            updated_at=result.deck.updated_at,
            has_minimum_size_warning=result.has_minimum_size_warning,
            minimum_size_shortfall=result.minimum_size_shortfall,
            has_ownership_warnings=result.has_ownership_warnings,
            has_copy_limit_warnings=result.has_copy_limit_warnings,
            groups=[SeasonDeckCardGroupResponse.from_result(group) for group in result.groups],
            version=result.version,
            matches=[SeasonDeckMatchResponse.from_match(match) for match in result.matches],
        )


class SeasonDeckEnvelope(BaseModel):
    deck: SeasonDeckResponse

    @classmethod
    def from_result(cls, result: SeasonDeckResult) -> Self:
        return cls(deck=SeasonDeckResponse.from_result(result))


class SeasonDeckDetailEnvelope(BaseModel):
    deck: SeasonDeckDetailResponse

    @classmethod
    def from_result(cls, result: SeasonDeckResult) -> Self:
        return cls(deck=SeasonDeckDetailResponse.from_result(result))


class SeasonDeckListEnvelope(BaseModel):
    decks: list[SeasonDeckResponse]

    @classmethod
    def from_results(cls, results: list[SeasonDeckResult]) -> Self:
        return cls(decks=[SeasonDeckResponse.from_result(result) for result in results])


class DeckCardUsageResponse(BaseModel):
    id: uuid.UUID
    name: str
    copy_count: int = Field(description="Copies of the card in the deck, all printings together.")

    @classmethod
    def from_usage(cls, usage: DeckCardUsage) -> Self:
        return cls(id=usage.deck_id, name=usage.name, copy_count=usage.copy_count)


class ProfileDeckCardUsageEnvelope(BaseModel):
    decks: list[DeckCardUsageResponse]

    @classmethod
    def from_usages(cls, usages: list[DeckCardUsage]) -> Self:
        return cls(decks=[DeckCardUsageResponse.from_usage(usage) for usage in usages])


class SeasonCardUsageEnvelope(BaseModel):
    decks: list[DeckCardUsageResponse]
    record: SeasonDeckStatsResponse = Field(
        description=(
            "Matches where the card was in the player's submitted deck, counted as deck stats "
            "count them."
        )
    )

    @classmethod
    def from_result(cls, result: SeasonCardUsageResult) -> Self:
        return cls(
            decks=[DeckCardUsageResponse.from_usage(usage) for usage in result.decks],
            record=SeasonDeckStatsResponse.from_stats(result.record),
        )


class CreateSeasonDeckRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class SaveSeasonDeckCardRequest(SaveProfileDeckCardRequest):
    pass


class SaveSeasonDeckCardsRequest(BaseModel):
    cards: list[SaveSeasonDeckCardRequest]
    # As on SaveProfileDeckCardsRequest.
    version: str | None = Field(default=None, max_length=64)


class ReorderSeasonDecksRequest(BaseModel):
    deck_ids: list[uuid.UUID]


class DeckOwnershipCheckCardRequest(BaseModel):
    card_printing_id: uuid.UUID
    quantity: int = Field(ge=1, le=MAX_DECK_CARDS)


class DeckOwnershipCheckRequest(BaseModel):
    """A deck-builder draft: each printing with its copies."""

    cards: list[DeckOwnershipCheckCardRequest] = Field(max_length=MAX_DECK_CARDS)

    @model_validator(mode="after")
    def _fits_the_deck_card_limit(self) -> Self:
        if sum(card.quantity for card in self.cards) > MAX_DECK_CARDS:
            raise ValueError(f"The deck must have {MAX_DECK_CARDS:,} cards or fewer.")
        return self

    def to_quantities(self) -> dict[uuid.UUID, int]:
        quantities: Counter[uuid.UUID] = Counter()
        for card in self.cards:
            quantities[card.card_printing_id] += card.quantity
        return dict(quantities)


class DeckOwnershipCheckResponse(BaseModel):
    """The draft's groups as a saved deck with the same cards reports them (#495).

    A draft is not saved, so each selected_card_id names a copy for this answer only.
    Profile decks have no copy limit.
    """

    has_ownership_warnings: bool
    has_copy_limit_warnings: bool
    groups: list[SeasonDeckCardGroupResponse]

    @classmethod
    def from_result(cls, result: DeckOwnershipCheckResult) -> Self:
        return cls(
            has_ownership_warnings=result.has_ownership_warnings,
            has_copy_limit_warnings=result.has_copy_limit_warnings,
            groups=[SeasonDeckCardGroupResponse.from_result(group) for group in result.groups],
        )


__all__ = [
    "CollectionSetResponse",
    "CreateProfileDeckRequest",
    "DeckCardUsageResponse",
    "DeckOwnershipCheckCardRequest",
    "DeckOwnershipCheckRequest",
    "DeckOwnershipCheckResponse",
    "ProfileDeckCardGroupResponse",
    "ProfileDeckCardSummaryResponse",
    "ProfileDeckCardUsageEnvelope",
    "ProfileDeckCollectionResponse",
    "ProfileDeckDetailEnvelope",
    "ProfileDeckDetailResponse",
    "ProfileDeckEnvelope",
    "ProfileDeckListEnvelope",
    "ProfileDeckResponse",
    "ProfileDeckSelectedCardResponse",
    "UpdateDeckRequest",
    "ReorderProfileDecksRequest",
    "CreateSeasonDeckRequest",
    "ReorderSeasonDecksRequest",
    "SaveProfileDeckCardRequest",
    "SaveProfileDeckCardsRequest",
    "SaveSeasonDeckCardRequest",
    "SaveSeasonDeckCardsRequest",
    "SeasonCardUsageEnvelope",
    "SeasonDeckCardGroupResponse",
    "SeasonDeckDetailEnvelope",
    "SeasonDeckDetailResponse",
    "SeasonDeckEnvelope",
    "SeasonDeckListEnvelope",
    "SeasonDeckMatchResponse",
    "SeasonDeckResponse",
    "SeasonDeckStatsResponse",
]
