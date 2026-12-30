from __future__ import annotations

import asyncio
import threading
import uuid
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal, Protocol, cast
from zoneinfo import available_timezones

from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import IntegrityError

from app.core.config import Settings
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth import services as auth_services
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import ScryfallSet
from app.modules.decks.models import ProfileDeck
from app.modules.profile import avatars
from app.modules.profile.models import Title, UserTitle
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffMatch,
    SeasonPlayoffSeed,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.shared import _business_today, _current_round
from app.modules.seasons.standings import StandingRow, build_regular_season_standings
from app.modules.users.models import PriceCurrency, User
from app.modules.vault import profile_vault as vault_profile_vault
from app.modules.vault.models import ProfileVaultEntry
from app.modules.vault.services import SeasonCardAllowance, load_season_card_allowance

if TYPE_CHECKING:
    from app.modules.profile.dashboard import (
        ProfileDashboard,
        ProfileDeckRecord,
        ProfileMatchRecord,
        ProfileSeasonDetail,
        ProfileSeasonProgress,
    )

PROFILE_AVATAR_MAX_BYTES = avatars.PROFILE_AVATAR_MAX_BYTES
PROFILE_AVATAR_MAX_DIMENSION = avatars.PROFILE_AVATAR_MAX_DIMENSION
PROFILE_AVATAR_MIN_DIMENSION = avatars.PROFILE_AVATAR_MIN_DIMENSION
PROFILE_AVATAR_URL = avatars.PROFILE_AVATAR_URL
PROFILE_AVATAR_NORMALIZATION_MAX_CONCURRENCY = 1
AvatarInspection = avatars.AvatarInspection
# The exact and the case-insensitive unique indexes on users.username.
USERNAME_CONSTRAINTS = ("users_username_uq", "users_username_lower_uq")
_AVATAR_NORMALIZATION_SLOTS = threading.BoundedSemaphore(
    PROFILE_AVATAR_NORMALIZATION_MAX_CONCURRENCY
)


class ProfileDbSession(Protocol):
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
class ProfileTitleOption:
    id: uuid.UUID
    name: str


@dataclass(frozen=True)
class ProfileOpponentSummary:
    user_id: uuid.UUID
    username: str
    display_name: str | None
    match_id: uuid.UUID


@dataclass(frozen=True)
class CurrentSeasonSummary:
    state: Literal["current", "upcoming", "not_participating", "none"]
    season_id: uuid.UUID | None = None
    season_name: str | None = None
    allowed_set: ScryfallSet | None = None
    start_date: date | None = None
    deck_size: int | None = None
    participant_limit: int | None = None
    current_record: str | None = None
    current_standing: str | None = None
    current_win_rate: str | None = None
    packs_remaining: str | None = None
    # packs_remaining as numbers, for the Season tab's meter (#707).
    remaining_packs: int | None = None
    remaining_cards: int | None = None
    season_pack_count: int | None = None
    opponent: ProfileOpponentSummary | None = None
    has_bye: bool = False
    message: str | None = None
    # Only for a player in the current season.
    season_progress: ProfileSeasonProgress | None = None
    # The season running meanwhile, for a player who joined only the next one (#743); Home names it (#791, D-228).
    running_season_name: str | None = None


@dataclass(frozen=True)
class LeagueStatsSummary:
    career_wins: int = 0
    career_losses: int = 0
    career_win_rate: str = "0%"
    most_wins_in_a_season: int = 0
    best_regular_season_finish: str | None = None
    longest_win_streak: int = 0


@dataclass(frozen=True)
class PlayoffStatsSummary:
    appearances: int = 0
    wins: int = 0
    losses: int = 0
    win_rate: str = "0%"
    championships: int = 0
    best_playoff_finish: str | None = None


@dataclass(frozen=True)
class VaultSummary:
    cards_available: int = 0
    unique_printings: int = 0
    cards_available_display: str = "0 (0)"
    decks_created: int = 0
    total_vault_value_display: str = "Not available"


ProfileVaultSaveItem = vault_profile_vault.ProfileVaultSaveItem
ProfileVaultEntryResult = vault_profile_vault.ProfileVaultEntryResult
ProfileVaultResult = vault_profile_vault.ProfileVaultResult
ProfileVaultSeasonHold = vault_profile_vault.ProfileVaultSeasonHold


@dataclass(frozen=True)
class ProfileView:
    user: User
    available_titles: tuple[ProfileTitleOption, ...]
    selected_title: ProfileTitleOption | None
    avatar_url: str | None
    current_season: CurrentSeasonSummary
    league_stats: LeagueStatsSummary
    playoff_stats: PlayoffStatsSummary
    vault_summary: VaultSummary
    dashboard: ProfileDashboard


class ProfileServiceError(Exception):
    def __init__(
        self,
        *,
        status_code: int,
        code: str,
        message: str,
        details: dict[str, object] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


class ProfileNotFoundError(ProfileServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="profile_not_found",
            message="Profile not found.",
        )


class ProfileSeasonNotFoundError(ProfileServiceError):
    """A season that doesn't exist and one the player wasn't in read the same (#707)."""

    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="profile_season_not_found",
            message="Season not found.",
        )


class ProfileAvatarNotFoundError(ProfileServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="profile_avatar_not_found",
            message="Profile avatar not found.",
        )


class ProfileAvatarBusyError(ProfileServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=503,
            code="avatar_processing_busy",
            message="Profile image processing is temporarily busy.",
        )


class ProfileValidationError(ProfileServiceError):
    def __init__(
        self,
        *,
        code: str,
        message: str,
        details: dict[str, object] | None = None,
    ) -> None:
        super().__init__(status_code=422, code=code, message=message, details=details)


def _username_unavailable_error() -> ProfileValidationError:
    return ProfileValidationError(code="username_unavailable", message="Username is not available.")


def inspect_avatar_upload(
    *,
    data: bytes,
    declared_content_type: str | None,
) -> AvatarInspection:
    try:
        return avatars.inspect_avatar_upload(
            data=data,
            declared_content_type=declared_content_type,
        )
    except avatars.AvatarValidationError as exc:
        raise ProfileValidationError(
            code=exc.code,
            message=exc.message,
            details=exc.details,
        ) from exc


def normalize_avatar_upload(
    *,
    data: bytes,
    declared_content_type: str | None,
) -> tuple[AvatarInspection, bytes]:
    try:
        return avatars.normalize_avatar_upload(
            data=data,
            declared_content_type=declared_content_type,
        )
    except avatars.AvatarValidationError as exc:
        raise ProfileValidationError(
            code=exc.code,
            message=exc.message,
            details=exc.details,
        ) from exc


def _release_avatar_normalization_slot(
    task: asyncio.Task[tuple[AvatarInspection, bytes]],
) -> None:
    try:
        task.exception()
    except asyncio.CancelledError:
        pass
    _AVATAR_NORMALIZATION_SLOTS.release()


async def _normalize_avatar_upload_for_request(
    *,
    data: bytes,
    declared_content_type: str | None,
) -> tuple[AvatarInspection, bytes]:
    if not _AVATAR_NORMALIZATION_SLOTS.acquire(blocking=False):
        raise ProfileAvatarBusyError()

    try:
        task = asyncio.create_task(
            asyncio.to_thread(
                normalize_avatar_upload,
                data=data,
                declared_content_type=declared_content_type,
            )
        )
    except BaseException:
        _AVATAR_NORMALIZATION_SLOTS.release()
        raise
    task.add_done_callback(_release_avatar_normalization_slot)
    return await asyncio.shield(task)


def _profile_title_option(title: Title) -> ProfileTitleOption:
    return ProfileTitleOption(id=title.id, name=title.name)


def _format_win_rate(wins: int, losses: int) -> str:
    total = wins + losses
    if total <= 0:
        return "0%"
    return f"{round((wins / total) * 100):.0f}%"


def _ordinal(value: int) -> str:
    if 10 <= value % 100 <= 20:
        suffix = "th"
    else:
        suffix = {1: "st", 2: "nd", 3: "rd"}.get(value % 10, "th")
    return f"{value}{suffix}"


async def _load_user(
    db: ProfileDbSession, *, user_id: uuid.UUID, for_update: bool = False
) -> User | None:
    statement = select(User).where(User.id == user_id)
    if for_update:
        # FOR NO KEY UPDATE: FOR UPDATE would block writers that insert rows naming the player
        # (see save_profile_vault). Refreshed: the sign-in check may have put the row in this
        # session before the lock's wait.
        statement = statement.with_for_update(key_share=True).execution_options(
            populate_existing=True
        )
    result = await db.execute(statement)
    return cast(User | None, result.scalars().first())


async def _load_assigned_titles(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> tuple[Title, ...]:
    result = await db.execute(
        select(Title)
        .join(UserTitle, UserTitle.title_id == Title.id)
        .where(UserTitle.user_id == user_id)
        .order_by(Title.name.asc())
    )
    return tuple(cast(list[Title], result.scalars().all()))


async def _load_selected_set(
    db: ProfileDbSession,
    *,
    set_id: uuid.UUID | None,
) -> ScryfallSet | None:
    if set_id is None:
        return None
    result = await db.execute(select(ScryfallSet).where(ScryfallSet.id == set_id))
    return cast(ScryfallSet | None, result.scalars().first())


async def _load_active_participant(
    db: ProfileDbSession,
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


async def _load_active_season(db: ProfileDbSession, *, today: date) -> Season | None:
    # As in _lifecycle_state: the start date decides, and the saved status only when it is blank.
    result = await db.execute(
        select(Season)
        .where(
            or_(
                and_(
                    Season.status.in_((SeasonStatus.SCHEDULED, SeasonStatus.ACTIVE)),
                    Season.season_start_date <= today,
                ),
                and_(Season.status == SeasonStatus.ACTIVE, Season.season_start_date.is_(None)),
            )
        )
        .order_by(Season.season_start_date.asc(), Season.created_at.asc())
    )
    return cast(Season | None, result.scalars().first())


async def _load_upcoming_season_for_user(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    today: date,
) -> Season | None:
    result = await db.execute(
        select(Season)
        .join(SeasonParticipant, SeasonParticipant.season_id == Season.id)
        .where(
            or_(
                and_(
                    Season.status.in_((SeasonStatus.SCHEDULED, SeasonStatus.ACTIVE)),
                    Season.season_start_date > today,
                ),
                and_(Season.status == SeasonStatus.SCHEDULED, Season.season_start_date.is_(None)),
            ),
            SeasonParticipant.user_id == user_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(Season.season_start_date.asc(), Season.created_at.asc())
    )
    return cast(Season | None, result.scalars().first())


async def _load_upcoming_season(db: ProfileDbSession, *, today: date) -> Season | None:
    result = await db.execute(
        select(Season)
        .where(
            or_(
                and_(
                    Season.status.in_((SeasonStatus.SCHEDULED, SeasonStatus.ACTIVE)),
                    Season.season_start_date > today,
                ),
                and_(Season.status == SeasonStatus.SCHEDULED, Season.season_start_date.is_(None)),
            )
        )
        .order_by(Season.season_start_date.asc(), Season.created_at.asc())
    )
    return cast(Season | None, result.scalars().first())


async def _load_published_schedule(
    db: ProfileDbSession,
    *,
    season_id: uuid.UUID,
    kind: SeasonScheduleKind = SeasonScheduleKind.REGULAR_SEASON,
) -> SeasonSchedule | None:
    result = await db.execute(
        select(SeasonSchedule).where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.kind == kind,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
        )
    )
    return cast(SeasonSchedule | None, result.scalars().first())


async def _load_schedule_rounds(
    db: ProfileDbSession, *, schedule_id: uuid.UUID
) -> tuple[SeasonScheduleRound, ...]:
    result = await db.execute(
        select(SeasonScheduleRound)
        .where(SeasonScheduleRound.schedule_id == schedule_id)
        .order_by(SeasonScheduleRound.round_number.asc())
    )
    return tuple(cast(list[SeasonScheduleRound], result.scalars().all()))


async def _load_schedule_matches(
    db: ProfileDbSession, *, schedule_id: uuid.UUID
) -> tuple[SeasonMatch, ...]:
    result = await db.execute(select(SeasonMatch).where(SeasonMatch.schedule_id == schedule_id))
    return tuple(cast(list[SeasonMatch], result.scalars().all()))


async def _load_schedule_context(
    db: ProfileDbSession,
    *,
    schedule_id: uuid.UUID,
    season_id: uuid.UUID,
) -> tuple[
    tuple[SeasonScheduleRound, ...],
    tuple[tuple[SeasonParticipant, User], ...],
    tuple[SeasonMatch, ...],
    tuple[SeasonMatchResult, ...],
]:
    rounds = await _load_schedule_rounds(db, schedule_id=schedule_id)
    participant_result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(User.username.asc())
    )
    matches = await _load_schedule_matches(db, schedule_id=schedule_id)
    outcome_result = await db.execute(
        select(SeasonMatchResult).where(SeasonMatchResult.schedule_id == schedule_id)
    )
    return (
        rounds,
        tuple(cast(list[tuple[SeasonParticipant, User]], participant_result.all())),
        matches,
        tuple(cast(list[SeasonMatchResult], outcome_result.scalars().all())),
    )


def _find_opponent(
    *,
    user_id: uuid.UUID,
    current_round: SeasonScheduleRound | None,
    matches: tuple[SeasonMatch, ...],
    users_by_id: dict[uuid.UUID, User],
) -> ProfileOpponentSummary | None:
    if current_round is None:
        return None
    for match in matches:
        if (
            match.round_id != current_round.id
            or match.is_bye
            # A cancelled match will not be played.
            or match.status is SeasonMatchStatus.CANCELLED
        ):
            continue
        if match.player_one_user_id == user_id and match.player_two_user_id is not None:
            opponent = users_by_id.get(match.player_two_user_id)
            if opponent is not None:
                return ProfileOpponentSummary(
                    user_id=opponent.id,
                    username=opponent.username,
                    display_name=opponent.display_name,
                    match_id=match.id,
                )
        if match.player_two_user_id == user_id and match.player_one_user_id is not None:
            opponent = users_by_id.get(match.player_one_user_id)
            if opponent is not None:
                return ProfileOpponentSummary(
                    user_id=opponent.id,
                    username=opponent.username,
                    display_name=opponent.display_name,
                    match_id=match.id,
                )
    return None


def _league_stats_for_finalized_seasons(
    *,
    user_id: uuid.UUID,
    season_contexts: tuple[
        tuple[
            Season,
            tuple[tuple[SeasonParticipant, User], ...],
            tuple[SeasonMatch, ...],
            tuple[SeasonMatchResult, ...],
        ],
        ...,
    ],
    records: Sequence[ProfileMatchRecord],
) -> LeagueStatsSummary:
    """The finalized seasons' figures. records: their matches, playoffs included (D-131); only
    the Best Regular Season Finish reads the League Table."""
    # Imported here: the dashboard imports this module.
    from app.modules.profile.dashboard import _streak_summary

    career_wins = sum(1 for record in records if record.won)
    career_losses = len(records) - career_wins
    most_wins_in_a_season = 0
    best_rank: tuple[int, int] | None = None
    longest_win_streak = 0

    for season, participants, matches, results in season_contexts:
        season_records = [record for record in records if record.season_id == season.id]
        most_wins_in_a_season = max(
            most_wins_in_a_season, sum(1 for record in season_records if record.won)
        )
        longest_win_streak = max(
            longest_win_streak, _streak_summary(season_records).best_win_streak
        )
        standings = build_regular_season_standings(
            participants=participants,
            matches=matches,
            results=results,
        )
        current_row = next((row for row in standings if row.user.id == user_id), None)
        if current_row is None:
            continue
        current_best = (current_row.rank, len(standings))
        if best_rank is None or current_best < best_rank:
            best_rank = current_best

    return LeagueStatsSummary(
        career_wins=career_wins,
        career_losses=career_losses,
        career_win_rate=_format_win_rate(career_wins, career_losses),
        most_wins_in_a_season=most_wins_in_a_season,
        best_regular_season_finish=(
            f"{_ordinal(best_rank[0])} of {best_rank[1]}" if best_rank is not None else None
        ),
        longest_win_streak=longest_win_streak,
    )


def _packs_remaining(allowance: SeasonCardAllowance, *, season_pack_count: int) -> str:
    """The Weekly Add's `Season: X used, Y left` as packs, e.g. `3 packs (42 cards) left of 16`."""
    packs = allowance.remaining_packs
    return (
        f"{packs} {'pack' if packs == 1 else 'packs'} "
        f"({allowance.remaining_cards} {'card' if allowance.remaining_cards == 1 else 'cards'}) "
        f"left of {season_pack_count}"
    )


async def _upcoming_season_summary(
    db: ProfileDbSession, season: Season, *, running_season_name: str | None = None
) -> CurrentSeasonSummary:
    return CurrentSeasonSummary(
        state="upcoming",
        season_id=season.id,
        season_name=season.name,
        allowed_set=await _load_selected_set(db, set_id=season.selected_set_id),
        start_date=season.season_start_date,
        deck_size=season.deck_minimum_size,
        participant_limit=season.participant_limit,
        running_season_name=running_season_name,
    )


async def _build_current_season(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    now: datetime | None = None,
) -> CurrentSeasonSummary:
    # Imported here: the dashboard reads deck stats, and decks/services imports this module.
    from app.modules.profile.dashboard import build_season_progress

    actor_is_admin = GlobalRole.ADMIN in actor_global_roles
    today = _business_today(now)
    season = await _load_active_season(db, today=today)
    if season is None:
        upcoming = (
            await _load_upcoming_season(db, today=today)
            if actor_is_admin
            else await _load_upcoming_season_for_user(db, user_id=user_id, today=today)
        )
        if upcoming is None:
            return CurrentSeasonSummary(state="none", message="No active season")
        return await _upcoming_season_summary(db, upcoming)

    participant = await _load_active_participant(db, season_id=season.id, user_id=user_id)
    if participant is None:
        if actor_is_admin:
            return CurrentSeasonSummary(
                state="current",
                season_id=season.id,
                season_name=season.name,
                allowed_set=await _load_selected_set(db, set_id=season.selected_set_id),
                start_date=season.season_start_date,
                deck_size=season.deck_minimum_size,
                participant_limit=season.participant_limit,
                message="Admin access.",
            )
        # A player who joined only the next season follows it while this one runs (#743).
        upcoming = await _load_upcoming_season_for_user(db, user_id=user_id, today=today)
        if upcoming is not None:
            return await _upcoming_season_summary(db, upcoming, running_season_name=season.name)
        return CurrentSeasonSummary(state="not_participating", message="Not participating.")

    schedule = await _load_published_schedule(db, season_id=season.id)
    standings: tuple[StandingRow, ...] = ()
    current_round: SeasonScheduleRound | None = None
    opponent: ProfileOpponentSummary | None = None
    has_bye = False
    if schedule is not None:
        rounds, participants, matches, results = await _load_schedule_context(
            db,
            schedule_id=schedule.id,
            season_id=season.id,
        )
        standings = build_regular_season_standings(
            participants=participants,
            matches=matches,
            results=results,
        )
        playoff_schedule: SeasonSchedule | None = None
        if season.season_end_date is not None and today > season.season_end_date:
            # The regular season is over, so this week is the published bracket's round.
            rounds, matches = (), ()
            playoff_schedule = await _load_published_schedule(
                db, season_id=season.id, kind=SeasonScheduleKind.PLAYOFF
            )
            if playoff_schedule is not None:
                rounds = await _load_schedule_rounds(db, schedule_id=playoff_schedule.id)
                matches = await _load_schedule_matches(db, schedule_id=playoff_schedule.id)
        current_round = _current_round(rounds, now=now)
        users_by_id = {user.id: user for _participant, user in participants}
        opponent = _find_opponent(
            user_id=user_id,
            current_round=current_round,
            matches=matches,
            users_by_id=users_by_id,
        )
        has_bye = current_round is not None and any(
            match.round_id == current_round.id and match.is_bye and match.bye_user_id == user_id
            for match in matches
        )
        if playoff_schedule is not None and current_round is not None and opponent is None:
            # The playoffs store no bye: a seed with one has its first bracket match in a later round.
            first_round_result = await db.execute(
                select(func.min(SeasonPlayoffMatch.round_number)).where(
                    SeasonPlayoffMatch.schedule_id == playoff_schedule.id,
                    or_(
                        SeasonPlayoffMatch.player_one_user_id == user_id,
                        SeasonPlayoffMatch.player_two_user_id == user_id,
                    ),
                )
            )
            first_round = cast(int | None, first_round_result.scalar_one())
            has_bye = first_round is not None and first_round > current_round.round_number

    current_row = next((row for row in standings if row.user.id == user_id), None)
    standing_display = (
        f"{_ordinal(current_row.rank)} of {len(standings)}"
        if current_row is not None and standings
        else None
    )
    allowed_set = await _load_selected_set(db, set_id=season.selected_set_id)
    allowance = await load_season_card_allowance(db, season=season, owner_user_id=user_id)
    progress = await build_season_progress(db, user_id=user_id, season=season)
    # The Record counts the playoffs with the regular season (D-131); the Standing does not.
    wins, losses = progress.record.match_wins, progress.record.match_losses

    return CurrentSeasonSummary(
        state="current",
        season_id=season.id,
        season_name=season.name,
        allowed_set=allowed_set,
        start_date=season.season_start_date,
        deck_size=season.deck_minimum_size,
        participant_limit=season.participant_limit,
        current_record=f"{wins}-{losses}",
        current_standing=standing_display,
        current_win_rate=_format_win_rate(wins, losses),
        packs_remaining=_packs_remaining(allowance, season_pack_count=season.season_pack_count),
        remaining_packs=allowance.remaining_packs,
        remaining_cards=allowance.remaining_cards,
        season_pack_count=season.season_pack_count,
        opponent=opponent,
        has_bye=has_bye,
        season_progress=progress,
    )


async def _load_finalized_season_contexts(
    db: ProfileDbSession, *, seasons: tuple[Season, ...]
) -> tuple[
    tuple[
        Season,
        tuple[tuple[SeasonParticipant, User], ...],
        tuple[SeasonMatch, ...],
        tuple[SeasonMatchResult, ...],
    ],
    ...,
]:
    """The seasons with a published regular-season schedule, each with what its League Table is
    built from, in the same statements for one season or many. A player's finalized seasons are
    few, so the id lists stay far under PostgreSQL's 32,767 values."""
    if not seasons:
        return ()
    schedule_result = await db.execute(
        select(SeasonSchedule).where(
            SeasonSchedule.season_id.in_([season.id for season in seasons]),
            SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
        )
    )
    # One at most per season (season_schedules_published_uq).
    schedule_ids = {
        schedule.season_id: schedule.id
        for schedule in cast(list[SeasonSchedule], schedule_result.scalars().all())
    }
    if not schedule_ids:
        return ()
    participant_result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(
            SeasonParticipant.season_id.in_(schedule_ids),
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(User.username.asc())
    )
    match_result = await db.execute(
        select(SeasonMatch).where(SeasonMatch.schedule_id.in_(schedule_ids.values()))
    )
    outcome_result = await db.execute(
        select(SeasonMatchResult).where(SeasonMatchResult.schedule_id.in_(schedule_ids.values()))
    )
    participants: dict[uuid.UUID, list[tuple[SeasonParticipant, User]]] = defaultdict(list)
    for participant, user in participant_result.all():
        participants[participant.season_id].append((participant, user))
    matches: dict[uuid.UUID, list[SeasonMatch]] = defaultdict(list)
    for match in cast(list[SeasonMatch], match_result.scalars().all()):
        matches[match.schedule_id].append(match)
    outcomes: dict[uuid.UUID, list[SeasonMatchResult]] = defaultdict(list)
    for outcome in cast(list[SeasonMatchResult], outcome_result.scalars().all()):
        outcomes[outcome.schedule_id].append(outcome)
    return tuple(
        (
            season,
            tuple(participants[season.id]),
            tuple(matches[schedule_ids[season.id]]),
            tuple(outcomes[schedule_ids[season.id]]),
        )
        for season in seasons
        if season.id in schedule_ids
    )


async def _build_league_stats(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> LeagueStatsSummary:
    result = await db.execute(
        select(Season)
        .join(SeasonParticipant, SeasonParticipant.season_id == Season.id)
        .where(
            SeasonParticipant.user_id == user_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
            Season.regular_season_finalized_at.is_not(None),
        )
        .order_by(Season.season_start_date.asc(), Season.created_at.asc())
    )
    seasons = tuple(cast(list[Season], result.scalars().all()))
    # Imported here: the dashboard imports this module. The records the dashboard reads (#461).
    from app.modules.profile.dashboard import _load_match_records

    return _league_stats_for_finalized_seasons(
        user_id=user_id,
        season_contexts=await _load_finalized_season_contexts(db, seasons=seasons),
        records=await _load_match_records(
            db, Season.regular_season_finalized_at.is_not(None), user_id=user_id
        ),
    )


async def _build_playoff_stats(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> PlayoffStatsSummary:
    seed_result = await db.execute(
        select(SeasonPlayoffBracket, SeasonPlayoffSeed)
        .join(SeasonPlayoffSeed, SeasonPlayoffSeed.bracket_id == SeasonPlayoffBracket.id)
        .where(
            SeasonPlayoffSeed.user_id == user_id,
            SeasonPlayoffBracket.finalized_at.is_not(None),
        )
        .order_by(SeasonPlayoffBracket.generated_at.asc())
    )
    rows = tuple(
        cast(list[tuple[SeasonPlayoffBracket, SeasonPlayoffSeed]], seed_result.all())
    )

    appearances = 0
    wins = 0
    losses = 0
    championships = 0
    best_finish: tuple[int, str] | None = None

    for bracket, seed in rows:
        appearances += 1
        if seed.final_place == 1:
            championships += 1
        if seed.final_place is not None and seed.final_label is not None:
            current_best = (seed.final_place, seed.final_label)
            if best_finish is None or current_best < best_finish:
                best_finish = current_best

        match_result = await db.execute(
            select(SeasonPlayoffMatch).where(SeasonPlayoffMatch.bracket_id == bracket.id)
        )
        matches = cast(list[SeasonPlayoffMatch], match_result.scalars().all())
        for match in matches:
            if user_id not in {match.player_one_user_id, match.player_two_user_id}:
                continue
            if match.winner_user_id == user_id:
                wins += 1
            elif match.loser_user_id == user_id:
                losses += 1

    return PlayoffStatsSummary(
        appearances=appearances,
        wins=wins,
        losses=losses,
        win_rate=_format_win_rate(wins, losses),
        championships=championships,
        best_playoff_finish=best_finish[1] if best_finish is not None else None,
    )


async def _build_vault_summary(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> VaultSummary:
    result = await db.execute(
        select(
            func.coalesce(
                func.sum(
                    ProfileVaultEntry.personal_quantity
                    + ProfileVaultEntry.season_floor_quantity
                ),
                0,
            ),
            # Different cards are printings; a printing owned in two finishes counts once (#577).
            func.count(func.distinct(ProfileVaultEntry.card_printing_id)),
        ).where(
            ProfileVaultEntry.user_id == user_id,
            (ProfileVaultEntry.personal_quantity + ProfileVaultEntry.season_floor_quantity) > 0,
        )
    )
    rows = cast(list[tuple[int | None, int]], result.all())
    cards_available, unique_printings = rows[0] if rows else (0, 0)
    total_cards = int(cards_available or 0)
    total_printings = int(unique_printings)
    deck_count = await db.execute(
        # A Collection is a ProfileDeck row too; "Decks Created" counts decks only (#645).
        select(func.count(ProfileDeck.id)).where(
            ProfileDeck.user_id == user_id, ProfileDeck.is_collection.is_(False)
        )
    )
    return VaultSummary(
        cards_available=total_cards,
        unique_printings=total_printings,
        cards_available_display=f"{total_cards} ({total_printings})",
        decks_created=int(deck_count.scalars().first() or 0),
    )


async def _build_profile_view(
    db: ProfileDbSession,
    *,
    user: User,
    settings: Settings,
    actor_global_roles: tuple[GlobalRole, ...] = (),
) -> ProfileView:
    # Imported here: the dashboard reads deck stats, and decks/services imports this module.
    from app.modules.profile.dashboard import build_profile_dashboard

    assigned_titles = await _load_assigned_titles(db, user_id=user.id)
    title_options = tuple(_profile_title_option(title) for title in assigned_titles)
    selected_title = next(
        (option for option in title_options if option.id == user.selected_title_id),
        None,
    )
    avatar_url: str | None = None
    if user.avatar_path and avatars.avatar_file_exists(
        settings=settings,
        avatar_path=user.avatar_path,
    ):
        avatar_url = avatars.avatar_url(user.avatar_path)
    return ProfileView(
        user=user,
        available_titles=title_options,
        selected_title=selected_title,
        avatar_url=avatar_url,
        current_season=await _build_current_season(
            db,
            user_id=user.id,
            actor_global_roles=actor_global_roles,
        ),
        league_stats=await _build_league_stats(db, user_id=user.id),
        playoff_stats=await _build_playoff_stats(db, user_id=user.id),
        vault_summary=await _build_vault_summary(db, user_id=user.id),
        dashboard=await build_profile_dashboard(db, user_id=user.id),
    )


async def get_profile(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    settings: Settings,
    actor_global_roles: tuple[GlobalRole, ...] = (),
) -> ProfileView:
    user = await _load_user(db, user_id=user_id)
    if user is None:
        raise ProfileNotFoundError()
    return await _build_profile_view(
        db,
        user=user,
        settings=settings,
        actor_global_roles=actor_global_roles,
    )


async def get_profile_season(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    season_id: uuid.UUID,
) -> ProfileSeasonDetail:
    """The profile's Season tab: a season the player is an active member of (#707, AID-910)."""
    # Imported here: the dashboard reads deck stats, and decks/services imports this module.
    from app.modules.profile.dashboard import build_profile_season_detail

    detail = await build_profile_season_detail(db, user_id=user_id, season_id=season_id)
    if detail is None:
        raise ProfileSeasonNotFoundError()
    return detail


async def get_profile_season_decks(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> tuple[ProfileDeckRecord, ...]:
    """The profile's Decks tab: the player's own season decks with matches (#707, AID-911)."""
    from app.modules.profile.dashboard import build_profile_season_decks

    return await build_profile_season_decks(db, user_id=user_id)


async def get_profile_vault(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> ProfileVaultResult:
    try:
        return await vault_profile_vault.get_profile_vault(db, user_id=user_id)
    except vault_profile_vault.ProfileVaultServiceError as exc:
        raise _profile_vault_error_to_profile_error(exc) from exc


async def save_profile_vault(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    items: list[ProfileVaultSaveItem],
    vault_version: str | None,
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileVaultResult:
    try:
        return await vault_profile_vault.save_profile_vault(
            db,
            user_id=user_id,
            items=items,
            vault_version=vault_version,
            request_id=request_id,
            now=now,
        )
    except vault_profile_vault.ProfileVaultServiceError as exc:
        raise _profile_vault_error_to_profile_error(exc) from exc


def _profile_vault_error_to_profile_error(
    exc: vault_profile_vault.ProfileVaultServiceError,
) -> ProfileServiceError:
    if isinstance(exc, vault_profile_vault.ProfileVaultNotFoundError):
        return ProfileNotFoundError()
    if isinstance(exc, vault_profile_vault.ProfileVaultValidationError):
        return ProfileValidationError(
            code=exc.code,
            message=exc.message,
            details=exc.details,
        )
    return ProfileServiceError(
        status_code=exc.status_code,
        code=exc.code,
        message=exc.message,
        details=exc.details,
    )


@cache
def _known_timezones() -> frozenset[str]:
    # Reading the zone list scans the tz database, so do it once per process.
    return frozenset(available_timezones())


async def update_profile(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    settings: Settings,
    username: str | None = None,
    selected_title_id: uuid.UUID | None = None,
    update_username: bool = False,
    update_selected_title: bool = False,
    timezone: str | None = None,
    update_timezone: bool = False,
    price_currency: PriceCurrency | None = None,
    request_id: str | None = None,
    actor_global_roles: tuple[GlobalRole, ...] = (),
) -> ProfileView:
    try:
        user = await _load_user(db, user_id=user_id)
        if user is None:
            raise ProfileNotFoundError()

        if update_timezone and timezone is not None and timezone not in _known_timezones():
            raise ProfileValidationError(
                code="timezone_unknown",
                message="That time zone isn't one we know. Pick one from the list.",
            )

        metadata: dict[str, object] = {}
        if update_username:
            assert username is not None
            normalized_username = auth_services.validate_public_username(username)
            canonical_username = auth_services.canonicalize_username(normalized_username)
            result = await db.execute(
                select(User.id).where(
                    func.lower(User.username) == canonical_username,
                    User.id != user.id,
                )
            )
            if result.scalars().first() is not None:
                raise _username_unavailable_error()
            if normalized_username != user.username:
                metadata["username"] = {
                    "before": user.username,
                    "after": normalized_username,
                }
                user.username = normalized_username

        if update_selected_title:
            if selected_title_id is None:
                if user.selected_title_id is not None:
                    metadata["selected_title_id"] = {
                        "before": str(user.selected_title_id),
                        "after": None,
                    }
                user.selected_title_id = None
            else:
                result = await db.execute(
                    select(Title)
                    .join(UserTitle, UserTitle.title_id == Title.id)
                    .where(
                        UserTitle.user_id == user.id,
                        Title.id == selected_title_id,
                    )
                )
                title = cast(Title | None, result.scalars().first())
                if title is None:
                    raise ProfileValidationError(
                        code="title_not_assigned",
                        message="Selected title is not assigned to this user.",
                    )
                if user.selected_title_id != title.id:
                    metadata["selected_title_id"] = {
                        "before": str(user.selected_title_id) if user.selected_title_id else None,
                        "after": str(title.id),
                    }
                user.selected_title_id = title.id

        # None means the request left the currency out.
        if price_currency is not None and price_currency != user.price_currency:
            metadata["price_currency"] = {
                "before": user.price_currency,
                "after": price_currency,
            }
            user.price_currency = price_currency

        timezone_metadata: dict[str, object] | None = None
        if update_timezone and timezone != user.timezone:
            timezone_metadata = {"timezone": {"before": user.timezone, "after": timezone}}
            user.timezone = timezone

        if metadata or timezone_metadata:
            await db.flush()
            if metadata:
                await write_audit_event(
                    db,
                    action="user.profile_update",
                    outcome=AuditOutcome.SUCCEEDED,
                    actor_user_id=user.id,
                    resource_type="user",
                    resource_id=user.id,
                    request_id=request_id,
                    metadata=metadata,
                )
            if timezone_metadata:
                await write_audit_event(
                    db,
                    action="profile.timezone_update",
                    outcome=AuditOutcome.SUCCEEDED,
                    actor_user_id=user.id,
                    resource_type="user",
                    resource_id=user.id,
                    request_id=request_id,
                    metadata=timezone_metadata,
                )
            await db.commit()

        return await _build_profile_view(
            db, user=user, settings=settings, actor_global_roles=actor_global_roles
        )
    except ProfileServiceError:
        await db.rollback()
        raise
    except IntegrityError as exc:
        await db.rollback()
        # A user who took the name after the check above, in a request at the same time, is the
        # same clash as one before it, not a server error (#598).
        if any(name in str(exc.orig) for name in USERNAME_CONSTRAINTS):
            raise _username_unavailable_error() from exc
        raise
    except Exception:
        await db.rollback()
        raise


async def upload_avatar(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    settings: Settings,
    data: bytes,
    declared_content_type: str | None,
    request_id: str | None = None,
    actor_global_roles: tuple[GlobalRole, ...] = (),
) -> ProfileView:
    inspection, normalized_data = await _normalize_avatar_upload_for_request(
        data=data,
        declared_content_type=declared_content_type,
    )
    storage_dir = avatars.ensure_avatar_storage_dir(settings)
    new_avatar_path: Path | None = None

    try:
        # Overlapping picture changes queue here, so each one deletes the file it replaces (#819).
        user = await _load_user(db, user_id=user_id, for_update=True)
        if user is None:
            raise ProfileNotFoundError()

        previous_avatar_path = user.avatar_path
        new_filename = f"{user.id}-{uuid.uuid4().hex}.{inspection.extension}"
        new_avatar_path = storage_dir / new_filename
        new_avatar_path.write_bytes(normalized_data)
        user.avatar_path = new_filename
        await db.flush()
        await write_audit_event(
            db,
            action="user.avatar_upload",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=user.id,
            resource_type="user",
            resource_id=user.id,
            request_id=request_id,
            metadata={
                "avatar_path": new_filename,
                "content_type": inspection.content_type,
                "width": inspection.width,
                "height": inspection.height,
            },
        )
        await db.commit()
        # Committed: the database now points at the new file, so a later failure must not delete it.
        new_avatar_path = None
        avatars.delete_avatar_file(settings=settings, avatar_path=previous_avatar_path)
        return await _build_profile_view(
            db, user=user, settings=settings, actor_global_roles=actor_global_roles
        )
    except ProfileServiceError:
        if new_avatar_path is not None:
            new_avatar_path.unlink(missing_ok=True)
        await db.rollback()
        raise
    except Exception:
        if new_avatar_path is not None:
            new_avatar_path.unlink(missing_ok=True)
        await db.rollback()
        raise


async def remove_avatar(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    settings: Settings,
    request_id: str | None = None,
    actor_global_roles: tuple[GlobalRole, ...] = (),
) -> ProfileView:
    try:
        user = await _load_user(db, user_id=user_id, for_update=True)
        if user is None:
            raise ProfileNotFoundError()
        if user.avatar_path is None:
            raise ProfileAvatarNotFoundError()

        previous_avatar_path = user.avatar_path
        user.avatar_path = None
        await db.flush()
        await write_audit_event(
            db,
            action="user.avatar_remove",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=user.id,
            resource_type="user",
            resource_id=user.id,
            request_id=request_id,
            metadata={"avatar_path": previous_avatar_path},
        )
        await db.commit()
        avatars.delete_avatar_file(settings=settings, avatar_path=previous_avatar_path)
        return await _build_profile_view(
            db, user=user, settings=settings, actor_global_roles=actor_global_roles
        )
    except ProfileServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def get_avatar_file(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    settings: Settings,
) -> tuple[Path, str]:
    user = await _load_user(db, user_id=user_id)
    if user is None or user.avatar_path is None:
        raise ProfileAvatarNotFoundError()

    try:
        return avatars.stored_avatar_file(
            settings=settings,
            avatar_path=user.avatar_path,
        )
    except (FileNotFoundError, ValueError) as exc:
        raise ProfileAvatarNotFoundError() from exc


__all__ = [
    "AvatarInspection",
    "CurrentSeasonSummary",
    "LeagueStatsSummary",
    "PROFILE_AVATAR_MAX_BYTES",
    "PROFILE_AVATAR_MAX_DIMENSION",
    "PROFILE_AVATAR_MIN_DIMENSION",
    "PROFILE_AVATAR_NORMALIZATION_MAX_CONCURRENCY",
    "PROFILE_AVATAR_URL",
    "PlayoffStatsSummary",
    "ProfileAvatarBusyError",
    "ProfileAvatarNotFoundError",
    "ProfileDbSession",
    "ProfileNotFoundError",
    "ProfileOpponentSummary",
    "ProfileSeasonNotFoundError",
    "ProfileServiceError",
    "ProfileTitleOption",
    "ProfileValidationError",
    "ProfileView",
    "ProfileVaultEntryResult",
    "ProfileVaultResult",
    "ProfileVaultSaveItem",
    "ProfileVaultSeasonHold",
    "VaultSummary",
    "get_avatar_file",
    "get_profile",
    "get_profile_season",
    "get_profile_season_decks",
    "get_profile_vault",
    "inspect_avatar_upload",
    "normalize_avatar_upload",
    "remove_avatar",
    "save_profile_vault",
    "update_profile",
    "upload_avatar",
]
