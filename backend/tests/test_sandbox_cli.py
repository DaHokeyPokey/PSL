from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from types import TracebackType

import pytest

from app.cli import sandbox as sandbox_cli
from app.core.config import Settings
from app.modules.audit.models import AuditLog
from app.modules.sandbox import services as sandbox_services
from tests.support.sandbox_fakes import FakeClockDb

DAY = 24 * 60 * 60
# A day step's length depends on the date (23 or 25 hours across a clock change): pin real time.
FIXED_REAL_NOW = datetime(2026, 11, 24, 15, 30, tzinfo=UTC)


@pytest.fixture
def fixed_real_now(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sandbox_services, "real_utc_now", lambda: FIXED_REAL_NOW)


class FakeSessionmaker:
    def __init__(self, db: FakeClockDb) -> None:
        self.db = db

    def __call__(self) -> FakeSessionmaker:
        return self

    async def __aenter__(self) -> FakeClockDb:
        return self.db

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        return None


def _no_database() -> FakeSessionmaker:
    raise AssertionError("unexpected database access")


def _use_sandbox(monkeypatch: pytest.MonkeyPatch, clock_db: FakeClockDb) -> None:
    monkeypatch.setattr(
        sandbox_cli,
        "get_settings",
        lambda: Settings(environment="local", sandbox_enabled=True),
    )
    monkeypatch.setattr(sandbox_cli, "get_sessionmaker", lambda: FakeSessionmaker(clock_db))


@pytest.mark.parametrize(
    "settings",
    [
        Settings(environment="local", sandbox_enabled=False),
        Settings.model_construct(environment="production", sandbox_enabled=True),
    ],
    ids=["flag-off", "production"],
)
def test_clock_cli_refuses_to_run_without_the_flag_or_outside_local_environments(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    settings: Settings,
) -> None:
    monkeypatch.setattr(sandbox_cli, "get_settings", lambda: settings)
    monkeypatch.setattr(sandbox_cli, "get_sessionmaker", _no_database)

    exit_code = sandbox_cli.main(["clock", "--advance-days", "7"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "PSL_SANDBOX_ENABLED" in captured.err
    assert "local, development, or test" in captured.err
    assert captured.out == ""


def test_clock_cli_shows_the_clock_without_moving_it(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    clock_db = FakeClockDb(offset_seconds=2 * DAY)
    _use_sandbox(monkeypatch, clock_db)

    exit_code = sandbox_cli.main(["clock"])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert f"Offset: {2 * DAY} seconds" in captured.out
    assert "Sandbox now:" in captured.out
    assert "Real now:" in captured.out
    assert "Business today:" in captured.out
    assert clock_db.offset_seconds == 2 * DAY
    assert clock_db.added == []


@pytest.mark.usefixtures("fixed_real_now")
@pytest.mark.parametrize(
    ("arguments", "expected_offset_seconds"),
    [
        (["--advance-days", "7"], 9 * DAY),
        (["--advance-days", "-3"], -DAY),
        (["--reset"], 0),
    ],
)
def test_clock_cli_moves_the_clock_and_audits_the_change(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    arguments: list[str],
    expected_offset_seconds: int,
) -> None:
    clock_db = FakeClockDb(offset_seconds=2 * DAY)
    _use_sandbox(monkeypatch, clock_db)

    exit_code = sandbox_cli.main(["clock", *arguments])

    captured = capsys.readouterr()
    assert exit_code == 0
    assert f"Offset: {expected_offset_seconds} seconds" in captured.out
    assert clock_db.offset_seconds == expected_offset_seconds
    [audit_log] = [value for value in clock_db.added if isinstance(value, AuditLog)]
    assert audit_log.action == "admin.sandbox_clock_set"
    assert audit_log.actor_user_id is None
    # Same serialized setter as the API: the move takes the clock lock first and commits once.
    assert clock_db.events[0].startswith("execute SELECT pg_advisory_xact_lock(")
    assert clock_db.events.count("commit") == 1


def test_clock_cli_moves_to_a_date(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    target = date.today() + timedelta(days=30)
    _use_sandbox(monkeypatch, FakeClockDb())

    exit_code = sandbox_cli.main(["clock", "--date", target.isoformat()])

    assert exit_code == 0
    assert f"Business today: {target.isoformat()}" in capsys.readouterr().out


def test_clock_cli_rejects_jumps_beyond_ten_years(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    clock_db = FakeClockDb()
    _use_sandbox(monkeypatch, clock_db)

    exit_code = sandbox_cli.main(["clock", "--advance-days", "4000"])

    captured = capsys.readouterr()
    assert exit_code == 1
    assert "10 years" in captured.err
    assert captured.out == ""
    assert clock_db.offset_seconds is None


def test_clock_cli_accepts_only_one_move(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sandbox_cli, "get_sessionmaker", _no_database)

    with pytest.raises(SystemExit) as exc_info:
        sandbox_cli.main(["clock", "--advance-days", "7", "--reset"])

    assert exc_info.value.code == 2
