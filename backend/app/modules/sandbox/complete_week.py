from __future__ import annotations

import logging
import uuid
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import cast

from sqlalchemy import select

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.sandbox import services as sandbox_services
from app.modules.sandbox.seasons import ONE_DAY, _playoff_end_date, current_week
from app.modules.sandbox.week_adds import (
    SandboxDeckOutcome,
    WeekAddsOutcome,
    fill_weekly_adds,
    update_sandbox_deck,
)
from app.modules.sandbox.week_results import _current_round_id, report_week_results
from app.modules.seasons.dashboard import _load_schedule_rounds
from app.modules.seasons.models import (
    Season,
    SeasonParticipant,
    SeasonParticipantStatus,
    SeasonPlayoffBracketStatus,
    SeasonScheduleKind,
)
from app.modules.seasons.playoffs import _load_bracket
from app.modules.seasons.results import _load_published_schedule
from app.modules.seasons.shared import (
    SeasonDbSession,
    _business_today,
    _lifecycle_state,
    _participant_counts_as_member,
)
from app.modules.users.models import User

logger = logging.getLogger(__name__)

# What to do first in a phase that has no week to complete.
NEXT_STEP_BY_PHASE = {
    "draft": "Publish the season, then jump to Season start.",
    "published_incomplete": "Set the season dates, then jump to Season start.",
    "scheduled": "Jump to Season start.",
    # The regular season, when no published schedule has a round for the current week.
    "regular_season": "Generate and publish the regular-season schedule, then complete this week.",
    "pre_playoffs": "Generate and publish the playoff bracket, then jump to Playoffs start.",
    "archive_ready": "Archive the season.",
    "archive_overdue": "Archive the season.",
    "archived": "The season is archived.",
}


class SandboxSeasonNotFoundError(LookupError):
    pass


class SandboxWeekNotAvailableError(Exception):
    def __init__(self, next_step: str) -> None:
        super().__init__(next_step)
        self.next_step = next_step


@dataclass(frozen=True, kw_only=True)
class CompletedPlayer:
    user_id: uuid.UUID
    username: str
    cards_added: int
    # None in the playoffs, which have no weekly adds or deck step.
    remaining_allowance: int | None
    deck_card_count: int | None
    matches_reported: int
    errors: tuple[str, ...]


@dataclass(frozen=True, kw_only=True)
class OpenMatch:
    match_id: uuid.UUID
    reason: str  # "excluded_player", "no_sandbox_deck", "disputed" or "error"
    error_code: str | None = None


@dataclass(frozen=True, kw_only=True)
class CompleteWeekOutcome:
    phase: str
    week_completed: int | None
    sandbox_date: date
    # False when failed work held the clock (a retry runs the same week), or nothing is next.
    clock_advanced: bool
    playoffs_finalized: bool
    players: tuple[CompletedPlayer, ...]
    open_matches: tuple[OpenMatch, ...]


async def _next_step(db: SeasonDbSession, *, season_id: uuid.UUID, phase: str) -> str:
    if phase == "pre_playoffs":
        bracket = await _load_bracket(db, season_id=season_id)
        if bracket is not None and bracket.status is not SeasonPlayoffBracketStatus.DRAFT:
            return "Jump to Playoffs start."
    return NEXT_STEP_BY_PHASE.get(phase, "Jump to Season start.")


async def _active_players(db: SeasonDbSession, *, season: Season) -> list[tuple[uuid.UUID, str]]:
    result = await db.execute(
        select(SeasonParticipant, User.username)
        .join(User, User.id == SeasonParticipant.user_id)
        .where(
            SeasonParticipant.season_id == season.id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(User.username)
    )
    return [
        (participant.user_id, username)
        for participant, username in cast(list[tuple[SeasonParticipant, str]], result.all())
        if _participant_counts_as_member(season, participant)
    ]


async def _next_playoff_date(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    today: date,
    archive_ready_date: date | None,
) -> date | None:
    """The archive-ready date once the bracket is final, else the next round's start date."""
    bracket = await _load_bracket(db, season_id=season_id)
    if bracket is not None and bracket.status is SeasonPlayoffBracketStatus.FINALIZED:
        return archive_ready_date
    schedule = await _load_published_schedule(
        db, season_id=season_id, kind=SeasonScheduleKind.PLAYOFF
    )
    if schedule is None:
        return None
    rounds = await _load_schedule_rounds(db, schedule_id=schedule.id)
    return min(
        (
            round_record.round_start_date
            for round_record in rounds
            if round_record.round_start_date is not None and round_record.round_start_date > today
        ),
        default=None,
    )


async def complete_week(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    include_current_user: bool,
    request_id: str | None,
    now: datetime | None = None,
) -> CompleteWeekOutcome:
    """Finishes the season's current week, then moves the sandbox clock past it.

    Regular season, for each active player except the caller (unless included): the week's
    adds, then the "Sandbox Deck", then the week's matches with those decks; then the clock
    jumps to the next week, or to the day after the season's end date after the last week.
    A player whose pool is too small for a deck (not_enough_cards) plays without one; a
    match where a player has no Sandbox Deck from this run for any other reason stays open.
    Playoffs: the ready round is played, then the clock jumps to the next round's date, or
    to the archive-ready date once the bracket is final. Each step uses the real services,
    which commit as they go, so one player's failure does not undo the others' work.

    Failed work (an adds error, a deck error other than not_enough_cards, a failed side)
    holds the clock, so a retry runs the same week and reuses what was committed. Each call
    past the 404 and 409 checks writes one sandbox.week_completed audit row: with the clock
    move when it moves, FAILED when failed work held the clock or a step raised.
    """
    now = now or utc_now()
    result = await db.execute(select(Season).where(Season.id == season_id))
    season = cast(Season | None, result.scalars().first())
    if season is None:
        raise SandboxSeasonNotFoundError()
    phase = _lifecycle_state(season, now=now).phase
    if phase not in ("regular_season", "playoffs"):
        raise SandboxWeekNotAvailableError(await _next_step(db, season_id=season_id, phase=phase))
    if phase == "playoffs":
        bracket = await _load_bracket(db, season_id=season_id)
        # Nothing to play yet; this never generates or publishes a bracket.
        if bracket is None or bracket.status is SeasonPlayoffBracketStatus.DRAFT:
            raise SandboxWeekNotAvailableError(NEXT_STEP_BY_PHASE["pre_playoffs"])
    else:
        # The phase follows the dates alone: a published season may have no schedule yet.
        schedule = await _load_published_schedule(
            db, season_id=season_id, kind=SeasonScheduleKind.REGULAR_SEASON
        )
        if (
            schedule is None
            or await _current_round_id(db, season=season, schedule_id=schedule.id, now=now) is None
        ):
            raise SandboxWeekNotAvailableError(NEXT_STEP_BY_PHASE["regular_season"])
    # Plain values from here on: a failed service call rolls back and expires loaded rows.
    week = current_week(season, now=now)
    start, end = season.season_start_date, season.season_end_date
    playoff_end = _playoff_end_date(season)
    today = _business_today(now)
    excluded: set[uuid.UUID] = set() if include_current_user else {actor_user_id}
    players = [
        (user_id, username)
        for user_id, username in await _active_players(db, season=season)
        if user_id not in excluded
    ]

    async def audit_call(outcome: AuditOutcome, metadata: dict[str, object]) -> None:
        await write_audit_event(
            db,
            action="sandbox.week_completed",
            outcome=outcome,
            actor_user_id=actor_user_id,
            resource_type="season",
            resource_id=season_id,
            season_id=season_id,
            request_id=request_id,
            metadata={
                "phase": phase,
                "week_completed": week,
                "include_current_user": include_current_user,
                **metadata,
            },
        )

    try:
        adds: dict[uuid.UUID, WeekAddsOutcome] = {}
        decks: dict[uuid.UUID, SandboxDeckOutcome] = {}
        if week is not None:
            for user_id, _ in players:
                adds[user_id] = await fill_weekly_adds(
                    db,
                    season_id=season_id,
                    user_id=user_id,
                    week_number=week,
                    request_id=request_id,
                    now=now,
                )
                decks[user_id] = await update_sandbox_deck(
                    db, season_id=season_id, user_id=user_id, request_id=request_id, now=now
                )
        results = await report_week_results(
            db,
            season_id=season_id,
            excluded_user_ids=excluded,
            # Only decks saved in this run; the playoffs have no deck step. A player short of
            # cards plays without a deck (None); another deck error leaves their matches open.
            season_deck_ids=(
                {
                    user_id: None if deck.error_code else deck.deck_id
                    for user_id, deck in decks.items()
                    if (deck.deck_id is not None and deck.error_code is None)
                    or deck.error_code == "not_enough_cards"
                }
                if week is not None
                else None
            ),
            request_id=request_id,
            now=now,
        )
        # not_enough_cards, exclusions and a used-up allowance do not hold the clock.
        held = (
            bool(results.failed_matches)
            or any(add.error_code for add in adds.values())
            or any(deck.error_code not in (None, "not_enough_cards") for deck in decks.values())
        )
        jump_to: date | None = None
        if not held and week is not None and start is not None and end is not None:
            next_week_start = start + timedelta(weeks=week)
            jump_to = next_week_start if next_week_start <= end else end + ONE_DAY
        elif not held:
            jump_to = await _next_playoff_date(
                db,
                season_id=season_id,
                today=today,
                archive_ready_date=playoff_end + ONE_DAY if playoff_end is not None else None,
            )

        reported = Counter(user_id for _, user_id in results.submissions)
        match_errors: defaultdict[uuid.UUID, list[str]] = defaultdict(list)
        for _, user_id, code in results.failed_matches:
            match_errors[user_id].append(code)
        completed: list[CompletedPlayer] = []
        for user_id, username in players:
            add = adds.get(user_id)
            deck = decks.get(user_id)
            step_errors = (add.error_code if add else None, deck.error_code if deck else None)
            completed.append(
                CompletedPlayer(
                    user_id=user_id,
                    username=username,
                    cards_added=add.added_cards if add else 0,
                    remaining_allowance=add.remaining_cards if add else None,
                    deck_card_count=deck.card_count if deck and deck.error_code is None else None,
                    matches_reported=reported[user_id],
                    errors=(*(code for code in step_errors if code), *match_errors[user_id]),
                )
            )
        deck_errors = {user_id: deck.error_code for user_id, deck in decks.items()}
        open_matches = (
            *(
                OpenMatch(match_id=match_id, reason="excluded_player")
                for match_id in results.excluded_match_ids
            ),
            *(
                OpenMatch(
                    match_id=match_id,
                    reason="no_sandbox_deck",
                    error_code=deck_errors.get(user_id),
                )
                for match_id, user_id in results.missing_deck_matches
            ),
            *(
                OpenMatch(match_id=match_id, reason="disputed")
                for match_id in results.disputed_match_ids
            ),
            *(
                OpenMatch(match_id=match_id, reason="error", error_code=code)
                for match_id, _, code in results.failed_matches
            ),
        )
        sandbox_date = jump_to or today

        await audit_call(
            AuditOutcome.FAILED if held else AuditOutcome.SUCCEEDED,
            {
                "new_sandbox_date": sandbox_date.isoformat(),
                "clock_advanced": jump_to is not None,
                "players": [
                    {
                        "user_id": str(player.user_id),
                        "cards_added": player.cards_added,
                        "matches_reported": player.matches_reported,
                        "errors": list(player.errors),
                    }
                    for player in completed
                ],
                "open_match_count": len(open_matches),
            },
        )
        # The clock move commits the audit row with it.
        if jump_to is not None:
            await sandbox_services.set_clock_offset(
                db, target_date=jump_to, actor_user_id=actor_user_id, request_id=request_id
            )
        else:
            await db.commit()
    except Exception:
        # Earlier steps may have committed: record the call once anyway, then re-raise.
        await db.rollback()
        try:
            await audit_call(AuditOutcome.FAILED, {"clock_advanced": False, "error": "unexpected"})
            await db.commit()
        except Exception as audit_error:
            # The original error matters more than this audit row.
            logger.warning(
                "Sandbox week audit could not be recorded for season %s: %s",
                season_id,
                audit_error.__class__.__name__,
            )
            await db.rollback()
        raise
    return CompleteWeekOutcome(
        phase=phase,
        week_completed=week,
        sandbox_date=sandbox_date,
        clock_advanced=jump_to is not None,
        playoffs_finalized=results.playoffs_finalized,
        players=tuple(completed),
        open_matches=open_matches,
    )
