"""Notifications operations extracted from the season service facade."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import cast

from sqlalchemy import select

from app.core.security import utc_now
from app.modules.seasons.models import (
    Notification,
    NotificationStatus,
    NotificationType,
    Season,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonMatch,
    SeasonSchedule,
    SeasonScheduleRound,
)
from app.modules.users.models import User

from .shared import (
    NotificationNotFoundError,
    NotificationPage,
    SeasonDbSession,
    _invite_live,
    _round_name,
    _season_joining_open,
    _user_name,
)


async def list_notifications(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    status_filter: NotificationStatus | None,
    limit: int,
    offset: int,
) -> NotificationPage:
    filters = [Notification.user_id == actor_user_id]
    if status_filter is not None:
        filters.append(Notification.status == status_filter)
    result = await db.execute(
        select(Notification)
        .where(*filters)
        .order_by(Notification.created_at.desc(), Notification.id.desc())
        .limit(limit + 1)
        .offset(offset)
    )
    rows = list(result.scalars().all())
    notifications = cast(list[Notification], rows[:limit])
    match_labels, played_match_ids = await _load_match_labels(
        db, notifications, viewer_id=actor_user_id
    )
    return NotificationPage(
        notifications=notifications,
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
        actionable_invite_ids=await _load_actionable_invite_ids(db, notifications),
        season_names=await _load_season_names(db, notifications),
        actor_names=await _load_actor_names(db, notifications),
        match_labels=match_labels,
        played_match_ids=played_match_ids,
    )


async def _load_match_labels(
    db: SeasonDbSession,
    notifications: list[Notification],
    *,
    viewer_id: uuid.UUID,
) -> tuple[dict[uuid.UUID, str], frozenset[uuid.UUID]]:
    """Each listed match's week, else its playoff round, and the matches the viewer plays in."""
    match_ids = {
        item.resource_id
        for item in notifications
        if item.resource_type == "season_match" and item.resource_id is not None
    }
    if not match_ids:
        return {}, frozenset()
    result = await db.execute(
        select(
            SeasonMatch.id,
            SeasonMatch.player_one_user_id,
            SeasonMatch.player_two_user_id,
            SeasonScheduleRound,
            SeasonSchedule.kind,
        )
        .join(SeasonScheduleRound, SeasonScheduleRound.id == SeasonMatch.round_id)
        .join(SeasonSchedule, SeasonSchedule.id == SeasonMatch.schedule_id)
        .where(SeasonMatch.id.in_(match_ids))
    )
    labels: dict[uuid.UUID, str] = {}
    played: set[uuid.UUID] = set()
    for match_id, player_one, player_two, round_record, schedule_kind in result.all():
        labels[match_id] = _round_name(round_record, schedule_kind=schedule_kind)
        if viewer_id in (player_one, player_two):
            played.add(match_id)
    return labels, frozenset(played)


async def _load_season_names(
    db: SeasonDbSession,
    notifications: list[Notification],
) -> dict[uuid.UUID, str]:
    season_ids = {item.season_id for item in notifications if item.season_id is not None}
    if not season_ids:
        return {}
    result = await db.execute(select(Season.id, Season.name).where(Season.id.in_(season_ids)))
    return {season_id: name for season_id, name in result.all()}


async def _load_actor_names(
    db: SeasonDbSession,
    notifications: list[Notification],
) -> dict[uuid.UUID, str]:
    actor_ids = {item.actor_user_id for item in notifications if item.actor_user_id is not None}
    if not actor_ids:
        return {}
    result = await db.execute(
        select(User.id, User.display_name, User.username).where(User.id.in_(actor_ids))
    )
    return {
        user_id: _user_name(display_name, username)
        for user_id, display_name, username in result.all()
    }

async def _load_actionable_invite_ids(
    db: SeasonDbSession,
    notifications: list[Notification],
) -> frozenset[uuid.UUID]:
    invite_ids = [
        notification.resource_id
        for notification in notifications
        if notification.type is NotificationType.SEASON_INVITE
        and notification.resource_id is not None
    ]
    if not invite_ids:
        return frozenset()
    now = utc_now()
    result = await db.execute(select(SeasonInvite).where(SeasonInvite.id.in_(invite_ids)))
    # The cheap checks first: a page of only expired invites reads no season or schedule.
    live_invites = [
        invite
        for invite in cast(list[SeasonInvite], result.scalars().all())
        if invite.status is SeasonInviteStatus.PENDING and invite.expires_at > now
    ]
    if not live_invites:
        return frozenset()
    season_result = await db.execute(
        select(Season).where(Season.id.in_({invite.season_id for invite in live_invites}))
    )
    # Accept refuses once the season's joining closes, so the invite stops offering it (#637);
    # a published schedule closes it too.
    joining_seasons = {
        season.id: season
        for season in cast(list[Season], season_result.scalars().all())
        if await _season_joining_open(db, season=season, now=now)
    }
    return frozenset(
        invite.id
        for invite in live_invites
        if invite.season_id in joining_seasons
        and _invite_live(invite, joining_seasons[invite.season_id], now=now)
    )

async def mark_notification_read(
    db: SeasonDbSession,
    *,
    notification_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    now: datetime | None = None,
) -> Notification:
    timestamp = now or utc_now()
    result = await db.execute(select(Notification).where(Notification.id == notification_id))
    notification = cast(Notification | None, result.scalars().first())
    if notification is None or notification.user_id != actor_user_id:
        raise NotificationNotFoundError()
    notification.status = NotificationStatus.READ
    notification.read_at = timestamp
    await db.flush()
    await db.commit()
    return notification

async def archive_notification(
    db: SeasonDbSession,
    *,
    notification_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    now: datetime | None = None,
) -> Notification:
    timestamp = now or utc_now()
    result = await db.execute(select(Notification).where(Notification.id == notification_id))
    notification = cast(Notification | None, result.scalars().first())
    if notification is None or notification.user_id != actor_user_id:
        raise NotificationNotFoundError()
    notification.status = NotificationStatus.ARCHIVED
    notification.archived_at = timestamp
    await db.flush()
    await db.commit()
    return notification

__all__ = [
    "archive_notification",
    "list_notifications",
    "mark_notification_read",
]
