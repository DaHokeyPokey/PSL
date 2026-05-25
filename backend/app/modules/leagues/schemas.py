from __future__ import annotations

import uuid
from datetime import date
from typing import Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.modules.leagues.models import (
    LeagueMembershipRole,
    LeagueStatus,
    LeagueVisibility,
    WeekDay,
)
from app.modules.leagues.services import (
    LeagueDetailResult,
    LeagueSearchPage,
    LeagueSearchResult,
)


class SearchPagination(BaseModel):
    limit: int
    offset: int
    has_more: bool


class LeagueSelectedSetResponse(BaseModel):
    id: uuid.UUID
    code: str
    name: str


class PublicLeagueSelectedSetResponse(BaseModel):
    code: str
    name: str


class LeagueCommissionerSummary(BaseModel):
    username: str
    display_name: str | None


class LeagueSettingsRequest(BaseModel):
    selected_set_id: uuid.UUID
    season_start_date: date
    week_start_day: WeekDay = WeekDay.SATURDAY
    season_end_date: date
    playoff_start_date: date | None = None
    playoff_end_date: date | None = None
    playoff_slots: int = Field(default=4)
    league_size_limit: int = Field(ge=1)
    deck_minimum_size: int = Field(default=40, ge=1)
    max_copies_per_card: int | None = Field(default=None, ge=1)
    visibility: LeagueVisibility = LeagueVisibility.PRIVATE

    @model_validator(mode="after")
    def validate_dates(self) -> Self:
        if self.season_end_date < self.season_start_date:
            raise ValueError("Season end date must be on or after season start date.")
        if (
            self.playoff_start_date is not None
            and self.playoff_end_date is not None
            and self.playoff_end_date < self.playoff_start_date
        ):
            raise ValueError("Playoff end date must be on or after playoff start date.")
        return self


class LeagueCreateRequest(LeagueSettingsRequest):
    name: str = Field(min_length=1, max_length=160)
    description: str | None = Field(default=None, max_length=5000)

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("League name is required.")
        return normalized

    @field_validator("description")
    @classmethod
    def normalize_description(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        return normalized or None


class LeagueDetailResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    name: str
    description: str | None
    status: LeagueStatus
    visibility: LeagueVisibility
    selected_set: LeagueSelectedSetResponse
    season_start_date: date
    week_start_day: WeekDay
    season_end_date: date
    playoff_start_date: date | None
    playoff_end_date: date | None
    playoff_slots: int
    league_size_limit: int
    deck_minimum_size: int
    max_copies_per_card: int | None
    active_member_count: int
    pending_invite_count: int
    current_user_role: LeagueMembershipRole | None
    user_is_member: bool
    user_has_pending_invite: bool

    @classmethod
    def from_result(cls, result: LeagueDetailResult) -> Self:
        league = result.league
        return cls(
            id=league.id,
            name=league.name,
            description=league.description,
            status=league.status,
            visibility=league.visibility,
            selected_set=LeagueSelectedSetResponse(
                id=result.selected_set.id,
                code=result.selected_set.code,
                name=result.selected_set.name,
            ),
            season_start_date=league.season_start_date,
            week_start_day=league.week_start_day,
            season_end_date=league.season_end_date,
            playoff_start_date=league.playoff_start_date,
            playoff_end_date=league.playoff_end_date,
            playoff_slots=league.playoff_slots,
            league_size_limit=league.league_size_limit,
            deck_minimum_size=league.deck_minimum_size,
            max_copies_per_card=league.max_copies_per_card,
            active_member_count=result.active_member_count,
            pending_invite_count=result.pending_invite_count,
            current_user_role=result.current_user_role,
            user_is_member=result.user_is_member,
            user_has_pending_invite=result.user_has_pending_invite,
        )


class LeagueEnvelope(BaseModel):
    league: LeagueDetailResponse

    @classmethod
    def from_result(cls, result: LeagueDetailResult) -> Self:
        return cls(league=LeagueDetailResponse.from_result(result))


class LeagueSearchItem(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    name: str
    selected_set: PublicLeagueSelectedSetResponse
    season_start_date: date
    status: LeagueStatus
    active_member_count: int
    league_size_limit: int
    commissioner: LeagueCommissionerSummary
    user_is_member: bool
    user_has_pending_invite: bool

    @classmethod
    def from_result(cls, result: LeagueSearchResult) -> Self:
        league = result.league
        return cls(
            id=league.id,
            name=league.name,
            selected_set=PublicLeagueSelectedSetResponse(
                code=result.selected_set.code,
                name=result.selected_set.name,
            ),
            season_start_date=league.season_start_date,
            status=league.status,
            active_member_count=result.active_member_count,
            league_size_limit=league.league_size_limit,
            commissioner=LeagueCommissionerSummary(
                username=result.commissioner.username,
                display_name=result.commissioner.display_name,
            ),
            user_is_member=result.user_is_member,
            user_has_pending_invite=result.user_has_pending_invite,
        )


class LeagueSearchResponse(BaseModel):
    items: list[LeagueSearchItem]
    pagination: SearchPagination

    @classmethod
    def from_page(cls, page: LeagueSearchPage) -> Self:
        return cls(
            items=[LeagueSearchItem.from_result(result) for result in page.results],
            pagination=SearchPagination(
                limit=page.limit,
                offset=page.offset,
                has_more=page.has_more,
            ),
        )


__all__ = [
    "LeagueCreateRequest",
    "LeagueDetailResponse",
    "LeagueEnvelope",
    "LeagueSearchItem",
    "LeagueSearchResponse",
    "LeagueSettingsRequest",
]
