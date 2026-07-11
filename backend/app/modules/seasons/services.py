from __future__ import annotations

import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any, Literal, Protocol, cast
from urllib.parse import quote
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.orm import aliased

from app.core.security import generate_urlsafe_token, hash_secret, secrets_match, utc_now
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.email import SeasonInviteEmailPreview, build_season_invite_preview
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import ScryfallSet
from app.modules.decks.models import SeasonDeck, SeasonDeckCard
from app.modules.seasons.models import (
    Notification,
    NotificationStatus,
    NotificationType,
    Season,
    SeasonAdditionalSet,
    SeasonFinalSnapshot,
    SeasonHistoryEvent,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonMatch,
    SeasonMatchResult,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffMatch,
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    SeasonWeeklySnapshot,
    WeekDay,
)
from app.modules.seasons.standings import StandingRow, build_regular_season_standings
from app.modules.users.models import User, UserStatus
from app.modules.vault.models import SeasonCardPoolEntry

INVITE_TOKEN_TTL = timedelta(days=7)
INVITE_TOKEN_HASH_PURPOSE = "season-invite-token"
BUSINESS_TIMEZONE = "America/New_York"
ARCHIVE_GRACE_PERIOD = timedelta(days=7)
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
CommissionerSeasonFocusKind = Literal["current", "upcoming", "latest_completed", "none"]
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
class CommissionerDashboardResult:
    focus: CommissionerSeasonFocusKind
    detail: SeasonDetailResult | None
    current_week_label: str | None = None
    members: tuple[CommissionerDashboardMemberResult, ...] = ()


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


class SeasonServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class SeasonNotFoundError(SeasonServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=404, code="season_not_found", message="Season not found.")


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
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="participant_removal_window_closed",
            message="Participants can only be removed before the season starts.",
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
    lifecycle = _lifecycle_state(season, now=now)
    if lifecycle.phase in {"draft", "scheduled"}:
        return True
    if lifecycle.phase == "regular_season":
        return not _participation_cutoff_passed(season, now=now)
    return False


def _participant_removal_window_open(season: Season, *, now: datetime | None = None) -> bool:
    return season.season_start_date is None or _business_today(now) < season.season_start_date


def _playoff_round_count(playoff_slots: int) -> int:
    if playoff_slots == 6:
        return 3
    return max(1, playoff_slots.bit_length() - 1)


def derive_playoff_end_date(*, playoff_start_date: date, playoff_slots: int) -> date:
    championship_round_date = playoff_start_date + timedelta(
        days=7 * (_playoff_round_count(playoff_slots) - 1)
    )
    return championship_round_date + timedelta(days=1)


def _season_lifecycle_window(season: Season) -> tuple[date, date] | None:
    if season.season_start_date is None:
        return None
    playoff_end_date = season.playoff_end_date
    if playoff_end_date is None and season.playoff_start_date is not None:
        playoff_end_date = derive_playoff_end_date(
            playoff_start_date=season.playoff_start_date,
            playoff_slots=season.playoff_slots,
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
            playoff_slots=season.playoff_slots,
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

    return SeasonLifecycleState(
        status=status,
        phase=phase,
        can_publish=False,
        publish_blockers=("season_already_published",),
        can_archive=phase in {"archive_ready", "archive_overdue"},
        auto_archive_due_at=auto_archive_due_at,
    )


async def _load_allowed_set(db: SeasonDbSession, *, set_id: uuid.UUID) -> ScryfallSet | None:
    result = await db.execute(
        select(ScryfallSet).where(
            ScryfallSet.id == set_id,
            ScryfallSet.is_allowed_for_beta.is_(True),
        )
    )
    return cast(ScryfallSet | None, result.scalars().first())


async def _load_additional_sets(
    db: SeasonDbSession,
    *,
    selected_set_id: uuid.UUID | None,
    additional_selected_set_ids: list[uuid.UUID],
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
        set_record = await _load_allowed_set(db, set_id=set_id)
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
    result = await db.execute(
        select(Season).where(
            Season.id == season_id,
            Season.is_hidden_import.is_(False),
        )
    )
    return cast(Season | None, result.scalars().first())


async def _load_season_for_update(db: SeasonDbSession, *, season_id: uuid.UUID) -> Season | None:
    result = await db.execute(select(Season).where(Season.id == season_id).with_for_update())
    return cast(Season | None, result.scalars().first())


async def _load_user(db: SeasonDbSession, *, user_id: uuid.UUID) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id))
    return cast(User | None, result.scalars().first())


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


async def _load_pending_invite_results(
    db: SeasonDbSession,
    *,
    season: Season,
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


async def _has_pending_invite(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> bool:
    result = await db.execute(
        select(SeasonInvite).where(
            SeasonInvite.season_id == season_id,
            SeasonInvite.invitee_user_id == user_id,
            SeasonInvite.status == SeasonInviteStatus.PENDING,
        )
    )
    return result.scalars().first() is not None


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
    now: datetime,
) -> SeasonInvite | None:
    token_hash = season_invite_token_hash(raw_invite_token)
    result = await db.execute(
        select(SeasonInvite).where(
            SeasonInvite.token_hash == token_hash,
            SeasonInvite.status == SeasonInviteStatus.PENDING,
        )
    )
    invite = cast(SeasonInvite | None, result.scalars().first())
    if invite is None or invite.expires_at <= now:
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
    now: datetime | None = None,
) -> SeasonParticipationCapabilities:
    actor_can_manage = actor_is_admin or (
        actor_participant is not None
        and actor_participant.role is SeasonParticipantRole.COMMISSIONER
    )
    participation_window_open = _season_participation_window_open(season, now=now)
    return SeasonParticipationCapabilities(
        can_invite_users=actor_can_manage and participation_window_open,
        can_remove_participants=actor_can_manage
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
    metadata: dict[str, object] | None = None,
) -> None:
    active_participants = await _load_active_participants(db, season_id=season.id)
    for participant in active_participants:
        if participant.role is not SeasonParticipantRole.COMMISSIONER:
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


async def _build_detail_result(
    db: SeasonDbSession,
    *,
    season: Season,
    selected_set: ScryfallSet | None,
    actor_user_id: uuid.UUID,
) -> SeasonDetailResult:
    active_participants = await _load_active_participants(db, season_id=season.id)
    pending_invites = await _load_pending_invites(db, season_id=season.id)
    additional_selected_sets = await _load_season_additional_sets(db, season_id=season.id)
    if not additional_selected_sets and season.secondary_selected_set_id is not None:
        legacy_set = await _load_allowed_set(db, set_id=season.secondary_selected_set_id)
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
        lifecycle=_lifecycle_state(season),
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
            message="Business timezone must be America/New_York.",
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
    if deck_minimum_size < 1:
        raise SeasonValidationError(
            code="invalid_deck_minimum_size",
            message="Deck minimum size must be greater than zero.",
        )
    if initial_pack_count < 0:
        raise SeasonValidationError(
            code="invalid_initial_pack_count",
            message="Initial pack count cannot be negative.",
        )
    if season_pack_count < 0:
        raise SeasonValidationError(
            code="invalid_season_pack_count",
            message="Season pack count cannot be negative.",
        )
    if secondary_season_pack_count < 0:
        raise SeasonValidationError(
            code="invalid_secondary_season_pack_count",
            message="Secondary season pack count cannot be negative.",
        )
    if secondary_selected_set_id is None and secondary_season_pack_count != 0:
        raise SeasonValidationError(
            code="secondary_pack_requires_set",
            message="Secondary season pack count requires a secondary deck set.",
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


def _validate_start_date_not_past(season_start_date: date | None) -> None:
    if season_start_date is not None and season_start_date < _business_today():
        raise SeasonValidationError(
            code="season_start_date_in_past",
            message="Season start date cannot be before today.",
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
    secondary_season_pack_count: int,
    season_end_date: date | None,
    playoff_start_date: date | None,
    playoff_end_date: date | None,
    playoff_slots: int,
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
            message="Secondary selected set cannot be changed after publish.",
        )
    if tuple(additional_selected_set_ids) != current_additional_selected_set_ids:
        raise SeasonValidationError(
            code="additional_selected_sets_locked",
            message="Additional sets cannot be changed after publish.",
        )
    if (
        season.season_start_date is not None
        and today > season.season_start_date
        and season_start_date != season.season_start_date
    ):
        raise SeasonValidationError(
            code="season_start_date_locked",
            message="Season start date cannot be changed after it has passed.",
        )
    if (
        season.season_start_date is not None
        and today > season.season_start_date
        and week_start_day != season.week_start_day
    ):
        raise SeasonValidationError(
            code="week_start_day_locked",
            message="Week start day cannot be changed after the season start date has passed.",
        )
    if (
        season.season_start_date is not None
        and today > season.season_start_date
        and include_commissioner_as_member != season.include_commissioner_as_member
    ):
        raise SeasonValidationError(
            code="commissioner_member_count_locked",
            message=(
                "Commissioner member counting cannot be changed after the season start date "
                "has passed."
            ),
        )
    if (
        season.season_start_date is not None
        and today > season.season_start_date
        and (
            initial_pack_count != season.initial_pack_count
            or season_pack_count != season.season_pack_count
            or secondary_season_pack_count != season.secondary_season_pack_count
        )
    ):
        raise SeasonValidationError(
            code="pack_settings_locked",
            message="Pack settings cannot be changed after the season start date has passed.",
        )
    if (
        season.season_end_date is not None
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


async def create_season(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    name: str,
    selected_set_id: uuid.UUID | None,
    secondary_selected_set_id: uuid.UUID | None,
    additional_selected_set_ids: list[uuid.UUID] | None = None,
    season_start_date: date | None,
    season_end_date: date | None,
    playoff_start_date: date | None,
    playoff_end_date: date | None,
    playoff_slots: int,
    participant_limit: int,
    deck_minimum_size: int,
    initial_pack_count: int,
    season_pack_count: int,
    secondary_season_pack_count: int,
    max_copies_per_card: int | None,
    week_start_day: WeekDay,
    business_timezone: str,
    include_commissioner_as_member: bool = True,
    request_id: str | None = None,
) -> CreatedSeasonResult:
    try:
        additional_selected_set_ids = list(
            additional_selected_set_ids
            if additional_selected_set_ids is not None
            else ([secondary_selected_set_id] if secondary_selected_set_id is not None else [])
        )
        _validate_settings(
            season_start_date=season_start_date,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            participant_limit=participant_limit,
            deck_minimum_size=deck_minimum_size,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            secondary_selected_set_id=secondary_selected_set_id,
            secondary_season_pack_count=secondary_season_pack_count,
            max_copies_per_card=max_copies_per_card,
            business_timezone=business_timezone,
        )
        _validate_start_date_not_past(season_start_date)
        await _validate_unique_season_name(db, name=name)
        conflict_probe = Season(
            id=uuid.uuid4(),
            name=name,
            status=SeasonStatus.DRAFT,
            created_by_user_id=actor_user_id,
            selected_set_id=selected_set_id,
            secondary_selected_set_id=secondary_selected_set_id,
            season_start_date=season_start_date,
            week_start_day=week_start_day,
            business_timezone=business_timezone,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            participant_limit=participant_limit,
            include_commissioner_as_member=include_commissioner_as_member,
            deck_minimum_size=deck_minimum_size,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            secondary_season_pack_count=secondary_season_pack_count,
            max_copies_per_card=max_copies_per_card,
        )
        await _validate_lifecycle_window_available(db, season=conflict_probe)
        selected_set = (
            await _load_allowed_set(db, set_id=selected_set_id)
            if selected_set_id is not None
            else None
        )
        if selected_set_id is not None and selected_set is None:
            raise SelectedSetNotFoundError()
        additional_selected_sets = await _load_additional_sets(
            db,
            selected_set_id=selected_set_id,
            additional_selected_set_ids=additional_selected_set_ids,
        )
        secondary_selected_set = (
            additional_selected_sets[0] if additional_selected_sets else None
        )
        if secondary_selected_set_id != (
            secondary_selected_set.id if secondary_selected_set is not None else None
        ):
            raise SeasonValidationError(
                code="secondary_set_order_mismatch",
                message="Secondary set must be the first additional set.",
            )

        season = Season(
            id=uuid.uuid4(),
            name=name,
            status=SeasonStatus.DRAFT,
            created_by_user_id=actor_user_id,
            selected_set_id=selected_set.id if selected_set is not None else None,
            secondary_selected_set_id=(
                secondary_selected_set.id if secondary_selected_set is not None else None
            ),
            season_start_date=season_start_date,
            week_start_day=week_start_day,
            business_timezone=business_timezone,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            participant_limit=participant_limit,
            include_commissioner_as_member=include_commissioner_as_member,
            deck_minimum_size=deck_minimum_size,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            secondary_season_pack_count=(
                secondary_season_pack_count if secondary_selected_set is not None else 0
            ),
            max_copies_per_card=max_copies_per_card,
        )
        db.add(season)
        await db.flush()
        for position, set_record in enumerate(additional_selected_sets):
            db.add(
                SeasonAdditionalSet(
                    id=uuid.uuid4(),
                    season_id=season.id,
                    set_id=set_record.id,
                    position=position,
                )
            )
        await db.flush()

        participant = SeasonParticipant(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=actor_user_id,
            role=SeasonParticipantRole.COMMISSIONER,
            status=SeasonParticipantStatus.ACTIVE,
            joined_via="commissioner_action",
        )
        db.add(participant)
        await db.flush()

        await write_audit_event(
            db,
            action="season.create",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "selected_set_code": selected_set.code if selected_set is not None else None,
                "include_commissioner_as_member": include_commissioner_as_member,
            },
        )
        await db.commit()
        return CreatedSeasonResult(
            detail=SeasonDetailResult(
                season=season,
                selected_set=selected_set,
                secondary_selected_set=secondary_selected_set,
                additional_selected_sets=additional_selected_sets,
                active_participant_count=(1 if include_commissioner_as_member else 0),
                pending_invite_count=0,
                current_user_role=SeasonParticipantRole.COMMISSIONER,
                user_is_participant=True,
                user_has_pending_invite=False,
                lifecycle=_lifecycle_state(season),
            )
        )
    except Exception:
        await db.rollback()
        raise


def _season_completion_date(season: Season) -> date:
    if season.playoff_end_date is not None:
        return season.playoff_end_date
    if season.playoff_start_date is not None:
        return derive_playoff_end_date(
            playoff_start_date=season.playoff_start_date,
            playoff_slots=season.playoff_slots,
        )
    return season.season_end_date or season.season_start_date or date.min


def _season_in_dashboard_completed_buffer(
    season: Season,
    *,
    now: datetime | None = None,
) -> bool:
    return _business_today(now) <= _season_completion_date(season) + ARCHIVE_GRACE_PERIOD


def _choose_commissioner_focus(
    seasons: list[Season],
    *,
    now: datetime | None = None,
) -> tuple[CommissionerSeasonFocusKind, Season] | None:
    current: list[Season] = []
    upcoming: list[Season] = []
    completed: list[Season] = []

    for season in seasons:
        lifecycle = _lifecycle_state(season, now=now)
        if lifecycle.status is SeasonStatus.ACTIVE:
            current.append(season)
        elif lifecycle.status is SeasonStatus.SCHEDULED:
            upcoming.append(season)
        elif lifecycle.status in {SeasonStatus.COMPLETED, SeasonStatus.ARCHIVED} and (
            _season_in_dashboard_completed_buffer(season, now=now)
        ):
            completed.append(season)

    if current:
        return "current", max(current, key=lambda season: season.season_start_date or date.min)
    if completed:
        return "latest_completed", max(completed, key=_season_completion_date)
    if upcoming:
        return "upcoming", min(upcoming, key=lambda season: season.season_start_date or date.max)
    return None


async def get_commissioner_season_focus(
    db: SeasonDbSession,
    *,
    actor_is_admin: bool = False,
    actor_user_id: uuid.UUID,
) -> CommissionerSeasonFocusResult:
    season_query = select(Season).where(Season.status != SeasonStatus.DRAFT)
    if not actor_is_admin:
        season_query = season_query.join(
            SeasonParticipant,
            (SeasonParticipant.season_id == Season.id)
            & (SeasonParticipant.user_id == actor_user_id)
            & (SeasonParticipant.role == SeasonParticipantRole.COMMISSIONER)
            & (SeasonParticipant.status == SeasonParticipantStatus.ACTIVE),
        )
    result = await db.execute(season_query)
    seasons = cast(list[Season], result.scalars().all())
    chosen = _choose_commissioner_focus(seasons)
    if chosen is None:
        return CommissionerSeasonFocusResult(focus="none", detail=None)

    focus, season = chosen
    selected_set = (
        await _load_allowed_set(db, set_id=season.selected_set_id)
        if season.selected_set_id is not None
        else None
    )
    if season.selected_set_id is not None and selected_set is None:
        raise SelectedSetNotFoundError()
    return CommissionerSeasonFocusResult(
        focus=focus,
        detail=await _build_detail_result(
            db,
            season=season,
            selected_set=selected_set,
            actor_user_id=actor_user_id,
        ),
    )


async def get_commissioner_dashboard(
    db: SeasonDbSession,
    *,
    actor_is_admin: bool = False,
    actor_user_id: uuid.UUID,
) -> CommissionerDashboardResult:
    season_query = select(Season).where(Season.status != SeasonStatus.DRAFT)
    if not actor_is_admin:
        season_query = season_query.join(
            SeasonParticipant,
            (SeasonParticipant.season_id == Season.id)
            & (SeasonParticipant.user_id == actor_user_id)
            & (SeasonParticipant.role == SeasonParticipantRole.COMMISSIONER)
            & (SeasonParticipant.status == SeasonParticipantStatus.ACTIVE),
        )
    result = await db.execute(season_query)
    seasons = cast(list[Season], result.scalars().all())
    chosen = _choose_commissioner_focus(seasons)
    if chosen is None:
        return CommissionerDashboardResult(focus="none", detail=None)

    focus, season = chosen
    current_schedule: SeasonSchedule | None = None
    season_id = season.id
    if focus == "current":
        current_schedule = await _load_or_publish_current_regular_schedule(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
            actor_global_roles=(GlobalRole.ADMIN,) if actor_is_admin else (),
        )
    selected_set = (
        await _load_allowed_set(db, set_id=season.selected_set_id)
        if season.selected_set_id is not None
        else None
    )
    if season.selected_set_id is not None and selected_set is None:
        raise SelectedSetNotFoundError()
    detail = await _build_detail_result(
        db,
        season=season,
        selected_set=selected_set,
        actor_user_id=actor_user_id,
    )
    if focus != "current":
        return CommissionerDashboardResult(focus=focus, detail=detail)

    dashboard_state = await _build_current_commissioner_dashboard_state(
        db,
        schedule=current_schedule,
        season_id=season_id,
    )
    return CommissionerDashboardResult(
        focus=focus,
        detail=detail,
        current_week_label=dashboard_state[0],
        members=dashboard_state[1],
    )


async def _build_current_commissioner_dashboard_state(
    db: SeasonDbSession,
    *,
    schedule: SeasonSchedule | None,
    season_id: uuid.UUID,
) -> tuple[str, tuple[CommissionerDashboardMemberResult, ...]]:
    participant_result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(User.username.asc())
    )
    participants = tuple(cast(list[tuple[SeasonParticipant, User]], participant_result.all()))
    standings: tuple[StandingRow, ...] = ()
    current_week_label = "Schedule pending"
    if schedule is not None:
        rounds = await _load_schedule_rounds(db, schedule_id=schedule.id)
        current_week_label = _current_schedule_week_label(rounds)
        matches = await _load_schedule_matches(db, schedule_id=schedule.id)
        results = await _load_schedule_match_results(
            db,
            match_ids=tuple(match.id for match in matches),
        )
        standings = build_regular_season_standings(
            participants=participants,
            matches=matches,
            results=results,
        )

    pool_counts = await _load_season_card_pool_counts(db, season_id=season_id)
    standing_by_user_id = {row.user.id: row for row in standings}
    members = tuple(
        _dashboard_member_result(
            user=user,
            fallback_position=index + 1,
            pool_counts=pool_counts,
            standing=standing_by_user_id.get(user.id),
        )
        for index, (_participant, user) in enumerate(participants)
    )
    return current_week_label, members


async def _load_or_publish_current_regular_schedule(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> SeasonSchedule | None:
    published_schedule = await _load_published_regular_schedule(db, season_id=season_id)
    if published_schedule is not None:
        return published_schedule

    from app.modules.seasons import schedules as schedule_services

    try:
        result = await schedule_services.publish_schedule(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
            request_id=None,
        )
    except schedule_services.ScheduleServiceError:
        return None
    return result.schedule


def _dashboard_member_result(
    *,
    user: User,
    fallback_position: int,
    pool_counts: dict[uuid.UUID, int],
    standing: StandingRow | None,
) -> CommissionerDashboardMemberResult:
    return CommissionerDashboardMemberResult(
        user=user,
        position=standing.rank if standing is not None else fallback_position,
        match_record=standing.match_record if standing is not None else "0-0",
        total_card_pool_count=pool_counts.get(user.id, 0),
    )


async def _load_published_regular_schedule(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
) -> SeasonSchedule | None:
    result = await db.execute(
        select(SeasonSchedule).where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
        )
    )
    return cast(SeasonSchedule | None, result.scalars().first())


async def _load_schedule_rounds(
    db: SeasonDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonScheduleRound, ...]:
    result = await db.execute(
        select(SeasonScheduleRound)
        .where(SeasonScheduleRound.schedule_id == schedule_id)
        .order_by(SeasonScheduleRound.round_number.asc())
    )
    return tuple(cast(list[SeasonScheduleRound], result.scalars().all()))


async def _load_schedule_matches(
    db: SeasonDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonMatch, ...]:
    result = await db.execute(
        select(SeasonMatch)
        .where(SeasonMatch.schedule_id == schedule_id)
        .order_by(SeasonMatch.round_id.asc(), SeasonMatch.created_at.asc())
    )
    return tuple(cast(list[SeasonMatch], result.scalars().all()))


async def _load_schedule_match_results(
    db: SeasonDbSession,
    *,
    match_ids: tuple[uuid.UUID, ...],
) -> tuple[SeasonMatchResult, ...]:
    if not match_ids:
        return ()
    result = await db.execute(
        select(SeasonMatchResult).where(SeasonMatchResult.match_id.in_(match_ids))
    )
    return tuple(cast(list[SeasonMatchResult], result.scalars().all()))


async def _load_season_card_pool_counts(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
) -> dict[uuid.UUID, int]:
    result = await db.execute(
        select(
            SeasonCardPoolEntry.user_id,
            func.coalesce(func.sum(SeasonCardPoolEntry.quantity), 0),
        )
        .where(SeasonCardPoolEntry.season_id == season_id)
        .group_by(SeasonCardPoolEntry.user_id)
    )
    return {user_id: int(total or 0) for user_id, total in result.all()}


def _current_schedule_week_label(rounds: tuple[SeasonScheduleRound, ...]) -> str:
    dated_rounds = tuple(
        round_record for round_record in rounds if round_record.round_start_date is not None
    )
    if not dated_rounds:
        return "Schedule pending"
    today = _business_today()
    started_rounds = tuple(
        round_record
        for round_record in dated_rounds
        if round_record.round_start_date is not None and round_record.round_start_date <= today
    )
    if started_rounds:
        return max(started_rounds, key=lambda round_record: round_record.round_number).label
    return min(dated_rounds, key=lambda round_record: round_record.round_number).label


async def list_commissioner_upcoming_seasons(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool = False,
    limit: int,
    offset: int,
) -> SeasonListPage:
    season_query = select(Season).where(Season.status.in_(PUBLISHED_LIFECYCLE_STATUSES))
    if not actor_is_admin:
        season_query = season_query.join(
            SeasonParticipant,
            (SeasonParticipant.season_id == Season.id)
            & (SeasonParticipant.user_id == actor_user_id)
            & (SeasonParticipant.role == SeasonParticipantRole.COMMISSIONER)
            & (SeasonParticipant.status == SeasonParticipantStatus.ACTIVE),
        )
    result = await db.execute(season_query)
    seasons = [
        season
        for season in cast(list[Season], result.scalars().all())
        if _lifecycle_state(season).status is SeasonStatus.SCHEDULED
    ]
    seasons.sort(key=lambda season: (season.season_start_date or date.max, season.name))
    page_seasons = seasons[offset : offset + limit]
    details: list[SeasonDetailResult] = []
    for season in page_seasons:
        selected_set = (
            await _load_allowed_set(db, set_id=season.selected_set_id)
            if season.selected_set_id is not None
            else None
        )
        if season.selected_set_id is not None and selected_set is None:
            raise SelectedSetNotFoundError()
        details.append(
            await _build_detail_result(
                db,
                season=season,
                selected_set=selected_set,
                actor_user_id=actor_user_id,
            )
        )
    return SeasonListPage(
        results=details,
        limit=limit,
        offset=offset,
        has_more=len(seasons) > offset + limit,
    )


async def get_create_season_defaults(
    db: SeasonDbSession,
    *,
    week_start_day: WeekDay = WeekDay.SATURDAY,
) -> SeasonCreateDefaultsResult:
    candidate_start = _date_on_or_after_week_day(_business_today(), week_start_day)
    result = await db.execute(select(Season).where(Season.status.in_(RESERVED_LIFECYCLE_STATUSES)))
    windows = sorted(
        (
            window
            for season in cast(list[Season], result.scalars().all())
            if (window := _season_lifecycle_window(season)) is not None
        ),
        key=lambda window: (window[0], window[1]),
    )
    for window_start, window_end in windows:
        if candidate_start < window_start:
            break
        if candidate_start <= window_end:
            candidate_start = _date_on_or_after_week_day(
                window_end + timedelta(days=1),
                week_start_day,
            )
    return SeasonCreateDefaultsResult(
        season_start_date=candidate_start,
        week_start_day=week_start_day,
    )


async def get_season_detail(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
) -> SeasonDetailResult:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SeasonNotFoundError()
    participant = await _load_active_participant(db, season_id=season.id, user_id=actor_user_id)
    if not _is_admin(actor_global_roles) and (
        participant is None
        or (
            season.status is SeasonStatus.DRAFT
            and participant.role is not SeasonParticipantRole.COMMISSIONER
        )
    ):
        raise SeasonNotFoundError()
    selected_set = (
        await _load_allowed_set(db, set_id=season.selected_set_id)
        if season.selected_set_id is not None
        else None
    )
    if season.selected_set_id is not None and selected_set is None:
        raise SelectedSetNotFoundError()
    return await _build_detail_result(
        db,
        season=season,
        selected_set=selected_set,
        actor_user_id=actor_user_id,
    )


async def list_commissioner_draft_seasons(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool = False,
    limit: int,
    offset: int,
) -> SeasonDraftPage:
    fetch_limit = limit + 1
    statement = select(Season).where(
        Season.status == SeasonStatus.DRAFT,
        Season.is_hidden_import.is_(False),
    )
    if not actor_is_admin:
        statement = statement.join(
            SeasonParticipant,
            (SeasonParticipant.season_id == Season.id)
            & (SeasonParticipant.user_id == actor_user_id)
            & (SeasonParticipant.role == SeasonParticipantRole.COMMISSIONER)
            & (SeasonParticipant.status == SeasonParticipantStatus.ACTIVE),
        )
    statement = (
        statement.order_by(Season.updated_at.desc(), Season.created_at.desc(), Season.name.asc())
        .limit(fetch_limit)
        .offset(offset)
    )
    result = await db.execute(statement)
    seasons = cast(list[Season], result.scalars().all())
    page_seasons = seasons[:limit]
    details: list[SeasonDetailResult] = []
    for season in page_seasons:
        selected_set = (
            await _load_allowed_set(db, set_id=season.selected_set_id)
            if season.selected_set_id is not None
            else None
        )
        if season.selected_set_id is not None and selected_set is None:
            raise SelectedSetNotFoundError()
        details.append(
            await _build_detail_result(
                db,
                season=season,
                selected_set=selected_set,
                actor_user_id=actor_user_id,
            )
        )
    return SeasonDraftPage(
        results=details,
        limit=limit,
        offset=offset,
        has_more=len(seasons) > limit,
    )


async def delete_draft_season(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    request_id: str | None = None,
) -> None:
    try:
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        if season.status is not SeasonStatus.DRAFT:
            raise SeasonValidationError(
                code="season_draft_delete_not_allowed",
                message="Only draft seasons can be deleted.",
            )

        await write_audit_event(
            db,
            action="season.delete_draft",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=None,
            request_id=request_id,
            metadata={"season_name": season.name},
        )
        await db.execute(
            update(AuditLog).where(AuditLog.season_id == season.id).values(season_id=None)
        )
        await db.execute(delete(Notification).where(Notification.season_id == season.id))
        await db.execute(delete(SeasonInvite).where(SeasonInvite.season_id == season.id))
        await db.execute(delete(SeasonParticipant).where(SeasonParticipant.season_id == season.id))
        await db.execute(delete(Season).where(Season.id == season.id))
        await db.commit()
    except Exception:
        await db.rollback()
        raise


async def _delete_published_season_owned_rows(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
) -> None:
    season_schedule_ids = (
        select(SeasonSchedule.id).where(SeasonSchedule.season_id == season_id).scalar_subquery()
    )
    season_bracket_ids = (
        select(SeasonPlayoffBracket.id)
        .where(SeasonPlayoffBracket.season_id == season_id)
        .scalar_subquery()
    )
    season_deck_ids = (
        select(SeasonDeck.id).where(SeasonDeck.season_id == season_id).scalar_subquery()
    )

    await db.execute(
        delete(SeasonPlayoffMatch).where(SeasonPlayoffMatch.bracket_id.in_(season_bracket_ids))
    )
    await db.execute(
        delete(SeasonPlayoffSeed).where(SeasonPlayoffSeed.bracket_id.in_(season_bracket_ids))
    )
    await db.execute(
        delete(SeasonPlayoffBracket).where(SeasonPlayoffBracket.season_id == season_id)
    )
    await db.execute(
        delete(SeasonResultSubmission).where(SeasonResultSubmission.season_id == season_id)
    )
    await db.execute(delete(SeasonMatchResult).where(SeasonMatchResult.season_id == season_id))
    await db.execute(delete(SeasonMatch).where(SeasonMatch.season_id == season_id))
    await db.execute(
        delete(SeasonScheduleParticipant).where(
            SeasonScheduleParticipant.schedule_id.in_(season_schedule_ids)
        )
    )
    await db.execute(
        delete(SeasonScheduleRound).where(SeasonScheduleRound.schedule_id.in_(season_schedule_ids))
    )
    await db.execute(delete(SeasonSchedule).where(SeasonSchedule.season_id == season_id))
    await db.execute(
        delete(SeasonDeckCard).where(SeasonDeckCard.season_deck_id.in_(season_deck_ids))
    )
    await db.execute(delete(SeasonDeck).where(SeasonDeck.season_id == season_id))
    await db.execute(delete(SeasonCardPoolEntry).where(SeasonCardPoolEntry.season_id == season_id))
    await db.execute(delete(SeasonFinalSnapshot).where(SeasonFinalSnapshot.season_id == season_id))
    await db.execute(
        delete(SeasonWeeklySnapshot).where(SeasonWeeklySnapshot.season_id == season_id)
    )
    await db.execute(delete(SeasonHistoryEvent).where(SeasonHistoryEvent.season_id == season_id))
    await db.execute(delete(Notification).where(Notification.season_id == season_id))
    await db.execute(delete(SeasonInvite).where(SeasonInvite.season_id == season_id))
    await db.execute(delete(SeasonParticipant).where(SeasonParticipant.season_id == season_id))
    await db.execute(delete(Season).where(Season.id == season_id))


async def cancel_upcoming_season(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    request_id: str | None = None,
) -> None:
    try:
        timestamp = utc_now()
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        lifecycle = _lifecycle_state(season, now=timestamp)
        allowed_statuses = {SeasonStatus.SCHEDULED, SeasonStatus.ACTIVE}
        if season.status not in allowed_statuses or lifecycle.status not in allowed_statuses:
            raise SeasonValidationError(
                code="season_cancel_not_allowed",
                message="Only upcoming or current seasons can be canceled.",
            )

        await write_audit_event(
            db,
            action="season.cancel",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=None,
            request_id=request_id,
            metadata={
                "season_name": season.name,
                "previous_status": season.status.value,
                "previous_phase": lifecycle.phase,
            },
        )
        await db.execute(
            update(AuditLog).where(AuditLog.season_id == season.id).values(season_id=None)
        )
        await _delete_published_season_owned_rows(db, season_id=season.id)
        await db.commit()
    except Exception:
        await db.rollback()
        raise


async def update_season_settings(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    selected_set_id: uuid.UUID | None,
    secondary_selected_set_id: uuid.UUID | None,
    additional_selected_set_ids: list[uuid.UUID] | None = None,
    name: str | None,
    season_start_date: date | None,
    week_start_day: WeekDay,
    business_timezone: str,
    season_end_date: date | None,
    playoff_start_date: date | None,
    playoff_end_date: date | None,
    playoff_slots: int,
    participant_limit: int,
    deck_minimum_size: int,
    initial_pack_count: int,
    season_pack_count: int,
    secondary_season_pack_count: int,
    max_copies_per_card: int | None,
    include_commissioner_as_member: bool = True,
    request_id: str | None = None,
) -> SeasonDetailResult:
    try:
        additional_selected_set_ids = list(
            additional_selected_set_ids
            if additional_selected_set_ids is not None
            else ([secondary_selected_set_id] if secondary_selected_set_id is not None else [])
        )
        _validate_settings(
            season_start_date=season_start_date,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            participant_limit=participant_limit,
            deck_minimum_size=deck_minimum_size,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            secondary_selected_set_id=secondary_selected_set_id,
            secondary_season_pack_count=secondary_season_pack_count,
            max_copies_per_card=max_copies_per_card,
            business_timezone=business_timezone,
        )
        season = await _load_season(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        if season.status is SeasonStatus.DRAFT or season_start_date != season.season_start_date:
            _validate_start_date_not_past(season_start_date)
        actor_participant = await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        selected_set = (
            await _load_allowed_set(db, set_id=selected_set_id)
            if selected_set_id is not None
            else None
        )
        if selected_set_id is not None and selected_set is None:
            raise SelectedSetNotFoundError()
        current_additional_selected_sets = await _load_season_additional_sets(
            db,
            season_id=season.id,
        )
        if not current_additional_selected_sets and season.secondary_selected_set_id is not None:
            legacy_set = await _load_allowed_set(db, set_id=season.secondary_selected_set_id)
            if legacy_set is None:
                raise SelectedSetNotFoundError()
            current_additional_selected_sets = (legacy_set,)
        additional_selected_sets = await _load_additional_sets(
            db,
            selected_set_id=selected_set_id,
            additional_selected_set_ids=additional_selected_set_ids,
        )
        secondary_selected_set = additional_selected_sets[0] if additional_selected_sets else None
        if secondary_selected_set_id != (
            secondary_selected_set.id if secondary_selected_set is not None else None
        ):
            raise SeasonValidationError(
                code="secondary_set_order_mismatch",
                message="Secondary set must be the first additional set.",
            )
        _validate_settings_mutability(
            season,
            selected_set_id=selected_set_id,
            secondary_selected_set_id=secondary_selected_set_id,
            additional_selected_set_ids=additional_selected_set_ids,
            current_additional_selected_set_ids=tuple(
                set_record.id for set_record in current_additional_selected_sets
            ),
            season_start_date=season_start_date,
            week_start_day=week_start_day,
            include_commissioner_as_member=include_commissioner_as_member,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            secondary_season_pack_count=secondary_season_pack_count,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
        )
        active_participants = await _load_active_participants(db, season_id=season.id)
        pending_invites = await _load_pending_invites(db, season_id=season.id)
        if (
            participant_limit
            < _count_active_members(
                season,
                active_participants,
                include_commissioner_as_member=include_commissioner_as_member,
            )
            + len(pending_invites)
        ):
            raise SeasonCapacityError()
        if name is not None:
            await _validate_unique_season_name(
                db,
                name=name,
                exclude_season_id=season.id,
            )
        conflict_probe = Season(
            id=season.id,
            name=name if name is not None else season.name,
            status=season.status,
            created_by_user_id=season.created_by_user_id,
            selected_set_id=selected_set_id,
            secondary_selected_set_id=secondary_selected_set_id,
            season_start_date=season_start_date,
            week_start_day=week_start_day,
            business_timezone=business_timezone,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            participant_limit=participant_limit,
            include_commissioner_as_member=include_commissioner_as_member,
            deck_minimum_size=deck_minimum_size,
            initial_pack_count=initial_pack_count,
            season_pack_count=season_pack_count,
            secondary_season_pack_count=(
                secondary_season_pack_count if secondary_selected_set is not None else 0
            ),
            max_copies_per_card=max_copies_per_card,
        )
        await _validate_lifecycle_window_available(db, season=conflict_probe)

        changed_fields = [
            field_name
            for field_name, old_value, new_value in (
                ("name", season.name, name if name is not None else season.name),
                ("selected_set_id", season.selected_set_id, selected_set_id),
                (
                    "secondary_selected_set_id",
                    season.secondary_selected_set_id,
                    secondary_selected_set_id,
                ),
                (
                    "additional_selected_set_ids",
                    tuple(set_record.id for set_record in current_additional_selected_sets),
                    tuple(additional_selected_set_ids),
                ),
                ("season_start_date", season.season_start_date, season_start_date),
                ("week_start_day", season.week_start_day, week_start_day),
                ("business_timezone", season.business_timezone, business_timezone),
                ("season_end_date", season.season_end_date, season_end_date),
                ("playoff_start_date", season.playoff_start_date, playoff_start_date),
                ("playoff_end_date", season.playoff_end_date, playoff_end_date),
                ("playoff_slots", season.playoff_slots, playoff_slots),
                ("participant_limit", season.participant_limit, participant_limit),
                (
                    "include_commissioner_as_member",
                    season.include_commissioner_as_member,
                    include_commissioner_as_member,
                ),
                ("deck_minimum_size", season.deck_minimum_size, deck_minimum_size),
                ("initial_pack_count", season.initial_pack_count, initial_pack_count),
                ("season_pack_count", season.season_pack_count, season_pack_count),
                (
                    "secondary_season_pack_count",
                    season.secondary_season_pack_count,
                    secondary_season_pack_count if secondary_selected_set is not None else 0,
                ),
                ("max_copies_per_card", season.max_copies_per_card, max_copies_per_card),
            )
            if old_value != new_value
        ]

        if name is not None:
            season.name = name
        season.selected_set_id = selected_set_id
        season.secondary_selected_set_id = (
            secondary_selected_set.id if secondary_selected_set is not None else None
        )
        season.season_start_date = season_start_date
        season.week_start_day = week_start_day
        season.business_timezone = business_timezone
        season.season_end_date = season_end_date
        season.playoff_start_date = playoff_start_date
        season.playoff_end_date = playoff_end_date
        season.playoff_slots = playoff_slots
        season.participant_limit = participant_limit
        season.include_commissioner_as_member = include_commissioner_as_member
        season.deck_minimum_size = deck_minimum_size
        season.initial_pack_count = initial_pack_count
        season.season_pack_count = season_pack_count
        season.secondary_season_pack_count = (
            secondary_season_pack_count if secondary_selected_set is not None else 0
        )
        season.max_copies_per_card = max_copies_per_card
        await db.execute(
            delete(SeasonAdditionalSet).where(SeasonAdditionalSet.season_id == season.id)
        )
        for position, set_record in enumerate(additional_selected_sets):
            db.add(
                SeasonAdditionalSet(
                    id=uuid.uuid4(),
                    season_id=season.id,
                    set_id=set_record.id,
                    position=position,
                )
            )
        await db.flush()

        await write_audit_event(
            db,
            action="season.update_settings",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"changed_fields": changed_fields},
        )
        await db.commit()
        return SeasonDetailResult(
            season=season,
            selected_set=selected_set,
            secondary_selected_set=secondary_selected_set,
            additional_selected_sets=additional_selected_sets,
            active_participant_count=_count_active_members(season, active_participants),
            pending_invite_count=len(pending_invites),
            current_user_role=actor_participant.role if actor_participant else None,
            user_is_participant=actor_participant is not None,
            user_has_pending_invite=await _has_pending_invite(
                db,
                season_id=season.id,
                user_id=actor_user_id,
            ),
            lifecycle=_lifecycle_state(season),
        )
    except Exception:
        await db.rollback()
        raise


async def _load_season_lifecycle_conflict(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    lifecycle_window: tuple[date, date],
) -> Season | None:
    result = await db.execute(
        select(Season).where(
            Season.id != season_id,
            Season.status.in_(RESERVED_LIFECYCLE_STATUSES),
        )
    )
    candidates = cast(list[Season], result.scalars().all())
    for candidate in candidates:
        candidate_window = _season_lifecycle_window(candidate)
        if candidate_window is not None and _windows_overlap(lifecycle_window, candidate_window):
            return candidate
    return None


async def _validate_lifecycle_window_available(
    db: SeasonDbSession,
    *,
    season: Season,
) -> None:
    lifecycle_window = _season_lifecycle_window(season)
    if lifecycle_window is None:
        return
    conflict = await _load_season_lifecycle_conflict(
        db,
        season_id=season.id,
        lifecycle_window=lifecycle_window,
    )
    if conflict is not None:
        raise SeasonConflictError()


async def publish_season(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    request_id: str | None = None,
    allow_historical_start: bool = False,
    commit: bool = True,
) -> SeasonDetailResult:
    try:
        timestamp = utc_now()
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        if season.status is not SeasonStatus.DRAFT:
            raise SeasonValidationError(
                code="season_already_published",
                message="Only draft seasons can be published.",
            )

        blockers = _publish_blockers(season)
        if blockers:
            raise SeasonValidationError(
                code="season_publish_blocked",
                message="Season cannot be published until required settings are complete.",
            )
        if season.selected_set_id is None:
            raise SelectedSetNotFoundError()
        selected_set = await _load_allowed_set(db, set_id=season.selected_set_id)
        if selected_set is None:
            raise SelectedSetNotFoundError()
        secondary_selected_set = (
            await _load_allowed_set(db, set_id=season.secondary_selected_set_id)
            if season.secondary_selected_set_id is not None
            else None
        )
        if season.secondary_selected_set_id is not None and secondary_selected_set is None:
            raise SelectedSetNotFoundError()

        if season.playoff_start_date is not None and season.playoff_end_date is None:
            season.playoff_end_date = derive_playoff_end_date(
                playoff_start_date=season.playoff_start_date,
                playoff_slots=season.playoff_slots,
            )
        _validate_settings(
            season_start_date=season.season_start_date,
            season_end_date=season.season_end_date,
            playoff_start_date=season.playoff_start_date,
            playoff_end_date=season.playoff_end_date,
            playoff_slots=season.playoff_slots,
            participant_limit=season.participant_limit,
            deck_minimum_size=season.deck_minimum_size,
            initial_pack_count=season.initial_pack_count,
            season_pack_count=season.season_pack_count,
            secondary_selected_set_id=season.secondary_selected_set_id,
            secondary_season_pack_count=season.secondary_season_pack_count,
            max_copies_per_card=season.max_copies_per_card,
            business_timezone=season.business_timezone,
        )
        if not allow_historical_start:
            _validate_start_date_not_past(season.season_start_date)

        lifecycle_window = _season_lifecycle_window(season)
        if lifecycle_window is None:
            raise SeasonValidationError(
                code="season_publish_blocked",
                message="Season lifecycle dates are incomplete.",
            )
        conflict = await _load_season_lifecycle_conflict(
            db,
            season_id=season.id,
            lifecycle_window=lifecycle_window,
        )
        if conflict is not None:
            raise SeasonConflictError()

        if (
            season.season_start_date is not None
            and _business_today(timestamp) < season.season_start_date
        ):
            season.status = SeasonStatus.SCHEDULED
        else:
            season.status = SeasonStatus.ACTIVE
        season.published_at = timestamp
        season.published_by_user_id = actor_user_id
        await db.flush()

        await write_audit_event(
            db,
            action="season.publish",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "status": season.status.value,
                "selected_set_code": selected_set.code,
                "secondary_selected_set_code": (
                    secondary_selected_set.code if secondary_selected_set is not None else None
                ),
                "playoff_end_date": (
                    season.playoff_end_date.isoformat()
                    if season.playoff_end_date is not None
                    else None
                ),
            },
        )
        if commit:
            await db.commit()
        return await _build_detail_result(
            db,
            season=season,
            selected_set=selected_set,
            actor_user_id=actor_user_id,
        )
    except Exception:
        await db.rollback()
        raise


async def archive_season(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    request_id: str | None = None,
) -> SeasonDetailResult:
    try:
        timestamp = utc_now()
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        lifecycle = _lifecycle_state(season, now=timestamp)
        if not lifecycle.can_archive:
            raise SeasonValidationError(
                code="season_archive_not_allowed",
                message="Season cannot be archived until after playoff end date.",
            )
        selected_set = (
            await _load_allowed_set(db, set_id=season.selected_set_id)
            if season.selected_set_id is not None
            else None
        )
        if selected_set is None:
            raise SelectedSetNotFoundError()

        if season.regular_season_finalized_at is None:
            season.regular_season_finalized_at = timestamp
            season.regular_season_finalized_by_user_id = actor_user_id
        season.status = SeasonStatus.ARCHIVED
        season.archived_at = timestamp
        season.archived_by_user_id = actor_user_id
        await db.flush()

        await write_audit_event(
            db,
            action="season.archive",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "snapshot_hooks": ["regular_season", "playoffs"],
                "previous_phase": lifecycle.phase,
            },
        )
        await db.commit()
        return await _build_detail_result(
            db,
            season=season,
            selected_set=selected_set,
            actor_user_id=actor_user_id,
        )
    except Exception:
        await db.rollback()
        raise


async def list_season_participants(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    limit: int,
    offset: int,
) -> SeasonParticipantsPage:
    timestamp = utc_now()
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SeasonNotFoundError()
    actor_is_admin = _is_admin(actor_global_roles)
    actor_participant = await _load_active_participant(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    )
    if actor_participant is None and not actor_is_admin:
        raise SeasonNotFoundError()
    capabilities = await _participation_capabilities(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_participant=actor_participant,
        actor_is_admin=actor_is_admin,
        now=timestamp,
    )
    pending_invites = (
        await _load_pending_invite_results(db, season=season)
        if capabilities.can_invite_users
        else []
    )
    result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(SeasonParticipant.season_id == season.id)
        .order_by(SeasonParticipant.joined_at.asc(), User.username.asc())
        .limit(limit + 1)
        .offset(offset)
    )
    rows = cast(list[tuple[SeasonParticipant, User]], result.all())
    page_rows = rows[:limit]
    return SeasonParticipantsPage(
        results=[
            SeasonParticipantResult(
                participant=participant_row,
                user=user,
                available_actions=_participant_available_actions(
                    participant=participant_row,
                    actor_is_admin=actor_is_admin,
                    can_remove_participants=capabilities.can_remove_participants,
                ),
            )
            for participant_row, user in page_rows
        ],
        pending_invites=pending_invites,
        capabilities=capabilities,
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
    )


async def search_season_invite_candidates(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    query: str | None,
    limit: int,
    offset: int,
) -> SeasonInviteCandidatePage:
    timestamp = utc_now()
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SeasonNotFoundError()
    actor_participant = await _require_commissioner_or_admin(
        db,
        season_id=season.id,
        actor_user_id=actor_user_id,
        actor_is_admin=actor_is_admin,
    )
    capabilities = await _participation_capabilities(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_participant=actor_participant,
        actor_is_admin=actor_is_admin,
        now=timestamp,
    )
    if not capabilities.can_invite_users:
        raise SeasonForbiddenError()

    fetch_limit = limit + 1
    normalized_query = (query or "").strip().casefold()
    statement = select(User).where(User.status == UserStatus.ACTIVE)
    if normalized_query:
        search_pattern = f"%{normalized_query}%"
        statement = statement.where(
            or_(
                func.lower(User.username).like(search_pattern),
                func.lower(User.display_name).like(search_pattern),
            )
        )
    statement = statement.order_by(User.username.asc()).limit(fetch_limit).offset(offset)
    user_result = await db.execute(statement)
    users = cast(list[User], user_result.scalars().all())
    page_users = users[:limit]
    user_ids = [user.id for user in page_users]

    active_participant_user_ids: set[uuid.UUID] = set()
    latest_invites_by_user_id: dict[uuid.UUID, SeasonInvite] = {}
    if user_ids:
        participant_result = await db.execute(
            select(SeasonParticipant).where(
                SeasonParticipant.season_id == season.id,
                SeasonParticipant.user_id.in_(user_ids),
                SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
            )
        )
        active_participant_user_ids = {
            participant.user_id
            for participant in cast(list[SeasonParticipant], participant_result.scalars().all())
        }

        invite_result = await db.execute(
            select(SeasonInvite)
            .where(
                SeasonInvite.season_id == season.id,
                SeasonInvite.invitee_user_id.in_(user_ids),
            )
            .order_by(SeasonInvite.sent_at.desc())
        )
        for invite_row in cast(list[SeasonInvite], invite_result.scalars().all()):
            latest_invites_by_user_id.setdefault(invite_row.invitee_user_id, invite_row)

    results: list[SeasonInviteCandidateResult] = []
    for user in page_users:
        candidate_invite = latest_invites_by_user_id.get(user.id)
        if user.id in active_participant_user_ids:
            invite_status: SeasonInviteCandidateStatus = "accepted"
            can_invite = False
        elif candidate_invite is not None and candidate_invite.status is SeasonInviteStatus.PENDING:
            invite_status = "pending"
            can_invite = False
        elif (
            candidate_invite is not None
            and candidate_invite.status is SeasonInviteStatus.DECLINED
        ):
            invite_status = "declined"
            can_invite = True
        else:
            invite_status = "inviteable"
            can_invite = True
        results.append(
            SeasonInviteCandidateResult(
                user=user,
                invite=candidate_invite,
                invite_status=invite_status,
                can_invite=can_invite,
            )
        )

    return SeasonInviteCandidatePage(
        results=results,
        limit=limit,
        offset=offset,
        has_more=len(users) > limit,
    )


async def remove_season_participant(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    participant_user_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> RemovedSeasonParticipantResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        if not _participant_removal_window_open(season, now=timestamp):
            raise SeasonParticipantRemovalWindowError()
        participant = await _load_active_participant(
            db,
            season_id=season.id,
            user_id=participant_user_id,
        )
        if participant is None:
            raise SeasonNotFoundError()
        if participant.role is SeasonParticipantRole.COMMISSIONER and not actor_is_admin:
            raise SeasonForbiddenError()
        participant.status = SeasonParticipantStatus.REMOVED
        participant.removed_at = timestamp
        participant.removed_by_user_id = actor_user_id
        await db.flush()
        await write_audit_event(
            db,
            action="participant.remove",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_participant",
            resource_id=participant.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"participant_user_id": str(participant_user_id)},
        )
        await db.commit()
        return RemovedSeasonParticipantResult(participant=participant)
    except Exception:
        await db.rollback()
        raise


async def send_season_invite(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    invitee_user_id: uuid.UUID,
    invite_base_url: str,
    request_id: str | None = None,
    now: datetime | None = None,
    commit: bool = True,
) -> SeasonInviteMutationResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        if not _season_participation_window_open(season, now=timestamp):
            raise SeasonParticipationWindowError()
        invitee = await _load_user(db, user_id=invitee_user_id)
        actor = await _load_user(db, user_id=actor_user_id)
        if invitee is None or actor is None:
            raise SeasonInviteValidationError(
                code="invitee_not_found",
                message="Invitee not found.",
                status_code=404,
            )
        if await _load_active_participant(db, season_id=season.id, user_id=invitee.id):
            raise SeasonInviteValidationError(
                code="already_participating",
                message="User is already a season participant.",
                status_code=409,
            )
        if await _load_pending_invite_for_user(db, season_id=season.id, user_id=invitee.id):
            raise SeasonInviteValidationError(
                code="invite_already_pending",
                message="A pending invite already exists.",
                status_code=409,
            )
        active_participants = await _load_active_participants(db, season_id=season.id)
        pending_invites = await _load_pending_invites(db, season_id=season.id)
        if (
            _count_active_members(season, active_participants) + len(pending_invites)
            >= season.participant_limit
        ):
            raise SeasonInviteCapacityError()

        raw_token, token_hash = _new_invite_token()
        invite = SeasonInvite(
            id=uuid.uuid4(),
            season_id=season.id,
            invitee_user_id=invitee.id,
            invited_by_user_id=actor_user_id,
            token_hash=token_hash,
            status=SeasonInviteStatus.PENDING,
            expires_at=timestamp + INVITE_TOKEN_TTL,
            sent_at=timestamp,
        )
        db.add(invite)
        await db.flush()
        await _notify_user(
            db,
            user_id=invitee.id,
            season_id=season.id,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.SEASON_INVITE,
            title=f"Season invite: {season.name}",
            body=f"You were invited to {season.name}.",
            resource_type="season_invite",
            resource_id=invite.id,
            metadata={
                "invited_by_display_name": actor.display_name,
                "invited_by_username": actor.username,
                "season_name": season.name,
            },
        )
        await write_audit_event(
            db,
            action="invite.send",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invitee_user_id": str(invitee.id)},
        )
        if commit:
            await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=actor,
            raw_invite_token=raw_token,
            email_preview=build_season_invite_preview(
                recipient_email=invitee.email,
                action_url=_build_invite_action_url(
                    invite_base_url=invite_base_url,
                    raw_invite_token=raw_token,
                ),
                expires_at=invite.expires_at,
                season_name=season.name,
                invited_by_username=actor.username,
            ),
        )
    except Exception:
        await db.rollback()
        raise


async def cancel_season_invite(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    invite_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonInviteMutationResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        invite = await _load_invite(db, invite_id=invite_id)
        if invite is None or invite.season_id != season.id:
            raise SeasonInviteNotFoundError()
        if invite.status is not SeasonInviteStatus.PENDING:
            raise SeasonInviteValidationError(
                code="invite_not_pending",
                message="Only pending invites can be canceled.",
                status_code=409,
            )
        invitee = await _load_user(db, user_id=invite.invitee_user_id)
        actor = await _load_user(db, user_id=actor_user_id)
        if invitee is None or actor is None:
            raise SeasonInviteNotFoundError()

        invite.status = SeasonInviteStatus.CANCELED
        invite.canceled_at = timestamp
        invite.canceled_by_user_id = actor_user_id
        await write_audit_event(
            db,
            action="invite.cancel",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invitee_user_id": str(invitee.id)},
        )
        await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=actor,
        )
    except Exception:
        await db.rollback()
        raise


async def accept_season_invite(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    raw_invite_token: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonInviteMutationResult:
    timestamp = now or utc_now()
    try:
        invite = await _load_invite_by_raw_token(
            db,
            raw_invite_token=raw_invite_token,
            now=timestamp,
        )
        if invite is None or invite.invitee_user_id != actor_user_id:
            raise InvalidSeasonInviteTokenError()
        season = await _load_season_for_update(db, season_id=invite.season_id)
        if season is None:
            raise InvalidSeasonInviteTokenError()
        if not _season_participation_window_open(season, now=timestamp):
            raise SeasonParticipationWindowError()
        active_participants = await _load_active_participants(db, season_id=season.id)
        if _count_active_members(season, active_participants) >= season.participant_limit:
            await write_audit_event(
                db,
                action="invite.accept",
                outcome=AuditOutcome.DENIED,
                actor_user_id=actor_user_id,
                resource_type="season_invite",
                resource_id=invite.id,
                season_id=season.id,
                request_id=request_id,
                metadata={"invite_id": str(invite.id), "reason": "capacity_full"},
            )
            await db.commit()
            raise SeasonInviteCapacityError()

        invitee = await _load_user(db, user_id=actor_user_id)
        inviter = await _load_user(db, user_id=invite.invited_by_user_id)
        if invitee is None or inviter is None:
            raise InvalidSeasonInviteTokenError()
        participant = await _load_participant(
            db,
            season_id=season.id,
            user_id=actor_user_id,
        )
        if participant is None:
            participant = SeasonParticipant(
                id=uuid.uuid4(),
                season_id=season.id,
                user_id=actor_user_id,
                role=SeasonParticipantRole.MEMBER,
                status=SeasonParticipantStatus.ACTIVE,
                joined_via="invite_acceptance",
            )
            db.add(participant)
        else:
            participant.status = SeasonParticipantStatus.ACTIVE
            participant.role = SeasonParticipantRole.MEMBER
            participant.joined_via = "invite_acceptance"
            participant.removed_at = None
            participant.removed_by_user_id = None
        invite.status = SeasonInviteStatus.ACCEPTED
        invite.accepted_at = timestamp
        await db.flush()
        await write_audit_event(
            db,
            action="invite.accept",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invite_id": str(invite.id)},
        )
        await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=inviter,
        )
    except SeasonInviteCapacityError:
        raise
    except Exception:
        await db.rollback()
        raise


async def accept_current_user_season_invite(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    invite_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonInviteMutationResult:
    timestamp = now or utc_now()
    try:
        invite = await _load_invite(db, invite_id=invite_id)
        if (
            invite is None
            or invite.invitee_user_id != actor_user_id
            or invite.status is not SeasonInviteStatus.PENDING
        ):
            raise InvalidSeasonInviteTokenError()
        season = await _load_season_for_update(db, season_id=invite.season_id)
        if season is None:
            raise InvalidSeasonInviteTokenError()
        if not _season_participation_window_open(season, now=timestamp):
            raise SeasonParticipationWindowError()
        active_participants = await _load_active_participants(db, season_id=season.id)
        if _count_active_members(season, active_participants) >= season.participant_limit:
            await write_audit_event(
                db,
                action="invite.accept",
                outcome=AuditOutcome.DENIED,
                actor_user_id=actor_user_id,
                resource_type="season_invite",
                resource_id=invite.id,
                season_id=season.id,
                request_id=request_id,
                metadata={"invite_id": str(invite.id), "reason": "capacity_full"},
            )
            await db.commit()
            raise SeasonInviteCapacityError()

        invitee = await _load_user(db, user_id=actor_user_id)
        inviter = await _load_user(db, user_id=invite.invited_by_user_id)
        if invitee is None or inviter is None:
            raise InvalidSeasonInviteTokenError()
        participant = await _load_participant(
            db,
            season_id=season.id,
            user_id=actor_user_id,
        )
        if participant is None:
            participant = SeasonParticipant(
                id=uuid.uuid4(),
                season_id=season.id,
                user_id=actor_user_id,
                role=SeasonParticipantRole.MEMBER,
                status=SeasonParticipantStatus.ACTIVE,
                joined_via="invite_acceptance",
            )
            db.add(participant)
        else:
            participant.status = SeasonParticipantStatus.ACTIVE
            participant.role = SeasonParticipantRole.MEMBER
            participant.joined_via = "invite_acceptance"
            participant.removed_at = None
            participant.removed_by_user_id = None
        invite.status = SeasonInviteStatus.ACCEPTED
        invite.accepted_at = timestamp
        await db.flush()
        await write_audit_event(
            db,
            action="invite.accept",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invite_id": str(invite.id)},
        )
        await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=inviter,
        )
    except SeasonInviteCapacityError:
        raise
    except Exception:
        await db.rollback()
        raise


async def decline_season_invite(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    raw_invite_token: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonInviteMutationResult:
    timestamp = now or utc_now()
    try:
        invite = await _load_invite_by_raw_token(
            db,
            raw_invite_token=raw_invite_token,
            now=timestamp,
        )
        if invite is None or invite.invitee_user_id != actor_user_id:
            raise InvalidSeasonInviteTokenError()
        season = await _load_season(db, season_id=invite.season_id)
        invitee = await _load_user(db, user_id=actor_user_id)
        inviter = await _load_user(db, user_id=invite.invited_by_user_id)
        if season is None or invitee is None or inviter is None:
            raise InvalidSeasonInviteTokenError()
        invite.status = SeasonInviteStatus.DECLINED
        invite.declined_at = timestamp
        await db.flush()
        await _notify_active_commissioners(
            db,
            season=season,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.INVITE_DECLINED,
            title=f"Invite declined: {season.name}",
            body="An invitee declined a season invite.",
            resource_type="season_invite",
            resource_id=invite.id,
            metadata={"invite_id": str(invite.id)},
        )
        await write_audit_event(
            db,
            action="invite.decline",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invite_id": str(invite.id)},
        )
        await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=inviter,
        )
    except Exception:
        await db.rollback()
        raise


async def decline_current_user_season_invite(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    invite_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonInviteMutationResult:
    timestamp = now or utc_now()
    try:
        invite = await _load_invite(db, invite_id=invite_id)
        if (
            invite is None
            or invite.invitee_user_id != actor_user_id
            or invite.status is not SeasonInviteStatus.PENDING
        ):
            raise InvalidSeasonInviteTokenError()
        season = await _load_season(db, season_id=invite.season_id)
        invitee = await _load_user(db, user_id=actor_user_id)
        inviter = await _load_user(db, user_id=invite.invited_by_user_id)
        if season is None or invitee is None or inviter is None:
            raise InvalidSeasonInviteTokenError()
        invite.status = SeasonInviteStatus.DECLINED
        invite.declined_at = timestamp
        await db.flush()
        await _notify_active_commissioners(
            db,
            season=season,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.INVITE_DECLINED,
            title=f"Invite declined: {season.name}",
            body="An invitee declined a season invite.",
            resource_type="season_invite",
            resource_id=invite.id,
            metadata={"invite_id": str(invite.id)},
        )
        await write_audit_event(
            db,
            action="invite.decline",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invite_id": str(invite.id)},
        )
        await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=inviter,
        )
    except Exception:
        await db.rollback()
        raise


async def list_notifications(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    status_filter: NotificationStatus | None,
    limit: int,
    offset: int,
) -> NotificationPage:
    filters = [Notification.user_id == actor_user_id]
    if status_filter is not None:
        filters.append(Notification.status == status_filter)
    result = await db.execute(
        select(Notification)
        .where(*filters)
        .order_by(Notification.created_at.desc(), Notification.id.desc())
        .limit(limit + 1)
        .offset(offset)
    )
    rows = list(result.scalars().all())
    return NotificationPage(
        notifications=cast(list[Notification], rows[:limit]),
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
    )


async def mark_notification_read(
    db: SeasonDbSession,
    *,
    notification_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    now: datetime | None = None,
) -> Notification:
    timestamp = now or utc_now()
    result = await db.execute(select(Notification).where(Notification.id == notification_id))
    notification = cast(Notification | None, result.scalars().first())
    if notification is None or notification.user_id != actor_user_id:
        raise NotificationNotFoundError()
    notification.status = NotificationStatus.READ
    notification.read_at = timestamp
    await db.flush()
    await db.commit()
    return notification


async def archive_notification(
    db: SeasonDbSession,
    *,
    notification_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    now: datetime | None = None,
) -> Notification:
    timestamp = now or utc_now()
    result = await db.execute(select(Notification).where(Notification.id == notification_id))
    notification = cast(Notification | None, result.scalars().first())
    if notification is None or notification.user_id != actor_user_id:
        raise NotificationNotFoundError()
    notification.status = NotificationStatus.ARCHIVED
    notification.archived_at = timestamp
    await db.flush()
    await db.commit()
    return notification


__all__ = [
    "CreatedSeasonResult",
    "INVITE_TOKEN_HASH_PURPOSE",
    "INVITE_TOKEN_TTL",
    "InvalidSeasonInviteTokenError",
    "NotificationNotFoundError",
    "NotificationPage",
    "SeasonCapacityError",
    "SeasonConflictError",
    "CommissionerDashboardMemberResult",
    "CommissionerDashboardResult",
    "CommissionerSeasonFocusResult",
    "SeasonCreateDefaultsResult",
    "SeasonDbSession",
    "SeasonDetailResult",
    "SeasonDraftPage",
    "SeasonForbiddenError",
    "SeasonInviteCandidatePage",
    "SeasonInviteCandidateResult",
    "SeasonInviteCapacityError",
    "SeasonInviteMutationResult",
    "SeasonInviteNotFoundError",
    "SeasonInviteValidationError",
    "SeasonLifecycleState",
    "SeasonListPage",
    "SeasonNotFoundError",
    "SeasonParticipantResult",
    "SeasonParticipantRemovalWindowError",
    "SeasonParticipationCapabilities",
    "SeasonParticipationWindowError",
    "SeasonParticipantsPage",
    "SeasonServiceError",
    "SeasonValidationError",
    "SelectedSetNotFoundError",
    "accept_current_user_season_invite",
    "accept_season_invite",
    "archive_season",
    "archive_notification",
    "cancel_season_invite",
    "cancel_upcoming_season",
    "create_season",
    "delete_draft_season",
    "derive_playoff_end_date",
    "decline_current_user_season_invite",
    "decline_season_invite",
    "get_commissioner_season_focus",
    "get_commissioner_dashboard",
    "get_create_season_defaults",
    "get_season_detail",
    "list_commissioner_draft_seasons",
    "list_commissioner_upcoming_seasons",
    "list_notifications",
    "list_season_participants",
    "mark_notification_read",
    "remove_season_participant",
    "season_invite_token_hash",
    "search_season_invite_candidates",
    "send_season_invite",
    "publish_season",
    "update_season_settings",
]
