from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.modules.leagues.models import (
    LeagueInviteStatus,
    LeagueMembershipRole,
    LeagueMembershipStatus,
    LeagueStatus,
    LeagueVisibility,
    Notification,
    NotificationStatus,
    NotificationType,
    WeekDay,
)
from app.modules.leagues.services import (
    LeagueDetailResult,
    LeagueInviteMutationResult,
    LeagueMemberResult,
    LeagueMembersPage,
    LeagueSearchPage,
    LeagueSearchResult,
    NotificationPage,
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


class LeagueUserSummary(BaseModel):
    id: uuid.UUID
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


class LeagueInviteCreateRequest(BaseModel):
    invitee_user_id: uuid.UUID


class LeagueInviteTokenRequest(BaseModel):
    token: str = Field(min_length=1, max_length=512)

    @field_validator("token")
    @classmethod
    def normalize_token(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Invite token is required.")
        return normalized


class LeagueMemberResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    user: LeagueUserSummary
    role: LeagueMembershipRole
    status: LeagueMembershipStatus
    joined_at: datetime | None
    removed_at: datetime | None

    @classmethod
    def from_result(cls, result: LeagueMemberResult) -> Self:
        return cls(
            id=result.membership.id,
            user=LeagueUserSummary(
                id=result.user.id,
                username=result.user.username,
                display_name=result.user.display_name,
            ),
            role=result.membership.role,
            status=result.membership.status,
            joined_at=result.membership.joined_at,
            removed_at=result.membership.removed_at,
        )


class LeagueMembersResponse(BaseModel):
    items: list[LeagueMemberResponse]
    pagination: SearchPagination

    @classmethod
    def from_page(cls, page: LeagueMembersPage) -> Self:
        return cls(
            items=[LeagueMemberResponse.from_result(result) for result in page.results],
            pagination=SearchPagination(
                limit=page.limit,
                offset=page.offset,
                has_more=page.has_more,
            ),
        )


class LeagueInviteResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    league_id: uuid.UUID
    invitee: LeagueUserSummary
    invited_by: LeagueUserSummary
    status: LeagueInviteStatus
    expires_at: datetime
    sent_at: datetime | None
    resent_at: datetime | None
    accepted_at: datetime | None
    declined_at: datetime | None
    canceled_at: datetime | None

    @classmethod
    def from_result(cls, result: LeagueInviteMutationResult) -> Self:
        return cls(
            id=result.invite.id,
            league_id=result.invite.league_id,
            invitee=LeagueUserSummary(
                id=result.invitee.id,
                username=result.invitee.username,
                display_name=result.invitee.display_name,
            ),
            invited_by=LeagueUserSummary(
                id=result.actor.id,
                username=result.actor.username,
                display_name=result.actor.display_name,
            ),
            status=result.invite.status,
            expires_at=result.invite.expires_at,
            sent_at=result.invite.sent_at,
            resent_at=result.invite.resent_at,
            accepted_at=result.invite.accepted_at,
            declined_at=result.invite.declined_at,
            canceled_at=result.invite.canceled_at,
        )


class LeagueInviteEnvelope(BaseModel):
    invite: LeagueInviteResponse

    @classmethod
    def from_result(cls, result: LeagueInviteMutationResult) -> Self:
        return cls(invite=LeagueInviteResponse.from_result(result))


class NotificationResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    league_id: uuid.UUID | None
    actor_user_id: uuid.UUID | None
    type: NotificationType
    status: NotificationStatus
    title: str
    body: str | None
    resource_type: str | None
    resource_id: uuid.UUID | None
    metadata: dict[str, object]
    read_at: datetime | None
    archived_at: datetime | None
    created_at: datetime | None

    @classmethod
    def from_notification(cls, notification: Notification) -> Self:
        return cls(
            id=notification.id,
            league_id=notification.league_id,
            actor_user_id=notification.actor_user_id,
            type=notification.type,
            status=notification.status,
            title=notification.title,
            body=notification.body,
            resource_type=notification.resource_type,
            resource_id=notification.resource_id,
            metadata=dict(notification.metadata_json),
            read_at=notification.read_at,
            archived_at=notification.archived_at,
            created_at=notification.created_at,
        )


class NotificationsResponse(BaseModel):
    items: list[NotificationResponse]
    pagination: SearchPagination

    @classmethod
    def from_page(cls, page: NotificationPage) -> Self:
        return cls(
            items=[
                NotificationResponse.from_notification(notification)
                for notification in page.notifications
            ],
            pagination=SearchPagination(
                limit=page.limit,
                offset=page.offset,
                has_more=page.has_more,
            ),
        )


class NotificationEnvelope(BaseModel):
    notification: NotificationResponse

    @classmethod
    def from_notification(cls, notification: Notification) -> Self:
        return cls(notification=NotificationResponse.from_notification(notification))


__all__ = [
    "LeagueCreateRequest",
    "LeagueDetailResponse",
    "LeagueEnvelope",
    "LeagueInviteCreateRequest",
    "LeagueInviteEnvelope",
    "LeagueInviteTokenRequest",
    "LeagueMembersResponse",
    "LeagueSearchItem",
    "LeagueSearchResponse",
    "LeagueSettingsRequest",
    "NotificationEnvelope",
    "NotificationsResponse",
]
