from __future__ import annotations

import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any, Literal, Protocol, cast

from sqlalchemy import delete, select

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole
from app.modules.seasons.lifecycle import _load_season_lifecycle_conflict
from app.modules.seasons.models import (
    NotificationType,
    Season,
    SeasonFinalSnapshot,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffBracketStatus,
    SeasonPlayoffMatch,
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.schedules import (
    ScheduleResultSummary,
    _load_entered_match_ids,
    _load_match_results_by_match_id,
    _load_schedule_players,
    _result_summary_for_match,
)
from app.modules.seasons.shared import (
    ARCHIVE_GRACE_PERIOD,
    MAX_PLAYOFF_PLAYERS,
    _clear_agreement_outside_round,
    _commissioner_with_key,
    _expire_pending_invites,
    _notify_user,
    derive_playoff_end_date,
    format_display_date,
)
from app.modules.seasons.snapshots import capture_final_snapshot
from app.modules.seasons.standings import build_regular_season_standings
from app.modules.users.models import User
from app.modules.vault.services import move_ended_season_cards_to_profile_vaults

SlotName = Literal["player_one", "player_two"]

_ROUND_NAMES = {4: "Semifinal", 8: "Quarterfinal", 16: "First Round"}
# Today's six-player bracket sends the 3-6 winner to seed 1, not the standard 4-5 winner.
_SIX_PLAYER_SEED_POSITIONS = [1, 8, 3, 6, 2, 7, 4, 5]


class PlayoffDbSession(Protocol):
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
class PlayoffBracketResult:
    bracket: SeasonPlayoffBracket
    schedule: SeasonSchedule
    seeds: tuple[SeasonPlayoffSeed, ...]
    matches: tuple[SeasonPlayoffMatch, ...]
    warnings: tuple[str, ...] = ()
    # The schedule matches the bracket links to, for their agreed times.
    season_matches: tuple[SeasonMatch, ...] = ()
    # Each linked schedule match's result status, as the weekly board shows it (#498), and its
    # games won once final (#746).
    result_summaries: dict[uuid.UUID, ScheduleResultSummary] = field(default_factory=dict)
    # Each round's first and last day (#746).
    round_dates: dict[int, tuple[date, date]] = field(default_factory=dict)
    # Whether approval can no longer be reopened; None for anyone who can't reopen it (#748).
    result_activity_started: bool | None = None


@dataclass(frozen=True)
class PlayoffAdvanceResult:
    bracket_match: SeasonPlayoffMatch
    advanced_matches: tuple[SeasonPlayoffMatch, ...]


@dataclass(frozen=True)
class _PlannedMatch:
    match_number: int
    round_number: int
    label: str
    bracket_stage: str
    player_one_seed: int | None = None
    player_two_seed: int | None = None
    winner_to_match: int | None = None
    winner_to_slot: SlotName | None = None
    loser_to_match: int | None = None
    loser_to_slot: SlotName | None = None
    winner_place: int | None = None
    loser_place: int | None = None


class PlayoffServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class PlayoffNotFoundError(PlayoffServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=404, code="playoff_not_found", message="Playoff not found.")


class PlayoffNotPublishedError(PlayoffServiceError):
    """Only for a member of the season: anyone else gets no word that a draft exists (#748)."""

    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="playoff_not_published",
            message="The playoff bracket isn't published yet.",
        )


class PlayoffForbiddenError(PlayoffServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=403,
            code="playoff_permission_denied",
            message="Playoff permission denied.",
        )


class PlayoffSnapshotNotFoundError(PlayoffServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="season_snapshot_not_found",
            message="Regular-season snapshot not found.",
        )


class PlayoffValidationError(PlayoffServiceError, ValueError):
    # No default code or message: each refusal names its own reason (#563).
    def __init__(self, blockers: tuple[str, ...], *, code: str, message: str) -> None:
        self.blockers = blockers
        PlayoffServiceError.__init__(
            self,
            status_code=422,
            code=code,
            message=message,
        )


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


async def _load_season(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    for_update: bool = False,
) -> Season | None:
    statement = select(Season).where(Season.id == season_id)
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(Season | None, result.scalars().first())


async def _load_active_participant(
    db: PlayoffDbSession,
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


async def _require_manager_or_admin(
    db: PlayoffDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> None:
    if _is_admin(actor_global_roles):
        return
    participant = await _load_active_participant(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    )
    if participant is None or participant.role is not SeasonParticipantRole.COMMISSIONER:
        raise PlayoffForbiddenError()


def _refuse_archived_season(season: Season) -> None:
    # Archived seasons are frozen, and their cards are already the players' own Vault copies.
    if season.status is SeasonStatus.ARCHIVED:
        raise PlayoffValidationError(
            ("season_already_archived",),
            code="season_already_archived",
            message="Playoffs can't change once the season is archived.",
        )


async def _load_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    for_update: bool = False,
) -> SeasonPlayoffBracket | None:
    statement = select(SeasonPlayoffBracket).where(SeasonPlayoffBracket.season_id == season_id)
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(SeasonPlayoffBracket | None, result.scalars().first())


async def _load_bracket_by_id(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    playoff_id: uuid.UUID,
    for_update: bool = False,
) -> SeasonPlayoffBracket | None:
    statement = select(SeasonPlayoffBracket).where(
        SeasonPlayoffBracket.id == playoff_id,
        SeasonPlayoffBracket.season_id == season_id,
    )
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(SeasonPlayoffBracket | None, result.scalars().first())


async def _load_schedule(
    db: PlayoffDbSession,
    *,
    schedule_id: uuid.UUID,
    for_update: bool = False,
) -> SeasonSchedule | None:
    statement = select(SeasonSchedule).where(SeasonSchedule.id == schedule_id)
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(SeasonSchedule | None, result.scalars().first())


async def _load_regular_schedule(
    db: PlayoffDbSession,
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


async def _load_regular_matches(
    db: PlayoffDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonMatch, ...]:
    result = await db.execute(select(SeasonMatch).where(SeasonMatch.schedule_id == schedule_id))
    return tuple(cast(list[SeasonMatch], result.scalars().all()))


async def _load_results(
    db: PlayoffDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonMatchResult, ...]:
    result = await db.execute(
        select(SeasonMatchResult).where(SeasonMatchResult.schedule_id == schedule_id)
    )
    return tuple(cast(list[SeasonMatchResult], result.scalars().all()))


async def _load_participant_rows(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
) -> tuple[tuple[SeasonParticipant, User], ...]:
    result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(User.username.asc())
    )
    return tuple(cast(list[tuple[SeasonParticipant, User]], result.all()))


async def _load_bracket_matches(
    db: PlayoffDbSession,
    *,
    bracket_id: uuid.UUID,
) -> tuple[SeasonPlayoffMatch, ...]:
    result = await db.execute(
        select(SeasonPlayoffMatch)
        .where(SeasonPlayoffMatch.bracket_id == bracket_id)
        .order_by(SeasonPlayoffMatch.match_number.asc())
    )
    return tuple(cast(list[SeasonPlayoffMatch], result.scalars().all()))


async def _load_bracket_seeds(
    db: PlayoffDbSession,
    *,
    bracket_id: uuid.UUID,
) -> tuple[SeasonPlayoffSeed, ...]:
    result = await db.execute(
        select(SeasonPlayoffSeed)
        .where(SeasonPlayoffSeed.bracket_id == bracket_id)
        .order_by(SeasonPlayoffSeed.seed_number.asc())
    )
    return tuple(cast(list[SeasonPlayoffSeed], result.scalars().all()))


async def _load_schedule_participants(
    db: PlayoffDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonScheduleParticipant, ...]:
    result = await db.execute(
        select(SeasonScheduleParticipant)
        .where(SeasonScheduleParticipant.schedule_id == schedule_id)
        .order_by(SeasonScheduleParticipant.display_order.asc())
    )
    return tuple(cast(list[SeasonScheduleParticipant], result.scalars().all()))


async def _load_schedule_matches(
    db: PlayoffDbSession,
    *,
    schedule_id: uuid.UUID,
) -> tuple[SeasonMatch, ...]:
    result = await db.execute(select(SeasonMatch).where(SeasonMatch.schedule_id == schedule_id))
    return tuple(cast(list[SeasonMatch], result.scalars().all()))


async def _load_result_summaries(
    db: PlayoffDbSession,
    *,
    bracket: SeasonPlayoffBracket,
    season_matches: tuple[SeasonMatch, ...],
) -> dict[uuid.UUID, ScheduleResultSummary]:
    """The status, and games won once final; never a pending score, note or deck.

    None for a draft bracket."""
    if bracket.status is SeasonPlayoffBracketStatus.DRAFT:
        return {}
    match_ids = {match.id for match in season_matches if not match.is_bye}
    results = await _load_match_results_by_match_id(db, match_ids=match_ids)
    entered = await _load_entered_match_ids(db, match_results=results.values())
    return {
        match_id: _result_summary_for_match(
            match_result=results.get(match_id),
            player_one=None,
            player_two=None,
            entered=match_id in entered,
        )
        for match_id in match_ids
    }


async def _load_playoff_match_by_match_id(
    db: PlayoffDbSession,
    *,
    match_id: uuid.UUID,
) -> SeasonPlayoffMatch | None:
    result = await db.execute(
        select(SeasonPlayoffMatch).where(SeasonPlayoffMatch.match_id == match_id)
    )
    return cast(SeasonPlayoffMatch | None, result.scalars().first())


async def _load_playoff_match(
    db: PlayoffDbSession,
    *,
    playoff_match_id: uuid.UUID,
) -> SeasonPlayoffMatch | None:
    result = await db.execute(
        select(SeasonPlayoffMatch).where(SeasonPlayoffMatch.id == playoff_match_id)
    )
    return cast(SeasonPlayoffMatch | None, result.scalars().first())


async def _load_match_result(
    db: PlayoffDbSession,
    *,
    match_id: uuid.UUID,
) -> SeasonMatchResult | None:
    result = await db.execute(
        select(SeasonMatchResult).where(SeasonMatchResult.match_id == match_id)
    )
    return cast(SeasonMatchResult | None, result.scalars().first())


async def _load_final_snapshot(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
) -> SeasonFinalSnapshot | None:
    result = await db.execute(
        select(SeasonFinalSnapshot).where(SeasonFinalSnapshot.season_id == season_id)
    )
    return cast(SeasonFinalSnapshot | None, result.scalars().first())


def _can_manage(
    participant: SeasonParticipant | None,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...],
) -> bool:
    return _is_admin(actor_global_roles) or _commissioner_with_key(
        participant, actor_permissions, "playoffs.write"
    )


def _result_activity_started(
    *, results: tuple[SeasonMatchResult, ...], season_matches: tuple[SeasonMatch, ...]
) -> bool:
    """Any playoff result or submission so far, one withdrawn or reset since included."""
    return bool(results) or any(
        match.result_activity_started_at is not None for match in season_matches
    )


def _unresolved_regular_match_ids(
    *,
    matches: tuple[SeasonMatch, ...],
    results: tuple[SeasonMatchResult, ...],
) -> tuple[uuid.UUID, ...]:
    resolved = {
        result.match_id
        for result in results
        if result.status
        in {
            SeasonMatchResultStatus.CONFIRMED,
            SeasonMatchResultStatus.FORFEIT,
            SeasonMatchResultStatus.CANCELLED,
        }
    }
    return tuple(
        match.id
        for match in matches
        if not match.is_bye and match.id not in resolved
    )


async def _load_playoff_qualifiers(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    regular_matches: tuple[SeasonMatch, ...],
    regular_results: tuple[SeasonMatchResult, ...],
) -> tuple[tuple[SeasonParticipant, User], ...]:
    participant_rows = await _load_participant_rows(db, season_id=season_id)
    standings = build_regular_season_standings(
        participants=participant_rows,
        matches=regular_matches,
        results=regular_results,
    )
    # Every player in the standings makes the playoffs, seeded by regular-season rank.
    row_by_user = {user.id: (participant, user) for participant, user in participant_rows}
    qualifiers = tuple(row_by_user[row.user.id] for row in standings if row.user.id in row_by_user)
    if len(qualifiers) != len(standings):
        raise PlayoffValidationError(
            ("playoff_seed_resolution_failed",),
            code="playoff_seed_resolution_failed",
            message="The playoff seeds couldn't be worked out from the standings. Try again.",
        )
    return qualifiers


def _round_start_date(season: Season, round_number: int) -> date | None:
    if season.playoff_start_date is None:
        return None
    return season.playoff_start_date + timedelta(days=7 * (round_number - 1))


def _round_dates(
    season: Season, matches: Iterable[SeasonPlayoffMatch]
) -> dict[int, tuple[date, date]]:
    # A playoff round is seven days (#746).
    starts = {
        match.round_number: _round_start_date(season, match.round_number) for match in matches
    }
    return {
        round_number: (start, start + timedelta(days=6))
        for round_number, start in starts.items()
        if start is not None
    }


def _final_label(place: int) -> str:
    if place == 1:
        return "Champion"
    if place == 2:
        return "Runner-up"
    if place == 3:
        return "3rd place"
    if place == 4:
        return "4th place"
    return f"{place}th place"


@dataclass(eq=False)
class _DraftMatch:
    round_number: int
    first_place: int
    label: str
    bracket_stage: str
    sources: tuple[_DraftSource, _DraftSource]
    winner_place: int | None = None
    loser_place: int | None = None


# A slot is filled by a seed number, by the winner or loser of an earlier match, or is a bye.
_DraftSource = int | tuple[_DraftMatch, str] | None


def _seed_positions(slot_count: int) -> list[int]:
    # Standard seeding: seed 1 meets the lowest seed, and seeds 1 and 2 can meet only in the final.
    positions = [1]
    while len(positions) < slot_count:
        size = len(positions) * 2
        positions = [seed for top in positions for seed in (top, size + 1 - top)]
    return positions


def _place_name(place: int) -> str:
    return "3rd" if place == 3 else f"{place}th"


def _draft_placement_bracket(
    slots: list[_DraftSource],
    *,
    first_place: int,
    last_round: int,
    drafts: list[_DraftMatch],
) -> None:
    # The losers of each round play their own bracket for the places below the winners', so every
    # player finishes with a place. An empty slot is a bye, and every bracket ends in the last round.
    round_number = last_round - (len(slots).bit_length() - 1)
    while len(slots) > 1:
        round_number += 1
        is_final = len(slots) == 2
        winners: list[_DraftSource] = []
        losers: list[_DraftSource] = []
        for one, two in zip(slots[::2], slots[1::2], strict=True):
            if one is None or two is None:
                winners.append(two if one is None else one)
                losers.append(None)
                continue
            if is_final:
                label = "Championship" if first_place == 1 else f"{_place_name(first_place)} Place"
            else:
                prefix = "" if first_place == 1 else f"{_place_name(first_place)} Place "
                number = sum(1 for loser in losers if loser is not None) + 1
                label = f"{prefix}{_ROUND_NAMES[len(slots)]} {number}"
            draft = _DraftMatch(
                round_number,
                first_place,
                label,
                "championship" if first_place == 1 else "placement",
                (one, two),
                winner_place=first_place if is_final else None,
                loser_place=first_place + 1 if is_final else None,
            )
            drafts.append(draft)
            winners.append((draft, "winner"))
            losers.append((draft, "loser"))
        if not is_final and any(loser is not None for loser in losers):
            _draft_placement_bracket(
                losers,
                first_place=first_place + sum(1 for winner in winners if winner is not None),
                last_round=last_round,
                drafts=drafts,
            )
        slots = winners


def _planned_matches(size: int) -> tuple[_PlannedMatch, ...]:
    if not 2 <= size <= MAX_PLAYOFF_PLAYERS:
        raise PlayoffValidationError(
            ("unsupported_playoff_size",),
            code="unsupported_playoff_size",
            message=f"Playoffs need 2 to {MAX_PLAYOFF_PLAYERS} players.",
        )
    drafts: list[_DraftMatch] = []
    bracket_size = size - size % 2
    play_in: _DraftMatch | None = None
    if size % 2:
        # The two lowest seeds play first; the winner takes the lowest seed's bracket slot.
        play_in = _DraftMatch(1, size, "Play-in", "play_in", (size - 1, size), loser_place=size)
        drafts.append(play_in)
    positions = (
        _SIX_PLAYER_SEED_POSITIONS
        if bracket_size == 6
        else _seed_positions(1 << (bracket_size - 1).bit_length())
    )
    slots: list[_DraftSource] = [
        None
        if seed > bracket_size
        else (play_in, "winner")
        if play_in is not None and seed == bracket_size
        else seed
        for seed in positions
    ]
    _draft_placement_bracket(
        slots,
        first_place=1,
        last_round=(bracket_size - 1).bit_length() + size % 2,
        drafts=drafts,
    )

    ordered = sorted(drafts, key=lambda draft: (draft.round_number, draft.first_place))
    number_by_draft = {draft: number for number, draft in enumerate(ordered, start=1)}
    slot_names: tuple[SlotName, SlotName] = ("player_one", "player_two")
    destinations: dict[tuple[_DraftMatch, str], tuple[int, SlotName]] = {}
    for draft in ordered:
        for source, slot_name in zip(draft.sources, slot_names, strict=True):
            if isinstance(source, tuple):
                destinations[source] = (number_by_draft[draft], slot_name)

    planned: list[_PlannedMatch] = []
    for draft in ordered:
        one, two = draft.sources
        winner_to = destinations.get((draft, "winner"))
        loser_to = destinations.get((draft, "loser"))
        planned.append(
            _PlannedMatch(
                number_by_draft[draft],
                draft.round_number,
                draft.label,
                draft.bracket_stage,
                one if isinstance(one, int) else None,
                two if isinstance(two, int) else None,
                winner_to[0] if winner_to else None,
                winner_to[1] if winner_to else None,
                loser_to[0] if loser_to else None,
                loser_to[1] if loser_to else None,
                winner_place=draft.winner_place,
                loser_place=draft.loser_place,
            )
        )
    return tuple(planned)


def _apply_planned_seed_slots(
    playoff_match: SeasonPlayoffMatch,
    *,
    planned: _PlannedMatch,
    seed_by_number: dict[int, SeasonPlayoffSeed],
) -> None:
    player_one_seed = (
        seed_by_number.get(planned.player_one_seed)
        if planned.player_one_seed is not None
        else None
    )
    player_two_seed = (
        seed_by_number.get(planned.player_two_seed)
        if planned.player_two_seed is not None
        else None
    )
    playoff_match.player_one_seed_number = planned.player_one_seed
    playoff_match.player_one_participant_id = (
        player_one_seed.season_participant_id if player_one_seed is not None else None
    )
    playoff_match.player_one_user_id = (
        player_one_seed.user_id if player_one_seed is not None else None
    )
    playoff_match.player_two_seed_number = planned.player_two_seed
    playoff_match.player_two_participant_id = (
        player_two_seed.season_participant_id if player_two_seed is not None else None
    )
    playoff_match.player_two_user_id = (
        player_two_seed.user_id if player_two_seed is not None else None
    )


def _sync_season_match_from_playoff_match(
    playoff_match: SeasonPlayoffMatch,
    *,
    season_match_by_id: dict[uuid.UUID, SeasonMatch],
) -> None:
    if playoff_match.match_id is None:
        return
    season_match = season_match_by_id.get(playoff_match.match_id)
    if season_match is None:
        return
    if playoff_match.player_one_user_id is None or playoff_match.player_two_user_id is None:
        return
    # A new pairing never agreed to the old one's time; a side swap keeps it.
    if {playoff_match.player_one_user_id, playoff_match.player_two_user_id} != {
        season_match.player_one_user_id,
        season_match.player_two_user_id,
    }:
        season_match.agreed_match_time_at = None
        season_match.agreed_match_date = None
        season_match.agreed_match_time_set_by_user_id = None
    season_match.player_one_participant_id = playoff_match.player_one_participant_id
    season_match.player_two_participant_id = playoff_match.player_two_participant_id
    season_match.player_one_user_id = playoff_match.player_one_user_id
    season_match.player_two_user_id = playoff_match.player_two_user_id


def _seed_maps(
    seeds: tuple[SeasonPlayoffSeed, ...],
) -> tuple[dict[int, SeasonPlayoffSeed], dict[uuid.UUID, SeasonPlayoffSeed]]:
    by_seed = {seed.seed_number: seed for seed in seeds}
    by_user = {seed.user_id: seed for seed in seeds}
    return by_seed, by_user


def _build_season_match(
    *,
    season_id: uuid.UUID,
    playoff_match: SeasonPlayoffMatch,
) -> SeasonMatch | None:
    if playoff_match.player_one_user_id is None or playoff_match.player_two_user_id is None:
        return None
    # The bracket row carries its round and participant ids from generation and advancement.
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season_id,
        schedule_id=playoff_match.schedule_id,
        round_id=playoff_match.round_id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=playoff_match.player_one_participant_id,
        player_two_participant_id=playoff_match.player_two_participant_id,
        player_one_user_id=playoff_match.player_one_user_id,
        player_two_user_id=playoff_match.player_two_user_id,
    )
    playoff_match.match_id = match.id
    return match


async def _notify_actor(
    db: PlayoffDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    notification_type: NotificationType,
    title: str,
    body: str,
    resource_id: uuid.UUID,
    metadata: dict[str, object],
    players: tuple[SeasonParticipant, ...] = (),
) -> None:
    # A commissioner who also plays hears of it once.
    for user_id in dict.fromkeys((actor_user_id, *(player.user_id for player in players))):
        await _notify_user(
            db,
            user_id=user_id,
            season_id=season.id,
            actor_user_id=actor_user_id,
            notification_type=notification_type,
            title=title,
            body=body,
            resource_type="season_playoff_bracket",
            resource_id=resource_id,
            metadata=metadata,
        )


async def _require_extended_window_free(
    db: PlayoffDbSession,
    *,
    season: Season,
    playoff_end_date: date,
    player_count: int,
) -> None:
    # The same reserved-window rule as publish and settings, on the season row the caller locked.
    if season.season_start_date is None:
        return
    archive_end_date = playoff_end_date + ARCHIVE_GRACE_PERIOD
    conflict = await _load_season_lifecycle_conflict(
        db,
        season_id=season.id,
        lifecycle_window=(season.season_start_date, archive_end_date),
    )
    if conflict is not None:
        raise PlayoffServiceError(
            status_code=409,
            code="season_lifecycle_conflict",
            message=(
                f"Playoffs for {player_count} players run until "
                f"{format_display_date(playoff_end_date)}, and with the archive week through "
                f"{format_display_date(archive_end_date)} that overlaps "
                "another season's dates. Move this season's playoffs or the other season, then "
                "generate the bracket again."
            ),
        )


# The agreed date, its optional time (D-155) and who set them, by round and pairing.
_AgreedTimes = dict[
    tuple[int, frozenset[uuid.UUID | None]],
    tuple[date | None, datetime | None, uuid.UUID | None],
]


async def _load_draft_agreed_times(
    db: PlayoffDbSession,
    *,
    bracket: SeasonPlayoffBracket,
) -> _AgreedTimes:
    # A reopened draft keeps the times players agreed while it was published, keyed by round
    # and pairing so a regenerated bracket can keep them where the same two players still meet.
    round_by_match_id = {
        playoff_match.match_id: playoff_match.round_number
        for playoff_match in await _load_bracket_matches(db, bracket_id=bracket.id)
    }
    return {
        (
            round_by_match_id[match.id],
            frozenset((match.player_one_user_id, match.player_two_user_id)),
        ): (
            match.agreed_match_date,
            match.agreed_match_time_at,
            match.agreed_match_time_set_by_user_id,
        )
        for match in await _load_schedule_matches(db, schedule_id=bracket.schedule_id)
        if match.agreed_match_date is not None and match.id in round_by_match_id
    }


async def _delete_draft_bracket(db: PlayoffDbSession, *, bracket: SeasonPlayoffBracket) -> None:
    # The foreign-key order lifecycle uses for a season's rows; a draft has no results to delete.
    bracket_id, schedule_id = bracket.id, bracket.schedule_id
    await db.execute(delete(SeasonPlayoffMatch).where(SeasonPlayoffMatch.bracket_id == bracket_id))
    await db.execute(delete(SeasonPlayoffSeed).where(SeasonPlayoffSeed.bracket_id == bracket_id))
    await db.execute(delete(SeasonPlayoffBracket).where(SeasonPlayoffBracket.id == bracket_id))
    await db.execute(delete(SeasonMatch).where(SeasonMatch.schedule_id == schedule_id))
    await db.execute(
        delete(SeasonScheduleParticipant).where(
            SeasonScheduleParticipant.schedule_id == schedule_id
        )
    )
    await db.execute(
        delete(SeasonScheduleRound).where(SeasonScheduleRound.schedule_id == schedule_id)
    )
    await db.execute(delete(SeasonSchedule).where(SeasonSchedule.id == schedule_id))
    await db.flush()


async def generate_playoff_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: datetime | None = None,
) -> PlayoffBracketResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise PlayoffNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _refuse_archived_season(season)
        existing_bracket = await _load_bracket(db, season_id=season.id, for_update=True)
        carried_times: _AgreedTimes = {}
        # Only a draft nobody has played yet is replaced.
        if existing_bracket is not None:
            if existing_bracket.status is not SeasonPlayoffBracketStatus.DRAFT:
                raise PlayoffValidationError(
                    ("playoff_bracket_already_exists",),
                    code="playoff_conflict",
                    message="Playoffs are already approved, so the bracket can't be made again.",
                )
            if await _load_results(db, schedule_id=existing_bracket.schedule_id):
                raise PlayoffValidationError(
                    ("playoff_result_activity_started",),
                    code="playoff_result_activity_started",
                    message=(
                        "The bracket can't be generated again once a playoff result is recorded."
                    ),
                )
            carried_times = await _load_draft_agreed_times(db, bracket=existing_bracket)
        regular_schedule = await _load_regular_schedule(db, season_id=season.id)
        if regular_schedule is None:
            raise PlayoffValidationError(
                ("regular_schedule_required",),
                code="regular_schedule_required",
                message="Publish the regular-season schedule before generating playoffs.",
            )
        regular_matches = await _load_regular_matches(db, schedule_id=regular_schedule.id)
        regular_results = await _load_results(db, schedule_id=regular_schedule.id)
        unresolved = _unresolved_regular_match_ids(matches=regular_matches, results=regular_results)
        if unresolved:
            raise PlayoffValidationError(
                ("regular_season_unresolved_matches",),
                code="regular_season_unresolved_matches",
                message=(
                    "Every regular-season match needs a final result before the playoff bracket "
                    "can be generated."
                ),
            )
        selected_rows = await _load_playoff_qualifiers(
            db,
            season_id=season.id,
            regular_matches=regular_matches,
            regular_results=regular_results,
        )
        size = len(selected_rows)
        if size > MAX_PLAYOFF_PLAYERS:
            raise PlayoffValidationError(
                ("unsupported_playoff_size",),
                code="playoff_field_too_large",
                message=f"Playoffs support at most {MAX_PLAYOFF_PLAYERS} players.",
            )
        if size < 2:
            raise PlayoffValidationError(
                ("not_enough_playoff_participants",),
                code="not_enough_playoff_participants",
                message="Playoffs need at least 2 players.",
            )
        planned_matches = _planned_matches(size)
        if season.playoff_start_date is not None:
            needed_end_date = derive_playoff_end_date(
                playoff_start_date=season.playoff_start_date,
                player_count=size,
            )
            # A field bigger than planned pushes the end date out; it never moves earlier.
            if season.playoff_end_date is None or season.playoff_end_date < needed_end_date:
                await _require_extended_window_free(
                    db,
                    season=season,
                    playoff_end_date=needed_end_date,
                    player_count=size,
                )
                season.playoff_end_date = needed_end_date
        if existing_bracket is not None:
            await _delete_draft_bracket(db, bracket=existing_bracket)

        schedule = SeasonSchedule(
            id=uuid.uuid4(),
            season_id=season.id,
            kind=SeasonScheduleKind.PLAYOFF,
            status=SeasonScheduleStatus.DRAFT,
            version=1,
            metadata_json={"source": "playoff_generation", "size": size},
        )
        db.add(schedule)
        # The models declare no relationship(), so the flush cannot order INSERTs by foreign
        # key: each step flushes the rows that later steps reference.
        await db.flush()
        max_round = max(match.round_number for match in planned_matches)
        rounds = tuple(
            SeasonScheduleRound(
                id=uuid.uuid4(),
                schedule_id=schedule.id,
                round_number=round_number,
                label=f"Playoff Round {round_number}",
                round_start_date=_round_start_date(season, round_number),
            )
            for round_number in range(1, max_round + 1)
        )
        round_by_number = {round_record.round_number: round_record for round_record in rounds}
        for round_record in rounds:
            db.add(round_record)

        bracket = SeasonPlayoffBracket(
            id=uuid.uuid4(),
            season_id=season.id,
            schedule_id=schedule.id,
            status=SeasonPlayoffBracketStatus.DRAFT,
            size=size,
            generated_at=timestamp,
            generated_by_user_id=actor_user_id,
            metadata_json={},
        )
        db.add(bracket)
        await db.flush()

        seeds: list[SeasonPlayoffSeed] = []
        for index, (participant, user) in enumerate(selected_rows, start=1):
            db.add(
                SeasonScheduleParticipant(
                    id=uuid.uuid4(),
                    schedule_id=schedule.id,
                    season_participant_id=participant.id,
                    user_id=user.id,
                    display_order=index,
                )
            )
            seed = SeasonPlayoffSeed(
                id=uuid.uuid4(),
                bracket_id=bracket.id,
                seed_number=index,
                season_participant_id=participant.id,
                user_id=user.id,
            )
            seeds.append(seed)
            db.add(seed)

        seed_by_number, _ = _seed_maps(tuple(seeds))
        playoff_matches: list[SeasonPlayoffMatch] = []
        for planned in planned_matches:
            player_one_seed = (
                seed_by_number.get(planned.player_one_seed)
                if planned.player_one_seed is not None
                else None
            )
            player_two_seed = (
                seed_by_number.get(planned.player_two_seed)
                if planned.player_two_seed is not None
                else None
            )
            playoff_match = SeasonPlayoffMatch(
                id=uuid.uuid4(),
                bracket_id=bracket.id,
                schedule_id=schedule.id,
                round_id=round_by_number[planned.round_number].id,
                round_number=planned.round_number,
                match_number=planned.match_number,
                label=planned.label,
                bracket_stage=planned.bracket_stage,
                player_one_seed_number=planned.player_one_seed,
                player_one_participant_id=(
                    player_one_seed.season_participant_id if player_one_seed is not None else None
                ),
                player_one_user_id=player_one_seed.user_id if player_one_seed is not None else None,
                player_two_seed_number=planned.player_two_seed,
                player_two_participant_id=(
                    player_two_seed.season_participant_id if player_two_seed is not None else None
                ),
                player_two_user_id=player_two_seed.user_id if player_two_seed is not None else None,
                winner_place=planned.winner_place,
                loser_place=planned.loser_place,
            )
            playoff_matches.append(playoff_match)

        # Bracket rows reference their season match and each other, so the season matches go
        # first, then the bracket rows, then the links between bracket rows.
        carried_count = 0
        for playoff_match in playoff_matches:
            season_match = _build_season_match(
                season_id=season.id,
                playoff_match=playoff_match,
            )
            if season_match is not None:
                # The same rule as reseeding: only a pairing that still meets keeps its time, and
                # as a moved round: only while its dates hold it (#813).
                carried = carried_times.get(
                    (
                        playoff_match.round_number,
                        frozenset((season_match.player_one_user_id, season_match.player_two_user_id)),
                    )
                )
                if carried is not None:
                    (
                        season_match.agreed_match_date,
                        season_match.agreed_match_time_at,
                        season_match.agreed_match_time_set_by_user_id,
                    ) = carried
                    if not _clear_agreement_outside_round(
                        season_match,
                        first_day=round_by_number[playoff_match.round_number].round_start_date,
                    ):
                        carried_count += 1
                db.add(season_match)
        await db.flush()
        for playoff_match in playoff_matches:
            db.add(playoff_match)
        await db.flush()

        matches_by_number = {match.match_number: match for match in playoff_matches}
        for planned in planned_matches:
            playoff_match = matches_by_number[planned.match_number]
            if planned.winner_to_match is not None:
                playoff_match.winner_to_match_id = matches_by_number[planned.winner_to_match].id
                playoff_match.winner_to_slot = planned.winner_to_slot
            if planned.loser_to_match is not None:
                playoff_match.loser_to_match_id = matches_by_number[planned.loser_to_match].id
                playoff_match.loser_to_slot = planned.loser_to_slot

        await _notify_actor(
            db,
            season=season,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.PLAYOFFS,
            title="Playoff bracket generated",
            body=f"A playoff bracket was generated for {season.name}.",
            resource_id=bracket.id,
            metadata={"status": "draft", "size": size},
        )
        await write_audit_event(
            db,
            action="season.playoff_generate",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_bracket",
            resource_id=bracket.id,
            season_id=season.id,
            request_id=request_id,
            metadata=(
                {"size": size}
                if existing_bracket is None
                else {
                    "size": size,
                    "replaced_draft_bracket_id": str(existing_bracket.id),
                    "carried_agreed_times": carried_count,
                    "cleared_agreed_times": len(carried_times) - carried_count,
                }
            ),
        )
        await db.flush()
        await db.commit()
        return PlayoffBracketResult(
            bracket=bracket,
            schedule=schedule,
            seeds=tuple(seeds),
            matches=tuple(playoff_matches),
            round_dates=_round_dates(season, playoff_matches),
            # Its matches are new.
            result_activity_started=False,
        )
    except Exception:
        await db.rollback()
        raise


async def get_playoff_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...] = (),
) -> PlayoffBracketResult:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise PlayoffNotFoundError()
    participant = (
        None
        if _is_admin(actor_global_roles)
        else await _load_active_participant(db, season_id=season.id, user_id=actor_user_id)
    )
    if participant is None and not _is_admin(actor_global_roles):
        raise PlayoffForbiddenError()
    bracket = await _load_bracket(db, season_id=season.id)
    if bracket is None or bracket.status is SeasonPlayoffBracketStatus.DRAFT:
        raise PlayoffNotFoundError()
    schedule = await _load_schedule(db, schedule_id=bracket.schedule_id)
    if schedule is None:
        raise PlayoffNotFoundError()
    seeds = await _load_bracket_seeds(db, bracket_id=bracket.id)
    matches = await _load_bracket_matches(db, bracket_id=bracket.id)
    season_matches = await _load_schedule_matches(db, schedule_id=schedule.id)
    return PlayoffBracketResult(
        bracket=bracket,
        schedule=schedule,
        seeds=seeds,
        matches=matches,
        season_matches=season_matches,
        result_summaries=await _load_result_summaries(
            db, bracket=bracket, season_matches=season_matches
        ),
        round_dates=_round_dates(season, matches),
        result_activity_started=(
            _result_activity_started(
                results=await _load_results(db, schedule_id=schedule.id),
                season_matches=season_matches,
            )
            if _can_manage(participant, actor_global_roles, actor_permissions)
            else None
        ),
    )


async def get_playoff_bracket_by_id(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    playoff_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...] = (),
) -> PlayoffBracketResult:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise PlayoffNotFoundError()
    participant = (
        None
        if _is_admin(actor_global_roles)
        else await _load_active_participant(db, season_id=season.id, user_id=actor_user_id)
    )
    if participant is None and not _is_admin(actor_global_roles):
        raise PlayoffForbiddenError()
    bracket = await _load_bracket_by_id(db, season_id=season.id, playoff_id=playoff_id)
    if bracket is None:
        raise PlayoffNotFoundError()
    if bracket.status is SeasonPlayoffBracketStatus.DRAFT and not _can_manage(
        participant, actor_global_roles, actor_permissions
    ):
        raise PlayoffNotPublishedError()
    schedule = await _load_schedule(db, schedule_id=bracket.schedule_id)
    if schedule is None:
        raise PlayoffNotFoundError()
    seeds = await _load_bracket_seeds(db, bracket_id=bracket.id)
    matches = await _load_bracket_matches(db, bracket_id=bracket.id)
    season_matches = await _load_schedule_matches(db, schedule_id=schedule.id)
    return PlayoffBracketResult(
        bracket=bracket,
        schedule=schedule,
        seeds=seeds,
        matches=matches,
        season_matches=season_matches,
        result_summaries=await _load_result_summaries(
            db, bracket=bracket, season_matches=season_matches
        ),
        round_dates=_round_dates(season, matches),
        result_activity_started=(
            _result_activity_started(
                results=await _load_results(db, schedule_id=schedule.id),
                season_matches=season_matches,
            )
            if _can_manage(participant, actor_global_roles, actor_permissions)
            else None
        ),
    )


async def get_regular_season_snapshot_for_playoff(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    playoff_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    actor_permissions: tuple[str, ...] = (),
) -> SeasonFinalSnapshot:
    bracket_result = await get_playoff_bracket_by_id(
        db,
        season_id=season_id,
        playoff_id=playoff_id,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
        actor_permissions=actor_permissions,
    )
    if bracket_result.bracket.status is SeasonPlayoffBracketStatus.DRAFT:
        raise PlayoffSnapshotNotFoundError()
    snapshot = await _load_final_snapshot(db, season_id=season_id)
    if snapshot is None:
        raise PlayoffSnapshotNotFoundError()
    return snapshot


async def adjust_draft_playoff_seeds(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    seed_user_ids: tuple[uuid.UUID, ...],
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: datetime | None = None,
) -> PlayoffBracketResult:
    del now
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise PlayoffNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _refuse_archived_season(season)
        bracket = await _load_bracket(db, season_id=season.id, for_update=True)
        if bracket is None:
            raise PlayoffNotFoundError()
        schedule = await _load_schedule(db, schedule_id=bracket.schedule_id, for_update=True)
        if schedule is None:
            raise PlayoffNotFoundError()
        if bracket.status is not SeasonPlayoffBracketStatus.DRAFT:
            raise PlayoffValidationError(
                ("playoff_bracket_not_draft",),
                code="playoff_bracket_not_draft",
                message="The seed order can change only while the playoff bracket is a draft.",
            )
        result_rows = await _load_results(db, schedule_id=schedule.id)
        if result_rows:
            raise PlayoffValidationError(
                ("playoff_result_activity_started",),
                code="playoff_result_activity_started",
                message="The seed order can't change once a playoff result is recorded.",
            )
        if len(seed_user_ids) != bracket.size or len(set(seed_user_ids)) != len(seed_user_ids):
            raise PlayoffValidationError(
                ("playoff_seed_order_invalid",),
                code="playoff_seed_order_invalid",
                message="The seed order must list each playoff player once. Refresh the page.",
            )

        seeds = await _load_bracket_seeds(db, bracket_id=bracket.id)
        seed_by_user = {seed.user_id: seed for seed in seeds}
        if set(seed_user_ids) != set(seed_by_user):
            raise PlayoffValidationError(
                ("playoff_seed_order_invalid",),
                code="playoff_seed_order_invalid",
                message="The seed order must list each playoff player once. Refresh the page.",
            )
        # The (bracket, seed) unique check runs per row, so a reorder first moves every seed
        # above the bracket's range (seed numbers must stay positive).
        for seed in seeds:
            seed.seed_number += bracket.size
        await db.flush()
        for seed_number, user_id in enumerate(seed_user_ids, start=1):
            seed_by_user[user_id].seed_number = seed_number

        seed_by_number, _ = _seed_maps(tuple(seeds))
        planned_by_number = {
            planned.match_number: planned for planned in _planned_matches(bracket.size)
        }
        playoff_matches = await _load_bracket_matches(db, bracket_id=bracket.id)
        for playoff_match in playoff_matches:
            planned = planned_by_number.get(playoff_match.match_number)
            if planned is None:
                raise PlayoffValidationError(
                    ("playoff_bracket_invalid",),
                    code="playoff_bracket_invalid",
                    message="This draft bracket is out of date. Generate the bracket again.",
                )
            _apply_planned_seed_slots(
                playoff_match,
                planned=planned,
                seed_by_number=seed_by_number,
            )

        order_by_user = {user_id: index for index, user_id in enumerate(seed_user_ids, start=1)}
        schedule_participants = await _load_schedule_participants(db, schedule_id=schedule.id)
        for participant in schedule_participants:
            participant.display_order = order_by_user.get(
                participant.user_id,
                participant.display_order,
            )

        season_match_by_id = {
            match.id: match for match in await _load_schedule_matches(db, schedule_id=schedule.id)
        }
        for playoff_match in playoff_matches:
            _sync_season_match_from_playoff_match(
                playoff_match,
                season_match_by_id=season_match_by_id,
            )

        await _notify_actor(
            db,
            season=season,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.PLAYOFFS,
            title="Playoff seeds adjusted",
            body=f"The draft playoff seeds for {season.name} were adjusted.",
            resource_id=bracket.id,
            metadata={"status": "draft", "size": bracket.size},
        )
        await write_audit_event(
            db,
            action="season.playoff_adjust",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_bracket",
            resource_id=bracket.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"seed_user_ids": [str(user_id) for user_id in seed_user_ids]},
        )
        await db.flush()
        await db.commit()
        return PlayoffBracketResult(
            bracket=bracket,
            schedule=schedule,
            seeds=tuple(sorted(seeds, key=lambda seed: seed.seed_number)),
            matches=tuple(sorted(playoff_matches, key=lambda match: match.match_number)),
            season_matches=tuple(season_match_by_id.values()),
            round_dates=_round_dates(season, playoff_matches),
            result_activity_started=_result_activity_started(
                results=result_rows, season_matches=tuple(season_match_by_id.values())
            ),
        )
    except Exception:
        await db.rollback()
        raise


async def publish_playoff_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: datetime | None = None,
    keep_seed_order: bool = False,
) -> PlayoffBracketResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise PlayoffNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _refuse_archived_season(season)
        bracket = await _load_bracket(db, season_id=season.id, for_update=True)
        if bracket is None:
            raise PlayoffNotFoundError()
        schedule = await _load_schedule(db, schedule_id=bracket.schedule_id, for_update=True)
        if schedule is None:
            raise PlayoffNotFoundError()
        if bracket.status is not SeasonPlayoffBracketStatus.DRAFT:
            raise PlayoffValidationError(
                ("playoff_bracket_not_draft",),
                code="playoff_bracket_not_draft",
                message="These playoffs are already approved.",
            )
        result_rows = await _load_results(db, schedule_id=schedule.id)
        if result_rows:
            raise PlayoffValidationError(
                ("playoff_result_activity_started",),
                code="playoff_result_activity_started",
                message="Playoffs can't be approved once a playoff result is recorded.",
            )
        regular_schedule = await _load_regular_schedule(db, season_id=season.id)
        if regular_schedule is None:
            raise PlayoffValidationError(
                ("regular_schedule_required",),
                code="regular_schedule_required",
                message="Publish the regular-season schedule before approving playoffs.",
            )
        regular_matches = await _load_regular_matches(db, schedule_id=regular_schedule.id)
        regular_results = await _load_results(db, schedule_id=regular_schedule.id)
        unresolved = _unresolved_regular_match_ids(matches=regular_matches, results=regular_results)
        if unresolved:
            raise PlayoffValidationError(
                ("regular_season_unresolved_matches",),
                code="regular_season_unresolved_matches",
                message=(
                    "Every regular-season match needs a final result before playoffs can be "
                    "approved."
                ),
            )
        seeds = await _load_bracket_seeds(db, bracket_id=bracket.id)
        qualifiers = await _load_playoff_qualifiers(
            db,
            season_id=season.id,
            regular_matches=regular_matches,
            regular_results=regular_results,
        )
        # A changed field needs a new bracket, whatever the commissioner chooses.
        if {seed.user_id for seed in seeds} != {user.id for _, user in qualifiers}:
            raise PlayoffValidationError(
                ("playoff_seeds_out_of_date",),
                code="playoff_seeds_out_of_date",
                message=(
                    "The players in this draft bracket no longer match the regular-season "
                    "standings. Generate the bracket again, then approve playoffs."
                ),
            )
        # A correction or a hand-made order can leave the same players in another order: the
        # draft's order publishes only when the commissioner chooses to keep it (#594).
        if not keep_seed_order and [seed.user_id for seed in seeds] != [
            user.id for _, user in qualifiers
        ]:
            raise PlayoffValidationError(
                ("playoff_seed_order_differs",),
                code="playoff_seed_order_differs",
                message=(
                    "The seeds differ from the current standings. Regenerate the bracket, or "
                    "publish with these seeds."
                ),
            )
        bracket.status = SeasonPlayoffBracketStatus.PUBLISHED
        bracket.published_at = timestamp
        bracket.published_by_user_id = actor_user_id
        schedule.status = SeasonScheduleStatus.PUBLISHED
        schedule.published_at = timestamp
        schedule.published_by_user_id = actor_user_id
        season.regular_season_finalized_at = timestamp
        season.regular_season_finalized_by_user_id = actor_user_id
        season.status = SeasonStatus.ACTIVE
        await db.flush()
        await capture_final_snapshot(
            db,
            season_id=season.id,
            captured_by_user_id=actor_user_id,
            captured_at=timestamp,
            commit=False,
            # The seed preview shows the bracket's seeds, which the commissioner may have adjusted.
            seed_number_by_user_id={seed.user_id: seed.seed_number for seed in seeds},
        )
        await _notify_actor(
            db,
            season=season,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.PLAYOFFS,
            title="Playoffs approved",
            body=f"The regular season for {season.name} was finalized and the playoff bracket was published.",
            resource_id=bracket.id,
            metadata={"status": "published"},
            players=await _load_schedule_players(db, season=season),
        )
        await write_audit_event(
            db,
            action="season.playoff_publish",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_bracket",
            resource_id=bracket.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"regular_season_finalized_at": timestamp.isoformat()},
        )
        await db.flush()
        await db.commit()
        matches = await _load_bracket_matches(db, bracket_id=bracket.id)
        season_matches = await _load_schedule_matches(db, schedule_id=schedule.id)
        return PlayoffBracketResult(
            bracket=bracket,
            schedule=schedule,
            seeds=seeds,
            matches=matches,
            season_matches=season_matches,
            result_summaries=await _load_result_summaries(
                db, bracket=bracket, season_matches=season_matches
            ),
            round_dates=_round_dates(season, matches),
            result_activity_started=_result_activity_started(
                results=result_rows, season_matches=season_matches
            ),
        )
    except Exception:
        await db.rollback()
        raise


def _set_destination_slot(
    destination: SeasonPlayoffMatch,
    *,
    slot: str | None,
    source: SeasonPlayoffMatch,
    user_id: uuid.UUID,
) -> None:
    participant_id = None
    seed_number = None
    if user_id == source.player_one_user_id:
        participant_id = source.player_one_participant_id
        seed_number = source.player_one_seed_number
    elif user_id == source.player_two_user_id:
        participant_id = source.player_two_participant_id
        seed_number = source.player_two_seed_number
    if slot == "player_one":
        destination.player_one_user_id = user_id
        destination.player_one_participant_id = participant_id
        destination.player_one_seed_number = seed_number
    elif slot == "player_two":
        destination.player_two_user_id = user_id
        destination.player_two_participant_id = participant_id
        destination.player_two_seed_number = seed_number


def _clear_destination_slot(destination: SeasonPlayoffMatch, *, slot: str | None) -> None:
    if slot == "player_one":
        destination.player_one_user_id = None
        destination.player_one_participant_id = None
        destination.player_one_seed_number = None
    elif slot == "player_two":
        destination.player_two_user_id = None
        destination.player_two_participant_id = None
        destination.player_two_seed_number = None


def _playoff_loser_user_id(
    *,
    playoff_match: SeasonPlayoffMatch,
    winner_user_id: uuid.UUID,
) -> uuid.UUID | None:
    if playoff_match.player_one_user_id == winner_user_id:
        return playoff_match.player_two_user_id
    if playoff_match.player_two_user_id == winner_user_id:
        return playoff_match.player_one_user_id
    return None


async def advance_playoff_match_result(
    db: PlayoffDbSession,
    *,
    match_id: uuid.UUID,
    actor_user_id: uuid.UUID | None = None,
    request_id: str | None = None,
    now: datetime | None = None,
    commit: bool = True,
) -> PlayoffAdvanceResult | None:
    del now
    try:
        playoff_match = await _load_playoff_match_by_match_id(db, match_id=match_id)
        if playoff_match is None:
            return None
        bracket_result = await db.execute(
            select(SeasonPlayoffBracket).where(SeasonPlayoffBracket.id == playoff_match.bracket_id)
        )
        bracket = cast(SeasonPlayoffBracket | None, bracket_result.scalars().first())
        if bracket is None:
            raise PlayoffNotFoundError()
        result = await _load_match_result(db, match_id=match_id)
        if result is None or result.status not in {
            SeasonMatchResultStatus.CONFIRMED,
            SeasonMatchResultStatus.FORFEIT,
        }:
            return PlayoffAdvanceResult(bracket_match=playoff_match, advanced_matches=())
        if result.winner_user_id is None:
            return PlayoffAdvanceResult(bracket_match=playoff_match, advanced_matches=())

        winner_user_id = result.winner_user_id
        # A corrected winner must unwind the old one so the bracket and the next match agree.
        if playoff_match.winner_user_id not in (None, winner_user_id):
            await rewind_playoff_match_result(db, match_id=match_id)
        loser_user_id = _playoff_loser_user_id(
            playoff_match=playoff_match,
            winner_user_id=winner_user_id,
        )
        playoff_match.winner_user_id = winner_user_id
        playoff_match.loser_user_id = loser_user_id
        advanced: list[SeasonPlayoffMatch] = []

        for destination_id, slot, user_id in (
            (playoff_match.winner_to_match_id, playoff_match.winner_to_slot, winner_user_id),
            (playoff_match.loser_to_match_id, playoff_match.loser_to_slot, loser_user_id),
        ):
            if destination_id is None or user_id is None:
                continue
            destination = await _load_playoff_match(db, playoff_match_id=destination_id)
            if destination is None:
                continue
            _set_destination_slot(destination, slot=slot, source=playoff_match, user_id=user_id)
            if (
                destination.match_id is None
                and destination.player_one_user_id is not None
                and destination.player_two_user_id is not None
            ):
                created = _build_season_match(
                    season_id=bracket.season_id,
                    playoff_match=destination,
                )
                if created is not None:
                    db.add(created)
            advanced.append(destination)

        await write_audit_event(
            db,
            action="match.playoff_advance",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_match",
            resource_id=playoff_match.id,
            season_id=bracket.season_id,
            request_id=request_id,
            metadata={"match_id": str(match_id)},
        )
        await db.flush()
        if commit:
            await db.commit()
        return PlayoffAdvanceResult(bracket_match=playoff_match, advanced_matches=tuple(advanced))
    except Exception:
        await db.rollback()
        raise


async def _later_match_started(db: PlayoffDbSession, *, result: SeasonMatchResult) -> bool:
    """Its result stands or its current attempt has an entry waiting (#540, D-158)."""
    if result.status is SeasonMatchResultStatus.CANCELLED:
        return False
    # Confirmed, forfeit, or disputed, which always answers a waiting entry.
    if result.status is not SeasonMatchResultStatus.PENDING:
        return True
    submissions = await db.execute(
        select(SeasonResultSubmission).where(SeasonResultSubmission.match_id == result.match_id)
    )
    return any(
        submission.attempt_number == result.attempt_number
        for submission in submissions.scalars().all()
    )


async def later_playoff_match_started(db: PlayoffDbSession, *, match_id: uuid.UUID) -> bool:
    """A match this one's winner or loser moved on to has started, so its winner is fixed."""
    playoff_match = await _load_playoff_match_by_match_id(db, match_id=match_id)
    if playoff_match is None or playoff_match.winner_user_id is None:
        return False
    for destination_id in (playoff_match.winner_to_match_id, playoff_match.loser_to_match_id):
        destination = (
            await _load_playoff_match(db, playoff_match_id=destination_id)
            if destination_id is not None
            else None
        )
        if destination is None or destination.match_id is None:
            continue
        later_result = await _load_match_result(db, match_id=destination.match_id)
        if later_result is not None and await _later_match_started(db, result=later_result):
            return True
    return False


async def rewind_playoff_match_result(
    db: PlayoffDbSession,
    *,
    match_id: uuid.UUID,
) -> None:
    playoff_match = await _load_playoff_match_by_match_id(db, match_id=match_id)
    if playoff_match is None or playoff_match.winner_user_id is None:
        return
    bracket_result = await db.execute(
        select(SeasonPlayoffBracket).where(SeasonPlayoffBracket.id == playoff_match.bracket_id)
    )
    bracket = cast(SeasonPlayoffBracket | None, bracket_result.scalars().first())
    if bracket is None:
        raise PlayoffNotFoundError()
    if bracket.status is SeasonPlayoffBracketStatus.FINALIZED:
        raise PlayoffValidationError(
            ("playoff_bracket_finalized",),
            code="playoff_bracket_finalized",
            message="This playoff result can't change once the season is finalized.",
        )

    destinations: list[tuple[SeasonPlayoffMatch, str | None, SeasonMatchResult | None]] = []
    for destination_id, slot in (
        (playoff_match.winner_to_match_id, playoff_match.winner_to_slot),
        (playoff_match.loser_to_match_id, playoff_match.loser_to_slot),
    ):
        if destination_id is None:
            continue
        destination = await _load_playoff_match(db, playoff_match_id=destination_id)
        if destination is None:
            continue
        later_result = (
            await _load_match_result(db, match_id=destination.match_id)
            if destination.match_id is not None
            else None
        )
        if later_result is not None and await _later_match_started(db, result=later_result):
            raise PlayoffValidationError(
                ("playoff_later_match_started",),
                code="playoff_later_match_started",
                message="This playoff result can't change once a later match has started.",
            )
        destinations.append((destination, slot, later_result))

    for destination, slot, later_result in destinations:
        _clear_destination_slot(destination, slot=slot)
        later_match_id = destination.match_id
        if later_match_id is None:
            continue
        # The bracket row references the match, so it must let go before the match is deleted.
        destination.match_id = None
        await db.flush()
        # A submission is always stored with its result row, so no result row means no rows.
        if later_result is None:
            await db.execute(delete(SeasonMatch).where(SeasonMatch.id == later_match_id))
            continue
        # Its undone entries are history (D-146): it stays off the bracket, cancelled (D-158).
        later_result.status = SeasonMatchResultStatus.CANCELLED
        later_match_rows = await db.execute(
            select(SeasonMatch).where(SeasonMatch.id == later_match_id)
        )
        cast(SeasonMatch, later_match_rows.scalars().first()).status = SeasonMatchStatus.CANCELLED
    playoff_match.winner_user_id = None
    playoff_match.loser_user_id = None


async def finalize_playoff_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: datetime | None = None,
) -> PlayoffBracketResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise PlayoffNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _refuse_archived_season(season)
        bracket = await _load_bracket(db, season_id=season.id, for_update=True)
        if bracket is None:
            raise PlayoffNotFoundError()
        if bracket.status is not SeasonPlayoffBracketStatus.PUBLISHED:
            raise PlayoffValidationError(
                ("playoff_bracket_not_published",),
                code="playoff_bracket_not_published",
                message=(
                    "This season is already finalized."
                    if bracket.status is SeasonPlayoffBracketStatus.FINALIZED
                    else "Approve playoffs before finalizing the season."
                ),
            )
        matches = await _load_bracket_matches(db, bracket_id=bracket.id)
        seeds = await _load_bracket_seeds(db, bracket_id=bracket.id)
        # A play-in places only its loser, so a loser place alone also makes a final match.
        final_matches = [
            match
            for match in matches
            if match.winner_place is not None or match.loser_place is not None
        ]
        if not final_matches or any(match.winner_user_id is None for match in final_matches):
            raise PlayoffValidationError(
                ("playoff_placement_matches_unresolved",),
                code="playoff_placement_matches_unresolved",
                message="Every placement match needs a result before the season is finalized.",
            )

        seeds_by_user = {seed.user_id: seed for seed in seeds}
        for match in final_matches:
            if match.winner_user_id is not None and match.winner_place is not None:
                seed = seeds_by_user.get(match.winner_user_id)
                if seed is not None:
                    seed.final_place = match.winner_place
                    seed.final_label = _final_label(match.winner_place)
            if match.loser_user_id is not None and match.loser_place is not None:
                seed = seeds_by_user.get(match.loser_user_id)
                if seed is not None:
                    seed.final_place = match.loser_place
                    seed.final_label = _final_label(match.loser_place)

        champion = next((seed for seed in seeds if seed.final_place == 1), None)
        if champion is None:
            raise PlayoffValidationError(
                ("playoff_champion_missing",),
                code="playoff_champion_missing",
                message="The final has no winner yet. Enter its result, then finalize the season.",
            )
        bracket.status = SeasonPlayoffBracketStatus.FINALIZED
        bracket.finalized_at = timestamp
        bracket.finalized_by_user_id = actor_user_id
        bracket.champion_user_id = champion.user_id
        season.regular_season_finalized_at = season.regular_season_finalized_at or timestamp
        season.regular_season_finalized_by_user_id = (
            season.regular_season_finalized_by_user_id or actor_user_id
        )
        season.playoffs_finalized_at = timestamp
        season.playoffs_finalized_by_user_id = actor_user_id
        season.status = SeasonStatus.COMPLETED
        audit_metadata: dict[str, object] = {"champion_user_id": str(champion.user_id)}
        # Finalizing ends catch-up as Finish catch-up does, so no ended season stays in it
        # (D-309); this event records it. The invites expire below, joining open or not.
        if season.in_catch_up:
            season.catch_up_finished_at = timestamp
            audit_metadata["catch_up_finished"] = True
        await _expire_pending_invites(db, season_id=season.id)
        await _notify_actor(
            db,
            season=season,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.SEASON_FINALIZED,
            title="Season finalized",
            body=f"The playoffs for {season.name} were finalized.",
            resource_id=bracket.id,
            metadata={"status": "finalized", "champion_user_id": str(champion.user_id)},
            players=await _load_schedule_players(db, season=season),
        )
        await write_audit_event(
            db,
            action="season.playoff_finalize",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_bracket",
            resource_id=bracket.id,
            season_id=season.id,
            request_id=request_id,
            metadata=audit_metadata,
        )
        await db.flush()
        await move_ended_season_cards_to_profile_vaults(
            db, season_id=season.id, timestamp=timestamp
        )
        await db.commit()
        season_matches = await _load_schedule_matches(db, schedule_id=bracket.schedule_id)
        return PlayoffBracketResult(
            bracket=bracket,
            schedule=SeasonSchedule(
                id=bracket.schedule_id,
                season_id=season.id,
                kind=SeasonScheduleKind.PLAYOFF,
                status=SeasonScheduleStatus.PUBLISHED,
                version=1,
            ),
            seeds=seeds,
            matches=matches,
            season_matches=season_matches,
            result_summaries=await _load_result_summaries(
                db, bracket=bracket, season_matches=season_matches
            ),
            round_dates=_round_dates(season, matches),
            result_activity_started=_result_activity_started(
                results=await _load_results(db, schedule_id=bracket.schedule_id),
                season_matches=season_matches,
            ),
        )
    except Exception:
        await db.rollback()
        raise


async def reopen_playoff_bracket(
    db: PlayoffDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    request_id: str | None = None,
    now: datetime | None = None,
) -> PlayoffBracketResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season(db, season_id=season_id, for_update=True)
        if season is None:
            raise PlayoffNotFoundError()
        await _require_manager_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _refuse_archived_season(season)
        bracket = await _load_bracket(db, season_id=season.id, for_update=True)
        if bracket is None:
            raise PlayoffNotFoundError()
        schedule = await _load_schedule(db, schedule_id=bracket.schedule_id, for_update=True)
        if schedule is None:
            raise PlayoffNotFoundError()
        if bracket.status is not SeasonPlayoffBracketStatus.PUBLISHED:
            raise PlayoffValidationError(
                ("playoff_bracket_not_published",),
                code="playoff_bracket_not_published",
                message=(
                    "Playoff approval can't be reopened once the season is finalized."
                    if bracket.status is SeasonPlayoffBracketStatus.FINALIZED
                    else "These playoffs aren't approved yet, so there is nothing to reopen."
                ),
            )
        playoff_matches = await _load_schedule_matches(db, schedule_id=schedule.id)
        result_rows = await _load_results(db, schedule_id=schedule.id)
        if _result_activity_started(results=result_rows, season_matches=playoff_matches):
            raise PlayoffValidationError(
                ("playoff_result_activity_started",),
                code="playoff_result_activity_started",
                message=(
                    "Playoff approval can't be reopened once a playoff result or submission is "
                    "recorded."
                ),
            )
        bracket.status = SeasonPlayoffBracketStatus.DRAFT
        bracket.reopened_at = timestamp
        bracket.reopened_by_user_id = actor_user_id
        bracket.published_at = None
        bracket.published_by_user_id = None
        schedule.status = SeasonScheduleStatus.DRAFT
        schedule.published_at = None
        schedule.published_by_user_id = None
        season.regular_season_finalized_at = None
        season.regular_season_finalized_by_user_id = None
        season.status = SeasonStatus.ACTIVE
        await db.execute(
            delete(SeasonFinalSnapshot).where(SeasonFinalSnapshot.season_id == season.id)
        )
        await _notify_actor(
            db,
            season=season,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.PLAYOFFS,
            title="Playoff approval reopened",
            body=f"The regular-season approval for {season.name} was reopened and the bracket returned to draft review.",
            resource_id=bracket.id,
            metadata={"status": "draft"},
            players=await _load_schedule_players(db, season=season),
        )
        await write_audit_event(
            db,
            action="season.playoff_reopen",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_playoff_bracket",
            resource_id=bracket.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"reopened_at": timestamp.isoformat()},
        )
        await db.flush()
        await db.commit()
        seeds = await _load_bracket_seeds(db, bracket_id=bracket.id)
        matches = await _load_bracket_matches(db, bracket_id=bracket.id)
        return PlayoffBracketResult(
            bracket=bracket,
            schedule=schedule,
            seeds=seeds,
            matches=matches,
            season_matches=playoff_matches,
            round_dates=_round_dates(season, matches),
            # Refused above otherwise.
            result_activity_started=False,
        )
    except Exception:
        await db.rollback()
        raise


__all__ = [
    "PlayoffAdvanceResult",
    "PlayoffBracketResult",
    "PlayoffDbSession",
    "PlayoffForbiddenError",
    "PlayoffNotFoundError",
    "PlayoffServiceError",
    "PlayoffSnapshotNotFoundError",
    "PlayoffValidationError",
    "advance_playoff_match_result",
    "adjust_draft_playoff_seeds",
    "finalize_playoff_bracket",
    "generate_playoff_bracket",
    "get_playoff_bracket",
    "get_playoff_bracket_by_id",
    "get_regular_season_snapshot_for_playoff",
    "later_playoff_match_started",
    "publish_playoff_bracket",
    "reopen_playoff_bracket",
    "rewind_playoff_match_result",
]
