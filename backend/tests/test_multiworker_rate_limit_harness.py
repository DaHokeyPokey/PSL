from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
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
        # The login phases reuse one probe identifier, capped at 10 attempts per account (#338).
        ({"max_attempts": 10}, "below the fixed per-account sign-in cap of 10"),
        ({"max_attempts": 11}, "below the fixed per-account sign-in cap of 10"),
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
        {"max_attempts": 9},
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


def test_probe_identifier_key_is_the_one_the_login_identifier_limiter_spends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The harness rolls over and deletes the probe's per-identifier counter (#338) by this key."""
    import asyncio

    from app.core.config import Settings
    from app.modules.auth import dependencies as auth_dependencies
    from app.modules.auth.schemas import LoginRequest

    config = _config()
    spent: list[tuple[str, str]] = []

    async def capture(*, scope: str, client_key_hash: str, **kwargs: object) -> bool:
        spent.append((scope, client_key_hash))
        return True

    monkeypatch.setattr(auth_dependencies, "consume_rate_limit", capture)
    login = LoginRequest(identifier=harness.PROBE_IDENTIFIER, password="probe")
    settings = Settings(environment="test", auth_rate_limit_key=config.auth_rate_limit_key)

    asyncio.run(
        auth_dependencies.PostgresAuthRateLimiter().enforce_login_identifier(
            login.identifier, settings=settings
        )
    )

    assert spent == [(harness.LOGIN_IDENTIFIER_SCOPE, harness.probe_identifier_key_hash(config))]


def test_probe_email_key_is_the_one_the_password_reset_email_limiter_spends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The harness reads and deletes the probe's per-email reset counters (#536) by this key."""
    import asyncio

    from app.core.config import Settings
    from app.modules.auth import dependencies as auth_dependencies
    from app.modules.auth.schemas import PasswordResetRequest

    config = _config()
    spent: list[tuple[str, str]] = []

    async def capture(*, scope: str, client_key_hash: str, **kwargs: object) -> bool:
        spent.append((scope, client_key_hash))
        return True

    monkeypatch.setattr(auth_dependencies, "consume_rate_limit", capture)
    reset = PasswordResetRequest(email=harness.PROBE_EMAIL)
    settings = Settings(environment="test", auth_rate_limit_key=config.auth_rate_limit_key)

    assert asyncio.run(
        auth_dependencies.PostgresAuthRateLimiter().allow_password_reset_email(
            reset.email, settings=settings
        )
    )

    assert spent == [
        (harness.PASSWORD_RESET_EMAIL_SCOPE, harness.probe_email_key_hash(config)),
        (harness.PASSWORD_RESET_EMAIL_DAILY_SCOPE, harness.probe_email_key_hash(config)),
    ]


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
    response_codes: dict[str, int] | None = None,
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
    if response_codes is None:
        response_codes = {}
        if reached:
            reached_code = "invalid_credentials" if reached_status == 401 else "-"
            response_codes[f"{reached_status}:{reached_code}"] = reached
        if throttled:
            response_codes["429:rate_limit_exceeded"] = throttled
        if unavailable:
            response_codes["503:auth_rate_limiter_unavailable"] = unavailable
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
        response_codes=response_codes,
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


# --- round-2 review: local env file, redaction, quarantine, teardown, preflight ---


def test_worker_environment_disables_the_backend_local_env_file() -> None:
    from app.core import config as app_config

    env = harness.build_worker_environment(
        _config(),
        worker_database_url="postgresql+asyncpg://psl_mw_abc:s@127.0.0.1:55432/psl_integration",
        parent_env={"PATH": "/usr/bin", app_config.IGNORE_LOCAL_ENV_FILE_VARIABLE: "0"},
    )

    assert env[app_config.IGNORE_LOCAL_ENV_FILE_VARIABLE] == "1"


@pytest.mark.parametrize(
    "text_value",
    [
        "client [::1]:5000 hit login",
        "fe80::1 connected",
        "2001:db8::ff00:42:8329",
        "2001:0db8:85a3:0000:0000:8a2e:0370:7334",
        "::ffff:10.0.0.1",
    ],
)
def test_find_sensitive_values_flags_ipv6_literals(text_value: str) -> None:
    assert "ipv6 literal" in harness.find_sensitive_values(text_value, secrets=())


@pytest.mark.parametrize(
    "text_value",
    [
        "started at 12:34:56",
        "2026-10-25T02:51:30Z",
        "C:\\Users\\runner\\work",
        "pid=12 status=401 POST /api/v1/auth/login HTTP/1.1",
        "psl_mw_1a2b3c",
    ],
)
def test_find_sensitive_values_ignores_timestamps_paths_and_identifiers(text_value: str) -> None:
    assert harness.find_sensitive_values(text_value, secrets=()) == []


def test_redact_sensitive_values_masks_secrets_and_ip_literals() -> None:
    secrets = ("role-password-sentinel", "probe-password")
    text_value = (
        "CREATE ROLE \"psl_mw_x\" LOGIN PASSWORD 'role-password-sentinel' "
        "from 127.0.0.1 and [::1] with probe-password"
    )

    redacted = harness.redact_sensitive_values(text_value, secrets=secrets)

    assert "role-password-sentinel" not in redacted
    assert "probe-password" not in redacted
    assert "127.0.0.1" not in redacted
    assert "::1" not in redacted
    assert "[redacted]" in redacted
    assert harness.find_sensitive_values(redacted, secrets=secrets) == []
    assert harness.redact_sensitive_values("pid=12 status=401", secrets=secrets) == (
        "pid=12 status=401"
    )


def test_describe_error_redacts_sql_statement_text() -> None:
    secrets = ("role-password-sentinel",)
    error = RuntimeError(
        '(asyncpg.exceptions.PostgresError) boom [SQL: CREATE ROLE "psl_mw_x" LOGIN '
        "PASSWORD 'role-password-sentinel'] host 127.0.0.1"
    )

    described = harness.describe_error(error, secrets=secrets)

    assert described.startswith("RuntimeError: ")
    assert "role-password-sentinel" not in described
    assert "127.0.0.1" not in described
    assert "CREATE ROLE" in described


def test_write_artifacts_redacts_leaked_values_from_every_file(tmp_path: Path) -> None:
    config = _config()
    result = _passing_result(config)
    secrets = (config.auth_rate_limit_key, "role-password-sentinel")
    worker_log = tmp_path / "uvicorn-workers.log"
    worker_log.write_text(
        "ACCESS pid=1 status=401 Unauthorized POST /api/v1/auth/login HTTP/1.1\n"
        "ERROR password 'role-password-sentinel' from 10.0.0.9\n",
        encoding="utf-8",
    )
    result.artifact_paths["worker_log"] = str(worker_log)
    result.verification_failures = ["run aborted: boom role-password-sentinel at 127.0.0.1"]

    harness._write_artifacts(result, tmp_path, secrets=secrets)

    assert set(result.privacy_findings) == {"worker_log", "result_json", "summary_markdown"}
    for name, path in result.artifact_paths.items():
        text_value = Path(path).read_text(encoding="utf-8")
        assert harness.find_sensitive_values(text_value, secrets=secrets) == [], name
    redacted_log = worker_log.read_text(encoding="utf-8")
    assert "ACCESS pid=1 status=401" in redacted_log, "clean lines are preserved"
    assert "[redacted]" in redacted_log
    payload = json.loads(Path(result.artifact_paths["result_json"]).read_text(encoding="utf-8"))
    assert "role-password-sentinel" not in json.dumps(payload)
    assert payload["privacy_findings"]["worker_log"] == ["ipv4 literal", "secret value"]


def test_write_artifacts_withholds_files_that_cannot_be_proven_clean(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config = _config()
    result = _passing_result(config)
    worker_log = tmp_path / "uvicorn-workers.log"
    worker_log.write_text("ACCESS pid=1 status=401 POST /x HTTP/1.1\n", encoding="utf-8")
    result.artifact_paths["worker_log"] = str(worker_log)
    monkeypatch.setattr(
        harness, "find_sensitive_values", lambda text_value, *, secrets: ["unredactable"]
    )

    harness._write_artifacts(result, tmp_path, secrets=("x",))

    for name, path in result.artifact_paths.items():
        text_value = Path(path).read_text(encoding="utf-8")
        assert text_value.startswith(harness.WITHHELD_MARKER), name
        assert "ACCESS pid=1" not in text_value, name
    assert all(
        any("unredactable" in item for item in findings)
        for findings in result.privacy_findings.values()
    )


class _FailingCluster:
    def __init__(self) -> None:
        self.stop_calls = 0

    def stop(self) -> None:
        self.stop_calls += 1
        raise ProcessLookupError("process vanished between poll() and send_signal()")


class _FakeEngine:
    def __init__(self, connection: _FakeConnection) -> None:
        self.connection = connection
        self.disposed = False

    def connect(self) -> Any:
        engine = self

        class _Ctx:
            async def __aenter__(self) -> _FakeConnection:
                return engine.connection

            async def __aexit__(self, *_: Any) -> None:
                return None

        return _Ctx()

    async def dispose(self) -> None:
        self.disposed = True


def test_teardown_drops_the_worker_role_and_disposes_even_when_cluster_stop_fails() -> None:
    import asyncio

    cluster = _FailingCluster()
    connection = _FakeConnection()
    engine = _FakeEngine(connection)
    topology: dict[str, Any] = {"worker_role_dropped": False}
    cleanup_errors: list[str] = []

    asyncio.run(
        harness._teardown(
            cluster=cluster,  # type: ignore[arg-type]
            engine=engine,  # type: ignore[arg-type]
            role_created=True,
            role_name="psl_mw_test",
            topology=topology,
            cleanup_errors=cleanup_errors,
        )
    )

    assert cluster.stop_calls == 1
    assert topology["worker_role_dropped"] is True
    assert any("pg_terminate_backend" in sql for sql in connection.statements)
    assert 'DROP ROLE "psl_mw_test"' in connection.statements
    assert engine.disposed is True
    assert cleanup_errors == ["cleanup: failed to stop worker cluster: ProcessLookupError"]


def test_teardown_disposes_the_engine_even_when_the_role_drop_fails() -> None:
    import asyncio

    cluster = _FailingCluster()
    connection = _FakeConnection(fail_on="DROP OWNED")
    engine = _FakeEngine(connection)
    topology: dict[str, Any] = {"worker_role_dropped": False}
    cleanup_errors: list[str] = []

    asyncio.run(
        harness._teardown(
            cluster=cluster,  # type: ignore[arg-type]
            engine=engine,  # type: ignore[arg-type]
            role_created=True,
            role_name="psl_mw_test",
            topology=topology,
            cleanup_errors=cleanup_errors,
        )
    )

    assert topology["worker_role_dropped"] is False
    assert engine.disposed is True
    assert cleanup_errors == [
        "cleanup: failed to stop worker cluster: ProcessLookupError",
        "cleanup: failed to drop worker role: RuntimeError",
    ]


class _PrivilegeRow:
    def __init__(self, row: tuple[Any, ...]) -> None:
        self._row = row

    def one(self) -> tuple[Any, ...]:
        return self._row


class _PrivilegeConnection:
    def __init__(self, row: tuple[Any, ...]) -> None:
        self.row = row
        self.statements: list[str] = []

    async def execute(self, statement: Any, parameters: Any = None) -> _PrivilegeRow:
        self.statements.append(" ".join(str(statement).split()))
        return _PrivilegeRow(self.row)


def _preflight(row: tuple[Any, ...]) -> list[str]:
    import asyncio

    connection = _PrivilegeConnection(row)
    asyncio.run(
        harness._ensure_operator_can_manage_roles(
            connection,  # type: ignore[arg-type]
            _config(),
        )
    )
    return connection.statements


def test_preflight_accepts_a_superuser_operator() -> None:
    statements = _preflight((True, False, False, False, False, False, False))

    assert "pg_tables" in statements[0]
    assert "pg_signal_backend" in statements[0]


def test_preflight_accepts_createrole_with_signal_membership_and_table_ownership() -> None:
    _preflight((False, True, True, True, True, True, True))


def test_preflight_accepts_createrole_when_the_schema_has_no_tables_yet() -> None:
    _preflight((False, True, True, None, True, True, None))


@pytest.mark.parametrize(
    ("row", "message"),
    [
        ((False, False, True, True, True, True, True), "CREATEROLE"),
        ((False, True, False, True, True, True, True), "pg_signal_backend"),
        ((False, True, True, False, True, True, True), "own every table"),
    ],
)
def test_preflight_rejects_createrole_only_operators_missing_pg16_prerequisites(
    row: tuple[Any, ...], message: str
) -> None:
    with pytest.raises(harness.HarnessRuntimeError, match=message):
        _preflight(row)


# --- round-3 review: direct transport, per-response codes, staged artifacts, preflight ---


def test_http_client_ignores_proxy_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    import httpx

    monkeypatch.setenv("HTTP_PROXY", "http://proxy.example.test:3128")
    monkeypatch.setenv("ALL_PROXY", "http://proxy.example.test:3128")
    monkeypatch.delenv("NO_PROXY", raising=False)
    monkeypatch.delenv("no_proxy", raising=False)

    # Control: a default client would honour the proxy for the loopback target.
    default_client = httpx.AsyncClient(base_url="http://127.0.0.1:8765")
    assert default_client._mounts, "test precondition: httpx mounts an environment proxy"

    client = harness.build_http_client(_config(), limits=httpx.Limits(max_connections=4))

    assert client.trust_env is False
    assert client._mounts == {}
    assert str(client.base_url).startswith("http://127.0.0.1:8765")


def test_observations_are_paired_as_status_and_error_code() -> None:
    observations = [
        harness._Observation(status=401, elapsed_ms=1.0, error_code="invalid_credentials"),
        harness._Observation(status=429, elapsed_ms=1.0, error_code="rate_limit_exceeded"),
        harness._Observation(status=429, elapsed_ms=1.0, error_code="rate_limit_exceeded"),
        harness._Observation(status=202, elapsed_ms=1.0, error_code=None),
        harness._Observation(status=0, elapsed_ms=1.0, error_code="transport_error:ReadTimeout"),
    ]

    assert harness.pair_response_codes(observations) == {
        "0:transport_error:ReadTimeout": 1,
        "202:-": 1,
        "401:invalid_credentials": 1,
        "429:rate_limit_exceeded": 2,
    }


def test_verifier_rejects_swapped_codes_that_leave_aggregate_counts_unchanged() -> None:
    config = _config()
    result = _passing_result(config)
    burst = config.burst_size
    limit = config.max_attempts
    swapped = replace(
        result.phases["login_burst"],
        # Aggregates are identical to a conforming burst: 35 x rate_limit_exceeded,
        # 5 x invalid_credentials. Only the per-response pairing reveals the swap.
        error_codes={"invalid_credentials": limit, "rate_limit_exceeded": burst - limit},
        response_codes={
            "401:invalid_credentials": limit - 1,
            "401:rate_limit_exceeded": 1,
            "429:rate_limit_exceeded": burst - limit - 1,
            "429:invalid_credentials": 1,
        },
    )
    result.phases["login_burst"] = swapped

    failures = harness.verify_scenario_result(result, config)

    assert any("429:invalid_credentials" in failure for failure in failures), failures
    assert any("401:rate_limit_exceeded" in failure for failure in failures), failures


def test_verifier_rejects_503_without_unavailable_code_on_the_same_response() -> None:
    config = _config()
    result = _passing_result(config)
    outage = result.phases["login_during_storage_outage"]
    result.phases["login_during_storage_outage"] = replace(
        outage,
        response_codes={
            "503:auth_rate_limiter_unavailable": outage.total_requests - 1,
            "503:rate_limit_exceeded": 1,
        },
    )

    failures = harness.verify_scenario_result(result, config)

    assert any("503:rate_limit_exceeded" in failure for failure in failures), failures


def test_phase_response_codes_are_recorded_in_the_json_artifact() -> None:
    phase = _passing_result(_config()).phases["login_burst"]

    payload = phase.to_dict()

    assert payload["response_codes"] == phase.response_codes
    assert sum(payload["response_codes"].values()) == phase.total_requests


def test_sensitive_values_include_operator_database_credentials() -> None:
    config = _config()

    values = harness.sensitive_values(config, role_password="role-password-sentinel")

    assert "psl_ci_password" in values
    assert config.database_url in values
    assert config.auth_rate_limit_key in values
    assert harness.PROBE_PASSWORD in values
    assert "role-password-sentinel" in values


def test_describe_error_masks_an_operator_dsn_in_a_database_exception() -> None:
    config = _config()
    error = RuntimeError(
        "(asyncpg.exceptions.InvalidPasswordError) password authentication failed for user "
        '"psl_ci" (connection string postgresql+asyncpg://psl_ci:psl_ci_password@'
        "127.0.0.1:55432/psl_integration)"
    )

    described = harness.describe_error(
        error, secrets=harness.sensitive_values(config, role_password="role-password-sentinel")
    )

    assert "psl_ci_password" not in described
    assert "127.0.0.1" not in described
    assert "password authentication failed" in described


def test_write_artifacts_publishes_only_verified_files_from_the_staging_log(
    tmp_path: Path,
) -> None:
    config = _config()
    result = _passing_result(config)
    secrets = (config.auth_rate_limit_key, "role-password-sentinel")
    staging = tmp_path / "staging"
    staging.mkdir()
    output_dir = tmp_path / "upload"
    staged_log = staging / "uvicorn-workers.log"
    staged_log.write_text(
        "ACCESS pid=1 status=401 Unauthorized POST /api/v1/auth/login HTTP/1.1\n"
        "ERROR password 'role-password-sentinel'\n",
        encoding="utf-8",
    )
    staged_config = staging / "uvicorn-log-config.json"
    staged_config.write_text("{}", encoding="utf-8")
    result.artifact_paths = {"worker_log": str(staged_log), "log_config": str(staged_config)}

    harness._write_artifacts(result, output_dir, secrets=secrets)

    published = {path.name for path in output_dir.iterdir()}
    assert published == {
        "multiworker-rate-limit.json",
        "multiworker-rate-limit-summary.md",
        "uvicorn-workers.log",
        "uvicorn-log-config.json",
    }, "no temp files and nothing unverified left in the upload directory"
    assert Path(result.artifact_paths["worker_log"]) == output_dir / "uvicorn-workers.log"
    for name, path in result.artifact_paths.items():
        assert Path(path).parent == output_dir, name
        assert harness.find_sensitive_values(Path(path).read_text(), secrets=secrets) == [], name
    assert "role-password-sentinel" in staged_log.read_text(), "staging copy is not rewritten"
    assert result.privacy_findings == {"worker_log": ["secret value"]}


def test_write_artifacts_leaves_nothing_in_the_upload_directory_when_sanitation_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config = _config()
    result = _passing_result(config)
    staging = tmp_path / "staging"
    staging.mkdir()
    output_dir = tmp_path / "upload"
    staged_log = staging / "uvicorn-workers.log"
    staged_log.write_text("ERROR password 'role-password-sentinel'\n", encoding="utf-8")
    result.artifact_paths = {"worker_log": str(staged_log)}
    result.verification_failures = ["boom role-password-sentinel"]
    calls = {"count": 0}

    def exploding_scan(text_value: str, *, secrets: Any) -> list[str]:
        calls["count"] += 1
        if calls["count"] == 2:
            raise RuntimeError("scanner interrupted")
        return ["secret value"] if "role-password-sentinel" in text_value else []

    monkeypatch.setattr(harness, "find_sensitive_values", exploding_scan)

    with pytest.raises(RuntimeError, match="scanner interrupted"):
        harness._write_artifacts(result, output_dir, secrets=("role-password-sentinel",))

    assert not output_dir.exists() or list(output_dir.iterdir()) == []


def test_worker_cluster_writes_its_log_into_the_staging_directory_not_the_output(
    tmp_path: Path,
) -> None:
    staging = tmp_path / "staging"
    cluster = harness.WorkerCluster(
        _config(), staging, "postgresql+asyncpg://psl_mw_x:s@127.0.0.1:55432/psl_integration"
    )

    assert cluster.log_path == staging / "uvicorn-workers.log"
    assert cluster.log_config_path == staging / "uvicorn-log-config.json"


def test_preflight_query_checks_database_schema_and_sequence_grant_rights() -> None:
    statements = _preflight((True, False, False, False, False, False, False))

    assert "has_database_privilege" in statements[0]
    assert "CONNECT WITH GRANT OPTION" in statements[0]
    assert "has_schema_privilege" in statements[0]
    assert "USAGE WITH GRANT OPTION" in statements[0]
    assert "pg_sequences" in statements[0]


@pytest.mark.parametrize(
    ("row", "message"),
    [
        ((False, True, True, True, False, True, True), "CONNECT WITH GRANT OPTION"),
        ((False, True, True, True, True, False, True), "USAGE WITH GRANT OPTION"),
        ((False, True, True, True, True, True, False), "own every sequence"),
    ],
)
def test_preflight_rejects_operators_without_database_schema_or_sequence_rights(
    row: tuple[Any, ...], message: str
) -> None:
    with pytest.raises(harness.HarnessRuntimeError, match=message):
        _preflight(row)


# --- CI follow-up: pinned per-connection pool established serially before every burst ---


class _FakeLogCluster:
    """Stands in for WorkerCluster: the HTTP handler appends an access line per request and
    chooses the worker PID, mirroring which worker accepted that connection."""

    def __init__(self, config: harness.HarnessConfig) -> None:
        self.config = config
        self.lines: list[harness.AccessLine] = []

    def log_offset(self) -> int:
        return len(self.lines)

    def access_lines_since(self, offset: int) -> list[harness.AccessLine]:
        return self.lines[offset:]

    def log_tail(self, lines: int = 20) -> str:
        return ""

    def ensure_running(self) -> None:
        return None


def _pool_with_handler(
    pid_for_request: Any,
) -> tuple[harness._PinnedPool, _FakeLogCluster, dict[str, int]]:
    import httpx

    config = _config(workers=4, max_attempts=2)  # burst_size 16
    cluster = _FakeLogCluster(config)
    stats = {"in_flight": 0, "max_in_flight": 0, "clients": 0, "requests": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        stats["in_flight"] += 1
        stats["max_in_flight"] = max(stats["max_in_flight"], stats["in_flight"])
        stats["requests"] += 1
        pid = pid_for_request(stats["requests"])
        cluster.lines.append(
            harness.AccessLine(pid=pid, status=200, method="GET", path=request.url.path)
        )
        stats["in_flight"] -= 1
        return httpx.Response(200, json={"status": "ok"})

    def client_factory() -> httpx.AsyncClient:
        stats["clients"] += 1
        return httpx.AsyncClient(transport=httpx.MockTransport(handler), base_url=config.base_url)

    return harness._PinnedPool(config, client_factory=client_factory), cluster, stats


def test_pinned_pool_opens_one_connection_at_a_time_and_accepts_a_spread_round() -> None:
    import asyncio

    pool, cluster, stats = _pool_with_handler(lambda n: 100 + (n % 3))

    result = asyncio.run(pool.establish(cluster))  # type: ignore[arg-type]

    assert result.rounds == 1
    assert result.unanswered == 0
    assert result.worker_pids == {100, 101, 102}
    assert stats["max_in_flight"] == 1, "connections must be established serially"
    assert stats["clients"] == pool.config.burst_size
    asyncio.run(pool.aclose())


def test_pinned_pool_retries_with_fresh_connections_until_two_workers_answer() -> None:
    import asyncio

    size = _config(workers=4, max_attempts=2).burst_size
    # Rounds 1 and 2 land every connection on one worker; round 3 spreads.
    pool, cluster, stats = _pool_with_handler(lambda n: 7 if n <= 2 * size else 7 + (n % 2))

    result = asyncio.run(pool.establish(cluster))  # type: ignore[arg-type]

    assert result.rounds == 3
    assert result.worker_pids == {7, 8}
    assert stats["clients"] == 3 * size, "each retry must open brand-new connections"
    asyncio.run(pool.aclose())


def test_pinned_pool_fails_with_evidence_when_connections_never_spread() -> None:
    import asyncio

    pool, cluster, stats = _pool_with_handler(lambda n: 7)

    with pytest.raises(harness.HarnessRuntimeError, match="1 worker") as excinfo:
        asyncio.run(pool.establish(cluster))  # type: ignore[arg-type]

    assert str(harness.WARM_UP_ROUNDS) in str(excinfo.value)
    assert stats["clients"] == harness.WARM_UP_ROUNDS * pool.config.burst_size
    asyncio.run(pool.aclose())


def test_pinned_pool_sends_each_burst_request_on_its_own_pinned_client() -> None:
    import asyncio

    pool, cluster, stats = _pool_with_handler(lambda n: 100 + (n % 2))
    asyncio.run(pool.establish(cluster))  # type: ignore[arg-type]

    clients = [pool.client(index) for index in range(pool.config.burst_size)]

    assert len({id(client) for client in clients}) == pool.config.burst_size
    assert pool.client(pool.config.burst_size) is clients[0]
    asyncio.run(pool.aclose())


# --- approval follow-up: archived JSON must reference the published files portably ---


def test_archived_json_lists_the_published_artifacts_as_relative_filenames(
    tmp_path: Path,
) -> None:
    config = _config()
    result = _passing_result(config)
    staging = tmp_path / "staging"
    staging.mkdir()
    (staging / "uvicorn-workers.log").write_text("ACCESS pid=1 status=401 POST /x HTTP/1.1\n")
    (staging / "uvicorn-log-config.json").write_text("{}")
    result.artifact_paths = {
        "worker_log": str(staging / "uvicorn-workers.log"),
        "log_config": str(staging / "uvicorn-log-config.json"),
    }
    output_dir = tmp_path / "upload"

    harness._write_artifacts(result, output_dir, secrets=("x",))

    payload = json.loads((output_dir / "multiworker-rate-limit.json").read_text())
    assert payload["artifact_paths"] == {
        "result_json": "multiworker-rate-limit.json",
        "summary_markdown": "multiworker-rate-limit-summary.md",
        "worker_log": "uvicorn-workers.log",
        "log_config": "uvicorn-log-config.json",
    }
    for filename in payload["artifact_paths"].values():
        assert (output_dir / filename).is_file(), filename
    assert "staging" not in json.dumps(payload)
    assert result.artifact_paths["worker_log"] == str(output_dir / "uvicorn-workers.log")
