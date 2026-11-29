from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Self

from pydantic import BaseModel, Field, model_validator

from app.modules.auth import services as auth_services
from app.modules.cards.schemas import CardSetSummary
from app.modules.profile.services import (
    CurrentSeasonSummary,
    LeagueStatsSummary,
    PlayoffStatsSummary,
    ProfileOpponentSummary,
    ProfileTitleOption,
    ProfileView,
    VaultSummary,
)
from app.modules.vault.profile_vault import (
    ProfileVaultEntryResult,
    ProfileVaultResult,
    ProfileVaultSaveItem,
)


class ProfileTitleOptionResponse(BaseModel):
    id: uuid.UUID
    name: str

    @classmethod
    def from_option(cls, option: ProfileTitleOption) -> Self:
        return cls(id=option.id, name=option.name)


class ProfileOpponentResponse(BaseModel):
    user_id: uuid.UUID
    username: str
    display_name: str | None

    @classmethod
    def from_summary(cls, summary: ProfileOpponentSummary) -> Self:
        return cls(
            user_id=summary.user_id,
            username=summary.username,
            display_name=summary.display_name,
        )


class ProfileCurrentSeasonResponse(BaseModel):
    state: str
    season_id: uuid.UUID | None
    season_name: str | None
    allowed_set: CardSetSummary | None
    allowed_set_display: str | None
    start_date: date | None
    deck_size: int | None
    participant_limit: int | None
    current_record: str | None
    current_standing: str | None
    current_win_rate: str | None
    packs_remaining: str | None
    opponent: ProfileOpponentResponse | None
    message: str | None

    @classmethod
    def from_summary(cls, summary: CurrentSeasonSummary) -> Self:
        allowed_set = summary.allowed_set
        return cls(
            state=summary.state,
            season_id=summary.season_id,
            season_name=summary.season_name,
            allowed_set=CardSetSummary.from_set(allowed_set) if allowed_set is not None else None,
            allowed_set_display=(
                f"{allowed_set.name} ({allowed_set.code.upper()})"
                if allowed_set is not None
                else None
            ),
            start_date=summary.start_date,
            deck_size=summary.deck_size,
            participant_limit=summary.participant_limit,
            current_record=summary.current_record,
            current_standing=summary.current_standing,
            current_win_rate=summary.current_win_rate,
            packs_remaining=summary.packs_remaining,
            opponent=(
                ProfileOpponentResponse.from_summary(summary.opponent)
                if summary.opponent is not None
                else None
            ),
            message=summary.message,
        )


class ProfileLeagueStatsResponse(BaseModel):
    career_wins: int
    career_losses: int
    career_win_rate: str
    most_wins_in_a_season: int
    best_regular_season_finish: str | None
    longest_win_streak: int

    @classmethod
    def from_summary(cls, summary: LeagueStatsSummary) -> Self:
        return cls(**summary.__dict__)


class ProfilePlayoffStatsResponse(BaseModel):
    appearances: int
    wins: int
    losses: int
    win_rate: str
    championships: int
    best_playoff_finish: str | None

    @classmethod
    def from_summary(cls, summary: PlayoffStatsSummary) -> Self:
        return cls(**summary.__dict__)


class ProfileVaultSummaryResponse(BaseModel):
    cards_available: int
    unique_printings: int
    cards_available_display: str
    decks_created: int
    total_vault_value_display: str

    @classmethod
    def from_summary(cls, summary: VaultSummary) -> Self:
        return cls(**summary.__dict__)


class ProfileResponse(BaseModel):
    id: uuid.UUID
    username: str
    display_name: str | None
    avatar_url: str | None
    selected_title: ProfileTitleOptionResponse | None
    available_titles: list[ProfileTitleOptionResponse]
    current_season: ProfileCurrentSeasonResponse
    league_stats: ProfileLeagueStatsResponse
    playoff_stats: ProfilePlayoffStatsResponse
    vault_summary: ProfileVaultSummaryResponse

    @classmethod
    def from_view(cls, view: ProfileView) -> Self:
        return cls(
            id=view.user.id,
            username=view.user.username,
            display_name=view.user.display_name,
            avatar_url=view.avatar_url,
            selected_title=(
                ProfileTitleOptionResponse.from_option(view.selected_title)
                if view.selected_title is not None
                else None
            ),
            available_titles=[
                ProfileTitleOptionResponse.from_option(option)
                for option in view.available_titles
            ],
            current_season=ProfileCurrentSeasonResponse.from_summary(view.current_season),
            league_stats=ProfileLeagueStatsResponse.from_summary(view.league_stats),
            playoff_stats=ProfilePlayoffStatsResponse.from_summary(view.playoff_stats),
            vault_summary=ProfileVaultSummaryResponse.from_summary(view.vault_summary),
        )


class ProfileEnvelope(BaseModel):
    profile: ProfileResponse

    @classmethod
    def from_view(cls, view: ProfileView) -> Self:
        return cls(profile=ProfileResponse.from_view(view))


class ProfileVaultCardResponse(BaseModel):
    id: uuid.UUID
    name: str
    set: CardSetSummary
    collector_number: str
    rarity: str | None
    mana_cost: str | None
    cmc: Decimal | None
    type_line: str | None
    oracle_text: str | None
    image_uris: dict[str, object]

    @classmethod
    def from_result(cls, result: ProfileVaultEntryResult) -> Self:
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
            image_uris=card.image_uris,
        )


class ProfileVaultSeasonHoldResponse(BaseModel):
    season_id: uuid.UUID
    season_name: str
    quantity: int


class ProfileVaultEntryResponse(BaseModel):
    id: uuid.UUID
    owner_user_id: uuid.UUID
    card: ProfileVaultCardResponse
    personal_quantity: int
    season_floor_quantity: int
    total_quantity: int
    updated_at: datetime
    # The running seasons whose pools make up season_floor_quantity.
    season_holds: list[ProfileVaultSeasonHoldResponse]

    @classmethod
    def from_result(cls, result: ProfileVaultEntryResult) -> Self:
        entry = result.entry
        return cls(
            id=entry.id,
            owner_user_id=entry.user_id,
            card=ProfileVaultCardResponse.from_result(result),
            personal_quantity=entry.personal_quantity,
            season_floor_quantity=entry.season_floor_quantity,
            total_quantity=result.total_quantity,
            updated_at=entry.updated_at,
            season_holds=[
                ProfileVaultSeasonHoldResponse(
                    season_id=hold.season_id,
                    season_name=hold.season_name,
                    quantity=hold.quantity,
                )
                for hold in result.season_holds
            ],
        )


class ProfileVaultOwnerResponse(BaseModel):
    id: uuid.UUID
    username: str
    display_name: str | None


class ProfileVaultDetailResponse(BaseModel):
    owner: ProfileVaultOwnerResponse
    items: list[ProfileVaultEntryResponse]
    # Send it back with the next save; the save is refused (409) if the Vault changed since.
    vault_version: str

    @classmethod
    def from_result(cls, result: ProfileVaultResult) -> Self:
        return cls(
            owner=ProfileVaultOwnerResponse(
                id=result.owner.id,
                username=result.owner.username,
                display_name=result.owner.display_name,
            ),
            items=[ProfileVaultEntryResponse.from_result(item) for item in result.items],
            vault_version=result.version,
        )


class ProfileVaultEnvelope(BaseModel):
    vault: ProfileVaultDetailResponse

    @classmethod
    def from_result(cls, result: ProfileVaultResult) -> Self:
        return cls(vault=ProfileVaultDetailResponse.from_result(result))


class ProfileVaultSaveItemRequest(BaseModel):
    card_printing_id: uuid.UUID
    personal_quantity: int = Field(ge=0)

    def to_service_item(self) -> ProfileVaultSaveItem:
        return ProfileVaultSaveItem(
            card_printing_id=self.card_printing_id,
            personal_quantity=self.personal_quantity,
        )


class ProfileVaultSaveRequest(BaseModel):
    items: list[ProfileVaultSaveItemRequest]
    # The vault_version the client loaded; a Vault changed since refuses the save (409).
    # Optional for older clients. A SHA-256 hex digest is 64 characters.
    vault_version: str | None = Field(default=None, max_length=64)


class ProfileUpdateRequest(BaseModel):
    username: str | None = Field(default=None, min_length=3, max_length=20)
    selected_title_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def validate_fields(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("At least one profile field must be updated.")
        return self

    @model_validator(mode="after")
    def normalize_username(self) -> Self:
        if "username" in self.model_fields_set and self.username is not None:
            self.username = auth_services.validate_public_username(self.username)
        return self


__all__ = [
    "ProfileCurrentSeasonResponse",
    "ProfileEnvelope",
    "ProfileLeagueStatsResponse",
    "ProfileOpponentResponse",
    "ProfilePlayoffStatsResponse",
    "ProfileResponse",
    "ProfileTitleOptionResponse",
    "ProfileVaultCardResponse",
    "ProfileVaultDetailResponse",
    "ProfileVaultEnvelope",
    "ProfileVaultEntryResponse",
    "ProfileVaultOwnerResponse",
    "ProfileVaultSaveItemRequest",
    "ProfileVaultSaveRequest",
    "ProfileUpdateRequest",
    "ProfileVaultSummaryResponse",
]


ProfileVaultCardResponse.model_rebuild()
ProfileVaultEntryResponse.model_rebuild()
ProfileVaultDetailResponse.model_rebuild()
ProfileVaultEnvelope.model_rebuild()
ProfileVaultSaveItemRequest.model_rebuild()
ProfileVaultSaveRequest.model_rebuild()
