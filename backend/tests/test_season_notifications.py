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
    Season,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonStatus,
)
from app.modules.seasons.schemas import NotificationsResponse
from app.modules.seasons.shared import _business_today
from app.modules.users.models import User
from tests.support.db_fakes import FakeExecuteResult
from tests.support.season_api_fixtures import _season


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


def _season_started_weeks_ago(weeks: int, **overrides: object) -> Season:
    start = _business_today() - timedelta(weeks=weeks)
    return _season(
        uuid.uuid4(),
        uuid.uuid4(),
        status=SeasonStatus.ACTIVE,
        season_start_date=start,
        season_end_date=start + timedelta(weeks=8),
        **overrides,
    )


def test_list_notifications_reports_which_invites_can_still_be_answered() -> None:
    user_id = uuid.uuid4()
    now = utc_now()
    open_invite = make_invite(SeasonInviteStatus.PENDING, now + timedelta(days=1))
    expired_invite = make_invite(SeasonInviteStatus.PENDING, now - timedelta(seconds=1))
    replaced_invite = make_invite(SeasonInviteStatus.EXPIRED, now + timedelta(days=1))
    # Joining closes at the week-1 cutoff, so Accept would refuse (#637); catch-up keeps it
    # open until a schedule is published (#404).
    past_cutoff_invite = make_invite(SeasonInviteStatus.PENDING, now + timedelta(days=1))
    catch_up_invite = make_invite(SeasonInviteStatus.PENDING, now + timedelta(days=1))
    seasons = [
        _season_started_weeks_ago(0),
        _season_started_weeks_ago(3),
        _season_started_weeks_ago(3, catch_up=True),
    ]
    for invite, season in zip(
        (open_invite, past_cutoff_invite, catch_up_invite), seasons, strict=True
    ):
        invite.season_id = season.id
    # In a season still taking players, so only their own state can make them not actionable.
    expired_invite.season_id = replaced_invite.season_id = seasons[0].id
    invites = [open_invite, expired_invite, replaced_invite, past_cutoff_invite, catch_up_invite]
    db = FakeNotificationSession(
        [
            [
                *(make_invite_notification(user_id, invite) for invite in invites),
                make_notification(user_id),
            ],
            [*invites],
            [*seasons],
            # The published-schedule lookups for the two seasons still taking players.
            [],
            [],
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

    items = NotificationsResponse.from_page(page).items
    assert [item.invite_actionable for item in items] == [True, False, False, False, True, None]


def test_list_notifications_names_each_season_and_sender() -> None:
    # The panel heads each notification with its season's name and shows who sent it: the
    # display name, else the username; none for a notification no one sent (#272).
    user_id = uuid.uuid4()
    season = Season(id=uuid.uuid4(), name="Friday Sealed")
    named = User(id=uuid.uuid4(), username="commish", display_name="Commander")
    unnamed = User(id=uuid.uuid4(), username="bea", display_name=None)
    from_named, from_unnamed, from_no_one = (make_notification(user_id) for _ in range(3))
    for notification, actor in ((from_named, named), (from_unnamed, unnamed)):
        notification.season_id = season.id
        notification.actor_user_id = actor.id
    db = FakeNotificationSession(
        [
            [from_named, from_unnamed, from_no_one],
            [(season.id, season.name)],
            [(named.id, named.display_name, named.username), (unnamed.id, None, unnamed.username)],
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
        (item.season_name, item.actor_name) for item in NotificationsResponse.from_page(page).items
    ] == [("Friday Sealed", "Commander"), ("Friday Sealed", "bea"), (None, None)]
