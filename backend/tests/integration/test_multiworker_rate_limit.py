from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from scripts import multiworker_rate_limit as harness

pytestmark = pytest.mark.integration

_ALLOWED_TEST_SCHEMAS = frozenset({"psl_ci", "psl_integration"})
_OUTPUT_DIR_ENV = "PSL_MULTIWORKER_OUTPUT_DIR"
_AUTH_BURST_PHASES = ("login_burst", "password_reset_burst")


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
    configured = os.environ.get(_OUTPUT_DIR_ENV, "").strip()
    output_dir = (
        Path(configured) if configured else tmp_path_factory.mktemp("multiworker-rate-limit")
    )
    return harness.run_scenario(harness_config, output_dir=output_dir)


def test_protected_auth_bursts_are_served_by_multiple_independent_worker_processes(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    assert harness_config.workers >= 2
    assert scenario.topology["workers_configured"] == harness_config.workers
    for name in _AUTH_BURST_PHASES:
        pids = set(scenario.phases[name].worker_pids)
        assert len(pids) >= 2, f"{name}: protected requests must reach more than one worker"
        assert len(pids) <= harness_config.workers, name
    observed = scenario.topology["worker_pids_observed"]
    assert isinstance(observed, list)
    assert set(observed) == set().union(
        *(set(phase.worker_pids) for phase in scenario.phases.values())
    ), "topology PIDs must come from protected auth requests, not health checks"
    assert isinstance(scenario.topology["warmup_worker_pids"], list)
    warmups = scenario.topology["warmups"]
    assert set(warmups) == set(scenario.phases), "every burst re-pins its connections"
    for name, warmup in warmups.items():
        assert len(warmup["worker_pids"]) >= 2, (name, warmup)
        assert warmup["unanswered_connections"] == 0, (name, warmup)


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


def test_every_429_in_every_phase_carries_the_rate_limit_exceeded_code(
    scenario: harness.ScenarioResult,
) -> None:
    for name, phase in scenario.phases.items():
        assert phase.error_codes.get("rate_limit_exceeded", 0) == phase.throttled, name
        assert phase.error_codes.get("auth_rate_limiter_unavailable", 0) == phase.unavailable, name
        # Bound per response, not as separate aggregates: every 429 carried the throttle
        # code on that same response, every 503 the unavailable code, and nothing else did.
        assert sum(phase.response_codes.values()) == phase.total_requests, name
        assert phase.response_codes.get("429:rate_limit_exceeded", 0) == phase.throttled, name
        assert (
            phase.response_codes.get("503:auth_rate_limiter_unavailable", 0) == phase.unavailable
        ), name
        assert harness.response_contract_violations(phase) == [], name
        unexpected = set(phase.error_codes) - {
            "rate_limit_exceeded",
            "auth_rate_limiter_unavailable",
        }
        if phase.reached_auth and 401 in phase.status_counts:
            unexpected.discard("invalid_credentials")
        assert not unexpected, (name, phase.error_codes)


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


def test_destructive_phase_was_confined_to_a_harness_owned_role(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    topology = scenario.topology
    operator_role = harness.operator_role_name(harness_config)
    assert topology["worker_role"].startswith(harness.WORKER_ROLE_PREFIX)
    assert topology["worker_role"] != operator_role
    assert topology["worker_role_dropped"] is True
    assert "NOLOGIN" in topology["storage_outage_mechanism"]
    assert "dedicated" in topology["storage_outage_mechanism"]


def test_counter_rows_store_hmac_client_keys_for_the_probe_only(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    rows = scenario.counter_rows
    assert {row["scope"] for row in rows} == {
        "auth.login",
        "auth.login_identifier",
        "auth.password_reset_request",
        "auth.password_reset_email",
        "auth.password_reset_email_daily",
    }
    expected_hashes = {
        harness.probe_client_key_hash(harness_config, scope)
        for scope in ("auth.login", "auth.password_reset_request")
    } | {
        harness.probe_identifier_key_hash(harness_config),
        harness.probe_email_key_hash(harness_config),
    }
    assert {row["client_key_hash"] for row in rows} == expected_hashes
    for row in rows:
        assert row["client_key_hash"].startswith("hmac-sha256:")
        assert (
            harness.find_sensitive_values(
                row["client_key_hash"], secrets=(harness_config.auth_rate_limit_key,)
            )
            == []
        )


def test_artifacts_omit_raw_ips_passwords_tokens_and_keys(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    assert scenario.privacy_findings == {}
    secrets = (harness_config.auth_rate_limit_key, harness.PROBE_PASSWORD)
    output_dir = Path(scenario.artifact_paths["result_json"]).parent
    assert {path.name for path in output_dir.iterdir()} == {
        "multiworker-rate-limit.json",
        "multiworker-rate-limit-summary.md",
        "uvicorn-workers.log",
        "uvicorn-log-config.json",
    }, "only verified artifacts may sit in the uploaded directory"
    for name in ("result_json", "summary_markdown", "worker_log", "log_config"):
        path = Path(scenario.artifact_paths[name])
        assert path.is_file(), name
        assert path.parent == output_dir, name
        text = path.read_text(encoding="utf-8")
        assert harness.find_sensitive_values(text, secrets=secrets) == [], name


def test_performance_evidence_and_topology_are_recorded(
    scenario: harness.ScenarioResult,
    harness_config: harness.HarnessConfig,
) -> None:
    result_path = Path(scenario.artifact_paths["result_json"])
    payload = json.loads(result_path.read_text(encoding="utf-8"))
    # The archived JSON must describe the published files portably, never staging paths.
    assert set(payload["artifact_paths"]) == {
        "result_json",
        "summary_markdown",
        "worker_log",
        "log_config",
    }
    for filename in payload["artifact_paths"].values():
        assert Path(filename).name == filename, filename
        assert (result_path.parent / filename).is_file(), filename
    topology = payload["topology"]
    assert topology["workers_configured"] == harness_config.workers
    assert topology["target"] == f"loopback:{harness_config.port}"
    assert topology["database_schema"] == harness_config.database_schema
    assert topology["postgres_version"].startswith("PostgreSQL")
    assert topology["uvicorn_version"]
    assert topology["storage_outage_mechanism"]
    assert topology["worker_role_dropped"] is True

    for name, phase in payload["phases"].items():
        assert phase["total_requests"] > 0, name
        for key in (
            "reached_auth",
            "throttled",
            "unavailable",
            "server_errors",
            "status_counts",
            "error_codes",
            "worker_pids",
            "duration_seconds",
            "throughput_rps",
            "p50_ms",
            "p95_ms",
            "p99_ms",
        ):
            assert key in phase, (name, key)
        assert phase["throughput_rps"] > 0, name
        assert phase["p99_ms"] >= phase["p95_ms"] >= phase["p50_ms"] >= 0, name

    assert payload["verification_failures"] == []
    assert harness.verify_scenario_result(scenario, harness_config) == []
