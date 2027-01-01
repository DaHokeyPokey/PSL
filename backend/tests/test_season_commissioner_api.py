from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime
from unittest.mock import ANY

import pytest
from fastapi.testclient import TestClient

from app.db.session import get_db_session
from app.main import app
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import GlobalRole
from app.modules.seasons import schedules as schedule_services
from app.modules.seasons import services as season_services
from app.modules.seasons import shared as season_shared
from app.modules.seasons.models import (
    SeasonInvite,
    SeasonInviteStatus,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
)
from app.modules.seasons.services import (
    CommissionerDashboardMemberResult,
    CommissionerDashboardResult,
    CommissionerSeasonFocusResult,
    SeasonDetailResult,
    SeasonLifecycleState,
)
from tests.support.season_api_fixtures import (
    LARGEST_PACK_TOTAL_SQL,
    FakeDb,
    FakeExecuteResult,
    FakeSeasonSession,
    _season,
    _set_record,
    _user,
    _verified_context,
    clear_dependency_overrides,  # noqa: F401
)


def test_commissioner_draft_list_returns_scoped_drafts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(set_record.id, commissioner.id, status=SeasonStatus.DRAFT)
    detail = SeasonDetailResult(
        season=season,
        selected_set=set_record,
        active_participant_count=1,
        pending_invite_count=0,
        current_user_role=SeasonParticipantRole.COMMISSIONER,
        user_is_participant=True,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.DRAFT,
            phase="draft",
            can_publish=False,
            publish_blockers=("regular_season_end_date_required",),
            can_archive=False,
            auto_archive_due_at=None,
        ),
        can_cancel=False,
    )
    calls: list[dict[str, object]] = []

    async def fake_list_commissioner_draft_seasons(
        *args: object,
        **kwargs: object,
    ) -> season_services.SeasonDraftPage:
        calls.append({"args": args, **kwargs})
        return season_services.SeasonDraftPage(
            results=[detail],
            limit=25,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(
        season_services,
        "list_commissioner_draft_seasons",
        fake_list_commissioner_draft_seasons,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_settings.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/drafts")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
            "limit": 25,
            "offset": 0,
        }
    ]
    assert response.json()["items"][0]["id"] == str(season.id)
    assert response.json()["items"][0]["status"] == "draft"
    assert response.json()["items"][0]["initial_pack_count"] == 6
    assert response.json()["items"][0]["season_pack_count"] == 15

def test_commissioner_upcoming_list_returns_scoped_scheduled_future_seasons(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        name="Upcoming Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 7, 4),
        season_end_date=date(2026, 8, 29),
    )
    detail = SeasonDetailResult(
        season=season,
        selected_set=set_record,
        active_participant_count=1,
        pending_invite_count=0,
        current_user_role=SeasonParticipantRole.COMMISSIONER,
        user_is_participant=True,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.SCHEDULED,
            phase="scheduled",
            can_publish=False,
            publish_blockers=("season_already_published",),
            can_archive=False,
            auto_archive_due_at=None,
        ),
        can_cancel=True,
    )
    calls: list[dict[str, object]] = []

    async def fake_list_commissioner_upcoming_seasons(
        *args: object,
        **kwargs: object,
    ) -> season_services.SeasonListPage:
        calls.append({"args": args, **kwargs})
        return season_services.SeasonListPage(
            results=[detail],
            limit=25,
            offset=0,
            has_more=False,
        )

    monkeypatch.setattr(
        season_services,
        "list_commissioner_upcoming_seasons",
        fake_list_commissioner_upcoming_seasons,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_overview.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/commissioner/upcoming?limit=25&offset=0")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_permissions": ("season_overview.write",),
            "actor_user_id": commissioner.id,
            "limit": 25,
            "offset": 0,
        }
    ]
    assert response.json()["items"][0]["id"] == str(season.id)
    assert response.json()["items"][0]["status"] == "scheduled"
    assert response.json()["items"][0]["active_participant_count"] == 1

def test_commissioner_can_delete_own_draft_season(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    season_id = uuid.uuid4()
    calls: list[dict[str, object]] = []

    async def fake_delete_draft_season(*args: object, **kwargs: object) -> None:
        calls.append({"args": args, **kwargs})

    monkeypatch.setattr(
        season_services,
        "delete_draft_season",
        fake_delete_draft_season,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_settings.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.delete(f"/api/v1/seasons/{season_id}/draft")

    assert response.status_code == 204
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
            "request_id": ANY,
            "season_id": season_id,
        }
    ]

def test_commissioner_can_cancel_own_upcoming_season(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    season_id = uuid.uuid4()
    calls: list[dict[str, object]] = []

    async def fake_cancel_upcoming_season(*args: object, **kwargs: object) -> None:
        calls.append({"args": args, **kwargs})

    monkeypatch.setattr(
        season_services,
        "cancel_upcoming_season",
        fake_cancel_upcoming_season,
        raising=False,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_lifecycle.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.post(f"/api/v1/seasons/{season_id}/cancel")

    assert response.status_code == 204
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
            "request_id": ANY,
            "season_id": season_id,
        }
    ]


def _catch_up_detail(commissioner_id: uuid.UUID, *, finished: bool) -> SeasonDetailResult:
    set_record = _set_record()
    season = _season(set_record.id, commissioner_id, status=SeasonStatus.ACTIVE, catch_up=True)
    season.catch_up_finished_at = datetime(2026, 12, 2, 15, 0, tzinfo=UTC) if finished else None
    return SeasonDetailResult(
        season=season,
        selected_set=set_record,
        active_participant_count=1,
        pending_invite_count=0,
        current_user_role=SeasonParticipantRole.COMMISSIONER,
        user_is_participant=True,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.ACTIVE,
            phase="regular_season",
            can_publish=False,
            publish_blockers=("season_already_published",),
            can_archive=False,
            auto_archive_due_at=None,
        ),
        can_cancel=True,
    )


def test_commissioner_finishes_catch_up_and_gets_the_season_back(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    season_id = uuid.uuid4()
    calls: list[dict[str, object]] = []

    async def fake_finish_catch_up(*args: object, **kwargs: object) -> SeasonDetailResult:
        calls.append({"args": args, **kwargs})
        return _catch_up_detail(commissioner.id, finished=True)

    monkeypatch.setattr(season_services, "finish_catch_up", fake_finish_catch_up, raising=False)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_lifecycle.write",),
        user=commissioner,
    )

    response = TestClient(app).post(f"/api/v1/seasons/{season_id}/catch-up/finish")

    assert response.status_code == 200
    body = response.json()["season"]
    assert (body["catch_up"], body["in_catch_up"]) == (True, False)
    assert body["catch_up_finished_at"] == "2026-12-02T15:00:00Z"
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_user_id": commissioner.id,
            "request_id": ANY,
            "season_id": season_id,
        }
    ]


def test_commissioner_reads_what_catch_up_is_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    commissioner = _user(username="commish")
    season_id = uuid.uuid4()
    match_id = uuid.uuid4()
    player_id = uuid.uuid4()

    async def fake_get_catch_up_status(*args: object, **kwargs: object) -> object:
        assert kwargs == {
            "season_id": season_id,
            "actor_user_id": commissioner.id,
            "actor_is_admin": False,
        }
        return season_shared.SeasonCatchUpResult(
            missing_results=(
                season_shared.SeasonCatchUpMissingResult(
                    match_id=match_id, round_number=2, player_one_name="Ana", player_two_name="bo"
                ),
            ),
            missing_weekly_adds=(
                season_shared.SeasonCatchUpMissingWeeklyAdd(
                    user_id=player_id, display_name="bo", week_numbers=(1, 3)
                ),
            ),
        )

    monkeypatch.setattr(
        season_services, "get_catch_up_status", fake_get_catch_up_status, raising=False
    )
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_lifecycle.write",),
        user=commissioner,
    )

    response = TestClient(app).get(f"/api/v1/seasons/{season_id}/catch-up")

    assert response.status_code == 200
    assert response.json() == {
        "missing_results": [
            {
                "match_id": str(match_id),
                "round_number": 2,
                "player_one_name": "Ana",
                "player_two_name": "bo",
            }
        ],
        "missing_weekly_adds": [
            {"user_id": str(player_id), "display_name": "bo", "week_numbers": [1, 3]}
        ],
    }


@pytest.mark.parametrize(
    ("method", "path"),
    [("post", "catch-up/finish"), ("get", "catch-up")],
)
def test_a_player_cannot_reach_the_catch_up_endpoints(
    monkeypatch: pytest.MonkeyPatch, method: str, path: str
) -> None:
    calls: list[object] = []

    async def fake_service(*args: object, **kwargs: object) -> None:
        calls.append(kwargs)

    monkeypatch.setattr(season_services, "finish_catch_up", fake_service, raising=False)
    monkeypatch.setattr(season_services, "get_catch_up_status", fake_service, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_overview.read", "season_vault.write"),
    )

    response = getattr(TestClient(app), method)(f"/api/v1/seasons/{uuid.uuid4()}/{path}")

    assert response.status_code == 403
    assert calls == []


@pytest.mark.parametrize(
    ("method", "path", "service_name"),
    [("post", "catch-up/finish", "finish_catch_up"), ("get", "catch-up", "get_catch_up_status")],
)
def test_catch_up_endpoints_refuse_a_season_not_in_catch_up(
    monkeypatch: pytest.MonkeyPatch, method: str, path: str, service_name: str
) -> None:
    async def fake_service(*args: object, **kwargs: object) -> None:
        raise season_services.SeasonNotInCatchUpError()

    monkeypatch.setattr(season_services, service_name, fake_service, raising=False)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_lifecycle.write",),
    )

    response = getattr(TestClient(app), method)(f"/api/v1/seasons/{uuid.uuid4()}/{path}")

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "season_not_in_catch_up"

def test_commissioner_focus_returns_season_for_current_commissioner(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 6),
    )
    detail = SeasonDetailResult(
        season=season,
        selected_set=set_record,
        active_participant_count=2,
        pending_invite_count=1,
        current_user_role=SeasonParticipantRole.COMMISSIONER,
        user_is_participant=True,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.SCHEDULED,
            phase="scheduled",
            can_publish=False,
            publish_blockers=("season_already_published",),
            can_archive=False,
            auto_archive_due_at=None,
        ),
        can_cancel=True,
    )
    calls: list[dict[str, object]] = []

    async def fake_get_commissioner_season_focus(*args: object, **kwargs: object) -> (
        CommissionerSeasonFocusResult
    ):
        calls.append({"args": args, **kwargs})
        return CommissionerSeasonFocusResult(focus="upcoming", detail=detail)

    monkeypatch.setattr(
        season_services,
        "get_commissioner_season_focus",
        fake_get_commissioner_season_focus,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_overview.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/commissioner-focus")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_permissions": ("season_overview.write",),
            "actor_user_id": commissioner.id,
        }
    ]
    assert response.json()["focus"] == "upcoming"
    assert response.json()["season"]["id"] == str(season.id)
    assert response.json()["season"]["current_user_role"] == "commissioner"

def test_commissioner_focus_passes_admin_flag_for_admin_users(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    admin = _user(username="psl_admin")
    set_record = _set_record()
    season = _season(
        set_record.id,
        admin.id,
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 6),
    )
    detail = SeasonDetailResult(
        season=season,
        selected_set=set_record,
        active_participant_count=2,
        pending_invite_count=1,
        current_user_role=None,
        user_is_participant=False,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.SCHEDULED,
            phase="scheduled",
            can_publish=False,
            publish_blockers=("season_already_published",),
            can_archive=False,
            auto_archive_due_at=None,
        ),
        can_cancel=True,
    )
    calls: list[dict[str, object]] = []

    async def fake_get_commissioner_season_focus(*args: object, **kwargs: object) -> (
        CommissionerSeasonFocusResult
    ):
        calls.append({"args": args, **kwargs})
        return CommissionerSeasonFocusResult(focus="upcoming", detail=detail)

    monkeypatch.setattr(
        season_services,
        "get_commissioner_season_focus",
        fake_get_commissioner_season_focus,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        roles=(GlobalRole.ADMIN,),
        permissions=("season_overview.write",),
        user=admin,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/commissioner-focus")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": True,
            "actor_permissions": ("season_overview.write",),
            "actor_user_id": admin.id,
        }
    ]
    assert response.json()["focus"] == "upcoming"
    assert response.json()["season"]["id"] == str(season.id)
    assert response.json()["season"]["current_user_role"] is None

def test_commissioner_dashboard_returns_current_summary_and_member_cards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    commissioner = _user(username="commish")
    member = _user(username="embermage", display_name="Ember Mage")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 6, 6),
    )
    detail = SeasonDetailResult(
        season=season,
        selected_set=set_record,
        active_participant_count=2,
        pending_invite_count=0,
        current_user_role=SeasonParticipantRole.COMMISSIONER,
        user_is_participant=True,
        user_has_pending_invite=False,
        lifecycle=SeasonLifecycleState(
            status=SeasonStatus.ACTIVE,
            phase="regular_season",
            can_publish=False,
            publish_blockers=("season_already_published",),
            can_archive=False,
            auto_archive_due_at=None,
        ),
        can_cancel=True,
    )
    catch_up_season = _season(set_record.id, commissioner.id, name="Catch-up Season")
    calls: list[dict[str, object]] = []

    async def fake_get_commissioner_dashboard(*args: object, **kwargs: object) -> (
        CommissionerDashboardResult
    ):
        calls.append({"args": args, **kwargs})
        return CommissionerDashboardResult(
            focus="current",
            detail=detail,
            current_week_label="Week 3",
            seasons_needing_action=(
                season_services.CommissionerSeasonNeedingActionResult(
                    season=catch_up_season,
                    action="finish_catch_up",
                ),
            ),
            members=(
                CommissionerDashboardMemberResult(
                    user=commissioner,
                    position=1,
                    match_record="2-0",
                    total_card_pool_count=52,
                ),
                CommissionerDashboardMemberResult(
                    user=member,
                    position=2,
                    match_record="1-1",
                    total_card_pool_count=48,
                ),
            ),
        )

    monkeypatch.setattr(
        season_services,
        "get_commissioner_dashboard",
        fake_get_commissioner_dashboard,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_overview.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/commissioner/dashboard")

    assert response.status_code == 200
    assert calls == [
        {
            "args": (fake_db,),
            "actor_is_admin": False,
            "actor_permissions": ("season_overview.write",),
            "actor_user_id": commissioner.id,
        }
    ]
    body = response.json()
    assert body["focus"] == "current"
    assert body["season"]["id"] == str(season.id)
    assert body["current_week_label"] == "Week 3"
    assert body["members"] == [
        {
            "user": {
                "id": str(commissioner.id),
                "username": "commish",
                "display_name": "Player",
            },
            "position": 1,
            "match_record": "2-0",
            "total_card_pool_count": 52,
        },
        {
            "user": {
                "id": str(member.id),
                "username": "embermage",
                "display_name": "Ember Mage",
            },
            "position": 2,
            "match_record": "1-1",
            "total_card_pool_count": 48,
        },
    ]
    assert body["seasons_needing_action"] == [
        {"id": str(catch_up_season.id), "name": "Catch-up Season", "action": "finish_catch_up"}
    ]

def test_commissioner_focus_selects_current_before_upcoming(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    current_season = _season(
        set_record.id,
        actor.id,
        name="Current Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 5, 1),
        season_end_date=date(2026, 6, 30),
    )
    upcoming_season = _season(
        set_record.id,
        actor.id,
        name="Upcoming Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 6),
        season_end_date=date(2026, 8, 29),
    )
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=current_season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    db = FakeSeasonSession(
        execute_results=[
            [upcoming_season, current_season],
            [set_record],
            [participant],
            [],
            [],
        ]
    )
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 5, 31, 12, 0, tzinfo=UTC),
    )

    result = asyncio.run(
        season_services.get_commissioner_season_focus(
            db,
            actor_permissions=("season_overview.write",),
            actor_user_id=actor.id,
        )
    )

    assert result.focus == "current"
    assert result.detail is not None
    assert result.detail.season is current_season
    assert result.detail.current_user_role is SeasonParticipantRole.COMMISSIONER

def test_commissioner_focus_selects_completed_buffer_before_upcoming(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    completed_season = _season(
        set_record.id,
        actor.id,
        name="Completed Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 5, 1),
        season_end_date=date(2026, 5, 28),
        playoff_start_date=date(2026, 5, 29),
        playoff_end_date=date(2026, 6, 4),
    )
    upcoming_season = _season(
        set_record.id,
        actor.id,
        name="Upcoming Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 7, 4),
        season_end_date=date(2026, 8, 29),
    )
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=completed_season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    db = FakeSeasonSession(
        execute_results=[
            [upcoming_season, completed_season],
            [set_record],
            [participant],
            [],
            [],
        ]
    )
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 6, 12, 0, tzinfo=UTC),
    )

    result = asyncio.run(
        season_services.get_commissioner_season_focus(
            db,
            actor_permissions=("season_overview.write",),
            actor_user_id=actor.id,
        )
    )

    assert result.focus == "latest_completed"
    assert result.detail is not None
    assert result.detail.season is completed_season


@pytest.mark.parametrize(
    "playoff_end_date",
    [date(2026, 6, 3), date(2026, 5, 7)],
    ids=["inside_completed_buffer", "outside_completed_buffer"],
)
def test_commissioner_focus_keeps_a_fully_past_season_in_catch_up_current(
    monkeypatch: pytest.MonkeyPatch,
    playoff_end_date: date,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    # Every date has passed, so the season reads as completed, but catch-up is still open.
    season = _season(
        set_record.id,
        actor.id,
        name="Catch-up Season",
        status=SeasonStatus.ACTIVE,
        catch_up=True,
        season_start_date=date(2026, 2, 1),
        season_end_date=date(2026, 4, 25),
        playoff_start_date=date(2026, 4, 30),
        playoff_end_date=playoff_end_date,
    )
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=actor.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 1, 25, 12, 0, tzinfo=UTC),
    )
    db = FakeSeasonSession(execute_results=[[season], [set_record], [participant], [], []])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 6, 12, 0, tzinfo=UTC),
    )
    assert season_shared._lifecycle_state(season).status is SeasonStatus.COMPLETED

    result = asyncio.run(
        season_services.get_commissioner_season_focus(
            db,
            actor_permissions=("season_overview.write",),
            actor_user_id=actor.id,
        )
    )

    assert result.focus == "current"
    assert result.detail is not None
    assert result.detail.season is season

@pytest.mark.parametrize(
    ("status", "now", "expected_focus"),
    [
        (SeasonStatus.ACTIVE, datetime(2026, 6, 20, 12, 0, tzinfo=UTC), "latest_completed"),
        (SeasonStatus.COMPLETED, datetime(2026, 6, 20, 12, 0, tzinfo=UTC), "latest_completed"),
        (SeasonStatus.ARCHIVED, datetime(2026, 6, 10, 12, 0, tzinfo=UTC), "latest_completed"),
        (SeasonStatus.ARCHIVED, datetime(2026, 6, 20, 12, 0, tzinfo=UTC), "upcoming"),
        # 03:59 UTC on 12 June is still 11 June in New York, the buffer's last day.
        (SeasonStatus.ARCHIVED, datetime(2026, 6, 12, 3, 59, tzinfo=UTC), "latest_completed"),
        # 04:00 UTC is midnight in New York: 12 June, the day after the buffer.
        (SeasonStatus.ARCHIVED, datetime(2026, 6, 12, 4, 0, tzinfo=UTC), "upcoming"),
    ],
    ids=[
        "not_archived_past_the_buffer",
        "finalized_not_archived_past_the_buffer",
        "archived_inside_the_buffer",
        "archived_past_the_buffer",
        "archived_last_minute_of_the_buffer_in_new_york",
        "archived_first_minute_after_the_buffer_in_new_york",
    ],
)
def test_commissioner_focus_keeps_an_ended_season_until_it_is_archived(
    monkeypatch: pytest.MonkeyPatch,
    status: SeasonStatus,
    now: datetime,
    expected_focus: str,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    # The playoffs ended on 4 June, so the 7-day buffer runs out after 11 June (#628).
    ended_season = _season(
        set_record.id,
        actor.id,
        name="Ended Season",
        status=status,
        season_start_date=date(2026, 5, 1),
        season_end_date=date(2026, 5, 28),
        playoff_start_date=date(2026, 5, 29),
        playoff_end_date=date(2026, 6, 4),
    )
    upcoming_season = _season(
        set_record.id,
        actor.id,
        name="Upcoming Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 7, 4),
        season_end_date=date(2026, 8, 29),
    )
    db = FakeSeasonSession(execute_results=[[upcoming_season, ended_season], [set_record]])
    monkeypatch.setattr(season_shared, "utc_now", lambda: now)

    result = asyncio.run(
        season_services.get_commissioner_dashboard(
            db,
            actor_permissions=("season_overview.write",),
            actor_user_id=actor.id,
        )
    )

    assert result.focus == expected_focus
    assert result.detail is not None
    assert result.detail.season is (
        upcoming_season if expected_focus == "upcoming" else ended_season
    )
    # The focus season is never listed again, and an archived season needs nothing.
    assert result.seasons_needing_action == ()


def test_commissioner_dashboard_shows_a_season_finalized_before_its_playoff_end_date_as_completed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commissioner = _user(username="commish")
    # The playoff final was finalized on 2 June, before the 4 June playoff end date (#640).
    season = _season(
        uuid.uuid4(),
        commissioner.id,
        name="Finalized Season",
        status=SeasonStatus.COMPLETED,
        season_start_date=date(2026, 5, 1),
        season_end_date=date(2026, 5, 28),
        playoff_start_date=date(2026, 5, 29),
        playoff_end_date=date(2026, 6, 4),
        # No set to load, so the fake session's reads line up whichever focus is picked.
        selected_set_id=None,
    )
    db = FakeSeasonSession(execute_results=[[season]])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 2, 12, 0, tzinfo=UTC),
    )
    app.dependency_overrides[get_db_session] = lambda: db
    app.dependency_overrides[require_verified_user] = lambda: _verified_context(
        permissions=("season_overview.write",),
        user=commissioner,
    )
    client = TestClient(app)

    response = client.get("/api/v1/seasons/commissioner/dashboard")

    assert response.status_code == 200
    body = response.json()
    # Latest completed, not current, so the dashboard offers no Cancel season.
    assert body["focus"] == "latest_completed"
    assert body["season"]["id"] == str(season.id)
    assert body["season"]["status"] == "completed"
    # The phase still follows the dates, so Archive opens only after the playoff end date.
    assert (body["season"]["lifecycle_phase"], body["season"]["can_archive"]) == (
        "playoffs",
        False,
    )
    assert body["seasons_needing_action"] == []


def test_commissioner_dashboard_lists_the_other_seasons_that_need_an_action(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    actor = _user(username="commish")
    set_record = _set_record()
    current_season = _season(
        set_record.id,
        actor.id,
        name="Current Season",
        status=SeasonStatus.ACTIVE,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 31),
    )
    # Every date has passed, but catch-up is still open, so it counts as current too; the newer
    # season wins the focus (#628).
    catch_up_season = _season(
        set_record.id,
        actor.id,
        name="Catch-up Season",
        status=SeasonStatus.ACTIVE,
        catch_up=True,
        season_start_date=date(2026, 2, 7),
        season_end_date=date(2026, 4, 25),
        playoff_start_date=date(2026, 4, 30),
        playoff_end_date=date(2026, 5, 7),
    )
    unarchived_season = _season(
        set_record.id,
        actor.id,
        name="Unarchived Season",
        status=SeasonStatus.COMPLETED,
        season_start_date=date(2026, 1, 3),
        season_end_date=date(2026, 3, 28),
        playoff_start_date=date(2026, 4, 4),
        playoff_end_date=date(2026, 4, 11),
    )
    # Playoffs finalized before their end date: Archive won't work until then, so it isn't listed.
    finalized_early_season = _season(
        set_record.id,
        actor.id,
        name="Finalized Early Season",
        status=SeasonStatus.COMPLETED,
        season_start_date=date(2026, 3, 7),
        season_end_date=date(2026, 5, 30),
        playoff_start_date=date(2026, 6, 6),
        playoff_end_date=date(2026, 6, 27),
    )
    archived_season = _season(
        set_record.id,
        actor.id,
        name="Archived Season",
        status=SeasonStatus.ARCHIVED,
        season_start_date=date(2025, 10, 4),
        season_end_date=date(2025, 12, 27),
        playoff_start_date=date(2026, 1, 3),
        playoff_end_date=date(2026, 1, 10),
    )
    upcoming_season = _season(
        set_record.id,
        actor.id,
        name="Upcoming Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 9, 5),
        season_end_date=date(2026, 11, 28),
        playoff_start_date=date(2026, 12, 5),
        playoff_end_date=date(2026, 12, 12),
    )
    db = FakeSeasonSession(
        execute_results=[
            [
                current_season,
                catch_up_season,
                unarchived_season,
                finalized_early_season,
                archived_season,
                upcoming_season,
            ],
            [],  # No published schedule yet.
            [set_record],
        ]
    )
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 15, 12, 0, tzinfo=UTC),
    )

    result = asyncio.run(
        season_services.get_commissioner_dashboard(
            db,
            actor_permissions=("season_overview.write",),
            actor_user_id=actor.id,
        )
    )

    assert result.focus == "current"
    assert result.detail is not None
    assert result.detail.season is current_season
    assert [(item.season, item.action) for item in result.seasons_needing_action] == [
        (unarchived_season, "archive"),
        (catch_up_season, "finish_catch_up"),
    ]

def test_commissioner_dashboard_current_includes_week_standings_and_pool_counts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commissioner = _user(username="commish")
    member = _user(username="embermage", display_name="Ember Mage")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        name="Current Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 31),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    member_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=member.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite_acceptance",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    round_one = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Week 1",
        round_start_date=date(2026, 6, 6),
    )
    round_two = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=2,
        label="Week 2",
        round_start_date=date(2026, 6, 13),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_one.id,
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_participant_id=commissioner_participant.id,
        player_two_participant_id=member_participant.id,
        player_one_user_id=commissioner.id,
        player_two_user_id=member.id,
    )
    match_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=commissioner.id,
        player_one_game_wins=2,
        player_two_game_wins=1,
    )
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [schedule],
            [set_record],
            [commissioner_participant, member_participant],
            [],
            [],
            [uuid.uuid4()],  # A basic land in the season's set, so no fallback set.
            [],  # No saved rules.
            [(commissioner_participant, commissioner), (member_participant, member)],
            [round_one, round_two],
            [match],
            [match_result],
            [(commissioner.id, 52), (member.id, 48)],
        ]
    )
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 15, 12, 0, tzinfo=UTC),
    )

    result = asyncio.run(
        season_services.get_commissioner_dashboard(
            db,
            actor_permissions=("season_overview.write",),
            actor_user_id=commissioner.id,
        )
    )

    assert result.focus == "current"
    assert result.current_week_label == "Week 2"
    assert result.detail is not None
    assert result.detail.season is season
    assert [
        (
            member.user.username,
            member.position,
            member.match_record,
            member.total_card_pool_count,
        )
        for member in result.members
    ] == [
        ("commish", 1, "1-0", 52),
        ("embermage", 2, "0-1", 48),
    ]

def test_commissioner_dashboard_leaves_out_a_commissioner_who_opted_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commissioner = _user(username="commish")
    first_member = _user(username="embermage", display_name="Ember Mage")
    second_member = _user(username="runeseer", display_name="Rune Seer")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        name="Current Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 31),
        include_commissioner_as_member=False,
    )
    commissioner_row, first_row, second_row = (
        SeasonParticipant(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=user.id,
            role=role,
            status=SeasonParticipantStatus.ACTIVE,
            joined_via="commissioner_action",
            joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
        for user, role in (
            (commissioner, SeasonParticipantRole.COMMISSIONER),
            (first_member, SeasonParticipantRole.MEMBER),
            (second_member, SeasonParticipantRole.MEMBER),
        )
    )
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    round_one = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Week 1",
        round_start_date=date(2026, 6, 6),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_one.id,
        status=SeasonMatchStatus.SCHEDULED,
        is_bye=False,
        player_one_participant_id=first_row.id,
        player_two_participant_id=second_row.id,
        player_one_user_id=first_member.id,
        player_two_user_id=second_member.id,
    )
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [schedule],
            [set_record],
            [commissioner_row, first_row, second_row],
            [],
            [],
            [uuid.uuid4()],  # A basic land in the season's set, so no fallback set.
            [],  # No saved rules.
            [
                (commissioner_row, commissioner),
                (first_row, first_member),
                (second_row, second_member),
            ],
            [round_one],
            [match],
            [],
            [],
        ]
    )
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 15, 12, 0, tzinfo=UTC),
    )

    result = asyncio.run(
        season_services.get_commissioner_dashboard(
            db,
            actor_permissions=("season_overview.write",),
            actor_user_id=commissioner.id,
        )
    )

    assert [member.user.username for member in result.members] == ["embermage", "runeseer"]


def test_commissioner_dashboard_keeps_results_against_an_opted_out_commissioner_on_the_schedule(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commissioner = _user(username="commish")
    member = _user(username="embermage", display_name="Ember Mage")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        name="Current Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 31),
        include_commissioner_as_member=False,
    )
    commissioner_row, member_row = (
        SeasonParticipant(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=user.id,
            role=role,
            status=SeasonParticipantStatus.ACTIVE,
            joined_via="commissioner_action",
            joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
        )
        for user, role in (
            (commissioner, SeasonParticipantRole.COMMISSIONER),
            (member, SeasonParticipantRole.MEMBER),
        )
    )
    schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.PUBLISHED,
        version=1,
    )
    round_one = SeasonScheduleRound(
        id=uuid.uuid4(),
        schedule_id=schedule.id,
        round_number=1,
        label="Week 1",
        round_start_date=date(2026, 6, 6),
    )
    match = SeasonMatch(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        round_id=round_one.id,
        status=SeasonMatchStatus.COMPLETED,
        is_bye=False,
        player_one_participant_id=member_row.id,
        player_two_participant_id=commissioner_row.id,
        player_one_user_id=member.id,
        player_two_user_id=commissioner.id,
    )
    match_result = SeasonMatchResult(
        id=uuid.uuid4(),
        season_id=season.id,
        schedule_id=schedule.id,
        match_id=match.id,
        status=SeasonMatchResultStatus.CONFIRMED,
        attempt_number=1,
        winner_user_id=member.id,
        player_one_game_wins=2,
        player_two_game_wins=0,
    )
    db = FakeSeasonSession(
        execute_results=[
            [season],
            [schedule],
            [set_record],
            [commissioner_row, member_row],
            [],
            [],
            [uuid.uuid4()],  # A basic land in the season's set, so no fallback set.
            [],  # No saved rules.
            [(commissioner_row, commissioner), (member_row, member)],
            [round_one],
            [match],
            [match_result],
            [],
        ]
    )
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 15, 12, 0, tzinfo=UTC),
    )

    result = asyncio.run(
        season_services.get_commissioner_dashboard(
            db,
            actor_permissions=("season_overview.write",),
            actor_user_id=commissioner.id,
        )
    )

    assert [(row.user.username, row.match_record) for row in result.members] == [
        ("embermage", "1-0"),
    ]


@pytest.mark.parametrize("actor_is_admin", [False, True], ids=["commissioner", "admin"])
def test_commissioner_dashboard_leaves_a_valid_draft_schedule_unpublished(
    monkeypatch: pytest.MonkeyPatch,
    actor_is_admin: bool,
) -> None:
    # Loading the dashboard is a read: it never publishes a draft or cancels invites (#586).
    commissioner = _user(username="commish")
    member = _user(username="embermage", display_name="Ember Mage")
    set_record = _set_record()
    season = _season(
        set_record.id,
        commissioner.id,
        name="Current Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 6, 1),
        season_end_date=date(2026, 8, 31),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    member_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=member.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite_acceptance",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    draft_schedule = SeasonSchedule(
        id=uuid.uuid4(),
        season_id=season.id,
        kind=SeasonScheduleKind.REGULAR_SEASON,
        status=SeasonScheduleStatus.DRAFT,
        version=1,
    )
    pending_invite = SeasonInvite(
        id=uuid.uuid4(),
        season_id=season.id,
        invitee_user_id=uuid.uuid4(),
        invited_by_user_id=commissioner.id,
        token_hash="sha256:pending",
        status=SeasonInviteStatus.PENDING,
        expires_at=datetime(2026, 6, 20, 12, 0, tzinfo=UTC),
        sent_at=datetime(2026, 6, 14, 12, 0, tzinfo=UTC),
    )

    class DashboardSession(FakeSeasonSession):
        async def execute(self, statement: object) -> FakeExecuteResult:
            self.executed_statements.append(statement)
            statement_text = str(statement)
            # First: the largest pack total and the pool counts read pool rows and seasons too.
            if statement_text.startswith(LARGEST_PACK_TOTAL_SQL):
                return FakeExecuteResult([0])
            if "FROM season_card_pool_entries" in statement_text:
                return FakeExecuteResult([(commissioner.id, 52), (member.id, 48)])
            if "FROM seasons" in statement_text:
                return FakeExecuteResult([season])
            if "FROM scryfall_sets" in statement_text:
                return FakeExecuteResult([set_record])
            if "FROM season_participants JOIN users" in statement_text:
                return FakeExecuteResult(
                    [(commissioner_participant, commissioner), (member_participant, member)]
                )
            if "FROM season_participants" in statement_text:
                return FakeExecuteResult([commissioner_participant, member_participant])
            # Only the draft exists, so the published-schedule read finds nothing.
            return FakeExecuteResult([])

    db = DashboardSession(execute_results=[])
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 6, 15, 12, 0, tzinfo=UTC),
    )
    publish_calls: list[dict[str, object]] = []

    async def fake_publish_schedule(*args: object, **kwargs: object) -> object:
        # Does what publishing does: the draft goes live and pending invites are cancelled.
        publish_calls.append(kwargs)
        draft_schedule.status = SeasonScheduleStatus.PUBLISHED
        pending_invite.status = SeasonInviteStatus.CANCELED

        class Result:
            schedule = draft_schedule

        return Result()

    monkeypatch.setattr(schedule_services, "publish_schedule", fake_publish_schedule)

    result = asyncio.run(
        season_services.get_commissioner_dashboard(
            db,
            actor_permissions=("season_overview.write",),
            actor_is_admin=actor_is_admin,
            actor_user_id=uuid.uuid4() if actor_is_admin else commissioner.id,
        )
    )

    assert publish_calls == []
    assert draft_schedule.status is SeasonScheduleStatus.DRAFT
    assert pending_invite.status is SeasonInviteStatus.PENDING
    assert (db.added, db.commit_count, db.rollback_count) == ([], 0, 0)
    assert result.focus == "current"
    assert result.current_week_label == "Schedule pending"
    assert [member.match_record for member in result.members] == ["0-0", "0-0"]

def test_commissioner_focus_selects_season_for_admin_without_commissioner_participation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    admin = _user(username="psl_admin")
    commissioner = _user(username="commish")
    set_record = _set_record()
    current_season = _season(
        set_record.id,
        commissioner.id,
        name="Current Season",
        status=SeasonStatus.SCHEDULED,
        season_start_date=date(2026, 5, 1),
        season_end_date=date(2026, 6, 30),
    )
    commissioner_participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=current_season.id,
        user_id=commissioner.id,
        role=SeasonParticipantRole.COMMISSIONER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="commissioner_action",
        joined_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    db = FakeSeasonSession(
        execute_results=[
            [current_season],
            [set_record],
            [],
            [],
            [],
        ]
    )
    monkeypatch.setattr(
        season_shared,
        "utc_now",
        lambda: datetime(2026, 5, 31, 12, 0, tzinfo=UTC),
    )

    result = asyncio.run(
        season_services.get_commissioner_season_focus(
            db,
            actor_user_id=admin.id,
            actor_is_admin=True,
        )
    )

    assert commissioner_participant.role is SeasonParticipantRole.COMMISSIONER
    assert result.focus == "current"
    assert result.detail is not None
    assert result.detail.season is current_season
    assert result.detail.current_user_role is None

