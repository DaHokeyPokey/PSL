from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import main as app_main
from app.core.config import Settings
from app.db.session import get_db_session
from app.modules.audit.models import AuditLog
from app.modules.auth.dependencies import require_verified_user
from app.modules.auth.models import UserSession
from app.modules.auth.services import AuthenticatedSessionContext
from app.modules.sandbox import seasons as sandbox_seasons
from app.modules.sandbox import services as sandbox_services
from app.modules.seasons.models import (
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonStatus,
)
from app.modules.users.models import User, UserStatus
from tests.support.sandbox_fakes import FakeClockDb
from tests.support.season_api_fixtures import FakeSeasonSession, _season, _set_record

SANDBOX_STATUS_PATH = "/api/v1/sandbox/status"
SANDBOX_CLOCK_PATH = "/api/v1/sandbox/clock"
DAY = 24 * 60 * 60
NEW_YORK = ZoneInfo("America/New_York")
# A day step's length depends on the date (23 or 25 hours across a clock change): pin real time.
FIXED_REAL_NOW = datetime(2026, 11, 24, 15, 30, tzinfo=UTC)
# Relative to the pinned clock, so the expected offsets don't grow as real time passes.
TARGET_DATE = FIXED_REAL_NOW.date() + timedelta(days=30)
TARGET_NOW = FIXED_REAL_NOW + timedelta(days=30)


@pytest.fixture
def fixed_real_now(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sandbox_services, "real_utc_now", lambda: FIXED_REAL_NOW)


@pytest.fixture(autouse=True)
def clock_db(monkeypatch: pytest.MonkeyPatch) -> FakeClockDb:
    # The middleware reads this fake instead of the configured database.
    db = FakeClockDb()

    async def load_clock_offset() -> timedelta:
        return await sandbox_services.read_clock_offset(db)

    monkeypatch.setattr(sandbox_services, "load_clock_offset", load_clock_offset)
    return db


def _build_app(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    settings: Settings,
) -> FastAPI:
    monkeypatch.setattr(app_main, "get_settings", lambda: settings)
    return app_main.create_app(frontend_dist=tmp_path / "missing")


def _sandbox_app(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> FastAPI:
    return _build_app(monkeypatch, tmp_path, Settings(environment="test", sandbox_enabled=True))


def _verified_context() -> AuthenticatedSessionContext:
    user = User(
        id=uuid.uuid4(),
        email="player@example.com",
        username="player",
        display_name="Player",
        password_hash="$argon2id$hash",
        status=UserStatus.ACTIVE,
        email_verified_at=datetime(2026, 5, 25, 12, 0, tzinfo=UTC),
    )
    session = UserSession(
        id=uuid.uuid4(),
        user_id=user.id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 8, 12, 0, tzinfo=UTC),
    )
    return AuthenticatedSessionContext(user=user, global_roles=(), session=session)


def _assert_clock(clock: dict[str, object], *, offset_seconds: int) -> None:
    now = datetime.fromisoformat(str(clock["now"]))
    real_now = datetime.fromisoformat(str(clock["real_now"]))
    assert clock["offset_seconds"] == offset_seconds
    assert now - real_now == timedelta(seconds=offset_seconds)
    assert clock["business_today"] == now.astimezone(NEW_YORK).date().isoformat()


def test_sandbox_status_is_not_found_when_sandbox_is_off(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    clock_db: FakeClockDb,
) -> None:
    sandbox_app = _build_app(
        monkeypatch, tmp_path, Settings(environment="test", sandbox_enabled=False)
    )
    sandbox_app.dependency_overrides[require_verified_user] = _verified_context

    response = TestClient(sandbox_app).get(SANDBOX_STATUS_PATH)

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"
    # No clock middleware either: the stored offset is never read.
    assert clock_db.executed == []


def test_sandbox_status_stays_off_outside_local_environments_even_if_validation_is_bypassed(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    clock_db: FakeClockDb,
) -> None:
    # Everything else passes the production start-up checks (#904), so only the switch is wrong.
    unvalidated = Settings.model_construct(
        environment="production",
        sandbox_enabled=True,
        frontend_base_url="https://psl.example.test",
        auth_rate_limit_key="test-" + "rate-limit-key",
        email_provider="resend",
        resend_api_key="test-" + "resend-api-key",
        email_from="noreply@psl.example.test",
    )
    monkeypatch.setenv("FORWARDED_ALLOW_IPS", "172.18.0.1")
    sandbox_app = _build_app(monkeypatch, tmp_path, unvalidated)
    sandbox_app.dependency_overrides[require_verified_user] = _verified_context

    response = TestClient(sandbox_app).get(SANDBOX_STATUS_PATH)

    assert response.status_code == 404
    assert clock_db.executed == []


def test_sandbox_status_requires_authentication_when_sandbox_is_on(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    sandbox_app = _sandbox_app(monkeypatch, tmp_path)
    sandbox_app.dependency_overrides[get_db_session] = lambda: object()

    response = TestClient(sandbox_app).get(SANDBOX_STATUS_PATH)

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthenticated"


def test_sandbox_status_returns_current_user_and_sandbox_clock(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    clock_db: FakeClockDb,
) -> None:
    clock_db.offset_seconds = 3 * DAY
    context = _verified_context()
    sandbox_app = _sandbox_app(monkeypatch, tmp_path)
    sandbox_app.dependency_overrides[require_verified_user] = lambda: context
    sandbox_app.dependency_overrides[get_db_session] = lambda: FakeSeasonSession([])

    response = TestClient(sandbox_app).get(SANDBOX_STATUS_PATH)

    assert response.status_code == 200
    body = response.json()
    _assert_clock(body.pop("clock"), offset_seconds=3 * DAY)
    assert body == {
        "enabled": True,
        "current_user_id": str(context.user.id),
        "seasons": [],
        "users": [],
    }


def test_setting_the_clock_requires_authentication(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    clock_db: FakeClockDb,
) -> None:
    sandbox_app = _sandbox_app(monkeypatch, tmp_path)
    sandbox_app.dependency_overrides[get_db_session] = lambda: clock_db

    response = TestClient(sandbox_app).put(SANDBOX_CLOCK_PATH, json={"advance_days": 7})

    assert response.status_code == 401
    assert clock_db.offset_seconds is None


@pytest.mark.usefixtures("fixed_real_now")
def test_setting_the_clock_moves_it_and_returns_the_new_time(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    clock_db: FakeClockDb,
) -> None:
    clock_db.offset_seconds = DAY
    context = _verified_context()
    sandbox_app = _sandbox_app(monkeypatch, tmp_path)
    sandbox_app.dependency_overrides[require_verified_user] = lambda: context
    sandbox_app.dependency_overrides[get_db_session] = lambda: clock_db

    response = TestClient(sandbox_app).put(
        SANDBOX_CLOCK_PATH,
        json={"advance_days": 7},
        headers={"X-Request-ID": "req-sandbox-clock"},
    )

    assert response.status_code == 200
    _assert_clock(response.json(), offset_seconds=8 * DAY)
    assert clock_db.offset_seconds == 8 * DAY
    [audit_log] = [value for value in clock_db.added if isinstance(value, AuditLog)]
    assert audit_log.action == "admin.sandbox_clock_set"
    assert audit_log.actor_user_id == context.user.id
    assert audit_log.request_id == "req-sandbox-clock"
    assert audit_log.metadata_json == {"old_offset_seconds": DAY, "new_offset_seconds": 8 * DAY}
    assert clock_db.commit_count == 1


@pytest.mark.usefixtures("fixed_real_now")
@pytest.mark.parametrize(
    ("payload", "expected_offset_seconds"),
    [
        ({"reset": True}, 0),
        ({"advance_days": -3}, -DAY),
        ({"target_date": TARGET_DATE.isoformat()}, None),
        ({"target_now": TARGET_NOW.isoformat()}, None),
    ],
)
def test_setting_the_clock_accepts_each_mode(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    clock_db: FakeClockDb,
    payload: dict[str, object],
    expected_offset_seconds: int | None,
) -> None:
    clock_db.offset_seconds = 2 * DAY
    sandbox_app = _sandbox_app(monkeypatch, tmp_path)
    sandbox_app.dependency_overrides[require_verified_user] = _verified_context
    sandbox_app.dependency_overrides[get_db_session] = lambda: clock_db

    response = TestClient(sandbox_app).put(SANDBOX_CLOCK_PATH, json=payload)

    assert response.status_code == 200
    body = response.json()
    if expected_offset_seconds is not None:
        assert body["offset_seconds"] == expected_offset_seconds
    if "target_date" in payload:
        assert body["business_today"] == TARGET_DATE.isoformat()
    if "target_now" in payload:
        assert abs(datetime.fromisoformat(body["now"]) - TARGET_NOW) < timedelta(seconds=1)
    assert clock_db.offset_seconds == body["offset_seconds"]


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"reset": True, "advance_days": 1},
        {"advance_days": 1, "target_date": "2027-01-16"},
        {"target_date": "2027-01-16", "target_now": "2027-01-16T12:00:00Z"},
        {"reset": False},
        {"advance_days": None},
        {"advance_days": "soon"},
        {"target_date": "not-a-date"},
        {"target_now": "2027-01-16T12:00:00"},
    ],
)
def test_setting_the_clock_requires_exactly_one_valid_choice(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    clock_db: FakeClockDb,
    payload: dict[str, object],
) -> None:
    sandbox_app = _sandbox_app(monkeypatch, tmp_path)
    sandbox_app.dependency_overrides[require_verified_user] = _verified_context
    sandbox_app.dependency_overrides[get_db_session] = lambda: clock_db

    response = TestClient(sandbox_app).put(SANDBOX_CLOCK_PATH, json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"
    assert clock_db.offset_seconds is None
    assert clock_db.commit_count == 0


@pytest.mark.usefixtures("fixed_real_now")
@pytest.mark.parametrize(
    "payload",
    [
        {"advance_days": 3654},
        {"advance_days": -3654},
        {"advance_days": 10**12},
        {"target_date": (TARGET_DATE + timedelta(days=3700)).isoformat()},
        {"target_now": (TARGET_NOW - timedelta(days=3700)).isoformat()},
    ],
)
def test_setting_the_clock_rejects_offsets_beyond_ten_years(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    clock_db: FakeClockDb,
    payload: dict[str, object],
) -> None:
    sandbox_app = _sandbox_app(monkeypatch, tmp_path)
    sandbox_app.dependency_overrides[require_verified_user] = _verified_context
    sandbox_app.dependency_overrides[get_db_session] = lambda: clock_db

    response = TestClient(sandbox_app).put(SANDBOX_CLOCK_PATH, json=payload)

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "sandbox_clock_out_of_range"
    assert clock_db.offset_seconds is None
    assert clock_db.commit_count == 0


def test_season_detail_follows_the_sandbox_clock_past_the_season_end_and_back(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    clock_db: FakeClockDb,
) -> None:
    context = _verified_context()
    set_record = _set_record()
    today = datetime.now(NEW_YORK).date()
    season = _season(
        set_record.id,
        context.user.id,
        status=SeasonStatus.ACTIVE,
        season_start_date=today - timedelta(days=7),
        season_end_date=today + timedelta(days=7),
        playoff_start_date=today + timedelta(days=21),
        playoff_end_date=today + timedelta(days=28),
    )
    participant = SeasonParticipant(
        id=uuid.uuid4(),
        season_id=season.id,
        user_id=context.user.id,
        role=SeasonParticipantRole.MEMBER,
        status=SeasonParticipantStatus.ACTIVE,
        joined_via="invite_acceptance",
    )
    sandbox_app = _sandbox_app(monkeypatch, tmp_path)
    sandbox_app.dependency_overrides[require_verified_user] = lambda: context
    client = TestClient(sandbox_app)

    def season_phase() -> str:
        season_db = FakeSeasonSession([[season], [participant], [set_record]])
        sandbox_app.dependency_overrides[get_db_session] = lambda: season_db
        response = client.get(f"/api/v1/seasons/{season.id}")
        assert response.status_code == 200
        return str(response.json()["season"]["lifecycle_phase"])

    def set_clock(payload: dict[str, object]) -> None:
        sandbox_app.dependency_overrides[get_db_session] = lambda: clock_db
        assert client.put(SANDBOX_CLOCK_PATH, json=payload).status_code == 200

    assert season_phase() == "regular_season"
    set_clock({"advance_days": 10})
    assert season_phase() == "pre_playoffs"
    set_clock({"reset": True})
    assert season_phase() == "regular_season"


def test_sandbox_status_season_summaries_follow_the_sandbox_clock(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    clock_db: FakeClockDb,
) -> None:
    context = _verified_context()
    today = datetime.now(NEW_YORK).date()
    season = _season(
        uuid.uuid4(),
        context.user.id,
        status=SeasonStatus.ACTIVE,
        season_start_date=today - timedelta(days=3),
        season_end_date=today + timedelta(days=60),
        playoff_start_date=today + timedelta(days=70),
        playoff_end_date=today + timedelta(days=77),
    )
    sandbox_app = _sandbox_app(monkeypatch, tmp_path)
    sandbox_app.dependency_overrides[require_verified_user] = lambda: context
    sandbox_app.dependency_overrides[get_db_session] = lambda: FakeSeasonSession([[season]])
    client = TestClient(sandbox_app)

    def current_week() -> object:
        response = client.get(SANDBOX_STATUS_PATH)
        assert response.status_code == 200
        return response.json()["seasons"][0]["current_week"]

    assert current_week() == 1
    clock_db.offset_seconds = 7 * DAY
    assert current_week() == 2


def test_sandbox_status_includes_season_summaries(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    context = _verified_context()
    season = _season(uuid.uuid4(), context.user.id, status=SeasonStatus.ACTIVE)
    monkeypatch.setattr(
        sandbox_seasons, "utc_now", lambda: datetime(2026, 7, 15, 16, 0, tzinfo=UTC)
    )
    sandbox_app = _build_app(
        monkeypatch, tmp_path, Settings(environment="test", sandbox_enabled=True)
    )
    sandbox_app.dependency_overrides[require_verified_user] = lambda: context
    # Only the season query returns rows: no participants, schedules or results yet.
    sandbox_app.dependency_overrides[get_db_session] = lambda: FakeSeasonSession([[season]])

    response = TestClient(sandbox_app).get(SANDBOX_STATUS_PATH)

    assert response.status_code == 200
    assert response.json()["seasons"] == [
        {
            "id": str(season.id),
            "name": "Season One",
            "status": "active",
            "phase": "regular_season",
            "current_week": 7,
            "active_participant_count": 0,
            "open_regular_match_count": 0,
            "ready_playoff_match_count": 0,
            "season_start_date": "2026-06-01",
            "season_end_date": "2026-08-31",
            "playoff_start_date": "2026-09-07",
            "playoff_end_date": "2026-09-14",
            "playoff_slots": 4,
            "jump_targets": [
                {"key": "next_week", "label": "Next week", "target_date": "2026-07-20"},
                {
                    "key": "last_regular_day",
                    "label": "Last regular-season day",
                    "target_date": "2026-08-31",
                },
                {
                    "key": "regular_season_over",
                    "label": "Regular season over",
                    "target_date": "2026-09-01",
                },
                {"key": "playoffs_start", "label": "Playoffs start", "target_date": "2026-09-07"},
                {"key": "playoffs_over", "label": "Playoffs over", "target_date": "2026-09-15"},
            ],
        }
    ]
