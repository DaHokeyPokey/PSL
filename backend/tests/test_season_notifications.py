from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import cast

from app.core.security import utc_now
from app.modules.seasons import notifications as season_notifications
from app.modules.seasons.models import (
    Notification,
    NotificationStatus,
    NotificationType,
    Season,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonMatch,
    SeasonStatus,
)
from app.modules.seasons.schemas import NotificationResponse, NotificationsResponse
from app.modules.seasons.shared import NotificationPage, SeasonDbSession, _business_today
from app.modules.users.models import User
from tests.support.db_fakes import FakeExecuteResult
from tests.support.season_api_fixtures import _season
from tests.test_profile_services import (
    _SEASON_PROGRESS_MODELS,
    _season_progress_world,
    _store_rows,
    _world_match,
)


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
    # An archived season's leftover invite, still stored pending (#953).
    archived_invite = make_invite(SeasonInviteStatus.PENDING, now + timedelta(days=1))
    seasons = [
        _season_started_weeks_ago(0),
        _season_started_weeks_ago(3),
        _season_started_weeks_ago(3, catch_up=True),
        _season_started_weeks_ago(0),
    ]
    seasons[3].status = SeasonStatus.ARCHIVED
    for invite, season in zip(
        (open_invite, past_cutoff_invite, catch_up_invite, archived_invite), seasons, strict=True
    ):
        invite.season_id = season.id
    # In a season still taking players, so only their own state can make them not actionable.
    expired_invite.season_id = replaced_invite.season_id = seasons[0].id
    invites = [
        open_invite,
        expired_invite,
        replaced_invite,
        past_cutoff_invite,
        catch_up_invite,
        archived_invite,
    ]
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
    assert [item.invite_actionable for item in items] == [
        True,
        False,
        False,
        False,
        True,
        False,
        None,
    ]


def test_a_page_of_invites_past_their_seven_days_reads_no_season_or_schedule() -> None:
    user_id = uuid.uuid4()
    invite = make_invite(SeasonInviteStatus.PENDING, utc_now() - timedelta(seconds=1))
    # Only the notifications and their invites are queued: any further read fails the test.
    db = FakeNotificationSession([[make_invite_notification(user_id, invite)], [invite]])

    page = asyncio.run(
        season_notifications.list_notifications(
            db,
            actor_user_id=user_id,
            status_filter=None,
            limit=20,
            offset=0,
        )
    )

    assert [item.invite_actionable for item in NotificationsResponse.from_page(page).items] == [
        False
    ]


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


# The Profile's rows name the match: "Data confirmed your Week 1 result" (#707, D-272). These read
# the matches and their rounds with real SQL, so they run on SQLite.
_NOTIFICATION_MODELS = (*_SEASON_PROGRESS_MODELS, Notification)


def _notice(
    world: SimpleNamespace,
    recipient: User,
    *,
    minute: int,
    match_id: uuid.UUID | None = None,
    notification_type: NotificationType = NotificationType.MATCH_RESULT,
    resource_type: str | None = "season_match",
) -> Notification:
    return Notification(
        id=uuid.uuid4(),
        user_id=recipient.id,
        season_id=world.season.id,
        actor_user_id=world.ash.id,
        type=notification_type,
        status=NotificationStatus.UNREAD,
        title="Match result confirmed",
        body="Body",
        resource_type=resource_type,
        resource_id=match_id or uuid.uuid4(),
        metadata_json={},
        created_at=datetime(2026, 6, 6, 12, minute, tzinfo=UTC),
    )


def _listed(
    world: SimpleNamespace, viewer: User
) -> tuple[NotificationPage, list[NotificationResponse]]:
    world.db.statement_count = 0
    page = asyncio.run(
        season_notifications.list_notifications(
            cast(SeasonDbSession, world.db),
            actor_user_id=viewer.id,
            status_filter=None,
            limit=20,
            offset=0,
        )
    )
    return page, NotificationsResponse.from_page(page).items


def test_list_notifications_names_each_match_by_its_round_and_the_viewers_part() -> None:
    world = _season_progress_world(models=_NOTIFICATION_MODELS)
    week_one = _world_match(world, world.weeks[0], world.ash)
    # A playoff match the viewer (say, a commissioner) is not in.
    semifinal = SeasonMatch(
        id=uuid.uuid4(),
        season_id=world.season.id,
        schedule_id=world.playoff.id,
        round_id=world.semifinal.id,
        is_bye=False,
        player_one_participant_id=world.seats[world.bree.id].id,
        player_two_participant_id=world.seats[world.cole.id].id,
        player_one_user_id=world.bree.id,
        player_two_user_id=world.cole.id,
    )
    _store_rows(world, week_one, semifinal)
    mine = [
        _notice(world, world.me, minute=5, match_id=week_one.id),
        _notice(world, world.me, minute=4, match_id=semifinal.id),
        # A match since deleted: the row keeps today's words.
        _notice(world, world.me, minute=3),
        # Not about a match, though it names a resource.
        _notice(
            world,
            world.me,
            minute=2,
            notification_type=NotificationType.PLAYOFFS,
            resource_type="season_playoff_bracket",
        ),
        _notice(
            world, world.me, minute=1, notification_type=NotificationType.SYSTEM, resource_type=None
        ),
    ]
    theirs = _notice(world, world.ash, minute=6, match_id=week_one.id)
    _store_rows(world, *mine, theirs)

    _, items = _listed(world, world.me)
    _, ash_items = _listed(world, world.ash)

    # Named as the notices themselves name a match (MatchNotice): a week, else the playoff round.
    assert [(item.id, item.match_label, item.viewer_in_match) for item in items] == [
        (mine[0].id, "Week 1", True),
        (mine[1].id, "Semifinal", False),
        (mine[2].id, None, None),
        (mine[3].id, None, None),
        (mine[4].id, None, None),
    ]
    # Still only the viewer's own notifications, each told from the viewer's own part.
    assert [(item.id, item.match_label, item.viewer_in_match) for item in ash_items] == [
        (theirs.id, "Week 1", True)
    ]


def test_the_notification_list_runs_the_same_statements_for_one_match_or_five() -> None:
    def statements(match_count: int) -> int:
        world = _season_progress_world(models=_NOTIFICATION_MODELS)
        matches = [_world_match(world, week, world.ash) for week in world.weeks[:match_count]]
        _store_rows(world, *matches)
        _store_rows(
            world,
            *(
                _notice(world, world.me, minute=minute, match_id=match.id)
                for minute, match in enumerate(matches)
            ),
        )
        page, items = _listed(world, world.me)
        assert len(page.notifications) == match_count
        assert {item.match_label for item in items} == {
            f"Week {week.round_number}" for week in world.weeks[:match_count]
        }
        return cast(int, world.db.statement_count)

    # The page, its season names, its sender names and its matches: never one per match.
    assert statements(1) == statements(5) == 4
