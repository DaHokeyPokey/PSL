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
    return NotificationPage(
        notifications=cast(list[Notification], rows[:limit]),
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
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
