from __future__ import annotations

from dataclasses import replace
from typing import Any

import pytest

from scripts import multiworker_rate_limit as harness

_LOOPBACK_DATABASE_URL = (
    "postgresql+asyncpg://psl_ci:psl_ci_password@127.0.0.1:55432/psl_integration"
)


def _config(**overrides: object) -> harness.HarnessConfig:
    values: dict[str, object] = {
        "host": "127.0.0.1",
        "port": 8765,
        "workers": 4,
        "max_attempts": 5,
        "window_seconds": 60.0,
        "environment": "test",
        "database_url": _LOOPBACK_DATABASE_URL,
        "database_schema": "psl_integration",
        "auth_rate_limit_key": "test-only-multiworker-rate-limit-key",
    }
    values.update(overrides)
    return harness.HarnessConfig(**values)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"host": "psl.example.com"}, "loopback HTTP target"),
        ({"host": "10.0.0.5"}, "loopback HTTP target"),
        ({"host": "0.0.0.0"}, "loopback HTTP target"),
        (
            {"database_url": "postgresql+asyncpg://user:password@192.168.1.10:35432/dev_db"},
            "loopback PostgreSQL host",
        ),
        (
            {"database_url": "postgresql+asyncpg://user:password@127.0.0.1:5432/dev_db"},
            "throwaway PostgreSQL database named psl_ci or psl_integration",
        ),
        (
            {"database_url": "postgresql+asyncpg://user:password@127.0.0.1:5432/psl"},
            "throwaway PostgreSQL database named psl_ci or psl_integration",
        ),
        ({"database_url": "sqlite+aiosqlite:///local.db"}, "PostgreSQL"),
        ({"environment": "production"}, "PSL_ENVIRONMENT=test"),
        ({"database_schema": "psl"}, "PSL_DATABASE_SCHEMA"),
        ({"auth_rate_limit_key": ""}, "PSL_AUTH_RATE_LIMIT_KEY"),
        ({"workers": 1}, "at least 2 workers"),
    ],
)
def test_harness_refuses_unsafe_configuration_before_any_process_starts(
    overrides: dict[str, object],
    message: str,
) -> None:
    with pytest.raises(harness.UnsafeHarnessConfigurationError, match=message):
        harness.ensure_safe_configuration(_config(**overrides))


@pytest.mark.parametrize(
    "overrides",
    [
        {},
        {"host": "localhost"},
        {"host": "::1"},
        {"database_url": "postgresql+asyncpg://psl_ci:pw@localhost:5432/psl_integration"},
        {"database_url": "postgresql+asyncpg://psl_ci:pw@[::1]:5432/psl_ci"},
        {"database_schema": "psl_ci"},
    ],
)
def test_harness_accepts_loopback_throwaway_configuration(overrides: dict[str, object]) -> None:
    harness.ensure_safe_configuration(_config(**overrides))


def test_config_from_env_defaults_to_four_workers_and_generates_a_test_only_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("PSL_ENVIRONMENT", "test")
    monkeypatch.setenv("PSL_DATABASE_URL", _LOOPBACK_DATABASE_URL)
    monkeypatch.setenv("PSL_DATABASE_SCHEMA", "psl_integration")
    monkeypatch.setenv("PSL_AUTH_RATE_LIMIT_KEY", "inherited-key-that-must-not-be-reused")
    monkeypatch.delenv("PSL_MULTIWORKER_WORKERS", raising=False)

    first = harness.HarnessConfig.from_env()
    second = harness.HarnessConfig.from_env()

    assert first.workers == 4
    assert first.host == "127.0.0.1"
    assert first.environment == "test"
    assert first.database_schema == "psl_integration"
    assert len(first.auth_rate_limit_key) >= 32
    assert first.auth_rate_limit_key != "inherited-key-that-must-not-be-reused"
    assert first.auth_rate_limit_key != second.auth_rate_limit_key
    harness.ensure_safe_configuration(first)


def test_config_from_env_honours_worker_override(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PSL_ENVIRONMENT", "test")
    monkeypatch.setenv("PSL_DATABASE_URL", _LOOPBACK_DATABASE_URL)
    monkeypatch.setenv("PSL_DATABASE_SCHEMA", "psl_integration")
    monkeypatch.setenv("PSL_MULTIWORKER_WORKERS", "2")

    assert harness.HarnessConfig.from_env().workers == 2


def test_worker_environment_is_allowlisted_and_uses_the_dedicated_role() -> None:
    config = _config()
    parent_env = {
        "PATH": "/usr/bin",
        "HOME": "/home/runner",
        "PSL_AUTH_RATE_LIMIT_KEY": "inherited-production-looking-key",
        "PSL_RESEND_API_KEY": "re_sentinel_secret",
        "PSL_BOOTSTRAP_ADMIN_PASSWORD": "bootstrap-sentinel",
        "PSL_AUDIT_CORRELATION_KEY": "audit-sentinel",
        "PSL_DATABASE_URL": "postgresql+asyncpg://prod:prod@127.0.0.1:5432/prod",
        "AWS_SECRET_ACCESS_KEY": "aws-sentinel",
        "GITHUB_TOKEN": "gh-sentinel",
    }
    worker_url = "postgresql+asyncpg://psl_mw_abc:role-secret@127.0.0.1:55432/psl_integration"

    env = harness.build_worker_environment(
        config, worker_database_url=worker_url, parent_env=parent_env
    )

    assert env["PATH"] == "/usr/bin"
    assert env["HOME"] == "/home/runner"
    assert env["PSL_ENVIRONMENT"] == "test"
    assert env["PSL_DATABASE_URL"] == worker_url
    assert env["PSL_DATABASE_SCHEMA"] == "psl_integration"
    assert env["PSL_AUTH_RATE_LIMIT_KEY"] == config.auth_rate_limit_key
    assert env["PSL_AUTH_RATE_LIMIT_MAX_ATTEMPTS"] == "5"
    assert env["PSL_EMAIL_PROVIDER"] == "local"
    for leaked in (
        "PSL_RESEND_API_KEY",
        "PSL_BOOTSTRAP_ADMIN_PASSWORD",
        "PSL_AUDIT_CORRELATION_KEY",
        "AWS_SECRET_ACCESS_KEY",
        "GITHUB_TOKEN",
    ):
        assert leaked not in env
    assert not any("sentinel" in value for value in env.values())
    assert "inherited-production-looking-key" not in env.values()


_SYNTHETIC_LOG = "\n".join(
    [
        # Uvicorn's AccessFormatter renders %(status_code)s as "<code> <reason phrase>".
        "ACCESS pid=101 status=200 OK GET /healthz HTTP/1.1",
        "ACCESS pid=102 status=200 OK GET /healthz HTTP/1.1",
        "ACCESS pid=103 status=200 OK GET /healthz HTTP/1.1",
        "ACCESS pid=104 status=200 GET /healthz HTTP/1.1",
        "ACCESS pid=101 status=401 Unauthorized POST /api/v1/auth/login HTTP/1.1",
        "ACCESS pid=101 status=429 Too Many Requests POST /api/v1/auth/login HTTP/1.1",
        "ACCESS pid=101 status=429 POST /api/v1/auth/login HTTP/1.1",
        "ACCESS pid=103 status=202 Accepted POST /api/v1/auth/password-reset/request HTTP/1.1",
        "ACCESS pid=104 status=429 Too Many Requests POST "
        "/api/v1/auth/password-reset/request HTTP/1.1",
        "not an access line",
        "",
    ]
)


def test_worker_pids_are_attributed_per_request_path_not_health_checks() -> None:
    lines = harness.parse_access_log(_SYNTHETIC_LOG)

    assert len(lines) == 9
    assert harness.worker_pids_for_path(lines, harness.HEALTH_PATH) == {101, 102, 103, 104}
    assert harness.worker_pids_for_path(lines, harness.LOGIN_PATH) == {101}
    assert harness.worker_pids_for_path(lines, harness.PASSWORD_RESET_PATH) == {103, 104}
    assert lines[4].status == 401
    assert lines[4].method == "POST"


class _FakeConnection:
    def __init__(self, *, fail_on: str | None = None) -> None:
        self.statements: list[str] = []
        self.commits = 0
        self.fail_on = fail_on

    async def execute(self, statement: Any, parameters: Any = None) -> None:
        sql = " ".join(str(statement).split())
        self.statements.append(sql)
        if self.fail_on is not None and self.fail_on in sql:
            raise RuntimeError(f"injected failure on: {self.fail_on}")

    async def commit(self) -> None:
        self.commits += 1


async def _run_outage(connection: _FakeConnection, body_marker: list[str]) -> None:
    async with harness.storage_outage(connection, role_name="psl_mw_test"):
        body_marker.append("inside")


def test_storage_outage_restores_login_when_setup_fails_after_nologin_commits() -> None:
    import asyncio

    connection = _FakeConnection(fail_on="pg_terminate_backend")
    body_marker: list[str] = []

    with pytest.raises(RuntimeError, match="injected failure"):
        asyncio.run(_run_outage(connection, body_marker))

    assert body_marker == [], "scenario body must not run when the outage was not established"
    assert connection.statements[0] == 'ALTER ROLE "psl_mw_test" NOLOGIN'
    assert connection.statements[-1] == 'ALTER ROLE "psl_mw_test" LOGIN'
    assert connection.commits >= 2


def test_storage_outage_only_targets_the_dedicated_role() -> None:
    import asyncio

    connection = _FakeConnection()
    body_marker: list[str] = []

    asyncio.run(_run_outage(connection, body_marker))

    assert body_marker == ["inside"]
    terminate = [sql for sql in connection.statements if "pg_terminate_backend" in sql]
    assert len(terminate) == 1
    assert "usename = :role_name" in terminate[0]
    assert "pid <> pg_backend_pid()" in terminate[0]
    assert connection.statements[-1] == 'ALTER ROLE "psl_mw_test" LOGIN'


def test_find_sensitive_values_flags_raw_ips_and_secrets() -> None:
    secrets = ("test-only-multiworker-rate-limit-key", "probe-password")

    assert harness.find_sensitive_values("pid=12 status=401 POST /x", secrets=secrets) == []
    assert harness.find_sensitive_values("client 127.0.0.1 hit login", secrets=secrets) == [
        "ipv4 literal"
    ]
    assert harness.find_sensitive_values(
        "key=test-only-multiworker-rate-limit-key", secrets=secrets
    ) == ["secret value"]
    assert harness.find_sensitive_values("pw probe-password 10.0.0.9", secrets=secrets) == [
        "ipv4 literal",
        "secret value",
    ]


def test_percentile_uses_nearest_rank() -> None:
    samples = [float(value) for value in range(10, 110, 10)]

    assert harness.percentile(samples, 50) == 50.0
    assert harness.percentile(samples, 95) == 100.0
    assert harness.percentile(samples, 99) == 100.0
    assert harness.percentile([], 95) == 0.0


def test_classify_statuses_separates_reached_auth_from_throttled_and_unavailable() -> None:
    outcome = harness.classify_statuses(
        [401, 401, 429, 429, 429, 503, 500, 202],
        reached_statuses=frozenset({401, 202}),
    )

    assert outcome.reached_auth == 3
    assert outcome.throttled == 3
    assert outcome.unavailable == 1
    assert outcome.server_errors == 1
    assert outcome.status_counts == {202: 1, 401: 2, 429: 3, 500: 1, 503: 1}


def _phase(
    name: str,
    *,
    scope: str,
    path: str,
    total: int,
    reached: int,
    throttled: int,
    unavailable: int = 0,
    reached_status: int = 401,
    pids: tuple[int, ...] = (11, 12, 13),
    error_codes: dict[str, int] | None = None,
) -> harness.PhaseResult:
    status_counts: dict[int, int] = {}
    if reached:
        status_counts[reached_status] = reached
    if throttled:
        status_counts[429] = throttled
    if unavailable:
        status_counts[503] = unavailable
    if error_codes is None:
        error_codes = {}
        if throttled:
            error_codes["rate_limit_exceeded"] = throttled
        if unavailable:
            error_codes["auth_rate_limiter_unavailable"] = unavailable
    return harness.PhaseResult(
        name=name,
        scope=scope,
        path=path,
        total_requests=total,
        reached_auth=reached,
        throttled=throttled,
        unavailable=unavailable,
        server_errors=0,
        other=0,
        status_counts=status_counts,
        error_codes=error_codes,
        duration_seconds=1.0,
        throughput_rps=float(total),
        p50_ms=10.0,
        p95_ms=20.0,
        p99_ms=30.0,
        expected_reached_statuses=[reached_status],
        worker_pids=sorted(set(pids)),
    )


def _passing_result(config: harness.HarnessConfig) -> harness.ScenarioResult:
    burst = config.burst_size
    limit = config.max_attempts
    phases = {
        "login_burst": _phase(
            "login_burst",
            scope=harness.LOGIN_SCOPE,
            path=harness.LOGIN_PATH,
            total=burst,
            reached=limit,
            throttled=burst - limit,
        ),
        "password_reset_burst": _phase(
            "password_reset_burst",
            scope=harness.PASSWORD_RESET_SCOPE,
            path=harness.PASSWORD_RESET_PATH,
            total=burst,
            reached=limit,
            throttled=burst - limit,
            reached_status=202,
        ),
        "login_exhausted_recheck": _phase(
            "login_exhausted_recheck",
            scope=harness.LOGIN_SCOPE,
            path=harness.LOGIN_PATH,
            total=config.workers,
            reached=0,
            throttled=config.workers,
        ),
        "login_after_rollover": _phase(
            "login_after_rollover",
            scope=harness.LOGIN_SCOPE,
            path=harness.LOGIN_PATH,
            total=burst,
            reached=limit,
            throttled=burst - limit,
        ),
        "login_during_storage_outage": _phase(
            "login_during_storage_outage",
            scope=harness.LOGIN_SCOPE,
            path=harness.LOGIN_PATH,
            total=config.workers * 2,
            reached=0,
            throttled=0,
            unavailable=config.workers * 2,
        ),
        "login_after_recovery": _phase(
            "login_after_recovery",
            scope=harness.LOGIN_SCOPE,
            path=harness.LOGIN_PATH,
            total=burst,
            reached=limit,
            throttled=burst - limit,
        ),
    }
    return harness.ScenarioResult(
        topology={"worker_pids_observed": [11, 12, 13], "workers_configured": config.workers},
        phases=phases,
        counter_rows=[
            {"scope": harness.LOGIN_SCOPE, "client_key_hash": "hmac-sha256:" + "a" * 64},
            {"scope": harness.PASSWORD_RESET_SCOPE, "client_key_hash": "hmac-sha256:" + "b" * 64},
        ],
        artifact_paths={},
    )


def test_verifier_accepts_a_fully_conforming_result() -> None:
    config = _config()

    assert harness.verify_scenario_result(_passing_result(config), config) == []


def test_verifier_rejects_a_single_wrong_429_error_code_in_any_throttled_phase() -> None:
    config = _config()
    result = _passing_result(config)
    phase = result.phases["login_after_rollover"]
    result.phases["login_after_rollover"] = replace(
        phase,
        error_codes={"rate_limit_exceeded": phase.throttled - 1, "too_many_requests": 1},
    )

    failures = harness.verify_scenario_result(result, config)

    assert any("login_after_rollover" in f and "rate_limit_exceeded" in f for f in failures)


def test_verifier_rejects_auth_bursts_served_by_a_single_worker() -> None:
    config = _config()
    result = _passing_result(config)
    result.phases["password_reset_burst"] = replace(
        result.phases["password_reset_burst"], worker_pids=[11]
    )

    failures = harness.verify_scenario_result(result, config)

    assert any("password_reset_burst" in f and "worker" in f for f in failures)


def test_verifier_rejects_allowance_multiplied_by_workers() -> None:
    config = _config()
    result = _passing_result(config)
    burst = config.burst_size
    reached = config.max_attempts * config.workers
    result.phases["login_burst"] = _phase(
        "login_burst",
        scope=harness.LOGIN_SCOPE,
        path=harness.LOGIN_PATH,
        total=burst,
        reached=reached,
        throttled=burst - reached,
    )

    failures = harness.verify_scenario_result(result, config)

    assert any("login_burst" in f and "reached auth" in f for f in failures)


def test_unanswered_requests_are_recorded_as_transport_errors_not_raised() -> None:
    import asyncio

    import httpx

    def raise_timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("no response", request=request)

    async def run() -> harness._Observation:
        async with httpx.AsyncClient(
            base_url="http://127.0.0.1:1", transport=httpx.MockTransport(raise_timeout)
        ) as client:
            return await harness._send(client, "POST", harness.LOGIN_PATH, {"identifier": "x"})

    observation = asyncio.run(run())

    assert observation.status == 0
    assert observation.error_code == "transport_error:ReadTimeout"
    outcome = harness.classify_statuses(
        [observation.status, 401], reached_statuses=frozenset({401})
    )
    assert outcome.other == 1
    assert outcome.reached_auth == 1


def test_verifier_rejects_phases_with_unanswered_requests() -> None:
    config = _config()
    result = _passing_result(config)
    phase = result.phases["login_after_recovery"]
    result.phases["login_after_recovery"] = replace(
        phase,
        throttled=phase.throttled - 2,
        other=2,
        error_codes={
            "rate_limit_exceeded": phase.throttled - 2,
            "transport_error:ReadTimeout": 2,
        },
    )

    failures = harness.verify_scenario_result(result, config)

    assert any("login_after_recovery" in f and "other=2" in f for f in failures)
