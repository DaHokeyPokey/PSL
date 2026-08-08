from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime

from app.modules.seasons import notifications as season_notifications
from app.modules.seasons.models import Notification, NotificationStatus, NotificationType
from tests.support.db_fakes import FakeExecuteResult


class FakeNotificationSession:
    def __init__(self, execute_results: list[list[object]]) -> None:
        self.execute_results = execute_results
        self.committed = 0
        self.flushed = 0

    def add(self, value: object) -> None:
        del value

    async def execute(self, statement: object) -> FakeExecuteResult:
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flushed += 1

    async def commit(self) -> None:
        self.committed += 1

    async def rollback(self) -> None:
        pass


def make_notification(user_id: uuid.UUID) -> Notification:
    return Notification(
        id=uuid.uuid4(),
        user_id=user_id,
        type=NotificationType.SYSTEM,
        status=NotificationStatus.UNREAD,
        title="System notice",
        body="Body",
        metadata_json={},
        created_at=datetime(2026, 6, 5, 12, 0, tzinfo=UTC),
    )


def test_list_notifications_reads_current_user_page_directly() -> None:
    user_id = uuid.uuid4()
    notification = make_notification(user_id)
    db = FakeNotificationSession([[notification]])

    result = asyncio.run(
        season_notifications.list_notifications(
            db,
            actor_user_id=user_id,
            status_filter=None,
            limit=20,
            offset=0,
        )
    )

    assert result.notifications == [notification]
    assert result.limit == 20
    assert result.offset == 0
    assert result.has_more is False
