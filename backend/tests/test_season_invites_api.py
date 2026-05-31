from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime

import pytest

from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.cards.models import ScryfallSet
from app.modules.seasons import services as season_services
from app.modules.seasons.models import (
    Notification,
    NotificationStatus,
    NotificationType,
    Season,
    SeasonJoinPolicy,
    SeasonJoinRequest,
    SeasonJoinRequestStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
    SeasonVisibility,
    WeekDay,
)
from app.modules.users.models import User, UserStatus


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
        "description": "A private description for participants.",
        "status": SeasonStatus.DRAFT,
        "visibility": SeasonVisibility.PUBLIC,
        "created_by_user_id": creator_id,
        "selected_set_id": set_id,
        "season_start_date": date(2026, 6, 1),
        "week_start_day": WeekDay.SATURDAY,
        "business_timezone": "America/New_York",
        "join_policy": SeasonJoinPolicy.REQUEST_TO_JOIN,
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


def _join_request(
    *,
    season_id: uuid.UUID,
    requester_user_id: uuid.UUID,
) -> SeasonJoinRequest:
    return SeasonJoinRequest(
        id=uuid.uuid4(),
        season_id=season_id,
        requester_user_id=requester_user_id,
        status=SeasonJoinRequestStatus.PENDING,
        request_note="I would like to play.",
    )


def test_request_participation_creates_pending_join_request_and_notifies_commissioners() -> None:
    requester = _user(username="requester")
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id)
    commissioner_participant = _participant(
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [commissioner_participant],
            [],
            [commissioner_participant],
        ]
    )

    result = asyncio.run(
        season_services.request_season_participation(
            db,
            season_id=season.id,
            actor_user_id=requester.id,
            request_note=" I would like to play. ",
            request_id="request-123",
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    join_request = next(item for item in db.added if isinstance(item, SeasonJoinRequest))
    notification = next(item for item in db.added if isinstance(item, Notification))
    audit_log = next(item for item in db.added if isinstance(item, AuditLog))
    assert result.join_request is join_request
    assert join_request.season_id == season.id
    assert join_request.requester_user_id == requester.id
    assert join_request.status is SeasonJoinRequestStatus.PENDING
    assert join_request.request_note == "I would like to play."
    assert notification.user_id == commissioner.id
    assert notification.type is NotificationType.SEASON_JOIN_REQUEST
    assert audit_log.action == "join_request.create"
    assert audit_log.outcome is AuditOutcome.SUCCEEDED
    assert audit_log.season_id == season.id
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_approve_join_request_directly_adds_participant_and_audits() -> None:
    commissioner = _user(username="commish")
    requester = _user(username="requester")
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id)
    commissioner_participant = _participant(
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    join_request = _join_request(season_id=season.id, requester_user_id=requester.id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [commissioner_participant],
            [join_request],
            [requester],
            [commissioner_participant],
            [],
        ]
    )

    result = asyncio.run(
        season_services.approve_season_join_request(
            db,
            season_id=season.id,
            join_request_id=join_request.id,
            actor_user_id=commissioner.id,
            actor_is_admin=False,
            request_id="request-123",
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    created_participant = next(item for item in db.added if isinstance(item, SeasonParticipant))
    notification = next(item for item in db.added if isinstance(item, Notification))
    audit_log = next(item for item in db.added if isinstance(item, AuditLog))
    assert result.join_request is join_request
    assert result.participant is created_participant
    assert join_request.status is SeasonJoinRequestStatus.APPROVED
    assert join_request.decided_by_user_id == commissioner.id
    assert join_request.decided_at == datetime(2026, 5, 25, 12, 0, tzinfo=UTC)
    assert created_participant.season_id == season.id
    assert created_participant.user_id == requester.id
    assert created_participant.role is SeasonParticipantRole.MEMBER
    assert created_participant.joined_via == "join_request_approval"
    assert notification.user_id == requester.id
    assert notification.type is NotificationType.JOIN_REQUEST_APPROVED
    assert notification.status is NotificationStatus.UNREAD
    assert audit_log.action == "join_request.approve"
    assert audit_log.outcome is AuditOutcome.SUCCEEDED
    assert audit_log.season_id == season.id
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_decline_join_request_marks_request_declined_and_audits() -> None:
    commissioner = _user(username="commish")
    requester = _user(username="requester")
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id)
    commissioner_participant = _participant(
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
    )
    join_request = _join_request(season_id=season.id, requester_user_id=requester.id)
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [commissioner_participant],
            [join_request],
            [requester],
        ]
    )

    result = asyncio.run(
        season_services.decline_season_join_request(
            db,
            season_id=season.id,
            join_request_id=join_request.id,
            actor_user_id=commissioner.id,
            actor_is_admin=False,
            decision_note=" Not this season. ",
            request_id="request-123",
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    notification = next(item for item in db.added if isinstance(item, Notification))
    audit_log = next(item for item in db.added if isinstance(item, AuditLog))
    assert result.join_request is join_request
    assert join_request.status is SeasonJoinRequestStatus.DECLINED
    assert join_request.decided_by_user_id == commissioner.id
    assert join_request.decided_at == datetime(2026, 5, 25, 12, 0, tzinfo=UTC)
    assert join_request.decision_note == "Not this season."
    assert notification.user_id == requester.id
    assert notification.type is NotificationType.JOIN_REQUEST_DECLINED
    assert audit_log.action == "join_request.decline"
    assert audit_log.outcome is AuditOutcome.SUCCEEDED
    assert audit_log.season_id == season.id
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_request_participation_requires_enabled_policy_and_open_window() -> None:
    requester = _user(username="requester")
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        join_policy=SeasonJoinPolicy.INVITE_ONLY,
    )
    db = FakeSeasonSession(execute_results=[[season]])

    with pytest.raises(season_services.SeasonJoinRequestValidationError) as exc_info:
        asyncio.run(
            season_services.request_season_participation(
                db,
                season_id=season.id,
                actor_user_id=requester.id,
                request_note=None,
                now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "join_requests_disabled"
    assert db.commit_count == 0
    assert db.rollback_count == 1

    closed_season = _season(
        set_record.id,
        commissioner.id,
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 6, 6),
        week_start_day=WeekDay.SATURDAY,
    )
    db = FakeSeasonSession(execute_results=[[closed_season]])

    with pytest.raises(season_services.SeasonJoinRequestValidationError) as exc_info:
        asyncio.run(
            season_services.request_season_participation(
                db,
                season_id=closed_season.id,
                actor_user_id=requester.id,
                request_note=None,
                now=datetime(2026, 6, 13, 16, 0, tzinfo=UTC),
            )
        )

    assert exc_info.value.code == "join_request_window_closed"
    assert db.commit_count == 0
    assert db.rollback_count == 1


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
    assert db.commit_count == 0
    assert db.rollback_count == 1
