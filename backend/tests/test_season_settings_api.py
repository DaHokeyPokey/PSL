from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole
from app.modules.seasons import services as season_services
from app.modules.seasons import shared as season_shared
from app.modules.seasons.models import (
    Notification,
    Season,
    SeasonAdditionalSet,
    SeasonInvite,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonScheduleKind,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.seasons.services import (
    CreatedSeasonResult,
    SeasonDetailResult,
    SeasonLifecycleState,
    create_season,
)
from app.modules.vault.models import SeasonCardPoolEntry
from tests.support.season_api_fixtures import (
    PUBLISHED_SCHEDULE_LAST_ROUND_SQL,
    FakeDb,
    FakeExecuteResult,
    FakeSeasonSession,
    _season,
    _set_record,
    _user,
    _verified_context,
    clear_dependency_overrides,  # noqa: F401
)
from tests.test_card_pool_api import (
    _card_record,
    _pool_entry,
    _pool_world,
    _save_season_settings,
    _store,
)


def test_season_create_returns_participant_detail_and_safe_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    admin = _user(username="admin")
    set_record = _set_record()
    season = _season(set_record.id, admin.id, include_commissioner_as_member=False)
    calls: list[dict[str, object]] = []

    async def fake_create_season(*args: object, **kwargs: object) -> CreatedSeasonResult:
        calls.append({"args": args, **kwargs})
        return CreatedSeasonResult(
            detail=SeasonDetailResult(
                season=season,
                selected_set=set_record,
                active_participant_count=0,
                pending_invite_count=0,
                current_user_role=SeasonParticipantRole.COMMISSIONER,
                user_is_participant=True,
                user_has_pending_invite=False,
                lifecycle=SeasonLifecycleState(
                    status=SeasonStatus.DRAFT,
                    phase="draft",
                    can_publish=True,
                    publish_blockers=(),
                    can_archive=False,
                    auto_archive_due_at=None,
                ),
                can_cancel=False,
            )
        )

    monkeypatch.setattr(season_services, "create_season", fake_create_season)
    # Before the season starts, so the Weekly Add opens on week 1.
    monkeypatch.setattr(season_shared, "utc_now", lambda: datetime(2026, 5, 20, 12, tzinfo=UTC))
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("season_settings.write",),
        user=admin,
    )
    client = TestClient(app)

    response = client.post(
        "/api/v1/seasons",
        json={
            "name": " Season One ",
            "selected_set_id": str(set_record.id),
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "initial_pack_count": 6,
            "season_pack_count": 15,
            "include_commissioner_as_member": False,
        },
    )

    assert response.status_code == 201
    assert calls[0]["args"] == (fake_db,)
    assert calls[0]["actor_user_id"] == admin.id
    assert calls[0]["name"] == "Season One"
    assert calls[0]["week_start_day"] is WeekDay.SATURDAY
    assert calls[0]["business_timezone"] == "America/New_York"
    assert calls[0]["initial_pack_count"] == 6
    assert calls[0]["season_pack_count"] == 15
    assert calls[0]["secondary_selected_set_id"] is None
    assert calls[0]["secondary_season_pack_count"] == 0
    assert calls[0]["include_commissioner_as_member"] is False
    assert response.json() == {
        "season": {
            "id": str(season.id),
            "name": "Season One",
            "status": "draft",
            "selected_set": {
                "id": str(set_record.id),
                "code": "tst",
                "name": "Test Set",
                "group_code": None,
                "group_name": None,
            },
            "selected_set_id": str(set_record.id),
            "secondary_selected_set": None,
            "secondary_selected_set_id": None,
            "additional_selected_set_ids": [],
            "additional_selected_sets": [],
            "season_start_date": "2026-06-01",
            "week_start_day": "saturday",
            "business_timezone": "America/New_York",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "initial_pack_count": 6,
            "season_pack_count": 15,
            "secondary_season_pack_count": 0,
            "include_commissioner_as_member": False,
            "max_copies_per_card": None,
            "active_participant_count": 0,
            "pending_invite_count": 0,
            "current_user_role": "commissioner",
            "user_is_participant": True,
            "user_has_pending_invite": False,
            "lifecycle_phase": "draft",
            "can_publish": True,
            "publish_blockers": [],
            "can_archive": False,
            # A draft is deleted, not canceled (#910).
            "can_cancel": False,
            "auto_archive_due_at": None,
            "catch_up": False,
            "catch_up_finished_at": None,
            "in_catch_up": False,
            "weekly_add_current_week": 1,
            "included_basic_land_fallback_set": None,
            "rules_text": None,
            "rules_updated_at": None,
            "rules_updated_by_name": None,
            # No rules yet: the version their first save sends back (#969).
            "rules_version": "",
            "min_season_pack_count": 0,
            "min_initial_pack_count": 0,
            "initial_pack_count_locked": False,
            # The version the new draft's first settings save sends back (#909).
            "settings_version": "2026-05-25T12:00:00.123456Z",
        }
    }
    assert "token" not in response.text
    assert "password" not in response.text

def test_season_create_contract_omits_removed_public_fields(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    admin = _user(username="admin")
    set_record = _set_record()
    season = _season(set_record.id, admin.id)
    calls: list[dict[str, object]] = []

    async def fake_create_season(*args: object, **kwargs: object) -> CreatedSeasonResult:
        calls.append({"args": args, **kwargs})
        return CreatedSeasonResult(
            detail=SeasonDetailResult(
                season=season,
                selected_set=set_record,
                active_participant_count=0,
                pending_invite_count=0,
                current_user_role=SeasonParticipantRole.COMMISSIONER,
                user_is_participant=True,
                user_has_pending_invite=False,
                lifecycle=SeasonLifecycleState(
                    status=SeasonStatus.DRAFT,
                    phase="draft",
                    can_publish=True,
                    publish_blockers=(),
                    can_archive=False,
                    auto_archive_due_at=None,
                ),
                can_cancel=False,
            )
        )

    monkeypatch.setattr(season_services, "create_season", fake_create_season)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("season_settings.write",),
        user=admin,
    )
    client = TestClient(app)

    response = client.post(
        "/api/v1/seasons",
        json={
            "name": " Season One ",
            "selected_set_id": str(set_record.id),
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "initial_pack_count": 6,
            "season_pack_count": 15,
        },
    )

    assert response.status_code == 201
    assert "description" not in calls[0]
    assert "visibility" not in calls[0]
    assert "join_policy" not in calls[0]
    assert "description" not in response.json()["season"]
    assert "visibility" not in response.json()["season"]
    assert "join_policy" not in response.json()["season"]

def test_season_create_contract_includes_secondary_set_pack_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    admin = _user(username="admin")
    primary_set = _set_record(code="pri", name="Primary Set")
    secondary_set = _set_record(code="sec", name="Secondary Set")
    season = _season(
        primary_set.id,
        admin.id,
        secondary_selected_set_id=secondary_set.id,
        secondary_season_pack_count=4,
    )
    calls: list[dict[str, object]] = []

    async def fake_create_season(*args: object, **kwargs: object) -> CreatedSeasonResult:
        calls.append({"args": args, **kwargs})
        return CreatedSeasonResult(
            detail=SeasonDetailResult(
                season=season,
                selected_set=primary_set,
                secondary_selected_set=secondary_set,
                active_participant_count=0,
                pending_invite_count=0,
                current_user_role=SeasonParticipantRole.COMMISSIONER,
                user_is_participant=True,
                user_has_pending_invite=False,
                lifecycle=SeasonLifecycleState(
                    status=SeasonStatus.DRAFT,
                    phase="draft",
                    can_publish=True,
                    publish_blockers=(),
                    can_archive=False,
                    auto_archive_due_at=None,
                ),
                can_cancel=False,
            )
        )

    monkeypatch.setattr(season_services, "create_season", fake_create_season)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("season_settings.write",),
        user=admin,
    )
    client = TestClient(app)

    response = client.post(
        "/api/v1/seasons",
        json={
            "name": " Season One ",
            "selected_set_id": str(primary_set.id),
            "secondary_selected_set_id": str(secondary_set.id),
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "initial_pack_count": 6,
            "season_pack_count": 15,
            "secondary_season_pack_count": 4,
        },
    )

    assert response.status_code == 201
    assert calls[0]["selected_set_id"] == primary_set.id
    assert calls[0]["secondary_selected_set_id"] == secondary_set.id
    assert calls[0]["secondary_season_pack_count"] == 4
    assert response.json()["season"]["selected_set_id"] == str(primary_set.id)
    assert response.json()["season"]["secondary_selected_set_id"] == str(secondary_set.id)
    assert response.json()["season"]["secondary_selected_set"] == {
        "id": str(secondary_set.id),
        "code": "sec",
        "name": "Secondary Set",
        "group_code": None,
        "group_name": None,
    }
    assert response.json()["season"]["secondary_season_pack_count"] == 4

def test_season_create_contract_round_trips_ordered_additional_sets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    admin = _user(username="admin")
    primary_set = _set_record(code="pri", name="Primary Set")
    first_additional_set = _set_record(
        code="one",
        name="First Additional Set",
        group_code="pri",
        group_name="Primary Set",
    )
    second_additional_set = _set_record(code="two", name="Second Additional Set")
    season = _season(
        primary_set.id,
        admin.id,
        secondary_selected_set_id=first_additional_set.id,
    )
    calls: list[dict[str, object]] = []

    async def fake_create_season(*args: object, **kwargs: object) -> CreatedSeasonResult:
        calls.append({"args": args, **kwargs})
        return CreatedSeasonResult(
            detail=SeasonDetailResult(
                season=season,
                selected_set=primary_set,
                secondary_selected_set=first_additional_set,
                additional_selected_sets=(first_additional_set, second_additional_set),
                active_participant_count=0,
                pending_invite_count=0,
                current_user_role=SeasonParticipantRole.COMMISSIONER,
                user_is_participant=True,
                user_has_pending_invite=False,
                lifecycle=SeasonLifecycleState(
                    status=SeasonStatus.DRAFT,
                    phase="draft",
                    can_publish=True,
                    publish_blockers=(),
                    can_archive=False,
                    auto_archive_due_at=None,
                ),
                can_cancel=False,
            )
        )

    monkeypatch.setattr(season_services, "create_season", fake_create_season)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("season_settings.write",),
        user=admin,
    )
    client = TestClient(app)

    response = client.post(
        "/api/v1/seasons",
        json={
            "name": "Season One",
            "selected_set_id": str(primary_set.id),
            "additional_selected_set_ids": [
                str(first_additional_set.id),
                str(second_additional_set.id),
            ],
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "participant_limit": 8,
            "deck_minimum_size": 40,
            "initial_pack_count": 6,
            "season_pack_count": 15,
        },
    )

    assert response.status_code == 201
    assert calls[0]["additional_selected_set_ids"] == [
        first_additional_set.id,
        second_additional_set.id,
    ]
    assert response.json()["season"]["additional_selected_set_ids"] == [
        str(first_additional_set.id),
        str(second_additional_set.id),
    ]
    assert response.json()["season"]["additional_selected_sets"] == [
        {
            "id": str(first_additional_set.id),
            "code": "one",
            "name": "First Additional Set",
            "group_code": "pri",
            "group_name": "Primary Set",
        },
        {
            "id": str(second_additional_set.id),
            "code": "two",
            "name": "Second Additional Set",
            "group_code": None,
            "group_name": None,
        },
    ]

# Admin, and a non-admin season commissioner holding only the required grant (#585).
@pytest.mark.parametrize(
    ("roles", "permissions"),
    [((GlobalRole.ADMIN,), ()), ((), ("season_settings.write",))],
    ids=["admin", "commissioner_with_grant"],
)
def test_update_season_settings_passes_all_additional_sets_to_service(
    monkeypatch: pytest.MonkeyPatch,
    roles: tuple[GlobalRole, ...],
    permissions: tuple[str, ...],
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    primary_set = _set_record(code="pri", name="Primary Set")
    first_additional_set = _set_record(code="one", name="First Additional Set")
    second_additional_set = _set_record(code="two", name="Second Additional Set")
    season = _season(
        primary_set.id,
        commissioner.id,
        secondary_selected_set_id=first_additional_set.id,
    )
    calls: list[dict[str, object]] = []

    async def fake_update_season_settings(*args: object, **kwargs: object) -> SeasonDetailResult:
        calls.append({"args": args, **kwargs})
        return SeasonDetailResult(
            season=season,
            selected_set=primary_set,
            secondary_selected_set=first_additional_set,
            additional_selected_sets=(first_additional_set, second_additional_set),
            active_participant_count=1,
            pending_invite_count=0,
            current_user_role=SeasonParticipantRole.COMMISSIONER,
            user_is_participant=True,
            user_has_pending_invite=False,
            lifecycle=SeasonLifecycleState(
                status=SeasonStatus.DRAFT,
                phase="draft",
                can_publish=True,
                publish_blockers=(),
                can_archive=False,
                auto_archive_due_at=None,
            ),
            can_cancel=False,
        )

    monkeypatch.setattr(season_services, "update_season_settings", fake_update_season_settings)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=roles,
        permissions=permissions,
        user=commissioner,
    )
    client = TestClient(app)

    response = client.put(
        f"/api/v1/seasons/{season.id}/settings",
        json={
            "selected_set_id": str(primary_set.id),
            "additional_selected_set_ids": [
                str(first_additional_set.id),
                str(second_additional_set.id),
            ],
            "participant_limit": 10,
            "settings_version": "2026-05-25T12:00:00.123456Z",
        },
    )

    assert response.status_code == 200
    assert len(calls) == 1
    assert calls[0]["actor_is_admin"] is bool(roles)
    assert calls[0]["additional_selected_set_ids"] == [
        first_additional_set.id,
        second_additional_set.id,
    ]
    # The version the form loaded goes to the service; the answer carries the saved one (#909).
    assert calls[0]["settings_version"] == datetime(2026, 5, 25, 12, 0, 0, 123456, tzinfo=UTC)
    assert response.json()["season"]["settings_version"] == "2026-05-25T12:00:00.123456Z"


def test_update_season_settings_requires_settings_write_permission(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A season's commissioner whose global commissioner role was removed (#585).
    calls: list[object] = []

    async def fake_update_season_settings(*args: object, **kwargs: object) -> None:
        calls.append(kwargs)

    monkeypatch.setattr(season_services, "update_season_settings", fake_update_season_settings)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        user=_user(username="commish")
    )

    response = TestClient(app).put(
        f"/api/v1/seasons/{uuid.uuid4()}/settings", json={"participant_limit": 10}
    )

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"
    assert calls == []

def test_create_season_adds_creator_commissioner_participant_and_audit_event() -> None:
    actor = _user()
    set_record = _set_record()
    db = FakeSeasonSession(execute_results=[[], [set_record]])

    result = asyncio.run(
        create_season(
            db,
            actor_user_id=actor.id,
            name="Season One",
            selected_set_id=set_record.id,
            secondary_selected_set_id=None,
            season_start_date=date(2099, 6, 6),
            season_end_date=date(2099, 8, 31),
            playoff_start_date=None,
            playoff_end_date=None,
            playoff_slots=4,
            participant_limit=8,
            deck_minimum_size=40,
            initial_pack_count=6,
            season_pack_count=15,
            secondary_season_pack_count=0,
            max_copies_per_card=None,
            week_start_day=WeekDay.SATURDAY,
            business_timezone="America/New_York",
            request_id="request-123",
        )
    )

    created_seasons = [item for item in db.added if isinstance(item, Season)]
    participants = [item for item in db.added if isinstance(item, SeasonParticipant)]
    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert result.detail.season is created_seasons[0]
    assert result.detail.selected_set is set_record
    assert result.detail.current_user_role is SeasonParticipantRole.COMMISSIONER
    assert created_seasons[0].initial_pack_count == 6
    assert created_seasons[0].season_pack_count == 15
    assert participants[0].season_id == created_seasons[0].id
    assert participants[0].user_id == actor.id
    assert participants[0].role is SeasonParticipantRole.COMMISSIONER
    assert participants[0].status is SeasonParticipantStatus.ACTIVE
    assert participants[0].joined_via == "commissioner_action"
    assert audit_logs[0].action == "season.create"
    assert audit_logs[0].outcome is AuditOutcome.SUCCEEDED
    assert audit_logs[0].season_id == created_seasons[0].id
    assert audit_logs[0].request_id == "request-123"
    assert db.commit_count == 1
    assert db.rollback_count == 0

def test_create_season_persists_ordered_additional_sets() -> None:
    actor = _user()
    base_set = _set_record(code="base")
    first_set = _set_record(code="one")
    second_set = _set_record(code="two")
    db = FakeSeasonSession(execute_results=[[], [base_set], [first_set], [second_set]])

    result = asyncio.run(
        create_season(
            db,
            actor_user_id=actor.id,
            name="Season One",
            selected_set_id=base_set.id,
            secondary_selected_set_id=first_set.id,
            additional_selected_set_ids=[first_set.id, second_set.id],
            season_start_date=date(2099, 6, 6),
            season_end_date=date(2099, 8, 31),
            playoff_start_date=None,
            playoff_end_date=None,
            playoff_slots=4,
            participant_limit=8,
            deck_minimum_size=40,
            initial_pack_count=6,
            season_pack_count=15,
            secondary_season_pack_count=0,
            max_copies_per_card=None,
            week_start_day=WeekDay.SATURDAY,
            business_timezone="America/New_York",
        )
    )

    rows = [item for item in db.added if isinstance(item, SeasonAdditionalSet)]
    assert [(row.set_id, row.position) for row in rows] == [
        (first_set.id, 0),
        (second_set.id, 1),
    ]
    assert result.detail.additional_selected_sets == (first_set, second_set)

def test_create_season_can_exclude_commissioner_from_member_count() -> None:
    actor = _user()
    set_record = _set_record()
    db = FakeSeasonSession(execute_results=[[], [set_record]])

    result = asyncio.run(
        create_season(
            db,
            actor_user_id=actor.id,
            name="Season One",
            selected_set_id=set_record.id,
            secondary_selected_set_id=None,
            season_start_date=date(2099, 6, 6),
            season_end_date=date(2099, 8, 31),
            playoff_start_date=None,
            playoff_end_date=None,
            playoff_slots=4,
            participant_limit=8,
            deck_minimum_size=40,
            initial_pack_count=6,
            season_pack_count=15,
            secondary_season_pack_count=0,
            max_copies_per_card=None,
            week_start_day=WeekDay.SATURDAY,
            business_timezone="America/New_York",
            include_commissioner_as_member=False,
            request_id="request-123",
        )
    )

    created_seasons = [item for item in db.added if isinstance(item, Season)]
    participants = [item for item in db.added if isinstance(item, SeasonParticipant)]
    assert created_seasons[0].include_commissioner_as_member is False
    assert len(participants) == 1
    assert participants[0].season_id == created_seasons[0].id
    assert participants[0].role is SeasonParticipantRole.COMMISSIONER
    assert result.detail.current_user_role is SeasonParticipantRole.COMMISSIONER
    assert result.detail.user_is_participant is True
    assert result.detail.active_participant_count == 0

def test_send_invite_excludes_commissioner_from_member_capacity_when_flag_disabled() -> None:
    actor = _user(username="commish")
    invitee = _user(username="member")
    set_record = _set_record()
    season = _season(
        set_record.id,
        actor.id,
        participant_limit=1,
        season_start_date=date(2099, 6, 1),
        season_end_date=date(2099, 8, 31),
        playoff_start_date=date(2099, 9, 7),
        playoff_end_date=date(2099, 9, 14),
    )
    season.include_commissioner_as_member = False
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [commissioner_participant],
            [],
            [invitee],
            [actor],
            [],
            [],
            [commissioner_participant],
            [],
        ]
    )

    result = asyncio.run(
        season_services.send_season_invite(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_is_admin=False,
            invitee_user_id=invitee.id,
            invite_base_url="https://app.example.test/season-invites",
            request_id="request-123",
            now=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
    )

    invites = [item for item in db.added if isinstance(item, SeasonInvite)]
    notifications = [item for item in db.added if isinstance(item, Notification)]
    assert result.invitee is invitee
    assert result.actor is actor
    assert invites[0].season_id == season.id
    assert notifications[0].metadata_json == {
        "invited_by_display_name": "Player",
        "invited_by_username": "commish",
        "season_name": "Season One",
    }
    assert db.commit_count == 1

def test_create_season_rejects_initial_pack_count_above_season_pack_count() -> None:
    actor = _user()
    db = FakeSeasonSession(execute_results=[])

    with pytest.raises(season_services.SeasonValidationError) as error:
        asyncio.run(
            create_season(
                db,
                actor_user_id=actor.id,
                name="Season One",
                selected_set_id=None,
                secondary_selected_set_id=None,
                season_start_date=None,
                season_end_date=None,
                playoff_start_date=None,
                playoff_end_date=None,
                playoff_slots=4,
                participant_limit=8,
                deck_minimum_size=40,
                initial_pack_count=16,
                season_pack_count=15,
                secondary_season_pack_count=0,
                max_copies_per_card=None,
                week_start_day=WeekDay.SATURDAY,
                business_timezone="America/New_York",
            )
        )

    assert error.value.code == "invalid_pack_counts"
    assert db.rollback_count == 1

def _past_saturday() -> date:
    # A season starts on its week start day (Saturday here), so a past start is a past Saturday.
    return season_shared._date_on_or_after_week_day(
        season_shared._business_today() - timedelta(weeks=4), WeekDay.SATURDAY
    )


def test_create_season_accepts_a_start_date_before_business_today() -> None:
    actor = _user()
    db = FakeSeasonSession(execute_results=[])
    start = _past_saturday()

    result = asyncio.run(
        create_season(
            db,
            actor_user_id=actor.id,
            name="Season One",
            selected_set_id=None,
            secondary_selected_set_id=None,
            season_start_date=start,
            season_end_date=start + timedelta(weeks=8),
            playoff_start_date=start + timedelta(weeks=9),
            playoff_end_date=start + timedelta(weeks=10),
            playoff_slots=4,
            participant_limit=8,
            deck_minimum_size=40,
            initial_pack_count=6,
            season_pack_count=15,
            secondary_season_pack_count=0,
            max_copies_per_card=None,
            week_start_day=WeekDay.SATURDAY,
            business_timezone="America/New_York",
        )
    )

    assert result.detail.season.season_start_date == start
    assert result.detail.season.status is SeasonStatus.DRAFT
    assert db.commit_count == 1

def test_draft_settings_accept_a_start_date_before_business_today() -> None:
    actor = _user()
    season = _season(uuid.uuid4(), actor.id, selected_set_id=None)
    commissioner = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    db = FakeSeasonSession(execute_results=[[season], [commissioner]])
    start = _past_saturday()

    asyncio.run(
        season_services.update_season_settings(
            db,
            season_id=season.id,
            actor_user_id=actor.id,
            actor_is_admin=False,
            settings_version=season.updated_at,
            selected_set_id=None,
            secondary_selected_set_id=None,
            name=None,
            season_start_date=start,
            week_start_day=season.week_start_day,
            business_timezone=season.business_timezone,
            season_end_date=start + timedelta(weeks=8),
            playoff_start_date=start + timedelta(weeks=9),
            playoff_end_date=start + timedelta(weeks=10),
            playoff_slots=season.playoff_slots,
            participant_limit=season.participant_limit,
            deck_minimum_size=season.deck_minimum_size,
            initial_pack_count=season.initial_pack_count,
            season_pack_count=season.season_pack_count,
            secondary_season_pack_count=season.secondary_season_pack_count,
            max_copies_per_card=season.max_copies_per_card,
        )
    )

    assert season.season_start_date == start
    assert db.commit_count == 1


# 2099-01-03 is a Saturday, 2099-01-05 a Monday and 2099-01-07 a Wednesday (#600).
_SATURDAY = date(2099, 1, 3)
_MONDAY = date(2099, 1, 5)
_WEDNESDAY = date(2099, 1, 7)
_OFF_WEEK_START_DAY = (
    422,
    "season_start_not_on_week_start_day",
    "The season must start on its week start day.",
)


def _create_with_start(
    db: FakeSeasonSession, start: date | None, week_start_day: WeekDay
) -> CreatedSeasonResult:
    return asyncio.run(
        create_season(
            db,
            actor_user_id=_user().id,
            name="Season One",
            selected_set_id=None,
            secondary_selected_set_id=None,
            season_start_date=start,
            season_end_date=None,
            playoff_start_date=None,
            playoff_end_date=None,
            playoff_slots=4,
            participant_limit=8,
            deck_minimum_size=40,
            initial_pack_count=6,
            season_pack_count=15,
            secondary_season_pack_count=0,
            max_copies_per_card=None,
            week_start_day=week_start_day,
            business_timezone="America/New_York",
        )
    )


@pytest.mark.parametrize(
    ("start", "week_start_day"),
    [(_WEDNESDAY, WeekDay.SATURDAY), (_SATURDAY, WeekDay.MONDAY)],
)
def test_create_season_refuses_a_start_date_off_its_week_start_day(
    start: date, week_start_day: WeekDay
) -> None:
    db = FakeSeasonSession(execute_results=[])

    with pytest.raises(season_services.SeasonValidationError) as error:
        _create_with_start(db, start, week_start_day)

    assert (error.value.status_code, error.value.code, error.value.message) == _OFF_WEEK_START_DAY
    assert db.added == []
    assert db.commit_count == 0


@pytest.mark.parametrize(
    ("start", "week_start_day"),
    [(_SATURDAY, WeekDay.SATURDAY), (_MONDAY, WeekDay.MONDAY), (None, WeekDay.WEDNESDAY)],
)
def test_create_season_saves_a_start_date_on_its_week_start_day(
    start: date | None, week_start_day: WeekDay
) -> None:
    db = FakeSeasonSession(execute_results=[])

    result = _create_with_start(db, start, week_start_day)

    season = result.detail.season
    assert (season.season_start_date, season.week_start_day) == (start, week_start_day)
    assert db.commit_count == 1


@pytest.mark.parametrize("reserved", [False, True], ids=["no-seasons", "after-a-reserved-season"])
def test_create_season_defaults_save_unchanged(reserved: bool) -> None:
    today = season_shared._business_today()
    holder = _season(
        uuid.uuid4(),
        uuid.uuid4(),
        status=SeasonStatus.SCHEDULED,
        season_start_date=today,
        season_end_date=today + timedelta(weeks=6),
        playoff_start_date=today + timedelta(weeks=7),
        playoff_end_date=today + timedelta(weeks=8),
    )
    defaults = asyncio.run(
        season_services.get_create_season_defaults(
            FakeSeasonSession(execute_results=[[holder] if reserved else []])
        )
    )
    db = FakeSeasonSession(execute_results=[])

    _create_with_start(db, defaults.season_start_date, defaults.week_start_day)

    assert (defaults.season_start_date > today + timedelta(weeks=8)) is reserved
    assert db.commit_count == 1


def _draft_on(start: date | None, week_start_day: WeekDay, **overrides: object) -> Season:
    values: dict[str, object] = {
        "selected_set_id": None,
        "season_start_date": start,
        "week_start_day": week_start_day,
        "season_end_date": date(2099, 3, 1),
        "playoff_start_date": date(2099, 3, 8),
        "playoff_end_date": date(2099, 3, 15),
    }
    return _season(uuid.uuid4(), uuid.uuid4(), **{**values, **overrides})


def _settings_session(season: Season) -> FakeSeasonSession:
    commissioner = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=season.created_by_user_id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    return FakeSeasonSession(execute_results=[[season], [commissioner]])


def _save_settings(db: FakeSeasonSession, season: Season, **changes: Any) -> None:
    settings: dict[str, Any] = {
        "selected_set_id": season.selected_set_id,
        "secondary_selected_set_id": season.secondary_selected_set_id,
        "name": None,
        "season_start_date": season.season_start_date,
        "week_start_day": season.week_start_day,
        "business_timezone": season.business_timezone,
        "season_end_date": season.season_end_date,
        "playoff_start_date": season.playoff_start_date,
        "playoff_end_date": season.playoff_end_date,
        "playoff_slots": season.playoff_slots,
        "participant_limit": season.participant_limit,
        "deck_minimum_size": season.deck_minimum_size,
        "initial_pack_count": season.initial_pack_count,
        "season_pack_count": season.season_pack_count,
        "secondary_season_pack_count": season.secondary_season_pack_count,
        "max_copies_per_card": season.max_copies_per_card,
        "settings_version": season.updated_at,
    }
    asyncio.run(
        season_services.update_season_settings(
            db,
            season_id=season.id,
            actor_user_id=season.created_by_user_id,
            actor_is_admin=False,
            **{**settings, **changes},
        )
    )


@pytest.mark.parametrize(
    "changes",
    [
        {"season_start_date": _WEDNESDAY},
        {"week_start_day": WeekDay.MONDAY},
        {"season_start_date": _WEDNESDAY, "week_start_day": WeekDay.MONDAY},
    ],
    ids=["start-date", "week-start-day", "both"],
)
def test_settings_refuse_a_start_date_off_the_week_start_day(changes: dict[str, object]) -> None:
    season = _draft_on(_SATURDAY, WeekDay.SATURDAY)
    db = _settings_session(season)

    with pytest.raises(season_services.SeasonValidationError) as error:
        _save_settings(db, season, **changes)

    assert (error.value.status_code, error.value.code, error.value.message) == _OFF_WEEK_START_DAY
    assert (season.season_start_date, season.week_start_day) == (_SATURDAY, WeekDay.SATURDAY)
    assert db.commit_count == 0


def test_settings_save_a_start_date_on_the_week_start_day() -> None:
    season = _draft_on(_SATURDAY, WeekDay.SATURDAY)
    db = _settings_session(season)

    _save_settings(db, season, season_start_date=_MONDAY, week_start_day=WeekDay.MONDAY)

    assert (season.season_start_date, season.week_start_day) == (_MONDAY, WeekDay.MONDAY)
    assert db.commit_count == 1


def test_settings_save_other_settings_of_a_season_stored_off_its_week_start_day() -> None:
    # Like Season 4 on the dev clone: started Sunday 2026-11-29 with Saturday weeks. The rule
    # checks only a changed start date or week start day, so its other settings still save (#600).
    start = date(2026, 11, 29)
    season = _draft_on(
        start,
        WeekDay.SATURDAY,
        status=SeasonStatus.ACTIVE,
        season_end_date=date(2027, 1, 30),
        playoff_start_date=date(2027, 2, 6),
        playoff_end_date=date(2027, 2, 13),
    )
    db = _settings_session(season)

    _save_settings(db, season, deck_minimum_size=60)

    assert season.deck_minimum_size == 60
    assert (season.season_start_date, season.week_start_day) == (start, WeekDay.SATURDAY)
    assert db.commit_count == 1


class _PublishedScheduleSession(FakeSeasonSession):
    """The season has a published 5-round regular schedule; other queries stay in queue order."""

    async def execute(self, statement: Any) -> FakeExecuteResult:
        if str(statement).startswith(PUBLISHED_SCHEDULE_LAST_ROUND_SQL):
            params = statement.compile().params
            published_regular = (
                params["kind_1"] is SeasonScheduleKind.REGULAR_SEASON
                and params["status_1"] is SeasonScheduleStatus.PUBLISHED
            )
            return FakeExecuteResult([5] if published_regular else [])
        return await super().execute(statement)


def _published_season(start: date | None) -> tuple[Season, FakeSeasonSession]:
    actor = _user()
    season = _season(
        uuid.uuid4(),
        actor.id,
        selected_set_id=None,
        status=SeasonStatus.SCHEDULED,
        catch_up=False,
        season_start_date=start,
        season_end_date=date(2099, 3, 1),
        playoff_start_date=date(2099, 3, 8),
        playoff_end_date=date(2099, 3, 15),
    )
    commissioner = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
    )
    return season, _PublishedScheduleSession(execute_results=[[season], [commissioner]])


def _save_season_dates(db: FakeSeasonSession, season: Season, *, start: date, end: date) -> None:
    asyncio.run(
        season_services.update_season_settings(
            db,
            season_id=season.id,
            actor_user_id=season.created_by_user_id,
            actor_is_admin=False,
            settings_version=season.updated_at,
            selected_set_id=None,
            secondary_selected_set_id=None,
            name=None,
            season_start_date=start,
            week_start_day=season.week_start_day,
            business_timezone=season.business_timezone,
            season_end_date=end,
            playoff_start_date=season.playoff_start_date,
            playoff_end_date=season.playoff_end_date,
            playoff_slots=season.playoff_slots,
            participant_limit=season.participant_limit,
            deck_minimum_size=season.deck_minimum_size,
            initial_pack_count=season.initial_pack_count,
            season_pack_count=season.season_pack_count,
            secondary_season_pack_count=season.secondary_season_pack_count,
            max_copies_per_card=season.max_copies_per_card,
        )
    )


# The published schedule's 5 rounds start weekly from the season start, so round 5 starts
# 4 weeks after it (#587).
_START = date(2099, 1, 3)
_ROUND_5_START = date(2099, 1, 31)


@pytest.mark.parametrize("saved_start", [_START, None])
def test_settings_refuse_ending_the_regular_season_before_the_schedules_last_round(
    saved_start: date | None,
) -> None:
    # An unset start set in the same save dates the rounds from the new start (AID-506).
    season, db = _published_season(saved_start)

    with pytest.raises(season_services.SeasonValidationError) as error:
        _save_season_dates(db, season, start=_START, end=_ROUND_5_START - timedelta(days=1))

    assert error.value.status_code == 422
    assert error.value.code == "schedule_exceeds_regular_season"
    assert error.value.message == "The schedule's last week starts after the regular season ends."
    assert (season.season_start_date, season.season_end_date) == (saved_start, date(2099, 3, 1))
    assert db.commit_count == 0


@pytest.mark.parametrize("end", [_ROUND_5_START, _ROUND_5_START + timedelta(weeks=2)])
def test_settings_save_an_end_date_that_covers_the_schedules_last_round(end: date) -> None:
    season, db = _published_season(_START)

    _save_season_dates(db, season, start=_START, end=end)

    assert season.season_end_date == end
    assert db.commit_count == 1

def test_create_season_rejects_overlapping_draft_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user()
    set_record = _set_record()
    existing_draft = _season(
        set_record.id,
        actor.id,
        name="Existing Draft",
        status=SeasonStatus.DRAFT,
        season_start_date=date(2026, 7, 1),
        season_end_date=date(2026, 8, 1),
        playoff_start_date=date(2026, 8, 8),
        playoff_end_date=date(2026, 8, 15),
    )
    db = FakeSeasonSession(execute_results=[[], [existing_draft]])
    monkeypatch.setattr(season_shared, "_business_today", lambda now=None: date(2026, 6, 25))

    with pytest.raises(season_services.SeasonConflictError) as error:
        asyncio.run(
            create_season(
                db,
                actor_user_id=actor.id,
                name="New Draft",
                selected_set_id=None,
                secondary_selected_set_id=None,
                season_start_date=date(2026, 7, 18),
                season_end_date=date(2026, 9, 1),
                playoff_start_date=date(2026, 9, 8),
                playoff_end_date=date(2026, 9, 15),
                playoff_slots=4,
                participant_limit=8,
                deck_minimum_size=40,
                initial_pack_count=6,
                season_pack_count=15,
                secondary_season_pack_count=0,
                max_copies_per_card=None,
                week_start_day=WeekDay.SATURDAY,
                business_timezone="America/New_York",
            )
        )

    assert error.value.code == "season_lifecycle_conflict"
    assert db.rollback_count == 1



# Each season setting's limit (#450, D-111, AID-351). One over it overflowed the
# INTEGER column and returned 500.
_SETTINGS_LIMITS = [
    ("participant_limit", 17),
    ("deck_minimum_size", 10_000),
    ("initial_pack_count", 100),
    ("season_pack_count", 100),
    ("secondary_season_pack_count", 100),
    ("max_copies_per_card", 10_000),
]
_SETTINGS_ROUTES = [("POST", "/api/v1/seasons"), ("PUT", f"/api/v1/seasons/{uuid.uuid4()}/settings")]


def _settings_request(field: str, value: int) -> dict[str, object]:
    # Initial packs cannot exceed season packs, and secondary packs need an additional set.
    request: dict[str, object] = {"name": "Season One", "season_pack_count": 100, field: value}
    if field == "secondary_season_pack_count":
        request["additional_selected_set_ids"] = [str(uuid.uuid4())]
    return request


@pytest.mark.parametrize(("method", "path"), _SETTINGS_ROUTES)
@pytest.mark.parametrize(("field", "limit"), _SETTINGS_LIMITS)
def test_season_settings_routes_cap_each_number(
    monkeypatch: pytest.MonkeyPatch, method: str, path: str, field: str, limit: int
) -> None:
    calls: list[dict[str, object]] = []

    async def fake_service(*args: object, **kwargs: object) -> None:
        calls.append(kwargs)
        raise season_services.SeasonNotFoundError()

    monkeypatch.setattr(season_services, "create_season", fake_service)
    monkeypatch.setattr(season_services, "update_season_settings", fake_service)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,)
    )
    client = TestClient(app)

    over = client.request(method, path, json=_settings_request(field, limit + 1))
    at_limit = client.request(method, path, json=_settings_request(field, limit))

    assert over.status_code == 422
    assert over.json()["error"]["details"][0]["loc"] == ["body", field]
    assert at_limit.status_code == 404
    assert [call[field] for call in calls] == [limit]


def _valid_settings(**overrides: object) -> dict[str, Any]:
    settings: dict[str, Any] = {
        "season_start_date": None,
        "season_end_date": None,
        "playoff_start_date": None,
        "playoff_end_date": None,
        "playoff_slots": 4,
        "participant_limit": 8,
        "deck_minimum_size": 40,
        "initial_pack_count": 6,
        "season_pack_count": 100,
        "secondary_selected_set_id": uuid.uuid4(),
        "secondary_season_pack_count": 0,
        "max_copies_per_card": None,
        "business_timezone": "America/New_York",
    }
    return {**settings, **overrides}


@pytest.mark.parametrize(("field", "limit"), _SETTINGS_LIMITS)
def test_validate_settings_rejects_a_value_over_each_limit(field: str, limit: int) -> None:
    # Publishing re-checks a stored draft through the same validation.
    with pytest.raises(season_services.SeasonValidationError) as error:
        season_shared._validate_settings(**_valid_settings(**{field: limit + 1}))

    assert error.value.code == f"invalid_{field}"


def test_validate_settings_accepts_every_limit() -> None:
    season_shared._validate_settings(**_valid_settings(**dict(_SETTINGS_LIMITS)))


_HIDES_POOL_CARDS = (
    422,
    "season_set_change_hides_pool_cards",
    "Remove the pool cards outside the new sets before changing the season's sets.",
)


def _draft_with_pool(copies: dict[str, int], *, added: tuple[str, ...] = ()) -> SimpleNamespace:
    """A SQLite draft season on set a (plus `added` sets) whose owner holds `copies` of a card
    from each named set (a, b or c)."""
    sets = {code: _set_record(code=code, name=f"Set {code}") for code in ("a", "b", "c")}
    cards = {
        code: _card_record(set_record.id, cmc=None, collector_number=code)
        for code, set_record in sets.items()
    }
    world = _pool_world(
        sets["a"],
        additional_sets=tuple(sets[code] for code in added),
        other_sets=tuple(sets[code] for code in ("b", "c") if code not in added),
        cards=tuple(cards.values()),
    )
    _store(
        world,
        *(
            _pool_entry(
                season_id=world.season.id,
                user_id=world.owner.id,
                card_printing_id=cards[code].id,
                quantity=quantity,
            )
            for code, quantity in copies.items()
        ),
    )
    world.sets = sets
    return world


def _save_sets(world: SimpleNamespace, *codes: str) -> Any:
    """Saves the draft's settings unchanged except for its sets; no codes clears them."""
    set_ids = [world.sets[code].id for code in codes]
    return _save_season_settings(
        world,
        selected_set_id=set_ids[0] if set_ids else None,
        secondary_selected_set_id=set_ids[1] if len(set_ids) > 1 else None,
        additional_selected_set_ids=set_ids[1:],
        secondary_season_pack_count=0,
    )


def _stored_sets_and_pool(world: SimpleNamespace) -> tuple[object, list[int]]:
    session = world.db.session
    return (
        session.execute(select(Season.selected_set_id)).scalar_one(),
        sorted(session.execute(select(SeasonCardPoolEntry.quantity)).scalars()),
    )


@pytest.mark.parametrize(
    ("added", "copies", "new_sets"),
    [
        ((), {"a": 2}, ("b",)),
        (("c",), {"c": 1}, ("a",)),
        ((), {"a": 2}, ()),
    ],
    ids=["new base set", "dropped added set", "sets cleared"],
)
def test_draft_settings_refuse_a_set_change_that_hides_pool_cards(
    added: tuple[str, ...], copies: dict[str, int], new_sets: tuple[str, ...]
) -> None:
    # D-186 (#622): the Season Pool would hide these cards while the Vault still counts them.
    world = _draft_with_pool(copies, added=added)
    before = _stored_sets_and_pool(world)

    with pytest.raises(season_services.SeasonValidationError) as error:
        _save_sets(world, *new_sets)

    assert (error.value.status_code, error.value.code, error.value.message) == _HIDES_POOL_CARDS
    assert _stored_sets_and_pool(world) == before
    assert world.db.commit_count == 0


@pytest.mark.parametrize(
    ("copies", "new_sets"),
    [
        ({"a": 2}, ("b", "a")),
        ({}, ("b",)),
        ({"a": 0}, ("b",)),
        ({"c": 2}, ("b",)),
    ],
    ids=["cards stay in the sets", "no pool cards", "no copies left", "cards already outside"],
)
def test_draft_settings_save_a_set_change_that_hides_no_pool_cards(
    copies: dict[str, int], new_sets: tuple[str, ...]
) -> None:
    world = _draft_with_pool(copies)

    detail = _save_sets(world, *new_sets)

    assert detail.selected_set.id == world.sets[new_sets[0]].id
    assert world.db.commit_count == 1


def test_draft_settings_save_other_settings_beside_pool_cards_outside_the_sets() -> None:
    # Cards a set change hid before the rule (D-187) don't block saves that keep the sets.
    world = _draft_with_pool({"a": 2, "c": 1})

    detail = _save_season_settings(world, deck_minimum_size=60)

    assert detail.season.deck_minimum_size == 60
    assert world.db.commit_count == 1
