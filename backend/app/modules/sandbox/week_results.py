from __future__ import annotations

import random
import uuid
from collections import defaultdict
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import cast

from sqlalchemy import select

from app.core.security import utc_now
from app.modules.sandbox.seasons import current_week
from app.modules.seasons.dashboard import _load_schedule_rounds
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracketStatus,
    SeasonResultSubmission,
    SeasonScheduleKind,
)
from app.modules.seasons.playoffs import (
    _load_bracket,
    _load_bracket_matches,
    _load_results,
    _load_schedule_matches,
    finalize_playoff_bracket,
)
from app.modules.seasons.results import (
    MatchResultScore,
    ResultDbSession,
    ResultNotFoundError,
    ResultServiceError,
    ResultValidationError,
    _load_attempt_submissions,
    _load_published_schedule,
    _load_season,
    confirm_match_result,
    submit_match_result,
)
from app.modules.seasons.shared import _business_today, _lifecycle_state, agreed_match_start

ONE_WEEK = timedelta(weeks=1)
RESOLVED_STATUSES = frozenset(
    {
        SeasonMatchResultStatus.CONFIRMED,
        SeasonMatchResultStatus.FORFEIT,
        SeasonMatchResultStatus.CANCELLED,
    }
)
SCHEDULE_KIND_BY_PHASE = {
    "regular_season": SeasonScheduleKind.REGULAR_SEASON,
    "playoffs": SeasonScheduleKind.PLAYOFF,
}


@dataclass(frozen=True, kw_only=True)
class WeekResultsOutcome:
    # Each attempted match by its stored status once this call is done with it.
    confirmed_match_ids: tuple[uuid.UUID, ...] = ()
    # Left open because one of its players is excluded, whatever sides are already in.
    excluded_match_ids: tuple[uuid.UUID, ...] = ()
    # Left open because a player is missing from season_deck_ids: (match id, user id).
    missing_deck_matches: tuple[tuple[uuid.UUID, uuid.UUID], ...] = ()
    disputed_match_ids: tuple[uuid.UUID, ...] = ()
    # Left open because a submission failed: (match id, user id, error code).
    failed_matches: tuple[tuple[uuid.UUID, uuid.UUID, str], ...] = ()
    # Each side this call entered or confirmed: (match id, user id).
    submissions: tuple[tuple[uuid.UUID, uuid.UUID], ...] = ()
    playoffs_finalized: bool = False


def _random_score(
    player_one_user_id: uuid.UUID,
    player_two_user_id: uuid.UUID,
    rng: random.Random,
) -> MatchResultScore:
    loser_game_wins = rng.choice((0, 1))
    if rng.choice((True, False)):
        return MatchResultScore(
            winner_user_id=player_one_user_id,
            player_one_game_wins=2,
            player_two_game_wins=loser_game_wins,
        )
    return MatchResultScore(
        winner_user_id=player_two_user_id,
        player_one_game_wins=loser_game_wins,
        player_two_game_wins=2,
    )


async def _current_round_id(
    db: ResultDbSession,
    *,
    season: Season,
    schedule_id: uuid.UUID,
    now: datetime,
) -> uuid.UUID | None:
    week = current_week(season, now=now)
    if week is None or season.season_start_date is None:
        return None
    week_start = season.season_start_date + (week - 1) * ONE_WEEK
    rounds = await _load_schedule_rounds(db, schedule_id=schedule_id)
    current = next(
        (
            round_record
            for round_record in rounds
            if round_record.round_start_date is not None
            and week_start <= round_record.round_start_date < week_start + ONE_WEEK
        ),
        None,
    ) or next((round_record for round_record in rounds if round_record.round_number == week), None)
    return current.id if current is not None else None


async def _locked_match_state(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    match_id: uuid.UUID,
) -> tuple[SeasonMatch | None, SeasonMatchResultStatus, tuple[SeasonResultSubmission, ...]]:
    """Re-reads the match under the row locks entering and confirming take, in their order.

    A manual report is then either already committed here or waits for this transaction.
    populate_existing refreshes rows this session loaded earlier, which the submission reuses.
    """
    await db.execute(
        select(Season)
        .where(Season.id == season_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    match_rows = await db.execute(
        select(SeasonMatch)
        .where(SeasonMatch.id == match_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    match = cast(SeasonMatch | None, match_rows.scalars().first())
    rows = await db.execute(
        select(SeasonMatchResult)
        .where(SeasonMatchResult.match_id == match_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    result = cast(SeasonMatchResult | None, rows.scalars().first())
    if result is None:
        return match, SeasonMatchResultStatus.PENDING, ()
    submissions = await _load_attempt_submissions(
        db, match_id=match_id, attempt_number=result.attempt_number
    )
    return match, result.status, submissions


def _start_if_ahead(match: SeasonMatch | None, *, user_id: uuid.UUID, now: datetime) -> None:
    """A result goes in only once its match starts (#583), so a match that hasn't started by the
    sandbox's clock is agreed for that now, as the player who enters it. A match that is gone
    is left to the result path, which refuses it."""
    if match is None:
        return
    start = agreed_match_start(
        agreed_match_date=match.agreed_match_date, agreed_match_time_at=match.agreed_match_time_at
    )
    if start is None or start > now:
        match.agreed_match_time_at = now
        match.agreed_match_date = _business_today(now)
        match.agreed_match_time_set_by_user_id = user_id


def _error_code(exc: ResultServiceError) -> str:
    if isinstance(exc, ResultValidationError) and exc.blockers:
        return exc.blockers[0]
    return exc.code


async def _finalize_decided_bracket(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    request_id: str | None,
    now: datetime,
) -> bool:
    bracket = await _load_bracket(db, season_id=season_id)
    if bracket is None or bracket.status is not SeasonPlayoffBracketStatus.PUBLISHED:
        return False
    bracket_matches = await _load_bracket_matches(db, bracket_id=bracket.id)
    placement_matches = [match for match in bracket_matches if match.winner_place is not None]
    if not placement_matches or any(match.winner_user_id is None for match in placement_matches):
        return False
    # Earliest-joined active commissioner, lowest id on a tie, so the finalizer is predictable.
    result = await db.execute(
        select(SeasonParticipant.user_id)
        .where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.role == SeasonParticipantRole.COMMISSIONER,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
        .order_by(SeasonParticipant.joined_at.asc(), SeasonParticipant.id.asc())
        .limit(1)
    )
    commissioner_user_id = cast(uuid.UUID | None, result.scalars().first())
    if commissioner_user_id is None:
        return False
    # This sandbox-only helper acts with commissioner authority to finalize, per D-017.
    await finalize_playoff_bracket(
        db,
        season_id=season_id,
        actor_user_id=commissioner_user_id,
        actor_global_roles=(),
        request_id=request_id,
        now=now,
    )
    return True


async def report_week_results(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    excluded_user_ids: Collection[uuid.UUID] = (),
    season_deck_ids: Mapping[uuid.UUID, uuid.UUID | None] | None = None,
    random_seed: int | None = None,
    request_id: str | None = None,
    now: datetime | None = None,
) -> WeekResultsOutcome:
    """Report the current week's open matches with random best-of-three scores.

    It attempts the matches that are ready when the call starts: in the regular season the
    current week's round, in the playoffs every match whose two players are known, which is
    not necessarily one round label. Matches the bracket creates during the call wait for the
    next call. One player enters the result and the other confirms it (#498), through the
    normal result path, acting as each player, so deck snapshots are saved and playoff
    winners advance. A result goes in only once its match starts (#583), so a match that hasn't
    started by `now` is first agreed for `now`, by the player who enters it.

    Before each side, the match is re-read under the row locks the result path takes. An
    entry that is already in (a manual one, or an earlier call's) is confirmed as it stands,
    so this never enters a conflicting score, and a retry keeps every side already committed.
    A failed side is listed in `failed_matches` and the other matches still run. The playoff bracket
    is finalized only once every placement match has a winner and an active commissioner
    exists to act as. The same seed gives the same scores only for the same ordered inputs
    (matches and existing submissions); it is not a replay guarantee.

    A match with an excluded player stays open, whatever sides are already in. When
    `season_deck_ids` is given, it maps each user id to the season deck that player submits
    with, or to None for a player who plays without a deck, and a match with a player
    missing from it stays open; without it, sides go in deckless.
    """
    now = now or utc_now()
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise ResultNotFoundError()
    kind = SCHEDULE_KIND_BY_PHASE.get(_lifecycle_state(season, now=now).phase)
    if kind is None:
        return WeekResultsOutcome()
    schedule = await _load_published_schedule(db, season_id=season_id, kind=kind)
    if schedule is None:
        return WeekResultsOutcome()
    matches = await _load_schedule_matches(db, schedule_id=schedule.id)
    if kind is SeasonScheduleKind.REGULAR_SEASON:
        round_id = await _current_round_id(db, season=season, schedule_id=schedule.id, now=now)
        matches = tuple(match for match in matches if match.round_id == round_id)
    resolved_match_ids = {
        result.match_id
        for result in await _load_results(db, schedule_id=schedule.id)
        if result.status in RESOLVED_STATUSES
    }
    # Plain ids, read before any write: a failed submission rolls back and expires the rows.
    candidates: list[tuple[uuid.UUID, tuple[uuid.UUID, uuid.UUID]]] = []
    # Sorted so the same seed gives the same scores.
    for match in sorted(matches, key=lambda item: item.id):
        player_one, player_two = match.player_one_user_id, match.player_two_user_id
        if match.is_bye or player_one is None or player_two is None:
            continue
        if match.id not in resolved_match_ids:
            candidates.append((match.id, (player_one, player_two)))

    deck_ids = season_deck_ids or {}
    rng = random.Random(random_seed)
    by_status: dict[SeasonMatchResultStatus, list[uuid.UUID]] = defaultdict(list)
    excluded: list[uuid.UUID] = []
    missing_deck: list[tuple[uuid.UUID, uuid.UUID]] = []
    failed: list[tuple[uuid.UUID, uuid.UUID, str]] = []
    submitted: list[tuple[uuid.UUID, uuid.UUID]] = []
    for match_id, players in candidates:
        is_excluded = any(user_id in excluded_user_ids for user_id in players)
        deckless = (
            [user_id for user_id in players if user_id not in deck_ids]
            if season_deck_ids is not None
            else []
        )
        while True:
            locked_match, status, submissions = await _locked_match_state(
                db, season_id=season_id, match_id=match_id
            )
            submitted_user_ids = {submission.user_id for submission in submissions}
            unsubmitted = [user for user in players if user not in submitted_user_ids]
            if (
                status is not SeasonMatchResultStatus.PENDING
                or not unsubmitted
                or is_excluded
                or deckless
            ):
                # Nothing is pending; this only ends the transaction and its row locks.
                await db.commit()
                if status is not SeasonMatchResultStatus.PENDING:
                    by_status[status].append(match_id)
                elif deckless and not is_excluded:
                    missing_deck.append((match_id, deckless[0]))
                else:
                    excluded.append(match_id)
                break
            user_id = unsubmitted[0]
            try:
                if submissions:
                    # The other player's entry is in; this player confirms it as it stands.
                    await confirm_match_result(
                        db,
                        season_id=season_id,
                        match_id=match_id,
                        actor_user_id=user_id,
                        actor_global_roles=(),
                        entry_version=submissions[0].updated_at,
                        season_deck_id=deck_ids.get(user_id),
                        request_id=request_id,
                        now=now,
                    )
                else:
                    _start_if_ahead(locked_match, user_id=user_id, now=now)
                    await submit_match_result(
                        db,
                        season_id=season_id,
                        match_id=match_id,
                        actor_user_id=user_id,
                        actor_global_roles=(),
                        score=_random_score(*players, rng),
                        season_deck_id=deck_ids.get(user_id),
                        request_id=request_id,
                        now=now,
                    )
            except ResultServiceError as exc:
                # The result path has rolled back; sides committed before stay.
                failed.append((match_id, user_id, _error_code(exc)))
                break
            submitted.append((match_id, user_id))
    finalized = kind is SeasonScheduleKind.PLAYOFF and await _finalize_decided_bracket(
        db, season_id=season_id, request_id=request_id, now=now
    )
    return WeekResultsOutcome(
        confirmed_match_ids=tuple(by_status[SeasonMatchResultStatus.CONFIRMED]),
        excluded_match_ids=tuple(excluded),
        missing_deck_matches=tuple(missing_deck),
        disputed_match_ids=tuple(by_status[SeasonMatchResultStatus.DISPUTED]),
        failed_matches=tuple(failed),
        submissions=tuple(submitted),
        playoffs_finalized=finalized,
    )
