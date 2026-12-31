from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Select
from sqlalchemy.orm.evaluator import _EvaluatorCompiler

from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.dependencies import get_email_sender, require_verified_user
from app.modules.auth.email import LocalEmailPreviewSender
from app.modules.cards.models import ScryfallSet
from app.modules.seasons import services as season_services
from app.modules.seasons import shared as season_shared
from app.modules.seasons.models import (
    Notification,
    NotificationStatus,
    NotificationType,
    Season,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.users.models import User, UserStatus
from tests.support.season_api_fixtures import (
    _verified_context,
    clear_dependency_overrides,  # noqa: F401
)


class FakeScalarResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values

    def first(self) -> object | None:
        return self._values[0] if self._values else None


class FakeExecuteResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self._values)


class FakeSeasonSession:
    def __init__(self, execute_results: list[list[object]]) -> None:
        self.execute_results = execute_results
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        del statement
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


def test_invite_action_url_keeps_token_out_of_query_string() -> None:
    assert season_shared._build_invite_action_url(
        invite_base_url="http://localhost:5173/season-invites",
        raw_invite_token="raw-invite-token",
    ) == "http://localhost:5173/season-invites#token=raw-invite-token"


def _user(**overrides: object) -> User:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "email": "player@example.com",
        "username": "player",
        "display_name": "Player",
        "password_hash": "$argon2id$hash",
        "status": UserStatus.ACTIVE,
        "email_verified_at": datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    }
    values.update(overrides)
    return User(**values)


def _set_record(**overrides: object) -> ScryfallSet:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "scryfall_id": uuid.uuid4(),
        "code": "tst",
        "name": "Test Set",
        "set_type": "expansion",
        "released_at": date(2026, 5, 24),
        "card_count": 280,
        "digital": False,
        "is_allowed_for_beta": True,
    }
    values.update(overrides)
    return ScryfallSet(**values)


def _season(set_id: uuid.UUID, creator_id: uuid.UUID, **overrides: object) -> Season:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "name": "Season One",
        "status": SeasonStatus.DRAFT,
        "created_by_user_id": creator_id,
        "selected_set_id": set_id,
        "season_start_date": date(2026, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "business_timezone": "America/New_York",
        "season_end_date": date(2026, 8, 31),
        "playoff_start_date": date(2026, 9, 7),
        "playoff_end_date": date(2026, 9, 14),
        "playoff_slots": 4,
        "participant_limit": 8,
        "deck_minimum_size": 40,
        "max_copies_per_card": None,
    }
    values.update(overrides)
    return Season(**values)


def _participant(
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    role: SeasonParticipantRole = SeasonParticipantRole.MEMBER,
) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season_id,
        user_id=user_id,
        role=role,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )


def test_remove_participant_blocks_after_season_start() -> None:
    commissioner = _user(username="commish")
    member = _user(username="member")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 6, 6),
    )
    commissioner_participant = _participant(
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    db = FakeSeasonSession(execute_results=[[season], [commissioner_participant]])

    with pytest.raises(season_services.SeasonParticipantRemovalWindowError) as exc_info:
        asyncio.run(
            season_services.remove_season_participant(
                db,
                season_id=season.id,
                actor_user_id=commissioner.id,
                actor_is_admin=False,
                participant_user_id=member.id,
                now=datetime(2026, 6, 6, 16, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "participant_removal_window_closed"
    assert exc_info.value.message == "Participants can only be removed before the season starts."
    assert db.commit_count == 0
    assert db.rollback_count == 1


def _post_invite(*, invitee_status: UserStatus) -> tuple[httpx.Response, FakeSeasonSession]:
    """POST /invites through the real service, as a commissioner, for an open future season."""
    commissioner = _user(username="commish")
    invitee = _user(username="member", status=invitee_status)
    season = _season(
        _set_record().id,
        commissioner.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
        include_commissioner_as_member=True,
        initial_pack_count=6,
        season_pack_count=15,
        secondary_season_pack_count=0,
    )
    commissioner_row = _participant(
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    # Season, commissioner check, published schedule, invitee, actor, already a member,
    # pending invite, active members, live invites.
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [commissioner_row],
            [],
            [invitee],
            [commissioner],
            [],
            [],
            [commissioner_row],
            [],
        ]
    )
    app.dependency_overrides[get_db_session] = lambda: db
    app.dependency_overrides[get_email_sender] = lambda: LocalEmailPreviewSender()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_invites.write",), user=commissioner
    )
    response = TestClient(app).post(
        f"/api/v1/seasons/{season.id}/invites", json={"invitee_user_id": str(invitee.id)}
    )
    return response, db


@pytest.mark.parametrize("status", [UserStatus.PENDING_VERIFICATION, UserStatus.DISABLED])
def test_invite_to_an_account_that_is_not_active_is_refused(status: UserStatus) -> None:
    # An unverified sign-up, an account invite nobody accepted, or a disabled account can't
    # sign in to answer (#597).
    response, db = _post_invite(invitee_status=status)

    assert response.status_code == 422
    error = response.json()["error"]
    assert (error["code"], error["message"]) == (
        "season_invitee_not_active",
        "This account can't be invited until it's active.",
    )
    assert [item for item in db.added if isinstance(item, SeasonInvite | Notification)] == []
    assert db.commit_count == 0


def test_invite_to_an_active_account_is_sent() -> None:
    response, db = _post_invite(invitee_status=UserStatus.ACTIVE)

    assert response.status_code == 201
    assert [
        type(item) for item in db.added if isinstance(item, SeasonInvite | Notification)
    ] == [SeasonInvite, Notification]
    assert db.commit_count == 1


ANSWERED_AT = datetime(2099, 1, 2, 12, 0, tzinfo=UTC)


def _open_season(commissioner: User, **overrides: object) -> Season:
    """A season that starts in 2099, so joining is open in these tests."""
    values: dict[str, object] = {
        "name": "Season 5",
        "status": SeasonStatus.SCHEDULED,
        "season_start_date": date(2099, 6, 1),
        "season_end_date": date(2099, 8, 31),
        "playoff_start_date": date(2099, 9, 7),
        "playoff_end_date": date(2099, 9, 14),
        "include_commissioner_as_member": False,
        "initial_pack_count": 6,
        "season_pack_count": 15,
        "secondary_season_pack_count": 0,
    }
    values.update(overrides)
    return _season(_set_record().id, commissioner.id, **values)


def _invite(season: Season, invitee: User, inviter: User, **overrides: object) -> SeasonInvite:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "season_id": season.id,
        "invitee_user_id": invitee.id,
        "invited_by_user_id": inviter.id,
        "token_hash": season_shared.season_invite_token_hash("raw-token"),
        "status": SeasonInviteStatus.PENDING,
        "expires_at": datetime(2099, 1, 8, 12, 0, tzinfo=UTC),
        "sent_at": datetime(2099, 1, 1, 12, 0, tzinfo=UTC),
    }
    values.update(overrides)
    return SeasonInvite(**values)


def _invite_notification(invite: SeasonInvite) -> Notification:
    return Notification(
        id=uuid.uuid4(),
        user_id=invite.invitee_user_id,
        season_id=invite.season_id,
        actor_user_id=invite.invited_by_user_id,
        type=NotificationType.SEASON_INVITE,
        status=NotificationStatus.UNREAD,
        title="Season invite: Season 5",
        body="You were invited to Season 5.",
        resource_type="season_invite",
        resource_id=invite.id,
        metadata_json={},
    )


def test_answering_by_email_link_marks_the_invites_notification_read() -> None:
    # The Profile notification stayed unread after an answer from the email (#754).
    commissioner = _user(username="commish")
    invitee = _user(username="member")
    season = _open_season(commissioner)
    commissioner_row = _participant(
        season_id=season.id, user_id=commissioner.id, role=SeasonParticipantRole.COMMISSIONER
    )
    accepted = _invite(season, invitee, commissioner)
    accepted_notice = _invite_notification(accepted)
    # Invite, season lock, status re-read, published schedule, active members, invitee, inviter,
    # earlier membership, the invite's notification.
    accept_db = FakeSeasonSession(
        execute_results=[
            [accepted],
            [season],
            [SeasonInviteStatus.PENDING],
            [],
            [commissioner_row],
            [invitee],
            [commissioner],
            [],
            [accepted_notice],
        ]
    )
    declined = _invite(season, invitee, commissioner)
    declined_notice = _invite_notification(declined)
    # Invite, season lock, status re-read, invitee, inviter, commissioners to tell, the
    # commissioner's roles and keys (#902), the notification.
    decline_db = FakeSeasonSession(
        execute_results=[
            [declined],
            [season],
            [SeasonInviteStatus.PENDING],
            [invitee],
            [commissioner],
            [commissioner_row],
            [],
            ["season_invites.write"],
            [declined_notice],
        ]
    )

    asyncio.run(
        season_services.accept_season_invite(
            accept_db, actor_user_id=invitee.id, raw_invite_token="raw-token", now=ANSWERED_AT
        )
    )
    asyncio.run(
        season_services.decline_season_invite(
            decline_db, actor_user_id=invitee.id, raw_invite_token="raw-token", now=ANSWERED_AT
        )
    )

    for notice, db in ((accepted_notice, accept_db), (declined_notice, decline_db)):
        assert (notice.status, notice.read_at) == (NotificationStatus.READ, ANSWERED_AT)
        assert db.commit_count == 1


class CapacityNoticeSession(FakeSeasonSession):
    """One accept attempt in a full season. It answers the season's active members and which users
    already have an invite's capacity notice from `world`, which keeps the notices every attempt
    added, as the database would (#843). Other queries come from the queue."""

    def __init__(self, world: SimpleNamespace, execute_results: list[list[object]]) -> None:
        super().__init__(execute_results=execute_results)
        self.world = world

    def add(self, value: object) -> None:
        super().add(value)
        if isinstance(value, Notification):
            self.world.notices.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        sql = str(statement)
        if sql.startswith("SELECT season_participants."):
            return FakeExecuteResult(list(self.world.active_rows))
        if sql.startswith("SELECT notifications.user_id"):
            # The statement's own WHERE, so a filter added to the query changes the answer.
            where = cast(Select[Any], statement).whereclause
            matches = cast(Any, _EvaluatorCompiler)(Notification).process(where)
            return FakeExecuteResult(
                [notice.user_id for notice in self.world.notices if matches(notice)]
            )
        return await super().execute(statement)


def _full_season_world() -> SimpleNamespace:
    commissioner = _user(username="commish")
    co_commissioner = _user(username="cocommish")
    member = _user(username="member")
    season = _open_season(commissioner, participant_limit=1)
    return SimpleNamespace(
        commissioner_ids={commissioner.id, co_commissioner.id},
        member=member,
        season=season,
        inviter=commissioner,
        active_rows=[
            _participant(
                season_id=season.id,
                user_id=commissioner.id,
                role=SeasonParticipantRole.COMMISSIONER,
            ),
            _participant(
                season_id=season.id,
                user_id=co_commissioner.id,
                role=SeasonParticipantRole.COMMISSIONER,
            ),
            _participant(season_id=season.id, user_id=member.id),
        ],
        notices=[],
    )


def _refused_accept(
    world: SimpleNamespace, invite: SeasonInvite, *, path: str, raw_token: str = "raw-token"
) -> CapacityNoticeSession:
    """One Accept of `invite` that the full season refuses: a 409 and a kept audit event."""
    # Invite, season lock, status re-read, published schedule.
    db = CapacityNoticeSession(
        world, execute_results=[[invite], [world.season], [SeasonInviteStatus.PENDING], []]
    )
    accept = (
        season_services.accept_current_user_season_invite(
            db, actor_user_id=invite.invitee_user_id, invite_id=invite.id, now=ANSWERED_AT
        )
        if path == "by_id"
        else season_services.accept_season_invite(
            db, actor_user_id=invite.invitee_user_id, raw_invite_token=raw_token, now=ANSWERED_AT
        )
    )
    with pytest.raises(season_services.SeasonInviteCapacityError):
        asyncio.run(accept)
    refusals = [item for item in db.added if isinstance(item, AuditLog)]
    assert [(log.action, log.outcome) for log in refusals] == [
        ("invite.accept", AuditOutcome.DENIED)
    ]
    # Kept although the accept is refused.
    assert (db.commit_count, db.rollback_count) == (1, 0)
    return db


def _capacity_notices(world: SimpleNamespace) -> list[tuple[uuid.UUID, uuid.UUID | None]]:
    return sorted(
        (notice.user_id, notice.resource_id)
        for notice in world.notices
        if notice.type is NotificationType.INVITE_CAPACITY_FAILED
    )


@pytest.mark.parametrize(
    "paths",
    [("by_token",), ("by_id",), ("by_token", "by_token"), ("by_token", "by_id"), ("by_id", "by_token")],
)
def test_a_full_season_tells_each_active_commissioner_once_per_invite_however_often_it_refuses(
    paths: tuple[str, ...],
) -> None:
    # A retry after a lost answer, or Profile's Accept after the email's, tells nobody twice (#843).
    world = _full_season_world()
    invite = _invite(world.season, _user(username="invitee"), world.inviter)

    for path in paths:
        _refused_accept(world, invite, path=path)

    assert _capacity_notices(world) == sorted(
        (user_id, invite.id) for user_id in world.commissioner_ids
    )
    assert world.member.id not in {notice.user_id for notice in world.notices}
    assert invite.status is SeasonInviteStatus.PENDING


def test_a_full_season_does_not_tell_a_commissioner_who_archived_the_notice_again() -> None:
    world = _full_season_world()
    invite = _invite(world.season, _user(username="invitee"), world.inviter)
    _refused_accept(world, invite, path="by_token")
    told = _capacity_notices(world)
    assert len(told) == len(world.commissioner_ids)
    archived = next(notice for notice in world.notices if notice.user_id == world.inviter.id)
    archived.status = NotificationStatus.ARCHIVED
    archived.archived_at = ANSWERED_AT

    _refused_accept(world, invite, path="by_token")

    assert _capacity_notices(world) == told


def test_a_full_season_still_tells_its_commissioners_about_another_invite() -> None:
    world = _full_season_world()
    first = _invite(world.season, _user(username="invitee"), world.inviter)
    second = _invite(
        world.season,
        _user(username="other"),
        world.inviter,
        token_hash=season_shared.season_invite_token_hash("other-token"),
    )

    _refused_accept(world, first, path="by_token")
    _refused_accept(world, second, path="by_token", raw_token="other-token")

    assert _capacity_notices(world) == sorted(
        (user_id, invite.id)
        for user_id in world.commissioner_ids
        for invite in (first, second)
    )


def _lookup(
    token: str, *, viewer: User, execute_results: list[list[object]]
) -> tuple[httpx.Response, FakeSeasonSession]:
    db = FakeSeasonSession(execute_results=execute_results)
    app.dependency_overrides[get_db_session] = lambda: db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=viewer)
    response = TestClient(app).post("/api/v1/seasons/invites/lookup", json={"token": token})
    return response, db


def _lookup_rows(
    invite: SeasonInvite,
    season: Season,
    inviter: User,
    active_rows: list[object],
    published_schedule: list[object] | None = None,
) -> list[list[object]]:
    # Invite, season, inviter, set code, active members, published schedule.
    return [[invite], [season], [inviter], ["dsk"], active_rows, published_schedule or []]


@pytest.mark.parametrize(
    ("stored_status", "expires_at", "status"),
    [
        (SeasonInviteStatus.PENDING, datetime(2099, 1, 8, 12, 0, tzinfo=UTC), "pending"),
        (SeasonInviteStatus.ACCEPTED, datetime(2099, 1, 8, 12, 0, tzinfo=UTC), "accepted"),
        (SeasonInviteStatus.DECLINED, datetime(2099, 1, 8, 12, 0, tzinfo=UTC), "declined"),
        (SeasonInviteStatus.CANCELED, datetime(2099, 1, 8, 12, 0, tzinfo=UTC), "canceled"),
        (SeasonInviteStatus.EXPIRED, datetime(2026, 1, 8, 12, 0, tzinfo=UTC), "expired"),
        # A pending invite past its 7 days is expired, though nothing has retired it yet.
        (SeasonInviteStatus.PENDING, datetime(2026, 1, 8, 12, 0, tzinfo=UTC), "expired"),
    ],
)
def test_invite_lookup_tells_the_invitee_the_invite_and_its_season(
    stored_status: SeasonInviteStatus, expires_at: datetime, status: str
) -> None:
    commissioner = _user(username="riker", display_name="Riker")
    invitee = _user(username="data")
    season = _open_season(commissioner, participant_limit=10)
    commissioner_row = _participant(
        season_id=season.id, user_id=commissioner.id, role=SeasonParticipantRole.COMMISSIONER
    )
    member_row = _participant(season_id=season.id, user_id=uuid.uuid4())
    invite = _invite(season, invitee, commissioner, status=stored_status, expires_at=expires_at)

    response, db = _lookup(
        "raw-token",
        viewer=invitee,
        execute_results=_lookup_rows(invite, season, commissioner, [commissioner_row, member_row]),
    )

    assert response.status_code == 200
    assert response.json() == {
        "invite": {
            "status": status,
            "expires_at": expires_at.isoformat().replace("+00:00", "Z"),
            "invited_by_display_name": "Riker",
            # Only a cancelled invite whose canceller loads names one; this one has none.
            "canceled_by_display_name": None,
            "season": {
                "id": str(season.id),
                "name": "Season 5",
                "set_code": "dsk",
                "season_start_date": "2099-06-01",
                "season_end_date": "2099-08-31",
                "playoff_start_date": "2099-09-07",
                "playoff_end_date": "2099-09-14",
                "active_player_count": 1,
                "participant_limit": 10,
                "initial_pack_count": 6,
                "joining_open": True,
                "is_full": False,
            },
        }
    }
    # Read-only.
    assert (db.added, db.flush_count, db.commit_count) == ([], 0, 0)


def test_invite_lookup_names_who_cancelled_the_invite_not_the_inviter() -> None:
    # A co-commissioner, or the commissioner publishing the schedule, can cancel (#754, AID-784).
    commissioner = _user(username="riker", display_name="Riker")
    co_commissioner = _user(username="worf", display_name="Worf")
    invitee = _user(username="data")
    season = _open_season(commissioner)
    invite = _invite(
        season,
        invitee,
        commissioner,
        status=SeasonInviteStatus.CANCELED,
        canceled_by_user_id=co_commissioner.id,
    )

    response, _ = _lookup(
        "raw-token",
        viewer=invitee,
        # Invite, season, inviter, canceller, set code, active members, published schedule.
        execute_results=[[invite], [season], [commissioner], [co_commissioner], ["dsk"], [], []],
    )

    assert response.status_code == 200
    body = response.json()["invite"]
    assert (body["invited_by_display_name"], body["canceled_by_display_name"]) == ("Riker", "Worf")


def test_invite_lookup_says_when_joining_is_closed_or_the_season_is_full() -> None:
    commissioner = _user(username="riker", display_name="Riker")
    invitee = _user(username="data")
    season = _open_season(commissioner, participant_limit=1)
    member_row = _participant(season_id=season.id, user_id=uuid.uuid4())
    invite = _invite(season, invitee, commissioner)

    response, _ = _lookup(
        "raw-token",
        viewer=invitee,
        execute_results=_lookup_rows(
            invite, season, commissioner, [member_row], published_schedule=[uuid.uuid4()]
        ),
    )

    assert response.status_code == 200
    season_body = response.json()["invite"]["season"]
    assert (season_body["joining_open"], season_body["is_full"]) == (False, True)
    assert (season_body["active_player_count"], season_body["participant_limit"]) == (1, 1)


def test_invite_lookup_tells_another_account_only_that_the_invite_is_not_theirs() -> None:
    commissioner = _user(username="riker", display_name="Riker")
    invitee = _user(username="data")
    other = _user(username="worf")
    season = _open_season(commissioner)
    invite = _invite(season, invitee, commissioner)

    response, db = _lookup(
        "raw-token",
        viewer=other,
        execute_results=_lookup_rows(invite, season, commissioner, []),
    )

    assert response.status_code == 200
    assert response.json() == {"invite": None}
    assert "Season 5" not in response.text and "Riker" not in response.text
    assert db.commit_count == 0


def test_invite_lookup_refuses_an_unknown_token_as_accept_does() -> None:
    response, _ = _lookup("unknown-token", viewer=_user(), execute_results=[[]])

    assert response.status_code == 400
    error = response.json()["error"]
    assert (error["code"], error["message"]) == (
        "invalid_or_expired_invite",
        "Invalid or expired invite.",
    )


def test_invite_lookup_refuses_a_token_over_512_characters_before_any_query() -> None:
    response, db = _lookup("x" * 513, viewer=_user(), execute_results=[[]])

    assert response.status_code == 422
    assert response.json()["error"]["details"][0]["loc"][-1] == "token"
    assert db.execute_results == [[]]
