from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from scripts import multiworker_rate_limit as harness

pytestmark = pytest.mark.integration

_ALLOWED_TEST_SCHEMAS = frozenset({"psl_ci", "psl_integration"})


def _require_isolated_postgres_environment() -> None:
    environment = os.environ.get("PSL_ENVIRONMENT", "").strip().casefold()
    if environment != "test":
        pytest.fail(
            "PSL_ENVIRONMENT=test is required for PostgreSQL integration tests.", pytrace=False
        )
    if not os.environ.get("PSL_DATABASE_URL"):
        pytest.fail("PSL_DATABASE_URL is required for PostgreSQL integration tests.", pytrace=False)
    schema = os.environ.get("PSL_DATABASE_SCHEMA", "").strip()
    if schema.casefold() not in _ALLOWED_TEST_SCHEMAS:
        pytest.fail(
            "PSL_DATABASE_SCHEMA must be psl_ci or psl_integration for integration tests.",
            pytrace=False,
        )


@pytest.fixture(scope="module")
def harness_config() -> harness.HarnessConfig:
    _require_isolated_postgres_environment()
    config = harness.HarnessConfig.from_env(max_attempts=5, window_seconds=60.0)
    harness.ensure_safe_configuration(config)
    return config


@pytest.fixture(scope="module")
def scenario(
    harness_config: harness.HarnessConfig,
    tmp_path_factory: pytest.TempPathFactory,
) -> harness.ScenarioResult:
    output_dir = tmp_path_factory.mktemp("multiworker-rate-limit")
    return harness.run_scenario(harness_config, output_dir=output_dir)


def test_scenario_runs_at_least_two_independent_worker_processes(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    assert harness_config.workers >= 2
    assert scenario.topology["workers_configured"] == harness_config.workers
    observed = scenario.topology["worker_pids_observed"]
    assert isinstance(observed, list)
    assert len(set(observed)) >= 2, "burst traffic must be served by more than one worker process"
    assert len(set(observed)) <= harness_config.workers


def test_same_client_same_scope_burst_shares_one_allowance_across_workers(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    phase = scenario.phases["login_burst"]
    assert phase.scope == "auth.login"
    assert phase.total_requests >= harness_config.max_attempts * harness_config.workers
    assert phase.reached_auth == harness_config.max_attempts, (
        "allowance must be threshold x 1, not threshold x workers"
    )
    assert phase.throttled == phase.total_requests - harness_config.max_attempts
    assert phase.unavailable == 0
    assert phase.server_errors == 0
    assert set(phase.status_counts) == {401, 429}
    assert phase.error_codes.get("rate_limit_exceeded") == phase.throttled


def test_second_auth_scope_is_limited_independently(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    phase = scenario.phases["password_reset_burst"]
    assert phase.scope == "auth.password_reset_request"
    assert phase.reached_auth == harness_config.max_attempts, (
        "exhausting auth.login must not consume the password-reset allowance"
    )
    assert phase.throttled == phase.total_requests - harness_config.max_attempts
    assert phase.unavailable == 0
    assert phase.server_errors == 0
    assert set(phase.status_counts) == {202, 429}


def test_fixed_window_rollover_restores_the_shared_allowance_deterministically(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    exhausted = scenario.phases["login_exhausted_recheck"]
    assert exhausted.reached_auth == 0
    assert exhausted.throttled == exhausted.total_requests

    rolled = scenario.phases["login_after_rollover"]
    assert rolled.reached_auth == harness_config.max_attempts
    assert rolled.throttled == rolled.total_requests - harness_config.max_attempts
    assert rolled.unavailable == 0
    assert rolled.server_errors == 0
    assert scenario.topology["rollover_mechanism"] == "database expires_at boundary"


def test_limiter_storage_failure_fails_closed_with_503_contract(
    scenario: harness.ScenarioResult,
) -> None:
    outage = scenario.phases["login_during_storage_outage"]
    assert outage.total_requests > 0
    assert outage.unavailable == outage.total_requests
    assert outage.reached_auth == 0
    assert outage.throttled == 0
    assert outage.server_errors == 0
    assert set(outage.status_counts) == {503}
    assert outage.error_codes == {"auth_rate_limiter_unavailable": outage.total_requests}

    recovered = scenario.phases["login_after_recovery"]
    assert recovered.unavailable == 0
    assert recovered.server_errors == 0
    assert recovered.reached_auth + recovered.throttled == recovered.total_requests


def test_counter_rows_store_hmac_client_keys_not_raw_ips(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    rows = scenario.counter_rows
    assert rows, "scenario must leave inspectable counter rows for the probed scopes"
    scopes = {row["scope"] for row in rows}
    assert {"auth.login", "auth.password_reset_request"} <= scopes
    for row in rows:
        client_key_hash = row["client_key_hash"]
        assert client_key_hash.startswith("hmac-sha256:")
        assert (
            harness.find_sensitive_values(
                client_key_hash, secrets=(harness_config.auth_rate_limit_key,)
            )
            == []
        )


def test_artifacts_omit_raw_ips_passwords_tokens_and_keys(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    secrets = (harness_config.auth_rate_limit_key, harness.PROBE_PASSWORD)
    for name in ("result_json", "summary_markdown", "worker_log", "log_config"):
        path = Path(scenario.artifact_paths[name])
        assert path.is_file(), name
        text = path.read_text(encoding="utf-8")
        assert harness.find_sensitive_values(text, secrets=secrets) == [], name


def test_performance_evidence_and_topology_are_recorded(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    payload = json.loads(Path(scenario.artifact_paths["result_json"]).read_text(encoding="utf-8"))
    topology = payload["topology"]
    assert topology["workers_configured"] == harness_config.workers
    assert topology["target"] == f"loopback:{harness_config.port}"
    assert topology["database_schema"] == harness_config.database_schema
    assert topology["postgres_version"].startswith("PostgreSQL")
    assert topology["uvicorn_version"]
    assert topology["storage_outage_mechanism"]

    for name, phase in payload["phases"].items():
        assert phase["total_requests"] > 0, name
        for key in (
            "reached_auth",
            "throttled",
            "unavailable",
            "server_errors",
            "status_counts",
            "error_codes",
            "duration_seconds",
            "throughput_rps",
            "p50_ms",
            "p95_ms",
            "p99_ms",
        ):
            assert key in phase, (name, key)
        assert phase["throughput_rps"] > 0, name
        assert phase["p99_ms"] >= phase["p95_ms"] >= phase["p50_ms"] >= 0, name

    assert harness.verify_scenario_result(scenario, harness_config) == []
