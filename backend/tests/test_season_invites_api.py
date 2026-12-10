from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime

import httpx
import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import get_email_sender, require_verified_user
from app.modules.auth.email import LocalEmailPreviewSender
from app.modules.cards.models import ScryfallSet
from app.modules.seasons import services as season_services
from app.modules.seasons import shared as season_shared
from app.modules.seasons.models import (
    Notification,
    Season,
    SeasonInvite,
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
