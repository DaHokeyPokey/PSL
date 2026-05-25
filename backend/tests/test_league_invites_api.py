from __future__ import annotations

import asyncio
import uuid
from collections.abc import Generator
from datetime import UTC, date, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.security import secrets_match
from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.dependencies import get_email_sender, require_verified_user
from app.modules.auth.email import LeagueInviteEmailPreview
from app.modules.auth.models import GlobalRole, UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.cards.models import ScryfallSet
from app.modules.leagues import services as league_services
from app.modules.leagues.models import (
    League,
    LeagueInvite,
    LeagueInviteStatus,
    LeagueMembership,
    LeagueMembershipRole,
    LeagueMembershipStatus,
    LeagueStatus,
    LeagueVisibility,
    Notification,
    NotificationStatus,
    NotificationType,
    WeekDay,
)
from app.modules.users.models import User, UserStatus


class FakeDb:
    pass


class CapturingEmailSender:
    def __init__(self) -> None:
        self.account_previews: list[object] = []
        self.invite_previews: list[object] = []

    async def send_account_action_email(self, preview: object) -> None:
        self.account_previews.append(preview)

    async def send_league_invite_email(self, preview: object) -> None:
        self.invite_previews.append(preview)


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


class FakeLeagueSession:
    def __init__(self, execute_results: list[list[object]]) -> None:
        self.execute_results = execute_results
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0
        self.statements: list[object] = []

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.statements.append(statement)
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    yield
    app.dependency_overrides.clear()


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


def _verified_context(
    *,
    roles: tuple[GlobalRole, ...] = (),
    user: User | None = None,
) -> AuthenticatedSessionContext:
    context_user = user or _user()
    session = UserSession(
        id=uuid.uuid4(),
        user_id=context_user.id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
    )
    return AuthenticatedSessionContext(user=context_user, global_roles=roles, session=session)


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


def _league(set_id: uuid.UUID, creator_id: uuid.UUID, **overrides: object) -> League:
    values: dict[str, object] = {
        "id": uuid.uuid4(),
        "name": "Friday Night Sealed",
        "description": "A private description for members.",
        "status": LeagueStatus.DRAFT,
        "visibility": LeagueVisibility.PUBLIC,
        "created_by_user_id": creator_id,
        "selected_set_id": set_id,
        "season_start_date": date(2026, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "season_end_date": date(2026, 8, 31),
        "playoff_start_date": date(2026, 9, 7),
        "playoff_end_date": date(2026, 9, 14),
        "playoff_slots": 4,
        "league_size_limit": 8,
        "deck_minimum_size": 40,
        "max_copies_per_card": None,
    }
    values.update(overrides)
    return League(**values)


def _membership(
    *,
    league_id: uuid.UUID,
    user_id: uuid.UUID,
    role: LeagueMembershipRole = LeagueMembershipRole.MEMBER,
    status: LeagueMembershipStatus = LeagueMembershipStatus.ACTIVE,
) -> LeagueMembership:
    return LeagueMembership(
        id=uuid.uuid4(),
        league_id=league_id,
        user_id=user_id,
        role=role,
        status=status,
    )


def _invite(
    *,
    league_id: uuid.UUID,
    invitee_user_id: uuid.UUID,
    invited_by_user_id: uuid.UUID,
    token_hash: str = "sha256:invite-token",
    status: LeagueInviteStatus = LeagueInviteStatus.PENDING,
    expires_at: datetime | None = None,
) -> LeagueInvite:
    return LeagueInvite(
        id=uuid.uuid4(),
        league_id=league_id,
        invitee_user_id=invitee_user_id,
        invited_by_user_id=invited_by_user_id,
        token_hash=token_hash,
        status=status,
        expires_at=expires_at or datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
    )


def _notification(user_id: uuid.UUID, league_id: uuid.UUID) -> Notification:
    return Notification(
        id=uuid.uuid4(),
        user_id=user_id,
        league_id=league_id,
        actor_user_id=uuid.uuid4(),
        type=NotificationType.LEAGUE_INVITE,
        status=NotificationStatus.UNREAD,
        title="League invite",
        body="You were invited to Friday Night Sealed.",
        resource_type="league_invite",
        resource_id=uuid.uuid4(),
        metadata_json={"league_name": "Friday Night Sealed"},
        created_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )


def _require_service(name: str) -> Any:
    service = getattr(league_services, name, None)
    assert service is not None, f"league_services.{name} is missing"
    return service


def test_send_invite_route_sends_email_and_never_returns_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    sender = CapturingEmailSender()
    commissioner = _user(username="commish", display_name="Commissioner")
    invitee = _user(username="invitee", display_name="Invitee")
    set_record = _set_record()
    league = _league(set_record.id, commissioner.id)
    invite = _invite(
        league_id=league.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
    )
    preview = LeagueInviteEmailPreview(
        recipient_email=invitee.email,
        subject="League invite",
        action_url="http://localhost:5173/league-invites?token=raw-token",
        expires_at=datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
        league_name=league.name,
        invited_by_username=commissioner.username,
    )
    calls: list[dict[str, object]] = []

    async def fake_send_league_invite(*args: object, **kwargs: object) -> object:
        calls.append({"args": args, **kwargs})
        return league_services.LeagueInviteMutationResult(
            invite=invite,
            league=league,
            invitee=invitee,
            actor=commissioner,
            email_preview=preview,
        )

    monkeypatch.setattr(
        league_services,
        "send_league_invite",
        fake_send_league_invite,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_email_sender] = lambda: sender
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        user=commissioner
    )
    client = TestClient(app)

    response = client.post(
        f"/api/v1/leagues/{league.id}/invites",
        json={"invitee_user_id": str(invitee.id)},
    )

    assert response.status_code == 201
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["league_id"] == league.id
    assert calls[0]["actor_user_id"] == commissioner.id
    assert calls[0]["invitee_user_id"] == invitee.id
    assert sender.invite_previews == [preview]
    assert response.json()["invite"]["id"] == str(invite.id)
    assert response.json()["invite"]["invitee"]["username"] == "invitee"
    assert "sha256:" not in response.text
    assert "raw-token" not in response.text
    assert invitee.email not in response.text


def test_send_invite_service_hashes_token_creates_notification_and_audit() -> None:
    send_league_invite = _require_service("send_league_invite")
    commissioner = _user(username="commish")
    invitee = _user(username="invitee")
    set_record = _set_record()
    league = _league(set_record.id, commissioner.id)
    commissioner_membership = _membership(
        league_id=league.id,
        user_id=commissioner.id,
        role=LeagueMembershipRole.COMMISSIONER,
    )
    db = FakeLeagueSession(
        execute_results=[
            [league],
            [commissioner_membership],
            [invitee],
            [commissioner],
            [],
            [],
            [commissioner_membership],
            [],
        ]
    )

    result = asyncio.run(
        send_league_invite(
            db,
            league_id=league.id,
            actor_user_id=commissioner.id,
            actor_is_admin=False,
            invitee_user_id=invitee.id,
            invite_base_url="http://localhost:5173/league-invites",
            request_id="request-123",
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    created_invite = next(item for item in db.added if isinstance(item, LeagueInvite))
    notification = next(item for item in db.added if isinstance(item, Notification))
    audit_log = next(item for item in db.added if isinstance(item, AuditLog))
    assert result.invite is created_invite
    assert result.invitee is invitee
    assert len(result.raw_invite_token) >= 32
    assert result.raw_invite_token not in created_invite.token_hash
    assert created_invite.token_hash.startswith("sha256:")
    assert secrets_match(
        result.raw_invite_token,
        created_invite.token_hash,
        purpose=league_services.INVITE_TOKEN_HASH_PURPOSE,
    )
    assert created_invite.expires_at == datetime(2026, 6, 1, 12, 0, tzinfo=UTC)
    assert notification.user_id == invitee.id
    assert notification.type is NotificationType.LEAGUE_INVITE
    assert notification.resource_id == created_invite.id
    assert "token" not in notification.metadata_json
    assert audit_log.action == "invite.send"
    assert audit_log.outcome is AuditOutcome.SUCCEEDED
    assert audit_log.league_id == league.id
    assert audit_log.metadata_json == {"invitee_user_id": str(invitee.id)}
    assert "token" not in str(audit_log.metadata_json).casefold()
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_accept_invite_service_adds_member_and_marks_invite_accepted() -> None:
    accept_league_invite = _require_service("accept_league_invite")
    commissioner = _user(username="commish")
    invitee = _user(username="invitee")
    set_record = _set_record()
    league = _league(set_record.id, commissioner.id)
    raw_token = "raw-invite-token"
    token_hash = league_services.league_invite_token_hash(raw_token)
    invite = _invite(
        league_id=league.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash=token_hash,
        expires_at=datetime(2026, 5, 26, 12, 0, tzinfo=UTC),
    )
    commissioner_membership = _membership(
        league_id=league.id,
        user_id=commissioner.id,
        role=LeagueMembershipRole.COMMISSIONER,
    )
    db = FakeLeagueSession(
        execute_results=[
            [invite],
            [league],
            [commissioner_membership],
            [invitee],
            [commissioner],
            [],
        ]
    )

    result = asyncio.run(
        accept_league_invite(
            db,
            actor_user_id=invitee.id,
            raw_invite_token=raw_token,
            request_id="request-123",
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    created_membership = next(item for item in db.added if isinstance(item, LeagueMembership))
    audit_log = next(item for item in db.added if isinstance(item, AuditLog))
    assert result.invite is invite
    assert invite.status is LeagueInviteStatus.ACCEPTED
    assert invite.accepted_at == datetime(2026, 5, 25, 12, 0, tzinfo=UTC)
    assert created_membership.league_id == league.id
    assert created_membership.user_id == invitee.id
    assert created_membership.role is LeagueMembershipRole.MEMBER
    assert audit_log.action == "invite.accept"
    assert audit_log.metadata_json == {"invite_id": str(invite.id)}
    assert "raw-invite-token" not in str(audit_log.metadata_json)
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_accept_invite_capacity_failure_notifies_commissioner_without_joining() -> None:
    accept_league_invite = _require_service("accept_league_invite")
    commissioner = _user(username="commish")
    invitee = _user(username="invitee")
    existing_member = _user(username="member")
    set_record = _set_record()
    league = _league(set_record.id, commissioner.id, league_size_limit=2)
    raw_token = "raw-invite-token"
    invite = _invite(
        league_id=league.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash=league_services.league_invite_token_hash(raw_token),
    )
    commissioner_membership = _membership(
        league_id=league.id,
        user_id=commissioner.id,
        role=LeagueMembershipRole.COMMISSIONER,
    )
    member_membership = _membership(league_id=league.id, user_id=existing_member.id)
    db = FakeLeagueSession(
        execute_results=[
            [invite],
            [league],
            [commissioner_membership, member_membership],
            [commissioner_membership, member_membership],
        ]
    )

    with pytest.raises(league_services.LeagueInviteCapacityError) as exc_info:
        asyncio.run(
            accept_league_invite(
                db,
                actor_user_id=invitee.id,
                raw_invite_token=raw_token,
                now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "league_capacity_full"
    assert not any(isinstance(item, LeagueMembership) for item in db.added)
    notification = next(item for item in db.added if isinstance(item, Notification))
    assert notification.user_id == commissioner.id
    assert notification.type is NotificationType.INVITE_CAPACITY_FAILED
    assert invite.status is LeagueInviteStatus.PENDING
    assert db.commit_count == 1


def test_decline_invite_service_notifies_commissioner_and_audits() -> None:
    decline_league_invite = _require_service("decline_league_invite")
    commissioner = _user(username="commish")
    invitee = _user(username="invitee")
    set_record = _set_record()
    league = _league(set_record.id, commissioner.id)
    raw_token = "raw-invite-token"
    invite = _invite(
        league_id=league.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash=league_services.league_invite_token_hash(raw_token),
    )
    commissioner_membership = _membership(
        league_id=league.id,
        user_id=commissioner.id,
        role=LeagueMembershipRole.COMMISSIONER,
    )
    db = FakeLeagueSession(
        execute_results=[[invite], [league], [invitee], [commissioner], [commissioner_membership]]
    )

    result = asyncio.run(
        decline_league_invite(
            db,
            actor_user_id=invitee.id,
            raw_invite_token=raw_token,
            request_id="request-123",
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    notification = next(item for item in db.added if isinstance(item, Notification))
    audit_log = next(item for item in db.added if isinstance(item, AuditLog))
    assert result.invite is invite
    assert invite.status is LeagueInviteStatus.DECLINED
    assert invite.declined_at == datetime(2026, 5, 25, 12, 0, tzinfo=UTC)
    assert notification.user_id == commissioner.id
    assert notification.type is NotificationType.INVITE_DECLINED
    assert audit_log.action == "invite.decline"
    assert audit_log.metadata_json == {"invite_id": str(invite.id)}
    assert "raw-invite-token" not in str(audit_log.metadata_json)


def test_remove_member_service_marks_non_commissioner_removed_and_audits() -> None:
    remove_league_member = _require_service("remove_league_member")
    commissioner = _user(username="commish")
    member = _user(username="member")
    set_record = _set_record()
    league = _league(set_record.id, commissioner.id)
    commissioner_membership = _membership(
        league_id=league.id,
        user_id=commissioner.id,
        role=LeagueMembershipRole.COMMISSIONER,
    )
    member_membership = _membership(league_id=league.id, user_id=member.id)
    db = FakeLeagueSession(
        execute_results=[[league], [commissioner_membership], [member_membership]]
    )

    result = asyncio.run(
        remove_league_member(
            db,
            league_id=league.id,
            actor_user_id=commissioner.id,
            actor_is_admin=False,
            member_user_id=member.id,
            request_id="request-123",
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    audit_log = next(item for item in db.added if isinstance(item, AuditLog))
    assert result.membership is member_membership
    assert member_membership.status is LeagueMembershipStatus.REMOVED
    assert member_membership.removed_by_user_id == commissioner.id
    assert member_membership.removed_at == datetime(2026, 5, 25, 12, 0, tzinfo=UTC)
    assert audit_log.action == "membership.remove"
    assert audit_log.resource_id == member_membership.id
    assert audit_log.metadata_json == {"member_user_id": str(member.id)}


def test_notifications_route_returns_current_user_safe_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    actor = _user()
    league_id = uuid.uuid4()
    notification = _notification(actor.id, league_id)

    async def fake_list_notifications(*args: object, **kwargs: object) -> object:
        assert args == (fake_db,)
        assert kwargs == {
            "actor_user_id": actor.id,
            "status_filter": NotificationStatus.UNREAD,
            "limit": 25,
            "offset": 0,
        }
        return league_services.NotificationPage(
            notifications=[notification],
            limit=25,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(
        league_services,
        "list_notifications",
        fake_list_notifications,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=actor)
    client = TestClient(app)

    response = client.get("/api/v1/leagues/notifications", params={"status": "unread"})

    assert response.status_code == 200
    assert response.json()["items"][0]["id"] == str(notification.id)
    assert response.json()["items"][0]["type"] == "league_invite"
    assert "token" not in response.text
    assert "sha256:" not in response.text
    assert actor.email not in response.text


def test_mark_notification_read_requires_current_user_ownership() -> None:
    mark_notification_read = _require_service("mark_notification_read")
    actor = _user()
    other_user_id = uuid.uuid4()
    notification = _notification(other_user_id, uuid.uuid4())
    db = FakeLeagueSession(execute_results=[[notification]])

    with pytest.raises(league_services.NotificationNotFoundError):
        asyncio.run(
            mark_notification_read(
                db,
                notification_id=notification.id,
                actor_user_id=actor.id,
                now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
            )
        )

    assert notification.status is NotificationStatus.UNREAD
    assert db.commit_count == 0
