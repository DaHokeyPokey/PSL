from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from typing import cast

from sqlalchemy import select

from app.core.security import utc_now
from app.modules.sandbox.schemas import SandboxJumpTarget, SandboxSeasonSummary
from app.modules.seasons.dashboard import _load_schedule_rounds
from app.modules.seasons.models import (
    Season,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.playoffs import (
    _load_results,
    _load_schedule_matches,
    _unresolved_regular_match_ids,
)
from app.modules.seasons.shared import (
    SeasonDbSession,
    _business_today,
    _count_active_members,
    _lifecycle_state,
    _load_active_participants,
    derive_playoff_end_date,
)

ONE_DAY = timedelta(days=1)


def current_week(season: Season, *, now: datetime) -> int | None:
    start = season.season_start_date
    if start is None or _lifecycle_state(season, now=now).phase != "regular_season":
        return None
    return (_business_today(now) - start).days // 7 + 1


def _playoff_end_date(season: Season) -> date | None:
    if season.playoff_end_date is not None or season.playoff_start_date is None:
        return season.playoff_end_date
    return derive_playoff_end_date(
        playoff_start_date=season.playoff_start_date,
        player_count=season.participant_limit,
    )


def jump_targets(season: Season, *, now: datetime) -> list[SandboxJumpTarget]:
    start, end = season.season_start_date, season.season_end_date
    playoff_start = season.playoff_start_date
    playoff_end = _playoff_end_date(season)
    week = current_week(season, now=now)
    next_week = None
    if week is not None and start is not None and end is not None:
        # Offered only while the next week still starts inside the regular season.
        next_week_start = start + timedelta(weeks=week)
        next_week = next_week_start if next_week_start <= end else None
    regular_season_over = None
    if end is not None and playoff_start is not None and end + ONE_DAY < playoff_start:
        regular_season_over = end + ONE_DAY
    candidates = (
        ("season_start", "Season start", start),
        ("next_week", "Next week", next_week),
        ("last_regular_day", "Last regular-season day", end),
        ("regular_season_over", "Regular season over", regular_season_over),
        ("playoffs_start", "Playoffs start", playoff_start),
        ("playoffs_over", "Playoffs over", playoff_end + ONE_DAY if playoff_end else None),
    )
    today = _business_today(now)
    return [
        SandboxJumpTarget(key=key, label=label, target_date=target_date)
        for key, label, target_date in candidates
        if target_date is not None and target_date > today
    ]


async def _open_match_counts(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    today: date,
) -> tuple[int, int]:
    result = await db.execute(
        select(SeasonSchedule).where(
            SeasonSchedule.season_id == season_id,
            SeasonSchedule.status == SeasonScheduleStatus.PUBLISHED,
        )
    )
    open_regular = ready_playoff = 0
    for schedule in cast(list[SeasonSchedule], result.scalars().all()):
        matches = await _load_schedule_matches(db, schedule_id=schedule.id)
        results = await _load_results(db, schedule_id=schedule.id)
        # Skips byes and confirmed, forfeit and cancelled results.
        unresolved = set(_unresolved_regular_match_ids(matches=matches, results=results))
        open_matches = [match for match in matches if match.id in unresolved]
        if schedule.kind is SeasonScheduleKind.PLAYOFF:
            ready_playoff = sum(
                1
                for match in open_matches
                if match.player_one_user_id is not None and match.player_two_user_id is not None
            )
            continue
        rounds = await _load_schedule_rounds(db, schedule_id=schedule.id)
        started_round_ids = {
            round_record.id
            for round_record in rounds
            if round_record.round_start_date is not None and round_record.round_start_date <= today
        }
        open_regular = sum(1 for match in open_matches if match.round_id in started_round_ids)
    return open_regular, ready_playoff


async def list_season_summaries(
    db: SeasonDbSession,
    *,
    now: datetime | None = None,
) -> list[SandboxSeasonSummary]:
    now = now or utc_now()
    result = await db.execute(
        select(Season)
        .where(Season.status.not_in((SeasonStatus.DRAFT, SeasonStatus.ARCHIVED)))
        .order_by(Season.season_start_date, Season.name)
    )
    summaries: list[SandboxSeasonSummary] = []
    for season in cast(list[Season], result.scalars().all()):
        lifecycle = _lifecycle_state(season, now=now)
        participants = await _load_active_participants(db, season_id=season.id)
        open_regular, ready_playoff = await _open_match_counts(
            db, season_id=season.id, today=_business_today(now)
        )
        summaries.append(
            SandboxSeasonSummary(
                id=season.id,
                name=season.name,
                status=lifecycle.status,
                phase=lifecycle.phase,
                current_week=current_week(season, now=now),
                active_participant_count=_count_active_members(season, participants),
                open_regular_match_count=open_regular,
                ready_playoff_match_count=ready_playoff,
                season_start_date=season.season_start_date,
                season_end_date=season.season_end_date,
                playoff_start_date=season.playoff_start_date,
                playoff_end_date=_playoff_end_date(season),
                playoff_slots=season.playoff_slots,
                jump_targets=jump_targets(season, now=now),
            )
        )
    return summaries
