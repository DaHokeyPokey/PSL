from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime, timedelta
from unittest.mock import ANY

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog
from app.modules.auth.dependencies import get_email_sender, require_verified_user
from app.modules.auth.email import LocalEmailPreviewSender
from app.modules.auth.models import Role
from app.modules.auth.rbac import MEMBER_BASELINE_PERMISSIONS
from app.modules.seasons import membership as season_membership
from app.modules.seasons import schedules as season_schedules
from app.modules.seasons import services as season_services
from app.modules.seasons import shared as season_shared
from app.modules.seasons.models import (
    Notification,
    Season,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonStatus,
)
from app.modules.seasons.services import (
    SeasonInviteMutationResult,
    SeasonParticipantResult,
    SeasonParticipantsPage,
    SeasonParticipationCapabilities,
)
from app.modules.users.models import User
from tests.support.season_api_fixtures import (
    FakeDb,
    FakeExecuteResult,
    FakeSeasonSession,
    SQLiteSeasonSession,
    _cancel_cleanup_engine,
    _create_cancel_cleanup_sqlite_tables,
    _season,
    _set_record,
    _user,
    _verified_context,
    clear_dependency_overrides,  # noqa: F401
)


def test_list_participants_returns_capabilities_pending_items_and_actions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    member = _user(username="member", display_name="Member")
    member.avatar_path = f"{member.id}-0f1e2d3c4b5a6978.png"
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id)
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=member.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite_acceptance",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    commissioner_seat = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="season_creation",
        joined_at=datetime(2026, 5, 24, 12, 0, tzinfo=UTC),
    )
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=member.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:invite",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    calls: list[dict[str, object]] = []

    async def fake_list_participants(*args: object, **kwargs: object) -> SeasonParticipantsPage:
        calls.append({"args": args, **kwargs})
        return SeasonParticipantsPage(
            results=[
                SeasonParticipantResult(
                    participant=participant,
                    user=member,
                    available_actions=("remove",),
                ),
                SeasonParticipantResult(
                    participant=commissioner_seat,
                    user=commissioner,
                    available_actions=(),
                ),
            ],
            pending_invites=[
                SeasonInviteMutationResult(
                    invite=invite,
                    season=season,
                    invitee=member,
                    actor=commissioner,
                )
            ],
            capabilities=SeasonParticipationCapabilities(
                can_invite_users=True,
                can_remove_participants=True,
            ),
            limit=50,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(season_services, "list_season_participants", fake_list_participants)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        user=commissioner, permissions=("season_invites.write",)
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{season.id}/participants")

    assert response.status_code == 200
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["season_id"] == season.id
    # The service offers invites and removals only with the account's key (#902).
    assert calls[0]["actor_permissions"] == ("season_invites.write",)
    assert response.json() == {
        "items": [
            {
                "id": str(participant.id),
                "user": {
                    "id": str(member.id),
                    "username": "member",
                    "display_name": "Member",
                    "avatar_url": (
                        f"/api/v1/seasons/{season.id}/members/{member.id}/avatar?v=0f1e2d3c4b5a6978"
                    ),
                },
                "role": "member",
                "status": "active",
                "joined_via": "invite_acceptance",
                "joined_at": "2026-05-25T12:00:00Z",
                "removed_at": None,
                "available_actions": ["remove"],
            },
            {
                "id": str(commissioner_seat.id),
                "user": {
                    "id": str(commissioner.id),
                    "username": "commish",
                    "display_name": "Player",
                    "avatar_url": None,
                },
                "role": "commissioner",
                "status": "active",
                "joined_via": "season_creation",
                "joined_at": "2026-05-24T12:00:00Z",
                "removed_at": None,
                "available_actions": [],
            },
        ],
        "pending_invites": [
            {
                "id": str(invite.id),
                "season_id": str(season.id),
                "invitee": {
                    "id": str(member.id),
                    "username": "member",
                    "display_name": "Member",
                },
                "invited_by": {
                    "id": str(commissioner.id),
                    "username": "commish",
                    "display_name": "Player",
                },
                "status": "pending",
                "expires_at": "2026-06-01T12:00:00Z",
                "sent_at": "2026-05-25T12:00:00Z",
                "resent_at": None,
                "accepted_at": None,
                "declined_at": None,
                "canceled_at": None,
                "available_actions": [],
            }
        ],
        "capabilities": {
            "can_invite_users": True,
            "can_remove_participants": True,
        },
        "pagination": {"limit": 50, "offset": 0, "has_more": False},
    }
    assert "token" not in response.text

def test_commissioner_invite_search_returns_username_only_candidates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    member = _user(username="embermage", email="ember@example.test", display_name="Ember Mage")
    declined_member = _user(
        username="declinedmage",
        email="declined@example.test",
        display_name="Declined Mage",
    )
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id, status=SeasonStatus.SCHEDULED)
    declined_invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=declined_member.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:declined",
        status=SeasonInviteStatus.DECLINED,
        expires_at=datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        declined_at=datetime(2026, 5, 26, 12, 0, tzinfo=UTC),
    )
    calls: list[dict[str, object]] = []

    async def fake_search_season_invite_candidates(
        *args: object,
        **kwargs: object,
    ) -> season_services.SeasonInviteCandidatePage:
        calls.append({"args": args, **kwargs})
        return season_services.SeasonInviteCandidatePage(
            results=[
                season_services.SeasonInviteCandidateResult(
                    user=member,
                    invite_status="inviteable",
                    can_invite=True,
                ),
                season_services.SeasonInviteCandidateResult(
                    user=declined_member,
                    invite=declined_invite,
                    invite_status="declined",
                    can_invite=True,
                ),
            ],
            limit=25,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(
        season_services,
        "search_season_invite_candidates",
        fake_search_season_invite_candidates,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_invites.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get(f"/api/v1/seasons/{season.id}/invites/search?q=ember&limit=25&offset=0")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_permissions": ("season_invites.write",),
            "actor_user_id": commissioner.id,
            "limit": 25,
            "offset": 0,
            "query": "ember",
            "season_id": season.id,
        }
    ]
    assert response.json() == {
        "items": [
            {
                "user_id": str(member.id),
                "username": "embermage",
                "invite_id": None,
                "invite_status": "inviteable",
                "can_invite": True,
            },
            {
                "user_id": str(declined_member.id),
                "username": "declinedmage",
                "invite_id": str(declined_invite.id),
                "invite_status": "declined",
                "can_invite": True,
            },
        ],
        "pagination": {"limit": 25, "offset": 0, "has_more": False},
    }
    assert "ember@example.test" not in response.text
    assert "Ember Mage" not in response.text


def test_commissioner_invite_search_refuses_a_nul_in_the_query(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # PostgreSQL refuses NUL in text, so the search answered 500 (#635).
    calls: list[dict[str, object]] = []

    async def fake_search_season_invite_candidates(
        *args: object,
        **kwargs: object,
    ) -> season_services.SeasonInviteCandidatePage:
        calls.append(kwargs)
        return season_services.SeasonInviteCandidatePage(
            results=[], limit=25, offset=0, has_more=False
        )

    monkeypatch.setattr(
        season_services,
        "search_season_invite_candidates",
        fake_search_season_invite_candidates,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_invites.write",),
    )

    response = TestClient(app).get(
        f"/api/v1/seasons/{uuid.uuid4()}/invites/search", params={"q": "em\x00ber"}
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_text_nul"
    assert calls == []


@pytest.mark.parametrize(
    ("service_name", "method", "path", "body"),
    [
        ("send_season_invite", "POST", "invites", {"invitee_user_id": str(uuid.uuid4())}),
        ("remove_season_participant", "DELETE", f"participants/{uuid.uuid4()}", None),
    ],
)
def test_invite_and_remove_require_invites_write_permission(
    monkeypatch: pytest.MonkeyPatch,
    service_name: str,
    method: str,
    path: str,
    body: dict[str, str] | None,
) -> None:
    # A season's commissioner whose global commissioner role was removed (#585).
    calls: list[object] = []

    async def fake_service(*args: object, **kwargs: object) -> None:
        calls.append(kwargs)

    monkeypatch.setattr(season_services, service_name, fake_service)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        user=_user(username="commish")
    )

    response = TestClient(app).request(method, f"/api/v1/seasons/{uuid.uuid4()}/{path}", json=body)

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"
    assert calls == []


@pytest.mark.parametrize(
    ("service_name", "method", "path", "body", "expected_status"),
    [
        ("send_season_invite", "POST", "invites", {"invitee_user_id": str(uuid.uuid4())}, 201),
        ("remove_season_participant", "DELETE", f"participants/{uuid.uuid4()}", None, 204),
    ],
)
def test_invite_and_remove_succeed_with_only_invites_write_permission(
    monkeypatch: pytest.MonkeyPatch,
    service_name: str,
    method: str,
    path: str,
    body: dict[str, str] | None,
    expected_status: int,
) -> None:
    # A non-admin season commissioner holding only the required grant (#585).
    commissioner = _user(username="commish")
    invitee = _user(username="member")
    season = _season(_set_record().id, commissioner.id, status=SeasonStatus.SCHEDULED)
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:invite",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2026, 7, 1, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    calls: list[dict[str, object]] = []

    async def fake_service(*args: object, **kwargs: object) -> SeasonInviteMutationResult:
        calls.append(kwargs)
        # The remove route ignores the result.
        return SeasonInviteMutationResult(
            invite=invite, season=season, invitee=invitee, actor=commissioner
        )

    monkeypatch.setattr(season_services, service_name, fake_service)
    app.dependency_overrides[get_db_session] = lambda: FakeSeasonSession([])
    app.dependency_overrides[get_email_sender] = lambda: LocalEmailPreviewSender()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_invites.write",), user=commissioner
    )

    response = TestClient(app).request(method, f"/api/v1/seasons/{season.id}/{path}", json=body)

    assert response.status_code == expected_status
    assert len(calls) == 1
    assert (calls[0]["actor_user_id"], calls[0]["actor_is_admin"]) == (commissioner.id, False)

def test_invite_candidate_search_does_not_match_email_substrings() -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        actor.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    db = FakeSeasonSession(execute_results=[[season], [commissioner_participant], [], []])

    asyncio.run(
        season_services.search_season_invite_candidates(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_is_admin=False,
            actor_permissions=("season_invites.write",),
            query="example.test",
            limit=25,
            offset=0,
        )
    )

    user_search_predicate = str(db.executed_statements[3]).split("WHERE ", maxsplit=1)[1]
    assert "users.email" not in user_search_predicate
    assert "users.username" in user_search_predicate
    assert "users.display_name" in user_search_predicate

@pytest.mark.parametrize(
    ("query", "expected_usernames"),
    [("_", ["bob_smith"]), ("%", ["carol"]), ("ali", ["alice"])],
)
def test_invite_candidate_search_matches_percent_and_underscore_as_typed(
    query: str,
    expected_usernames: list[str],
) -> None:
    commissioner = _user(username="commish", display_name="Commish")
    season = _season(
        uuid.uuid4(),
        commissioner.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    session = Session(_cancel_cleanup_engine())
    _create_cancel_cleanup_sqlite_tables(
        session,
        models=(User, Season, SeasonParticipant, SeasonInvite, SeasonSchedule),
    )
    layers: list[list[object]] = [
        [
            commissioner,
            _user(username="alice", display_name="Alice"),
            _user(username="bob_smith", display_name="Bob Smith"),
            _user(username="carol", display_name="Carol 100%"),
        ],
        [season],
        [
            SeasonParticipant(
                id=uuid.uuid4(),
                season_id=season.id,
                user_id=commissioner.id,
                role=SeasonParticipantRole.COMMISSIONER,
                status=SeasonParticipantStatus.ACTIVE,
                joined_via="commissioner_action",
            )
        ],
    ]
    for layer in layers:
        session.add_all(layer)
        session.flush()
    session.commit()

    page = asyncio.run(
        season_services.search_season_invite_candidates(
            SQLiteSeasonSession(session),
            season_id=season.id,
            actor_user_id=commissioner.id,
            actor_is_admin=False,
            actor_permissions=("season_invites.write",),
            query=query,
            limit=25,
            offset=0,
        )
    )

    assert [result.user.username for result in page.results] == expected_usernames

def test_commissioner_cancel_invite_marks_pending_invite_canceled() -> None:
    actor = _user(username="commish")
    invitee = _user(username="member")
    set_record = _set_record()
    season = _season(
        set_record.id,
        actor.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=actor.id,
        token_hash="sha256:invite",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [commissioner_participant],
            [invite],
            [invitee],
            [actor],
        ]
    )
    timestamp = datetime(2026, 6, 25, 13, 0, tzinfo=UTC)

    result = asyncio.run(
        season_services.cancel_season_invite(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_is_admin=False,
            invite_id=invite.id,
            request_id="request-123",
            now=timestamp,
        )
    )

    audit_events = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.invite is invite
    assert result.invitee is invitee
    assert result.actor is actor
    assert invite.status is SeasonInviteStatus.CANCELED
    assert invite.canceled_at == timestamp
    assert invite.canceled_by_user_id == actor.id
    assert audit_events[0].action == "invite.cancel"
    assert db.commit_count == 1

def test_current_user_accepts_invite_by_id_without_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id, status=SeasonStatus.SCHEDULED)
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:invite",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    calls: list[dict[str, object]] = []

    async def fake_accept_current_user_season_invite(
        *args: object,
        **kwargs: object,
    ) -> SeasonInviteMutationResult:
        calls.append({"args": args, **kwargs})
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=commissioner,
        )

    monkeypatch.setattr(
        season_services,
        "accept_current_user_season_invite",
        fake_accept_current_user_season_invite,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(user=invitee)
    client = TestClient(app)

    response = client.post(
        f"/api/v1/seasons/invites/{invite.id}/accept",
        headers={"x-request-id": "request-123"},
    )

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_user_id": invitee.id,
            "invite_id": invite.id,
            "request_id": "request-123",
        }
    ]
    assert response.json()["invite"]["id"] == str(invite.id)
    assert "token" not in response.text

class PublishedScheduleSession(FakeSeasonSession):
    """Answers the published-schedule lookup; every other query stays in queue order."""

    async def execute(self, statement: object) -> FakeExecuteResult:
        if "season_schedules" in str(statement):
            return FakeExecuteResult([uuid.uuid4()])
        return await super().execute(statement)


def _scheduled_future_season(commissioner_id: uuid.UUID) -> Season:
    return _season(
        _set_record().id,
        commissioner_id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )


def _commissioner_row(season: Season, commissioner_id: uuid.UUID) -> SeasonParticipant:
    return SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=commissioner_id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )


def test_invite_cannot_be_accepted_by_id_once_a_schedule_is_published() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:pending",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    db = PublishedScheduleSession(
        execute_results=[
            [invite],
            [season],
            [SeasonInviteStatus.PENDING],
            [],
            [invitee],
            [commissioner],
            [],
        ]
    )

    with pytest.raises(season_services.SeasonParticipationWindowError):
        asyncio.run(
            season_services.accept_current_user_season_invite(
                db,
                actor_user_id=invitee.id,
                invite_id=invite.id,
                request_id="request-accept",
                now=datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
            )
        )

    assert not [item for item in db.added if isinstance(item, SeasonParticipant)]


def test_invite_cannot_be_accepted_by_token_once_a_schedule_is_published() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash=season_shared.season_invite_token_hash("raw-token"),
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    db = PublishedScheduleSession(
        execute_results=[
            [invite],
            [season],
            [SeasonInviteStatus.PENDING],
            [],
            [invitee],
            [commissioner],
            [],
        ]
    )

    with pytest.raises(season_services.SeasonParticipationWindowError):
        asyncio.run(
            season_services.accept_season_invite(
                db,
                actor_user_id=invitee.id,
                raw_invite_token="raw-token",
                request_id="request-accept",
                now=datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
            )
        )

    assert not [item for item in db.added if isinstance(item, SeasonParticipant)]


def test_invite_cannot_be_sent_once_a_schedule_is_published() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    commissioner_row = _commissioner_row(season, commissioner.id)
    db = PublishedScheduleSession(
        execute_results=[
            [season],
            [commissioner_row],
            [invitee],
            [commissioner],
            [],
            [],
            [commissioner_row],
            [],
        ]
    )

    with pytest.raises(season_services.SeasonParticipationWindowError):
        asyncio.run(
            season_services.send_season_invite(
                db,
                season_id=season.id,
                actor_user_id=commissioner.id,
                actor_is_admin=False,
                invitee_user_id=invitee.id,
                invite_base_url="https://app.example.test/season-invites",
                request_id="request-send",
                now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
            )
        )

    assert not [item for item in db.added if isinstance(item, SeasonInvite)]


EXPIRED_AT = datetime(2026, 6, 25, 12, 0, tzinfo=UTC)


def _expired_invite(
    season: Season,
    invitee_id: uuid.UUID,
    commissioner_id: uuid.UUID,
) -> SeasonInvite:
    return SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee_id,
        invited_by_user_id=commissioner_id,
        token_hash=f"sha256:{uuid.uuid4()}",
        status=SeasonInviteStatus.PENDING,
        expires_at=EXPIRED_AT,
        sent_at=datetime(2026, 6, 18, 12, 0, tzinfo=UTC),
    )


def _send_invite(
    db: FakeSeasonSession,
    *,
    season: Season,
    commissioner: User,
    invitee: User,
) -> SeasonInviteMutationResult:
    return asyncio.run(
        season_services.send_season_invite(
            db,
            season_id=season.id,
            actor_user_id=commissioner.id,
            actor_is_admin=False,
            invitee_user_id=invitee.id,
            invite_base_url="https://app.example.test/season-invites",
            request_id="request-send",
            now=EXPIRED_AT,
        )
    )


def _answer_by(
    action: str,
    path: str,
    db: FakeSeasonSession,
    *,
    invite: SeasonInvite,
    invitee: User,
    now: datetime | None = None,
) -> SeasonInviteMutationResult:
    """Accepts or declines from Profile (by id) or from the email link (by token)."""
    if path == "by_id":
        by_id = (
            season_services.accept_current_user_season_invite
            if action == "accept"
            else season_services.decline_current_user_season_invite
        )
        return asyncio.run(by_id(db, actor_user_id=invitee.id, invite_id=invite.id, now=now))
    by_token = (
        season_services.accept_season_invite
        if action == "accept"
        else season_services.decline_season_invite
    )
    return asyncio.run(
        by_token(db, actor_user_id=invitee.id, raw_invite_token="raw-token", now=now)
    )


def _answer_rows(
    invite: SeasonInvite, season: Season, invitee: User, commissioner: User
) -> list[list[object]]:
    # Enough for the answer to go through: the invite, the season lock and its status re-read,
    # the two accounts, then the commissioners told about a decline.
    return [
        [invite],
        [season],
        [SeasonInviteStatus.PENDING],
        [invitee],
        [commissioner],
        [_commissioner_row(season, commissioner.id)],
    ]


@pytest.mark.parametrize("path", ["by_id", "by_token"])
@pytest.mark.parametrize("action", ["accept", "decline"])
def test_an_invite_past_its_seven_days_is_refused_and_kept_as_expired(
    action: str, path: str
) -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    invite = _expired_invite(season, invitee.id, commissioner.id)
    invite.token_hash = season_shared.season_invite_token_hash("raw-token")
    db = FakeSeasonSession(execute_results=_answer_rows(invite, season, invitee, commissioner))

    with pytest.raises(season_services.InvalidSeasonInviteTokenError):
        _answer_by(action, path, db, invite=invite, invitee=invitee, now=EXPIRED_AT)

    # Kept as history (#953): the refusal stores the expiry alone and tells no one.
    assert invite.status is SeasonInviteStatus.EXPIRED
    assert db.added == []
    assert db.commit_count == 1


def _season_past_its_first_week(commissioner_id: uuid.UUID) -> Season:
    # Three weeks in with no schedule published: joining closed at the first week's cutoff.
    start = season_shared._business_today() - timedelta(weeks=3)
    return _season(
        _set_record().id,
        commissioner_id,
        status=SeasonStatus.ACTIVE,
        season_start_date=start,
        season_end_date=start + timedelta(weeks=8),
        playoff_start_date=start + timedelta(weeks=9),
        playoff_end_date=start + timedelta(weeks=10),
    )


def _invite_inside_its_seven_days(
    season: Season, invitee_id: uuid.UUID, commissioner_id: uuid.UUID
) -> SeasonInvite:
    invite = _expired_invite(season, invitee_id, commissioner_id)
    invite.token_hash = season_shared.season_invite_token_hash("raw-token")
    invite.expires_at = datetime.now(UTC) + timedelta(days=3)
    return invite


@pytest.mark.parametrize("path", ["by_id", "by_token"])
@pytest.mark.parametrize(
    ("action", "refusal"),
    [
        # Accept keeps saying why (#637); decline answers as for any expired invite.
        ("accept", season_services.SeasonParticipationWindowError),
        ("decline", season_services.InvalidSeasonInviteTokenError),
    ],
)
def test_an_invite_is_refused_and_kept_as_expired_once_joining_closes(
    action: str, refusal: type[Exception], path: str
) -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _season_past_its_first_week(commissioner.id)
    invite = _invite_inside_its_seven_days(season, invitee.id, commissioner.id)
    db = FakeSeasonSession(execute_results=_answer_rows(invite, season, invitee, commissioner))

    with pytest.raises(refusal):
        _answer_by(action, path, db, invite=invite, invitee=invitee)

    # No member, notice or audit row: the refusal stores the expiry alone.
    assert invite.status is SeasonInviteStatus.EXPIRED
    assert db.added == []
    assert db.commit_count == 1


def test_a_commissioner_cannot_cancel_an_invite_once_joining_closes() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _season_past_its_first_week(commissioner.id)
    invite = _invite_inside_its_seven_days(season, invitee.id, commissioner.id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [_commissioner_row(season, commissioner.id)],
            [invite],
            [invitee],
            [commissioner],
        ]
    )

    with pytest.raises(season_services.SeasonInviteValidationError) as refused:
        asyncio.run(
            season_services.cancel_season_invite(
                db,
                season_id=season.id,
                actor_user_id=commissioner.id,
                actor_is_admin=False,
                invite_id=invite.id,
            )
        )

    # As for an invite that already expired: it is no longer pending (#953).
    assert (refused.value.status_code, refused.value.code) == (409, "invite_not_pending")
    assert invite.status is SeasonInviteStatus.EXPIRED
    assert (invite.canceled_at, invite.canceled_by_user_id) == (None, None)
    assert db.added == []
    assert db.commit_count == 1


class SeasonLockWaitSession(FakeSeasonSession):
    """Lets the clock run on while the season row lock is waited for; read the time from `now`."""

    def __init__(
        self,
        execute_results: list[list[object]],
        *,
        before_wait: datetime,
        after_wait: datetime,
    ) -> None:
        super().__init__(execute_results=execute_results)
        self.now = before_wait
        self.after_wait = after_wait

    async def execute(self, statement: object) -> FakeExecuteResult:
        sql = str(statement)
        if "FROM seasons" in sql and sql.endswith("FOR UPDATE"):
            self.now = self.after_wait
        return await super().execute(statement)


# The default season starts Monday 2026-06-01 with weeks from Saturday, so joining closes at the end
# of Friday 2026-06-05 in New York: 04:00 UTC the next day.
FIRST_WEEK_CUTOFF_AT = datetime(2026, 6, 6, 4, 0, tzinfo=UTC)


def _invite_ending_at_the_lock(
    ends: str, invitee: User, commissioner: User
) -> tuple[Season, SeasonInvite, datetime]:
    """A live invite, and the moment the lock is granted: just as its 7 days or joining end."""
    if ends == "seven_days":
        season = _scheduled_future_season(commissioner.id)
        invite = _expired_invite(season, invitee.id, commissioner.id)
        return season, invite, invite.expires_at
    season = _season(_set_record().id, commissioner.id, status=SeasonStatus.ACTIVE)
    invite = _expired_invite(season, invitee.id, commissioner.id)
    invite.expires_at = FIRST_WEEK_CUTOFF_AT + timedelta(days=3)
    return season, invite, FIRST_WEEK_CUTOFF_AT


@pytest.mark.parametrize("ends", ["seven_days", "first_week_cutoff"])
def test_cancel_refuses_an_invite_that_ends_while_waiting_for_the_season_lock(
    ends: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season, invite, lock_granted_at = _invite_ending_at_the_lock(ends, invitee, commissioner)
    db = SeasonLockWaitSession(
        [[season], [_commissioner_row(season, commissioner.id)], [invite], [invitee], [commissioner]],
        before_wait=lock_granted_at - timedelta(seconds=1),
        after_wait=lock_granted_at,
    )
    monkeypatch.setattr(season_membership, "utc_now", lambda: db.now)

    with pytest.raises(season_services.SeasonInviteValidationError) as refused:
        asyncio.run(
            season_services.cancel_season_invite(
                db,
                season_id=season.id,
                actor_user_id=commissioner.id,
                actor_is_admin=False,
                invite_id=invite.id,
            )
        )

    # Judged by the time the lock was granted (#953): no cancel, audit or notice, only the expiry.
    assert (refused.value.status_code, refused.value.code) == (409, "invite_not_pending")
    assert invite.status is SeasonInviteStatus.EXPIRED
    assert (invite.canceled_at, invite.canceled_by_user_id) == (None, None)
    assert db.added == []
    assert db.commit_count == 1


def test_send_refuses_once_joining_closes_while_waiting_for_the_season_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _season(_set_record().id, commissioner.id, status=SeasonStatus.ACTIVE)
    commissioner_row = _commissioner_row(season, commissioner.id)
    # Enough to send: the lock, the commissioner, no published schedule, the two accounts, no
    # seat or invite for the invitee, the members, no other invites.
    db = SeasonLockWaitSession(
        [[season], [commissioner_row], [], [invitee], [commissioner], [], [], [commissioner_row], []],
        before_wait=FIRST_WEEK_CUTOFF_AT - timedelta(seconds=1),
        after_wait=FIRST_WEEK_CUTOFF_AT,
    )
    monkeypatch.setattr(season_membership, "utc_now", lambda: db.now)

    with pytest.raises(season_services.SeasonParticipationWindowError):
        asyncio.run(
            season_services.send_season_invite(
                db,
                season_id=season.id,
                actor_user_id=commissioner.id,
                actor_is_admin=False,
                invitee_user_id=invitee.id,
                invite_base_url="https://app.example.test/season-invites",
            )
        )

    assert db.added == []
    assert db.commit_count == 0


@pytest.mark.parametrize("path", ["by_id", "by_token"])
@pytest.mark.parametrize("action", ["accept", "decline"])
def test_an_answer_is_stamped_with_the_time_the_season_lock_was_granted(
    action: str, path: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    invite = _expired_invite(season, invitee.id, commissioner.id)
    invite.token_hash = season_shared.season_invite_token_hash("raw-token")
    lock_granted_at = EXPIRED_AT - timedelta(minutes=1)
    rows = _answer_rows(invite, season, invitee, commissioner)
    if action == "accept":
        # Accept looks for a published schedule and counts the members before the two accounts.
        rows = [*rows[:3], [], [_commissioner_row(season, commissioner.id)], *rows[3:5]]
    db = SeasonLockWaitSession(
        rows, before_wait=lock_granted_at - timedelta(hours=1), after_wait=lock_granted_at
    )
    monkeypatch.setattr(season_membership, "utc_now", lambda: db.now)

    _answer_by(action, path, db, invite=invite, invitee=invitee)

    # The same clock that found the invite still live (#953).
    answered_at = invite.accepted_at if action == "accept" else invite.declined_at
    assert answered_at == lock_granted_at


def test_season_detail_does_not_count_an_invite_once_joining_closes() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _season_past_its_first_week(commissioner.id)
    db = FakeSeasonSession(
        execute_results=[
            [],
            [_invite_inside_its_seven_days(season, invitee.id, commissioner.id)],
            [],
        ]
    )

    detail = asyncio.run(
        season_shared._build_detail_result(
            db,
            season=season,
            selected_set=None,
            actor_user_id=invitee.id,
        )
    )

    assert detail.pending_invite_count == 0
    assert detail.user_has_pending_invite is False


def test_expired_invite_is_retired_when_the_player_is_invited_again() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    commissioner_row = _commissioner_row(season, commissioner.id)
    old_invite = _expired_invite(season, invitee.id, commissioner.id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [commissioner_row],
            [],
            [invitee],
            [commissioner],
            [],
            [old_invite],
            [commissioner_row],
            [old_invite],
        ]
    )

    result = _send_invite(db, season=season, commissioner=commissioner, invitee=invitee)

    new_invites = [item for item in db.added if isinstance(item, SeasonInvite)]
    assert old_invite.status is SeasonInviteStatus.EXPIRED
    assert new_invites == [result.invite]
    assert db.commit_count == 1


def test_invite_email_uses_the_invitees_timezone() -> None:
    invitee = _user(username="member")
    invitee.timezone = "America/Los_Angeles"
    commissioner = _user(username="commish")
    commissioner.timezone = "Asia/Tokyo"
    season = _scheduled_future_season(commissioner.id)
    commissioner_row = _commissioner_row(season, commissioner.id)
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

    result = _send_invite(db, season=season, commissioner=commissioner, invitee=invitee)

    assert result.email_preview is not None
    assert result.email_preview.recipient_timezone == "America/Los_Angeles"


def test_unexpired_invite_still_blocks_a_second_invite() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    commissioner_row = _commissioner_row(season, commissioner.id)
    live_invite = _expired_invite(season, invitee.id, commissioner.id)
    live_invite.expires_at = datetime(2026, 6, 25, 12, 0, 1, tzinfo=UTC)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [commissioner_row],
            [],
            [invitee],
            [commissioner],
            [],
            [live_invite],
        ]
    )

    with pytest.raises(season_services.SeasonInviteValidationError) as exc_info:
        _send_invite(db, season=season, commissioner=commissioner, invitee=invitee)

    assert exc_info.value.code == "invite_already_pending"
    assert live_invite.status is SeasonInviteStatus.PENDING


def test_expired_invite_does_not_hold_a_slot_when_sending() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    season.participant_limit = 2
    commissioner_row = _commissioner_row(season, commissioner.id)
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
            [_expired_invite(season, uuid.uuid4(), commissioner.id)],
        ]
    )

    result = _send_invite(db, season=season, commissioner=commissioner, invitee=invitee)

    assert result.invitee is invitee
    assert db.commit_count == 1


def test_expired_invite_leaves_the_player_inviteable() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [_commissioner_row(season, commissioner.id)],
            [],
            [invitee],
            [],
            [_expired_invite(season, invitee.id, commissioner.id)],
        ]
    )

    page = asyncio.run(
        season_services.search_season_invite_candidates(
            db,
            season_id=season.id,
            actor_user_id=commissioner.id,
            actor_is_admin=False,
            actor_permissions=("season_invites.write",),
            query=None,
            limit=25,
            offset=0,
        )
    )

    assert page.results[0].invite_status == "inviteable"
    assert page.results[0].can_invite is True


def test_participant_list_leaves_out_expired_invites() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [_commissioner_row(season, commissioner.id)],
            [],
            [(_expired_invite(season, invitee.id, commissioner.id), invitee, commissioner)],
            [],
        ]
    )

    page = asyncio.run(
        season_services.list_season_participants(
            db,
            season_id=season.id,
            actor_user_id=commissioner.id,
            actor_permissions=("season_invites.write",),
            limit=50,
            offset=0,
        )
    )

    assert page.pending_invites == []


def test_season_detail_does_not_count_expired_invites() -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    db = FakeSeasonSession(
        execute_results=[[], [_expired_invite(season, invitee.id, commissioner.id)], []]
    )

    detail = asyncio.run(
        season_shared._build_detail_result(
            db,
            season=season,
            selected_set=None,
            actor_user_id=invitee.id,
        )
    )

    assert detail.pending_invite_count == 0
    assert detail.user_has_pending_invite is False


def test_publication_still_closes_expired_invites() -> None:
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    expired_invite = _expired_invite(season, uuid.uuid4(), commissioner.id)
    db = FakeSeasonSession(execute_results=[[expired_invite]])

    asyncio.run(
        season_schedules._cancel_pending_invites(
            db,
            season_id=season.id,
            actor_user_id=commissioner.id,
            request_id=None,
            timestamp=EXPIRED_AT,
        )
    )

    assert expired_invite.status is SeasonInviteStatus.CANCELED


class InviteStatusAfterLockSession(FakeSeasonSession):
    """Answers the re-read of the invite's status; every other query stays in queue order."""

    def __init__(
        self,
        execute_results: list[list[object]],
        *,
        status_after_lock: SeasonInviteStatus,
    ) -> None:
        super().__init__(execute_results=execute_results)
        self.status_after_lock = status_after_lock

    async def execute(self, statement: object) -> FakeExecuteResult:
        if str(statement).startswith("SELECT season_invites.status"):
            return FakeExecuteResult([self.status_after_lock])
        return await super().execute(statement)


def _accept_by(
    path: str,
    db: FakeSeasonSession,
    *,
    invite: SeasonInvite,
    invitee: User,
    now: datetime | None = None,
    raw_invite_token: str = "raw-token",
) -> SeasonInviteMutationResult:
    accept = (
        season_services.accept_current_user_season_invite(
            db,
            actor_user_id=invitee.id,
            invite_id=invite.id,
            now=now,
        )
        if path == "by_id"
        else season_services.accept_season_invite(
            db,
            actor_user_id=invitee.id,
            raw_invite_token=raw_invite_token,
            now=now,
        )
    )
    return asyncio.run(accept)


@pytest.mark.parametrize("path", ["by_id", "by_token"])
def test_accept_refuses_an_invite_replaced_while_waiting_for_the_season_lock(path: str) -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    invite = _expired_invite(season, invitee.id, commissioner.id)
    invite.token_hash = season_shared.season_invite_token_hash("raw-token")
    db = InviteStatusAfterLockSession(
        execute_results=[[invite], [season], [], [], [invitee], [commissioner], []],
        status_after_lock=SeasonInviteStatus.EXPIRED,
    )

    with pytest.raises(season_services.InvalidSeasonInviteTokenError):
        _accept_by(
            path,
            db,
            invite=invite,
            invitee=invitee,
            now=EXPIRED_AT - timedelta(seconds=1),
        )

    assert invite.status is SeasonInviteStatus.PENDING
    assert not [item for item in db.added if isinstance(item, SeasonParticipant)]
    assert db.commit_count == 0


@pytest.mark.parametrize("path", ["by_id", "by_token"])
def test_accept_refuses_an_invite_that_expires_while_waiting_for_the_season_lock(
    path: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    invite = _expired_invite(season, invitee.id, commissioner.id)
    invite.token_hash = season_shared.season_invite_token_hash("raw-token")
    db = SeasonLockWaitSession(
        [[invite], [season], [SeasonInviteStatus.PENDING], [], [], [invitee], [commissioner], []],
        before_wait=EXPIRED_AT - timedelta(seconds=1),
        after_wait=EXPIRED_AT,
    )
    monkeypatch.setattr(season_membership, "utc_now", lambda: db.now)

    with pytest.raises(season_services.InvalidSeasonInviteTokenError):
        _accept_by(path, db, invite=invite, invitee=invitee)

    # The refusal keeps it as expired history, and writes nothing else (#953).
    assert invite.status is SeasonInviteStatus.EXPIRED
    assert db.added == []
    assert db.commit_count == 1


def test_commissioner_cannot_invite_once_a_schedule_is_published() -> None:
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)

    capabilities = asyncio.run(
        season_shared._participation_capabilities(
            PublishedScheduleSession(execute_results=[]),
            season=season,
            actor_user_id=commissioner.id,
            actor_participant=_commissioner_row(season, commissioner.id),
            actor_is_admin=False,
            actor_permissions=("season_invites.write",),
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    assert capabilities.can_invite_users is False


STARTED_REFUSAL = "Participants can only be removed before the season starts."
SCHEDULE_REFUSAL = (
    "Participants can't be removed after the regular-season schedule is published."
)


@pytest.mark.parametrize(
    ("season_values", "now", "message"),
    [
        pytest.param(
            {"status": SeasonStatus.SCHEDULED},
            datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
            SCHEDULE_REFUSAL,
            id="not_started",
        ),
        pytest.param(
            {"status": SeasonStatus.ACTIVE, "catch_up": True},
            EXPIRED_AT,
            SCHEDULE_REFUSAL,
            id="catch_up",
        ),
        pytest.param({"status": SeasonStatus.ACTIVE}, EXPIRED_AT, STARTED_REFUSAL, id="started"),
        pytest.param(
            {
                "status": SeasonStatus.ACTIVE,
                "catch_up": True,
                "catch_up_finished_at": datetime(2026, 6, 20, 12, 0, tzinfo=UTC),
            },
            EXPIRED_AT,
            STARTED_REFUSAL,
            id="catch_up_finished",
        ),
    ],
)
def test_participant_cannot_be_removed_once_a_schedule_is_published(
    season_values: dict[str, object], now: datetime, message: str
) -> None:
    # The season starts 2026-06-01: after the first case's now, before EXPIRED_AT.
    commissioner = _user(username="commish")
    member = _user(username="member")
    season = _season(_set_record().id, commissioner.id, **season_values)
    member_row = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=member.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite_acceptance",
    )
    db = PublishedScheduleSession(
        execute_results=[[season], [_commissioner_row(season, commissioner.id)], [member_row]]
    )

    with pytest.raises(season_services.SeasonParticipantRemovalWindowError) as raised:
        asyncio.run(
            season_services.remove_season_participant(
                db,
                season_id=season.id,
                actor_user_id=commissioner.id,
                actor_is_admin=False,
                participant_user_id=member.id,
                request_id="request-remove",
                now=now,
            )
        )

    assert (raised.value.status_code, raised.value.code, raised.value.message) == (
        409,
        "participant_removal_window_closed",
        message,
    )
    assert member_row.status is SeasonParticipantStatus.ACTIVE
    assert "FOR UPDATE" in str(db.executed_statements[0])


def test_commissioner_cannot_remove_once_a_schedule_is_published() -> None:
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)

    capabilities = asyncio.run(
        season_shared._participation_capabilities(
            PublishedScheduleSession(execute_results=[]),
            season=season,
            actor_user_id=commissioner.id,
            actor_participant=_commissioner_row(season, commissioner.id),
            actor_is_admin=False,
            actor_permissions=("season_invites.write",),
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    assert capabilities.can_remove_participants is False


def _catch_up_season(commissioner_id: uuid.UUID) -> Season:
    # Starts 2026-06-01, so EXPIRED_AT (2026-06-25) is past its 2026-06-05 week-1 cutoff.
    return _season(_set_record().id, commissioner_id, status=SeasonStatus.ACTIVE, catch_up=True)


def test_commissioner_can_invite_in_catch_up_after_the_first_week() -> None:
    commissioner = _user(username="commish")
    season = _catch_up_season(commissioner.id)

    capabilities = asyncio.run(
        season_shared._participation_capabilities(
            FakeSeasonSession(execute_results=[[]]),
            season=season,
            actor_user_id=commissioner.id,
            actor_participant=_commissioner_row(season, commissioner.id),
            actor_is_admin=False,
            actor_permissions=("season_invites.write",),
            now=EXPIRED_AT,
        )
    )

    assert capabilities.can_invite_users is True


@pytest.mark.parametrize(
    ("permissions", "actor_is_admin", "can_manage"),
    [
        pytest.param(("season_invites.write",), False, True, id="commissioner"),
        # Their Commissioner role was removed: a plain player in every season (#902).
        pytest.param(tuple(MEMBER_BASELINE_PERMISSIONS), False, False, id="removed_commissioner"),
        pytest.param((), True, True, id="admin"),
    ],
)
def test_a_season_commissioner_invites_and_removes_only_with_the_invites_key(
    permissions: tuple[str, ...], actor_is_admin: bool, can_manage: bool
) -> None:
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)

    capabilities = asyncio.run(
        season_shared._participation_capabilities(
            FakeSeasonSession(execute_results=[[]]),
            season=season,
            actor_user_id=commissioner.id,
            actor_participant=_commissioner_row(season, commissioner.id),
            actor_is_admin=actor_is_admin,
            actor_permissions=permissions,
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    assert (capabilities.can_invite_users, capabilities.can_remove_participants) == (
        can_manage,
        can_manage,
    )


@pytest.mark.parametrize("path", ["by_id", "by_token"])
def test_player_joins_a_catch_up_season_after_its_first_week(path: str) -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _catch_up_season(commissioner.id)
    commissioner_row = _commissioner_row(season, commissioner.id)
    send_db = FakeSeasonSession(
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

    sent = _send_invite(send_db, season=season, commissioner=commissioner, invitee=invitee)
    accept_db = FakeSeasonSession(
        execute_results=[
            [sent.invite],
            [season],
            [SeasonInviteStatus.PENDING],
            [],
            [commissioner_row],
            [invitee],
            [commissioner],
            [],
        ]
    )
    _accept_by(
        path,
        accept_db,
        invite=sent.invite,
        invitee=invitee,
        now=EXPIRED_AT + timedelta(hours=1),
        raw_invite_token=sent.raw_invite_token,
    )

    joined = [item for item in accept_db.added if isinstance(item, SeasonParticipant)]
    assert sent.invite.status is SeasonInviteStatus.ACCEPTED
    assert [participant.user_id for participant in joined] == [invitee.id]
    assert accept_db.commit_count == 1


@pytest.mark.parametrize("decline_path", ["by_id", "by_token"])
def test_decline_refuses_an_invite_cancelled_while_waiting_for_the_season_lock(
    decline_path: str,
) -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    season = _scheduled_future_season(commissioner.id)
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash=season_shared.season_invite_token_hash("raw-token"),
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    db = FakeSeasonSession(
        execute_results=[[invite], [season], [SeasonInviteStatus.CANCELED], [commissioner]]
    )
    declined_at = datetime(2026, 6, 25, 13, 0, tzinfo=UTC)
    decline = (
        season_services.decline_current_user_season_invite(
            db,
            actor_user_id=invitee.id,
            invite_id=invite.id,
            now=declined_at,
        )
        if decline_path == "by_id"
        else season_services.decline_season_invite(
            db,
            actor_user_id=invitee.id,
            raw_invite_token="raw-token",
            now=declined_at,
        )
    )

    with pytest.raises(season_services.InvalidSeasonInviteTokenError):
        asyncio.run(decline)

    assert invite.status is SeasonInviteStatus.PENDING
    assert "FOR UPDATE" in str(db.executed_statements[1])
    assert db.commit_count == 0


# The decline tells the season's commissioner while their account holds season_invites.write, or
# is an Admin's; one whose Commissioner role was removed keeps the seat and isn't told (#902).
@pytest.mark.parametrize(
    ("commissioner_roles", "commissioner_keys", "told"),
    [
        ([], ["season_invites.write"], True),
        ([], list(MEMBER_BASELINE_PERMISSIONS), False),
        ([Role(slug="admin")], [], True),
    ],
    ids=["commissioner", "removed-commissioner", "admin-in-the-seat"],
)
def test_current_user_invite_id_accept_adds_member_and_decline_notifies_commissioner(
    commissioner_roles: list[Role], commissioner_keys: list[str], told: bool
) -> None:
    invitee = _user(username="member")
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    accepted_invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:accepted",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    accept_db = FakeSeasonSession(
        execute_results=[
            [accepted_invite],
            [season],
            [SeasonInviteStatus.PENDING],
            [],
            [],
            [invitee],
            [commissioner],
            [],
        ]
    )
    accepted_at = datetime(2026, 6, 25, 13, 0, tzinfo=UTC)

    accepted_result = asyncio.run(
        season_services.accept_current_user_season_invite(
            accept_db,
            actor_user_id=invitee.id,
            invite_id=accepted_invite.id,
            request_id="request-accept",
            now=accepted_at,
        )
    )

    created_participants = [
        item for item in accept_db.added if isinstance(item, SeasonParticipant)
    ]
    accept_audit_events = [item for item in accept_db.added if isinstance(item, AuditLog)]
    assert accepted_result.invite is accepted_invite
    assert accepted_invite.status is SeasonInviteStatus.ACCEPTED
    assert accepted_invite.accepted_at == accepted_at
    assert created_participants[0].user_id == invitee.id
    assert created_participants[0].role is SeasonParticipantRole.MEMBER
    assert accept_audit_events[0].action == "invite.accept"
    assert accept_db.commit_count == 1

    declined_invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:declined",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2099, 6, 8, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    decline_db = FakeSeasonSession(
        execute_results=[
            [declined_invite],
            [season],
            [SeasonInviteStatus.PENDING],
            [invitee],
            [commissioner],
            [commissioner_participant],
            # The seat holder's roles and keys.
            list(commissioner_roles),
            list(commissioner_keys),
        ]
    )
    declined_at = datetime(2026, 6, 25, 14, 0, tzinfo=UTC)

    declined_result = asyncio.run(
        season_services.decline_current_user_season_invite(
            decline_db,
            actor_user_id=invitee.id,
            invite_id=declined_invite.id,
            request_id="request-decline",
            now=declined_at,
        )
    )

    notifications = [item for item in decline_db.added if isinstance(item, Notification)]
    decline_audit_events = [item for item in decline_db.added if isinstance(item, AuditLog)]
    assert declined_result.invite is declined_invite
    assert declined_invite.status is SeasonInviteStatus.DECLINED
    assert declined_invite.declined_at == declined_at
    assert [notice.user_id for notice in notifications] == ([commissioner.id] if told else [])
    if told:
        assert notifications[0].metadata_json == {"invite_id": str(declined_invite.id)}
    assert decline_audit_events[0].action == "invite.decline"
    assert decline_db.commit_count == 1

def test_commissioner_cancel_invite_route_returns_canceled_invite(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    invitee = _user(username="member")
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id, status=SeasonStatus.SCHEDULED)
    invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=invitee.id,
        invited_by_user_id=commissioner.id,
        token_hash="sha256:invite",
        status=SeasonInviteStatus.CANCELED,
        expires_at=datetime(2026, 7, 1, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 25, 12, 0, tzinfo=UTC),
        canceled_at=datetime(2026, 6, 25, 13, 0, tzinfo=UTC),
        canceled_by_user_id=commissioner.id,
    )
    calls: list[dict[str, object]] = []

    async def fake_cancel_season_invite(
        *args: object,
        **kwargs: object,
    ) -> SeasonInviteMutationResult:
        calls.append({"args": args, **kwargs})
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=commissioner,
        )

    monkeypatch.setattr(
        season_services,
        "cancel_season_invite",
        fake_cancel_season_invite,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_invites.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{season.id}/invites/{invite.id}/cancel")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
            "invite_id": invite.id,
            "request_id": ANY,
            "season_id": season.id,
        }
    ]
    assert response.json()["invite"]["status"] == "canceled"
    assert response.json()["invite"]["canceled_at"] == "2026-06-25T13:00:00Z"
    assert "token" not in response.text

