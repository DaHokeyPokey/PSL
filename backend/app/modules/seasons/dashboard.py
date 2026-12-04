"""Dashboard operations extracted from the season service facade."""

from __future__ import annotations

import uuid
from typing import cast

from sqlalchemy import func, select

from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardPrinting
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.standings import StandingRow, build_regular_season_standings
from app.modules.users.models import User
from app.modules.vault.models import SeasonCardPoolEntry
from app.modules.vault.services import season_pool_row_conditions

from .lifecycle import _choose_commissioner_focus
from .shared import (
    CommissionerDashboardMemberResult,
    CommissionerDashboardResult,
    CommissionerSeasonFocusResult,
    SeasonDbSession,
    SelectedSetNotFoundError,
    _build_detail_result,
    _business_today,
    _load_allowed_set,
    _participant_counts_as_member,
)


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
        await _load_allowed_set(db, set_id=season.selected_set_id, held=True)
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
        if current_schedule is None:
            # The failed auto-publish rolled the session back, which expires the loaded season.
            reloaded = await db.execute(select(Season).where(Season.id == season_id))
            season = cast(Season, reloaded.scalars().one())
    selected_set = (
        await _load_allowed_set(db, set_id=season.selected_set_id, held=True)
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
        season=season,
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
    season: Season,
) -> tuple[str, tuple[CommissionerDashboardMemberResult, ...]]:
    participant_result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(
            SeasonParticipant.season_id == season.id,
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

    pool_counts = await _load_season_card_pool_counts(db, season_id=season.id)
    standing_by_user_id = {row.user.id: row for row in standings}
    members = tuple(
        _dashboard_member_result(
            user=user,
            fallback_position=index + 1,
            pool_counts=pool_counts,
            standing=standing_by_user_id.get(user.id),
        )
        # Standings above need everyone, or results against an opted-out commissioner are lost.
        for index, (_participant, user) in enumerate(
            row for row in participants if _participant_counts_as_member(season, row[0])
        )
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
        .join(CardPrinting, SeasonCardPoolEntry.card_printing_id == CardPrinting.id)
        .where(*season_pool_row_conditions(season_id))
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

__all__ = [
    "get_commissioner_dashboard",
    "get_commissioner_season_focus",
]
