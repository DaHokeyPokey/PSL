from __future__ import annotations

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
        {"database_url": "postgresql+asyncpg://psl_ci:pw@[::1]:5432/psl_integration"},
        {"database_schema": "psl_ci"},
    ],
)
def test_harness_accepts_loopback_test_configuration(overrides: dict[str, object]) -> None:
    harness.ensure_safe_configuration(_config(**overrides))


def test_config_from_env_defaults_to_four_workers_and_test_only_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("PSL_ENVIRONMENT", "test")
    monkeypatch.setenv("PSL_DATABASE_URL", _LOOPBACK_DATABASE_URL)
    monkeypatch.setenv("PSL_DATABASE_SCHEMA", "psl_integration")
    monkeypatch.delenv("PSL_AUTH_RATE_LIMIT_KEY", raising=False)
    monkeypatch.delenv("PSL_MULTIWORKER_WORKERS", raising=False)

    config = harness.HarnessConfig.from_env()

    assert config.workers == 4
    assert config.host == "127.0.0.1"
    assert config.environment == "test"
    assert config.database_schema == "psl_integration"
    assert len(config.auth_rate_limit_key) >= 32
    harness.ensure_safe_configuration(config)


def test_config_from_env_honours_worker_override(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PSL_ENVIRONMENT", "test")
    monkeypatch.setenv("PSL_DATABASE_URL", _LOOPBACK_DATABASE_URL)
    monkeypatch.setenv("PSL_DATABASE_SCHEMA", "psl_integration")
    monkeypatch.setenv("PSL_MULTIWORKER_WORKERS", "2")

    assert harness.HarnessConfig.from_env().workers == 2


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
