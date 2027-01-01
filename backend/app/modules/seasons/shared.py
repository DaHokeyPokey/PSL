"""Shared season result types, errors, loaders, lifecycle rules, and validation."""

from __future__ import annotations

import uuid
from collections.abc import Collection, Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Any, Literal, Protocol, cast
from urllib.parse import quote
from zoneinfo import ZoneInfo

from sqlalchemy import CompoundSelect, exists, func, or_, select
from sqlalchemy.orm import aliased

from app.core.security import generate_urlsafe_token, hash_secret, secrets_match, utc_now
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.email import SeasonInviteEmailPreview
from app.modules.auth.models import GlobalRole, Role, UserRole
from app.modules.auth.rbac import ADMIN_ROLE_SLUG, has_permission, load_user_rbac_state
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.cards.services import load_included_basic_land_fallback_set
from app.modules.imports.limits import MAX_DECK_CARDS
from app.modules.seasons.models import (
    Notification,
    NotificationStatus,
    NotificationType,
    Season,
    SeasonAdditionalSet,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonResultSubmission,
    SeasonRulesVersion,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.users.models import User, UserStatus
from app.modules.vault.models import SeasonCardPoolEntry, SeasonCardPoolWeeklyIntakeEntry

INVITE_TOKEN_TTL = timedelta(days=7)

INVITE_TOKEN_HASH_PURPOSE = "season-invite-token"

BUSINESS_TIMEZONE = "America/New_York"

ARCHIVE_GRACE_PERIOD = timedelta(days=7)

# Every active player makes the playoffs; the largest bracket has 16 slots plus a play-in.
MAX_PLAYOFF_PLAYERS = 17

# Request limits (#450, AID-351): far above any real season, yet no value overflows an
# INTEGER column or a timedelta. A Weekly Add allowance is pack count x 14, so the pack
# cap also keeps it below the Vault quantity limit.
MAX_PACK_COUNT = 100
# A pack's cards: allowances and the season cap count in packs of this size.
PACK_SIZE = 14
# A week or round number.
MAX_WEEK_NUMBER = 1_000

PUBLISHED_LIFECYCLE_STATUSES = (
    SeasonStatus.SCHEDULED,
    SeasonStatus.ACTIVE,
    SeasonStatus.COMPLETED,
)

RESERVED_LIFECYCLE_STATUSES = (
    SeasonStatus.DRAFT,
    SeasonStatus.SCHEDULED,
    SeasonStatus.ACTIVE,
    SeasonStatus.COMPLETED,
)

# A season has ended once its playoffs are finalized or it is archived; its cards are then
# the players' own Vault copies and no longer locked.
ENDED_SEASON_STATUSES = (SeasonStatus.COMPLETED, SeasonStatus.ARCHIVED)

CommissionerSeasonFocusKind = Literal["current", "upcoming", "latest_completed", "none"]

CommissionerSeasonAction = Literal["archive", "finish_catch_up"]

SeasonInviteCandidateStatus = Literal["accepted", "declined", "inviteable", "pending"]

class SeasonDbSession(Protocol):
    def add(self, value: object) -> None:
        pass

    async def execute(self, statement: Any) -> Any:
        pass

    async def flush(self) -> None:
        pass

    async def commit(self) -> None:
        pass

    async def rollback(self) -> None:
        pass

@dataclass(frozen=True)
class SeasonLifecycleState:
    status: SeasonStatus
    phase: str
    can_publish: bool
    publish_blockers: tuple[str, ...]
    can_archive: bool
    auto_archive_due_at: date | None

@dataclass(frozen=True)
class SeasonRulesState:
    rules_text: str
    updated_at: datetime
    updated_by_name: str | None
    # The rules version's id: a rules save sends it back, and the server refuses an older one (#969).
    id: uuid.UUID


@dataclass(frozen=True)
class SeasonRulesVersionResult:
    id: uuid.UUID
    created_at: datetime
    created_by_name: str | None
    # Only a single-version read carries the text.
    rules_text: str | None = None


@dataclass(frozen=True)
class SeasonRulesCopySourceResult:
    season_id: uuid.UUID
    season_name: str
    rules_updated_at: datetime


@dataclass(frozen=True)
class SeasonDetailResult:
    season: Season
    selected_set: ScryfallSet | None
    active_participant_count: int
    pending_invite_count: int
    current_user_role: SeasonParticipantRole | None
    user_is_participant: bool
    user_has_pending_invite: bool
    lifecycle: SeasonLifecycleState
    secondary_selected_set: ScryfallSet | None = None
    additional_selected_sets: tuple[ScryfallSet, ...] = ()
    included_basic_land_fallback_set: ScryfallSet | None = None
    rules: SeasonRulesState | None = None
    # The lowest pack counts the saved pools allow now, and whether Pre-Week 1 has closed (#459).
    min_season_pack_count: int = 0
    min_initial_pack_count: int = 0
    initial_pack_count_locked: bool = False
    # Whether Cancel season would go through now, by the cancel's own rule (#910). No default:
    # every detail, a settings save's too, asks _cancel_refusal.
    can_cancel: bool = field(kw_only=True)

@dataclass(frozen=True)
class CreatedSeasonResult:
    detail: SeasonDetailResult

@dataclass(frozen=True)
class SeasonCreateDefaultsResult:
    season_start_date: date
    week_start_day: WeekDay

@dataclass(frozen=True)
class CommissionerSeasonFocusResult:
    focus: CommissionerSeasonFocusKind
    detail: SeasonDetailResult | None

@dataclass(frozen=True)
class CommissionerDashboardMemberResult:
    user: User
    position: int
    match_record: str
    total_card_pool_count: int

@dataclass(frozen=True)
class CommissionerSeasonNeedingActionResult:
    season: Season
    action: CommissionerSeasonAction

@dataclass(frozen=True)
class CommissionerDashboardResult:
    focus: CommissionerSeasonFocusKind
    detail: SeasonDetailResult | None
    current_week_label: str | None = None
    members: tuple[CommissionerDashboardMemberResult, ...] = ()
    # Seasons other than the focus that still wait on the commissioner (#628).
    seasons_needing_action: tuple[CommissionerSeasonNeedingActionResult, ...] = ()

@dataclass(frozen=True)
class SeasonDraftPage:
    results: list[SeasonDetailResult]
    limit: int
    offset: int
    has_more: bool

@dataclass(frozen=True)
class SeasonListPage:
    results: list[SeasonDetailResult]
    limit: int
    offset: int
    has_more: bool

@dataclass(frozen=True)
class SeasonParticipantResult:
    participant: SeasonParticipant
    user: User
    available_actions: tuple[str, ...] = ()

@dataclass(frozen=True)
class SeasonParticipationCapabilities:
    can_invite_users: bool
    can_remove_participants: bool

@dataclass(frozen=True)
class SeasonParticipantsPage:
    results: list[SeasonParticipantResult]
    pending_invites: list[SeasonInviteMutationResult]
    capabilities: SeasonParticipationCapabilities
    limit: int
    offset: int
    has_more: bool

@dataclass(frozen=True)
class SeasonInviteMutationResult:
    invite: SeasonInvite
    season: Season
    invitee: User
    actor: User
    raw_invite_token: str = field(default="", repr=False)
    email_preview: SeasonInviteEmailPreview | None = field(default=None, repr=False)
    available_actions: tuple[str, ...] = ()


# The invite behind an email link, for its invitee (#751, #754).
@dataclass(frozen=True)
class SeasonInviteLookupResult:
    invite: SeasonInvite
    # The stored status, or expired for a pending invite past its expiry.
    status: SeasonInviteStatus
    season: Season
    inviter: User
    # Who cancelled a cancelled invite: a commissioner, or the one who published the schedule (AID-784).
    canceler: User | None
    set_code: str | None
    active_player_count: int
    joining_open: bool
    is_full: bool

@dataclass(frozen=True)
class SeasonInviteCandidateResult:
    user: User
    invite_status: SeasonInviteCandidateStatus
    can_invite: bool
    invite: SeasonInvite | None = None

@dataclass(frozen=True)
class SeasonInviteCandidatePage:
    results: list[SeasonInviteCandidateResult]
    limit: int
    offset: int
    has_more: bool

@dataclass(frozen=True)
class RemovedSeasonParticipantResult:
    participant: SeasonParticipant
    user: User | None = None

@dataclass(frozen=True)
class NotificationPage:
    notifications: list[Notification]
    limit: int
    offset: int
    has_more: bool
    actionable_invite_ids: frozenset[uuid.UUID]
    # The page's season names and sender names (display name, else username) by id (#272).
    season_names: dict[uuid.UUID, str] = field(default_factory=dict)
    actor_names: dict[uuid.UUID, str] = field(default_factory=dict)
    # The page's matches by id, named as their notices name them (MatchNotice), and the ones the
    # viewer plays in (#707).
    match_labels: dict[uuid.UUID, str] = field(default_factory=dict)
    played_match_ids: frozenset[uuid.UUID] = frozenset()

@dataclass(frozen=True)
class SeasonCatchUpMissingResult:
    match_id: uuid.UUID
    round_number: int
    player_one_name: str
    player_two_name: str

@dataclass(frozen=True)
class SeasonCatchUpMissingWeeklyAdd:
    user_id: uuid.UUID
    display_name: str
    week_numbers: tuple[int, ...]

@dataclass(frozen=True)
class SeasonCatchUpResult:
    """What finishing catch-up would leave unentered: past matches and past weeks' Weekly Adds."""

    missing_results: tuple[SeasonCatchUpMissingResult, ...]
    missing_weekly_adds: tuple[SeasonCatchUpMissingWeeklyAdd, ...]

class SeasonServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message

class SeasonNotFoundError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=404, code="season_not_found", message="Season not found.")

class SeasonMemberAvatarNotFoundError(SeasonServiceError):
    # One answer for every refusal, so it never tells whether a player exists or has a picture.
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="season_member_avatar_not_found",
            message="Avatar not found.",
        )

class SeasonForbiddenError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=403,
            code="season_permission_denied",
            message="Season permission denied.",
        )

class SeasonValidationError(SeasonServiceError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(status_code=422, code=code, message=message)

class SeasonCapacityError(SeasonValidationError):
    def __init__(self) -> None:
        super().__init__(
            code="season_capacity_too_small",
            message="Participant limit cannot be below active participants plus pending invites.",
        )

class SeasonConflictError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="season_lifecycle_conflict",
            message="Season dates overlap an existing draft or season.",
        )

class SeasonSettingsStaleError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="season_settings_stale",
            message="These settings changed since you opened them. Check them and save again.",
        )

class SeasonRulesStaleError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="season_rules_stale",
            message="These rules changed since you opened them. Check them and save again.",
        )

class SeasonNotInCatchUpError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="season_not_in_catch_up",
            message="This season is not in catch-up.",
        )

class SeasonInCatchUpError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="season_in_catch_up",
            message="Finish catch-up before archiving this season.",
        )

def format_display_date(value: date) -> str:
    # The app's full date format for messages people read, "Sat, Jun 6, 2026", not ISO.
    return f"{value:%a}, {value:%b} {value.day}, {value.year}"


def format_match_time(moment: datetime, timezone: str | None) -> str:
    # The app's match time (formatMatchTime), "Wed, Dec 2, 9:00 PM EST", in the reader's profile
    # timezone, else the league's. Built by hand because %-d and %-I fail on Windows.
    local = moment.astimezone(ZoneInfo(timezone or BUSINESS_TIMEZONE))
    hour = local.hour % 12 or 12
    return f"{local:%a}, {local:%b} {local.day}, {hour}:{local:%M} {local:%p} {local.tzname()}"


def format_match_date(value: date) -> str:
    # A match agreed for a date without a time (D-155), "Wed, Dec 9", as formatMatchDate shows it.
    return f"{value:%a}, {value:%b} {value.day}"


def agreed_match_start(
    *, agreed_match_date: date | None, agreed_match_time_at: datetime | None
) -> datetime | None:
    """When a match starts (#527, D-155, #583), as agreedMatchStart works it out on the match
    page: at its agreed time; else 12:00 AM New York on its agreed date; else not yet known."""
    if agreed_match_time_at is not None:
        return agreed_match_time_at
    if agreed_match_date is not None:
        return datetime.combine(agreed_match_date, time(), tzinfo=ZoneInfo(BUSINESS_TIMEZONE))
    return None


def _round_last_day(first_day: date) -> date:
    # A week or playoff round runs seven New York days, as matchRound gives the match time picker.
    return first_day + timedelta(days=6)


def _date_in_round(day: date, *, first_day: date) -> bool:
    """Whether a New York date is one of the round's (#813). A time is in the round when its New
    York date is: the picker's span runs from the first day's midnight to the one after the last."""
    return first_day <= day <= _round_last_day(first_day)


def _clear_agreement_outside_round(match: SeasonMatch, *, first_day: date | None) -> bool:
    """Clears an agreed date its moved round no longer holds, with its time and setter (#813), and
    says whether it did. A round with no dates holds any day."""
    if (
        match.agreed_match_date is None
        or first_day is None
        or _date_in_round(match.agreed_match_date, first_day=first_day)
    ):
        return False
    match.agreed_match_time_at = None
    match.agreed_match_date = None
    match.agreed_match_time_set_by_user_id = None
    return True


class PlayoffEndBeforeBracketError(SeasonServiceError):
    def __init__(self, bracket_end_date: date) -> None:
        super().__init__(
            status_code=409,
            code="playoff_end_date_before_bracket",
            message=(
                f"The playoff bracket runs until {format_display_date(bracket_end_date)}, so the playoff end "
                "date cannot be earlier. Refresh the page to load the current dates, then save again."
            ),
        )

class SelectedSetNotFoundError(SeasonValidationError):
    def __init__(self) -> None:
        super().__init__(code="selected_set_not_found", message="Selected set is not available.")

class SeasonInviteCapacityError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=409, code="season_capacity_full", message="Season is full.")

class SeasonInviteValidationError(SeasonServiceError):
    def __init__(self, *, code: str, message: str, status_code: int = 422) -> None:
        super().__init__(status_code=status_code, code=code, message=message)

class SeasonInviteNotFoundError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="season_invite_not_found",
            message="Season invite not found.",
        )

class InvalidSeasonInviteTokenError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=400,
            code="invalid_or_expired_invite",
            message="Invalid or expired invite.",
        )

class SeasonParticipationWindowError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="participation_window_closed",
            message="Season participation is closed.",
        )

class SeasonParticipantRemovalWindowError(SeasonServiceError):
    def __init__(self, *, season_started: bool) -> None:
        super().__init__(
            status_code=409,
            code="participant_removal_window_closed",
            message=(
                "Participants can only be removed before the season starts."
                if season_started
                else "Participants can't be removed after the regular-season schedule is published."
            ),
        )

class NotificationNotFoundError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="notification_not_found",
            message="Notification not found.",
        )

def season_invite_token_hash(raw_token: str) -> str:
    return hash_secret(raw_token, purpose=INVITE_TOKEN_HASH_PURPOSE)

def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles

def _business_today(now: datetime | None = None) -> date:
    timestamp = now or utc_now()
    return timestamp.astimezone(ZoneInfo(BUSINESS_TIMEZONE)).date()

def _current_round(
    rounds: tuple[SeasonScheduleRound, ...],
    *,
    now: datetime | None = None,
) -> SeasonScheduleRound | None:
    """The current week: the latest round started by the league's today, else the first (#514)."""
    if not rounds:
        return None
    today = _business_today(now)
    active = [round_record for round_record in rounds if round_record.round_start_date is not None]
    started_rounds = [
        round_record
        for round_record in active
        if round_record.round_start_date is not None and round_record.round_start_date <= today
    ]
    if started_rounds:
        return max(started_rounds, key=lambda round_record: round_record.round_number)
    return min(rounds, key=lambda round_record: round_record.round_number)

def _week_day_index(week_day: WeekDay) -> int:
    return {
        WeekDay.MONDAY: 0,
        WeekDay.TUESDAY: 1,
        WeekDay.WEDNESDAY: 2,
        WeekDay.THURSDAY: 3,
        WeekDay.FRIDAY: 4,
        WeekDay.SATURDAY: 5,
        WeekDay.SUNDAY: 6,
    }[week_day]

def _first_week_participation_cutoff_date(season: Season) -> date | None:
    if season.season_start_date is None:
        return None
    days_until_next_week_start = (
        _week_day_index(season.week_start_day) - season.season_start_date.weekday()
    ) % 7
    if days_until_next_week_start == 0:
        days_until_next_week_start = 7
    return season.season_start_date + timedelta(days=days_until_next_week_start - 1)

def _participation_cutoff_passed(season: Season, *, now: datetime | None = None) -> bool:
    cutoff_date = _first_week_participation_cutoff_date(season)
    return cutoff_date is not None and _business_today(now) > cutoff_date

def _season_participation_window_open(season: Season, *, now: datetime | None = None) -> bool:
    # In catch-up the start date has passed, so only the published schedule closes joining.
    if season.in_catch_up:
        return True
    lifecycle = _lifecycle_state(season, now=now)
    if lifecycle.phase in {"draft", "scheduled"}:
        return True
    if lifecycle.phase == "regular_season":
        return not _participation_cutoff_passed(season, now=now)
    return False

async def _has_published_regular_schedule(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
) -> bool:
    # A published schedule can't be replaced, so its roster can no longer change.
    result = await db.execute(
        select(SeasonSchedule.id).where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
        )
    )
    return result.scalars().first() is not None

async def _season_joining_open(
    db: SeasonDbSession,
    *,
    season: Season,
    now: datetime | None = None,
) -> bool:
    return _season_participation_window_open(
        season, now=now
    ) and not await _has_published_regular_schedule(db, season_id=season.id)

def _invite_live(invite: SeasonInvite, season: Season, *, now: datetime) -> bool:
    """Whether the invite can still be answered: pending, inside its 7 days, and the season
    still taking players (#953). Every invite reader and answer goes by this.

    Publishing the schedule closes joining too, but publishing cancels the pending invites.
    """
    return (
        invite.status is SeasonInviteStatus.PENDING
        and invite.expires_at > now
        and _season_participation_window_open(season, now=now)
    )

def _participant_removal_window_open(season: Season, *, now: datetime | None = None) -> bool:
    # In catch-up the start date has passed, so only the published schedule closes removals.
    return (
        season.in_catch_up
        or season.season_start_date is None
        or _business_today(now) < season.season_start_date
    )

def _catch_up_current_week(season: Season, today: date) -> int:
    """The Weekly Add's current week, capped at the regular season's last week; 0 without a start."""
    start, end = season.season_start_date, season.season_end_date
    if start is None:
        return 0
    week = (today - start).days // 7 + 1
    return week if end is None else min(week, (end - start).days // 7 + 1)


def _weekly_add_current_week(season: Season, today: date) -> int:
    """The week the Weekly Add opens on: today's week, from 1; catch-up stops at the last week it
    lists (#461)."""
    if season.in_catch_up:
        return max(1, _catch_up_current_week(season, today))
    start = season.season_start_date
    return 1 if start is None else max(1, (today - start).days // 7 + 1)


async def _season_removal_open(
    db: SeasonDbSession,
    *,
    season: Season,
    now: datetime | None = None,
) -> bool:
    return _participant_removal_window_open(
        season, now=now
    ) and not await _has_published_regular_schedule(db, season_id=season.id)

def _playoff_round_count(player_count: int) -> int:
    # Everyone plays: an odd field adds a play-in week before the bracket of the even remainder.
    if player_count <= 2:
        return 1
    bracket_size = player_count - player_count % 2
    return (bracket_size - 1).bit_length() + player_count % 2

def derive_playoff_end_date(*, playoff_start_date: date, player_count: int) -> date:
    championship_round_date = playoff_start_date + timedelta(
        days=7 * (_playoff_round_count(player_count) - 1)
    )
    # The final may be played on any day of its round (#908).
    return _round_last_day(championship_round_date)

def _season_lifecycle_window(season: Season) -> tuple[date, date] | None:
    if season.season_start_date is None:
        return None
    playoff_end_date = season.playoff_end_date
    if playoff_end_date is None and season.playoff_start_date is not None:
        playoff_end_date = derive_playoff_end_date(
            playoff_start_date=season.playoff_start_date,
            player_count=season.participant_limit,
        )
    if playoff_end_date is None:
        return None
    return season.season_start_date, playoff_end_date + ARCHIVE_GRACE_PERIOD

def _date_on_or_after_week_day(candidate: date, week_day: WeekDay) -> date:
    days_until_week_day = (_week_day_index(week_day) - candidate.weekday()) % 7
    return candidate + timedelta(days=days_until_week_day)

def _windows_overlap(first: tuple[date, date], second: tuple[date, date]) -> bool:
    first_start, first_end = first
    second_start, second_end = second
    return first_start <= second_end and second_start <= first_end

def _normalized_season_name(name: str) -> str:
    return name.strip().casefold()

async def _load_season_name_conflict(
    db: SeasonDbSession,
    *,
    name: str,
    exclude_season_id: uuid.UUID | None = None,
) -> Season | None:
    normalized_name = _normalized_season_name(name)
    if not normalized_name:
        return None

    statement = select(Season).where(func.lower(func.trim(Season.name)) == normalized_name)
    if exclude_season_id is not None:
        statement = statement.where(Season.id != exclude_season_id)

    result = await db.execute(statement)
    return cast(Season | None, result.scalars().first())

async def _validate_unique_season_name(
    db: SeasonDbSession,
    *,
    name: str,
    exclude_season_id: uuid.UUID | None = None,
) -> None:
    conflict = await _load_season_name_conflict(
        db,
        name=name,
        exclude_season_id=exclude_season_id,
    )
    if conflict is not None:
        raise SeasonValidationError(
            code="season_name_not_unique",
            message="Season name must be unique across all seasons and drafts.",
        )

def _publish_blockers(season: Season) -> tuple[str, ...]:
    blockers: list[str] = []
    if not season.name.strip():
        blockers.append("season_name_required")
    if season.selected_set_id is None:
        blockers.append("selected_set_required")
    if season.season_start_date is None:
        blockers.append("season_start_date_required")
    if season.season_end_date is None:
        blockers.append("regular_season_end_date_required")
    if season.playoff_start_date is None:
        blockers.append("playoff_start_date_required")
    if season.playoff_end_date is None:
        blockers.append("playoff_end_date_required")
    if season.playoff_slots not in {2, 4, 6, 8}:
        blockers.append("valid_playoff_slots_required")
    if (
        season.initial_pack_count < 0
        or season.season_pack_count < 0
        or season.initial_pack_count > season.season_pack_count
        or season.secondary_season_pack_count < 0
        or (season.secondary_selected_set_id is None and season.secondary_season_pack_count != 0)
    ):
        blockers.append("valid_pack_counts_required")
    if (
        season.season_start_date is not None
        and season.season_end_date is not None
        and season.season_end_date < season.season_start_date
    ):
        blockers.append("valid_regular_season_dates_required")
    if (
        season.playoff_start_date is not None
        and season.playoff_end_date is not None
        and season.playoff_end_date < season.playoff_start_date
    ):
        blockers.append("valid_playoff_dates_required")
    return tuple(blockers)

# The setting each publish blocker names in the publish refusal (#563).
_PUBLISH_BLOCKER_MESSAGES = {
    "season_name_required": "a name",
    "selected_set_required": "a set",
    "season_start_date_required": "a season start date",
    "regular_season_end_date_required": "a regular-season end date",
    "playoff_start_date_required": "a playoff start date",
    "playoff_end_date_required": "a playoff end date",
    "valid_playoff_slots_required": "2, 4, 6 or 8 playoff slots",
    "valid_pack_counts_required": "valid pack counts",
    "valid_regular_season_dates_required": "a regular-season end date after its start date",
    "valid_playoff_dates_required": "a playoff end date after its start date",
}


def _publish_blocked_message(blockers: tuple[str, ...]) -> str:
    names = [_PUBLISH_BLOCKER_MESSAGES[blocker] for blocker in blockers]
    listed = names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"
    return f"This season needs {listed} before it can be published."

def _lifecycle_state(season: Season, *, now: datetime | None = None) -> SeasonLifecycleState:
    today = _business_today(now)
    blockers = _publish_blockers(season)
    if season.status is SeasonStatus.DRAFT:
        return SeasonLifecycleState(
            status=SeasonStatus.DRAFT,
            phase="draft",
            can_publish=not blockers,
            publish_blockers=blockers,
            can_archive=False,
            auto_archive_due_at=None,
        )
    if season.status is SeasonStatus.ARCHIVED:
        return SeasonLifecycleState(
            status=SeasonStatus.ARCHIVED,
            phase="archived",
            can_publish=False,
            publish_blockers=("season_already_archived",),
            can_archive=False,
            auto_archive_due_at=None,
        )

    if season.season_start_date is None or season.season_end_date is None:
        return SeasonLifecycleState(
            status=season.status,
            phase="published_incomplete",
            can_publish=False,
            publish_blockers=blockers,
            can_archive=False,
            auto_archive_due_at=None,
        )

    playoff_start_date = season.playoff_start_date
    playoff_end_date = season.playoff_end_date
    if playoff_start_date is not None and playoff_end_date is None:
        playoff_end_date = derive_playoff_end_date(
            playoff_start_date=playoff_start_date,
            player_count=season.participant_limit,
        )
    auto_archive_due_at = (
        playoff_end_date + ARCHIVE_GRACE_PERIOD if playoff_end_date is not None else None
    )

    if today < season.season_start_date:
        phase = "scheduled"
        status = SeasonStatus.SCHEDULED
    elif today <= season.season_end_date:
        phase = "regular_season"
        status = SeasonStatus.ACTIVE
    elif playoff_start_date is not None and today < playoff_start_date:
        phase = "pre_playoffs"
        status = SeasonStatus.ACTIVE
    elif (
        playoff_start_date is not None
        and playoff_end_date is not None
        and today <= playoff_end_date
    ):
        phase = "playoffs"
        status = SeasonStatus.ACTIVE
    elif auto_archive_due_at is not None and today >= auto_archive_due_at:
        phase = "archive_overdue"
        status = SeasonStatus.COMPLETED
    else:
        phase = "archive_ready"
        status = SeasonStatus.COMPLETED
    # Finalizing the playoff final stores COMPLETED, often before the playoff end date (#640).
    if season.status is SeasonStatus.COMPLETED:
        status = SeasonStatus.COMPLETED

    return SeasonLifecycleState(
        status=status,
        phase=phase,
        can_publish=False,
        publish_blockers=("season_already_published",),
        # Catch-up holds a season open until it is finished, whatever its dates say.
        can_archive=phase in {"archive_ready", "archive_overdue"} and not season.in_catch_up,
        auto_archive_due_at=auto_archive_due_at,
    )


async def _cancel_refusal(
    db: SeasonDbSession,
    *,
    season: Season,
    lifecycle: SeasonLifecycleState,
) -> SeasonValidationError | None:
    """Why Cancel season refuses this season, or None: the one rule behind the cancel and the
    detail's can_cancel (#910)."""
    allowed_statuses = {SeasonStatus.SCHEDULED, SeasonStatus.ACTIVE}
    # Catch-up holds a season current whatever its dates say, so it can be canceled (#633).
    if season.status not in allowed_statuses or (
        lifecycle.status not in allowed_statuses and not season.in_catch_up
    ):
        return SeasonValidationError(
            code="season_cancel_not_allowed",
            message="Only upcoming or current seasons can be canceled.",
        )
    # Play starts at the first entered or recorded result or saved Weekly Add, even one reset or
    # taken back since (AID-995); a cancel would delete them.
    play_started = select(
        or_(
            exists().where(SeasonResultSubmission.season_id == season.id),
            exists().where(
                SeasonMatchResult.season_id == season.id,
                SeasonMatchResult.status.in_(
                    (SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.FORFEIT)
                ),
            ),
            # A commissioner's score or forfeit has no entry, and a reset or match cancel since
            # overwrites its result row; its audit row stays (AID-998).
            exists().where(
                AuditLog.season_id == season.id,
                AuditLog.outcome == AuditOutcome.SUCCEEDED,
                AuditLog.action.in_(("match.result_correct", "match.result_forfeit")),
            ),
            exists().where(SeasonCardPoolWeeklyIntakeEntry.season_id == season.id),
        )
    )
    if (await db.execute(play_started)).scalars().first():
        return SeasonValidationError(
            code="season_cancel_not_allowed",
            message="This season has results or Weekly Adds, so it can't be canceled.",
        )
    return None

async def _load_allowed_set(
    db: SeasonDbSession, *, set_id: uuid.UUID, held: bool = False
) -> ScryfallSet | None:
    """A set a season may use; `held` is a set the season already has, kept after a Scryfall
    sync takes it out of play (D-118)."""
    statement = select(ScryfallSet).where(ScryfallSet.id == set_id)
    if not held:
        statement = statement.where(ScryfallSet.is_allowed_for_beta.is_(True))
    result = await db.execute(statement)
    return cast(ScryfallSet | None, result.scalars().first())

async def _load_additional_sets(
    db: SeasonDbSession,
    *,
    selected_set_id: uuid.UUID | None,
    additional_selected_set_ids: list[uuid.UUID],
    held_set_ids: Collection[uuid.UUID] = (),
) -> tuple[ScryfallSet, ...]:
    if len(set(additional_selected_set_ids)) != len(additional_selected_set_ids):
        raise SeasonValidationError(
            code="duplicate_additional_set",
            message="Additional sets must be unique.",
        )
    if selected_set_id is not None and selected_set_id in additional_selected_set_ids:
        raise SeasonValidationError(
            code="base_set_is_additional",
            message="Base set cannot also be an additional set.",
        )

    records: list[ScryfallSet] = []
    for set_id in additional_selected_set_ids:
        set_record = await _load_allowed_set(db, set_id=set_id, held=set_id in held_set_ids)
        if set_record is None:
            raise SelectedSetNotFoundError()
        records.append(set_record)
    return tuple(records)

async def _load_season_additional_sets(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
) -> tuple[ScryfallSet, ...]:
    result = await db.execute(
        select(ScryfallSet)
        .join(SeasonAdditionalSet, SeasonAdditionalSet.set_id == ScryfallSet.id)
        .where(SeasonAdditionalSet.season_id == season_id)
        .order_by(SeasonAdditionalSet.position.asc())
    )
    return tuple(cast(list[ScryfallSet], result.scalars().all()))

async def _load_season(db: SeasonDbSession, *, season_id: uuid.UUID) -> Season | None:
    result = await db.execute(select(Season).where(Season.id == season_id))
    return cast(Season | None, result.scalars().first())

async def _load_season_for_update(db: SeasonDbSession, *, season_id: uuid.UUID) -> Season | None:
    result = await db.execute(select(Season).where(Season.id == season_id).with_for_update())
    return cast(Season | None, result.scalars().first())

async def _load_user(db: SeasonDbSession, *, user_id: uuid.UUID) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id))
    return cast(User | None, result.scalars().first())

def _user_name(display_name: str | None, username: str) -> str:
    return display_name or username


async def _load_latest_rules_version(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
) -> SeasonRulesVersion | None:
    result = await db.execute(
        select(SeasonRulesVersion)
        .where(SeasonRulesVersion.season_id == season_id)
        .order_by(SeasonRulesVersion.created_at.desc(), SeasonRulesVersion.id.desc())
        .limit(1)
    )
    return cast(SeasonRulesVersion | None, result.scalars().first())


async def _rules_state(db: SeasonDbSession, version: SeasonRulesVersion) -> SeasonRulesState:
    saver = await _load_user(db, user_id=version.created_by_user_id)
    return SeasonRulesState(
        rules_text=version.rules_text,
        updated_at=version.created_at,
        updated_by_name=_user_name(saver.display_name, saver.username) if saver else None,
        id=version.id,
    )


async def _load_current_rules(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
) -> SeasonRulesState | None:
    version = await _load_latest_rules_version(db, season_id=season_id)
    return await _rules_state(db, version) if version is not None else None

async def _load_active_participants(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
) -> list[SeasonParticipant]:
    result = await db.execute(
        select(SeasonParticipant).where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
    )
    return list(result.scalars().all())

async def _load_pending_invites(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
) -> list[SeasonInvite]:
    result = await db.execute(
        select(SeasonInvite).where(
            SeasonInvite.season_id == season_id,
            SeasonInvite.status == SeasonInviteStatus.PENDING,
        )
    )
    return list(result.scalars().all())

async def _load_live_invites(
    db: SeasonDbSession,
    *,
    season: Season,
    now: datetime,
) -> list[SeasonInvite]:
    # A pending invite past its 7 days or its season's joining stays PENDING until a write
    # touches it, but can no longer be answered.
    return [
        invite
        for invite in await _load_pending_invites(db, season_id=season.id)
        if _invite_live(invite, season, now=now)
    ]

async def _expire_pending_invites(db: SeasonDbSession, *, season_id: uuid.UUID) -> None:
    # Joining is over for good (#953): the invites stay as history, never to be answered.
    for invite in await _load_pending_invites(db, season_id=season_id):
        invite.status = SeasonInviteStatus.EXPIRED

async def _load_pending_invite_results(
    db: SeasonDbSession,
    *,
    season: Season,
    now: datetime,
) -> list[SeasonInviteMutationResult]:
    invitee_user = aliased(User)
    invited_by_user = aliased(User)
    result = await db.execute(
        select(SeasonInvite, invitee_user, invited_by_user)
        .join(invitee_user, SeasonInvite.invitee_user_id == invitee_user.id)
        .join(invited_by_user, SeasonInvite.invited_by_user_id == invited_by_user.id)
        .where(
            SeasonInvite.season_id == season.id,
            SeasonInvite.status == SeasonInviteStatus.PENDING,
        )
        .order_by(SeasonInvite.sent_at.asc(), invitee_user.username.asc())
    )
    rows = cast(list[tuple[SeasonInvite, User, User]], result.all())
    return [
        SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=invited_by,
        )
        for invite, invitee, invited_by in rows
        if _invite_live(invite, season, now=now)
    ]

async def _load_active_participant(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> SeasonParticipant | None:
    result = await db.execute(
        select(SeasonParticipant).where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.user_id == user_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
    )
    return cast(SeasonParticipant | None, result.scalars().first())

async def _load_participant(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> SeasonParticipant | None:
    result = await db.execute(
        select(SeasonParticipant).where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.user_id == user_id,
        )
    )
    return cast(SeasonParticipant | None, result.scalars().first())

async def _load_pending_invite_for_user(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> SeasonInvite | None:
    result = await db.execute(
        select(SeasonInvite).where(
            SeasonInvite.season_id == season_id,
            SeasonInvite.invitee_user_id == user_id,
            SeasonInvite.status == SeasonInviteStatus.PENDING,
        )
    )
    return cast(SeasonInvite | None, result.scalars().first())

async def _load_invite(db: SeasonDbSession, *, invite_id: uuid.UUID) -> SeasonInvite | None:
    result = await db.execute(select(SeasonInvite).where(SeasonInvite.id == invite_id))
    return cast(SeasonInvite | None, result.scalars().first())

async def _load_invite_by_raw_token(
    db: SeasonDbSession,
    *,
    raw_invite_token: str,
) -> SeasonInvite | None:
    # Past its 7 days too: the answer, under the season lock, stores it as expired (#953).
    token_hash = season_invite_token_hash(raw_invite_token)
    result = await db.execute(
        select(SeasonInvite).where(
            SeasonInvite.token_hash == token_hash,
            SeasonInvite.status == SeasonInviteStatus.PENDING,
        )
    )
    invite = cast(SeasonInvite | None, result.scalars().first())
    if invite is None:
        return None
    if not secrets_match(raw_invite_token, invite.token_hash, purpose=INVITE_TOKEN_HASH_PURPOSE):
        return None
    return invite


async def _load_any_invite_by_raw_token(
    db: SeasonDbSession,
    *,
    raw_invite_token: str,
) -> SeasonInvite | None:
    # Any status, so the lookup can say why an invite can't be answered (#754); answering takes only a live one.
    result = await db.execute(
        select(SeasonInvite).where(
            SeasonInvite.token_hash == season_invite_token_hash(raw_invite_token)
        )
    )
    invite = cast(SeasonInvite | None, result.scalars().first())
    if invite is None:
        return None
    if not secrets_match(raw_invite_token, invite.token_hash, purpose=INVITE_TOKEN_HASH_PURPOSE):
        return None
    return invite

async def _require_commissioner_or_admin(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
) -> SeasonParticipant | None:
    actor_participant = await _load_active_participant(
        db,
        season_id=season_id,
        user_id=actor_user_id,
    )
    if actor_participant is None and not actor_is_admin:
        raise SeasonNotFoundError()
    if (
        actor_participant is not None
        and actor_participant.role is not SeasonParticipantRole.COMMISSIONER
        and not actor_is_admin
    ):
        raise SeasonForbiddenError()
    return actor_participant

def _commissioner_with_key(
    participant: SeasonParticipant | None, actor_permissions: Iterable[str], permission_key: str
) -> bool:
    """The season's commissioner, holding the key of the area. One whose Commissioner role was
    removed keeps the seat but is a plain player in every season (#902, #585)."""
    return (
        participant is not None
        and participant.role is SeasonParticipantRole.COMMISSIONER
        and has_permission(actor_permissions, permission_key)
    )


async def _load_active_manager_user_ids(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    permission_key: str,
) -> set[uuid.UUID]:
    """Who hears of a match's manager business: every active Admin, and the season's
    commissioners whose account holds that business's key. One whose Commissioner role was
    removed keeps the seat but is a plain player (#902, AID-952)."""
    seat_holder_ids = [
        participant.user_id
        for participant in await _load_active_participants(db, season_id=season_id)
        if participant.role is SeasonParticipantRole.COMMISSIONER
    ]
    result = await db.execute(
        select(User)
        .join(UserRole, UserRole.user_id == User.id)
        .join(Role, Role.id == UserRole.role_id)
        .where(
            Role.is_admin_role.is_(True),
            UserRole.revoked_at.is_(None),
            User.status == UserStatus.ACTIVE,
        )
    )
    manager_user_ids = {user.id for user in cast(list[User], result.scalars().all())}
    # A season has one or two commissioners; an Admin among them is already in.
    for user_id in seat_holder_ids:
        if user_id not in manager_user_ids and await _account_holds_key(
            db, user_id=user_id, permission_key=permission_key
        ):
            manager_user_ids.add(user_id)
    return manager_user_ids


async def _account_holds_key(
    db: SeasonDbSession, *, user_id: uuid.UUID, permission_key: str
) -> bool:
    """Whether a commissioner seat holder's account holds the key, as require_permission reads
    it: an Admin holds every key (#902)."""
    rbac_state = await load_user_rbac_state(db, user_id=user_id)
    return ADMIN_ROLE_SLUG in rbac_state.roles or has_permission(
        rbac_state.permissions, permission_key
    )

async def _require_season_viewer(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...],
) -> Season:
    """The season page's access rule: admins, and active participants; a draft only to its
    commissioner."""
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SeasonNotFoundError()
    participant = await _load_active_participant(db, season_id=season.id, user_id=actor_user_id)
    if not _is_admin(actor_global_roles) and (
        participant is None
        or (
            season.status is SeasonStatus.DRAFT
            and not _commissioner_with_key(participant, actor_permissions, "season_settings.write")
        )
    ):
        raise SeasonNotFoundError()
    return season

def _participant_available_actions(
    *,
    participant: SeasonParticipant,
    actor_is_admin: bool,
    can_remove_participants: bool,
) -> tuple[str, ...]:
    if not can_remove_participants or participant.status is not SeasonParticipantStatus.ACTIVE:
        return ()
    if participant.role is SeasonParticipantRole.COMMISSIONER and not actor_is_admin:
        return ()
    return ("remove",)

async def _participation_capabilities(
    db: SeasonDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    actor_participant: SeasonParticipant | None,
    actor_is_admin: bool,
    actor_permissions: tuple[str, ...],
    now: datetime | None = None,
) -> SeasonParticipationCapabilities:
    actor_can_manage = actor_is_admin or _commissioner_with_key(
        actor_participant, actor_permissions, "season_invites.write"
    )
    roster_locked = await _has_published_regular_schedule(db, season_id=season.id)
    return SeasonParticipationCapabilities(
        can_invite_users=actor_can_manage
        and not roster_locked
        and _season_participation_window_open(season, now=now),
        can_remove_participants=actor_can_manage
        and not roster_locked
        and _participant_removal_window_open(season, now=now),
    )

def _build_invite_action_url(*, invite_base_url: str, raw_invite_token: str) -> str:
    return f"{invite_base_url.rstrip('/')}#token={quote(raw_invite_token, safe='')}"

def _new_invite_token() -> tuple[str, str]:
    raw_token = generate_urlsafe_token()
    return raw_token, season_invite_token_hash(raw_token)

async def _notify_user(
    db: SeasonDbSession,
    *,
    user_id: uuid.UUID,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID | None,
    notification_type: NotificationType,
    title: str,
    body: str | None,
    resource_type: str | None,
    resource_id: uuid.UUID | None,
    metadata: dict[str, object] | None = None,
) -> Notification:
    notification = Notification(
        id=uuid.uuid4(),
        user_id=user_id,
        season_id=season_id,
        actor_user_id=actor_user_id,
        type=notification_type,
        status=NotificationStatus.UNREAD,
        title=title,
        body=body,
        resource_type=resource_type,
        resource_id=resource_id,
        metadata_json=metadata or {},
    )
    db.add(notification)
    await db.flush()
    return notification

async def _notify_active_commissioners(
    db: SeasonDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    notification_type: NotificationType,
    title: str,
    body: str | None,
    resource_type: str | None,
    resource_id: uuid.UUID | None,
    permission_key: str,
    metadata: dict[str, object] | None = None,
) -> None:
    """Tells the season's commissioners whose account holds the key of the notice's business; one
    whose Commissioner role was removed keeps the seat but isn't told (#902, AID-954)."""
    active_participants = await _load_active_participants(db, season_id=season.id)
    for participant in active_participants:
        if participant.role is not SeasonParticipantRole.COMMISSIONER:
            continue
        if not await _account_holds_key(
            db, user_id=participant.user_id, permission_key=permission_key
        ):
            continue
        await _notify_user(
            db,
            user_id=participant.user_id,
            season_id=season.id,
            actor_user_id=actor_user_id,
            notification_type=notification_type,
            title=title,
            body=body,
            resource_type=resource_type,
            resource_id=resource_id,
            metadata=metadata,
        )


@dataclass(frozen=True)
class MatchNotice:
    """A match as a notification names it (#272): its week, or its playoff round, and players."""

    label: str
    players: tuple[uuid.UUID, uuid.UUID]
    users: dict[uuid.UUID, User]

    def name(self, user_id: uuid.UUID) -> str:
        user = self.users[user_id]
        return _user_name(user.display_name, user.username)

    def describe(self, template: str, *, recipient_user_id: uuid.UUID, **values: str) -> str:
        """Fills {match} with "your Week 1 match vs Bea" for a player in it and "the Week 1 match
        Al vs Bea" for anyone else ({Match} starts a sentence), and the other values as given."""
        one, two = self.players
        if recipient_user_id in self.players:
            opponent = two if recipient_user_id == one else one
            phrase = f"your {self.label} match vs {self.name(opponent)}"
        else:
            phrase = f"the {self.label} match {self.name(one)} vs {self.name(two)}"
        return template.format(match=phrase, Match=phrase[0].upper() + phrase[1:], **values)


def _round_name(round_record: SeasonScheduleRound, *, schedule_kind: SeasonScheduleKind) -> str:
    return (
        f"Week {round_record.round_number}"
        if schedule_kind is SeasonScheduleKind.REGULAR_SEASON
        else round_record.label
    )


async def _load_match_notice(
    db: SeasonDbSession,
    *,
    match: SeasonMatch,
    players: tuple[uuid.UUID, uuid.UUID],
    schedule_kind: SeasonScheduleKind,
    user_ids: Iterable[uuid.UUID] = (),
) -> MatchNotice:
    """The match's names, and the users in user_ids too (their profile timezones, say)."""
    round_result = await db.execute(
        select(SeasonScheduleRound).where(SeasonScheduleRound.id == match.round_id)
    )
    # The round is the match's foreign key, so it is always there.
    round_record = cast(SeasonScheduleRound, round_result.scalars().first())
    users_result = await db.execute(select(User).where(User.id.in_({*players, *user_ids})))
    return MatchNotice(
        label=_round_name(round_record, schedule_kind=schedule_kind),
        players=players,
        users={user.id: user for user in cast(list[User], users_result.scalars().all())},
    )


async def _build_detail_result(
    db: SeasonDbSession,
    *,
    season: Season,
    selected_set: ScryfallSet | None,
    actor_user_id: uuid.UUID,
) -> SeasonDetailResult:
    active_participants = await _load_active_participants(db, season_id=season.id)
    pending_invites = await _load_live_invites(db, season=season, now=utc_now())
    additional_selected_sets = await _load_season_additional_sets(db, season_id=season.id)
    if not additional_selected_sets and season.secondary_selected_set_id is not None:
        legacy_set = await _load_allowed_set(
            db, set_id=season.secondary_selected_set_id, held=True
        )
        if legacy_set is None:
            raise SelectedSetNotFoundError()
        additional_selected_sets = (legacy_set,)
    secondary_selected_set = additional_selected_sets[0] if additional_selected_sets else None
    current_participant = next(
        (
            participant
            for participant in active_participants
            if participant.user_id == actor_user_id
        ),
        None,
    )
    included_basic_land_fallback_set = await _load_included_basic_land_fallback_set(
        db,
        selected_set=selected_set,
        additional_selected_sets=additional_selected_sets,
    )
    rules = await _load_current_rules(db, season_id=season.id)
    largest_pool, largest_pre_week_one = await _load_largest_pack_totals(db, season_id=season.id)
    lifecycle = _lifecycle_state(season)
    return SeasonDetailResult(
        season=season,
        selected_set=selected_set,
        secondary_selected_set=secondary_selected_set,
        additional_selected_sets=additional_selected_sets,
        active_participant_count=_count_active_members(season, active_participants),
        pending_invite_count=len(pending_invites),
        current_user_role=current_participant.role if current_participant else None,
        user_is_participant=current_participant is not None,
        user_has_pending_invite=any(
            invite.invitee_user_id == actor_user_id for invite in pending_invites
        ),
        lifecycle=lifecycle,
        included_basic_land_fallback_set=included_basic_land_fallback_set,
        rules=rules,
        min_season_pack_count=_pack_count_floor(largest_pool, season.season_pack_count),
        min_initial_pack_count=_pack_count_floor(largest_pre_week_one, season.initial_pack_count),
        initial_pack_count_locked=_initial_pack_count_locked(season, _business_today()),
        can_cancel=await _cancel_refusal(db, season=season, lifecycle=lifecycle) is None,
    )


def season_set_ids(season_id: uuid.UUID) -> CompoundSelect[tuple[uuid.UUID]]:
    """The season's selected and additional sets, the sets its pools count (a subquery)."""
    return (
        select(SeasonAdditionalSet.set_id)
        .where(SeasonAdditionalSet.season_id == season_id)
        .union_all(select(Season.selected_set_id).where(Season.id == season_id))
    )


def season_pool_row_conditions(season_id: uuid.UUID) -> tuple[Any, ...]:
    """The stored pool rows a Season Pool shows: copies left (#335), in the season's sets.

    Every pool list and total reads these, so pools and their counts agree on every page
    (#461). The query must join CardPrinting on the pool row.
    """
    return (
        SeasonCardPoolEntry.season_id == season_id,
        SeasonCardPoolEntry.quantity > 0,
        CardPrinting.set_id.in_(season_set_ids(season_id)),
    )


async def _load_largest_pack_totals(
    db: SeasonDbSession, *, season_id: uuid.UUID
) -> tuple[int, int]:
    """The most cards any one player holds in the season pool, and has added in Pre-Week 1."""
    # The rows the Season Pool and the Weekly Add's season cap count (#461).
    pool_totals = (
        select(func.sum(SeasonCardPoolEntry.quantity).label("cards"))
        .join(CardPrinting, CardPrinting.id == SeasonCardPoolEntry.card_printing_id)
        .where(*season_pool_row_conditions(season_id))
        .group_by(SeasonCardPoolEntry.user_id)
        .subquery()
    )
    pre_week_one_totals = (
        select(func.sum(SeasonCardPoolWeeklyIntakeEntry.quantity_delta).label("cards"))
        .where(
            SeasonCardPoolWeeklyIntakeEntry.season_id == season_id,
            SeasonCardPoolWeeklyIntakeEntry.week_number == 1,
            SeasonCardPoolWeeklyIntakeEntry.entry_type == "player_add",
        )
        .group_by(SeasonCardPoolWeeklyIntakeEntry.user_id)
        .subquery()
    )
    largest_pool = (await db.execute(select(func.max(pool_totals.c.cards)))).scalars().first()
    largest_pre_week_one = (
        (await db.execute(select(func.max(pre_week_one_totals.c.cards)))).scalars().first()
    )
    return int(largest_pool or 0), int(largest_pre_week_one or 0)


async def _validate_new_sets_keep_pool_cards(
    db: SeasonDbSession, *, season_id: uuid.UUID, set_ids: list[uuid.UUID]
) -> None:
    """Refuse new sets that would hide cards the Season Pool shows now (D-186, #622).

    The Vault would still count the hidden cards, so the commissioner removes them first.
    """
    hidden_entry_id = (
        (
            await db.execute(
                select(SeasonCardPoolEntry.id)
                .join(CardPrinting, CardPrinting.id == SeasonCardPoolEntry.card_printing_id)
                .where(*season_pool_row_conditions(season_id), CardPrinting.set_id.not_in(set_ids))
                .limit(1)
            )
        )
        .scalars()
        .first()
    )
    if hidden_entry_id is not None:
        raise SeasonValidationError(
            code="season_set_change_hides_pool_cards",
            message="Remove the pool cards outside the new sets before changing the season's sets.",
        )


def _pack_count_floor(cards: int, pack_count: int) -> int:
    """The fewest packs that still hold `cards`; never above the count the season has now."""
    return min(pack_count, -(-cards // PACK_SIZE))


def _initial_pack_count_locked(season: Season, today: date) -> bool:
    """Pre-Week 1 closes when round 1 ends; catch-up keeps it open (#459)."""
    return (
        season.status is not SeasonStatus.DRAFT
        and not season.in_catch_up
        and season.season_start_date is not None
        and today >= season.season_start_date + timedelta(weeks=1)
    )


async def _load_included_basic_land_fallback_set(
    db: SeasonDbSession,
    *,
    selected_set: ScryfallSet | None,
    additional_selected_sets: tuple[ScryfallSet, ...],
) -> ScryfallSet | None:
    if selected_set is None:
        return None
    return await load_included_basic_land_fallback_set(
        db,
        season_set_ids={selected_set.id, *(set_record.id for set_record in additional_selected_sets)},
        primary_set_id=selected_set.id,
    )

def _participant_counts_as_member(
    season: Season,
    participant: SeasonParticipant,
    *,
    include_commissioner_as_member: bool | None = None,
) -> bool:
    include_commissioner = (
        season.include_commissioner_as_member
        if include_commissioner_as_member is None
        else include_commissioner_as_member
    )
    return (
        participant.role is not SeasonParticipantRole.COMMISSIONER
        or include_commissioner
    )

def _count_active_members(
    season: Season,
    active_participants: Iterable[SeasonParticipant],
    *,
    include_commissioner_as_member: bool | None = None,
) -> int:
    return sum(
        1
        for participant in active_participants
        if _participant_counts_as_member(
            season,
            participant,
            include_commissioner_as_member=include_commissioner_as_member,
        )
    )

def _validate_settings(
    *,
    season_start_date: date | None,
    season_end_date: date | None,
    playoff_start_date: date | None,
    playoff_end_date: date | None,
    playoff_slots: int,
    participant_limit: int,
    deck_minimum_size: int,
    initial_pack_count: int,
    season_pack_count: int,
    secondary_selected_set_id: uuid.UUID | None,
    secondary_season_pack_count: int,
    max_copies_per_card: int | None,
    business_timezone: str,
) -> None:
    if business_timezone != BUSINESS_TIMEZONE:
        raise SeasonValidationError(
            code="invalid_business_timezone",
            message="Seasons run on New York time.",
        )
    if (
        season_start_date is not None
        and season_end_date is not None
        and season_end_date < season_start_date
    ):
        raise SeasonValidationError(
            code="invalid_season_dates",
            message="Season end date must be on or after season start date.",
        )
    if (
        playoff_start_date is not None
        and playoff_end_date is not None
        and playoff_end_date < playoff_start_date
    ):
        raise SeasonValidationError(
            code="invalid_playoff_dates",
            message="Playoff end date must be on or after playoff start date.",
        )
    if (
        season_end_date is not None
        and playoff_start_date is not None
        and playoff_start_date <= season_end_date
    ):
        raise SeasonValidationError(
            code="invalid_lifecycle_dates",
            message="Playoff start date must be after regular season end date.",
        )
    if playoff_slots not in {2, 4, 6, 8}:
        raise SeasonValidationError(
            code="invalid_playoff_slots",
            message="Playoff slots must be 2, 4, 6, or 8.",
        )
    if participant_limit < 1:
        raise SeasonValidationError(
            code="invalid_participant_limit",
            message="Participant limit must be greater than zero.",
        )
    if participant_limit > MAX_PLAYOFF_PLAYERS:
        raise SeasonValidationError(
            code="invalid_participant_limit",
            message=f"Participant limit must be {MAX_PLAYOFF_PLAYERS} or fewer.",
        )
    if deck_minimum_size < 1:
        raise SeasonValidationError(
            code="invalid_deck_minimum_size",
            message="Deck minimum size must be greater than zero.",
        )
    if deck_minimum_size > MAX_DECK_CARDS:
        raise SeasonValidationError(
            code="invalid_deck_minimum_size",
            message=f"Deck minimum size must be {MAX_DECK_CARDS:,} or fewer.",
        )
    if initial_pack_count < 0:
        raise SeasonValidationError(
            code="invalid_initial_pack_count",
            message="Initial pack count cannot be negative.",
        )
    if initial_pack_count > MAX_PACK_COUNT:
        raise SeasonValidationError(
            code="invalid_initial_pack_count",
            message=f"Initial pack count must be {MAX_PACK_COUNT} or fewer.",
        )
    if season_pack_count < 0:
        raise SeasonValidationError(
            code="invalid_season_pack_count",
            message="Season pack count cannot be negative.",
        )
    if season_pack_count > MAX_PACK_COUNT:
        raise SeasonValidationError(
            code="invalid_season_pack_count",
            message=f"Season pack count must be {MAX_PACK_COUNT} or fewer.",
        )
    if secondary_season_pack_count < 0:
        raise SeasonValidationError(
            code="invalid_secondary_season_pack_count",
            message="Additional set packs can't be below 0.",
        )
    if secondary_season_pack_count > MAX_PACK_COUNT:
        raise SeasonValidationError(
            code="invalid_secondary_season_pack_count",
            message=f"Additional set packs must be {MAX_PACK_COUNT} or fewer.",
        )
    if secondary_selected_set_id is None and secondary_season_pack_count != 0:
        raise SeasonValidationError(
            code="secondary_pack_requires_set",
            message="Additional set packs require an additional set.",
        )
    if initial_pack_count > season_pack_count:
        raise SeasonValidationError(
            code="invalid_pack_counts",
            message="Initial pack count cannot exceed season pack count.",
        )
    if max_copies_per_card is not None and max_copies_per_card < 1:
        raise SeasonValidationError(
            code="invalid_max_copies_per_card",
            message="Max copies per card must be greater than zero.",
        )
    if max_copies_per_card is not None and max_copies_per_card > MAX_DECK_CARDS:
        raise SeasonValidationError(
            code="invalid_max_copies_per_card",
            message=f"Max copies per card must be {MAX_DECK_CARDS:,} or fewer.",
        )


def _validate_season_starts_on_week_start_day(
    season_start_date: date | None, week_start_day: WeekDay
) -> None:
    # Rounds and Weekly Add weeks run 7 days from the start date, so joining's first-week
    # cutoff (the day before the next week start day) is round 1's last day only then (#600).
    if season_start_date is not None and season_start_date.weekday() != _week_day_index(
        week_start_day
    ):
        raise SeasonValidationError(
            code="season_start_not_on_week_start_day",
            message="The season must start on its week start day.",
        )


def _validate_settings_mutability(
    season: Season,
    *,
    selected_set_id: uuid.UUID | None,
    secondary_selected_set_id: uuid.UUID | None,
    additional_selected_set_ids: list[uuid.UUID],
    current_additional_selected_set_ids: tuple[uuid.UUID, ...],
    season_start_date: date | None,
    week_start_day: WeekDay,
    include_commissioner_as_member: bool,
    initial_pack_count: int,
    season_pack_count: int,
    season_end_date: date | None,
    playoff_start_date: date | None,
    playoff_end_date: date | None,
    playoff_slots: int,
    largest_pool_cards: int,
    largest_pre_week_one_cards: int,
) -> None:
    if season.status is SeasonStatus.ARCHIVED:
        raise SeasonValidationError(
            code="season_archived",
            message="Archived season settings cannot be changed.",
        )

    if season.status is SeasonStatus.DRAFT:
        return

    today = _business_today()
    if selected_set_id != season.selected_set_id:
        raise SeasonValidationError(
            code="selected_set_locked",
            message="Selected set cannot be changed after publish.",
        )
    if secondary_selected_set_id != season.secondary_selected_set_id:
        raise SeasonValidationError(
            code="secondary_selected_set_locked",
            message="Additional sets cannot be changed after publish.",
        )
    if tuple(additional_selected_set_ids) != current_additional_selected_set_ids:
        raise SeasonValidationError(
            code="additional_selected_sets_locked",
            message="Additional sets cannot be changed after publish.",
        )
    # Catch-up lifts the date locks.
    started = (
        season.season_start_date is not None
        and today > season.season_start_date
        and not season.in_catch_up
    )
    if started and season_start_date != season.season_start_date:
        raise SeasonValidationError(
            code="season_start_date_locked",
            message="Season start date cannot be changed after it has passed.",
        )
    if started and week_start_day != season.week_start_day:
        raise SeasonValidationError(
            code="week_start_day_locked",
            message="Week start day cannot be changed after the season start date has passed.",
        )
    if started and include_commissioner_as_member != season.include_commissioner_as_member:
        raise SeasonValidationError(
            code="commissioner_member_count_locked",
            message=(
                "Commissioner member counting cannot be changed after the season start date "
                "has passed."
            ),
        )
    # Pack totals change until archived (#459), but never below what a player already has, so no
    # one ends up over their allowance.
    lowest_season_pack_count = _pack_count_floor(largest_pool_cards, season.season_pack_count)
    if season_pack_count < lowest_season_pack_count:
        raise SeasonValidationError(
            code="season_pack_count_below_pool",
            message=(
                f"Season packs can't go below {lowest_season_pack_count}: a player already has "
                f"{lowest_season_pack_count} packs' worth of cards."
            ),
        )
    if initial_pack_count != season.initial_pack_count and _initial_pack_count_locked(
        season, today
    ):
        raise SeasonValidationError(
            code="initial_pack_count_locked",
            message="Initial packs cannot be changed after Pre-Week 1 closes.",
        )
    lowest_initial_pack_count = _pack_count_floor(
        largest_pre_week_one_cards, season.initial_pack_count
    )
    if initial_pack_count < lowest_initial_pack_count:
        raise SeasonValidationError(
            code="initial_pack_count_below_saved",
            message=(
                f"Initial packs can't go below {lowest_initial_pack_count}: a player already "
                f"saved {lowest_initial_pack_count} packs' worth of cards in Pre-Week 1."
            ),
        )
    if (
        not season.in_catch_up
        and season.season_end_date is not None
        and today > season.season_end_date
        and season_end_date != season.season_end_date
    ):
        raise SeasonValidationError(
            code="regular_season_end_date_locked",
            message="Regular season end date cannot be changed after it has passed.",
        )
    if season.playoff_start_date is not None and today >= season.playoff_start_date:
        playoff_settings_changed = (
            playoff_start_date != season.playoff_start_date
            or playoff_end_date != season.playoff_end_date
            or playoff_slots != season.playoff_slots
        )
        if playoff_settings_changed:
            raise SeasonValidationError(
                code="playoff_settings_locked",
                message="Playoff settings cannot be changed after playoffs start.",
            )


async def _schedule_rounds_to_redate(
    db: SeasonDbSession,
    *,
    season: Season,
    season_start_date: date | None,
    week_start_day: WeekDay,
    playoff_start_date: date | None,
) -> tuple[list[SeasonScheduleRound], list[SeasonScheduleRound]]:
    """Refuse moving a date a published schedule follows; return the rounds that must move.

    Rounds copy their start dates from the season's dates when a schedule is generated. A
    published schedule locks a set date, but an unset one can still be set to date its rounds.
    """
    regular_rounds: list[SeasonScheduleRound] = []
    if season_start_date != season.season_start_date or week_start_day != season.week_start_day:
        regular_rounds = await _live_schedule_rounds(
            db,
            season_id=season.id,
            kind=SeasonScheduleKind.REGULAR_SEASON,
            locked_error=(
                None
                # Only setting an unset start date may date the published rounds.
                if season.season_start_date is None and season_start_date is not None
                else SeasonValidationError(
                    code="season_dates_locked_by_schedule",
                    message=(
                        "Season start date and week start day cannot be changed once a "
                        "schedule is published."
                    ),
                )
            ),
        )
    playoff_rounds: list[SeasonScheduleRound] = []
    if playoff_start_date != season.playoff_start_date:
        playoff_rounds = await _live_schedule_rounds(
            db,
            season_id=season.id,
            kind=SeasonScheduleKind.PLAYOFF,
            locked_error=(
                SeasonValidationError(
                    code="playoff_dates_locked_by_bracket",
                    message=(
                        "Playoff start date cannot be changed once the playoff bracket is "
                        "published."
                    ),
                )
                if season.playoff_start_date is not None
                else None
            ),
        )
    return regular_rounds, playoff_rounds


async def _live_schedule_rounds(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    kind: SeasonScheduleKind,
    locked_error: SeasonValidationError | None,
) -> list[SeasonScheduleRound]:
    # A published schedule raises locked_error; when that is None, its rounds move like a draft's.
    result = await db.execute(
        select(SeasonSchedule).where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.kind == kind,
            SeasonSchedule.status.in_((SeasonScheduleStatus.DRAFT, SeasonScheduleStatus.PUBLISHED)),
        )
    )
    schedules = cast(list[SeasonSchedule], result.scalars().all())
    if locked_error is not None and any(
        schedule.status is SeasonScheduleStatus.PUBLISHED for schedule in schedules
    ):
        raise locked_error
    if not schedules:
        return []
    rounds = await db.execute(
        select(SeasonScheduleRound).where(
            SeasonScheduleRound.schedule_id.in_([schedule.id for schedule in schedules])
        )
    )
    return cast(list[SeasonScheduleRound], rounds.scalars().all())

__all__ = [
    "CreatedSeasonResult",
    "INVITE_TOKEN_HASH_PURPOSE",
    "INVITE_TOKEN_TTL",
    "InvalidSeasonInviteTokenError",
    "NotificationNotFoundError",
    "NotificationPage",
    "SeasonCapacityError",
    "SeasonCatchUpMissingResult",
    "SeasonCatchUpMissingWeeklyAdd",
    "SeasonCatchUpResult",
    "SeasonNotInCatchUpError",
    "PlayoffEndBeforeBracketError",
    "SeasonConflictError",
    "CommissionerDashboardMemberResult",
    "CommissionerDashboardResult",
    "CommissionerSeasonFocusResult",
    "CommissionerSeasonNeedingActionResult",
    "SeasonCreateDefaultsResult",
    "SeasonDbSession",
    "SeasonDetailResult",
    "SeasonDraftPage",
    "SeasonForbiddenError",
    "SeasonInviteCandidatePage",
    "SeasonInviteCandidateResult",
    "SeasonInviteCapacityError",
    "SeasonInviteLookupResult",
    "SeasonInviteMutationResult",
    "SeasonInviteNotFoundError",
    "SeasonInviteValidationError",
    "SeasonLifecycleState",
    "SeasonListPage",
    "SeasonMemberAvatarNotFoundError",
    "SeasonNotFoundError",
    "SeasonParticipantResult",
    "SeasonParticipantRemovalWindowError",
    "SeasonParticipationCapabilities",
    "SeasonParticipationWindowError",
    "SeasonParticipantsPage",
    "SeasonRulesCopySourceResult",
    "SeasonRulesState",
    "SeasonRulesVersionResult",
    "SeasonServiceError",
    "SeasonValidationError",
    "SelectedSetNotFoundError",
    "derive_playoff_end_date",
    "season_invite_token_hash",
]
