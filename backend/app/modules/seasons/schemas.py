from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.modules.cards.models import ScryfallSet
from app.modules.cards.schemas import CardSearchItem
from app.modules.imports.limits import MAX_DECK_CARDS
from app.modules.profile.avatars import season_member_avatar_url
from app.modules.seasons.models import (
    SEASON_RULES_MAX_LENGTH,
    Notification,
    NotificationStatus,
    NotificationType,
    SeasonFinalSnapshot,
    SeasonInviteStatus,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracketStatus,
    SeasonResultSubmissionKind,
    SeasonScheduleKind,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.seasons.playoffs import PlayoffBracketResult
from app.modules.seasons.results import (
    MatchPlayerTimeZone,
    MatchResultContext,
    MatchResultScore,
    MatchResultView,
)
from app.modules.seasons.schedules import (
    ScheduleMatchDraft,
    ScheduleMatchResult,
    ScheduleResult,
    ScheduleResultSummary,
    ScheduleValidationResult,
)
from app.modules.seasons.services import (
    CommissionerDashboardMemberResult,
    CommissionerDashboardResult,
    CommissionerSeasonFocusResult,
    CommissionerSeasonNeedingActionResult,
    NotificationPage,
    SeasonCatchUpResult,
    SeasonCreateDefaultsResult,
    SeasonDetailResult,
    SeasonDraftPage,
    SeasonInviteCandidatePage,
    SeasonInviteCandidateResult,
    SeasonInviteLookupResult,
    SeasonInviteMutationResult,
    SeasonListPage,
    SeasonParticipantResult,
    SeasonParticipantsPage,
    SeasonParticipationCapabilities,
    SeasonRulesCopySourceResult,
    SeasonRulesState,
    SeasonRulesVersionResult,
)
from app.modules.seasons.shared import (
    MAX_PACK_COUNT,
    MAX_PLAYOFF_PLAYERS,
    MAX_WEEK_NUMBER,
    CommissionerSeasonAction,
    _business_today,
    _user_name,
    _weekly_add_current_week,
)
from app.modules.seasons.standings import StandingRow
from app.modules.users.models import User


class SearchPagination(BaseModel):
    limit: int
    offset: int
    has_more: bool


class SeasonSelectedSetResponse(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    group_code: str | None
    group_name: str | None

    @classmethod
    def from_set(cls, set_record: ScryfallSet) -> Self:
        return cls(
            id=set_record.id,
            code=set_record.code,
            name=set_record.name,
            group_code=set_record.group_code,
            group_name=set_record.group_name,
        )


class SeasonBasicLandSetResponse(BaseModel):
    code: str
    name: str


class PublicSeasonSelectedSetResponse(BaseModel):
    code: str
    name: str


class SeasonCommissionerSummary(BaseModel):
    username: str
    display_name: str | None


class SeasonUserSummary(BaseModel):
    id: uuid.UUID
    username: str
    display_name: str | None


class SeasonMemberSummary(SeasonUserSummary):
    avatar_url: str | None


SETTINGS_VERSION_DESCRIPTION = (
    "The season's updated_at as the settings form loaded it; a settings save from any other "
    "version, or with none, is refused with 409 season_settings_stale (#909)."
)
RULES_VERSION_DESCRIPTION = (
    "The latest rules version's id as the rules editor loaded it, or an empty string before any "
    "rules; a rules save from any other version, or with none, is refused with 409 "
    "season_rules_stale (#969)."
)


class SeasonSettingsRequest(BaseModel):
    selected_set_id: uuid.UUID | None = None
    secondary_selected_set_id: uuid.UUID | None = None
    additional_selected_set_ids: list[uuid.UUID] = Field(default_factory=list)
    season_start_date: date | None = None
    week_start_day: WeekDay = WeekDay.SATURDAY
    business_timezone: str = Field(default="America/New_York", min_length=1, max_length=64)
    season_end_date: date | None = None
    playoff_start_date: date | None = None
    playoff_end_date: date | None = None
    playoff_slots: int = Field(default=4)
    participant_limit: int = Field(default=8, ge=1, le=MAX_PLAYOFF_PLAYERS)
    include_commissioner_as_member: bool = True
    deck_minimum_size: int = Field(default=40, ge=1, le=MAX_DECK_CARDS)
    initial_pack_count: int = Field(default=6, ge=0, le=MAX_PACK_COUNT)
    season_pack_count: int = Field(default=15, ge=0, le=MAX_PACK_COUNT)
    secondary_season_pack_count: int = Field(default=0, ge=0, le=MAX_PACK_COUNT)
    max_copies_per_card: int | None = Field(default=None, ge=1, le=MAX_DECK_CARDS)

    @model_validator(mode="after")
    def validate_dates(self) -> Self:
        if (
            self.season_start_date is not None
            and self.season_end_date is not None
            and self.season_end_date < self.season_start_date
        ):
            raise ValueError("Season end date must be on or after season start date.")
        if (
            self.playoff_start_date is not None
            and self.playoff_end_date is not None
            and self.playoff_end_date < self.playoff_start_date
        ):
            raise ValueError("Playoff end date must be on or after playoff start date.")
        if (
            self.season_end_date is not None
            and self.playoff_start_date is not None
            and self.playoff_start_date <= self.season_end_date
        ):
            raise ValueError("Playoff start date must be after regular season end date.")
        if self.initial_pack_count > self.season_pack_count:
            raise ValueError("Initial pack count cannot exceed season pack count.")

        additional_set_ids = list(self.additional_selected_set_ids)
        if not additional_set_ids and self.secondary_selected_set_id is not None:
            additional_set_ids = [self.secondary_selected_set_id]
        if len(set(additional_set_ids)) != len(additional_set_ids):
            raise ValueError("Additional sets must be unique.")
        if self.selected_set_id is not None and self.selected_set_id in additional_set_ids:
            raise ValueError("Base set cannot also be an additional set.")
        if (
            self.secondary_selected_set_id is not None
            and additional_set_ids
            and self.secondary_selected_set_id != additional_set_ids[0]
        ):
            raise ValueError("Secondary set must be the first additional set.")
        self.additional_selected_set_ids = additional_set_ids
        self.secondary_selected_set_id = additional_set_ids[0] if additional_set_ids else None

        if not additional_set_ids and self.secondary_season_pack_count != 0:
            raise ValueError("Secondary season pack count requires an additional deck set.")
        return self

    @field_validator("business_timezone")
    @classmethod
    def normalize_business_timezone(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Business timezone is required.")
        if normalized != "America/New_York":
            raise ValueError("Business timezone must be America/New_York.")
        return normalized


class SeasonCreateRequest(SeasonSettingsRequest):
    name: str = Field(min_length=1, max_length=160)
    # A non-empty text becomes the season's first rules version.
    rules_text: str | None = Field(default=None, max_length=SEASON_RULES_MAX_LENGTH)

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Season name is required.")
        return normalized


class SeasonUpdateRequest(SeasonSettingsRequest):
    name: str | None = Field(default=None, min_length=1, max_length=160)
    # Optional only in the schema: a save without it is refused like an old one (409), as the
    # Vault's vault_version is (#627).
    settings_version: datetime | None = Field(default=None, description=SETTINGS_VERSION_DESCRIPTION)

    @field_validator("name")
    @classmethod
    def normalize_optional_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        if not normalized:
            raise ValueError("Season name is required.")
        return normalized


class SeasonDetailResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    name: str
    status: SeasonStatus
    selected_set: SeasonSelectedSetResponse | None
    selected_set_id: uuid.UUID | None
    secondary_selected_set: SeasonSelectedSetResponse | None
    secondary_selected_set_id: uuid.UUID | None
    additional_selected_sets: list[SeasonSelectedSetResponse]
    additional_selected_set_ids: list[uuid.UUID]
    season_start_date: date | None
    week_start_day: WeekDay
    business_timezone: str
    season_end_date: date | None
    playoff_start_date: date | None
    playoff_end_date: date | None
    playoff_slots: int
    participant_limit: int
    include_commissioner_as_member: bool
    deck_minimum_size: int
    initial_pack_count: int
    season_pack_count: int
    secondary_season_pack_count: int
    max_copies_per_card: int | None
    active_participant_count: int
    pending_invite_count: int
    current_user_role: SeasonParticipantRole | None
    user_is_participant: bool
    user_has_pending_invite: bool
    lifecycle_phase: str
    can_publish: bool
    publish_blockers: list[str]
    can_archive: bool
    can_cancel: bool = Field(
        description="Whether Cancel season would go through now: an upcoming or current season "
        "with no results and no Weekly Adds."
    )
    auto_archive_due_at: date | None
    # A season published after its start date opens in catch-up until the commissioner finishes it.
    catch_up: bool
    catch_up_finished_at: datetime | None
    in_catch_up: bool
    weekly_add_current_week: int = Field(
        description="The week the Weekly Add opens on: today's week, from 1; in catch-up, no later "
        "than the regular season's last week."
    )
    # Where the pools' included basic lands come from when none of the season's sets has any.
    included_basic_land_fallback_set: SeasonBasicLandSetResponse | None
    # The latest rules version; null when the commissioner never saved any.
    rules_text: str | None
    rules_updated_at: datetime | None
    rules_updated_by_name: str | None
    rules_version: str = Field(description=RULES_VERSION_DESCRIPTION)
    # The lowest pack counts the saved pools allow now; Initial packs locks once Pre-Week 1 closes.
    min_season_pack_count: int
    min_initial_pack_count: int
    initial_pack_count_locked: bool
    settings_version: datetime = Field(description=SETTINGS_VERSION_DESCRIPTION)

    @classmethod
    def from_result(cls, result: SeasonDetailResult) -> Self:
        season = result.season
        selected_set = result.selected_set
        secondary_selected_set = result.secondary_selected_set
        fallback_set = result.included_basic_land_fallback_set
        additional_selected_sets = result.additional_selected_sets or (
            (secondary_selected_set,) if secondary_selected_set is not None else ()
        )
        return cls(
            id=season.id,
            name=season.name,
            status=result.lifecycle.status,
            selected_set=(
                SeasonSelectedSetResponse.from_set(selected_set)
                if selected_set is not None
                else None
            ),
            selected_set_id=season.selected_set_id,
            secondary_selected_set=(
                SeasonSelectedSetResponse.from_set(secondary_selected_set)
                if secondary_selected_set is not None
                else None
            ),
            secondary_selected_set_id=season.secondary_selected_set_id,
            additional_selected_sets=[
                SeasonSelectedSetResponse.from_set(set_record)
                for set_record in additional_selected_sets
            ],
            additional_selected_set_ids=[set_record.id for set_record in additional_selected_sets],
            season_start_date=season.season_start_date,
            week_start_day=season.week_start_day,
            business_timezone=season.business_timezone,
            season_end_date=season.season_end_date,
            playoff_start_date=season.playoff_start_date,
            playoff_end_date=season.playoff_end_date,
            playoff_slots=season.playoff_slots,
            participant_limit=season.participant_limit,
            include_commissioner_as_member=season.include_commissioner_as_member,
            deck_minimum_size=season.deck_minimum_size,
            initial_pack_count=season.initial_pack_count,
            season_pack_count=season.season_pack_count,
            secondary_season_pack_count=season.secondary_season_pack_count,
            max_copies_per_card=season.max_copies_per_card,
            active_participant_count=result.active_participant_count,
            pending_invite_count=result.pending_invite_count,
            current_user_role=result.current_user_role,
            user_is_participant=result.user_is_participant,
            user_has_pending_invite=result.user_has_pending_invite,
            lifecycle_phase=result.lifecycle.phase,
            can_publish=result.lifecycle.can_publish,
            publish_blockers=list(result.lifecycle.publish_blockers),
            can_archive=result.lifecycle.can_archive,
            can_cancel=result.can_cancel,
            auto_archive_due_at=result.lifecycle.auto_archive_due_at,
            catch_up=bool(season.catch_up),
            catch_up_finished_at=season.catch_up_finished_at,
            in_catch_up=season.in_catch_up,
            weekly_add_current_week=_weekly_add_current_week(season, _business_today()),
            included_basic_land_fallback_set=(
                SeasonBasicLandSetResponse(code=fallback_set.code, name=fallback_set.name)
                if fallback_set is not None
                else None
            ),
            **SeasonRulesResponse.from_state(result.rules).model_dump(),
            min_season_pack_count=result.min_season_pack_count,
            min_initial_pack_count=result.min_initial_pack_count,
            initial_pack_count_locked=result.initial_pack_count_locked,
            settings_version=season.updated_at,
        )


class SeasonRulesUpdateRequest(BaseModel):
    rules_text: str = Field(max_length=SEASON_RULES_MAX_LENGTH)
    # Optional only in the schema: a save without it is refused like an old one (409), as the
    # settings save's settings_version is (#909). A UUID is 36 characters.
    rules_version: str | None = Field(
        default=None, max_length=36, description=RULES_VERSION_DESCRIPTION
    )


class SeasonRulesResponse(BaseModel):
    rules_text: str | None
    rules_updated_at: datetime | None
    rules_updated_by_name: str | None
    rules_version: str = Field(description=RULES_VERSION_DESCRIPTION)

    @classmethod
    def from_state(cls, state: SeasonRulesState | None) -> Self:
        if state is None:
            return cls(
                rules_text=None, rules_updated_at=None, rules_updated_by_name=None, rules_version=""
            )
        return cls(
            rules_text=state.rules_text,
            rules_updated_at=state.updated_at,
            rules_updated_by_name=state.updated_by_name,
            rules_version=str(state.id),
        )


class SeasonRulesVersionResponse(BaseModel):
    id: uuid.UUID
    created_at: datetime
    created_by_name: str | None

    @classmethod
    def from_result(cls, result: SeasonRulesVersionResult) -> Self:
        return cls(id=result.id, created_at=result.created_at, created_by_name=result.created_by_name)


class SeasonRulesVersionsResponse(BaseModel):
    items: list[SeasonRulesVersionResponse]


class SeasonRulesVersionDetailResponse(SeasonRulesVersionResponse):
    rules_text: str

    @classmethod
    def from_result(cls, result: SeasonRulesVersionResult) -> Self:
        return cls(
            id=result.id,
            created_at=result.created_at,
            created_by_name=result.created_by_name,
            rules_text=result.rules_text or "",
        )


class SeasonRulesCopySourceResponse(BaseModel):
    id: uuid.UUID
    name: str
    updated_at: datetime

    @classmethod
    def from_result(cls, result: SeasonRulesCopySourceResult) -> Self:
        return cls(id=result.season_id, name=result.season_name, updated_at=result.rules_updated_at)


class SeasonRulesCopySourcesResponse(BaseModel):
    items: list[SeasonRulesCopySourceResponse]


class SeasonEnvelope(BaseModel):
    season: SeasonDetailResponse

    @classmethod
    def from_result(cls, result: SeasonDetailResult) -> Self:
        return cls(season=SeasonDetailResponse.from_result(result))


class SeasonCatchUpMissingResultResponse(BaseModel):
    match_id: uuid.UUID
    round_number: int
    player_one_name: str
    player_two_name: str


class SeasonCatchUpMissingWeeklyAddResponse(BaseModel):
    user_id: uuid.UUID
    display_name: str
    week_numbers: list[int]


class SeasonCatchUpResponse(BaseModel):
    # Past regular-season matches with no result, and players missing a past week's Weekly Add.
    missing_results: list[SeasonCatchUpMissingResultResponse]
    missing_weekly_adds: list[SeasonCatchUpMissingWeeklyAddResponse]

    @classmethod
    def from_result(cls, result: SeasonCatchUpResult) -> Self:
        return cls(
            missing_results=[
                SeasonCatchUpMissingResultResponse(
                    match_id=item.match_id,
                    round_number=item.round_number,
                    player_one_name=item.player_one_name,
                    player_two_name=item.player_two_name,
                )
                for item in result.missing_results
            ],
            missing_weekly_adds=[
                SeasonCatchUpMissingWeeklyAddResponse(
                    user_id=item.user_id,
                    display_name=item.display_name,
                    week_numbers=list(item.week_numbers),
                )
                for item in result.missing_weekly_adds
            ],
        )


class SeasonCreateDefaultsResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    season_start_date: date
    week_start_day: WeekDay

    @classmethod
    def from_result(cls, result: SeasonCreateDefaultsResult) -> Self:
        return cls(
            season_start_date=result.season_start_date,
            week_start_day=result.week_start_day,
        )


class CommissionerSeasonFocusResponse(BaseModel):
    focus: str
    season: SeasonDetailResponse | None

    @classmethod
    def from_result(cls, result: CommissionerSeasonFocusResult) -> Self:
        return cls(
            focus=result.focus,
            season=(
                SeasonDetailResponse.from_result(result.detail)
                if result.detail is not None
                else None
            ),
        )


class CommissionerDashboardMemberResponse(BaseModel):
    user: SeasonUserSummary
    position: int
    match_record: str
    total_card_pool_count: int

    @classmethod
    def from_result(cls, result: CommissionerDashboardMemberResult) -> Self:
        return cls(
            user=SeasonUserSummary(
                id=result.user.id,
                username=result.user.username,
                display_name=result.user.display_name,
            ),
            position=result.position,
            match_record=result.match_record,
            total_card_pool_count=result.total_card_pool_count,
        )


class CommissionerSeasonNeedingActionResponse(BaseModel):
    id: uuid.UUID
    name: str
    action: CommissionerSeasonAction

    @classmethod
    def from_result(cls, result: CommissionerSeasonNeedingActionResult) -> Self:
        return cls(id=result.season.id, name=result.season.name, action=result.action)


class CommissionerDashboardResponse(BaseModel):
    focus: str
    season: SeasonDetailResponse | None
    current_week_label: str | None
    members: list[CommissionerDashboardMemberResponse]
    seasons_needing_action: list[CommissionerSeasonNeedingActionResponse]

    @classmethod
    def from_result(cls, result: CommissionerDashboardResult) -> Self:
        return cls(
            focus=result.focus,
            season=(
                SeasonDetailResponse.from_result(result.detail)
                if result.detail is not None
                else None
            ),
            current_week_label=result.current_week_label,
            members=[
                CommissionerDashboardMemberResponse.from_result(member)
                for member in result.members
            ],
            seasons_needing_action=[
                CommissionerSeasonNeedingActionResponse.from_result(item)
                for item in result.seasons_needing_action
            ],
        )


class SeasonDraftListResponse(BaseModel):
    items: list[SeasonDetailResponse]
    pagination: SearchPagination

    @classmethod
    def from_page(cls, page: SeasonDraftPage) -> Self:
        return cls(
            items=[SeasonDetailResponse.from_result(result) for result in page.results],
            pagination=SearchPagination(
                limit=page.limit,
                offset=page.offset,
                has_more=page.has_more,
            ),
        )


class SeasonListResponse(BaseModel):
    items: list[SeasonDetailResponse]
    pagination: SearchPagination

    @classmethod
    def from_page(cls, page: SeasonListPage) -> Self:
        return cls(
            items=[SeasonDetailResponse.from_result(result) for result in page.results],
            pagination=SearchPagination(
                limit=page.limit,
                offset=page.offset,
                has_more=page.has_more,
            ),
        )


class SeasonInviteCreateRequest(BaseModel):
    invitee_user_id: uuid.UUID


class SeasonInviteCandidateResponse(BaseModel):
    user_id: uuid.UUID
    username: str
    invite_id: uuid.UUID | None
    invite_status: str
    can_invite: bool

    @classmethod
    def from_result(cls, result: SeasonInviteCandidateResult) -> Self:
        return cls(
            user_id=result.user.id,
            username=result.user.username,
            invite_id=result.invite.id if result.invite is not None else None,
            invite_status=result.invite_status,
            can_invite=result.can_invite,
        )


class SeasonInviteCandidateSearchResponse(BaseModel):
    items: list[SeasonInviteCandidateResponse]
    pagination: SearchPagination

    @classmethod
    def from_page(cls, page: SeasonInviteCandidatePage) -> Self:
        return cls(
            items=[
                SeasonInviteCandidateResponse.from_result(result)
                for result in page.results
            ],
            pagination=SearchPagination(
                limit=page.limit,
                offset=page.offset,
                has_more=page.has_more,
            ),
        )


class SeasonInviteTokenRequest(BaseModel):
    token: str = Field(min_length=1, max_length=512)

    @field_validator("token")
    @classmethod
    def normalize_token(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Invite token is required.")
        return normalized


class SeasonParticipantResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    user: SeasonMemberSummary
    role: SeasonParticipantRole
    status: SeasonParticipantStatus
    joined_via: str
    joined_at: datetime | None
    removed_at: datetime | None
    available_actions: list[str] = Field(default_factory=list)

    @classmethod
    def from_result(cls, result: SeasonParticipantResult) -> Self:
        return cls(
            id=result.participant.id,
            user=SeasonMemberSummary(
                id=result.user.id,
                username=result.user.username,
                display_name=result.user.display_name,
                avatar_url=season_member_avatar_url(
                    season_id=result.participant.season_id,
                    user_id=result.user.id,
                    avatar_path=result.user.avatar_path,
                ),
            ),
            role=result.participant.role,
            status=result.participant.status,
            joined_via=result.participant.joined_via,
            joined_at=result.participant.joined_at,
            removed_at=result.participant.removed_at,
            available_actions=list(result.available_actions),
        )


class SeasonParticipationCapabilitiesResponse(BaseModel):
    can_invite_users: bool
    can_remove_participants: bool

    @classmethod
    def from_capabilities(cls, capabilities: SeasonParticipationCapabilities) -> Self:
        return cls(
            can_invite_users=capabilities.can_invite_users,
            can_remove_participants=capabilities.can_remove_participants,
        )


class SeasonParticipantsResponse(BaseModel):
    items: list[SeasonParticipantResponse]
    pending_invites: list[SeasonInviteResponse]
    capabilities: SeasonParticipationCapabilitiesResponse
    pagination: SearchPagination

    @classmethod
    def from_page(cls, page: SeasonParticipantsPage) -> Self:
        return cls(
            items=[SeasonParticipantResponse.from_result(result) for result in page.results],
            pending_invites=[
                SeasonInviteResponse.from_result(result) for result in page.pending_invites
            ],
            capabilities=SeasonParticipationCapabilitiesResponse.from_capabilities(
                page.capabilities
            ),
            pagination=SearchPagination(
                limit=page.limit,
                offset=page.offset,
                has_more=page.has_more,
            ),
        )


class SeasonInviteResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    season_id: uuid.UUID
    invitee: SeasonUserSummary
    invited_by: SeasonUserSummary
    status: SeasonInviteStatus
    expires_at: datetime
    sent_at: datetime | None
    resent_at: datetime | None
    accepted_at: datetime | None
    declined_at: datetime | None
    canceled_at: datetime | None
    available_actions: list[str] = Field(default_factory=list)

    @classmethod
    def from_result(cls, result: SeasonInviteMutationResult) -> Self:
        return cls(
            id=result.invite.id,
            season_id=result.invite.season_id,
            invitee=SeasonUserSummary(
                id=result.invitee.id,
                username=result.invitee.username,
                display_name=result.invitee.display_name,
            ),
            invited_by=SeasonUserSummary(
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
            available_actions=list(result.available_actions),
        )


class SeasonInviteEnvelope(BaseModel):
    invite: SeasonInviteResponse

    @classmethod
    def from_result(cls, result: SeasonInviteMutationResult) -> Self:
        return cls(invite=SeasonInviteResponse.from_result(result))


class SeasonInviteLookupSeasonResponse(BaseModel):
    id: uuid.UUID
    name: str
    set_code: str | None
    season_start_date: date | None
    season_end_date: date | None
    playoff_start_date: date | None
    playoff_end_date: date | None
    active_player_count: int
    participant_limit: int
    initial_pack_count: int
    joining_open: bool
    is_full: bool


class SeasonInviteLookupResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    status: SeasonInviteStatus
    expires_at: datetime
    invited_by_display_name: str
    canceled_by_display_name: str | None = Field(
        description="Who cancelled a cancelled invite; null for any other, or when unknown."
    )
    season: SeasonInviteLookupSeasonResponse


class SeasonInviteLookupEnvelope(BaseModel):
    invite: SeasonInviteLookupResponse | None = Field(
        description="Null when the invite is for another account, which learns nothing else about it."
    )

    @classmethod
    def from_result(cls, result: SeasonInviteLookupResult | None) -> Self:
        if result is None:
            return cls(invite=None)
        season = result.season
        return cls(
            invite=SeasonInviteLookupResponse(
                status=result.status,
                expires_at=result.invite.expires_at,
                invited_by_display_name=_user_name(
                    result.inviter.display_name, result.inviter.username
                ),
                canceled_by_display_name=(
                    _user_name(result.canceler.display_name, result.canceler.username)
                    if result.canceler
                    else None
                ),
                season=SeasonInviteLookupSeasonResponse(
                    id=season.id,
                    name=season.name,
                    set_code=result.set_code,
                    season_start_date=season.season_start_date,
                    season_end_date=season.season_end_date,
                    playoff_start_date=season.playoff_start_date,
                    playoff_end_date=season.playoff_end_date,
                    active_player_count=result.active_player_count,
                    participant_limit=season.participant_limit,
                    initial_pack_count=season.initial_pack_count,
                    joining_open=result.joining_open,
                    is_full=result.is_full,
                ),
            )
        )


class NotificationResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    season_id: uuid.UUID | None
    actor_user_id: uuid.UUID | None
    type: NotificationType
    status: NotificationStatus
    title: str
    body: str | None
    resource_type: str | None
    resource_id: uuid.UUID | None
    # Only the notification list fills this in, and only for season invites.
    invite_actionable: bool | None
    # Only the notification list fills these in (#272): the season's name, and the sender's
    # display name, else username; null without a season or sender.
    season_name: str | None
    actor_name: str | None
    # Only the notification list fills these in, for a match's notification (#707): the match's
    # week, else its playoff round, and whether the viewer plays in it; null for anything else.
    match_label: str | None
    viewer_in_match: bool | None
    metadata: dict[str, object]
    read_at: datetime | None
    archived_at: datetime | None
    created_at: datetime | None

    @classmethod
    def from_notification(
        cls,
        notification: Notification,
        *,
        invite_actionable: bool | None = None,
        season_name: str | None = None,
        actor_name: str | None = None,
        match_label: str | None = None,
        viewer_in_match: bool | None = None,
    ) -> Self:
        return cls(
            id=notification.id,
            season_id=notification.season_id,
            actor_user_id=notification.actor_user_id,
            type=notification.type,
            status=notification.status,
            title=notification.title,
            body=notification.body,
            resource_type=notification.resource_type,
            resource_id=notification.resource_id,
            invite_actionable=invite_actionable,
            season_name=season_name,
            actor_name=actor_name,
            match_label=match_label,
            viewer_in_match=viewer_in_match,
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
                NotificationResponse.from_notification(
                    notification,
                    invite_actionable=(
                        notification.resource_id in page.actionable_invite_ids
                        if notification.type is NotificationType.SEASON_INVITE
                        else None
                    ),
                    season_name=(
                        page.season_names.get(notification.season_id)
                        if notification.season_id is not None
                        else None
                    ),
                    actor_name=(
                        page.actor_names.get(notification.actor_user_id)
                        if notification.actor_user_id is not None
                        else None
                    ),
                    match_label=(
                        page.match_labels.get(notification.resource_id)
                        if notification.resource_type == "season_match"
                        and notification.resource_id is not None
                        else None
                    ),
                    viewer_in_match=(
                        notification.resource_id in page.played_match_ids
                        if notification.resource_type == "season_match"
                        and notification.resource_id in page.match_labels
                        else None
                    ),
                )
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


class ScheduleDraftMatchRequest(BaseModel):
    round_number: int = Field(ge=1)
    player_one_user_id: uuid.UUID
    player_two_user_id: uuid.UUID

    def to_draft(self) -> ScheduleMatchDraft:
        return ScheduleMatchDraft(
            round_number=self.round_number,
            player_one_user_id=self.player_one_user_id,
            player_two_user_id=self.player_two_user_id,
        )


class ScheduleDraftByeRequest(BaseModel):
    round_number: int = Field(ge=1)
    user_id: uuid.UUID


class ScheduleDraftReplaceRequest(BaseModel):
    replace_existing: bool = False
    matches: list[ScheduleDraftMatchRequest] = Field(default_factory=list)
    byes: list[ScheduleDraftByeRequest] = Field(default_factory=list)


class ScheduleDraftGenerationRequest(BaseModel):
    replace_existing: bool = False


class SchedulePublishedMatchEditRequest(BaseModel):
    round_number: int = Field(ge=1, le=MAX_WEEK_NUMBER)
    player_one_user_id: uuid.UUID
    player_two_user_id: uuid.UUID


class ScheduleMainTableRequest(BaseModel):
    is_main_table: bool


class ScheduleAgreedMatchTimeRequest(BaseModel):
    # A New York date with an optional time on it (D-155); a time alone sets its date. No date
    # and no time clears the agreement.
    agreed_match_date: date | None = None
    agreed_match_time_at: datetime | None = None


class ScheduleValidationResponse(BaseModel):
    is_valid: bool
    blockers: list[str]
    expected_rounds: int
    expected_pairings: int

    @classmethod
    def from_result(cls, result: ScheduleValidationResult) -> Self:
        return cls(
            is_valid=result.is_valid,
            blockers=list(result.blockers),
            expected_rounds=result.expected_rounds,
            expected_pairings=result.expected_pairings,
        )


class ScheduleValidationEnvelope(BaseModel):
    validation: ScheduleValidationResponse

    @classmethod
    def from_result(cls, result: ScheduleValidationResult) -> Self:
        return cls(validation=ScheduleValidationResponse.from_result(result))


class ScheduleRoundResponse(BaseModel):
    id: uuid.UUID
    round_number: int
    label: str
    round_start_date: date | None


class SchedulePlayerResponse(BaseModel):
    id: uuid.UUID
    username: str
    display_name: str | None
    avatar_url: str | None

    @classmethod
    def from_user(cls, user: User, *, season_id: uuid.UUID) -> Self:
        return cls(
            id=user.id,
            username=user.username,
            display_name=user.display_name,
            avatar_url=season_member_avatar_url(
                season_id=season_id, user_id=user.id, avatar_path=user.avatar_path
            ),
        )


class ScheduleResultSummaryResponse(BaseModel):
    status: str
    winner_user_id: uuid.UUID | None
    player_one_game_wins: int | None
    player_two_game_wins: int | None
    display_text: str

    @classmethod
    def from_result(cls, result: ScheduleResultSummary) -> Self:
        return cls(
            status=result.status,
            winner_user_id=result.winner_user_id,
            player_one_game_wins=result.player_one_game_wins,
            player_two_game_wins=result.player_two_game_wins,
            display_text=result.display_text,
        )


class ScheduleMatchResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    round_number: int
    round_label: str
    round_start_date: date | None
    status: SeasonMatchStatus
    is_bye: bool
    is_main_table: bool
    player_one: SchedulePlayerResponse | None
    player_two: SchedulePlayerResponse | None
    bye_player: SchedulePlayerResponse | None
    agreed_match_time_at: datetime | None
    agreed_match_date: date | None
    agreed_match_time_set_by_user_id: uuid.UUID | None
    result_summary: ScheduleResultSummaryResponse | None

    @classmethod
    def from_result(cls, result: ScheduleMatchResult) -> Self:
        season_id = result.match.season_id
        return cls(
            id=result.match.id,
            round_number=result.round.round_number,
            round_label=result.round.label,
            round_start_date=result.round.round_start_date,
            status=result.match.status,
            is_bye=result.match.is_bye,
            is_main_table=bool(result.match.is_main_table),
            player_one=(
                SchedulePlayerResponse.from_user(result.player_one, season_id=season_id)
                if result.player_one is not None
                else None
            ),
            player_two=(
                SchedulePlayerResponse.from_user(result.player_two, season_id=season_id)
                if result.player_two is not None
                else None
            ),
            bye_player=(
                SchedulePlayerResponse.from_user(result.bye_player, season_id=season_id)
                if result.bye_player is not None
                else None
            ),
            agreed_match_time_at=result.match.agreed_match_time_at,
            agreed_match_date=result.match.agreed_match_date,
            agreed_match_time_set_by_user_id=result.match.agreed_match_time_set_by_user_id,
            result_summary=(
                ScheduleResultSummaryResponse.from_result(result.result_summary)
                if result.result_summary is not None
                else None
            ),
        )


class ScheduleResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    season_id: uuid.UUID
    status: SeasonScheduleStatus
    version: int
    published_at: datetime | None
    rounds: list[ScheduleRoundResponse]
    matches: list[ScheduleMatchResponse]
    validation: ScheduleValidationResponse
    warnings: list[str] = Field(default_factory=list)
    # The saved roster, so a player an edit left without a fixture still shows.
    participants: list[SchedulePlayerResponse] = Field(default_factory=list)

    @classmethod
    def from_result(cls, result: ScheduleResult) -> Self:
        return cls(
            id=result.schedule.id,
            season_id=result.schedule.season_id,
            status=result.schedule.status,
            version=result.schedule.version,
            published_at=result.schedule.published_at,
            rounds=[
                ScheduleRoundResponse(
                    id=round_record.id,
                    round_number=round_record.round_number,
                    label=round_record.label,
                    round_start_date=round_record.round_start_date,
                )
                for round_record in result.rounds
            ],
            matches=[ScheduleMatchResponse.from_result(match) for match in result.matches],
            validation=ScheduleValidationResponse.from_result(result.validation),
            warnings=list(result.warnings),
            participants=[
                SchedulePlayerResponse.from_user(user, season_id=result.schedule.season_id)
                for user in result.participants
            ],
        )


class ScheduleEnvelope(BaseModel):
    schedule: ScheduleResponse

    @classmethod
    def from_result(cls, result: ScheduleResult) -> Self:
        return cls(schedule=ScheduleResponse.from_result(result))


class ScheduleMatchEnvelope(BaseModel):
    match: ScheduleMatchResponse

    @classmethod
    def from_result(cls, result: ScheduleMatchResult) -> Self:
        return cls(match=ScheduleMatchResponse.from_result(result))


def _normalized_note(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    return normalized or None


class ResultSubmissionRequest(BaseModel):
    winner_user_id: uuid.UUID
    player_one_game_wins: int = Field(ge=0, le=2)
    player_two_game_wins: int = Field(ge=0, le=2)
    note: str | None = Field(default=None, max_length=5000)
    season_deck_id: uuid.UUID | None = None

    @field_validator("note")
    @classmethod
    def normalize_note(cls, value: str | None) -> str | None:
        return _normalized_note(value)

    def to_score(self) -> MatchResultScore:
        return MatchResultScore(
            winner_user_id=self.winner_user_id,
            player_one_game_wins=self.player_one_game_wins,
            player_two_game_wins=self.player_two_game_wins,
        )


ENTRY_VERSION_DESCRIPTION = (
    "The entry's updated_at as the player saw it; a changed entry is refused."
)


class ResultEditRequest(ResultSubmissionRequest):
    entry_version: datetime = Field(description=ENTRY_VERSION_DESCRIPTION)


class ResultConfirmRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entry_version: datetime = Field(description=ENTRY_VERSION_DESCRIPTION)
    season_deck_id: uuid.UUID | None = None


class ResultDisputeRequest(ResultConfirmRequest):
    note: str | None = Field(default=None, max_length=5000)

    @field_validator("note")
    @classmethod
    def normalize_note(cls, value: str | None) -> str | None:
        return _normalized_note(value)


class ResultResolutionRequest(BaseModel):
    submission_id: uuid.UUID | None = None
    winner_user_id: uuid.UUID | None = None
    player_one_game_wins: int | None = Field(default=None, ge=0, le=2)
    player_two_game_wins: int | None = Field(default=None, ge=0, le=2)

    def to_score(self) -> MatchResultScore | None:
        if (
            self.winner_user_id is None
            or self.player_one_game_wins is None
            or self.player_two_game_wins is None
        ):
            return None
        return MatchResultScore(
            winner_user_id=self.winner_user_id,
            player_one_game_wins=self.player_one_game_wins,
            player_two_game_wins=self.player_two_game_wins,
        )


class ResultForfeitRequest(BaseModel):
    winner_user_id: uuid.UUID


class SubmittedDeckCardResponse(BaseModel):
    card_printing_id: uuid.UUID
    card_name: str
    set_code: str
    collector_number: str
    # The printing's summary, so the match page's deck pop-up needs no card search (#468).
    card: CardSearchItem


class SubmittedDeckResponse(BaseModel):
    season_deck_id: uuid.UUID | None = Field(description="Null once the deck is deleted.")
    season_deck_name: str
    current_deck_name: str | None = Field(
        description="The deck's name now, which a later rename can change; null once the deck is gone."
    )
    cards: list[SubmittedDeckCardResponse]


class ResultSubmissionResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    user_id: uuid.UUID
    kind: SeasonResultSubmissionKind
    # An entry or a confirmation carries the score; a dispute carries none.
    winner_user_id: uuid.UUID | None
    player_one_game_wins: int | None
    player_two_game_wins: int | None
    note: str | None
    season_deck_id: uuid.UUID | None = Field(
        description="Null unless this viewer may see the deck, as for submitted_deck."
    )
    season_deck_name: str | None = Field(
        description="Null unless this viewer may see the deck, as for submitted_deck."
    )
    current_deck_name: str | None = Field(
        description=(
            "The deck's name now, which a later rename can change; null once the deck is gone, "
            "and unless this viewer may see the deck."
        )
    )
    has_deck: bool = Field(
        description="Whether the player chose a deck, for every viewer; never which one."
    )
    submitted_deck: SubmittedDeckResponse | None
    submitted_at: datetime
    updated_at: datetime = Field(
        description="The entry's version, which Edit, Withdraw, Confirm and Dispute send back."
    )


class MatchResultResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    match_id: uuid.UUID
    status: SeasonMatchResultStatus
    winner_user_id: uuid.UUID | None
    player_one_game_wins: int | None
    player_two_game_wins: int | None
    attempt_number: int
    auto_confirm_at: datetime | None = Field(
        description="When the unanswered entry confirms itself, for those who see it."
    )
    resolved_by_user_id: uuid.UUID | None = Field(
        description="The commissioner or admin who settled it; None when the players did."
    )
    resolved_at: datetime | None
    resolution_source: str | None = Field(
        description=(
            "How it became final: player_confirm, deadline_confirm, submission_chosen, "
            "corrected, forfeit or cancelled."
        )
    )
    submissions: list[ResultSubmissionResponse]

    @classmethod
    def from_context(cls, context: MatchResultContext) -> Self:
        result = context.result
        return cls(
            id=result.id,
            match_id=result.match_id,
            status=result.status,
            winner_user_id=result.winner_user_id,
            player_one_game_wins=result.player_one_game_wins,
            player_two_game_wins=result.player_two_game_wins,
            attempt_number=result.attempt_number,
            auto_confirm_at=context.auto_confirm_at,
            resolved_by_user_id=result.resolved_by_user_id,
            resolved_at=result.resolved_at,
            resolution_source=result.resolution_source,
            submissions=[
                ResultSubmissionResponse(
                    id=submission.id,
                    user_id=submission.user_id,
                    kind=submission.kind,
                    winner_user_id=submission.winner_user_id,
                    player_one_game_wins=submission.player_one_game_wins,
                    player_two_game_wins=submission.player_two_game_wins,
                    note=submission.note,
                    # A deck this viewer may not see keeps its id and name hidden too (#494,
                    # #498): an id seen on an earlier confirmed result would give its name away.
                    season_deck_id=(
                        submission.season_deck_id
                        if submission.id in context.submitted_deck_cards
                        else None
                    ),
                    season_deck_name=(
                        submission.season_deck_name
                        if submission.id in context.submitted_deck_cards
                        else None
                    ),
                    # Loaded only for the decks this viewer may see.
                    current_deck_name=context.current_deck_names.get(submission.id),
                    # The stored name, not the link, which a deck delete clears (#511).
                    has_deck=submission.season_deck_name is not None,
                    submitted_deck=(
                        SubmittedDeckResponse(
                            season_deck_id=submission.season_deck_id,
                            season_deck_name=submission.season_deck_name,
                            current_deck_name=context.current_deck_names.get(submission.id),
                            cards=[
                                SubmittedDeckCardResponse(
                                    card_printing_id=card.snapshot.card_printing_id,
                                    card_name=card.snapshot.card_name,
                                    set_code=card.snapshot.set_code,
                                    collector_number=card.snapshot.collector_number,
                                    card=CardSearchItem.from_result(card.printing),
                                )
                                for card in context.submitted_deck_cards[submission.id]
                            ],
                        )
                        # The service loads the deck cards only for decks this viewer may see.
                        if submission.id in context.submitted_deck_cards
                        and submission.season_deck_name is not None
                        else None
                    ),
                    submitted_at=submission.submitted_at,
                    updated_at=submission.updated_at,
                )
                for submission in context.visible_submissions
            ],
        )


class MatchResultEnvelope(BaseModel):
    result: MatchResultResponse | None = Field(
        description=(
            "None while the match has no result row. A withdrawal or reset leaves a pending result "
            "with no entry instead."
        )
    )
    locked_reason: str | None = Field(
        default=None,
        description=(
            "Why the match page treats the result as locked; None when it doesn't. The lock is "
            "conservative: before the bracket is finalized, a later playoff match that has started "
            "blocks only a change of winner, not a same-winner score correction."
        ),
    )

    @classmethod
    def from_context(cls, context: MatchResultContext) -> Self:
        return cls(result=MatchResultResponse.from_context(context))


class MatchResultPlayerResponse(BaseModel):
    id: uuid.UUID
    time_zone: str | None = Field(
        description=(
            "The player's profile time zone, an IANA name; None if they saved none. Only the match's "
            "two players, admins and the season's commissioners see it; None for everyone else."
        )
    )

    @classmethod
    def from_player(cls, player: MatchPlayerTimeZone) -> Self:
        return cls(id=player.user_id, time_zone=player.time_zone)


class MatchResultReadEnvelope(MatchResultEnvelope):
    # The read's own envelope: no result write answers with the players (D-214).
    player_one: MatchResultPlayerResponse | None
    player_two: MatchResultPlayerResponse | None

    @classmethod
    def from_view(cls, view: MatchResultView) -> Self:
        return cls(
            result=MatchResultResponse.from_context(view.context) if view.context else None,
            locked_reason=view.locked_reason,
            player_one=(
                MatchResultPlayerResponse.from_player(view.player_one) if view.player_one else None
            ),
            player_two=(
                MatchResultPlayerResponse.from_player(view.player_two) if view.player_two else None
            ),
        )


class StandingsMemberResponse(BaseModel):
    id: uuid.UUID
    username: str
    display_name: str | None
    avatar_url: str | None


class StandingRowResponse(BaseModel):
    rank: int
    member: StandingsMemberResponse
    match_record: str
    game_wins: int
    total_points: int
    power_ranking: str

    @classmethod
    def from_row(cls, row: StandingRow, *, season_id: uuid.UUID) -> Self:
        return cls(
            rank=row.rank,
            member=StandingsMemberResponse(
                id=row.user.id,
                username=row.user.username,
                display_name=row.user.display_name,
                avatar_url=season_member_avatar_url(
                    season_id=season_id, user_id=row.user.id, avatar_path=row.user.avatar_path
                ),
            ),
            match_record=row.match_record,
            game_wins=row.game_wins,
            total_points=row.total_points,
            power_ranking=row.power_ranking,
        )

    @classmethod
    def from_snapshot(cls, row: dict[str, object], *, season_id: uuid.UUID) -> Self:
        user_id = uuid.UUID(str(row["user_id"]))
        avatar_path = row.get("avatar_path")
        return cls(
            rank=int(str(row["rank"])),
            member=StandingsMemberResponse(
                id=user_id,
                username=str(row["username"]),
                display_name=(
                    str(row["display_name"]) if row.get("display_name") is not None else None
                ),
                avatar_url=season_member_avatar_url(
                    season_id=season_id,
                    user_id=user_id,
                    avatar_path=avatar_path if isinstance(avatar_path, str) else None,
                ),
            ),
            match_record=str(row["match_record"]),
            game_wins=int(str(row["game_wins"])),
            total_points=int(str(row["total_points"])),
            power_ranking=str(row["power_ranking"]),
        )


class StandingsResponse(BaseModel):
    standings: list[StandingRowResponse]

    @classmethod
    def from_rows(cls, rows: tuple[StandingRow, ...], *, season_id: uuid.UUID) -> Self:
        return cls(
            standings=[StandingRowResponse.from_row(row, season_id=season_id) for row in rows]
        )

    @classmethod
    def from_snapshot_rows(cls, rows: list[dict[str, object]], *, season_id: uuid.UUID) -> Self:
        return cls(
            standings=[StandingRowResponse.from_snapshot(row, season_id=season_id) for row in rows]
        )


class PlayoffGenerateRequest(BaseModel):
    pass


class PlayoffSeedAdjustmentRequest(BaseModel):
    seed_user_ids: list[uuid.UUID] = Field(min_length=1)


class PlayoffPublishRequest(BaseModel):
    # Publish the draft's seeds even when the standings now order the players differently (#594).
    keep_seed_order: bool = False


class PlayoffScheduleResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    season_id: uuid.UUID
    kind: SeasonScheduleKind
    status: SeasonScheduleStatus
    version: int
    published_at: datetime | None


class PlayoffSeedResponse(BaseModel):
    id: uuid.UUID
    seed_number: int
    user_id: uuid.UUID
    season_participant_id: uuid.UUID
    final_place: int | None
    final_label: str | None


class PlayoffMatchResponse(BaseModel):
    id: uuid.UUID
    round_number: int
    match_number: int
    label: str
    bracket_stage: str
    match_id: uuid.UUID | None
    player_one_seed_number: int | None
    player_one_user_id: uuid.UUID | None
    player_two_seed_number: int | None
    player_two_user_id: uuid.UUID | None
    winner_user_id: uuid.UUID | None
    loser_user_id: uuid.UUID | None
    winner_place: int | None
    loser_place: int | None
    # The bracket match (by this list's id) and slot, player_one or player_two, that this match's winner
    # and loser go to; None when they go nowhere.
    winner_to_match_id: uuid.UUID | None
    winner_to_slot: str | None
    loser_to_match_id: uuid.UUID | None
    loser_to_slot: str | None
    agreed_match_time_at: datetime | None
    agreed_match_date: date | None
    agreed_match_time_set_by_user_id: uuid.UUID | None
    # The linked match's result status, as on the weekly board (#498): tbd, entered, dispute,
    # confirmed, forfeit or cancelled. Null in a draft bracket and before a match is linked.
    result_status: str | None = None
    # Each player's games won once the result is final; null until then (#746).
    player_one_game_wins: int | None = None
    player_two_game_wins: int | None = None
    # The round's first and last day; null without a playoff start date (#746).
    round_start_date: date | None = None
    round_end_date: date | None = None


class PlayoffBracketResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    season_id: uuid.UUID
    status: SeasonPlayoffBracketStatus
    size: int
    schedule: PlayoffScheduleResponse
    generated_at: datetime
    generated_by_user_id: uuid.UUID
    published_at: datetime | None
    published_by_user_id: uuid.UUID | None
    finalized_at: datetime | None
    finalized_by_user_id: uuid.UUID | None
    reopened_at: datetime | None
    reopened_by_user_id: uuid.UUID | None
    champion_user_id: uuid.UUID | None
    # Any playoff result or submission so far, so approval can't be reopened; null for anyone but
    # the season's commissioners and admins (#748).
    result_activity_started: bool | None
    seeds: list[PlayoffSeedResponse]
    matches: list[PlayoffMatchResponse]
    warnings: list[str] = Field(default_factory=list)

    @classmethod
    def from_result(cls, result: PlayoffBracketResult) -> Self:
        bracket = result.bracket
        schedule = result.schedule
        season_matches = {season_match.id: season_match for season_match in result.season_matches}
        return cls(
            id=bracket.id,
            season_id=bracket.season_id,
            status=bracket.status,
            size=bracket.size,
            schedule=PlayoffScheduleResponse(
                id=schedule.id,
                season_id=schedule.season_id,
                kind=schedule.kind,
                status=schedule.status,
                version=schedule.version,
                published_at=schedule.published_at,
            ),
            generated_at=bracket.generated_at,
            generated_by_user_id=bracket.generated_by_user_id,
            published_at=bracket.published_at,
            published_by_user_id=bracket.published_by_user_id,
            finalized_at=bracket.finalized_at,
            finalized_by_user_id=bracket.finalized_by_user_id,
            reopened_at=bracket.reopened_at,
            reopened_by_user_id=bracket.reopened_by_user_id,
            champion_user_id=bracket.champion_user_id,
            result_activity_started=result.result_activity_started,
            seeds=[
                PlayoffSeedResponse(
                    id=seed.id,
                    seed_number=seed.seed_number,
                    user_id=seed.user_id,
                    season_participant_id=seed.season_participant_id,
                    final_place=seed.final_place,
                    final_label=seed.final_label,
                )
                for seed in result.seeds
            ],
            matches=[
                PlayoffMatchResponse(
                    id=match.id,
                    round_number=match.round_number,
                    match_number=match.match_number,
                    label=match.label,
                    bracket_stage=match.bracket_stage,
                    match_id=match.match_id,
                    player_one_seed_number=match.player_one_seed_number,
                    player_one_user_id=match.player_one_user_id,
                    player_two_seed_number=match.player_two_seed_number,
                    player_two_user_id=match.player_two_user_id,
                    winner_user_id=match.winner_user_id,
                    loser_user_id=match.loser_user_id,
                    winner_place=match.winner_place,
                    loser_place=match.loser_place,
                    winner_to_match_id=match.winner_to_match_id,
                    winner_to_slot=match.winner_to_slot,
                    loser_to_match_id=match.loser_to_match_id,
                    loser_to_slot=match.loser_to_slot,
                    agreed_match_time_at=(
                        linked.agreed_match_time_at if linked is not None else None
                    ),
                    agreed_match_date=linked.agreed_match_date if linked is not None else None,
                    agreed_match_time_set_by_user_id=(
                        linked.agreed_match_time_set_by_user_id if linked is not None else None
                    ),
                    result_status=summary.status if summary is not None else None,
                    player_one_game_wins=(
                        summary.player_one_game_wins if summary is not None else None
                    ),
                    player_two_game_wins=(
                        summary.player_two_game_wins if summary is not None else None
                    ),
                    round_start_date=round_start,
                    round_end_date=round_end,
                )
                for match in result.matches
                # The schedule match the bracket slot links to, once it has both players.
                for linked in [season_matches.get(match.match_id) if match.match_id else None]
                for summary in [result.result_summaries.get(linked.id) if linked else None]
                for round_start, round_end in [
                    result.round_dates.get(match.round_number, (None, None))
                ]
            ],
            warnings=list(result.warnings),
        )


class PlayoffBracketEnvelope(BaseModel):
    playoff_bracket: PlayoffBracketResponse

    @classmethod
    def from_result(cls, result: PlayoffBracketResult) -> Self:
        return cls(playoff_bracket=PlayoffBracketResponse.from_result(result))


class RegularSeasonSnapshotEnvelope(BaseModel):
    regular_season_snapshot: dict[str, object]
    captured_at: datetime

    @classmethod
    def from_snapshot(cls, snapshot: SeasonFinalSnapshot) -> Self:
        return cls(
            regular_season_snapshot=snapshot.snapshot_json,
            captured_at=snapshot.captured_at,
        )


__all__ = [
    "MatchResultEnvelope",
    "MatchResultPlayerResponse",
    "MatchResultReadEnvelope",
    "NotificationEnvelope",
    "NotificationsResponse",
    "PlayoffBracketEnvelope",
    "PlayoffGenerateRequest",
    "PlayoffSeedAdjustmentRequest",
    "RegularSeasonSnapshotEnvelope",
    "ResultConfirmRequest",
    "ResultDisputeRequest",
    "ResultEditRequest",
    "ResultForfeitRequest",
    "ResultResolutionRequest",
    "ResultSubmissionRequest",
    "ScheduleAgreedMatchTimeRequest",
    "ScheduleDraftByeRequest",
    "ScheduleDraftGenerationRequest",
    "ScheduleDraftMatchRequest",
    "ScheduleDraftReplaceRequest",
    "ScheduleEnvelope",
    "ScheduleMainTableRequest",
    "ScheduleMatchEnvelope",
    "SchedulePublishedMatchEditRequest",
    "ScheduleValidationEnvelope",
    "CommissionerDashboardResponse",
    "CommissionerSeasonFocusResponse",
    "SeasonCreateRequest",
    "SeasonCatchUpResponse",
    "SeasonDraftListResponse",
    "SeasonEnvelope",
    "SeasonRulesCopySourceResponse",
    "SeasonRulesCopySourcesResponse",
    "SeasonRulesResponse",
    "SeasonRulesUpdateRequest",
    "SeasonRulesVersionDetailResponse",
    "SeasonRulesVersionResponse",
    "SeasonRulesVersionsResponse",
    "SeasonInviteCandidateSearchResponse",
    "SeasonInviteCandidateResponse",
    "SeasonInviteCreateRequest",
    "SeasonInviteEnvelope",
    "SeasonInviteTokenRequest",
    "SeasonListResponse",
    "SeasonParticipationCapabilitiesResponse",
    "SeasonParticipantsResponse",
    "SeasonSettingsRequest",
    "SeasonUpdateRequest",
    "StandingsResponse",
]
