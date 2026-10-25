"""Loopback-only multi-worker authentication rate-limit verification harness (issue #70).

The harness starts several independent Uvicorn worker processes for the PSL API
against an isolated PostgreSQL schema, drives concurrent authentication bursts
through them, and records correctness plus performance evidence. It refuses any
non-loopback HTTP or database target and never runs outside ``PSL_ENVIRONMENT=test``.

Nothing here changes limiter semantics; it only observes the contracts from
issue #15 / PR #43 through real HTTP traffic across worker processes.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import platform
import re
import secrets
import signal
import socket
import subprocess
import sys
import time
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
import uvicorn
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from app.core.config import quote_postgres_identifier

BACKEND_ROOT = Path(__file__).resolve().parents[1]
LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
ALLOWED_SCHEMAS = frozenset({"psl_ci", "psl_integration"})
DEFAULT_WORKERS = 4
MIN_WORKERS = 2
DEFAULT_MAX_ATTEMPTS = 5
DEFAULT_WINDOW_SECONDS = 60.0
DEFAULT_BURST_MULTIPLIER = 2

LOGIN_PATH = "/api/v1/auth/login"
PASSWORD_RESET_PATH = "/api/v1/auth/password-reset/request"
HEALTH_PATH = "/healthz"
LOGIN_SCOPE = "auth.login"
PASSWORD_RESET_SCOPE = "auth.password_reset_request"
PROBE_IDENTIFIER = "multiworker-rate-limit-probe"
PROBE_PASSWORD = "multiworker-probe-credential-never-valid"
PROBE_EMAIL = "multiworker-rate-limit-probe@example.test"

ROLLOVER_MECHANISM = "database expires_at boundary"
STORAGE_OUTAGE_MECHANISM = (
    "ALTER ROLE <app role> NOLOGIN plus pg_terminate_backend() of worker connections; "
    "restored with ALTER ROLE <app role> LOGIN"
)

_ACCESS_LINE = re.compile(r"^ACCESS pid=(?P<pid>\d+) status=(?P<status>\d+) (?P<request>.*)$")
_IPV4_LITERAL = re.compile(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])")


class UnsafeHarnessConfigurationError(RuntimeError):
    """Raised before any process or database access when the target is not isolated."""


class HarnessRuntimeError(RuntimeError):
    """Raised when the worker cluster or a scenario phase cannot complete."""


@dataclass(frozen=True)
class HarnessConfig:
    host: str
    port: int
    workers: int
    max_attempts: int
    window_seconds: float
    environment: str
    database_url: str
    database_schema: str
    auth_rate_limit_key: str
    burst_multiplier: int = DEFAULT_BURST_MULTIPLIER
    startup_timeout_seconds: float = 90.0
    request_timeout_seconds: float = 30.0

    @property
    def burst_size(self) -> int:
        return self.max_attempts * self.workers * self.burst_multiplier

    @property
    def base_url(self) -> str:
        host = f"[{self.host}]" if ":" in self.host else self.host
        return f"http://{host}:{self.port}"

    @classmethod
    def from_env(cls, **overrides: Any) -> HarnessConfig:
        values: dict[str, Any] = {
            "host": os.environ.get("PSL_MULTIWORKER_HOST", "127.0.0.1").strip(),
            "port": int(os.environ.get("PSL_MULTIWORKER_PORT", "0") or "0"),
            "workers": int(os.environ.get("PSL_MULTIWORKER_WORKERS", str(DEFAULT_WORKERS))),
            "max_attempts": int(
                os.environ.get("PSL_MULTIWORKER_MAX_ATTEMPTS", str(DEFAULT_MAX_ATTEMPTS))
            ),
            "window_seconds": float(
                os.environ.get("PSL_MULTIWORKER_WINDOW_SECONDS", str(DEFAULT_WINDOW_SECONDS))
            ),
            "environment": os.environ.get("PSL_ENVIRONMENT", "").strip(),
            "database_url": os.environ.get("PSL_DATABASE_URL", "").strip(),
            "database_schema": os.environ.get("PSL_DATABASE_SCHEMA", "").strip(),
            "auth_rate_limit_key": os.environ.get("PSL_AUTH_RATE_LIMIT_KEY", "").strip()
            or secrets.token_urlsafe(32),
        }
        values.update(overrides)
        if values["port"] == 0:
            values["port"] = _free_loopback_port(values["host"])
        return cls(**values)


def _free_loopback_port(host: str) -> int:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as probe:
        probe.bind((host if host != "localhost" else "127.0.0.1", 0))
        return int(probe.getsockname()[1])


def ensure_safe_configuration(config: HarnessConfig) -> None:
    host = config.host.strip().casefold().strip("[]")
    if host not in LOOPBACK_HOSTS:
        raise UnsafeHarnessConfigurationError(
            "Refusing non-loopback HTTP target. Use a throwaway loopback backend only."
        )
    if config.environment.strip().casefold() != "test":
        raise UnsafeHarnessConfigurationError(
            "Multi-worker rate-limit harness requires PSL_ENVIRONMENT=test."
        )
    if config.database_schema.strip().casefold() not in ALLOWED_SCHEMAS:
        raise UnsafeHarnessConfigurationError(
            "Multi-worker rate-limit harness requires PSL_DATABASE_SCHEMA psl_ci or psl_integration."
        )
    if not config.auth_rate_limit_key.strip():
        raise UnsafeHarnessConfigurationError(
            "Multi-worker rate-limit harness requires a non-empty PSL_AUTH_RATE_LIMIT_KEY."
        )
    if config.workers < MIN_WORKERS:
        raise UnsafeHarnessConfigurationError(
            f"Multi-worker rate-limit harness requires at least {MIN_WORKERS} workers."
        )
    if config.max_attempts < 1 or config.window_seconds <= 0:
        raise UnsafeHarnessConfigurationError(
            "Multi-worker rate-limit harness requires a positive threshold and window."
        )

    try:
        database_url = make_url(config.database_url)
    except ArgumentError, ValueError:
        raise UnsafeHarnessConfigurationError(
            "Multi-worker rate-limit harness requires a PostgreSQL database URL."
        ) from None
    if database_url.get_backend_name() != "postgresql" or not database_url.database:
        raise UnsafeHarnessConfigurationError(
            "Multi-worker rate-limit harness requires a PostgreSQL database URL."
        )
    database_host = (database_url.host or "").strip().casefold().strip("[]")
    if database_host not in LOOPBACK_HOSTS:
        raise UnsafeHarnessConfigurationError(
            "Multi-worker rate-limit harness requires a loopback PostgreSQL host."
        )


def find_sensitive_values(text_value: str, *, secrets: Iterable[str]) -> list[str]:
    findings: list[str] = []
    if _IPV4_LITERAL.search(text_value):
        findings.append("ipv4 literal")
    if any(secret and secret in text_value for secret in secrets):
        findings.append("secret value")
    return findings


def percentile(samples: Sequence[float], percent: float) -> float:
    if not samples:
        return 0.0
    ordered = sorted(samples)
    rank = max(1, math.ceil(percent / 100 * len(ordered)))
    return float(ordered[min(rank, len(ordered)) - 1])


@dataclass(frozen=True)
class StatusOutcome:
    reached_auth: int
    throttled: int
    unavailable: int
    server_errors: int
    other: int
    status_counts: dict[int, int]


def classify_statuses(
    statuses: Iterable[int],
    *,
    reached_statuses: frozenset[int],
) -> StatusOutcome:
    counts = Counter(statuses)
    reached = sum(count for status, count in counts.items() if status in reached_statuses)
    throttled = counts.get(429, 0)
    unavailable = counts.get(503, 0)
    server_errors = sum(
        count for status, count in counts.items() if status >= 500 and status != 503
    )
    other = sum(counts.values()) - reached - throttled - unavailable - server_errors
    return StatusOutcome(
        reached_auth=reached,
        throttled=throttled,
        unavailable=unavailable,
        server_errors=server_errors,
        other=other,
        status_counts=dict(sorted(counts.items())),
    )


@dataclass(frozen=True)
class PhaseResult:
    name: str
    scope: str
    path: str
    total_requests: int
    reached_auth: int
    throttled: int
    unavailable: int
    server_errors: int
    other: int
    status_counts: dict[int, int]
    error_codes: dict[str, int]
    duration_seconds: float
    throughput_rps: float
    p50_ms: float
    p95_ms: float
    p99_ms: float
    expected_reached_statuses: list[int]

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "scope": self.scope,
            "path": self.path,
            "total_requests": self.total_requests,
            "reached_auth": self.reached_auth,
            "throttled": self.throttled,
            "unavailable": self.unavailable,
            "server_errors": self.server_errors,
            "other": self.other,
            "status_counts": {str(k): v for k, v in self.status_counts.items()},
            "error_codes": dict(self.error_codes),
            "duration_seconds": self.duration_seconds,
            "throughput_rps": self.throughput_rps,
            "p50_ms": self.p50_ms,
            "p95_ms": self.p95_ms,
            "p99_ms": self.p99_ms,
            "expected_reached_statuses": list(self.expected_reached_statuses),
        }


@dataclass
class ScenarioResult:
    topology: dict[str, Any]
    phases: dict[str, PhaseResult]
    counter_rows: list[dict[str, str]]
    artifact_paths: dict[str, str]
    verification_failures: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "topology": dict(self.topology),
            "phases": {name: phase.to_dict() for name, phase in self.phases.items()},
            "counter_rows": list(self.counter_rows),
            "artifact_paths": dict(self.artifact_paths),
            "verification_failures": list(self.verification_failures),
        }


def _log_config(log_path: Path) -> dict[str, Any]:
    del log_path  # workers inherit stdout/stderr; the path is documented for operators
    return {
        "version": 1,
        "disable_existing_loggers": False,
        "formatters": {
            "default": {
                "()": "uvicorn.logging.DefaultFormatter",
                "fmt": "%(levelprefix)s pid=%(process)d %(message)s",
                "use_colors": False,
            },
            "access": {
                "()": "uvicorn.logging.AccessFormatter",
                "fmt": "ACCESS pid=%(process)d status=%(status_code)s %(request_line)s",
                "use_colors": False,
            },
        },
        "handlers": {
            "default": {
                "class": "logging.StreamHandler",
                "formatter": "default",
                "stream": "ext://sys.stderr",
            },
            "access": {
                "class": "logging.StreamHandler",
                "formatter": "access",
                "stream": "ext://sys.stderr",
            },
        },
        "loggers": {
            "uvicorn": {"handlers": ["default"], "level": "WARNING", "propagate": False},
            "uvicorn.error": {"level": "WARNING"},
            "uvicorn.access": {"handlers": ["access"], "level": "INFO", "propagate": False},
        },
    }


class WorkerCluster:
    """Owns the Uvicorn supervisor process and its worker children."""

    def __init__(self, config: HarnessConfig, output_dir: Path) -> None:
        self.config = config
        self.output_dir = output_dir
        self.log_path = output_dir / "uvicorn-workers.log"
        self.log_config_path = output_dir / "uvicorn-log-config.json"
        self._process: subprocess.Popen[bytes] | None = None
        self._log_handle: Any = None

    def start(self) -> None:
        ensure_safe_configuration(self.config)
        self.output_dir.mkdir(parents=True, exist_ok=True)
        self.log_config_path.write_text(
            json.dumps(_log_config(self.log_path), indent=2), encoding="utf-8"
        )
        env = dict(os.environ)
        env.update(
            {
                "PSL_ENVIRONMENT": self.config.environment,
                "PSL_DATABASE_URL": self.config.database_url,
                "PSL_DATABASE_SCHEMA": self.config.database_schema,
                "PSL_AUTH_RATE_LIMIT_KEY": self.config.auth_rate_limit_key,
                "PSL_AUTH_RATE_LIMIT_MAX_ATTEMPTS": str(self.config.max_attempts),
                "PSL_AUTH_RATE_LIMIT_WINDOW_SECONDS": str(self.config.window_seconds),
                "PSL_EMAIL_PROVIDER": "local",
                "PSL_FRONTEND_BASE_URL": "http://localhost:5173",
                "PSL_DEBUG": "false",
                "PSL_SQL_ECHO": "false",
                "PYTHONUNBUFFERED": "1",
            }
        )
        command = [
            sys.executable,
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            self.config.host,
            "--port",
            str(self.config.port),
            "--workers",
            str(self.config.workers),
            "--log-config",
            str(self.log_config_path),
        ]
        self._log_handle = self.log_path.open("wb")
        self._process = subprocess.Popen(
            command,
            cwd=str(BACKEND_ROOT),
            env=env,
            stdout=self._log_handle,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
        )

    def ensure_running(self) -> None:
        if self._process is None:
            raise HarnessRuntimeError("worker cluster has not been started")
        exit_code = self._process.poll()
        if exit_code is not None:
            raise HarnessRuntimeError(
                f"uvicorn supervisor exited early with code {exit_code}; "
                f"see {self.log_path.name}: {self.log_tail()}"
            )

    def log_text(self) -> str:
        if self._log_handle is not None:
            self._log_handle.flush()
        if not self.log_path.is_file():
            return ""
        return self.log_path.read_text(encoding="utf-8", errors="replace")

    def log_tail(self, lines: int = 20) -> str:
        return "\n".join(self.log_text().splitlines()[-lines:])

    def observed_worker_pids(self) -> set[int]:
        pids: set[int] = set()
        for line in self.log_text().splitlines():
            match = _ACCESS_LINE.match(line.strip())
            if match:
                pids.add(int(match.group("pid")))
        return pids

    def stop(self) -> None:
        process = self._process
        if process is None:
            return
        try:
            if process.poll() is None:
                if sys.platform == "win32":
                    # Console control events (CTRL_BREAK) reach every process on the
                    # shared console, including the test runner, so Windows uses a
                    # forceful process-tree kill. The scenario has already finished
                    # and the throwaway schema has been cleaned up by this point.
                    subprocess.run(
                        ["taskkill", "/F", "/T", "/PID", str(process.pid)],
                        check=False,
                        capture_output=True,
                    )
                else:
                    process.send_signal(signal.SIGTERM)
                try:
                    process.wait(timeout=30)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=30)
        finally:
            self._process = None
            if self._log_handle is not None:
                self._log_handle.close()
                self._log_handle = None


@dataclass(frozen=True)
class _Observation:
    status: int
    elapsed_ms: float
    error_code: str | None


async def _send(
    client: httpx.AsyncClient,
    method: str,
    path: str,
    payload: dict[str, Any] | None,
) -> _Observation:
    started = time.perf_counter()
    response = await client.request(method, path, json=payload)
    elapsed_ms = (time.perf_counter() - started) * 1000
    error_code: str | None = None
    if response.status_code >= 400:
        try:
            body = response.json()
        except ValueError:
            body = None
        if isinstance(body, dict):
            error = body.get("error")
            if isinstance(error, dict) and isinstance(error.get("code"), str):
                error_code = error["code"]
            elif isinstance(body.get("code"), str):
                error_code = body["code"]
    return _Observation(status=response.status_code, elapsed_ms=elapsed_ms, error_code=error_code)


async def _burst(
    client: httpx.AsyncClient,
    *,
    name: str,
    scope: str,
    path: str,
    payload: dict[str, Any],
    count: int,
    reached_statuses: frozenset[int],
) -> PhaseResult:
    started = time.perf_counter()
    observations = await asyncio.gather(
        *(_send(client, "POST", path, payload) for _ in range(count))
    )
    duration = max(time.perf_counter() - started, 1e-9)
    outcome = classify_statuses(
        (observation.status for observation in observations),
        reached_statuses=reached_statuses,
    )
    latencies = [observation.elapsed_ms for observation in observations]
    error_codes = Counter(
        observation.error_code for observation in observations if observation.error_code
    )
    return PhaseResult(
        name=name,
        scope=scope,
        path=path,
        total_requests=count,
        reached_auth=outcome.reached_auth,
        throttled=outcome.throttled,
        unavailable=outcome.unavailable,
        server_errors=outcome.server_errors,
        other=outcome.other,
        status_counts=outcome.status_counts,
        error_codes=dict(sorted(error_codes.items())),
        duration_seconds=round(duration, 6),
        throughput_rps=round(count / duration, 3),
        p50_ms=round(percentile(latencies, 50), 3),
        p95_ms=round(percentile(latencies, 95), 3),
        p99_ms=round(percentile(latencies, 99), 3),
        expected_reached_statuses=sorted(reached_statuses),
    )


async def _wait_until_ready(client: httpx.AsyncClient, cluster: WorkerCluster) -> None:
    deadline = time.monotonic() + cluster.config.startup_timeout_seconds
    last_error = "no response"
    while time.monotonic() < deadline:
        cluster.ensure_running()
        try:
            response = await client.get(HEALTH_PATH, timeout=2.0)
        except httpx.HTTPError as exc:
            last_error = type(exc).__name__
        else:
            if response.status_code == 200:
                return
            last_error = f"status {response.status_code}"
        await asyncio.sleep(0.25)
    raise HarnessRuntimeError(
        f"workers did not become ready within {cluster.config.startup_timeout_seconds}s "
        f"({last_error}); log tail: {cluster.log_tail()}"
    )


async def _discover_workers(client: httpx.AsyncClient, cluster: WorkerCluster) -> set[int]:
    deadline = time.monotonic() + 20.0
    probes = cluster.config.workers * 8
    while True:
        await asyncio.gather(*(client.get(HEALTH_PATH) for _ in range(probes)))
        pids = cluster.observed_worker_pids()
        if len(pids) >= cluster.config.workers or time.monotonic() >= deadline:
            return pids
        await asyncio.sleep(0.2)


def _counters_table(config: HarnessConfig) -> str:
    return f"{quote_postgres_identifier(config.database_schema)}.auth_rate_limit_counters"


async def _expire_window(connection: AsyncConnection, config: HarnessConfig, scope: str) -> None:
    await connection.execute(
        text(
            f"UPDATE {_counters_table(config)} "
            "SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' "
            "WHERE scope = :scope"
        ),
        {"scope": scope},
    )
    await connection.commit()


async def _counter_rows(connection: AsyncConnection, config: HarnessConfig) -> list[dict[str, str]]:
    result = await connection.execute(
        text(
            f"SELECT scope, client_key_hash FROM {_counters_table(config)} "
            "WHERE scope IN (:login, :reset) ORDER BY scope, client_key_hash"
        ),
        {"login": LOGIN_SCOPE, "reset": PASSWORD_RESET_SCOPE},
    )
    return [{"scope": str(scope), "client_key_hash": str(hashed)} for scope, hashed in result]


async def _cleanup_counters(connection: AsyncConnection, config: HarnessConfig) -> None:
    await connection.execute(
        text(f"DELETE FROM {_counters_table(config)} WHERE scope IN (:login, :reset)"),
        {"login": LOGIN_SCOPE, "reset": PASSWORD_RESET_SCOPE},
    )
    await connection.commit()


def _app_role(config: HarnessConfig) -> str:
    username = make_url(config.database_url).username or ""
    return quote_postgres_identifier(username)


async def _begin_storage_outage(connection: AsyncConnection, config: HarnessConfig) -> None:
    await connection.execute(text(f"ALTER ROLE {_app_role(config)} NOLOGIN"))
    await connection.commit()
    await connection.execute(
        text(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            "WHERE datname = current_database() AND pid <> pg_backend_pid() "
            "AND backend_type = 'client backend'"
        )
    )
    await connection.commit()


async def _end_storage_outage(connection: AsyncConnection, config: HarnessConfig) -> None:
    await connection.execute(text(f"ALTER ROLE {_app_role(config)} LOGIN"))
    await connection.commit()


async def _run(config: HarnessConfig, output_dir: Path) -> ScenarioResult:
    login_payload = {"identifier": PROBE_IDENTIFIER, "password": PROBE_PASSWORD}
    reset_payload = {"email": PROBE_EMAIL}
    login_reached = frozenset({401})
    reset_reached = frozenset({202})

    cluster = WorkerCluster(config, output_dir)
    engine: AsyncEngine = create_async_engine(config.database_url, pool_pre_ping=True)
    phases: dict[str, PhaseResult] = {}
    topology: dict[str, Any] = {
        "workers_configured": config.workers,
        "target": f"loopback:{config.port}",
        "database_schema": config.database_schema,
        "max_attempts": config.max_attempts,
        "window_seconds": config.window_seconds,
        "burst_size": config.burst_size,
        "python_version": platform.python_version(),
        "uvicorn_version": uvicorn.__version__,
        "platform": platform.system(),
        "rollover_mechanism": ROLLOVER_MECHANISM,
        "storage_outage_mechanism": STORAGE_OUTAGE_MECHANISM,
    }
    counter_rows: list[dict[str, str]] = []
    limits = httpx.Limits(
        max_connections=config.burst_size, max_keepalive_connections=config.burst_size
    )
    try:
        async with engine.connect() as connection:
            version = await connection.execute(text("SELECT version()"))
            topology["postgres_version"] = str(version.scalar_one())
            await _cleanup_counters(connection, config)

        cluster.start()
        async with httpx.AsyncClient(
            base_url=config.base_url,
            timeout=config.request_timeout_seconds,
            limits=limits,
        ) as client:
            await _wait_until_ready(client, cluster)
            await _discover_workers(client, cluster)

            phases["login_burst"] = await _burst(
                client,
                name="login_burst",
                scope=LOGIN_SCOPE,
                path=LOGIN_PATH,
                payload=login_payload,
                count=config.burst_size,
                reached_statuses=login_reached,
            )
            phases["password_reset_burst"] = await _burst(
                client,
                name="password_reset_burst",
                scope=PASSWORD_RESET_SCOPE,
                path=PASSWORD_RESET_PATH,
                payload=reset_payload,
                count=config.burst_size,
                reached_statuses=reset_reached,
            )
            phases["login_exhausted_recheck"] = await _burst(
                client,
                name="login_exhausted_recheck",
                scope=LOGIN_SCOPE,
                path=LOGIN_PATH,
                payload=login_payload,
                count=config.workers,
                reached_statuses=login_reached,
            )

            async with engine.connect() as connection:
                await _expire_window(connection, config, LOGIN_SCOPE)
            phases["login_after_rollover"] = await _burst(
                client,
                name="login_after_rollover",
                scope=LOGIN_SCOPE,
                path=LOGIN_PATH,
                payload=login_payload,
                count=config.burst_size,
                reached_statuses=login_reached,
            )

            async with engine.connect() as connection:
                await _begin_storage_outage(connection, config)
                try:
                    phases["login_during_storage_outage"] = await _burst(
                        client,
                        name="login_during_storage_outage",
                        scope=LOGIN_SCOPE,
                        path=LOGIN_PATH,
                        payload=login_payload,
                        count=config.workers * 2,
                        reached_statuses=login_reached,
                    )
                finally:
                    await _end_storage_outage(connection, config)
                await _expire_window(connection, config, LOGIN_SCOPE)

            phases["login_after_recovery"] = await _burst(
                client,
                name="login_after_recovery",
                scope=LOGIN_SCOPE,
                path=LOGIN_PATH,
                payload=login_payload,
                count=config.burst_size,
                reached_statuses=login_reached,
            )

            cluster.ensure_running()

        async with engine.connect() as connection:
            counter_rows = await _counter_rows(connection, config)
            await _cleanup_counters(connection, config)
    finally:
        cluster.stop()
        await engine.dispose()

    topology["worker_pids_observed"] = sorted(cluster.observed_worker_pids())
    result = ScenarioResult(
        topology=topology,
        phases=phases,
        counter_rows=counter_rows,
        artifact_paths={
            "worker_log": str(cluster.log_path),
            "log_config": str(cluster.log_config_path),
        },
    )
    result.verification_failures = verify_scenario_result(result, config)
    _write_artifacts(result, output_dir)
    return result


def verify_scenario_result(result: ScenarioResult, config: HarnessConfig) -> list[str]:
    failures: list[str] = []
    pids = result.topology.get("worker_pids_observed", [])
    if len(set(pids)) < MIN_WORKERS:
        failures.append(f"only {len(set(pids))} worker process(es) served traffic")

    def expect_shared_allowance(name: str) -> None:
        phase = result.phases.get(name)
        if phase is None:
            failures.append(f"{name}: phase missing")
            return
        if phase.reached_auth != config.max_attempts:
            failures.append(
                f"{name}: {phase.reached_auth} requests reached auth, "
                f"expected exactly {config.max_attempts}"
            )
        if phase.throttled != phase.total_requests - config.max_attempts:
            failures.append(f"{name}: throttled {phase.throttled} of {phase.total_requests}")
        if phase.unavailable or phase.server_errors or phase.other:
            failures.append(
                f"{name}: unavailable={phase.unavailable} server_errors={phase.server_errors} "
                f"other={phase.other}"
            )

    expect_shared_allowance("login_burst")
    expect_shared_allowance("password_reset_burst")
    expect_shared_allowance("login_after_rollover")
    expect_shared_allowance("login_after_recovery")

    recheck = result.phases.get("login_exhausted_recheck")
    if recheck is None or recheck.throttled != recheck.total_requests:
        failures.append("login_exhausted_recheck: exhausted window let requests through")

    outage = result.phases.get("login_during_storage_outage")
    if outage is None:
        failures.append("login_during_storage_outage: phase missing")
    else:
        if outage.unavailable != outage.total_requests:
            failures.append(
                f"login_during_storage_outage: {outage.unavailable} of {outage.total_requests} "
                "requests failed closed with 503"
            )
        if outage.error_codes.get("auth_rate_limiter_unavailable", 0) != outage.total_requests:
            failures.append("login_during_storage_outage: unexpected error codes")

    for row in result.counter_rows:
        if not row["client_key_hash"].startswith("hmac-sha256:"):
            failures.append("counter row stores a non-HMAC client key")
            break
    return failures


def _summary_markdown(result: ScenarioResult) -> str:
    topology = result.topology
    lines = [
        "# Multi-worker auth rate-limit scenario",
        "",
        f"- Workers configured: {topology.get('workers_configured')}",
        f"- Worker processes observed serving traffic: "
        f"{len(topology.get('worker_pids_observed', []))}",
        f"- Target: {topology.get('target')} (loopback only)",
        f"- PostgreSQL: {topology.get('postgres_version')}",
        f"- Schema: {topology.get('database_schema')}",
        f"- Threshold: {topology.get('max_attempts')} attempts per "
        f"{topology.get('window_seconds')}s fixed window",
        f"- Burst size: {topology.get('burst_size')} concurrent requests",
        f"- Python {topology.get('python_version')}, Uvicorn {topology.get('uvicorn_version')}, "
        f"{topology.get('platform')}",
        f"- Rollover mechanism: {topology.get('rollover_mechanism')}",
        f"- Storage outage mechanism: {topology.get('storage_outage_mechanism')}",
        "",
        "| Phase | Scope | Requests | Reached auth | 429 | 503 | 5xx | Throughput (req/s) "
        "| p50 ms | p95 ms | p99 ms |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for phase in result.phases.values():
        lines.append(
            f"| {phase.name} | {phase.scope} | {phase.total_requests} | {phase.reached_auth} "
            f"| {phase.throttled} | {phase.unavailable} | {phase.server_errors} "
            f"| {phase.throughput_rps} | {phase.p50_ms} | {phase.p95_ms} | {phase.p99_ms} |"
        )
    lines.append("")
    if result.verification_failures:
        lines.append("## Verification failures")
        lines.extend(f"- {failure}" for failure in result.verification_failures)
    else:
        lines.append("All verification checks passed.")
    lines.append("")
    return "\n".join(lines)


def _write_artifacts(result: ScenarioResult, output_dir: Path) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    result_path = output_dir / "multiworker-rate-limit.json"
    summary_path = output_dir / "multiworker-rate-limit-summary.md"
    result.artifact_paths["result_json"] = str(result_path)
    result.artifact_paths["summary_markdown"] = str(summary_path)
    result_path.write_text(json.dumps(result.to_dict(), indent=2), encoding="utf-8")
    summary_path.write_text(_summary_markdown(result), encoding="utf-8")


def run_scenario(config: HarnessConfig, *, output_dir: Path) -> ScenarioResult:
    ensure_safe_configuration(config)
    return asyncio.run(_run(config, output_dir))


def _parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Loopback-only multi-worker authentication rate-limit verification. "
            "Reads PSL_ENVIRONMENT, PSL_DATABASE_URL, PSL_DATABASE_SCHEMA, and optional "
            "PSL_AUTH_RATE_LIMIT_KEY from the environment."
        )
    )
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=None)
    parser.add_argument("--max-attempts", type=int, default=None)
    parser.add_argument("--window-seconds", type=float, default=None)
    parser.add_argument("--port", type=int, default=None)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    overrides: dict[str, Any] = {}
    if args.workers is not None:
        overrides["workers"] = args.workers
    if args.max_attempts is not None:
        overrides["max_attempts"] = args.max_attempts
    if args.window_seconds is not None:
        overrides["window_seconds"] = args.window_seconds
    if args.port is not None:
        overrides["port"] = args.port
    config = HarnessConfig.from_env(**overrides)
    try:
        ensure_safe_configuration(config)
    except UnsafeHarnessConfigurationError as exc:
        raise SystemExit(str(exc)) from None

    result = run_scenario(config, output_dir=args.output_dir)
    print(_summary_markdown(result))
    secrets_to_check = (config.auth_rate_limit_key, PROBE_PASSWORD)
    leaks = [
        f"{name}: {', '.join(findings)}"
        for name, path in result.artifact_paths.items()
        if (
            findings := find_sensitive_values(
                Path(path).read_text(encoding="utf-8"), secrets=secrets_to_check
            )
        )
    ]
    for leak in leaks:
        print(f"privacy check failed for {leak}")
    return 0 if not result.verification_failures and not leaks else 1


if __name__ == "__main__":
    raise SystemExit(main())
