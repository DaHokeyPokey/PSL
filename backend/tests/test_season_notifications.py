from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime, timedelta

from app.core.security import utc_now
from app.modules.seasons import notifications as season_notifications
from app.modules.seasons.models import (
    Notification,
    NotificationStatus,
    NotificationType,
    SeasonInvite,
    SeasonInviteStatus,
)
from app.modules.seasons.schemas import NotificationsResponse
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


def make_invite(status: SeasonInviteStatus, expires_at: datetime) -> SeasonInvite:
    return SeasonInvite(
        id=uuid.uuid4(),
        season_id=uuid.uuid4(),
        invitee_user_id=uuid.uuid4(),
        invited_by_user_id=uuid.uuid4(),
        token_hash=f"sha256:{uuid.uuid4()}",
        status=status,
        expires_at=expires_at,
        sent_at=datetime(2026, 6, 18, 12, 0, tzinfo=UTC),
    )


def make_invite_notification(user_id: uuid.UUID, invite: SeasonInvite) -> Notification:
    notification = make_notification(user_id)
    notification.type = NotificationType.SEASON_INVITE
    notification.resource_type = "season_invite"
    notification.resource_id = invite.id
    return notification


def test_list_notifications_reports_which_invites_can_still_be_answered() -> None:
    user_id = uuid.uuid4()
    now = utc_now()
    open_invite = make_invite(SeasonInviteStatus.PENDING, now + timedelta(days=1))
    expired_invite = make_invite(SeasonInviteStatus.PENDING, now - timedelta(seconds=1))
    replaced_invite = make_invite(SeasonInviteStatus.EXPIRED, now + timedelta(days=1))
    invites = [open_invite, expired_invite, replaced_invite]
    db = FakeNotificationSession(
        [
            [
                *(make_invite_notification(user_id, invite) for invite in invites),
                make_notification(user_id),
            ],
            [*invites],
        ]
    )

    page = asyncio.run(
        season_notifications.list_notifications(
            db,
            actor_user_id=user_id,
            status_filter=None,
            limit=20,
            offset=0,
        )
    )

    assert [
        item.invite_actionable for item in NotificationsResponse.from_page(page).items
    ] == [True, False, False, None]
