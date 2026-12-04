from __future__ import annotations

import uuid
from collections import Counter, defaultdict
from collections.abc import Collection
from dataclasses import dataclass, replace
from datetime import date, datetime, time, timedelta
from typing import Any, Literal, Protocol, cast
from zoneinfo import ZoneInfo

from sqlalchemy import Select, delete, func, or_, select, text

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.cards.services import load_included_basic_lands
from app.modules.decks.models import SeasonDeck, SeasonDeckCard
from app.modules.decks.profile_decks import _is_basic_land
from app.modules.seasons.models import (
    Season,
    SeasonAdditionalSet,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.shared import (
    BUSINESS_TIMEZONE,
    ENDED_SEASON_STATUSES,
    PACK_SIZE,
    _business_today,
    _catch_up_current_week,
    _weekly_add_current_week,
    season_pool_row_conditions,
    season_set_ids,
)
from app.modules.users.models import User
from app.modules.vault.models import (
    ProfileVaultEntry,
    SeasonCardPoolEntry,
    SeasonCardPoolWeeklyIntakeEntry,
)
from app.modules.vault.profile_vault import _lock_profile_vault_entries


class CardPoolDbSession(Protocol):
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
class CardPoolEntryResult:
    entry: SeasonCardPoolEntry
    card: CardPrinting
    set_record: ScryfallSet
    included_basic_land: bool = False


@dataclass(frozen=True)
class CardPoolPage:
    season: Season
    owner: User
    results: list[CardPoolEntryResult]
    limit: int
    offset: int
    has_more: bool


@dataclass(frozen=True)
class CardPoolBreakdownRow:
    user_id: uuid.UUID
    common: int
    uncommon: int
    rare: int
    mythic: int
    total: int
    packs_earned: int
    season_pack_count: int


@dataclass(frozen=True)
class WeeklyIntakeResult:
    intake_entry: SeasonCardPoolWeeklyIntakeEntry
    pool_entry: SeasonCardPoolEntry
    card: CardPrinting
    set_record: ScryfallSet


@dataclass(frozen=True)
class WeeklyIntakeOpenWeek:
    """A stored week the player can save a Weekly Add to now."""

    week_number: int
    # When the week closes; None while only catch-up keeps it open.
    closes_at: datetime | None
    eligible: bool
    submitted_cards: int


@dataclass(frozen=True)
class WeeklyIntakeAllowance:
    week_number: int
    allowance_cards: int
    submitted_cards: int
    remaining_cards: int
    season_card_cap: int
    season_submitted_cards: int
    season_remaining_cards: int
    eligible: bool
    # The nominal bye pack before the season cap: one pack in a regular-season bye week, else
    # 0. The cap can leave allowance_cards below it, so it is not a guaranteed part of it.
    bye_cards: int
    # Internal, not in the API: the season card limit cut this bye week's allowance short.
    season_limited: bool = False
    # The player's open weeks; only the allowance and submission reads fill them in.
    open_weeks: tuple[WeeklyIntakeOpenWeek, ...] = ()


@dataclass(frozen=True)
class _PlayerRounds:
    """A player's regular-season rounds: their byes (not cancelled), their matches (cancelled
    ones too), and which of those matches have a final result or were cancelled."""

    byes: frozenset[int] = frozenset()
    results: frozenset[int] = frozenset()
    matches: frozenset[int] = frozenset()
    cancelled: frozenset[int] = frozenset()

    def passes_over(self, round_number: int) -> bool:
        """A bye, or a round before the player's last one with no match for them, which counts
        like a bye (AID-329): the weeks around it open and close together."""
        last_round = max(self.byes | self.matches, default=0)
        return round_number in self.byes or (
            0 < round_number <= last_round and round_number not in self.matches
        )


@dataclass(frozen=True)
class WeeklySubmissionItem:
    card: CardPrinting
    set_record: ScryfallSet
    finish: CardFinish
    quantity: int


@dataclass(frozen=True)
class SeasonDeckChange:
    """Copies of one card a pool save moved to another printing or took out of a season deck."""

    deck_id: uuid.UUID
    deck_name: str
    kind: Literal["replaced", "removed"]
    card_name: str
    from_card_printing_id: uuid.UUID
    to_card_printing_id: uuid.UUID | None
    count: int


@dataclass(frozen=True)
class WeeklySubmission:
    week_number: int
    items: list[WeeklySubmissionItem]
    allowance: WeeklyIntakeAllowance
    # Only a save fills it in (#335).
    deck_changes: tuple[SeasonDeckChange, ...] = ()


_PACK_SIZE = PACK_SIZE
# Held until commit or rollback, one key per season and owner. Pool writes take it after the
# Season and before any Vault, pool or deck row; season deck writes take it before any lock.
# So it cannot wait in a cycle with the row locks other paths take.
_OWNER_INTAKE_LOCK = text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_key, 0))")


class CardPoolServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class CardPoolNotFoundError(CardPoolServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="card_pool_not_found",
            message="Card pool not found.",
        )


class CardPoolForbiddenError(CardPoolServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=403,
            code="season_vault_permission_denied",
            message="Season vault permission denied.",
        )


class CardPoolPlayerEditNotAllowedError(CardPoolServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=403,
            code="card_pool_player_edit_not_allowed",
            message="Your season pool changes only through the Weekly Add.",
        )


class CardPoolValidationError(CardPoolServiceError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(status_code=422, code=code, message=message)


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


async def _load_season(
    db: CardPoolDbSession, *, season_id: uuid.UUID, for_share: bool = False
) -> Season | None:
    statement = select(Season).where(Season.id == season_id)
    if for_share:
        # Intake writers lock the Season first, as cancel, finalize and archive do (FOR
        # UPDATE), so none of them holds pool or Vault rows while waiting for it (#277).
        # FOR SHARE still lets two intake writes run together.
        statement = statement.with_for_update(read=True)
    result = await db.execute(statement)
    return cast(Season | None, result.scalars().first())


async def _load_active_membership(
    db: CardPoolDbSession,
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


async def _load_user(db: CardPoolDbSession, *, user_id: uuid.UUID) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id))
    return cast(User | None, result.scalars().first())


async def _load_profile_vault_entry(
    db: CardPoolDbSession,
    *,
    owner_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
) -> ProfileVaultEntry | None:
    # Locked, so a concurrent personal save cannot change the row between this read and the sync.
    result = await db.execute(
        select(ProfileVaultEntry)
        .where(
            ProfileVaultEntry.user_id == owner_user_id,
            ProfileVaultEntry.card_printing_id == card_printing_id,
        )
        .with_for_update()
    )
    return cast(ProfileVaultEntry | None, result.scalars().first())


async def _load_card_and_set(
    db: CardPoolDbSession,
    *,
    card_printing_id: uuid.UUID,
) -> tuple[CardPrinting, ScryfallSet] | None:
    # Unfiltered, so saved picks of a card taken out of play still show (D-104);
    # pool writes refuse adding it in _validate_card_for_season.
    result = await db.execute(
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(CardPrinting.id == card_printing_id)
    )
    rows = cast(list[tuple[CardPrinting, ScryfallSet]], result.all())
    return rows[0] if rows else None


async def _load_pool_entry(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
) -> SeasonCardPoolEntry | None:
    result = await db.execute(
        select(SeasonCardPoolEntry).where(
            SeasonCardPoolEntry.season_id == season_id,
            SeasonCardPoolEntry.user_id == owner_user_id,
            SeasonCardPoolEntry.card_printing_id == card_printing_id,
            SeasonCardPoolEntry.finish == finish,
        )
    )
    return cast(SeasonCardPoolEntry | None, result.scalars().first())


async def _load_total_season_floor_quantity(
    db: CardPoolDbSession,
    *,
    owner_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
) -> int:
    result = await db.execute(
        select(func.coalesce(func.sum(SeasonCardPoolEntry.quantity), 0))
        .join(Season, Season.id == SeasonCardPoolEntry.season_id)
        .where(
            SeasonCardPoolEntry.user_id == owner_user_id,
            SeasonCardPoolEntry.card_printing_id == card_printing_id,
            # Only running seasons lock copies; an ended season's copies are the player's own.
            Season.status.not_in(ENDED_SEASON_STATUSES),
        )
    )
    quantity = result.scalars().first()
    return int(quantity or 0)


async def _load_weekly_player_intake_total(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    week_number: int,
) -> int:
    result = await db.execute(
        select(func.coalesce(func.sum(SeasonCardPoolWeeklyIntakeEntry.quantity_delta), 0)).where(
            SeasonCardPoolWeeklyIntakeEntry.season_id == season_id,
            SeasonCardPoolWeeklyIntakeEntry.user_id == owner_user_id,
            SeasonCardPoolWeeklyIntakeEntry.week_number == week_number,
            SeasonCardPoolWeeklyIntakeEntry.entry_type == "player_add",
        )
    )
    quantity = result.scalars().first()
    return int(quantity or 0)


async def _load_weekly_submission_quantities(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    week_number: int,
) -> dict[tuple[uuid.UUID, CardFinish], int]:
    quantity_sum = func.sum(SeasonCardPoolWeeklyIntakeEntry.quantity_delta)
    result = await db.execute(
        select(
            SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
            SeasonCardPoolWeeklyIntakeEntry.finish,
            func.coalesce(quantity_sum, 0),
        )
        .where(
            SeasonCardPoolWeeklyIntakeEntry.season_id == season_id,
            SeasonCardPoolWeeklyIntakeEntry.user_id == owner_user_id,
            SeasonCardPoolWeeklyIntakeEntry.week_number == week_number,
            SeasonCardPoolWeeklyIntakeEntry.entry_type == "player_add",
        )
        .group_by(
            SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
            SeasonCardPoolWeeklyIntakeEntry.finish,
        )
        .having(quantity_sum > 0)
    )
    return {
        (cast(uuid.UUID, card_printing_id), cast(CardFinish, finish)): int(quantity or 0)
        for card_printing_id, finish, quantity in result.all()
    }


async def _load_owner_season_pool_total(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
) -> int:
    result = await db.execute(
        select(func.coalesce(func.sum(SeasonCardPoolEntry.quantity), 0))
        .join(CardPrinting, SeasonCardPoolEntry.card_printing_id == CardPrinting.id)
        .where(
            *season_pool_row_conditions(season_id),
            SeasonCardPoolEntry.user_id == owner_user_id,
        )
    )
    quantity = result.scalars().first()
    return int(quantity or 0)


def _validate_quantity(quantity: int) -> None:
    if quantity < 0:
        raise CardPoolValidationError(
            code="invalid_quantity",
            message="Quantity must be non-negative.",
        )


def _validate_week_number(week_number: int) -> None:
    if week_number < 1:
        raise CardPoolValidationError(
            code="invalid_week_number",
            message="Week number must be at least 1.",
        )


def _validate_quantity_delta(quantity_delta: int) -> None:
    if quantity_delta == 0:
        raise CardPoolValidationError(
            code="invalid_quantity_delta",
            message="Quantity delta must be nonzero.",
        )


async def _require_member_or_admin(
    db: CardPoolDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> SeasonParticipant | None:
    actor_participant = await _load_active_membership(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    )
    if actor_participant is None and not _is_admin(actor_global_roles):
        raise CardPoolNotFoundError()
    return actor_participant


def _week_end_date(*, season: Season, week_number: int) -> date:
    if season.season_start_date is None:
        raise CardPoolValidationError(
            code="season_week_schedule_unavailable",
            message="Season week schedule is unavailable.",
        )
    return season.season_start_date + timedelta(days=week_number * 7)


def _week_closes_on(*, season: Season, rounds: _PlayerRounds, week_number: int) -> date:
    """The day stored week N closes: when round N ends, or when the player's next match round
    ends while round N is one of their byes or a round without their match (#451, AID-329).
    Those rounds keep the week before them open too."""
    close_round = week_number
    while rounds.passes_over(close_round):
        close_round += 1
    return _week_end_date(season=season, week_number=close_round)


def _week_opened(*, season: Season, rounds: _PlayerRounds, week_number: int, today: date) -> bool:
    """Pre-Week 1 (stored week 1) opens on the start date; Week N (stored week N + 1) once the
    player's round N result is final. A bye week opens with the week before it."""
    if season.season_start_date is None or today < season.season_start_date:
        return False
    round_number = week_number - 1
    if round_number not in rounds.byes:
        # A cancelled match or an empty round gives no packs, so its own week never opens.
        return round_number == 0 or round_number in rounds.results
    # Back over byes and empty rounds to the last match: a cancelled one is over too (AID-329).
    while rounds.passes_over(round_number):
        round_number -= 1
    return round_number == 0 or round_number in rounds.results | rounds.cancelled


def _ensure_player_weekly_intake_window_open(
    *,
    season: Season,
    rounds: _PlayerRounds,
    week_number: int,
    timestamp: datetime,
) -> None:
    today = _business_today(timestamp)
    # Catch-up keeps every week from 1 to the current one open, so past weeks can be entered.
    if season.in_catch_up and week_number <= _catch_up_current_week(season, today):
        return
    if today >= _week_closes_on(season=season, rounds=rounds, week_number=week_number):
        raise CardPoolValidationError(
            code="weekly_intake_window_closed",
            message="Weekly intake edits are closed for this week.",
        )
    if not _week_opened(season=season, rounds=rounds, week_number=week_number, today=today):
        raise CardPoolValidationError(
            code="weekly_intake_not_open",
            message="This week's Weekly Add is not open yet.",
        )


async def _load_player_rounds(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
) -> _PlayerRounds:
    result = await db.execute(
        select(
            SeasonScheduleRound.round_number,
            SeasonMatch.is_bye,
            SeasonMatch.status,
            SeasonMatchResult.status,
        )
        .join(SeasonScheduleRound, SeasonMatch.round_id == SeasonScheduleRound.id)
        .join(SeasonSchedule, SeasonScheduleRound.schedule_id == SeasonSchedule.id)
        .outerjoin(SeasonMatchResult, SeasonMatchResult.match_id == SeasonMatch.id)
        .where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
            SeasonMatch.schedule_id == SeasonSchedule.id,
            or_(
                SeasonMatch.bye_user_id == owner_user_id,
                SeasonMatch.player_one_user_id == owner_user_id,
                SeasonMatch.player_two_user_id == owner_user_id,
            ),
        )
    )
    rows = result.all()
    final = (SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.FORFEIT)
    cancelled = SeasonMatchStatus.CANCELLED
    return _PlayerRounds(
        # A cancelled bye gives no pack, so its round counts as one without a match.
        byes=frozenset(
            number for number, is_bye, status, _ in rows if is_bye and status != cancelled
        ),
        results=frozenset(number for number, _, _, result_status in rows if result_status in final),
        matches=frozenset(number for number, is_bye, _, _ in rows if not is_bye),
        cancelled=frozenset(
            number for number, is_bye, status, _ in rows if not is_bye and status == cancelled
        ),
    )


async def weekly_adds_opened_by_result(
    db: CardPoolDbSession,
    *,
    season: Season,
    match: SeasonMatch,
    timestamp: datetime,
) -> dict[uuid.UUID, tuple[int, ...]]:
    """The stored weeks a regular-season match's final result opens for each player (#451):
    its own week and every bye week right after it, past rounds without their match
    (AID-329), while they are still open."""
    players = {match.player_one_user_id, match.player_two_user_id} - {None}
    if season.season_start_date is None or not players:
        return {}
    result = await db.execute(
        select(
            SeasonScheduleRound.round_number,
            SeasonMatch.id,
            SeasonMatch.bye_user_id,
            SeasonMatch.player_one_user_id,
            SeasonMatch.player_two_user_id,
            SeasonMatch.status,
        )
        .join(SeasonScheduleRound, SeasonMatch.round_id == SeasonScheduleRound.id)
        .where(
            SeasonMatch.schedule_id == match.schedule_id,
            or_(
                SeasonMatch.bye_user_id.in_(players),
                SeasonMatch.player_one_user_id.in_(players),
                SeasonMatch.player_two_user_id.in_(players),
            ),
        )
    )
    rows = result.all()
    round_number = next((row[0] for row in rows if row[1] == match.id), None)
    if round_number is None:
        return {}
    today = _business_today(timestamp)
    opened: dict[uuid.UUID, tuple[int, ...]] = {}
    for user_id in players:
        rounds = _PlayerRounds(
            byes=frozenset(
                number
                for number, _, bye_user_id, _, _, status in rows
                if bye_user_id == user_id and status != SeasonMatchStatus.CANCELLED
            ),
            matches=frozenset(
                number for number, _, _, one, two, _ in rows if user_id in (one, two)
            ),
        )
        weeks = [round_number + 1]
        following = round_number + 1
        while rounds.passes_over(following):
            if following in rounds.byes:
                weeks.append(following + 1)
            following += 1
        # The bye weeks close with the result's week.
        if today < _week_closes_on(season=season, rounds=rounds, week_number=weeks[0]):
            opened[cast(uuid.UUID, user_id)] = tuple(weeks)
    return opened


def _result_packs(winner_user_id: uuid.UUID | None, owner_user_id: uuid.UUID) -> int:
    """A final result's packs: one for the winner, two for the loser."""
    return 1 if winner_user_id == owner_user_id else 2


def _final_regular_results(
    season_id: uuid.UUID,
) -> Select[tuple[uuid.UUID | None, uuid.UUID | None, uuid.UUID | None, int]]:
    """The final (confirmed or forfeit) results of the published regular season, each with its
    winner, players and round: the results that earn packs."""
    return (
        select(
            SeasonMatchResult.winner_user_id,
            SeasonMatch.player_one_user_id,
            SeasonMatch.player_two_user_id,
            SeasonScheduleRound.round_number,
        )
        .join(SeasonMatch, SeasonMatchResult.match_id == SeasonMatch.id)
        .join(SeasonScheduleRound, SeasonMatch.round_id == SeasonScheduleRound.id)
        .join(SeasonSchedule, SeasonScheduleRound.schedule_id == SeasonSchedule.id)
        .where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
            SeasonMatchResult.schedule_id == SeasonSchedule.id,
            SeasonMatch.schedule_id == SeasonSchedule.id,
            SeasonMatchResult.season_id == season_id,
            SeasonMatchResult.status.in_(
                (SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.FORFEIT)
            ),
        )
    )


def _regular_byes(season_id: uuid.UUID) -> Select[tuple[uuid.UUID | None, int]]:
    """The published regular season's byes that are not cancelled, each with its player and
    round: the byes that earn a pack. A playoff bye earns none."""
    return (
        select(SeasonMatch.bye_user_id, SeasonScheduleRound.round_number)
        .join(SeasonScheduleRound, SeasonMatch.round_id == SeasonScheduleRound.id)
        .join(SeasonSchedule, SeasonScheduleRound.schedule_id == SeasonSchedule.id)
        .where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
            SeasonMatch.schedule_id == SeasonSchedule.id,
            SeasonMatch.is_bye.is_(True),
            SeasonMatch.status != SeasonMatchStatus.CANCELLED,
        )
    )


async def load_packs_earned(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_ids: Collection[uuid.UUID],
    through_round: int | None = None,
) -> dict[uuid.UUID, int]:
    """Each player's packs earned through a round (every round without one): the initial packs,
    a final result's packs and a pack per bye, as the Weekly Add allows them, up to the season's
    packs (#499)."""
    earned = dict.fromkeys(owner_user_ids, season.initial_pack_count)
    results = _final_regular_results(season.id).where(
        or_(
            SeasonMatch.player_one_user_id.in_(owner_user_ids),
            SeasonMatch.player_two_user_id.in_(owner_user_ids),
        )
    )
    byes = _regular_byes(season.id).where(SeasonMatch.bye_user_id.in_(owner_user_ids))
    if through_round is not None:
        results = results.where(SeasonScheduleRound.round_number <= through_round)
        byes = byes.where(SeasonScheduleRound.round_number <= through_round)
    for winner_user_id, *players, _round_number in (await db.execute(results)).all():
        for player in players:
            if player in earned:
                earned[player] += _result_packs(winner_user_id, player)
    for bye_user_id, _round_number in (await db.execute(byes)).all():
        if bye_user_id in earned:
            earned[bye_user_id] += 1
    return {owner: min(packs, season.season_pack_count) for owner, packs in earned.items()}


async def _load_post_match_allowance_cards(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    week_number: int,
) -> int:
    if week_number == 1:
        return 0
    result = await db.execute(
        _final_regular_results(season_id).where(
            SeasonScheduleRound.round_number == week_number - 1,
            or_(
                SeasonMatch.player_one_user_id == owner_user_id,
                SeasonMatch.player_two_user_id == owner_user_id,
            ),
        )
    )
    rows = result.all()
    if not rows:
        return 0
    return _result_packs(rows[0][0], owner_user_id) * _PACK_SIZE


async def _has_regular_season_bye(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    round_number: int,
) -> bool:
    result = await db.execute(
        _regular_byes(season_id)
        .where(
            SeasonScheduleRound.round_number == round_number,
            SeasonMatch.bye_user_id == owner_user_id,
        )
        .limit(1)
    )
    return result.scalars().first() is not None


@dataclass(frozen=True)
class SeasonCardAllowance:
    """A player's season card cap: the Weekly Add's season line and the profile's Packs
    Remaining both read it here (#461)."""

    card_cap: int
    submitted_cards: int
    remaining_cards: int

    @property
    def remaining_packs(self) -> int:
        return self.remaining_cards // _PACK_SIZE


async def load_season_card_allowance(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_id: uuid.UUID,
    submitted_cards: int | None = None,
) -> SeasonCardAllowance:
    """submitted_cards: the owner's season pool total, when the caller has it already."""
    if submitted_cards is None:
        submitted_cards = await _load_owner_season_pool_total(
            db,
            season_id=season.id,
            owner_user_id=owner_user_id,
        )
    card_cap = season.season_pack_count * _PACK_SIZE
    return SeasonCardAllowance(
        card_cap=card_cap,
        submitted_cards=submitted_cards,
        remaining_cards=max(card_cap - submitted_cards, 0),
    )


async def _weekly_intake_allowance_for_owner(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_id: uuid.UUID,
    week_number: int,
    season_submitted_cards: int | None = None,
) -> WeeklyIntakeAllowance:
    """season_submitted_cards: the owner's season pool total, when the caller has it already."""
    if week_number == 1:
        allowance_cards = season.initial_pack_count * _PACK_SIZE
    else:
        allowance_cards = await _load_post_match_allowance_cards(
            db,
            season_id=season.id,
            owner_user_id=owner_user_id,
            week_number=week_number,
        )
    submitted_cards = await _load_weekly_player_intake_total(
        db,
        season_id=season.id,
        owner_user_id=owner_user_id,
        week_number=week_number,
    )
    season_allowance = await load_season_card_allowance(
        db,
        season=season,
        owner_user_id=owner_user_id,
        submitted_cards=season_submitted_cards,
    )
    season_submitted_cards = season_allowance.submitted_cards
    season_card_cap = season_allowance.card_cap
    season_limited = False
    bye_cards = 0
    # A round N bye is its own Week N, stored week N + 1 (#451); its week opens with the one
    # before it, which _ensure_player_weekly_intake_window_open checks.
    if week_number > 1 and await _has_regular_season_bye(
        db,
        season_id=season.id,
        owner_user_id=owner_user_id,
        round_number=week_number - 1,
    ):
        # A bye week's whole allowance stops at the season cards left. This week's own adds
        # are left out so they do not shrink it.
        season_cards_before_this_week = season_submitted_cards - submitted_cards
        season_cards_left = max(season_card_cap - season_cards_before_this_week, 0)
        season_limited = season_cards_left < allowance_cards + _PACK_SIZE
        allowance_cards = min(allowance_cards + _PACK_SIZE, season_cards_left)
        bye_cards = _PACK_SIZE
    remaining_cards = max(allowance_cards - submitted_cards, 0)
    season_remaining_cards = season_allowance.remaining_cards
    return WeeklyIntakeAllowance(
        week_number=week_number,
        allowance_cards=allowance_cards,
        submitted_cards=submitted_cards,
        remaining_cards=remaining_cards,
        season_card_cap=season_card_cap,
        season_submitted_cards=season_submitted_cards,
        season_remaining_cards=season_remaining_cards,
        eligible=min(remaining_cards, season_remaining_cards) > 0,
        bye_cards=bye_cards,
        season_limited=season_limited,
    )


async def _with_open_weeks(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_id: uuid.UUID,
    allowance: WeeklyIntakeAllowance,
    timestamp: datetime,
) -> WeeklyIntakeAllowance:
    """The allowance with every week open for the player now, oldest first (#451)."""
    if season.season_start_date is None:
        return allowance
    rounds = await _load_player_rounds(db, season_id=season.id, owner_user_id=owner_user_id)
    today = _business_today(timestamp)
    catch_up_week = _catch_up_current_week(season, today) if season.in_catch_up else 0
    # No week opens past the one after the player's last final result or bye.
    last_week = max(catch_up_week, max(rounds.byes | rounds.results, default=0) + 1)
    open_weeks: list[WeeklyIntakeOpenWeek] = []
    for week_number in range(1, last_week + 1):
        closes_on = _week_closes_on(season=season, rounds=rounds, week_number=week_number)
        closes_at: datetime | None
        if today < closes_on and _week_opened(
            season=season, rounds=rounds, week_number=week_number, today=today
        ):
            closes_at = datetime.combine(closes_on, time(), tzinfo=ZoneInfo(BUSINESS_TIMEZONE))
        elif week_number <= catch_up_week:
            closes_at = None
        else:
            continue
        week = (
            allowance
            if week_number == allowance.week_number
            else await _weekly_intake_allowance_for_owner(
                db,
                season=season,
                owner_user_id=owner_user_id,
                week_number=week_number,
                season_submitted_cards=allowance.season_submitted_cards,
            )
        )
        open_weeks.append(
            WeeklyIntakeOpenWeek(
                week_number=week_number,
                closes_at=closes_at,
                eligible=week.eligible,
                submitted_cards=week.submitted_cards,
            )
        )
    return replace(allowance, open_weeks=tuple(open_weeks))


def _validate_allowance_for_delta(
    *,
    allowance: WeeklyIntakeAllowance,
    quantity_delta: int,
) -> None:
    if quantity_delta <= 0:
        return
    over_allowance = allowance.submitted_cards + quantity_delta > allowance.allowance_cards
    # A bye week the season limit cut short reports that limit instead.
    if over_allowance and not allowance.season_limited:
        raise CardPoolValidationError(
            code="weekly_intake_allowance_exceeded",
            message="Weekly intake allowance exceeded.",
        )
    if (
        over_allowance
        or allowance.season_submitted_cards + quantity_delta > allowance.season_card_cap
    ):
        raise CardPoolValidationError(
            code="season_card_limit_exceeded",
            message="Season card limit exceeded.",
        )


async def _load_allowed_season_set_ids(
    db: CardPoolDbSession,
    *,
    season: Season,
) -> set[uuid.UUID]:
    result = await db.execute(
        select(SeasonAdditionalSet.set_id).where(SeasonAdditionalSet.season_id == season.id)
    )
    return {season.selected_set_id, *result.scalars().all()} - {None}


def _ensure_card_in_play(card: CardPrinting, set_record: ScryfallSet) -> None:
    if not card.is_allowed_for_beta or not set_record.is_allowed_for_beta:
        raise CardPoolValidationError(
            code="card_printing_not_available",
            message="Card printing is not available.",
        )


def _validate_card_for_season(
    *,
    allowed_set_ids: set[uuid.UUID],
    card: CardPrinting,
    set_record: ScryfallSet,
    finish: CardFinish,
    adding: bool,
) -> None:
    in_season = card.set_id in allowed_set_ids and set_record.id in allowed_set_ids
    # A card taken out of play keeps the copies held in the season: they can go down or
    # change finish, never up (D-119).
    if adding or not in_season:
        _ensure_card_in_play(card, set_record)
    if not in_season:
        raise CardPoolValidationError(
            code="card_not_in_selected_set",
            message="Card printing is not in an allowed season set.",
        )
    if finish.value not in card.finishes:
        raise CardPoolValidationError(
            code="finish_not_available",
            message="Finish is not available for this card printing.",
        )


async def _load_card_for_season(
    db: CardPoolDbSession,
    *,
    season: Season,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
    adding: bool,
) -> tuple[CardPrinting, ScryfallSet]:
    card_pair = await _load_card_and_set(db, card_printing_id=card_printing_id)
    if card_pair is None:
        raise CardPoolValidationError(
            code="card_printing_not_available",
            message="Card printing is not available.",
        )
    card, set_record = card_pair
    allowed_set_ids: set[uuid.UUID] = {
        set_id for set_id in (season.selected_set_id,) if set_id is not None
    }
    if card.set_id not in allowed_set_ids:
        allowed_set_ids = await _load_allowed_season_set_ids(db, season=season)
    _validate_card_for_season(
        allowed_set_ids=allowed_set_ids,
        card=card,
        set_record=set_record,
        finish=finish,
        adding=adding,
    )
    return card, set_record


async def _load_open_weekly_add_picks(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
    timestamp: datetime,
) -> int:
    """The owner's picks of this card and finish in Weekly Adds that are still open."""
    if season.season_start_date is None:
        # No Weekly Add opens without a start date (see _week_end_date).
        return 0
    # Week N stays open until its end date, as _ensure_player_weekly_intake_window_open checks;
    # catch-up keeps every week from 1 open.
    first_open_week = (
        1
        if season.in_catch_up
        else (_business_today(timestamp) - season.season_start_date).days // 7 + 1
    )
    # Byes and empty rounds right before the current round keep the weeks before them open
    # too (#451, AID-329).
    rounds = await _load_player_rounds(db, season_id=season.id, owner_user_id=owner_user_id)
    while rounds.passes_over(first_open_week - 1):
        first_open_week -= 1
    # Net each week on its own, as its saved picks are: one week's removal frees none of another's picks.
    quantity_sum = func.sum(SeasonCardPoolWeeklyIntakeEntry.quantity_delta)
    result = await db.execute(
        select(quantity_sum)
        .where(
            SeasonCardPoolWeeklyIntakeEntry.season_id == season.id,
            SeasonCardPoolWeeklyIntakeEntry.user_id == owner_user_id,
            SeasonCardPoolWeeklyIntakeEntry.card_printing_id == card_printing_id,
            SeasonCardPoolWeeklyIntakeEntry.finish == finish,
            SeasonCardPoolWeeklyIntakeEntry.entry_type == "player_add",
            SeasonCardPoolWeeklyIntakeEntry.week_number >= first_open_week,
        )
        .group_by(SeasonCardPoolWeeklyIntakeEntry.week_number)
        .having(quantity_sum > 0)
    )
    return sum(int(quantity) for quantity in result.scalars().all())


async def _sync_profile_vault_floor(
    db: CardPoolDbSession,
    *,
    owner_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    timestamp: datetime,
) -> dict[str, int | str]:
    """Set the profile vault floor to the season pool total; return the audit metadata."""
    # The row lock first, then the sum in a new statement: under READ COMMITTED the sum then
    # sees whatever the writer we waited for committed, such as another season ending (#277).
    profile_entry = await _load_profile_vault_entry(
        db,
        owner_user_id=owner_user_id,
        card_printing_id=card_printing_id,
    )
    season_floor_quantity = await _load_total_season_floor_quantity(
        db,
        owner_user_id=owner_user_id,
        card_printing_id=card_printing_id,
    )
    profile_sync_action = "noop"
    profile_personal_quantity = 0
    profile_total_quantity = 0
    if season_floor_quantity <= 0:
        if profile_entry is not None:
            if profile_entry.personal_quantity > 0:
                profile_entry.season_floor_quantity = 0
                profile_entry.updated_at = timestamp
                profile_sync_action = "updated"
                profile_personal_quantity = profile_entry.personal_quantity
                profile_total_quantity = profile_entry.personal_quantity
            else:
                # Only while it still holds no personal copies.
                await db.execute(
                    delete(ProfileVaultEntry).where(
                        ProfileVaultEntry.id == profile_entry.id,
                        ProfileVaultEntry.personal_quantity == 0,
                    )
                )
                profile_sync_action = "deleted"
    elif profile_entry is None:
        db.add(
            ProfileVaultEntry(
                id=uuid.uuid4(),
                user_id=owner_user_id,
                card_printing_id=card_printing_id,
                personal_quantity=0,
                season_floor_quantity=season_floor_quantity,
                created_at=timestamp,
                updated_at=timestamp,
            )
        )
        profile_sync_action = "created"
        profile_total_quantity = season_floor_quantity
    else:
        profile_entry.season_floor_quantity = season_floor_quantity
        profile_entry.updated_at = timestamp
        profile_sync_action = "updated"
        profile_personal_quantity = profile_entry.personal_quantity
        profile_total_quantity = profile_entry.personal_quantity + season_floor_quantity
    return {
        "season_floor_quantity": season_floor_quantity,
        "profile_sync_action": profile_sync_action,
        "profile_personal_quantity": profile_personal_quantity,
        "profile_total_quantity": profile_total_quantity,
    }


async def move_ended_season_cards_to_profile_vaults(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    timestamp: datetime,
) -> None:
    """Make an ended season's pool copies its players' own Vault copies.

    Call it once, in the transaction that ends the season, after its ended status is flushed,
    so the floor sync no longer counts it. Every card keeps its Vault total; the season's pool
    rows stay as they are for its history.
    """
    season_cards = (
        await db.execute(
            select(
                SeasonCardPoolEntry.user_id,
                SeasonCardPoolEntry.card_printing_id,
                func.sum(SeasonCardPoolEntry.quantity),
            )
            .where(SeasonCardPoolEntry.season_id == season_id)
            .group_by(SeasonCardPoolEntry.user_id, SeasonCardPoolEntry.card_printing_id)
            .having(func.sum(SeasonCardPoolEntry.quantity) > 0)
        )
    ).all()
    if not season_cards:
        return
    # These players' rows for these cards: a superset of the held keys, in two short lists.
    await _lock_profile_vault_entries(
        db,
        ProfileVaultEntry.user_id.in_({user_id for user_id, _, _ in season_cards}),
        ProfileVaultEntry.card_printing_id.in_({card_id for _, card_id, _ in season_cards}),
    )
    # shortcut: ~3 queries per (player, card); switch to set-based SQL like migration 0032 if finalize/archive gets slow.
    for owner_user_id, card_printing_id, quantity in season_cards:
        entry = await _load_profile_vault_entry(
            db,
            owner_user_id=owner_user_id,
            card_printing_id=card_printing_id,
        )
        if entry is None:
            db.add(
                ProfileVaultEntry(
                    id=uuid.uuid4(),
                    user_id=owner_user_id,
                    card_printing_id=card_printing_id,
                    personal_quantity=int(quantity),
                    season_floor_quantity=0,
                    created_at=timestamp,
                    updated_at=timestamp,
                )
            )
        else:
            entry.personal_quantity += int(quantity)
        await _sync_profile_vault_floor(
            db,
            owner_user_id=owner_user_id,
            card_printing_id=card_printing_id,
            timestamp=timestamp,
        )


async def update_card_pool_entry(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    owner_user_id: uuid.UUID | None = None,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
    quantity: int,
    request_id: str | None = None,
    now: datetime | None = None,
) -> CardPoolEntryResult:
    timestamp = now or utc_now()
    effective_owner_user_id = owner_user_id or actor_user_id
    try:
        _validate_quantity(quantity)
        season = await _load_season(db, season_id=season_id, for_share=True)
        if season is None:
            raise CardPoolNotFoundError()
        actor_membership = await _require_member_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        if effective_owner_user_id == actor_user_id:
            owner_membership = actor_membership
        else:
            owner_membership = await _load_active_membership(
                db,
                season_id=season.id,
                user_id=effective_owner_user_id,
            )
            if owner_membership is None:
                raise CardPoolNotFoundError()
            if not _is_admin(actor_global_roles):
                if (
                    actor_membership is None
                    or actor_membership.role is not SeasonParticipantRole.COMMISSIONER
                ):
                    raise CardPoolForbiddenError()
                if owner_membership.role is SeasonParticipantRole.COMMISSIONER:
                    raise CardPoolForbiddenError()
        if owner_membership is None:
            raise CardPoolNotFoundError()
        if effective_owner_user_id == actor_user_id:
            # Every role, admins too, changes their own pool only through the Weekly Add (#329).
            raise CardPoolPlayerEditNotAllowedError()

        # Whether this adds copies is known once the pool row is read, below.
        card, set_record = await _load_card_for_season(
            db, season=season, card_printing_id=card_printing_id, finish=finish, adding=False
        )

        # Waits for a multi-card weekly submission, which locks Vault rows before pool rows.
        await _lock_owner_intake(db, season_id=season.id, owner_user_id=effective_owner_user_id)
        entry = await _load_pool_entry(
            db,
            season_id=season.id,
            owner_user_id=effective_owner_user_id,
            card_printing_id=card.id,
            finish=finish,
        )
        previous_quantity = 0 if entry is None else entry.quantity
        if quantity > previous_quantity:
            _ensure_card_in_play(card, set_record)
        if entry is None:
            entry = SeasonCardPoolEntry(
                id=uuid.uuid4(),
                season_id=season.id,
                user_id=effective_owner_user_id,
                card_printing_id=card.id,
                finish=finish,
                quantity=quantity,
                created_at=timestamp,
                updated_at=timestamp,
            )
            db.add(entry)
        else:
            entry.quantity = quantity
            entry.updated_at = timestamp
        await db.flush()
        await _delete_pool_entry_at_zero(db, entry)
        profile_sync = await _sync_profile_vault_floor(
            db,
            owner_user_id=effective_owner_user_id,
            card_printing_id=card.id,
            timestamp=timestamp,
        )

        await write_audit_event(
            db,
            action="card_pool.update_quantity",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_card_pool_entry",
            resource_id=entry.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "owner_user_id": str(effective_owner_user_id),
                "card_printing_id": str(card.id),
                "finish": finish.value,
                "quantity": quantity,
                "elevated_edit": effective_owner_user_id != actor_user_id,
                **profile_sync,
            },
        )
        await _fit_owner_season_decks_to_pool(
            db,
            season=season,
            owner_user_id=effective_owner_user_id,
            actor_user_id=actor_user_id,
            added_card_printing_ids={card.id} if quantity > previous_quantity else set(),
            request_id=request_id,
            timestamp=timestamp,
        )
        await db.commit()
        return CardPoolEntryResult(entry=entry, card=card, set_record=set_record)
    except CardPoolPlayerEditNotAllowedError as exc:
        await db.rollback()
        await write_audit_event(
            db,
            action="card_pool.update_quantity",
            outcome=AuditOutcome.FAILED,
            actor_user_id=actor_user_id,
            resource_type="user",
            resource_id=effective_owner_user_id,
            season_id=season_id,
            request_id=request_id,
            metadata={
                "reason": exc.code,
                "owner_user_id": str(effective_owner_user_id),
                "card_printing_id": str(card_printing_id),
                "finish": finish.value,
                "quantity": quantity,
            },
        )
        await db.commit()
        raise
    except Exception:
        await db.rollback()
        raise


async def change_card_pool_finish(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    from_finish: CardFinish,
    to_finish: CardFinish,
    quantity: int,
    request_id: str | None = None,
    now: datetime | None = None,
) -> tuple[CardPoolEntryResult, CardPoolEntryResult]:
    """Move copies of one printing in the caller's own pool to another finish (#334).

    The printing and the pool total stay the same, so the allowance, the profile Vault floor
    (per printing) and deck ownership (per printing) do not change, and season decks need no
    fitting. Returns the from-finish and to-finish rows; a row left at 0 copies is deleted, as
    every pool write deletes it (#335).
    """
    timestamp = now or utc_now()
    try:
        # The Season first, as every intake write locks it, so archive waits for this change.
        season = await _load_season(db, season_id=season_id, for_share=True)
        if season is None:
            raise CardPoolNotFoundError()
        # The caller's own pool only (D-067): an admin outside the season has none here.
        if await _load_active_membership(db, season_id=season.id, user_id=actor_user_id) is None:
            raise CardPoolNotFoundError()
        if season.status is SeasonStatus.ARCHIVED:
            raise CardPoolValidationError(
                code="season_archived",
                message="Archived season pools cannot be changed.",
            )
        if quantity < 1 or from_finish is to_finish:
            raise CardPoolValidationError(
                code="invalid_finish_change",
                message="Move at least one copy to a different finish.",
            )
        # Moves copies already held, so a card taken out of play can change finish (D-119).
        card, set_record = await _load_card_for_season(
            db, season=season, card_printing_id=card_printing_id, finish=to_finish, adding=False
        )

        # Serializes with Weekly Add saves, so the open picks read below stay true.
        await _lock_owner_intake(db, season_id=season.id, owner_user_id=actor_user_id)
        from_entry = await _load_pool_entry(
            db,
            season_id=season.id,
            owner_user_id=actor_user_id,
            card_printing_id=card.id,
            finish=from_finish,
        )
        # Included basic lands are never stored, so they have no row to move from (#333).
        if from_entry is None or quantity > from_entry.quantity:
            raise CardPoolValidationError(
                code="invalid_quantity_delta",
                message="You do not have that many copies in this finish.",
            )
        open_picks = await _load_open_weekly_add_picks(
            db,
            season=season,
            owner_user_id=actor_user_id,
            card_printing_id=card.id,
            finish=from_finish,
            timestamp=timestamp,
        )
        if quantity > from_entry.quantity - open_picks:
            raise CardPoolValidationError(
                code="card_pool_finish_in_open_weekly_add",
                message="Change this card's finish in this week's Weekly Add.",
            )

        to_entry = await _load_pool_entry(
            db,
            season_id=season.id,
            owner_user_id=actor_user_id,
            card_printing_id=card.id,
            finish=to_finish,
        )
        if to_entry is None:
            to_entry = SeasonCardPoolEntry(
                id=uuid.uuid4(),
                season_id=season.id,
                user_id=actor_user_id,
                card_printing_id=card.id,
                finish=to_finish,
                quantity=quantity,
                created_at=timestamp,
                updated_at=timestamp,
            )
            db.add(to_entry)
        else:
            to_entry.quantity += quantity
            to_entry.updated_at = timestamp
        from_entry.quantity -= quantity
        from_entry.updated_at = timestamp
        await db.flush()
        await _delete_pool_entry_at_zero(db, from_entry)

        await write_audit_event(
            db,
            action="card_pool.change_finish",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_card_pool_entry",
            resource_id=from_entry.id,
            season_id=season.id,
            request_id=request_id,
            metadata={
                "owner_user_id": str(actor_user_id),
                "card_printing_id": str(card.id),
                "from_finish": from_finish.value,
                "to_finish": to_finish.value,
                "quantity": quantity,
                "from_quantity": from_entry.quantity,
                "to_quantity": to_entry.quantity,
            },
        )
        await db.commit()
        return (
            CardPoolEntryResult(entry=from_entry, card=card, set_record=set_record),
            CardPoolEntryResult(entry=to_entry, card=card, set_record=set_record),
        )
    except Exception:
        await db.rollback()
        raise


async def _lock_owner_intake(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
) -> None:
    """Serializes pool and season deck writes for one season and owner until the transaction ends.

    Without it, two overlapping intakes could both pass the same remaining allowance, and a
    deck save could add copies against ownership a pool save is lowering and fitting decks to
    (#335). PostgreSQL only: the SQLite and fake sessions in unit tests run one writer at a time.
    """
    bind = getattr(db, "bind", None)
    if bind is not None and bind.dialect.name == "postgresql":
        await db.execute(
            _OWNER_INTAKE_LOCK.bindparams(lock_key=f"vault-intake:{season_id}:{owner_user_id}")
        )


async def _delete_pool_entry_at_zero(db: CardPoolDbSession, entry: SeasonCardPoolEntry) -> None:
    """A card at 0 copies leaves the Season Pool (#335); adding it again makes a new row."""
    if entry.quantity == 0:
        await db.execute(delete(SeasonCardPoolEntry).where(SeasonCardPoolEntry.id == entry.id))


async def _fit_owner_season_decks_to_pool(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    added_card_printing_ids: set[uuid.UUID],
    request_id: str | None,
    timestamp: datetime,
) -> tuple[SeasonDeckChange, ...]:
    """Fit the owner's season decks to their Season Pool, once at the end of a pool save (#335).

    A deck owns a printing's copies over all its finishes, so a finish swap changes nothing.
    A copy past what the owner owns moves to an owned printing of the same card the deck has
    room for: printings this save added first, then by pool row id. With none, it leaves the
    deck. The newest copies go first. Basic lands are skipped: included ones have no pool
    rows (#333).
    """
    if season.status is SeasonStatus.ARCHIVED:
        return ()
    # Every caller holds it already; taking it again in the same transaction is harmless.
    await _lock_owner_intake(db, season_id=season.id, owner_user_id=owner_user_id)
    result = await db.execute(
        select(SeasonDeck, SeasonDeckCard, CardPrinting)
        .join(SeasonDeckCard, SeasonDeckCard.season_deck_id == SeasonDeck.id)
        .join(CardPrinting, CardPrinting.id == SeasonDeckCard.card_printing_id)
        .where(SeasonDeck.season_id == season.id, SeasonDeck.user_id == owner_user_id)
        .order_by(
            SeasonDeck.sort_order, SeasonDeck.name, SeasonDeckCard.created_at, SeasonDeckCard.id
        )
        # A deck save landing meanwhile waits, so it cannot delete a copy this moves.
        .with_for_update(of=SeasonDeckCard)
    )
    rows_by_deck: dict[SeasonDeck, list[tuple[SeasonDeckCard, CardPrinting]]] = defaultdict(list)
    for deck, deck_card, card in cast(
        list[tuple[SeasonDeck, SeasonDeckCard, CardPrinting]], result.all()
    ):
        rows_by_deck[deck].append((deck_card, card))
    if not rows_by_deck:
        return ()

    pool_result = await db.execute(
        select(
            SeasonCardPoolEntry.card_printing_id,
            SeasonCardPoolEntry.quantity,
            CardPrinting.search_name,
        )
        .join(CardPrinting, CardPrinting.id == SeasonCardPoolEntry.card_printing_id)
        .where(
            SeasonCardPoolEntry.season_id == season.id,
            SeasonCardPoolEntry.user_id == owner_user_id,
        )
        .order_by(SeasonCardPoolEntry.id)
    )
    owned: Counter[uuid.UUID] = Counter()
    printings_by_name: dict[str, list[uuid.UUID]] = defaultdict(list)
    for card_printing_id, quantity, search_name in pool_result.all():
        owned[card_printing_id] += quantity
        if card_printing_id not in printings_by_name[search_name]:
            printings_by_name[search_name].append(card_printing_id)

    changed: Counter[tuple[SeasonDeck, CardPrinting, uuid.UUID | None]] = Counter()
    removed_deck_card_ids: list[uuid.UUID] = []
    for deck, rows in rows_by_deck.items():
        in_deck = Counter(card.id for _, card in rows)
        for deck_card, card in reversed(rows):
            if _is_basic_land(card) or in_deck[card.id] <= owned[card.id]:
                continue
            in_deck[card.id] -= 1
            # A stable sort, so each group keeps the pool row id order.
            candidates = sorted(
                printings_by_name[card.search_name],
                key=lambda printing_id: printing_id not in added_card_printing_ids,
            )
            to_printing_id = next(
                (printing_id for printing_id in candidates if in_deck[printing_id] < owned[printing_id]),
                None,
            )
            if to_printing_id is None:
                removed_deck_card_ids.append(deck_card.id)
            else:
                deck_card.card_printing_id = to_printing_id
                in_deck[to_printing_id] += 1
            changed[(deck, card, to_printing_id)] += 1
    if removed_deck_card_ids:
        await db.execute(
            delete(SeasonDeckCard).where(SeasonDeckCard.id.in_(removed_deck_card_ids))
        )

    changes: list[SeasonDeckChange] = []
    for (deck, card, to_printing_id), count in changed.items():
        deck.updated_at = timestamp
        if to_printing_id is None:
            action = "season_deck.unowned_cards_removed"
            metadata: dict[str, object] = {"card_printing_id": str(card.id)}
        else:
            action = "season_deck.cards_replaced"
            metadata = {
                "from_card_printing_id": str(card.id),
                "to_card_printing_id": str(to_printing_id),
            }
        await write_audit_event(
            db,
            action=action,
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_deck",
            resource_id=deck.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"owner_user_id": str(owner_user_id), **metadata, "count": count},
        )
        changes.append(
            SeasonDeckChange(
                deck_id=deck.id,
                deck_name=deck.name,
                kind="removed" if to_printing_id is None else "replaced",
                card_name=card.name,
                from_card_printing_id=card.id,
                to_card_printing_id=to_printing_id,
                count=count,
            )
        )
    return tuple(changes)


async def _record_weekly_intake_for_owner(
    db: CardPoolDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    week_number: int,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
    quantity_delta: int,
    entry_type: str,
    request_id: str | None,
    timestamp: datetime,
    adding: bool,
) -> WeeklyIntakeResult:
    """`adding`: the write raises the printing's total, across finishes (D-119)."""
    # Before the allowance and pool reads below, so they see every committed intake.
    await _lock_owner_intake(db, season_id=season.id, owner_user_id=owner_user_id)
    card, set_record = await _load_card_for_season(
        db,
        season=season,
        card_printing_id=card_printing_id,
        finish=finish,
        adding=adding,
    )
    if entry_type == "player_add" and quantity_delta > 0:
        allowance = await _weekly_intake_allowance_for_owner(
            db,
            season=season,
            owner_user_id=owner_user_id,
            week_number=week_number,
        )
        _validate_allowance_for_delta(allowance=allowance, quantity_delta=quantity_delta)

    entry = await _load_pool_entry(
        db,
        season_id=season.id,
        owner_user_id=owner_user_id,
        card_printing_id=card.id,
        finish=finish,
    )
    if entry is None:
        if quantity_delta < 0:
            raise CardPoolValidationError(
                code="invalid_quantity_delta",
                message="Quantity delta cannot reduce below zero.",
            )
        entry = SeasonCardPoolEntry(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=owner_user_id,
            card_printing_id=card.id,
            finish=finish,
            quantity=quantity_delta,
            created_at=timestamp,
            updated_at=timestamp,
        )
        db.add(entry)
    else:
        new_quantity = entry.quantity + quantity_delta
        if new_quantity < 0:
            raise CardPoolValidationError(
                code="invalid_quantity_delta",
                message="Quantity delta cannot reduce below zero.",
            )
        entry.quantity = new_quantity
        entry.updated_at = timestamp

    intake_entry = SeasonCardPoolWeeklyIntakeEntry(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=owner_user_id,
        week_number=week_number,
        card_printing_id=card.id,
        finish=finish,
        quantity_delta=quantity_delta,
        entry_type=entry_type,
        created_by_user_id=actor_user_id,
        created_at=timestamp,
    )
    db.add(intake_entry)
    await db.flush()
    await _delete_pool_entry_at_zero(db, entry)

    profile_sync = await _sync_profile_vault_floor(
        db,
        owner_user_id=owner_user_id,
        card_printing_id=card.id,
        timestamp=timestamp,
    )

    await write_audit_event(
        db,
        action="card_pool.weekly_intake",
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=actor_user_id,
        resource_type="season_card_pool_weekly_intake_entry",
        resource_id=intake_entry.id,
        season_id=season.id,
        request_id=request_id,
        metadata={
            "owner_user_id": str(owner_user_id),
            "card_printing_id": str(card.id),
            "finish": finish.value,
            "week_number": week_number,
            "quantity_delta": quantity_delta,
            "new_quantity": entry.quantity,
            "entry_type": entry_type,
            **profile_sync,
        },
    )
    return WeeklyIntakeResult(
        intake_entry=intake_entry,
        pool_entry=entry,
        card=card,
        set_record=set_record,
    )


async def _weekly_submission_for_owner(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_id: uuid.UUID,
    week_number: int,
    timestamp: datetime,
) -> WeeklySubmission:
    quantities = await _load_weekly_submission_quantities(
        db,
        season_id=season.id,
        owner_user_id=owner_user_id,
        week_number=week_number,
    )
    items: list[WeeklySubmissionItem] = []
    for (card_printing_id, finish), quantity in quantities.items():
        card_pair = await _load_card_and_set(db, card_printing_id=card_printing_id)
        if card_pair is None:
            continue
        card, set_record = card_pair
        items.append(
            WeeklySubmissionItem(
                card=card,
                set_record=set_record,
                finish=finish,
                quantity=quantity,
            )
        )
    allowance = await _weekly_intake_allowance_for_owner(
        db,
        season=season,
        owner_user_id=owner_user_id,
        week_number=week_number,
    )
    return WeeklySubmission(
        week_number=week_number,
        items=items,
        allowance=await _with_open_weeks(
            db,
            season=season,
            owner_user_id=owner_user_id,
            allowance=allowance,
            timestamp=timestamp,
        ),
    )


async def get_weekly_submission(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    week_number: int,
) -> WeeklySubmission:
    _validate_week_number(week_number)
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise CardPoolNotFoundError()
    await _require_member_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    return await _weekly_submission_for_owner(
        db,
        season=season,
        owner_user_id=actor_user_id,
        week_number=week_number,
        timestamp=utc_now(),
    )


async def get_weekly_add_import_set_ids(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
) -> set[uuid.UUID]:
    """The sets a Weekly Add import preview may match: the ones weekly intake allows (#248).

    Only active season members and admins may ask; anyone else gets the not-found error.
    """
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise CardPoolNotFoundError()
    await _require_member_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    return await _load_allowed_season_set_ids(db, season=season)


async def upsert_weekly_submission(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    week_number: int,
    items: list[dict[str, object]],
    request_id: str | None = None,
    now: datetime | None = None,
) -> WeeklySubmission:
    timestamp = now or utc_now()
    try:
        _validate_week_number(week_number)
        season = await _load_season(db, season_id=season_id, for_share=True)
        if season is None:
            raise CardPoolNotFoundError()
        await _require_member_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _ensure_player_weekly_intake_window_open(
            season=season,
            rounds=await _load_player_rounds(db, season_id=season.id, owner_user_id=actor_user_id),
            week_number=week_number,
            timestamp=timestamp,
        )
        # Before reading the saved picks, so two saves at once never diff against the same
        # ones and record the change twice (#405).
        await _lock_owner_intake(db, season_id=season.id, owner_user_id=actor_user_id)
        desired: dict[tuple[uuid.UUID, CardFinish], int] = {}
        for item in items:
            quantity = int(cast(int, item["quantity"]))
            _validate_quantity(quantity)
            key = (
                cast(uuid.UUID, item["card_printing_id"]),
                cast(CardFinish, item["finish"]),
            )
            desired[key] = desired.get(key, 0) + quantity
        existing = await _load_weekly_submission_quantities(
            db,
            season_id=season.id,
            owner_user_id=actor_user_id,
            week_number=week_number,
        )
        deltas = [
            (key, desired.get(key, 0) - existing.get(key, 0))
            for key in set(existing) | set(desired)
        ]
        changed_card_ids = {card_id for (card_id, _), delta in deltas if delta != 0}
        # A pick moved to another finish leaves its printing's total as it was (D-119).
        net_delta_by_card_id: Counter[uuid.UUID] = Counter()
        for (card_id, _), delta in deltas:
            net_delta_by_card_id[card_id] += delta
        if len(changed_card_ids) > 1:
            # The Season (share) and the owner intake lock are held from above, as a single
            # intake takes them before its Vault row; then the Vault rows in id order.
            await _lock_profile_vault_entries(
                db,
                ProfileVaultEntry.user_id == actor_user_id,
                ProfileVaultEntry.card_printing_id.in_(changed_card_ids),
            )
        for (card_printing_id, finish), quantity_delta in sorted(
            deltas,
            key=lambda value: (value[1] > 0, str(value[0][0]), value[0][1].value),
        ):
            if quantity_delta == 0:
                continue
            await _record_weekly_intake_for_owner(
                db,
                season=season,
                actor_user_id=actor_user_id,
                owner_user_id=actor_user_id,
                week_number=week_number,
                card_printing_id=card_printing_id,
                finish=finish,
                quantity_delta=quantity_delta,
                entry_type="player_add",
                request_id=request_id,
                timestamp=timestamp,
                adding=quantity_delta > 0 and net_delta_by_card_id[card_printing_id] > 0,
            )
        deck_changes = await _fit_owner_season_decks_to_pool(
            db,
            season=season,
            owner_user_id=actor_user_id,
            actor_user_id=actor_user_id,
            added_card_printing_ids={card_id for (card_id, _), delta in deltas if delta > 0},
            request_id=request_id,
            timestamp=timestamp,
        )
        result = await _weekly_submission_for_owner(
            db,
            season=season,
            owner_user_id=actor_user_id,
            week_number=week_number,
            timestamp=timestamp,
        )
        await db.commit()
        return replace(result, deck_changes=deck_changes)
    except Exception:
        await db.rollback()
        raise


async def get_weekly_intake_allowance(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    week_number: int,
    now: datetime | None = None,
) -> WeeklyIntakeAllowance:
    _validate_week_number(week_number)
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise CardPoolNotFoundError()
    await _require_member_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    allowance = await _weekly_intake_allowance_for_owner(
        db,
        season=season,
        owner_user_id=actor_user_id,
        week_number=week_number,
    )
    return await _with_open_weeks(
        db,
        season=season,
        owner_user_id=actor_user_id,
        allowance=allowance,
        timestamp=now or utc_now(),
    )


async def record_weekly_intake(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    week_number: int,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
    quantity_delta: int,
    request_id: str | None = None,
    now: datetime | None = None,
) -> WeeklyIntakeResult:
    timestamp = now or utc_now()
    try:
        _validate_week_number(week_number)
        _validate_quantity_delta(quantity_delta)
        season = await _load_season(db, season_id=season_id, for_share=True)
        if season is None:
            raise CardPoolNotFoundError()
        await _require_member_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        _ensure_player_weekly_intake_window_open(
            season=season,
            rounds=await _load_player_rounds(db, season_id=season.id, owner_user_id=actor_user_id),
            week_number=week_number,
            timestamp=timestamp,
        )
        result = await _record_weekly_intake_for_owner(
            db,
            season=season,
            actor_user_id=actor_user_id,
            owner_user_id=actor_user_id,
            week_number=week_number,
            card_printing_id=card_printing_id,
            finish=finish,
            quantity_delta=quantity_delta,
            entry_type="player_add",
            request_id=request_id,
            timestamp=timestamp,
            # One finish of one printing: any increase raises its total.
            adding=quantity_delta > 0,
        )
        await _fit_owner_season_decks_to_pool(
            db,
            season=season,
            owner_user_id=actor_user_id,
            actor_user_id=actor_user_id,
            added_card_printing_ids={result.card.id} if quantity_delta > 0 else set(),
            request_id=request_id,
            timestamp=timestamp,
        )
        await db.commit()
        return result
    except Exception:
        await db.rollback()
        raise


async def record_commissioner_weekly_adjustment(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    owner_user_id: uuid.UUID,
    week_number: int,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
    quantity_delta: int,
    request_id: str | None = None,
    now: datetime | None = None,
) -> WeeklyIntakeResult:
    timestamp = now or utc_now()
    try:
        _validate_week_number(week_number)
        _validate_quantity_delta(quantity_delta)
        season = await _load_season(db, season_id=season_id, for_share=True)
        if season is None:
            raise CardPoolNotFoundError()
        actor_membership = await _require_member_or_admin(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
        )
        owner_membership = await _load_active_membership(
            db,
            season_id=season.id,
            user_id=owner_user_id,
        )
        if owner_membership is None:
            raise CardPoolNotFoundError()
        if not _is_admin(actor_global_roles):
            if (
                actor_membership is None
                or actor_membership.role is not SeasonParticipantRole.COMMISSIONER
            ):
                raise CardPoolForbiddenError()
            if owner_membership.role is SeasonParticipantRole.COMMISSIONER:
                raise CardPoolForbiddenError()
        result = await _record_weekly_intake_for_owner(
            db,
            season=season,
            actor_user_id=actor_user_id,
            owner_user_id=owner_user_id,
            week_number=week_number,
            card_printing_id=card_printing_id,
            finish=finish,
            quantity_delta=quantity_delta,
            entry_type="commissioner_adjustment",
            request_id=request_id,
            timestamp=timestamp,
            # One finish of one printing: any increase raises its total.
            adding=quantity_delta > 0,
        )
        await _fit_owner_season_decks_to_pool(
            db,
            season=season,
            owner_user_id=owner_user_id,
            actor_user_id=actor_user_id,
            added_card_printing_ids={result.card.id} if quantity_delta > 0 else set(),
            request_id=request_id,
            timestamp=timestamp,
        )
        await db.commit()
        return result
    except Exception:
        await db.rollback()
        raise


@dataclass(frozen=True)
class SeasonPoolCardNames:
    owned: frozenset[str]
    # Every card name the season's sets offer, with the included basic lands.
    offered: frozenset[str]


async def load_season_pool_card_names(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_id: uuid.UUID,
) -> SeasonPoolCardNames | None:
    """The card names in a player's Season Pool, read as list_card_pool reads the pool; None for
    a season with no sets."""
    set_ids = await _load_allowed_season_set_ids(db, season=season)
    if not set_ids:
        return None
    included = await load_included_basic_lands(
        db, season_set_ids=set_ids, primary_set_id=season.selected_set_id
    )
    included_names = {item.card.name for item in included}
    owned = await db.execute(
        select(CardPrinting.name)
        .join(SeasonCardPoolEntry, SeasonCardPoolEntry.card_printing_id == CardPrinting.id)
        .where(*season_pool_row_conditions(season.id), SeasonCardPoolEntry.user_id == owner_user_id)
        .distinct()
    )
    offered = await db.execute(
        select(CardPrinting.name).where(CardPrinting.set_id.in_(set_ids)).distinct()
    )
    return SeasonPoolCardNames(
        owned=frozenset({*owned.scalars().all(), *included_names}),
        offered=frozenset({*offered.scalars().all(), *included_names}),
    )


async def list_card_pool(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    limit: int,
    offset: int,
) -> CardPoolPage:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise CardPoolNotFoundError()
    actor_membership = await _load_active_membership(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    )
    if actor_membership is None and not _is_admin(actor_global_roles):
        raise CardPoolNotFoundError()
    owner_membership = await _load_active_membership(
        db,
        season_id=season.id,
        user_id=owner_user_id,
    )
    if owner_membership is None:
        raise CardPoolNotFoundError()
    owner = await _load_user(db, user_id=owner_user_id)
    if owner is None:
        raise CardPoolNotFoundError()

    stored_row_conditions = (
        *season_pool_row_conditions(season.id),
        SeasonCardPoolEntry.user_id == owner_user_id,
    )
    result = await db.execute(
        select(SeasonCardPoolEntry, CardPrinting, ScryfallSet)
        .join(CardPrinting, SeasonCardPoolEntry.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(*stored_row_conditions)
        .order_by(CardPrinting.search_name.asc(), CardPrinting.collector_number.asc())
        .limit(limit + 1)
        .offset(offset)
    )
    rows = cast(list[tuple[SeasonCardPoolEntry, CardPrinting, ScryfallSet]], result.all())
    page_rows = rows[:limit]
    results = [
        CardPoolEntryResult(entry=entry, card=card, set_record=set_record)
        for entry, card, set_record in page_rows
    ]
    has_more = len(rows) > limit
    if not has_more:
        # The included basic lands follow the stored rows (#333). A page past the stored
        # rows needs their count to know where it starts in the included copies.
        if rows or offset == 0:
            stored_row_count = offset + len(rows)
        else:
            count_result = await db.execute(
                select(func.count())
                .select_from(SeasonCardPoolEntry)
                .join(CardPrinting, SeasonCardPoolEntry.card_printing_id == CardPrinting.id)
                .where(*stored_row_conditions)
            )
            stored_row_count = int(count_result.scalar_one())
        included = await load_included_basic_lands(
            db,
            season_set_ids=await _load_allowed_season_set_ids(db, season=season),
            primary_set_id=season.selected_set_id,
        )
        start = max(0, offset - stored_row_count)
        end = start + limit - len(page_rows)
        results.extend(
            _included_basic_land_result(owner_membership, card=item.card, set_record=item.set_record)
            for item in included[start:end]
        )
        has_more = end < len(included)
    return CardPoolPage(
        season=season,
        owner=owner,
        results=results,
        limit=limit,
        offset=offset,
        has_more=has_more,
    )


# The Season page's rarity columns; any other rarity counts only in the total.
_BREAKDOWN_RARITIES = {
    "common": "common",
    "uncommon": "uncommon",
    "rare": "rare",
    "mythic": "mythic",
    "mythic rare": "mythic",
}


async def list_card_pool_breakdown(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    week: int | None = None,
    now: datetime | None = None,
) -> list[CardPoolBreakdownRow]:
    """Each pool's rarity counts and packs earned, for exactly the owners list_card_pool lets
    the actor read: as of Week `week` (a round number) before the current week, or today from
    it on and without one (#499)."""
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise CardPoolNotFoundError()
    await _require_member_or_admin(
        db, season=season, actor_user_id=actor_user_id, actor_global_roles=actor_global_roles
    )
    # Only active participants' pools are readable, as list_card_pool's owner check allows.
    owner_result = await db.execute(
        select(SeasonParticipant.user_id)
        .where(
            SeasonParticipant.season_id == season.id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(SeasonParticipant.user_id)
    )
    owner_ids = owner_result.scalars().all()
    rarity = func.lower(CardPrinting.rarity)
    # The stored rows list_card_pool reads; the included basic lands are never counted (#333).
    pool_rows = await db.execute(
        select(
            SeasonCardPoolEntry.user_id,
            SeasonCardPoolEntry.card_printing_id,
            rarity,
            func.sum(SeasonCardPoolEntry.quantity),
        )
        .join(CardPrinting, SeasonCardPoolEntry.card_printing_id == CardPrinting.id)
        .where(
            *season_pool_row_conditions(season.id),
            SeasonCardPoolEntry.user_id.in_(owner_ids),
        )
        .group_by(SeasonCardPoolEntry.user_id, SeasonCardPoolEntry.card_printing_id, rarity)
    )
    quantities: Counter[tuple[uuid.UUID, uuid.UUID]] = Counter()
    rarities: dict[uuid.UUID, str | None] = {}
    for owner_id, printing_id, printing_rarity, quantity in pool_rows.all():
        quantities[owner_id, printing_id] += quantity
        rarities[printing_id] = printing_rarity
    # From the Weekly Add's current week (stored week W is Week W - 1, #451) on, today's pool,
    # with any early bye-week adds (AID-391). The season detail sends the same week.
    if week is not None and week < _weekly_add_current_week(season, _business_today(now)) - 1:
        # Week N's Weekly Add is stored week N + 1: take back every later week's changes,
        # by printing, as a finish change keeps a printing's total. A commissioner's direct
        # edit records no week, so it stays in every week.
        later_rows = await db.execute(
            select(
                SeasonCardPoolWeeklyIntakeEntry.user_id,
                SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
                rarity,
                func.sum(SeasonCardPoolWeeklyIntakeEntry.quantity_delta),
            )
            .join(CardPrinting, SeasonCardPoolWeeklyIntakeEntry.card_printing_id == CardPrinting.id)
            .where(
                SeasonCardPoolWeeklyIntakeEntry.season_id == season.id,
                SeasonCardPoolWeeklyIntakeEntry.user_id.in_(owner_ids),
                SeasonCardPoolWeeklyIntakeEntry.week_number > week + 1,
                CardPrinting.set_id.in_(season_set_ids(season.id)),
            )
            .group_by(
                SeasonCardPoolWeeklyIntakeEntry.user_id,
                SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
                rarity,
            )
        )
        for owner_id, printing_id, printing_rarity, quantity_delta in later_rows.all():
            quantities[owner_id, printing_id] -= quantity_delta
            rarities[printing_id] = printing_rarity
    counts: dict[uuid.UUID, Counter[str]] = {owner_id: Counter() for owner_id in owner_ids}
    for (owner_id, printing_id), quantity in quantities.items():
        # A later commissioner edit can leave a printing below what its later weeks added.
        if quantity <= 0:
            continue
        counts[owner_id]["total"] += quantity
        if column := _BREAKDOWN_RARITIES.get(rarities[printing_id] or ""):
            counts[owner_id][column] += quantity
    packs_earned = await load_packs_earned(
        db, season=season, owner_user_ids=owner_ids, through_round=week
    )
    return [
        CardPoolBreakdownRow(
            user_id=owner_id,
            common=owner_counts["common"],
            uncommon=owner_counts["uncommon"],
            rare=owner_counts["rare"],
            mythic=owner_counts["mythic"],
            total=owner_counts["total"],
            packs_earned=packs_earned[owner_id],
            season_pack_count=season.season_pack_count,
        )
        for owner_id, owner_counts in counts.items()
    ]


def _included_basic_land_result(
    owner_membership: SeasonParticipant,
    *,
    card: CardPrinting,
    set_record: ScryfallSet,
) -> CardPoolEntryResult:
    # A transient row, never added to the session: included copies are computed on read and
    # never stored, so the Weekly Add, pool edits, imports and the profile Vault never see them.
    entry = SeasonCardPoolEntry(
        id=uuid.uuid5(
            owner_membership.season_id,
            f"included-basic-land:{owner_membership.user_id}:{card.id}",
        ),
        season_id=owner_membership.season_id,
        user_id=owner_membership.user_id,
        card_printing_id=card.id,
        finish=CardFinish.NONFOIL,
        quantity=1,
        created_at=owner_membership.joined_at,
        updated_at=owner_membership.joined_at,
    )
    return CardPoolEntryResult(
        entry=entry, card=card, set_record=set_record, included_basic_land=True
    )


__all__ = [
    "CardPoolBreakdownRow",
    "CardPoolDbSession",
    "CardPoolEntryResult",
    "CardPoolForbiddenError",
    "CardPoolNotFoundError",
    "CardPoolPage",
    "CardPoolPlayerEditNotAllowedError",
    "CardPoolServiceError",
    "CardPoolValidationError",
    "SeasonCardAllowance",
    "SeasonDeckChange",
    "SeasonPoolCardNames",
    "WeeklyIntakeAllowance",
    "WeeklyIntakeOpenWeek",
    "WeeklyIntakeResult",
    "change_card_pool_finish",
    "get_weekly_add_import_set_ids",
    "get_weekly_intake_allowance",
    "list_card_pool",
    "list_card_pool_breakdown",
    "load_packs_earned",
    "load_season_card_allowance",
    "load_season_pool_card_names",
    "record_commissioner_weekly_adjustment",
    "record_weekly_intake",
    "update_card_pool_entry",
    "weekly_adds_opened_by_result",
]
