from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Literal

import pytest
from fastapi.testclient import TestClient

from app import main as app_main
from app.core.clock import clock_offset, real_utc_now
from app.core.config import Settings
from app.core.security import utc_now
from app.jobs import result_auto_confirm as result_auto_confirm_job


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
