from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

import pytest
from fastapi.testclient import TestClient

from app import main as app_main
from app.core.clock import clock_offset, real_utc_now
from app.core.config import Settings
from app.core.security import utc_now
from app.jobs import result_auto_confirm as result_auto_confirm_job
from app.modules.seasons import results as result_services
from tests.support.db_fakes import FakeExecuteResult


def test_one_failing_entry_skips_only_that_entry_and_the_pass_goes_on(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # #547: an error other than a refusal (a database error, say) used to end the pass, so the
    # same entry failed first on every pass and every entry after it waited forever.
    first, second = sorted((uuid.uuid4(), uuid.uuid4()))
    season_id = uuid.uuid4()
    entered_at = datetime(2099, 6, 2, 12, 0, tzinfo=UTC)
    due_rows = [(season_id, match_id, entered_at, date(2099, 6, 1)) for match_id in (first, second)]
    tried: list[uuid.UUID] = []

    async def auto_confirm_entry(db: Any, *, match_id: uuid.UUID, **kwargs: Any) -> bool:
        del db, kwargs
        tried.append(match_id)
        if match_id == first:
            raise RuntimeError("deadlock detected at a secret host")
        return True

    class FakeSession:
        rollback_count = 0

        def add(self, value: object) -> None:
            raise AssertionError(value)

        async def execute(self, statement: Any) -> FakeExecuteResult:
            del statement
            return FakeExecuteResult(list(due_rows))

        async def flush(self) -> None:
            return None

        async def commit(self) -> None:
            return None

        async def rollback(self) -> None:
            self.rollback_count += 1

    monkeypatch.setattr(result_services, "_auto_confirm_entry", auto_confirm_entry)
    db = FakeSession()

    with caplog.at_level("INFO", logger=result_services.__name__):
        confirmed = asyncio.run(
            result_services.auto_confirm_due_results(db, now=datetime(2099, 7, 1, tzinfo=UTC))
        )

    assert confirmed == 1
    assert tried == [first, second]
    # The failed entry's transaction is rolled back before the next entry starts.
    assert db.rollback_count == 1
    assert f"Auto-confirm failed for match {first}: RuntimeError" in caplog.text
    # Like the pass's own failure, only the error's type is logged, never its message.
    assert "secret host" not in caplog.text


def test_an_entry_in_its_weeks_last_minutes_confirms_48_hours_later_not_at_the_weeks_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # #582: an entry two minutes before its week ended confirmed itself two minutes later.
    week_ends = datetime(2099, 6, 8, 4, 0, tzinfo=UTC)  # midnight New York, a week after Jun 1
    entered_at = week_ends - timedelta(minutes=2)
    row = (uuid.uuid4(), uuid.uuid4(), entered_at, date(2099, 6, 1))
    confirmed_at: list[datetime] = []

    async def auto_confirm_entry(db: Any, *, timestamp: datetime, **kwargs: Any) -> bool:
        del db, kwargs
        confirmed_at.append(timestamp)
        return True

    class FakeSession:
        def add(self, value: object) -> None:
            raise AssertionError(value)

        async def execute(self, statement: Any) -> FakeExecuteResult:
            del statement
            return FakeExecuteResult([row])

        async def flush(self) -> None:
            return None

        async def commit(self) -> None:
            return None

        async def rollback(self) -> None:
            return None

    monkeypatch.setattr(result_services, "_auto_confirm_entry", auto_confirm_entry)
    deadline = entered_at + timedelta(hours=48)

    for now in (week_ends, deadline - timedelta(seconds=1), deadline):
        asyncio.run(result_services.auto_confirm_due_results(FakeSession(), now=now))

    assert confirmed_at == [deadline]


def test_the_auto_confirm_loop_runs_a_pass_every_few_minutes_and_outlives_a_failed_pass(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    events: list[str] = []

    async def fake_pass() -> int:
        events.append("pass")
        if events.count("pass") == 1:
            raise RuntimeError("database unavailable at a secret host")
        return 0

    async def fake_sleep(delay: float) -> None:
        events.append(f"sleep {delay:g}")
        if events.count("pass") == 2:
            raise asyncio.CancelledError

    monkeypatch.setattr(result_auto_confirm_job, "run_result_auto_confirm_pass", fake_pass)

    with caplog.at_level("WARNING"), pytest.raises(asyncio.CancelledError):
        asyncio.run(result_auto_confirm_job.run_result_auto_confirm_loop(sleep=fake_sleep))

    assert events == ["pass", "sleep 300", "pass", "sleep 300"]
    assert "Result auto-confirm pass failed: RuntimeError" in caplog.text
    assert "secret host" not in caplog.text


@pytest.mark.parametrize("sandbox_enabled", [False, True])
def test_a_pass_runs_on_the_sandbox_clock_only_when_the_sandbox_is_on(
    monkeypatch: pytest.MonkeyPatch,
    sandbox_enabled: bool,
) -> None:
    seen: list[datetime] = []

    async def fake_load_clock_offset() -> timedelta:
        return timedelta(days=8)

    async def fake_auto_confirm(db: Any, *, now: datetime | None = None) -> int:
        del db, now
        seen.append(utc_now())
        return 1

    class FakeSession:
        async def __aenter__(self) -> FakeSession:
            return self

        async def __aexit__(self, *_exc: object) -> None:
            return None

    monkeypatch.setattr(
        result_auto_confirm_job, "sandbox_is_enabled", lambda _settings: sandbox_enabled
    )
    monkeypatch.setattr(result_auto_confirm_job, "load_clock_offset", fake_load_clock_offset)
    monkeypatch.setattr(result_auto_confirm_job, "auto_confirm_due_results", fake_auto_confirm)
    monkeypatch.setattr(result_auto_confirm_job, "get_sessionmaker", lambda: FakeSession)

    assert asyncio.run(result_auto_confirm_job.run_result_auto_confirm_pass()) == 1

    expected_offset = timedelta(days=8) if sandbox_enabled else timedelta(0)
    assert abs(seen[0] - (real_utc_now() + expected_offset)) < timedelta(minutes=1)
    # The offset applies to the pass only.
    assert clock_offset.get() == timedelta(0)


@pytest.mark.parametrize("sync_mode", ["manual", "worker"])
def test_the_app_always_runs_one_result_auto_confirm_loop(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    sync_mode: Literal["manual", "worker"],
) -> None:
    events: list[str] = []

    async def fake_loop() -> None:
        events.append("started")
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            events.append("cancelled")
            raise

    async def idle_sync_loop() -> None:
        await asyncio.Event().wait()

    monkeypatch.setattr(app_main, "get_settings", lambda: Settings(scryfall_sync_mode=sync_mode))
    monkeypatch.setattr(app_main, "run_scryfall_sync_loop", idle_sync_loop)
    monkeypatch.setattr(app_main, "run_result_auto_confirm_loop", fake_loop)

    with TestClient(app_main.create_app(frontend_dist=tmp_path / "missing")) as client:
        assert client.get("/healthz").status_code == 200

    assert events == ["started", "cancelled"]
