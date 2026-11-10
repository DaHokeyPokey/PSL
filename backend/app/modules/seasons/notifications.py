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
    SeasonInvite,
    SeasonInviteStatus,
)

from .shared import (
    NotificationNotFoundError,
    NotificationPage,
    SeasonDbSession,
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
    return NotificationPage(
        notifications=notifications,
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
        actionable_invite_ids=await _load_actionable_invite_ids(db, notifications),
    )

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
    return frozenset(
        invite.id
        for invite in cast(list[SeasonInvite], result.scalars().all())
        if invite.status is SeasonInviteStatus.PENDING and invite.expires_at > now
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
