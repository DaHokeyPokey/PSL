from __future__ import annotations

import random
import uuid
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
    SeasonMatchResultStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracketStatus,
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
    _load_attempt_submissions,
    _load_published_schedule,
    _load_season,
    _submission_score,
    submit_match_result,
)
from app.modules.seasons.shared import _lifecycle_state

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
    confirmed_match_ids: tuple[uuid.UUID, ...] = ()
    # Left open because an excluded player has not reported their side yet.
    excluded_match_ids: tuple[uuid.UUID, ...] = ()
    disputed_match_ids: tuple[uuid.UUID, ...] = ()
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


async def _finalize_decided_bracket(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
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
        now=now,
    )
    return True


async def report_week_results(
    db: ResultDbSession,
    *,
    season_id: uuid.UUID,
    excluded_user_ids: Collection[uuid.UUID] = (),
    season_deck_ids: Mapping[uuid.UUID, uuid.UUID] | None = None,
    random_seed: int | None = None,
    now: datetime | None = None,
) -> WeekResultsOutcome:
    """Report the current week's open matches with random best-of-three scores.

    Each player's side goes through the normal submission path, acting as that player, so
    matching sides confirm, deck snapshots are saved and playoff winners advance. In the
    playoffs, only matches whose two players are already known are reported, one round per
    call, and the call that decides the last placement match finalizes the bracket.
    `season_deck_ids` maps a user id to the season deck that player submits with.
    """
    now = now or utc_now()
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise ResultNotFoundError()
    kind = SCHEDULE_KIND_BY_PHASE.get(_lifecycle_state(season, now=now).phase)
    if kind is None:
        return WeekResultsOutcome()
    schedule = await _load_published_schedule(db, season_id=season.id, kind=kind)
    if schedule is None:
        return WeekResultsOutcome()
    matches = await _load_schedule_matches(db, schedule_id=schedule.id)
    if kind is SeasonScheduleKind.REGULAR_SEASON:
        round_id = await _current_round_id(db, season=season, schedule_id=schedule.id, now=now)
        matches = tuple(match for match in matches if match.round_id == round_id)
    results = {
        result.match_id: result for result in await _load_results(db, schedule_id=schedule.id)
    }
    deck_ids = season_deck_ids or {}
    rng = random.Random(random_seed)
    confirmed: list[uuid.UUID] = []
    excluded: list[uuid.UUID] = []
    disputed: list[uuid.UUID] = []
    # Sorted so the same seed gives the same scores. Matches the bracket creates during this
    # call are not in this list, so they wait for the next call.
    for match in sorted(matches, key=lambda item: item.id):
        player_one, player_two = match.player_one_user_id, match.player_two_user_id
        if match.is_bye or player_one is None or player_two is None:
            continue
        result = results.get(match.id)
        if result is not None and result.status in RESOLVED_STATUSES:
            continue
        if result is not None and result.status is SeasonMatchResultStatus.DISPUTED:
            disputed.append(match.id)
            continue
        submissions = (
            await _load_attempt_submissions(
                db, match_id=match.id, attempt_number=result.attempt_number
            )
            if result is not None
            else ()
        )
        submitted_user_ids = {submission.user_id for submission in submissions}
        unsubmitted = [user for user in (player_one, player_two) if user not in submitted_user_ids]
        if any(user_id in excluded_user_ids for user_id in unsubmitted):
            excluded.append(match.id)
            continue
        # A side that is already in (the tester's own report) sets the score to match.
        score = (
            _submission_score(submissions[0])
            if submissions
            else _random_score(player_one, player_two, rng)
        )
        for user_id in unsubmitted:
            await submit_match_result(
                db,
                season_id=season.id,
                match_id=match.id,
                actor_user_id=user_id,
                actor_global_roles=(),
                score=score,
                season_deck_id=deck_ids.get(user_id),
                now=now,
            )
        confirmed.append(match.id)
    finalized = kind is SeasonScheduleKind.PLAYOFF and await _finalize_decided_bracket(
        db, season_id=season.id, now=now
    )
    return WeekResultsOutcome(
        confirmed_match_ids=tuple(confirmed),
        excluded_match_ids=tuple(excluded),
        disputed_match_ids=tuple(disputed),
        playoffs_finalized=finalized,
    )
