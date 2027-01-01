from __future__ import annotations

import hashlib
import uuid
from collections import Counter, defaultdict
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime, time, timedelta
from itertools import batched
from typing import Any, Literal, Protocol, cast
from zoneinfo import ZoneInfo

from sqlalchemy import (
    ColumnElement,
    Select,
    and_,
    case,
    delete,
    exists,
    func,
    literal,
    or_,
    select,
    text,
)
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import aliased

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.cards.services import load_included_basic_lands
from app.modules.decks.models import SeasonDeck, SeasonDeckCard
from app.modules.decks.profile_decks import _is_basic_land
from app.modules.seasons.models import (
    NotificationType,
    Season,
    SeasonAdditionalSet,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonResultSubmission,
    SeasonResultSubmissionKind,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
)
from app.modules.seasons.shared import (
    BUSINESS_TIMEZONE,
    ENDED_SEASON_STATUSES,
    PACK_SIZE,
    _business_today,
    _catch_up_current_week,
    _current_round,
    _notify_user,
    agreed_match_start,
    season_pool_row_conditions,
    season_set_ids,
)
from app.modules.users.models import User
from app.modules.vault.models import (
    ProfileVaultEntry,
    SeasonCardPoolEntry,
    SeasonCardPoolWeeklyIntakeEntry,
    SeasonWeeklyAddReopening,
)
from app.modules.vault.profile_vault import (
    MAX_PROFILE_VAULT_QUANTITY,
    _lock_profile_vault_entries,
)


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
    # Internal, not in the API: the allowance an addition was checked against, its two submitted
    # totals now counting the addition, for the same save's next one.
    allowance: WeeklyIntakeAllowance | None = None


# What locks an open week (#527): Pre-Week 1's round end; catch-up being finished; the next
# match's agreed time or agreed date; the next match starting (no agreed date yet); or, with no
# regular-season match left, the player's first playoff match. A week the commissioner reopened
# locks only when they close it (#871).
WeeklyAddCloses = Literal[
    "round_end",
    "catch_up",
    "agreed_time",
    "agreed_date",
    "next_match",
    "first_playoff_match",
    "commissioner",
]


@dataclass(frozen=True)
class WeeklyIntakeOpenWeek:
    """A stored week the player can save a Weekly Add to now."""

    week_number: int
    # When the week locks, if known: None until the next match has an agreed date or time, and
    # while only catch-up or the commissioner's reopening keeps it open.
    closes_at: datetime | None
    closes_with: WeeklyAddCloses
    eligible: bool
    submitted_cards: int


@dataclass(frozen=True)
class WeeklyIntakeLockedWeek:
    """A stored week that opened and has locked: the Weekly Add shows it read-only (#527)."""

    week_number: int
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
    # The player's open and locked weeks; only the allowance and submission reads fill them in.
    open_weeks: tuple[WeeklyIntakeOpenWeek, ...] = ()
    locked_weeks: tuple[WeeklyIntakeLockedWeek, ...] = ()


@dataclass(frozen=True)
class _MatchStart:
    """When a match starts, which locks the Weekly Adds before it (#527, D-154, D-155): at its
    agreed time; else 12:00 AM New York on its agreed date; else once its result is entered."""

    agreed_date: date | None = None
    agreed_time_at: datetime | None = None
    entered: bool = False

    @property
    def agreed_start(self) -> datetime | None:
        return agreed_match_start(
            agreed_match_date=self.agreed_date, agreed_match_time_at=self.agreed_time_at
        )

    def started(self, timestamp: datetime) -> bool:
        start = self.agreed_start
        return self.entered or (start is not None and timestamp >= start)


@dataclass(frozen=True)
class _PlayerRounds:
    """A player's regular-season rounds: their byes (not cancelled), their matches (cancelled
    ones too), and which of those matches have an entered result or were cancelled; when each
    round's first match that is not cancelled starts, and when their first playoff match does
    (#527, #812); and the stored weeks the commissioner reopened for them (#871)."""

    byes: frozenset[int] = frozenset()
    results: frozenset[int] = frozenset()
    matches: frozenset[int] = frozenset()
    cancelled: frozenset[int] = frozenset()
    starts: Mapping[int, _MatchStart] = field(default_factory=dict)
    first_playoff_match: _MatchStart | None = None
    reopened: frozenset[int] = frozenset()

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
    # The picks' digest, which a save built on them sends back (#809).
    version: str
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


class WeeklySubmissionStaleError(CardPoolServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="weekly_submission_stale",
            message="This week's picks changed since the page loaded them, so your changes aren't "
            "saved. Load the saved picks and make your changes again.",
        )


class CardPoolEntryStaleError(CardPoolServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="card_pool_entry_stale",
            message="This card's quantity changed since you opened it. Check it and save again.",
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
    finish: CardFinish,
) -> ProfileVaultEntry | None:
    # Locked, so a concurrent personal save cannot change the row between this read and the sync.
    # populate_existing: the row as it is now, not a copy the session read before the lock (#817).
    result = await db.execute(
        select(ProfileVaultEntry)
        .where(
            ProfileVaultEntry.user_id == owner_user_id,
            ProfileVaultEntry.card_printing_id == card_printing_id,
            ProfileVaultEntry.finish == finish,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    # One row at most: the unique key is (user, printing, finish).
    return cast(ProfileVaultEntry | None, result.scalars().first())


async def _insert_profile_vault_entry(
    db: CardPoolDbSession,
    *,
    owner_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
    personal_quantity: int,
    season_floor_quantity: int,
    timestamp: datetime,
) -> bool:
    """Insert the owner's Vault row for the card and finish; False if one is already there.

    A Vault save, a pool write in another season or a season end can add the row after the
    caller's locked read found none. ON CONFLICT DO NOTHING waits for that writer and leaves its
    row, rather than failing on the unique key (#639); the caller then locks and updates it.
    """
    inserted = await db.execute(
        insert(ProfileVaultEntry)
        .values(
            id=uuid.uuid4(),
            user_id=owner_user_id,
            card_printing_id=card_printing_id,
            finish=finish,
            personal_quantity=personal_quantity,
            season_floor_quantity=season_floor_quantity,
            created_at=timestamp,
            updated_at=timestamp,
        )
        .on_conflict_do_nothing(index_elements=["user_id", "card_printing_id", "finish"])
        .returning(ProfileVaultEntry.id)
    )
    return inserted.scalars().first() is not None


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


async def _load_cards_and_sets(
    db: CardPoolDbSession,
    *,
    card_printing_ids: Collection[uuid.UUID],
) -> dict[uuid.UUID, tuple[CardPrinting, ScryfallSet]]:
    """A week's picked cards, each with its set, by printing; unfiltered, as _load_card_and_set."""
    pairs: dict[uuid.UUID, tuple[CardPrinting, ScryfallSet]] = {}
    # In batches: PostgreSQL takes at most 32,767 values in one statement (as in #815).
    for batch in batched(card_printing_ids, 30_000):
        result = await db.execute(
            select(CardPrinting, ScryfallSet)
            .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
            .where(CardPrinting.id.in_(batch))
        )
        for card, set_record in result.all():
            pairs[card.id] = (card, set_record)
    return pairs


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
    finish: CardFinish,
) -> int:
    result = await db.execute(
        select(func.coalesce(func.sum(SeasonCardPoolEntry.quantity), 0))
        .join(Season, Season.id == SeasonCardPoolEntry.season_id)
        .where(
            SeasonCardPoolEntry.user_id == owner_user_id,
            SeasonCardPoolEntry.card_printing_id == card_printing_id,
            # The Vault holds season copies in their pool finish (#577).
            SeasonCardPoolEntry.finish == finish,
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


def weekly_submission_version(quantities: Mapping[tuple[uuid.UUID, CardFinish], int]) -> str:
    """A digest of a week's saved picks, so a save can tell they changed since its page loaded."""
    rows = sorted(
        f"{card_printing_id}:{finish.value}:{quantity}"
        for (card_printing_id, finish), quantity in quantities.items()
    )
    return hashlib.sha256("\n".join(rows).encode()).hexdigest()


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
            message="A card count can't be below 0.",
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
            message="Add or remove at least one card.",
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
            message=(
                "This season has no start date yet, so its Weekly Add weeks aren't set. "
                "Ask the commissioner to set the season start date."
            ),
        )
    return season.season_start_date + timedelta(days=week_number * 7)


@dataclass(frozen=True)
class _WeekClose:
    """What locks a stored week, and when, if known yet (#527)."""

    closes_with: WeeklyAddCloses
    closes_at: datetime | None = None
    # The match whose start locks the week: None for Pre-Week 1's fixed round end, and while the
    # player has no match left to lock it.
    next_match: _MatchStart | None = None

    def locked(self, timestamp: datetime) -> bool:
        if self.next_match is not None:
            return self.next_match.started(timestamp)
        return self.closes_at is not None and timestamp >= self.closes_at


def _week_close(*, season: Season, rounds: _PlayerRounds, week_number: int) -> _WeekClose:
    """Pre-Week 1 closes when round 1 ends, as before. Week N, and the bye weeks that open with
    it, lock when the player's next match that is not cancelled starts, past their byes and
    rounds without their match (AID-329); with no regular-season match left, their first playoff
    match (D-154). Pre-Week 1 waits for that match too when round 1 is passed over. A week the
    commissioner reopened has no lock of its own until they close it (#871)."""
    if week_number in rounds.reopened:
        return _WeekClose("commissioner")
    round_number = week_number - 1
    if round_number == 0 and not rounds.passes_over(1):
        closes_on = _week_end_date(season=season, week_number=1)
        return _WeekClose(
            "round_end", datetime.combine(closes_on, time(), tzinfo=ZoneInfo(BUSINESS_TIMEZONE))
        )
    later = [number for number in rounds.starts if number > round_number]
    match = rounds.starts[min(later)] if later else rounds.first_playoff_match
    if match is None:
        return _WeekClose("first_playoff_match")
    closes_with: WeeklyAddCloses
    if match.agreed_time_at is not None:
        closes_with = "agreed_time"
    elif match.agreed_date is not None:
        closes_with = "agreed_date"
    else:
        closes_with = "next_match" if later else "first_playoff_match"
    return _WeekClose(closes_with, match.agreed_start, match)


def _week_opened(*, season: Season, rounds: _PlayerRounds, week_number: int, today: date) -> bool:
    """Pre-Week 1 (stored week 1) opens on the start date; Week N (stored week N + 1) once the
    player's round N result is entered (D-154). A bye week opens with the week before it."""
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
    # A week can't outlive its season, though it has no date deadline (D-154), nor can catch-up
    # keep it open once the season's cards moved to the Vaults (#919).
    ended = season.status in ENDED_SEASON_STATUSES
    # Catch-up keeps every week from 1 to the current one open, so past weeks can be entered.
    if not ended and season.in_catch_up and week_number <= _catch_up_current_week(season, today):
        return
    if ended or _week_close(season=season, rounds=rounds, week_number=week_number).locked(
        timestamp
    ):
        raise CardPoolValidationError(
            code="weekly_intake_window_closed",
            message="This week's Weekly Add is closed.",
        )
    if not _week_opened(season=season, rounds=rounds, week_number=week_number, today=today):
        raise CardPoolValidationError(
            code="weekly_intake_not_open",
            message="This week's Weekly Add is not open yet.",
        )


def _weekly_windows(
    *, season: Season, rounds: _PlayerRounds, timestamp: datetime
) -> tuple[list[tuple[int, _WeekClose]], list[int]]:
    """The player's open weeks, each with what locks it, and the weeks that opened and have
    locked since, oldest first (#451, #527)."""
    if season.season_start_date is None:
        return [], []
    today = _business_today(timestamp)
    catch_up_week = _catch_up_current_week(season, today) if season.in_catch_up else 0
    ended = season.status in ENDED_SEASON_STATUSES
    # No week opens past the one after the player's last entered result or bye.
    last_week = max(catch_up_week, max(rounds.byes | rounds.results, default=0) + 1)
    open_weeks: list[tuple[int, _WeekClose]] = []
    locked_weeks: list[int] = []
    for week_number in range(1, last_week + 1):
        close = _week_close(season=season, rounds=rounds, week_number=week_number)
        opened = _week_opened(season=season, rounds=rounds, week_number=week_number, today=today)
        if opened and not (ended or close.locked(timestamp)):
            open_weeks.append((week_number, close))
        elif not ended and week_number <= catch_up_week:
            open_weeks.append((week_number, _WeekClose("catch_up")))
        elif opened:
            locked_weeks.append(week_number)
    return open_weeks, locked_weeks


_FINAL_RESULT = (SeasonMatchResultStatus.CONFIRMED, SeasonMatchResultStatus.FORFEIT)
_ENTERED_RESULT = (SeasonMatchResultStatus.PENDING, SeasonMatchResultStatus.DISPUTED)


def _current_entry() -> ColumnElement[bool]:
    """Joins a result to the entry of its current attempt: a pending or disputed result counts
    from it, with its winner (#527). A reset starts a new attempt. Before migration 0040 an
    attempt's conflicting entries both stayed entries, so it joins only the earliest, by
    submitted_at then id, the one results.py reads (#527 review R1)."""
    earlier = aliased(SeasonResultSubmission)
    return and_(
        SeasonResultSubmission.match_id == SeasonMatchResult.match_id,
        SeasonResultSubmission.attempt_number == SeasonMatchResult.attempt_number,
        SeasonResultSubmission.kind == SeasonResultSubmissionKind.ENTRY,
        ~exists().where(
            earlier.match_id == SeasonResultSubmission.match_id,
            earlier.attempt_number == SeasonResultSubmission.attempt_number,
            earlier.kind == SeasonResultSubmissionKind.ENTRY,
            or_(
                earlier.submitted_at < SeasonResultSubmission.submitted_at,
                and_(
                    earlier.submitted_at == SeasonResultSubmission.submitted_at,
                    earlier.id < SeasonResultSubmission.id,
                ),
            ),
        ),
    )


def _player_matches(season_id: uuid.UUID, user_ids: Collection[uuid.UUID]) -> Select[Any]:
    """The players' matches and byes in the published regular season and playoffs, each with
    whether its result is entered and its agreed date and time: what opens and locks their
    Weekly Adds (#527)."""
    return (
        select(
            SeasonSchedule.kind,
            SeasonScheduleRound.round_number,
            SeasonMatch.id,
            SeasonMatch.is_bye,
            SeasonMatch.bye_user_id,
            SeasonMatch.player_one_user_id,
            SeasonMatch.player_two_user_id,
            SeasonMatch.status,
            SeasonMatchResult.status,
            SeasonResultSubmission.id,
            SeasonMatch.agreed_match_date,
            SeasonMatch.agreed_match_time_at,
        )
        .join(SeasonScheduleRound, SeasonMatch.round_id == SeasonScheduleRound.id)
        .join(SeasonSchedule, SeasonScheduleRound.schedule_id == SeasonSchedule.id)
        .outerjoin(SeasonMatchResult, SeasonMatchResult.match_id == SeasonMatch.id)
        .outerjoin(SeasonResultSubmission, _current_entry())
        .where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
            SeasonMatch.schedule_id == SeasonSchedule.id,
            or_(
                SeasonMatch.bye_user_id.in_(user_ids),
                SeasonMatch.player_one_user_id.in_(user_ids),
                SeasonMatch.player_two_user_id.in_(user_ids),
            ),
        )
    )


def _player_rounds(
    rows: Sequence[Any], user_id: uuid.UUID, reopened: Mapping[uuid.UUID, frozenset[int]]
) -> _PlayerRounds:
    """One player's rounds, from _player_matches rows and _load_reopened_weeks."""
    byes: set[int] = set()
    results: set[int] = set()
    matches: set[int] = set()
    cancelled: set[int] = set()
    starts: dict[int, _MatchStart] = {}
    playoff_starts: dict[int, _MatchStart] = {}
    for row in rows:
        (kind, number, _, is_bye, bye_user_id, one, two, status, result_status, entry_id) = row[:10]
        is_cancelled = status == SeasonMatchStatus.CANCELLED
        regular = kind == SeasonScheduleKind.REGULAR_SEASON
        if is_bye:
            # A cancelled bye gives no pack, so its round counts as one without a match; a
            # playoff bye gives none either.
            if bye_user_id == user_id and regular and not is_cancelled:
                byes.add(number)
            continue
        if user_id not in (one, two):
            continue
        entered = result_status in _FINAL_RESULT or (
            result_status in _ENTERED_RESULT and entry_id is not None
        )
        start = _MatchStart(agreed_date=row[10], agreed_time_at=row[11], entered=entered)
        if not regular:
            if not is_cancelled:
                playoff_starts[number] = start
            continue
        matches.add(number)
        if entered:
            results.add(number)
        if is_cancelled:
            cancelled.add(number)
        else:
            # A moved match can give a player two in one round (#316): the one agreed to start
            # first counts, whatever the row order, and it has started once either is entered.
            other = starts.get(number, start)
            first = min(
                start,
                other,
                key=lambda match: (
                    match.agreed_start is None,
                    match.agreed_start,
                    match.agreed_time_at is None,
                ),
            )
            starts[number] = replace(first, entered=start.entered or other.entered)
    return _PlayerRounds(
        byes=frozenset(byes),
        results=frozenset(results),
        matches=frozenset(matches),
        cancelled=frozenset(cancelled),
        starts=starts,
        first_playoff_match=playoff_starts[min(playoff_starts)] if playoff_starts else None,
        reopened=reopened.get(user_id, frozenset()),
    )


async def _load_reopened_weeks(
    db: CardPoolDbSession, *, season_id: uuid.UUID, user_ids: Collection[uuid.UUID]
) -> dict[uuid.UUID, frozenset[int]]:
    """The stored weeks the commissioner reopened for each of the players (#871)."""
    result = await db.execute(
        select(SeasonWeeklyAddReopening.user_id, SeasonWeeklyAddReopening.week_number).where(
            SeasonWeeklyAddReopening.season_id == season_id,
            SeasonWeeklyAddReopening.user_id.in_(user_ids),
        )
    )
    weeks: defaultdict[uuid.UUID, set[int]] = defaultdict(set)
    for user_id, week_number in result.all():
        weeks[user_id].add(week_number)
    return {user_id: frozenset(numbers) for user_id, numbers in weeks.items()}


async def _load_player_rounds(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
) -> _PlayerRounds:
    """A write that depends on an open week reads this under the owner's intake lock, so the
    commissioner closing the week can't cross it (#871)."""
    result = await db.execute(_player_matches(season_id, (owner_user_id,)))
    reopened = await _load_reopened_weeks(db, season_id=season_id, user_ids=(owner_user_id,))
    return _player_rounds(result.all(), owner_user_id, reopened)


async def weekly_adds_opened_by_result(
    db: CardPoolDbSession,
    *,
    season: Season,
    match: SeasonMatch,
    timestamp: datetime,
) -> dict[uuid.UUID, tuple[int, ...]]:
    """The stored weeks a regular-season match's first entered result opens for each player
    (#451, #527): its own week and every bye week right after it, past rounds without their
    match (AID-329), while they are still open."""
    players = cast(set[uuid.UUID], {match.player_one_user_id, match.player_two_user_id} - {None})
    if season.season_start_date is None or not players:
        return {}
    rows = (await db.execute(_player_matches(season.id, players))).all()
    round_number = next((row[1] for row in rows if row[2] == match.id), None)
    if round_number is None:
        return {}
    reopened = await _load_reopened_weeks(db, season_id=season.id, user_ids=players)
    today = _business_today(timestamp)
    opened: dict[uuid.UUID, tuple[int, ...]] = {}
    for user_id in players:
        rounds = _player_rounds(rows, user_id, reopened)
        weeks = [round_number + 1]
        following = round_number + 1
        while rounds.passes_over(following):
            if following in rounds.byes:
                weeks.append(following + 1)
            following += 1
        # The bye weeks open and lock with the result's week, but each is reopened on its own.
        open_weeks = tuple(
            week
            for week in weeks
            if _week_opened(season=season, rounds=rounds, week_number=week, today=today)
            and not _week_close(season=season, rounds=rounds, week_number=week).locked(timestamp)
        )
        if open_weeks:
            opened[user_id] = open_weeks
    return opened


def _result_packs(winner_user_id: uuid.UUID | None, owner_user_id: uuid.UUID) -> int:
    """An entered result's packs: one for the winner, two for the loser."""
    return 1 if winner_user_id == owner_user_id else 2


def _entered_regular_results(
    season_id: uuid.UUID,
) -> Select[tuple[uuid.UUID | None, uuid.UUID | None, uuid.UUID | None, int]]:
    """The entered results of the published regular season, each with its winner, players and
    round: the results that earn packs, for the Weekly Add, the Card Pool table and Packs
    Remaining alike (#527, D-154). A pending or disputed result counts once its current attempt
    has an entry, with the entry's winner; a cancelled one earns none."""
    return (
        select(
            case(
                (SeasonMatchResult.status.in_(_FINAL_RESULT), SeasonMatchResult.winner_user_id),
                else_=SeasonResultSubmission.winner_user_id,
            ),
            SeasonMatch.player_one_user_id,
            SeasonMatch.player_two_user_id,
            SeasonScheduleRound.round_number,
        )
        .join(SeasonMatch, SeasonMatchResult.match_id == SeasonMatch.id)
        .join(SeasonScheduleRound, SeasonMatch.round_id == SeasonScheduleRound.id)
        .join(SeasonSchedule, SeasonScheduleRound.schedule_id == SeasonSchedule.id)
        .outerjoin(SeasonResultSubmission, _current_entry())
        .where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
            SeasonMatchResult.schedule_id == SeasonSchedule.id,
            SeasonMatch.schedule_id == SeasonSchedule.id,
            SeasonMatchResult.season_id == season_id,
            or_(
                SeasonMatchResult.status.in_(_FINAL_RESULT),
                and_(
                    SeasonMatchResult.status.in_(_ENTERED_RESULT),
                    SeasonResultSubmission.id.is_not(None),
                ),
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
    an entered result's packs and a pack per bye, as the Weekly Add allows them, up to the
    season's packs (#499, #527)."""
    earned = dict.fromkeys(owner_user_ids, season.initial_pack_count)
    results = _entered_regular_results(season.id).where(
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
        _entered_regular_results(season_id).where(
            SeasonScheduleRound.round_number == week_number - 1,
            or_(
                SeasonMatch.player_one_user_id == owner_user_id,
                SeasonMatch.player_two_user_id == owner_user_id,
            ),
        )
    )
    # Every result of the round counts, as in load_packs_earned: a player can have two (#316).
    return sum(_result_packs(row[0], owner_user_id) for row in result.all()) * _PACK_SIZE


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
class _WeeklyIntakeReads:
    """What a player's weeks are worked out from, for all their weeks at once, by stored week."""

    submitted_cards: Mapping[int, int]
    post_match_cards: Mapping[int, int]
    bye_weeks: Collection[int]


async def _load_weekly_intake_reads(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    with_packs: bool,
) -> _WeeklyIntakeReads:
    """with_packs: the results' and byes' packs too, which only an open week's allowance needs."""
    totals = await db.execute(
        select(
            SeasonCardPoolWeeklyIntakeEntry.week_number,
            func.sum(SeasonCardPoolWeeklyIntakeEntry.quantity_delta),
        )
        .where(
            SeasonCardPoolWeeklyIntakeEntry.season_id == season_id,
            SeasonCardPoolWeeklyIntakeEntry.user_id == owner_user_id,
            SeasonCardPoolWeeklyIntakeEntry.entry_type == "player_add",
        )
        .group_by(SeasonCardPoolWeeklyIntakeEntry.week_number)
    )
    post_match_cards: Counter[int] = Counter()
    bye_weeks: set[int] = set()
    if with_packs:
        results = await db.execute(
            _entered_regular_results(season_id).where(
                or_(
                    SeasonMatch.player_one_user_id == owner_user_id,
                    SeasonMatch.player_two_user_id == owner_user_id,
                )
            )
        )
        # Round N's packs are stored week N + 1's, as in _load_post_match_allowance_cards.
        for winner_user_id, _one, _two, round_number in results.all():
            post_match_cards[round_number + 1] += (
                _result_packs(winner_user_id, owner_user_id) * _PACK_SIZE
            )
        byes = await db.execute(
            _regular_byes(season_id).where(SeasonMatch.bye_user_id == owner_user_id)
        )
        bye_weeks = {round_number + 1 for _, round_number in byes.all()}
    return _WeeklyIntakeReads(
        submitted_cards={week_number: int(quantity) for week_number, quantity in totals.all()},
        post_match_cards=post_match_cards,
        bye_weeks=bye_weeks,
    )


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
    reads: _WeeklyIntakeReads | None = None,
) -> WeeklyIntakeAllowance:
    """season_submitted_cards: the owner's season pool total, when the caller has it already.
    reads: the week's other reads, with_packs, when the caller has them for all the weeks."""
    if week_number == 1:
        allowance_cards = season.initial_pack_count * _PACK_SIZE
    elif reads is not None:
        allowance_cards = reads.post_match_cards.get(week_number, 0)
    else:
        allowance_cards = await _load_post_match_allowance_cards(
            db,
            season_id=season.id,
            owner_user_id=owner_user_id,
            week_number=week_number,
        )
    submitted_cards = (
        reads.submitted_cards.get(week_number, 0)
        if reads is not None
        else await _load_weekly_player_intake_total(
            db,
            season_id=season.id,
            owner_user_id=owner_user_id,
            week_number=week_number,
        )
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
    if week_number > 1 and (
        week_number in reads.bye_weeks
        if reads is not None
        else await _has_regular_season_bye(
            db,
            season_id=season.id,
            owner_user_id=owner_user_id,
            round_number=week_number - 1,
        )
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
    """The allowance with the player's open and locked weeks, oldest first (#451, #527)."""
    if season.season_start_date is None:
        return allowance
    rounds = await _load_player_rounds(db, season_id=season.id, owner_user_id=owner_user_id)
    open_weeks, locked_weeks = _weekly_windows(season=season, rounds=rounds, timestamp=timestamp)
    other_open_weeks = {week for week, _ in open_weeks} - {allowance.week_number}
    other_locked_weeks = set(locked_weeks) - {allowance.week_number}
    # One other week reads its own; more share one read of each kind (#551).
    reads = (
        await _load_weekly_intake_reads(
            db,
            season_id=season.id,
            owner_user_id=owner_user_id,
            with_packs=any(week > 1 for week in other_open_weeks),
        )
        if len(other_open_weeks | other_locked_weeks) > 1
        else None
    )
    opened: list[WeeklyIntakeOpenWeek] = []
    for week_number, close in open_weeks:
        week = (
            allowance
            if week_number == allowance.week_number
            else await _weekly_intake_allowance_for_owner(
                db,
                season=season,
                owner_user_id=owner_user_id,
                week_number=week_number,
                season_submitted_cards=allowance.season_submitted_cards,
                reads=reads,
            )
        )
        opened.append(
            WeeklyIntakeOpenWeek(
                week_number=week_number,
                closes_at=close.closes_at,
                closes_with=close.closes_with,
                eligible=week.eligible,
                submitted_cards=week.submitted_cards,
            )
        )
    locked: list[WeeklyIntakeLockedWeek] = []
    for week_number in locked_weeks:
        if week_number == allowance.week_number:
            submitted_cards = allowance.submitted_cards
        elif reads is not None:
            submitted_cards = reads.submitted_cards.get(week_number, 0)
        else:
            submitted_cards = await _load_weekly_player_intake_total(
                db, season_id=season.id, owner_user_id=owner_user_id, week_number=week_number
            )
        locked.append(
            WeeklyIntakeLockedWeek(week_number=week_number, submitted_cards=submitted_cards)
        )
    return replace(allowance, open_weeks=tuple(opened), locked_weeks=tuple(locked))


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
            message="That's more cards than this week's Weekly Add allows.",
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
    adds_to_finish: bool,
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
    # Likewise a finish a later card sync dropped keeps its copies: they can only go down (#920).
    if adds_to_finish:
        _ensure_finish_available(card, finish)


def _ensure_finish_available(card: CardPrinting, finish: CardFinish) -> None:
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
    adds_to_finish: bool,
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
        adds_to_finish=adds_to_finish,
    )
    return card, set_record


async def _load_weekly_add_picks(
    db: CardPoolDbSession, *, season: Season, owner_user_id: uuid.UUID
) -> dict[tuple[uuid.UUID, CardFinish], dict[int, int]]:
    """The owner's picks by week, for each card and finish, over all their weeks."""
    # Net each week on its own, as its saved picks are: one week's removal frees none of another's picks.
    quantity_sum = func.sum(SeasonCardPoolWeeklyIntakeEntry.quantity_delta)
    result = await db.execute(
        select(
            SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
            SeasonCardPoolWeeklyIntakeEntry.finish,
            SeasonCardPoolWeeklyIntakeEntry.week_number,
            quantity_sum,
        )
        .where(
            SeasonCardPoolWeeklyIntakeEntry.season_id == season.id,
            SeasonCardPoolWeeklyIntakeEntry.user_id == owner_user_id,
            SeasonCardPoolWeeklyIntakeEntry.entry_type == "player_add",
        )
        .group_by(
            SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
            SeasonCardPoolWeeklyIntakeEntry.finish,
            SeasonCardPoolWeeklyIntakeEntry.week_number,
        )
        .having(quantity_sum > 0)
    )
    picks: dict[tuple[uuid.UUID, CardFinish], dict[int, int]] = {}
    for card_printing_id, finish, week_number, quantity in result.all():
        picks.setdefault((card_printing_id, finish), {})[week_number] = int(quantity)
    return picks


async def _load_pool_copies(
    db: CardPoolDbSession, *, season: Season, owner_user_id: uuid.UUID
) -> dict[tuple[uuid.UUID, CardFinish], int]:
    """The owner's stored pool copies of each card and finish."""
    result = await db.execute(
        select(
            SeasonCardPoolEntry.card_printing_id,
            SeasonCardPoolEntry.finish,
            SeasonCardPoolEntry.quantity,
        ).where(
            SeasonCardPoolEntry.season_id == season.id,
            SeasonCardPoolEntry.user_id == owner_user_id,
        )
    )
    return {
        (card_printing_id, finish): quantity for card_printing_id, finish, quantity in result.all()
    }


async def _name_printings(
    db: CardPoolDbSession, printings: Collection[tuple[uuid.UUID, CardFinish]]
) -> dict[tuple[uuid.UUID, CardFinish], str]:
    """Each card and finish as a refusal names it, in the names' order."""
    cards = await _load_cards_and_sets(
        db, card_printing_ids={card_printing_id for card_printing_id, _ in printings}
    )
    names = {}
    for card_printing_id, finish in printings:
        card, set_record = cards[card_printing_id]
        printing = f"{set_record.code.upper()} {card.collector_number}, {finish.value}"
        names[card_printing_id, finish] = f"{card.name} ({printing})"
    return dict(sorted(names.items(), key=lambda item: item[1]))


async def _load_open_weekly_add_picks(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
    timestamp: datetime,
) -> tuple[int, int]:
    """The copies of this card and finish the owner's Weekly Adds keep in the pool: their picks in
    the weeks still open, and in all their weeks while one the commissioner reopened lists it, else
    0. That week could otherwise remove another week's copy (AID-857), also once a reset result
    that hides it now is entered again, so this lasts until the commissioner closes it (AID-858)."""
    if season.season_start_date is None:
        # No Weekly Add opens without a start date (see _week_end_date).
        return 0, 0
    # The weeks open now, as _ensure_player_weekly_intake_window_open checks them (#527);
    # catch-up keeps every week up to the current one open.
    rounds = await _load_player_rounds(db, season_id=season.id, owner_user_id=owner_user_id)
    open_weeks, _ = _weekly_windows(season=season, rounds=rounds, timestamp=timestamp)
    all_picks = await _load_weekly_add_picks(db, season=season, owner_user_id=owner_user_id)
    picks = all_picks.get((card_printing_id, finish), {})
    return (
        sum(picks.get(week, 0) for week, _ in open_weeks),
        0 if rounds.reopened.isdisjoint(picks) else sum(picks.values()),
    )


async def _refuse_lowering_below_open_weekly_add_picks(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
    quantity: int,
    timestamp: datetime,
) -> None:
    """A commissioner edit can't take the owner's open Weekly Add picks out of the pool (#537), nor
    any week's picks of a card in a week the commissioner reopened (AID-857).

    The Weekly Add still lists them, and a save without them would find no copies to remove.
    """
    open_picks, reopened_picks = await _load_open_weekly_add_picks(
        db,
        season=season,
        owner_user_id=owner_user_id,
        card_printing_id=card_printing_id,
        finish=finish,
        timestamp=timestamp,
    )
    if quantity < open_picks:
        raise CardPoolValidationError(
            code="card_pool_copies_in_open_weekly_add",
            message="This card is in the player's open Weekly Add; change it there.",
        )
    if quantity < reopened_picks:
        raise CardPoolValidationError(
            code="card_pool_copies_in_open_weekly_add",
            message="This card is in a Weekly Add week that's reopened for this player. Close that "
            "week first, then change the card.",
        )


def _refuse_ended_season(season: Season) -> None:
    """An ended season's pools are history: its cards are the players' Vault copies now (#539)."""
    if season.status in ENDED_SEASON_STATUSES:
        # One code for both ended statuses, the one the Vault's finish change already shows.
        raise CardPoolValidationError(
            code="season_archived",
            message="This season has ended; its pools can't change.",
        )


async def _sync_profile_vault_floor(
    db: CardPoolDbSession,
    *,
    owner_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
    timestamp: datetime,
) -> dict[str, int | str]:
    """Set the Vault row's floor to the season pools' copies in its finish; return the audit metadata."""
    # The row lock first, then the sum in a new statement: under READ COMMITTED the sum then
    # sees whatever the writer we waited for committed, such as another season ending (#277).
    profile_entry = await _load_profile_vault_entry(
        db,
        owner_user_id=owner_user_id,
        card_printing_id=card_printing_id,
        finish=finish,
    )
    season_floor_quantity = await _load_total_season_floor_quantity(
        db,
        owner_user_id=owner_user_id,
        card_printing_id=card_printing_id,
        finish=finish,
    )
    held_personal_quantity, held_floor_quantity = (
        (0, 0)
        if profile_entry is None
        else (profile_entry.personal_quantity, profile_entry.season_floor_quantity)
    )
    # Only a write that raises the floor: lowering copies, a cancel and a season's end must work
    # on a row that is already over the limit (#817).
    if (
        season_floor_quantity > held_floor_quantity
        and held_personal_quantity + season_floor_quantity > MAX_PROFILE_VAULT_QUANTITY
    ):
        card_name = (
            (await db.execute(select(CardPrinting.name).where(CardPrinting.id == card_printing_id)))
            .scalars()
            .first()
        )
        raise CardPoolValidationError(
            code="import_vault_quantity_exceeded",
            message=f"This would put more than {MAX_PROFILE_VAULT_QUANTITY:,} copies of "
            f"{card_name} in one finish in the Vault. Choose fewer copies, or lower the personal "
            "copies in that Vault first (only its owner can). No changes were made.",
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
        if not await _insert_profile_vault_entry(
            db,
            owner_user_id=owner_user_id,
            card_printing_id=card_printing_id,
            finish=finish,
            personal_quantity=0,
            season_floor_quantity=season_floor_quantity,
            timestamp=timestamp,
        ):
            # Another writer added the row after the read above: lock it and sum again, now
            # counting that writer's season copies if it was a pool write too (#639).
            return await _sync_profile_vault_floor(
                db,
                owner_user_id=owner_user_id,
                card_printing_id=card_printing_id,
                finish=finish,
                timestamp=timestamp,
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
    """Make an ended season's pool copies its players' own Vault copies, in their pool finish.

    Call it once, in the transaction that ends the season, after its ended status is flushed,
    so the floor sync no longer counts it. Every card keeps its Vault total and finish (#577);
    the season's pool rows stay as they are for its history.
    """
    season_cards = (
        await db.execute(
            select(
                SeasonCardPoolEntry.user_id,
                SeasonCardPoolEntry.card_printing_id,
                SeasonCardPoolEntry.finish,
                func.sum(SeasonCardPoolEntry.quantity),
            )
            .where(SeasonCardPoolEntry.season_id == season_id)
            .group_by(
                SeasonCardPoolEntry.user_id,
                SeasonCardPoolEntry.card_printing_id,
                SeasonCardPoolEntry.finish,
            )
            .having(func.sum(SeasonCardPoolEntry.quantity) > 0)
        )
    ).all()
    if not season_cards:
        return
    # These players' rows for these cards: a superset of the held keys, in two short lists.
    await _lock_profile_vault_entries(
        db,
        ProfileVaultEntry.user_id.in_({user_id for user_id, _, _, _ in season_cards}),
        ProfileVaultEntry.card_printing_id.in_({card_id for _, card_id, _, _ in season_cards}),
    )
    # shortcut: ~3 queries per (player, card, finish); switch to set-based SQL like migration 0032 if finalize/archive gets slow.
    for owner_user_id, card_printing_id, finish, quantity in season_cards:
        # A new row with the copies, or the copies added to the row there. The insert goes first:
        # a Vault save may add the row after the lock above (#639). Tried again if a later save
        # deletes that row before it is read here.
        while not await _insert_profile_vault_entry(
            db,
            owner_user_id=owner_user_id,
            card_printing_id=card_printing_id,
            finish=finish,
            personal_quantity=int(quantity),
            season_floor_quantity=0,
            timestamp=timestamp,
        ):
            entry = await _load_profile_vault_entry(
                db,
                owner_user_id=owner_user_id,
                card_printing_id=card_printing_id,
                finish=finish,
            )
            if entry is not None:
                entry.personal_quantity += int(quantity)
                break
        await _sync_profile_vault_floor(
            db,
            owner_user_id=owner_user_id,
            card_printing_id=card_printing_id,
            finish=finish,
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
    expected_quantity: int | None,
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
        _refuse_ended_season(season)

        # Whether this adds copies is known once the pool row is read, below.
        card, set_record = await _load_card_for_season(
            db,
            season=season,
            card_printing_id=card_printing_id,
            finish=finish,
            adding=False,
            adds_to_finish=False,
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
        # A page opened before a Weekly Add or another edit, or one that sends no count, would set
        # the pool from an old view and move the wrong copies (#970).
        if expected_quantity != previous_quantity:
            raise CardPoolEntryStaleError()
        if quantity > previous_quantity:
            _ensure_finish_available(card, finish)
            _ensure_card_in_play(card, set_record)
        elif quantity < previous_quantity:
            await _refuse_lowering_below_open_weekly_add_picks(
                db,
                season=season,
                owner_user_id=effective_owner_user_id,
                card_printing_id=card.id,
                finish=finish,
                quantity=quantity,
                timestamp=timestamp,
            )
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
            finish=finish,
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

    The printing and the pool total stay the same, so the allowance and deck ownership (per
    printing) do not change, and season decks need no fitting. The Vault holds season copies in
    their pool finish, so its held copies move too (#577). Returns the from-finish and to-finish
    rows; a row left at 0 copies is deleted, as every pool write deletes it (#335).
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
        _refuse_ended_season(season)
        if quantity < 1 or from_finish is to_finish:
            raise CardPoolValidationError(
                code="invalid_finish_change",
                message="Move at least one copy to a different finish.",
            )
        # Moves copies already held, so a card taken out of play can change finish (D-119);
        # the new finish gets copies, so the printing must list it.
        card, set_record = await _load_card_for_season(
            db,
            season=season,
            card_printing_id=card_printing_id,
            finish=to_finish,
            adding=False,
            adds_to_finish=True,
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
        open_picks, reopened_picks = await _load_open_weekly_add_picks(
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
        if quantity > from_entry.quantity - reopened_picks:
            raise CardPoolValidationError(
                code="card_pool_finish_in_open_weekly_add",
                message="This card is in a Weekly Add week the commissioner reopened. Its finish "
                "can change once they close that week.",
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
        # Both finishes' Vault rows, in id order, as every writer of several Vault rows takes them.
        await _lock_profile_vault_entries(
            db,
            ProfileVaultEntry.user_id == actor_user_id,
            ProfileVaultEntry.card_printing_id == card.id,
        )
        for finish in (from_finish, to_finish):
            await _sync_profile_vault_floor(
                db,
                owner_user_id=actor_user_id,
                card_printing_id=card.id,
                finish=finish,
                timestamp=timestamp,
            )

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
    if season.status in ENDED_SEASON_STATUSES:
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
        # The rows the Season Pool shows, as the deck ownership check counts them (#599).
        .where(*season_pool_row_conditions(season.id), SeasonCardPoolEntry.user_id == owner_user_id)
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
    allowance: WeeklyIntakeAllowance | None = None,
) -> WeeklyIntakeResult:
    """The caller holds the owner's intake lock, so the reads here see every committed intake.

    `adding`: the write raises the printing's total, across finishes (D-119).
    `allowance`: the one the save's last addition returned; without it, an addition reads it.
    """
    card, set_record = await _load_card_for_season(
        db,
        season=season,
        card_printing_id=card_printing_id,
        finish=finish,
        adding=adding,
        adds_to_finish=quantity_delta > 0,
    )
    if entry_type == "player_add" and quantity_delta > 0:
        if allowance is None:
            allowance = await _weekly_intake_allowance_for_owner(
                db,
                season=season,
                owner_user_id=owner_user_id,
                week_number=week_number,
            )
        _validate_allowance_for_delta(allowance=allowance, quantity_delta=quantity_delta)
        # Only the totals move during a save: a bye week's limit leaves the week's own cards out.
        # Every addition counts in both: the season's total leaves out only cards outside the
        # season's sets, which the card check above refuses, and the week's leaves out no addition.
        allowance = replace(
            allowance,
            submitted_cards=allowance.submitted_cards + quantity_delta,
            season_submitted_cards=allowance.season_submitted_cards + quantity_delta,
        )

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
                message="That would take a card's count below 0.",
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
                message="That would take a card's count below 0.",
            )
        if entry_type == "commissioner_adjustment" and quantity_delta < 0:
            await _refuse_lowering_below_open_weekly_add_picks(
                db,
                season=season,
                owner_user_id=owner_user_id,
                card_printing_id=card.id,
                finish=finish,
                quantity=new_quantity,
                timestamp=timestamp,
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
        finish=finish,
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
        allowance=allowance,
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
    cards = await _load_cards_and_sets(
        db, card_printing_ids={card_printing_id for card_printing_id, _ in quantities}
    )
    items: list[WeeklySubmissionItem] = []
    for (card_printing_id, finish), quantity in quantities.items():
        card_pair = cards.get(card_printing_id)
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
        version=weekly_submission_version(quantities),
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


async def _refuse_removing_picks_without_their_copies(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_id: uuid.UUID,
    deltas: list[tuple[tuple[uuid.UUID, CardFinish], int]],
    net_delta_by_card_id: Counter[uuid.UUID],
) -> None:
    """A pool correction or finish change can take a locked week's pick out of the pool, and the
    week can open again by itself. Removing that pick would take another week's copy (AID-860)."""
    removed = {key: -delta for key, delta in deltas if delta < 0}
    if not removed:
        return
    pool = await _load_pool_copies(db, season=season, owner_user_id=owner_user_id)
    picks = {
        key: sum(weeks.values())
        for key, weeks in (
            await _load_weekly_add_picks(db, season=season, owner_user_id=owner_user_id)
        ).items()
    }
    # Over all finishes: a finish change alone must not hold back a pick with a copy in its own.
    spare: Counter[uuid.UUID] = Counter()
    for (card_id, _), copies in pool.items():
        spare[card_id] += copies
    for (card_id, _), copies in picks.items():
        spare[card_id] -= copies
    refused = {
        card_id
        for (card_id, finish), copies in removed.items()
        if (net_delta_by_card_id[card_id] < 0 and spare[card_id] < 0)
        or pool.get((card_id, finish), 0) < copies
    }
    if not refused:
        return
    names = await _name_printings(
        db,
        [key for key, copies in picks.items() if key[0] in refused and pool.get(key, 0) < copies],
    )
    missing = " and ".join(name for (card_id, _), name in names.items() if spare[card_id] < 0)
    refinished = " and ".join(name for (card_id, _), name in names.items() if spare[card_id] >= 0)
    reasons = []
    if missing:
        reasons.append(
            f"Your Season Pool has fewer copies of {missing} than your Weekly Adds list. Ask the "
            "commissioner to put the missing copies back in Card pool corrections, then change or "
            "remove the pick."
        )
    if refinished:
        reasons.append(
            f"Your Season Pool now has copies of {refinished} in another finish. Change the finish "
            "back there, then change or remove the pick."
        )
    raise CardPoolValidationError(code="weekly_add_picks_not_in_pool", message=" ".join(reasons))


async def upsert_weekly_submission(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    week_number: int,
    items: list[dict[str, object]],
    version: str | None,
    request_id: str | None = None,
    now: datetime | None = None,
) -> WeeklySubmission:
    """Replace the caller's picks for the week with `items`.

    `version` is the version of the picks the list was built on. If the saved picks have changed
    since, or a page sends none, a list that differs from them is refused: it would take out
    every pick it doesn't know (#809).
    """
    timestamp = now or utc_now()
    try:
        _validate_week_number(week_number)
        season = await _load_season(db, season_id=season_id, for_share=True)
        if season is None:
            raise CardPoolNotFoundError()
        # The caller's own Weekly Add only (D-189): an admin outside the season has none here.
        if await _load_active_membership(db, season_id=season.id, user_id=actor_user_id) is None:
            raise CardPoolNotFoundError()
        # Before reading the saved picks, so two saves at once never diff against the same
        # ones and record the change twice (#405).
        await _lock_owner_intake(db, season_id=season.id, owner_user_id=actor_user_id)
        _ensure_player_weekly_intake_window_open(
            season=season,
            rounds=await _load_player_rounds(db, season_id=season.id, owner_user_id=actor_user_id),
            week_number=week_number,
            timestamp=timestamp,
        )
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
        changed_keys = {key for key, delta in deltas if delta != 0}
        # A list equal to the saved picks changes nothing, so a repeated save stays safe (#405).
        if changed_keys and version != weekly_submission_version(existing):
            raise WeeklySubmissionStaleError()
        changed_card_ids = {card_id for card_id, _ in changed_keys}
        # A pick moved to another finish leaves its printing's total as it was (D-119).
        net_delta_by_card_id: Counter[uuid.UUID] = Counter()
        for (card_id, _), delta in deltas:
            net_delta_by_card_id[card_id] += delta
        await _refuse_removing_picks_without_their_copies(
            db,
            season=season,
            owner_user_id=actor_user_id,
            deltas=deltas,
            net_delta_by_card_id=net_delta_by_card_id,
        )
        # One Vault row per printing and finish (#577): two finishes of one card are two rows.
        if len(changed_keys) > 1:
            # The Season (share) and the owner intake lock are held from above, as a single
            # intake takes them before its Vault row; then the Vault rows in id order.
            await _lock_profile_vault_entries(
                db,
                ProfileVaultEntry.user_id == actor_user_id,
                ProfileVaultEntry.card_printing_id.in_(changed_card_ids),
            )
        # Removals first, so the first addition reads the totals they left (#551).
        allowance: WeeklyIntakeAllowance | None = None
        for (card_printing_id, finish), quantity_delta in sorted(
            deltas,
            key=lambda value: (value[1] > 0, str(value[0][0]), value[0][1].value),
        ):
            if quantity_delta == 0:
                continue
            recorded = await _record_weekly_intake_for_owner(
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
                allowance=allowance,
            )
            allowance = recorded.allowance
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
        # Removals and swaps go through the Weekly Add, among the open week's picks (#329, #581).
        if quantity_delta < 1:
            raise CardPoolValidationError(
                code="weekly_intake_quantity_must_be_positive",
                message="Weekly intake can only add cards.",
            )
        season = await _load_season(db, season_id=season_id, for_share=True)
        if season is None:
            raise CardPoolNotFoundError()
        # The caller's own pool only (D-189): an admin outside the season has none here.
        if await _load_active_membership(db, season_id=season.id, user_id=actor_user_id) is None:
            raise CardPoolNotFoundError()
        await _lock_owner_intake(db, season_id=season.id, owner_user_id=actor_user_id)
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
            # One finish of one printing, only added: it raises the printing's total.
            adding=True,
        )
        await _fit_owner_season_decks_to_pool(
            db,
            season=season,
            owner_user_id=actor_user_id,
            actor_user_id=actor_user_id,
            added_card_printing_ids={result.card.id},
            request_id=request_id,
            timestamp=timestamp,
        )
        await db.commit()
        return result
    except Exception:
        await db.rollback()
        raise


async def _require_weekly_add_manager(
    db: CardPoolDbSession,
    *,
    season: Season,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    owner_user_id: uuid.UUID | None,
) -> None:
    """Only the season's commissioners and Admins manage its players' Weekly Adds, and only an
    Admin a commissioner's, their own included."""
    actor_membership = await _require_member_or_admin(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    owner_membership = None
    if owner_user_id is not None:
        owner_membership = await _load_active_membership(
            db,
            season_id=season.id,
            user_id=owner_user_id,
        )
        if owner_membership is None:
            raise CardPoolNotFoundError()
    if _is_admin(actor_global_roles):
        return
    if actor_membership is None or actor_membership.role is not SeasonParticipantRole.COMMISSIONER:
        raise CardPoolForbiddenError()
    if owner_membership is not None and owner_membership.role is SeasonParticipantRole.COMMISSIONER:
        raise CardPoolForbiddenError()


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
        await _require_weekly_add_manager(
            db,
            season=season,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
            owner_user_id=owner_user_id,
        )
        _refuse_ended_season(season)
        await _lock_owner_intake(db, season_id=season.id, owner_user_id=owner_user_id)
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
class WeeklyAddReopeningResult:
    owner: User
    week_number: int
    reopened_at: datetime


@dataclass(frozen=True)
class WeeklyAddReopenings:
    """The season's reopened weeks, oldest first, and the chosen player's locked weeks: the ones
    a commissioner can reopen (#871)."""

    season_id: uuid.UUID
    reopenings: tuple[WeeklyAddReopeningResult, ...] = ()
    locked_weeks: tuple[int, ...] = ()


async def _weekly_add_reopenings(
    db: CardPoolDbSession, *, season: Season, locked_weeks: Sequence[int] = ()
) -> WeeklyAddReopenings:
    result = await db.execute(
        select(SeasonWeeklyAddReopening, User)
        .join(User, User.id == SeasonWeeklyAddReopening.user_id)
        # A player who left the season has no Weekly Add to close.
        .join(
            SeasonParticipant,
            and_(
                SeasonParticipant.season_id == SeasonWeeklyAddReopening.season_id,
                SeasonParticipant.user_id == SeasonWeeklyAddReopening.user_id,
                SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
            ),
        )
        .where(SeasonWeeklyAddReopening.season_id == season.id)
        .order_by(
            SeasonWeeklyAddReopening.reopened_at,
            SeasonWeeklyAddReopening.week_number,
            SeasonWeeklyAddReopening.id,
        )
    )
    return WeeklyAddReopenings(
        season_id=season.id,
        reopenings=tuple(
            WeeklyAddReopeningResult(
                owner=owner, week_number=row.week_number, reopened_at=row.reopened_at
            )
            for row, owner in result.all()
        ),
        locked_weeks=tuple(locked_weeks),
    )


async def list_weekly_add_reopenings(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    owner_user_id: uuid.UUID | None = None,
    now: datetime | None = None,
) -> WeeklyAddReopenings:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise CardPoolNotFoundError()
    await _require_weekly_add_manager(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
        owner_user_id=owner_user_id,
    )
    if season.status in ENDED_SEASON_STATUSES:
        # Its weeks are all closed for good.
        return WeeklyAddReopenings(season_id=season.id)
    locked_weeks: list[int] = []
    if owner_user_id is not None:
        rounds = await _load_player_rounds(db, season_id=season.id, owner_user_id=owner_user_id)
        _, locked_weeks = _weekly_windows(season=season, rounds=rounds, timestamp=now or utc_now())
    return await _weekly_add_reopenings(db, season=season, locked_weeks=locked_weeks)


async def _load_season_to_change_weekly_adds(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
    owner_user_id: uuid.UUID,
) -> Season:
    """The season a commissioner reopens or closes a player's week in. It holds the locks of a
    save by that player, so neither crosses the other."""
    season = await _load_season(db, season_id=season_id, for_share=True)
    if season is None:
        raise CardPoolNotFoundError()
    await _require_weekly_add_manager(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
        owner_user_id=owner_user_id,
    )
    _refuse_ended_season(season)
    await _lock_owner_intake(db, season_id=season.id, owner_user_id=owner_user_id)
    return season


async def _record_weekly_add_reopening(
    db: CardPoolDbSession,
    *,
    season: Season,
    reopening_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    week_number: int,
    event: Literal["reopen", "close"],
    request_id: str | None,
    notify: bool,
) -> None:
    """Audits a week reopened or closed, and tells its player."""
    metadata: dict[str, object] = {"week_number": week_number}
    await write_audit_event(
        db,
        action=f"card_pool.weekly_add_{event}",
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=actor_user_id,
        resource_type="season_weekly_add_reopening",
        resource_id=reopening_id,
        season_id=season.id,
        request_id=request_id,
        metadata={"owner_user_id": str(owner_user_id), **metadata},
    )
    if not notify:
        return
    # Stored week 1 is Pre-Week 1; stored week N + 1 is Week N.
    week = "Pre-Week 1" if week_number == 1 else f"Week {week_number - 1}"
    if event == "reopen":
        title = "Weekly Add reopened"
        body = f"Your {week} Weekly Add is open again, until the commissioner closes it."
    else:
        title = "Weekly Add closed"
        body = (
            f"Your {week} Weekly Add is closed again. The cards you saved stay in your Season Pool."
        )
    await _notify_user(
        db,
        user_id=owner_user_id,
        season_id=season.id,
        actor_user_id=actor_user_id,
        notification_type=NotificationType.WEEKLY_ADD_REOPENED,
        title=title,
        body=body,
        resource_type="season",
        resource_id=season.id,
        metadata=metadata,
    )


async def _refuse_reopening_without_its_picks_in_pool(
    db: CardPoolDbSession, *, season: Season, owner_user_id: uuid.UUID, week_number: int
) -> None:
    """A pool correction or finish change can take a locked week's picks out of the pool. Open
    again, the week could then remove another week's copy, so the pool needs a copy for every
    week's pick of the week's cards first (AID-856)."""
    picks = await _load_weekly_add_picks(db, season=season, owner_user_id=owner_user_id)
    pool = await _load_pool_copies(db, season=season, owner_user_id=owner_user_id)
    missing = {
        key: sum(weeks.values()) - pool.get(key, 0)
        for key, weeks in picks.items()
        if week_number in weeks and sum(weeks.values()) > pool.get(key, 0)
    }
    if not missing:
        return
    names = await _name_printings(db, missing)
    short = "; ".join(f"{name} is missing {missing[key]}" for key, name in names.items())
    raise CardPoolValidationError(
        code="weekly_add_picks_not_in_pool",
        message="This player's pool has fewer copies than their saved Weekly Adds: "
        f"{short}. Put the copies back in Card pool corrections, or have the "
        "player change the finish back, then reopen the week.",
    )


async def reopen_weekly_add_week(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    owner_user_id: uuid.UUID,
    week_number: int,
    request_id: str | None = None,
    now: datetime | None = None,
) -> WeeklyAddReopenings:
    """Opens a player's locked week again, until close_weekly_add_week (#871)."""
    timestamp = now or utc_now()
    try:
        _validate_week_number(week_number)
        season = await _load_season_to_change_weekly_adds(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
            owner_user_id=owner_user_id,
        )
        rounds = await _load_player_rounds(db, season_id=season.id, owner_user_id=owner_user_id)
        open_weeks, locked_weeks = _weekly_windows(
            season=season, rounds=rounds, timestamp=timestamp
        )
        if any(week == week_number for week, _ in open_weeks):
            raise CardPoolValidationError(
                code="weekly_add_already_open",
                message="This player's Weekly Add for that week is already open.",
            )
        if week_number not in locked_weeks:
            raise CardPoolValidationError(
                code="weekly_intake_not_open",
                message="This week's Weekly Add is not open yet.",
            )
        await _refuse_reopening_without_its_picks_in_pool(
            db, season=season, owner_user_id=owner_user_id, week_number=week_number
        )
        reopening = SeasonWeeklyAddReopening(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=owner_user_id,
            week_number=week_number,
            reopened_by_user_id=actor_user_id,
            reopened_at=timestamp,
        )
        db.add(reopening)
        await db.flush()
        await _record_weekly_add_reopening(
            db,
            season=season,
            reopening_id=reopening.id,
            actor_user_id=actor_user_id,
            owner_user_id=owner_user_id,
            week_number=week_number,
            event="reopen",
            request_id=request_id,
            notify=True,
        )
        result = await _weekly_add_reopenings(
            db, season=season, locked_weeks=[week for week in locked_weeks if week != week_number]
        )
        await db.commit()
        return result
    except Exception:
        await db.rollback()
        raise


async def close_weekly_add_week(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    owner_user_id: uuid.UUID,
    week_number: int,
    request_id: str | None = None,
    now: datetime | None = None,
) -> WeeklyAddReopenings:
    """Closes a week reopen_weekly_add_week opened; what the player saved stays (#871)."""
    timestamp = now or utc_now()
    try:
        _validate_week_number(week_number)
        season = await _load_season_to_change_weekly_adds(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
            owner_user_id=owner_user_id,
        )
        deleted = await db.execute(
            delete(SeasonWeeklyAddReopening)
            .where(
                SeasonWeeklyAddReopening.season_id == season.id,
                SeasonWeeklyAddReopening.user_id == owner_user_id,
                SeasonWeeklyAddReopening.week_number == week_number,
            )
            .returning(SeasonWeeklyAddReopening.id)
        )
        reopening_id = cast(uuid.UUID | None, deleted.scalars().first())
        if reopening_id is None:
            raise CardPoolValidationError(
                code="weekly_add_not_reopened",
                message="This player's Weekly Add for that week isn't reopened, so there's "
                "nothing to close.",
            )
        # The week as it stands without the reopening: it stays open if the match that locked it
        # was cancelled or moved meanwhile, and the player then hears nothing.
        rounds = await _load_player_rounds(db, season_id=season.id, owner_user_id=owner_user_id)
        _, locked_weeks = _weekly_windows(season=season, rounds=rounds, timestamp=timestamp)
        await _record_weekly_add_reopening(
            db,
            season=season,
            reopening_id=reopening_id,
            actor_user_id=actor_user_id,
            owner_user_id=owner_user_id,
            week_number=week_number,
            event="close",
            request_id=request_id,
            notify=week_number in locked_weeks,
        )
        result = await _weekly_add_reopenings(db, season=season, locked_weeks=locked_weeks)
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


# Copies of one owner's printing in one finish.
_PoolCopyKey = tuple[uuid.UUID, uuid.UUID, CardFinish]


def _stored_pool_quantities(
    season_id: uuid.UUID, owner_user_ids: Collection[uuid.UUID]
) -> Select[tuple[uuid.UUID, uuid.UUID, CardFinish, int]]:
    # The stored rows list_card_pool reads; included basic lands never count (#333).
    return (
        select(
            SeasonCardPoolEntry.user_id,
            SeasonCardPoolEntry.card_printing_id,
            SeasonCardPoolEntry.finish,
            SeasonCardPoolEntry.quantity,
        )
        .join(CardPrinting, SeasonCardPoolEntry.card_printing_id == CardPrinting.id)
        .where(
            *season_pool_row_conditions(season_id),
            SeasonCardPoolEntry.user_id.in_(owner_user_ids),
        )
    )


@dataclass(frozen=True)
class _PastWeekPool:
    copies: dict[_PoolCopyKey, int]
    stored: dict[_PoolCopyKey, tuple[uuid.UUID, datetime, datetime]]


async def _past_week_pool(
    db: CardPoolDbSession,
    *,
    season: Season,
    owner_user_ids: Collection[uuid.UUID],
    week: int | None,
    now: datetime | None,
) -> _PastWeekPool | None:
    """Copies as of Week `week` (a round number); None for today's pools.

    The current week is the latest round started by the league's today (#514), not the
    calendar's Weekly Add week: a result opens the next Weekly Add before the calendar does
    (#527, #655). From it on, today's pools keep any early bye-week adds (AID-391). The pool
    list and the Card Pool table both read this, so a pool's count is its table Total.
    """
    if week is None:
        return None
    rounds = await db.execute(
        select(SeasonScheduleRound)
        .join(SeasonSchedule, SeasonScheduleRound.schedule_id == SeasonSchedule.id)
        .where(
            SeasonSchedule.season_id == season.id,
            SeasonSchedule.kind == SeasonScheduleKind.REGULAR_SEASON,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
        )
    )
    current_round = _current_round(tuple(rounds.scalars().all()), now=now)
    if current_round is None or week >= current_round.round_number:
        return None
    stored = _stored_pool_quantities(season.id, owner_user_ids)
    # Week N's Weekly Add is stored week N + 1 (#451). A commissioner's direct edit records no
    # week, so it stays in every week.
    later = (
        select(
            SeasonCardPoolWeeklyIntakeEntry.user_id,
            SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
            SeasonCardPoolWeeklyIntakeEntry.finish,
            -func.sum(SeasonCardPoolWeeklyIntakeEntry.quantity_delta),
        )
        .join(CardPrinting, SeasonCardPoolWeeklyIntakeEntry.card_printing_id == CardPrinting.id)
        .where(
            SeasonCardPoolWeeklyIntakeEntry.season_id == season.id,
            SeasonCardPoolWeeklyIntakeEntry.user_id.in_(owner_user_ids),
            SeasonCardPoolWeeklyIntakeEntry.week_number > week + 1,
            CardPrinting.set_id.in_(season_set_ids(season.id)),
        )
        .group_by(
            SeasonCardPoolWeeklyIntakeEntry.user_id,
            SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
            SeasonCardPoolWeeklyIntakeEntry.finish,
        )
    )
    # One statement sees both sides of a Weekly Add at the same READ COMMITTED snapshot.
    # UNION ALL also keeps changes to a printing that no longer has a stored row.
    snapshot = await db.execute(
        stored.add_columns(
            SeasonCardPoolEntry.id, SeasonCardPoolEntry.created_at, SeasonCardPoolEntry.updated_at
        ).union_all(later.add_columns(literal(None), literal(None), literal(None)))
    )
    by_printing: defaultdict[tuple[uuid.UUID, uuid.UUID], Counter[CardFinish]] = defaultdict(
        Counter
    )
    entries = {}
    for owner, printing, finish, quantity, entry_id, created, updated in snapshot.all():
        by_printing[owner, printing][finish] += quantity
        if entry_id is not None:
            entries[owner, printing, finish] = (entry_id, created, updated)
    return _PastWeekPool(_pool_copies_as_of_week(by_printing), entries)


def _pool_copies_as_of_week(
    by_printing: Mapping[tuple[uuid.UUID, uuid.UUID], Counter[CardFinish]],
) -> dict[_PoolCopyKey, int]:
    """Today's copies with the later weeks' changes taken back, by printing.

    A later finish change keeps a printing's total (#334, D-119), so a finish a later Weekly
    Add named can have fewer copies now than it added: no finish goes below 0, and the copies
    it is short come back from the printing's other finishes. A printing at 0 or below (a later
    commissioner edit took more out than its later weeks added) is left out.
    """
    as_of: dict[_PoolCopyKey, int] = {}
    for (owner, printing), finishes in by_printing.items():
        short = -sum(quantity for quantity in finishes.values() if quantity < 0)
        for finish in CardFinish:
            quantity = max(finishes[finish], 0)
            taken = min(quantity, short)
            short -= taken
            if quantity > taken:
                as_of[owner, printing, finish] = quantity - taken
    return as_of


async def _card_pool_rows_as_of_week(
    db: CardPoolDbSession,
    *,
    pool: _PastWeekPool,
    owner_membership: SeasonParticipant,
) -> list[tuple[SeasonCardPoolEntry, CardPrinting, ScryfallSet]]:
    """One owner's stored rows as of a week, in list_card_pool's order. Each is a transient
    row, never added to the session, so the stored rows never change."""
    if not pool.copies:
        return []
    result = await db.execute(
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(CardPrinting.id.in_({printing for _, printing, _ in pool.copies}))
    )
    cards = {card.id: (card, set_record) for card, set_record in result.all()}
    rows: list[tuple[SeasonCardPoolEntry, CardPrinting, ScryfallSet]] = []
    for (owner, printing, finish), quantity in pool.copies.items():
        stored = pool.stored.get((owner, printing, finish))
        if stored is not None:
            entry_id, created, updated = stored
        else:
            entry_id = uuid.uuid5(
                owner_membership.season_id, f"pool-week:{owner}:{printing}:{finish}"
            )
            created = updated = owner_membership.joined_at
        entry = SeasonCardPoolEntry(
            id=entry_id,
            season_id=owner_membership.season_id,
            user_id=owner,
            card_printing_id=printing,
            finish=finish,
            quantity=quantity,
            created_at=created,
            updated_at=updated,
        )
        rows.append((entry, *cards[printing]))
    finishes = list(CardFinish)
    rows.sort(
        key=lambda row: (
            row[1].search_name,
            row[1].collector_number,
            finishes.index(row[0].finish),
            row[0].id,
        )
    )
    return rows


async def list_card_pool(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    limit: int,
    offset: int,
    week: int | None = None,
    now: datetime | None = None,
) -> CardPoolPage:
    """One owner's pool, a page at a time: as of Week `week` (a round number) before the
    Season page's current week, or today from it on and without one (#655)."""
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
    stored_rows = (
        select(SeasonCardPoolEntry, CardPrinting, ScryfallSet)
        .join(CardPrinting, SeasonCardPoolEntry.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(*stored_row_conditions)
        # A foil and a non-foil of one printing tie on the card keys; paging needs a unique last key.
        .order_by(
            CardPrinting.search_name.asc(),
            CardPrinting.collector_number.asc(),
            SeasonCardPoolEntry.finish.asc(),
            SeasonCardPoolEntry.id.asc(),
        )
    )
    past_pool = await _past_week_pool(
        db, season=season, owner_user_ids=(owner_user_id,), week=week, now=now
    )
    week_row_count: int | None = None
    if past_pool is None:
        result = await db.execute(stored_rows.limit(limit + 1).offset(offset))
        rows = cast(list[tuple[SeasonCardPoolEntry, CardPrinting, ScryfallSet]], result.all())
    else:
        # As of a week, the whole pool is worked out, then paged.
        week_rows = await _card_pool_rows_as_of_week(
            db, pool=past_pool, owner_membership=owner_membership
        )
        week_row_count = len(week_rows)
        rows = week_rows[offset : offset + limit + 1]
    page_rows = rows[:limit]
    results = [
        CardPoolEntryResult(entry=entry, card=card, set_record=set_record)
        for entry, card, set_record in page_rows
    ]
    has_more = len(rows) > limit
    if not has_more:
        # The included basic lands follow the stored rows (#333). A page past the stored
        # rows needs their count to know where it starts in the included copies.
        if week_row_count is not None:
            stored_row_count = week_row_count
        elif rows or offset == 0:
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
    the actor read: as of Week `week` (a round number) before the Season page's current week,
    or today from it on and without one (#499, #655)."""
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
    past_pool = await _past_week_pool(
        db, season=season, owner_user_ids=owner_ids, week=week, now=now
    )
    if past_pool is not None:
        copies = past_pool.copies
    else:
        pool_rows = await db.execute(_stored_pool_quantities(season.id, owner_ids))
        copies = {
            (owner, printing, finish): quantity
            for owner, printing, finish, quantity in pool_rows.all()
        }
    rarity_rows = await db.execute(
        select(CardPrinting.id, func.lower(CardPrinting.rarity)).where(
            CardPrinting.id.in_({printing for _, printing, _ in copies})
        )
    )
    rarities = {printing: rarity for printing, rarity in rarity_rows.all()}
    counts: dict[uuid.UUID, Counter[str]] = {owner_id: Counter() for owner_id in owner_ids}
    for (owner_id, printing_id, _), quantity in copies.items():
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
    "WeeklyAddCloses",
    "WeeklyAddReopeningResult",
    "WeeklyAddReopenings",
    "WeeklyIntakeAllowance",
    "WeeklyIntakeLockedWeek",
    "WeeklyIntakeOpenWeek",
    "WeeklyIntakeResult",
    "change_card_pool_finish",
    "close_weekly_add_week",
    "get_weekly_add_import_set_ids",
    "get_weekly_intake_allowance",
    "list_card_pool",
    "list_card_pool_breakdown",
    "list_weekly_add_reopenings",
    "load_packs_earned",
    "load_season_card_allowance",
    "load_season_pool_card_names",
    "record_commissioner_weekly_adjustment",
    "record_weekly_intake",
    "reopen_weekly_add_week",
    "update_card_pool_entry",
    "weekly_adds_opened_by_result",
]
