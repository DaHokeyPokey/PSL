from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any, Literal, Protocol, cast

from sqlalchemy import delete, func, select

from app.core.config import Settings
from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth import services as auth_services
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.profile.models import Title, UserTitle
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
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
from app.modules.seasons.results import StandingRow, build_regular_season_standings
from app.modules.users.models import User
from app.modules.vault.models import ProfileVaultEntry

PROFILE_AVATAR_MAX_BYTES = 5 * 1024 * 1024
PROFILE_AVATAR_MIN_DIMENSION = 64
PROFILE_AVATAR_URL = "/api/v1/profile/me/avatar"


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
    opponent: ProfileOpponentSummary | None = None
    message: str | None = None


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


@dataclass(frozen=True)
class ProfileVaultSaveItem:
    card_printing_id: uuid.UUID
    personal_quantity: int


@dataclass(frozen=True)
class ProfileVaultEntryResult:
    entry: ProfileVaultEntry
    card: CardPrinting
    set_record: ScryfallSet

    @property
    def total_quantity(self) -> int:
        return self.entry.personal_quantity + self.entry.season_floor_quantity


@dataclass(frozen=True)
class ProfileVaultResult:
    owner: User
    items: list[ProfileVaultEntryResult]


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


@dataclass(frozen=True)
class AvatarInspection:
    extension: str
    content_type: str
    width: int
    height: int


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


class ProfileAvatarNotFoundError(ProfileServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="profile_avatar_not_found",
            message="Profile avatar not found.",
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


def _avatar_url(user: User) -> str | None:
    return PROFILE_AVATAR_URL if user.avatar_path else None


def _profile_vault_total_quantity(entry: ProfileVaultEntry) -> int:
    return entry.personal_quantity + entry.season_floor_quantity


def _storage_dir(settings: Settings) -> Path:
    return settings.profile_avatar_storage_dir


def _avatar_file_path(*, settings: Settings, avatar_path: str) -> Path:
    storage_dir = _storage_dir(settings).resolve()
    resolved = (storage_dir / avatar_path).resolve()
    resolved.relative_to(storage_dir)
    return resolved


def _ensure_avatar_storage_dir(settings: Settings) -> Path:
    storage_dir = _storage_dir(settings)
    storage_dir.mkdir(parents=True, exist_ok=True)
    return storage_dir


def _delete_avatar_file(*, settings: Settings, avatar_path: str | None) -> None:
    if not avatar_path:
        return
    try:
        path = _avatar_file_path(settings=settings, avatar_path=avatar_path)
    except ValueError:
        return
    path.unlink(missing_ok=True)


def _inspect_png(data: bytes) -> AvatarInspection | None:
    if len(data) < 24 or not data.startswith(b"\x89PNG\r\n\x1a\n"):
        return None
    if data[12:16] != b"IHDR":
        return None
    width = int.from_bytes(data[16:20], "big")
    height = int.from_bytes(data[20:24], "big")
    if b"acTL" in data:
        raise ProfileValidationError(
            code="avatar_animated_not_allowed",
            message="Animated profile images are not allowed.",
        )
    return AvatarInspection(
        extension="png",
        content_type="image/png",
        width=width,
        height=height,
    )


def _inspect_jpeg(data: bytes) -> AvatarInspection | None:
    if len(data) < 4 or data[:2] != b"\xff\xd8":
        return None

    index = 2
    sof_markers = {
        0xC0,
        0xC1,
        0xC2,
        0xC3,
        0xC5,
        0xC6,
        0xC7,
        0xC9,
        0xCA,
        0xCB,
        0xCD,
        0xCE,
        0xCF,
    }

    while index < len(data):
        while index < len(data) and data[index] == 0xFF:
            index += 1
        if index >= len(data):
            break
        marker = data[index]
        index += 1
        if marker in {0xD8, 0xD9} or 0xD0 <= marker <= 0xD7 or marker == 0x01:
            continue
        if index + 2 > len(data):
            break
        segment_length = int.from_bytes(data[index : index + 2], "big")
        if segment_length < 2 or index + segment_length > len(data):
            break
        if marker in sof_markers and segment_length >= 7:
            height = int.from_bytes(data[index + 3 : index + 5], "big")
            width = int.from_bytes(data[index + 5 : index + 7], "big")
            return AvatarInspection(
                extension="jpg",
                content_type="image/jpeg",
                width=width,
                height=height,
            )
        index += segment_length
    return None


def _inspect_webp(data: bytes) -> AvatarInspection | None:
    if len(data) < 30 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return None

    chunk = data[12:16]
    if chunk == b"VP8X":
        flags = data[20]
        if flags & 0x02:
            raise ProfileValidationError(
                code="avatar_animated_not_allowed",
                message="Animated profile images are not allowed.",
            )
        width = 1 + int.from_bytes(data[24:27], "little")
        height = 1 + int.from_bytes(data[27:30], "little")
    elif chunk == b"VP8L":
        if len(data) < 25:
            return None
        b0, b1, b2, b3 = data[21:25]
        width = 1 + (((b1 & 0x3F) << 8) | b0)
        height = 1 + (((b3 & 0x0F) << 10) | (b2 << 2) | ((b1 & 0xC0) >> 6))
    elif chunk == b"VP8 ":
        if len(data) < 30 or data[23:26] != b"\x9d\x01\x2a":
            return None
        width = int.from_bytes(data[26:28], "little") & 0x3FFF
        height = int.from_bytes(data[28:30], "little") & 0x3FFF
    else:
        return None

    return AvatarInspection(
        extension="webp",
        content_type="image/webp",
        width=width,
        height=height,
    )


def inspect_avatar_upload(
    *,
    data: bytes,
    declared_content_type: str | None,
) -> AvatarInspection:
    if not data:
        raise ProfileValidationError(
            code="avatar_invalid_image",
            message="Profile image is required.",
        )
    if len(data) > PROFILE_AVATAR_MAX_BYTES:
        raise ProfileValidationError(
            code="avatar_too_large",
            message="Profile image must be 5 MB or smaller.",
        )

    normalized_content_type = (
        declared_content_type.split(";", 1)[0].strip().casefold()
        if declared_content_type is not None
        else None
    )
    if normalized_content_type in {"image/jpg", "image/jpeg"}:
        normalized_content_type = "image/jpeg"
    if normalized_content_type not in {None, "image/png", "image/jpeg", "image/webp"}:
        raise ProfileValidationError(
            code="avatar_unsupported_type",
            message="Profile image must be png, jpg, jpeg, or webp.",
        )

    inspection = (
        _inspect_png(data)
        or _inspect_jpeg(data)
        or _inspect_webp(data)
    )
    if inspection is None:
        raise ProfileValidationError(
            code="avatar_invalid_image",
            message="Profile image is invalid.",
        )
    if normalized_content_type is not None and inspection.content_type != normalized_content_type:
        raise ProfileValidationError(
            code="avatar_invalid_image",
            message="Profile image content does not match the uploaded type.",
        )
    if (
        inspection.width < PROFILE_AVATAR_MIN_DIMENSION
        or inspection.height < PROFILE_AVATAR_MIN_DIMENSION
    ):
        raise ProfileValidationError(
            code="avatar_too_small",
            message="Profile image is too small.",
        )
    return inspection


async def _load_user(db: ProfileDbSession, *, user_id: uuid.UUID) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id))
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


async def _load_active_season(db: ProfileDbSession) -> Season | None:
    result = await db.execute(
        select(Season)
        .where(Season.status == SeasonStatus.ACTIVE)
        .order_by(Season.season_start_date.asc(), Season.created_at.asc())
    )
    return cast(Season | None, result.scalars().first())


async def _load_profile_vault_card_and_set(
    db: ProfileDbSession,
    *,
    card_printing_id: uuid.UUID,
) -> tuple[CardPrinting, ScryfallSet] | None:
    result = await db.execute(
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(
            CardPrinting.id == card_printing_id,
            CardPrinting.is_allowed_for_beta.is_(True),
            ScryfallSet.is_allowed_for_beta.is_(True),
        )
    )
    rows = cast(list[tuple[CardPrinting, ScryfallSet]], result.all())
    return rows[0] if rows else None


async def _load_profile_vault_results(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> list[ProfileVaultEntryResult]:
    result = await db.execute(
        select(ProfileVaultEntry, CardPrinting, ScryfallSet)
        .join(CardPrinting, ProfileVaultEntry.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(
            ProfileVaultEntry.user_id == user_id,
            (ProfileVaultEntry.personal_quantity + ProfileVaultEntry.season_floor_quantity) > 0,
        )
        .order_by(CardPrinting.search_name.asc(), CardPrinting.collector_number.asc())
    )
    rows = cast(list[tuple[ProfileVaultEntry, CardPrinting, ScryfallSet]], result.all())
    return [
        ProfileVaultEntryResult(entry=entry, card=card, set_record=set_record)
        for entry, card, set_record in rows
    ]


async def _load_upcoming_season_for_user(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> Season | None:
    result = await db.execute(
        select(Season)
        .join(SeasonParticipant, SeasonParticipant.season_id == Season.id)
        .where(
            Season.status == SeasonStatus.SCHEDULED,
            SeasonParticipant.user_id == user_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(Season.season_start_date.asc(), Season.created_at.asc())
    )
    return cast(Season | None, result.scalars().first())


async def _load_regular_schedule(
    db: ProfileDbSession,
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


async def _load_regular_schedule_context(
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
    round_result = await db.execute(
        select(SeasonScheduleRound)
        .where(SeasonScheduleRound.schedule_id == schedule_id)
        .order_by(SeasonScheduleRound.round_number.asc())
    )
    participant_result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(User.username.asc())
    )
    match_result = await db.execute(
        select(SeasonMatch).where(SeasonMatch.schedule_id == schedule_id)
    )
    outcome_result = await db.execute(
        select(SeasonMatchResult).where(SeasonMatchResult.schedule_id == schedule_id)
    )
    return (
        tuple(cast(list[SeasonScheduleRound], round_result.scalars().all())),
        tuple(cast(list[tuple[SeasonParticipant, User]], participant_result.all())),
        tuple(cast(list[SeasonMatch], match_result.scalars().all())),
        tuple(cast(list[SeasonMatchResult], outcome_result.scalars().all())),
    )


def _current_round(
    rounds: tuple[SeasonScheduleRound, ...],
    *,
    now: datetime | None = None,
) -> SeasonScheduleRound | None:
    if not rounds:
        return None
    today = (now or utc_now()).astimezone(UTC).date()
    active = [round_record for round_record in rounds if round_record.round_start_date is not None]
    started_rounds = [
        round_record
        for round_record in active
        if round_record.round_start_date is not None and round_record.round_start_date <= today
    ]
    if started_rounds:
        return max(started_rounds, key=lambda round_record: round_record.round_number)
    return min(rounds, key=lambda round_record: round_record.round_number)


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
        if match.round_id != current_round.id or match.is_bye:
            continue
        if match.player_one_user_id == user_id and match.player_two_user_id is not None:
            opponent = users_by_id.get(match.player_two_user_id)
            if opponent is not None:
                return ProfileOpponentSummary(
                    user_id=opponent.id,
                    username=opponent.username,
                    display_name=opponent.display_name,
                )
        if match.player_two_user_id == user_id and match.player_one_user_id is not None:
            opponent = users_by_id.get(match.player_one_user_id)
            if opponent is not None:
                return ProfileOpponentSummary(
                    user_id=opponent.id,
                    username=opponent.username,
                    display_name=opponent.display_name,
                )
    return None


def _user_streak(
    *,
    user_id: uuid.UUID,
    rounds_by_id: dict[uuid.UUID, SeasonScheduleRound],
    matches: tuple[SeasonMatch, ...],
    results: tuple[SeasonMatchResult, ...],
) -> int:
    match_by_id = {match.id: match for match in matches}
    streak = 0
    best = 0

    def result_sort_key(result: SeasonMatchResult) -> tuple[int, datetime]:
        match = match_by_id.get(result.match_id)
        if match is None:
            return (0, result.created_at)
        round_record = rounds_by_id.get(match.round_id)
        return (
            round_record.round_number if round_record is not None else 0,
            result.created_at,
        )

    ordered_results = sorted(
        (
            result
            for result in results
            if result.status in {SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.FORFEIT}
            and result.winner_user_id is not None
        ),
        key=result_sort_key,
    )

    for result in ordered_results:
        match = match_by_id.get(result.match_id)
        if match is None:
            continue
        if user_id not in {match.player_one_user_id, match.player_two_user_id}:
            continue
        if result.winner_user_id == user_id:
            streak += 1
            best = max(best, streak)
        else:
            streak = 0
    return best


def _league_stats_for_finalized_seasons(
    *,
    user_id: uuid.UUID,
    season_contexts: tuple[
        tuple[
            Season,
            tuple[SeasonScheduleRound, ...],
            tuple[tuple[SeasonParticipant, User], ...],
            tuple[SeasonMatch, ...],
            tuple[SeasonMatchResult, ...],
        ],
        ...,
    ],
) -> LeagueStatsSummary:
    career_wins = 0
    career_losses = 0
    most_wins_in_a_season = 0
    best_rank: tuple[int, int] | None = None
    longest_win_streak = 0

    for season, rounds, participants, matches, results in season_contexts:
        standings = build_regular_season_standings(
            participants=participants,
            matches=matches,
            results=results,
        )
        current_row = next((row for row in standings if row.user.id == user_id), None)
        if current_row is None:
            continue
        career_wins += current_row.match_wins
        career_losses += current_row.match_losses
        most_wins_in_a_season = max(most_wins_in_a_season, current_row.match_wins)
        current_best = (current_row.rank, len(standings))
        if best_rank is None or current_best < best_rank:
            best_rank = current_best
        longest_win_streak = max(
            longest_win_streak,
            _user_streak(
                user_id=user_id,
                rounds_by_id={round_record.id: round_record for round_record in rounds},
                matches=matches,
                results=results,
            ),
        )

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


async def _build_current_season(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    now: datetime | None = None,
) -> CurrentSeasonSummary:
    season = await _load_active_season(db)
    if season is None:
        upcoming = await _load_upcoming_season_for_user(db, user_id=user_id)
        if upcoming is None:
            return CurrentSeasonSummary(state="none", message="No active season")
        return CurrentSeasonSummary(
            state="upcoming",
            season_id=upcoming.id,
            season_name=upcoming.name,
            allowed_set=await _load_selected_set(db, set_id=upcoming.selected_set_id),
            start_date=upcoming.season_start_date,
            deck_size=upcoming.deck_minimum_size,
            participant_limit=upcoming.participant_limit,
        )

    participant = await _load_active_participant(db, season_id=season.id, user_id=user_id)
    if participant is None:
        return CurrentSeasonSummary(state="not_participating", message="Not participating.")

    schedule = await _load_regular_schedule(db, season_id=season.id)
    standings: tuple[StandingRow, ...] = ()
    current_round: SeasonScheduleRound | None = None
    opponent: ProfileOpponentSummary | None = None
    if schedule is not None:
        rounds, participants, matches, results = await _load_regular_schedule_context(
            db,
            schedule_id=schedule.id,
            season_id=season.id,
        )
        standings = build_regular_season_standings(
            participants=participants,
            matches=matches,
            results=results,
        )
        current_round = _current_round(rounds, now=now)
        users_by_id = {user.id: user for _participant, user in participants}
        opponent = _find_opponent(
            user_id=user_id,
            current_round=current_round,
            matches=matches,
            users_by_id=users_by_id,
        )

    current_row = next((row for row in standings if row.user.id == user_id), None)
    wins = current_row.match_wins if current_row is not None else 0
    losses = current_row.match_losses if current_row is not None else 0
    standing_display = (
        f"{_ordinal(current_row.rank)} of {len(standings)}"
        if current_row is not None and standings
        else None
    )

    return CurrentSeasonSummary(
        state="current",
        season_id=season.id,
        season_name=season.name,
        allowed_set=await _load_selected_set(db, set_id=season.selected_set_id),
        start_date=season.season_start_date,
        deck_size=season.deck_minimum_size,
        current_record=f"{wins}-{losses}",
        current_standing=standing_display,
        current_win_rate=_format_win_rate(wins, losses),
        packs_remaining=None,
        opponent=opponent,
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
    season_contexts: list[
        tuple[
            Season,
            tuple[SeasonScheduleRound, ...],
            tuple[tuple[SeasonParticipant, User], ...],
            tuple[SeasonMatch, ...],
            tuple[SeasonMatchResult, ...],
        ]
    ] = []
    for season in seasons:
        schedule = await _load_regular_schedule(db, season_id=season.id)
        if schedule is None:
            continue
        season_contexts.append(
            (
                season,
                *await _load_regular_schedule_context(
                    db,
                    schedule_id=schedule.id,
                    season_id=season.id,
                ),
            )
        )
    return _league_stats_for_finalized_seasons(
        user_id=user_id,
        season_contexts=tuple(season_contexts),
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
            func.count(ProfileVaultEntry.id),
        ).where(
            ProfileVaultEntry.user_id == user_id,
            (ProfileVaultEntry.personal_quantity + ProfileVaultEntry.season_floor_quantity) > 0,
        )
    )
    rows = cast(list[tuple[int | None, int]], result.all())
    cards_available, unique_printings = rows[0] if rows else (0, 0)
    total_cards = int(cards_available or 0)
    total_printings = int(unique_printings)
    return VaultSummary(
        cards_available=total_cards,
        unique_printings=total_printings,
        cards_available_display=f"{total_cards} ({total_printings})",
    )


async def _build_profile_view(
    db: ProfileDbSession,
    *,
    user: User,
    settings: Settings,
) -> ProfileView:
    assigned_titles = await _load_assigned_titles(db, user_id=user.id)
    title_options = tuple(_profile_title_option(title) for title in assigned_titles)
    selected_title = next(
        (option for option in title_options if option.id == user.selected_title_id),
        None,
    )
    avatar_url: str | None = None
    if user.avatar_path:
        try:
            if _avatar_file_path(settings=settings, avatar_path=user.avatar_path).exists():
                avatar_url = _avatar_url(user)
        except ValueError:
            avatar_url = None
    return ProfileView(
        user=user,
        available_titles=title_options,
        selected_title=selected_title,
        avatar_url=avatar_url,
        current_season=await _build_current_season(db, user_id=user.id),
        league_stats=await _build_league_stats(db, user_id=user.id),
        playoff_stats=await _build_playoff_stats(db, user_id=user.id),
        vault_summary=await _build_vault_summary(db, user_id=user.id),
    )


async def get_profile(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    settings: Settings,
) -> ProfileView:
    user = await _load_user(db, user_id=user_id)
    if user is None:
        raise ProfileNotFoundError()
    return await _build_profile_view(db, user=user, settings=settings)


async def get_profile_vault(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
) -> ProfileVaultResult:
    user = await _load_user(db, user_id=user_id)
    if user is None:
        raise ProfileNotFoundError()
    return ProfileVaultResult(
        owner=user,
        items=await _load_profile_vault_results(db, user_id=user.id),
    )


def _validate_profile_vault_quantity(personal_quantity: int) -> None:
    if personal_quantity < 0:
        raise ProfileValidationError(
            code="invalid_quantity",
            message="Quantity must be non-negative.",
        )


async def _write_profile_vault_save_failure_audit(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    request_id: str | None,
    reason: str,
    item_count: int,
) -> None:
    await write_audit_event(
        db,
        action="user.profile_vault_save",
        outcome=AuditOutcome.FAILED,
        actor_user_id=user_id,
        resource_type="user",
        resource_id=user_id,
        request_id=request_id,
        metadata={
            "reason": reason,
            "item_count": item_count,
        },
    )


async def save_profile_vault(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    items: list[ProfileVaultSaveItem],
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileVaultResult:
    timestamp = now or utc_now()
    try:
        user = await _load_user(db, user_id=user_id)
        if user is None:
            raise ProfileNotFoundError()

        seen_card_ids: set[uuid.UUID] = set()
        for item in items:
            _validate_profile_vault_quantity(item.personal_quantity)
            if item.card_printing_id in seen_card_ids:
                raise ProfileValidationError(
                    code="duplicate_profile_vault_card",
                    message="Card printing appears more than once in the profile vault save.",
                )
            seen_card_ids.add(item.card_printing_id)

        existing_results = await _load_profile_vault_results(db, user_id=user.id)
        existing_by_card_id = {result.card.id: result for result in existing_results}
        resolved_by_card_id: dict[uuid.UUID, ProfileVaultEntryResult] = {}
        entries_to_delete: list[ProfileVaultEntry] = []
        change_metadata: list[dict[str, object]] = []

        for item in items:
            existing = existing_by_card_id.get(item.card_printing_id)
            if existing is not None:
                entry = existing.entry
                if entry.personal_quantity != item.personal_quantity:
                    entry.personal_quantity = item.personal_quantity
                    entry.updated_at = timestamp
                    change_metadata.append(
                        {
                            "card_printing_id": str(existing.card.id),
                            "personal_quantity": entry.personal_quantity,
                            "season_floor_quantity": entry.season_floor_quantity,
                            "total_quantity": _profile_vault_total_quantity(entry),
                        }
                    )
                if _profile_vault_total_quantity(entry) > 0:
                    resolved_by_card_id[item.card_printing_id] = existing
                else:
                    entries_to_delete.append(entry)
                continue

            if item.personal_quantity == 0:
                continue

            card_pair = await _load_profile_vault_card_and_set(
                db,
                card_printing_id=item.card_printing_id,
            )
            if card_pair is None:
                raise ProfileValidationError(
                    code="card_printing_not_available",
                    message="Card printing is not available.",
                )
            card, set_record = card_pair
            entry = ProfileVaultEntry(
                id=uuid.uuid4(),
                user_id=user.id,
                card_printing_id=card.id,
                personal_quantity=item.personal_quantity,
                season_floor_quantity=0,
                created_at=timestamp,
                updated_at=timestamp,
            )
            db.add(entry)
            resolved_by_card_id[card.id] = ProfileVaultEntryResult(
                entry=entry,
                card=card,
                set_record=set_record,
            )
            change_metadata.append(
                {
                    "card_printing_id": str(card.id),
                    "personal_quantity": entry.personal_quantity,
                    "season_floor_quantity": entry.season_floor_quantity,
                    "total_quantity": _profile_vault_total_quantity(entry),
                }
            )

        for card_id, existing in existing_by_card_id.items():
            if card_id in seen_card_ids:
                continue
            entry = existing.entry
            if entry.personal_quantity != 0:
                entry.personal_quantity = 0
                entry.updated_at = timestamp
                change_metadata.append(
                    {
                        "card_printing_id": str(existing.card.id),
                        "personal_quantity": entry.personal_quantity,
                        "season_floor_quantity": entry.season_floor_quantity,
                        "total_quantity": _profile_vault_total_quantity(entry),
                    }
                )
            if _profile_vault_total_quantity(entry) > 0:
                resolved_by_card_id[card_id] = existing
            else:
                entries_to_delete.append(entry)

        if change_metadata:
            for entry in entries_to_delete:
                await db.execute(delete(ProfileVaultEntry).where(ProfileVaultEntry.id == entry.id))
            await db.flush()
            await write_audit_event(
                db,
                action="user.profile_vault_save",
                outcome=AuditOutcome.SUCCEEDED,
                actor_user_id=user.id,
                resource_type="user",
                resource_id=user.id,
                request_id=request_id,
                metadata={
                    "items": change_metadata,
                    "item_count": len(change_metadata),
                },
            )
            await db.commit()

        return ProfileVaultResult(
            owner=user,
            items=sorted(
                resolved_by_card_id.values(),
                key=lambda result: (result.card.search_name, result.card.collector_number),
            ),
        )
    except ProfileServiceError as exc:
        await db.rollback()
        await _write_profile_vault_save_failure_audit(
            db,
            user_id=user_id,
            request_id=request_id,
            reason=exc.code,
            item_count=len(items),
        )
        await db.commit()
        raise
    except Exception:
        await db.rollback()
        raise


async def update_profile(
    db: ProfileDbSession,
    *,
    user_id: uuid.UUID,
    settings: Settings,
    username: str | None = None,
    selected_title_id: uuid.UUID | None = None,
    update_username: bool = False,
    update_selected_title: bool = False,
    request_id: str | None = None,
) -> ProfileView:
    try:
        user = await _load_user(db, user_id=user_id)
        if user is None:
            raise ProfileNotFoundError()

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
                raise ProfileValidationError(
                    code="username_unavailable",
                    message="Username is not available.",
                )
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

        if metadata:
            await db.flush()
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
            await db.commit()

        return await _build_profile_view(db, user=user, settings=settings)
    except ProfileServiceError:
        await db.rollback()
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
) -> ProfileView:
    inspection = inspect_avatar_upload(data=data, declared_content_type=declared_content_type)
    storage_dir = _ensure_avatar_storage_dir(settings)
    new_avatar_path: Path | None = None

    try:
        user = await _load_user(db, user_id=user_id)
        if user is None:
            raise ProfileNotFoundError()

        previous_avatar_path = user.avatar_path
        new_filename = f"{user.id}-{uuid.uuid4().hex}.{inspection.extension}"
        new_avatar_path = storage_dir / new_filename
        new_avatar_path.write_bytes(data)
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
        _delete_avatar_file(settings=settings, avatar_path=previous_avatar_path)
        return await _build_profile_view(db, user=user, settings=settings)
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
) -> ProfileView:
    try:
        user = await _load_user(db, user_id=user_id)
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
        _delete_avatar_file(settings=settings, avatar_path=previous_avatar_path)
        return await _build_profile_view(db, user=user, settings=settings)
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
        path = _avatar_file_path(settings=settings, avatar_path=user.avatar_path)
    except ValueError as exc:
        raise ProfileAvatarNotFoundError() from exc
    if not path.exists():
        raise ProfileAvatarNotFoundError()

    content_type = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
    }.get(path.suffix.casefold())
    if content_type is None:
        raise ProfileAvatarNotFoundError()
    return path, content_type


__all__ = [
    "AvatarInspection",
    "CurrentSeasonSummary",
    "LeagueStatsSummary",
    "PROFILE_AVATAR_MAX_BYTES",
    "PROFILE_AVATAR_MIN_DIMENSION",
    "PROFILE_AVATAR_URL",
    "PlayoffStatsSummary",
    "ProfileAvatarNotFoundError",
    "ProfileDbSession",
    "ProfileNotFoundError",
    "ProfileOpponentSummary",
    "ProfileServiceError",
    "ProfileTitleOption",
    "ProfileValidationError",
    "ProfileView",
    "ProfileVaultEntryResult",
    "ProfileVaultResult",
    "ProfileVaultSaveItem",
    "VaultSummary",
    "get_avatar_file",
    "get_profile",
    "get_profile_vault",
    "inspect_avatar_upload",
    "remove_avatar",
    "save_profile_vault",
    "update_profile",
    "upload_avatar",
]
