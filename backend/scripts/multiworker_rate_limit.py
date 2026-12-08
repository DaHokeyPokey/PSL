"""Loopback-only multi-worker authentication rate-limit verification harness (issue #70).

The harness starts several independent Uvicorn worker processes for the PSL API
against a throwaway PostgreSQL database, drives concurrent authentication bursts
through them, and records correctness plus performance evidence. It refuses any
non-loopback HTTP or database target, any database other than the throwaway
``psl_ci``/``psl_integration`` names, and never runs outside ``PSL_ENVIRONMENT=test``.

Safety model:

- The operator connection (``PSL_DATABASE_URL``) creates a dedicated, run-scoped
  worker role. Workers connect as that role with a generated password. The
  storage-outage phase disables and reconnects only that role, and the role is
  dropped at the end of the run.
- Counter cleanup, window rollover, and row inspection touch only the probe's
  own HMAC client keys for the two probed scopes.
- Worker processes receive an allowlisted environment: OS essentials plus the
  ``PSL_*`` variables the scenario needs. No other inherited variables or
  secrets are forwarded, and the limiter key is generated per run.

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
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from collections import Counter
from collections.abc import AsyncIterator, Callable, Iterable, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

import httpx
import uvicorn
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from app.core.config import IGNORE_LOCAL_ENV_FILE_VARIABLE, quote_postgres_identifier
from app.core.security import hash_shared_correlation_value
from app.modules.auth.dependencies import LOGIN_IDENTIFIER_RATE_LIMIT_MAX_ATTEMPTS

BACKEND_ROOT = Path(__file__).resolve().parents[1]
LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
ALLOWED_SCHEMAS = frozenset({"psl_ci", "psl_integration"})
ALLOWED_DATABASES = frozenset({"psl_ci", "psl_integration"})
DEFAULT_WORKERS = 4
MIN_WORKERS = 2
DEFAULT_MAX_ATTEMPTS = 5
DEFAULT_WINDOW_SECONDS = 60.0
DEFAULT_BURST_MULTIPLIER = 2
WORKER_ROLE_PREFIX = "psl_mw_"

LOGIN_PATH = "/api/v1/auth/login"
PASSWORD_RESET_PATH = "/api/v1/auth/password-reset/request"
HEALTH_PATH = "/healthz"
LOGIN_SCOPE = "auth.login"
LOGIN_IDENTIFIER_SCOPE = "auth.login_identifier"
PASSWORD_RESET_SCOPE = "auth.password_reset_request"
PASSWORD_RESET_EMAIL_SCOPE = "auth.password_reset_email"
PASSWORD_RESET_EMAIL_DAILY_SCOPE = "auth.password_reset_email_daily"
PROBE_IDENTIFIER = "multiworker-rate-limit-probe"
PROBE_PASSWORD = "multiworker-probe-credential-never-valid"
PROBE_EMAIL = "multiworker-rate-limit-probe@example.test"
AUTH_BURST_PHASES = ("login_burst", "password_reset_burst")
WARM_UP_ROUNDS = 5
WARM_UP_TIMEOUT_SECONDS = 5.0
KEEP_ALIVE_SECONDS = 120

ROLLOVER_MECHANISM = "database expires_at boundary"
STORAGE_OUTAGE_MECHANISM = (
    "ALTER ROLE <dedicated worker role> NOLOGIN plus pg_terminate_backend() of that role's "
    "connections only; restored with ALTER ROLE <dedicated worker role> LOGIN; role dropped "
    "at the end of the run"
)

# Environment variables forwarded from the parent to worker processes. Everything else,
# including every other PSL_* variable, is withheld.
INHERITED_ENVIRONMENT_ALLOWLIST = (
    "PATH",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HOME",
    "USERPROFILE",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "PYTHONIOENCODING",
)

# Uvicorn renders %(status_code)s as "<code> <reason phrase>", so the phrase is optional here.
_ACCESS_LINE = re.compile(
    r"^ACCESS pid=(?P<pid>\d+) status=(?P<status>\d+)(?: [A-Za-z'-]+)*"
    r" (?P<method>[A-Z]+) (?P<path>/\S*) HTTP/"
)
_IPV4_LITERAL = re.compile(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])")
# Uncompressed addresses need at least three colon-separated groups (so clock times and
# ISO timestamps never match); compressed forms must contain "::" next to a hex group.
_IPV6_LITERAL = re.compile(
    r"(?<![0-9A-Za-z:.])(?:"
    r"(?:[0-9A-Fa-f]{1,4}:){3,7}[0-9A-Fa-f]{1,4}"
    r"|(?:[0-9A-Fa-f]{1,4}:){1,6}:(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4}){0,5})?"
    r"|::(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4}){0,6})"
    r")(?![0-9A-Za-z])"
)
REDACTED_SECRET = "[redacted]"
REDACTED_ADDRESS = "[redacted-ip]"
# Written as the entire content of any artifact that still fails the privacy scan after
# redaction, so an unsafe file can never reach the uploaded CI artifact.
WITHHELD_MARKER = "[withheld]"
_ROLE_PASSWORD_PATTERN = re.compile(r"^[A-Za-z0-9_-]+$")
_EXPECTED_ERROR_CODES = {429: "rate_limit_exceeded", 503: "auth_rate_limiter_unavailable"}
_LIMITER_ERROR_CODES = frozenset(_EXPECTED_ERROR_CODES.values())
_TERMINATE_ROLE_BACKENDS = (
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
    "WHERE usename = :role_name AND pid <> pg_backend_pid()"
)


class UnsafeHarnessConfigurationError(RuntimeError):
    """Raised before any process or database access when the target is not isolated."""


class HarnessRuntimeError(RuntimeError):
    """Raised when the worker cluster or a scenario phase cannot complete."""


class SqlConnection(Protocol):
    async def execute(self, statement: Any, parameters: Any = None) -> Any: ...

    async def commit(self) -> None: ...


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

    @property
    def probe_client_host(self) -> str:
        """Client address the server sees for loopback requests from this harness."""
        return "::1" if ":" in self.host else "127.0.0.1"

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
            # Always a fresh test-only key; an inherited PSL_AUTH_RATE_LIMIT_KEY is ignored.
            "auth_rate_limit_key": secrets.token_urlsafe(32),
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
    # Every login phase reuses one probe identifier; at or above the per-account cap (#338)
    # the login counts would measure that cap instead of the per-address limit.
    if config.max_attempts >= LOGIN_IDENTIFIER_RATE_LIMIT_MAX_ATTEMPTS:
        raise UnsafeHarnessConfigurationError(
            "Multi-worker rate-limit harness requires a login threshold below the fixed "
            f"per-account sign-in cap of {LOGIN_IDENTIFIER_RATE_LIMIT_MAX_ATTEMPTS} "
            "(auth.login_identifier)."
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
    if database_url.database.strip().casefold() not in ALLOWED_DATABASES:
        raise UnsafeHarnessConfigurationError(
            "Multi-worker rate-limit harness requires a throwaway PostgreSQL database named "
            "psl_ci or psl_integration; it creates and drops roles and disconnects sessions."
        )


def operator_role_name(config: HarnessConfig) -> str:
    return make_url(config.database_url).username or ""


def probe_client_key_hash(config: HarnessConfig, scope: str) -> str:
    hashed = hash_shared_correlation_value(
        config.probe_client_host,
        purpose=f"{scope}-rate-limit-ip",
        key=config.auth_rate_limit_key,
    )
    assert hashed is not None
    return hashed


def probe_identifier_key_hash(config: HarnessConfig) -> str:
    """The key of the probe's per-identifier login counter (#338), which every login phase
    also spends; PROBE_IDENTIFIER is already normalised the way LoginRequest does it."""
    hashed = hash_shared_correlation_value(
        PROBE_IDENTIFIER,
        purpose=f"{LOGIN_IDENTIFIER_SCOPE}-rate-limit-identifier",
        key=config.auth_rate_limit_key,
    )
    assert hashed is not None
    return hashed


def probe_email_key_hash(config: HarnessConfig) -> str:
    """The key of the probe's per-email reset counters (#536), which the reset phase also
    spends; PROBE_EMAIL is already normalised the way PasswordResetRequest does it."""
    hashed = hash_shared_correlation_value(
        PROBE_EMAIL,
        purpose=f"{PASSWORD_RESET_EMAIL_SCOPE}-rate-limit-email",
        key=config.auth_rate_limit_key,
    )
    assert hashed is not None
    return hashed


def find_sensitive_values(text_value: str, *, secrets: Iterable[str]) -> list[str]:
    findings: list[str] = []
    if _IPV4_LITERAL.search(text_value):
        findings.append("ipv4 literal")
    if _IPV6_LITERAL.search(text_value):
        findings.append("ipv6 literal")
    if any(secret and secret in text_value for secret in secrets):
        findings.append("secret value")
    return findings


def redact_sensitive_values(text_value: str, *, secrets: Iterable[str]) -> str:
    """Mask every configured secret and every IP literal so free-text diagnostics (exception
    messages, SQL statement echoes, worker log lines) can be recorded and published."""
    redacted = text_value
    for secret in sorted((s for s in secrets if s), key=len, reverse=True):
        redacted = redacted.replace(secret, REDACTED_SECRET)
    redacted = _IPV6_LITERAL.sub(REDACTED_ADDRESS, redacted)
    return _IPV4_LITERAL.sub(REDACTED_ADDRESS, redacted)


def describe_error(error: BaseException, *, secrets: Iterable[str]) -> str:
    """Type name plus redacted message; SQLAlchemy errors echo the failing statement, which
    for CREATE ROLE includes the generated password."""
    return f"{type(error).__name__}: {redact_sensitive_values(str(error), secrets=secrets)}"


def percentile(samples: Sequence[float], percent: float) -> float:
    if not samples:
        return 0.0
    ordered = sorted(samples)
    rank = max(1, math.ceil(percent / 100 * len(ordered)))
    return float(ordered[min(rank, len(ordered)) - 1])


@dataclass(frozen=True)
class AccessLine:
    pid: int
    status: int
    method: str
    path: str


def parse_access_log(log_text: str) -> list[AccessLine]:
    lines: list[AccessLine] = []
    for raw in log_text.splitlines():
        match = _ACCESS_LINE.match(raw.strip())
        if match:
            lines.append(
                AccessLine(
                    pid=int(match.group("pid")),
                    status=int(match.group("status")),
                    method=match.group("method"),
                    path=match.group("path"),
                )
            )
    return lines


def worker_pids_for_path(lines: Iterable[AccessLine], path: str) -> set[int]:
    return {line.pid for line in lines if line.path == path}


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
    # "<status>:<error code or ->" per response, so a 429 and the code it carried are
    # verified together rather than as two independent totals.
    response_codes: dict[str, int]
    duration_seconds: float
    throughput_rps: float
    p50_ms: float
    p95_ms: float
    p99_ms: float
    expected_reached_statuses: list[int]
    worker_pids: list[int]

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
            "response_codes": dict(self.response_codes),
            "duration_seconds": self.duration_seconds,
            "throughput_rps": self.throughput_rps,
            "p50_ms": self.p50_ms,
            "p95_ms": self.p95_ms,
            "p99_ms": self.p99_ms,
            "expected_reached_statuses": list(self.expected_reached_statuses),
            "worker_pids": list(self.worker_pids),
        }


@dataclass
class ScenarioResult:
    topology: dict[str, Any]
    phases: dict[str, PhaseResult]
    counter_rows: list[dict[str, str]]
    artifact_paths: dict[str, str]
    verification_failures: list[str] = field(default_factory=list)
    privacy_findings: dict[str, list[str]] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "topology": dict(self.topology),
            "phases": {name: phase.to_dict() for name, phase in self.phases.items()},
            "counter_rows": list(self.counter_rows),
            # Portable: filenames next to this JSON, never absolute or staging paths.
            "artifact_paths": {name: Path(path).name for name, path in self.artifact_paths.items()},
            "verification_failures": list(self.verification_failures),
            "privacy_findings": {k: list(v) for k, v in self.privacy_findings.items()},
        }


def _log_config() -> dict[str, Any]:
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


def build_worker_environment(
    config: HarnessConfig,
    *,
    worker_database_url: str,
    parent_env: Mapping[str, str],
) -> dict[str, str]:
    env = {name: parent_env[name] for name in INHERITED_ENVIRONMENT_ALLOWLIST if name in parent_env}
    env.update(
        {
            "PSL_ENVIRONMENT": config.environment,
            # Workers must not read backend/.env for anything left unset here.
            IGNORE_LOCAL_ENV_FILE_VARIABLE: "1",
            "PSL_DATABASE_URL": worker_database_url,
            "PSL_DATABASE_SCHEMA": config.database_schema,
            "PSL_AUTH_RATE_LIMIT_KEY": config.auth_rate_limit_key,
            "PSL_AUTH_RATE_LIMIT_MAX_ATTEMPTS": str(config.max_attempts),
            "PSL_AUTH_RATE_LIMIT_WINDOW_SECONDS": str(config.window_seconds),
            "PSL_EMAIL_PROVIDER": "local",
            "PSL_FRONTEND_BASE_URL": "http://localhost:5173",
            "PSL_DEBUG": "false",
            "PSL_SQL_ECHO": "false",
            "PYTHONUNBUFFERED": "1",
        }
    )
    return env


class WorkerCluster:
    """Owns the Uvicorn supervisor process and its worker children."""

    def __init__(self, config: HarnessConfig, staging_dir: Path, worker_database_url: str) -> None:
        """``staging_dir`` must not be the published output directory: the worker log is
        written here unsanitized while the run is live and only a verified copy is
        published by ``_write_artifacts``."""
        self.config = config
        self.staging_dir = staging_dir
        self.worker_database_url = worker_database_url
        self.log_path = staging_dir / "uvicorn-workers.log"
        self.log_config_path = staging_dir / "uvicorn-log-config.json"
        self._process: subprocess.Popen[bytes] | None = None
        self._log_handle: Any = None

    def start(self) -> None:
        ensure_safe_configuration(self.config)
        self.staging_dir.mkdir(parents=True, exist_ok=True)
        self.log_config_path.write_text(json.dumps(_log_config(), indent=2), encoding="utf-8")
        env = build_worker_environment(
            self.config,
            worker_database_url=self.worker_database_url,
            parent_env=os.environ,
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
            "--timeout-keep-alive",
            str(KEEP_ALIVE_SECONDS),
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

    def log_offset(self) -> int:
        return len(self.log_text())

    def access_lines_since(self, offset: int) -> list[AccessLine]:
        return parse_access_log(self.log_text()[offset:])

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
    try:
        response = await client.request(method, path, json=payload)
    except httpx.HTTPError as exc:
        # A request that never gets a response is evidence, not an abort: record it with
        # status 0 so the phase fails verification and the artifacts show what happened.
        elapsed_ms = (time.perf_counter() - started) * 1000
        return _Observation(
            status=0,
            elapsed_ms=elapsed_ms,
            error_code=f"transport_error:{type(exc).__name__}",
        )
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


def pair_response_codes(observations: Iterable[_Observation]) -> dict[str, int]:
    """Count (status, error code) pairs per response; "-" marks a response without a code."""
    pairs = Counter(
        f"{observation.status}:{observation.error_code or '-'}" for observation in observations
    )
    return dict(sorted(pairs.items()))


def response_contract_violations(phase: PhaseResult) -> list[str]:
    """Every 429 must carry rate_limit_exceeded and every 503 auth_rate_limiter_unavailable
    on that same response, and no other response may carry either limiter code."""
    violations: list[str] = []
    for pair, count in phase.response_codes.items():
        status_text, _, code = pair.partition(":")
        status = int(status_text)
        expected = _EXPECTED_ERROR_CODES.get(status)
        if expected is not None and code != expected:
            violations.append(f"{phase.name}: {count} response(s) {pair} did not carry {expected}")
        elif expected is None and code in _LIMITER_ERROR_CODES:
            violations.append(f"{phase.name}: {count} response(s) {pair} carried a limiter code")
    return violations


def build_http_client(config: HarnessConfig, *, limits: httpx.Limits) -> httpx.AsyncClient:
    """Direct loopback transport only. ``trust_env=False`` stops HTTPX from honouring
    HTTP_PROXY/ALL_PROXY, which would otherwise carry the "loopback" traffic through an
    external proxy whenever NO_PROXY lacks a localhost exemption."""
    return httpx.AsyncClient(
        base_url=config.base_url,
        timeout=config.request_timeout_seconds,
        limits=limits,
        trust_env=False,
    )


def sensitive_values(config: HarnessConfig, *, role_password: str) -> tuple[str, ...]:
    """Everything that must never appear in a recorded diagnostic or published artifact:
    the per-run limiter key, the probe credential, the worker role's password, and the
    operator's database URL and password (database exceptions echo the DSN)."""
    operator_url = make_url(config.database_url)
    values = [config.auth_rate_limit_key, PROBE_PASSWORD, role_password, config.database_url]
    if operator_url.password:
        values.append(str(operator_url.password))
    return tuple(value for value in values if value)


async def _await_phase_access_lines(
    cluster: WorkerCluster, *, offset: int, path: str, expected: int, timeout: float = 5.0
) -> list[AccessLine]:
    deadline = time.monotonic() + timeout
    while True:
        lines = [line for line in cluster.access_lines_since(offset) if line.path == path]
        if len(lines) >= expected or time.monotonic() >= deadline:
            return lines
        await asyncio.sleep(0.05)


async def _burst(
    pool: _PinnedPool,
    cluster: WorkerCluster,
    *,
    name: str,
    scope: str,
    path: str,
    payload: dict[str, Any],
    count: int,
    reached_statuses: frozenset[int],
) -> PhaseResult:
    offset = cluster.log_offset()
    started = time.perf_counter()
    observations = await asyncio.gather(
        *(_send(pool.client(index), "POST", path, payload) for index in range(count))
    )
    duration = max(time.perf_counter() - started, 1e-9)
    access_lines = await _await_phase_access_lines(
        cluster, offset=offset, path=path, expected=count
    )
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
        response_codes=pair_response_codes(observations),
        duration_seconds=round(duration, 6),
        throughput_rps=round(count / duration, 3),
        p50_ms=round(percentile(latencies, 50), 3),
        p95_ms=round(percentile(latencies, 95), 3),
        p99_ms=round(percentile(latencies, 99), 3),
        expected_reached_statuses=sorted(reached_statuses),
        worker_pids=sorted(worker_pids_for_path(access_lines, path)),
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


@dataclass(frozen=True)
class WarmUpStats:
    worker_pids: frozenset[int]
    rounds: int
    unanswered: int


class _PinnedPool:
    """One single-connection HTTP client per burst slot, established one connection at a
    time. A worker that wakes for a readable listening socket accepts every queued
    connection in one go (asyncio drains up to backlog + 1 per wake-up), so connections
    opened concurrently all land on whichever worker wakes first; opening them serially
    gives every accept its own wake-up. A round is kept only when every connection was
    answered and at least MIN_WORKERS distinct workers answered; otherwise every
    connection is closed and the round repeats with brand-new connections. Health-check
    PIDs seen here are never multi-worker evidence; only protected auth requests count."""

    def __init__(
        self,
        config: HarnessConfig,
        *,
        client_factory: Callable[[], httpx.AsyncClient] | None = None,
    ) -> None:
        self.config = config
        self._factory = client_factory or self._default_client
        self._clients: list[httpx.AsyncClient] = []

    def _default_client(self) -> httpx.AsyncClient:
        return build_http_client(
            self.config,
            limits=httpx.Limits(
                max_connections=1,
                max_keepalive_connections=1,
                keepalive_expiry=KEEP_ALIVE_SECONDS,
            ),
        )

    def client(self, index: int) -> httpx.AsyncClient:
        if not self._clients:
            raise HarnessRuntimeError("pinned connection pool has not been established")
        return self._clients[index % len(self._clients)]

    async def aclose(self) -> None:
        clients, self._clients = self._clients, []
        for client in clients:
            await client.aclose()

    async def establish(self, cluster: WorkerCluster) -> WarmUpStats:
        size = self.config.burst_size
        unanswered_total = 0
        last_pids: set[int] = set()
        for round_number in range(1, WARM_UP_ROUNDS + 1):
            await self.aclose()
            self._clients = [self._factory() for _ in range(size)]
            offset = cluster.log_offset()
            unanswered = 0
            for client in self._clients:
                try:
                    response = await client.get(HEALTH_PATH, timeout=WARM_UP_TIMEOUT_SECONDS)
                except httpx.HTTPError:
                    unanswered += 1
                    continue
                if response.status_code != 200:
                    unanswered += 1
            unanswered_total += unanswered
            lines = await _await_phase_access_lines(
                cluster, offset=offset, path=HEALTH_PATH, expected=size - unanswered, timeout=2.0
            )
            last_pids = worker_pids_for_path(lines, HEALTH_PATH)
            if unanswered == 0 and len(last_pids) >= MIN_WORKERS:
                return WarmUpStats(frozenset(last_pids), round_number, unanswered_total)
        raise HarnessRuntimeError(
            f"could not pin {size} connections across at least {MIN_WORKERS} workers in "
            f"{WARM_UP_ROUNDS} rounds (last round answered by {len(last_pids)} worker(s), "
            f"{unanswered_total} unanswered connection(s) in total); log tail: "
            f"{cluster.log_tail()}"
        )


def _counters_table(config: HarnessConfig) -> str:
    return f"{quote_postgres_identifier(config.database_schema)}.auth_rate_limit_counters"


def _probe_rows_params(config: HarnessConfig) -> dict[str, str]:
    return {
        "login_scope": LOGIN_SCOPE,
        "login_hash": probe_client_key_hash(config, LOGIN_SCOPE),
        "identifier_scope": LOGIN_IDENTIFIER_SCOPE,
        "identifier_hash": probe_identifier_key_hash(config),
        "reset_scope": PASSWORD_RESET_SCOPE,
        "reset_hash": probe_client_key_hash(config, PASSWORD_RESET_SCOPE),
        "reset_email_scope": PASSWORD_RESET_EMAIL_SCOPE,
        "reset_email_daily_scope": PASSWORD_RESET_EMAIL_DAILY_SCOPE,
        "reset_email_hash": probe_email_key_hash(config),
    }


_LOGIN_ROWS_PREDICATE = (
    "(scope = :login_scope AND client_key_hash = :login_hash) "
    "OR (scope = :identifier_scope AND client_key_hash = :identifier_hash)"
)
_PROBE_ROWS_PREDICATE = (
    f"({_LOGIN_ROWS_PREDICATE} OR (scope = :reset_scope AND client_key_hash = :reset_hash) "
    "OR (scope IN (:reset_email_scope, :reset_email_daily_scope) "
    "AND client_key_hash = :reset_email_hash))"
)


async def _expire_login_windows(connection: AsyncConnection, config: HarnessConfig) -> None:
    """Roll the probe's per-address and per-identifier login windows over together, so each
    login phase starts with both allowances."""
    await connection.execute(
        text(
            f"UPDATE {_counters_table(config)} "
            "SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' "
            f"WHERE {_LOGIN_ROWS_PREDICATE}"
        ),
        {
            "login_scope": LOGIN_SCOPE,
            "login_hash": probe_client_key_hash(config, LOGIN_SCOPE),
            "identifier_scope": LOGIN_IDENTIFIER_SCOPE,
            "identifier_hash": probe_identifier_key_hash(config),
        },
    )
    await connection.commit()


async def _counter_rows(connection: AsyncConnection, config: HarnessConfig) -> list[dict[str, str]]:
    result = await connection.execute(
        text(
            f"SELECT scope, client_key_hash FROM {_counters_table(config)} "
            f"WHERE {_PROBE_ROWS_PREDICATE} ORDER BY scope"
        ),
        _probe_rows_params(config),
    )
    return [{"scope": str(scope), "client_key_hash": str(hashed)} for scope, hashed in result]


async def _cleanup_counters(connection: AsyncConnection, config: HarnessConfig) -> None:
    await connection.execute(
        text(f"DELETE FROM {_counters_table(config)} WHERE {_PROBE_ROWS_PREDICATE}"),
        _probe_rows_params(config),
    )
    await connection.commit()


_OPERATOR_PRIVILEGES = (
    "SELECT r.rolsuper, r.rolcreaterole, "
    "pg_has_role(current_user, 'pg_signal_backend', 'USAGE'), "
    "(SELECT bool_and(t.tableowner = current_user) FROM pg_tables t "
    "WHERE t.schemaname = :schema), "
    "has_database_privilege(current_user, :database, 'CONNECT WITH GRANT OPTION'), "
    "has_schema_privilege(current_user, :schema, 'USAGE WITH GRANT OPTION'), "
    "(SELECT bool_and(s.sequenceowner = current_user) FROM pg_sequences s "
    "WHERE s.schemaname = :schema) "
    "FROM pg_roles r WHERE r.rolname = current_user"
)


async def _ensure_operator_can_manage_roles(
    connection: AsyncConnection, config: HarnessConfig
) -> None:
    """A superuser passes outright. On PostgreSQL 16 CREATEROLE alone is not enough: the
    harness also terminates the worker role's backends (pg_signal_backend or inherited
    membership) and grants the database, schema, tables, and sequences to the new role
    (ownership or grant option on each), so every prerequisite is checked explicitly."""
    database = make_url(config.database_url).database or ""
    result = await connection.execute(
        text(_OPERATOR_PRIVILEGES),
        {"schema": config.database_schema, "database": database},
    )
    (
        superuser,
        createrole,
        can_signal,
        owns_tables,
        can_grant_database,
        can_grant_schema,
        owns_sequences,
    ) = result.one()
    if bool(superuser):
        return
    missing: list[str] = []
    if not bool(createrole):
        missing.append("CREATEROLE (to create, disable, and drop the dedicated worker role)")
    if not bool(can_signal):
        missing.append(
            "membership in pg_signal_backend (to pg_terminate_backend the worker role's "
            "connections during the storage-outage phase)"
        )
    if not bool(can_grant_database):
        missing.append(f"CONNECT WITH GRANT OPTION on database {database}")
    if not bool(can_grant_schema):
        missing.append(f"USAGE WITH GRANT OPTION on schema {config.database_schema}")
    if owns_tables is not None and not bool(owns_tables):
        missing.append(
            f"must own every table in schema {config.database_schema} "
            "(to GRANT them to the worker role)"
        )
    if owns_sequences is not None and not bool(owns_sequences):
        missing.append(
            f"must own every sequence in schema {config.database_schema} "
            "(to GRANT them to the worker role)"
        )
    if missing:
        raise HarnessRuntimeError(
            "the operator database role must be a superuser, or hold all of: " + "; ".join(missing)
        )


def _new_worker_role() -> tuple[str, str]:
    role_name = f"{WORKER_ROLE_PREFIX}{secrets.token_hex(6)}"
    password = secrets.token_urlsafe(24)
    if not _ROLE_PASSWORD_PATTERN.fullmatch(password):
        raise HarnessRuntimeError("generated role password contains unexpected characters")
    return role_name, password


def _worker_database_url(config: HarnessConfig, role_name: str, password: str) -> str:
    url = make_url(config.database_url).set(username=role_name, password=password)
    return url.render_as_string(hide_password=False)


async def _create_worker_role(
    connection: AsyncConnection, config: HarnessConfig, role_name: str, password: str
) -> None:
    role = quote_postgres_identifier(role_name)
    schema = quote_postgres_identifier(config.database_schema)
    database = quote_postgres_identifier(make_url(config.database_url).database or "")
    await connection.execute(text(f"CREATE ROLE {role} LOGIN PASSWORD '{password}'"))
    await connection.execute(text(f"GRANT CONNECT ON DATABASE {database} TO {role}"))
    await connection.execute(text(f"GRANT USAGE ON SCHEMA {schema} TO {role}"))
    await connection.execute(
        text(f"GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA {schema} TO {role}")
    )
    await connection.execute(
        text(f"GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA {schema} TO {role}")
    )
    await connection.commit()


async def _drop_worker_role(connection: AsyncConnection, role_name: str) -> None:
    role = quote_postgres_identifier(role_name)
    await connection.execute(text(_TERMINATE_ROLE_BACKENDS), {"role_name": role_name})
    await connection.execute(text(f"DROP OWNED BY {role}"))
    await connection.execute(text(f"DROP ROLE {role}"))
    await connection.commit()


@asynccontextmanager
async def storage_outage(connection: SqlConnection, *, role_name: str) -> AsyncIterator[None]:
    """Disable the dedicated worker role and drop its connections for the duration of the
    block. LOGIN is restored on every exit path, including a failure partway through the
    transition, so a partial outage can never strand the role."""
    role = quote_postgres_identifier(role_name)
    try:
        await connection.execute(text(f"ALTER ROLE {role} NOLOGIN"))
        await connection.commit()
        await connection.execute(text(_TERMINATE_ROLE_BACKENDS), {"role_name": role_name})
        await connection.commit()
        yield
    finally:
        await connection.execute(text(f"ALTER ROLE {role} LOGIN"))
        await connection.commit()


async def _run(config: HarnessConfig, output_dir: Path) -> ScenarioResult:
    login_payload = {"identifier": PROBE_IDENTIFIER, "password": PROBE_PASSWORD}
    reset_payload = {"email": PROBE_EMAIL}
    login_reached = frozenset({401})
    reset_reached = frozenset({202})

    role_name, role_password = _new_worker_role()
    worker_url = _worker_database_url(config, role_name, role_password)
    # Workers log into a private staging directory; nothing lands in output_dir (the
    # directory CI uploads unconditionally) until it has been redacted and verified.
    staging_dir = Path(tempfile.mkdtemp(prefix="psl-multiworker-"))
    cluster = WorkerCluster(config, staging_dir, worker_url)
    engine: AsyncEngine = create_async_engine(config.database_url, pool_pre_ping=True)
    phases: dict[str, PhaseResult] = {}
    topology: dict[str, Any] = {
        "workers_configured": config.workers,
        "target": f"loopback:{config.port}",
        "database_schema": config.database_schema,
        "worker_role": role_name,
        "worker_role_dropped": False,
        "max_attempts": config.max_attempts,
        "window_seconds": config.window_seconds,
        "burst_size": config.burst_size,
        "python_version": platform.python_version(),
        "uvicorn_version": uvicorn.__version__,
        "platform": platform.system(),
        "rollover_mechanism": ROLLOVER_MECHANISM,
        "storage_outage_mechanism": STORAGE_OUTAGE_MECHANISM,
        "warmup_worker_pids": [],
        "warmup_rounds": 0,
        "warmup_unanswered_connections": 0,
        "warmups": {},
    }
    counter_rows: list[dict[str, str]] = []
    cleanup_errors: list[str] = []
    role_created = False
    run_error: Exception | None = None
    try:
        async with engine.connect() as connection:
            await _ensure_operator_can_manage_roles(connection, config)
            version = await connection.execute(text("SELECT version()"))
            topology["postgres_version"] = str(version.scalar_one())
            await _cleanup_counters(connection, config)
            await _create_worker_role(connection, config, role_name, role_password)
            role_created = True

        cluster.start()
        pool = _PinnedPool(config)
        try:
            async with build_http_client(
                config, limits=httpx.Limits(max_connections=1)
            ) as ready_client:
                await _wait_until_ready(ready_client, cluster)

            async def pin(phase_name: str) -> None:
                """Re-establish the per-connection pool right before a burst: throttled
                and failed-closed responses end their connections, and reconnecting
                concurrently would let one worker accept them all again."""
                stats = await pool.establish(cluster)
                topology["warmups"][phase_name] = {
                    "worker_pids": sorted(stats.worker_pids),
                    "rounds": stats.rounds,
                    "unanswered_connections": stats.unanswered,
                }
                topology["warmup_worker_pids"] = sorted(
                    set(topology["warmup_worker_pids"]) | stats.worker_pids
                )
                topology["warmup_rounds"] += stats.rounds
                topology["warmup_unanswered_connections"] += stats.unanswered

            await pin("login_burst")
            phases["login_burst"] = await _burst(
                pool,
                cluster,
                name="login_burst",
                scope=LOGIN_SCOPE,
                path=LOGIN_PATH,
                payload=login_payload,
                count=config.burst_size,
                reached_statuses=login_reached,
            )
            await pin("password_reset_burst")
            phases["password_reset_burst"] = await _burst(
                pool,
                cluster,
                name="password_reset_burst",
                scope=PASSWORD_RESET_SCOPE,
                path=PASSWORD_RESET_PATH,
                payload=reset_payload,
                count=config.burst_size,
                reached_statuses=reset_reached,
            )
            await pin("login_exhausted_recheck")
            phases["login_exhausted_recheck"] = await _burst(
                pool,
                cluster,
                name="login_exhausted_recheck",
                scope=LOGIN_SCOPE,
                path=LOGIN_PATH,
                payload=login_payload,
                count=config.workers,
                reached_statuses=login_reached,
            )

            async with engine.connect() as connection:
                await _expire_login_windows(connection, config)
            await pin("login_after_rollover")
            phases["login_after_rollover"] = await _burst(
                pool,
                cluster,
                name="login_after_rollover",
                scope=LOGIN_SCOPE,
                path=LOGIN_PATH,
                payload=login_payload,
                count=config.burst_size,
                reached_statuses=login_reached,
            )

            await pin("login_during_storage_outage")
            async with engine.connect() as connection:
                async with storage_outage(connection, role_name=role_name):
                    phases["login_during_storage_outage"] = await _burst(
                        pool,
                        cluster,
                        name="login_during_storage_outage",
                        scope=LOGIN_SCOPE,
                        path=LOGIN_PATH,
                        payload=login_payload,
                        count=config.workers * 2,
                        reached_statuses=login_reached,
                    )
                await _expire_login_windows(connection, config)

            await pin("login_after_recovery")
            phases["login_after_recovery"] = await _burst(
                pool,
                cluster,
                name="login_after_recovery",
                scope=LOGIN_SCOPE,
                path=LOGIN_PATH,
                payload=login_payload,
                count=config.burst_size,
                reached_statuses=login_reached,
            )

            cluster.ensure_running()
        finally:
            await pool.aclose()

        async with engine.connect() as connection:
            counter_rows = await _counter_rows(connection, config)
            await _cleanup_counters(connection, config)
    except Exception as exc:  # noqa: BLE001 - artifacts are written before re-raising
        run_error = exc
    finally:
        await _teardown(
            cluster=cluster,
            engine=engine,
            role_created=role_created,
            role_name=role_name,
            topology=topology,
            cleanup_errors=cleanup_errors,
        )

    secrets_to_redact = sensitive_values(config, role_password=role_password)
    topology["worker_pids_observed"] = sorted(
        set().union(*(set(phase.worker_pids) for phase in phases.values()))
    )
    result = ScenarioResult(
        topology=topology,
        phases=phases,
        counter_rows=counter_rows,
        artifact_paths={
            "worker_log": str(cluster.log_path),
            "log_config": str(cluster.log_config_path),
        },
    )
    result.verification_failures = verify_scenario_result(result, config) + cleanup_errors
    if run_error is not None:
        described = describe_error(run_error, secrets=secrets_to_redact)
        result.verification_failures.append(
            f"run aborted after {len(phases)} phase(s): {described}"
        )
    try:
        _write_artifacts(result, output_dir, secrets=secrets_to_redact)
    finally:
        shutil.rmtree(staging_dir, ignore_errors=True)
    if run_error is not None:
        # Raised without the original as __cause__: a chained SQLAlchemy error would print
        # the unredacted statement (including the generated role password) to the CI log.
        raise HarnessRuntimeError(
            f"scenario aborted; partial artifacts written to {output_dir}: {described}"
        ) from None
    return result


async def _teardown(
    *,
    cluster: WorkerCluster,
    engine: AsyncEngine,
    role_created: bool,
    role_name: str,
    topology: dict[str, Any],
    cleanup_errors: list[str],
) -> None:
    """Stop the workers, drop the dedicated role, and dispose the engine, each step running
    even when the previous one fails. A LOGIN role with DML grants must never outlive the
    run because process termination raced or timed out."""
    try:
        cluster.stop()
    except Exception as exc:  # noqa: BLE001 - recorded, never allowed to skip role cleanup
        cleanup_errors.append(f"cleanup: failed to stop worker cluster: {type(exc).__name__}")
    finally:
        try:
            if role_created:
                try:
                    async with engine.connect() as connection:
                        await _drop_worker_role(connection, role_name)
                    topology["worker_role_dropped"] = True
                except Exception as exc:  # noqa: BLE001 - recorded as a verification failure
                    cleanup_errors.append(
                        f"cleanup: failed to drop worker role: {type(exc).__name__}"
                    )
        finally:
            await engine.dispose()


def verify_scenario_result(result: ScenarioResult, config: HarnessConfig) -> list[str]:
    failures: list[str] = []

    for name in AUTH_BURST_PHASES:
        phase = result.phases.get(name)
        if phase is None:
            failures.append(f"{name}: phase missing")
            continue
        distinct = len(set(phase.worker_pids))
        if distinct < MIN_WORKERS:
            failures.append(
                f"{name}: protected requests were served by {distinct} worker process(es); "
                f"expected at least {MIN_WORKERS}"
            )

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
    elif outage.unavailable != outage.total_requests:
        failures.append(
            f"login_during_storage_outage: {outage.unavailable} of {outage.total_requests} "
            "requests failed closed with 503"
        )

    for name, phase in result.phases.items():
        throttled_codes = phase.error_codes.get("rate_limit_exceeded", 0)
        if throttled_codes != phase.throttled:
            failures.append(
                f"{name}: {throttled_codes} of {phase.throttled} 429 responses carried "
                "rate_limit_exceeded"
            )
        unavailable_codes = phase.error_codes.get("auth_rate_limiter_unavailable", 0)
        if unavailable_codes != phase.unavailable:
            failures.append(
                f"{name}: {unavailable_codes} of {phase.unavailable} 503 responses carried "
                "auth_rate_limiter_unavailable"
            )
        if sum(phase.response_codes.values()) != phase.total_requests:
            failures.append(
                f"{name}: {sum(phase.response_codes.values())} status/code pairs recorded "
                f"for {phase.total_requests} requests"
            )
        failures.extend(response_contract_violations(phase))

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
        f"- Worker processes that served protected auth requests: "
        f"{len(topology.get('worker_pids_observed', []))}",
        f"- Target: {topology.get('target')} (loopback only)",
        f"- PostgreSQL: {topology.get('postgres_version')}",
        f"- Schema: {topology.get('database_schema')}",
        f"- Dedicated worker role: {topology.get('worker_role')} "
        f"(dropped: {topology.get('worker_role_dropped')})",
        f"- Threshold: {topology.get('max_attempts')} attempts per "
        f"{topology.get('window_seconds')}s fixed window",
        f"- Burst size: {topology.get('burst_size')} concurrent requests",
        f"- Python {topology.get('python_version')}, Uvicorn {topology.get('uvicorn_version')}, "
        f"{topology.get('platform')}",
        f"- Rollover mechanism: {topology.get('rollover_mechanism')}",
        f"- Storage outage mechanism: {topology.get('storage_outage_mechanism')}",
        "",
        "| Phase | Scope | Requests | Reached auth | 429 | 503 | 5xx | Other | Workers | "
        "Throughput (req/s) | p50 ms | p95 ms | p99 ms |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for phase in result.phases.values():
        lines.append(
            f"| {phase.name} | {phase.scope} | {phase.total_requests} | {phase.reached_auth} "
            f"| {phase.throttled} | {phase.unavailable} | {phase.server_errors} | {phase.other} "
            f"| {len(set(phase.worker_pids))} "
            f"| {phase.throughput_rps} | {phase.p50_ms} | {phase.p95_ms} | {phase.p99_ms} |"
        )
    lines.append("")
    if result.verification_failures:
        lines.append("## Verification failures")
        lines.extend(f"- {failure}" for failure in result.verification_failures)
    else:
        lines.append("All verification checks passed.")
    if result.privacy_findings:
        lines.append("")
        lines.append("## Privacy findings")
        lines.extend(
            f"- {name}: {', '.join(findings)}" for name, findings in result.privacy_findings.items()
        )
    lines.append("")
    return "\n".join(lines)


_ARTIFACT_FILENAMES = {
    "result_json": "multiworker-rate-limit.json",
    "summary_markdown": "multiworker-rate-limit-summary.md",
    "worker_log": "uvicorn-workers.log",
    "log_config": "uvicorn-log-config.json",
}


def _sanitize_text(name: str, text_value: str, *, secrets: Sequence[str]) -> tuple[str, list[str]]:
    """Return the publishable text and the findings. Clean text passes through; leaked
    values are redacted; text that still fails the scan after redaction is replaced with a
    withheld notice so its bytes are never published."""
    found = find_sensitive_values(text_value, secrets=secrets)
    if not found:
        return text_value, []
    redacted = redact_sensitive_values(text_value, secrets=secrets)
    if find_sensitive_values(redacted, secrets=secrets):
        notice = (
            f"{WITHHELD_MARKER} {name} failed the privacy scan after redaction "
            f"({', '.join(found)}) and its content was not retained.\n"
        )
        return notice, [f"{item} (withheld)" for item in found]
    return redacted, found


def _publish_atomically(path: Path, content: str) -> None:
    """Write next to the target and rename, so a reader (or an interrupted run) never sees
    a partially written file in the published directory."""
    temporary = path.with_name(f".{path.name}.tmp")
    temporary.write_text(content, encoding="utf-8")
    os.replace(temporary, path)


def _write_artifacts(result: ScenarioResult, output_dir: Path, *, secrets: Sequence[str]) -> None:
    """Build every artifact in memory, redact and verify it, and only then publish into
    ``output_dir``. Staged inputs (the worker log and log config written during the run)
    are read from wherever ``result.artifact_paths`` points and are never modified;
    ``result.artifact_paths`` is rewritten to the published copies. If anything raises
    before publication, ``output_dir`` receives nothing."""
    staged: dict[str, str] = {}
    for name in ("worker_log", "log_config"):
        path = result.artifact_paths.get(name)
        if path and Path(path).is_file():
            staged[name] = Path(path).read_text(encoding="utf-8", errors="replace")
    # From here on the result describes the published locations, so the JSON built below
    # (and the in-memory result) never reference the staging directory, which is removed
    # once publication finishes.
    result.artifact_paths = {
        name: str(output_dir / _ARTIFACT_FILENAMES[name])
        for name in ("result_json", "summary_markdown", *staged)
    }

    def generated() -> dict[str, str]:
        return {
            "result_json": json.dumps(result.to_dict(), indent=2),
            "summary_markdown": _summary_markdown(result),
        }

    publishable: dict[str, str] = {}
    findings: dict[str, list[str]] = {}
    for name, text_value in {**staged, **generated()}.items():
        publishable[name], found = _sanitize_text(name, text_value, secrets=secrets)
        if found:
            findings[name] = found

    if findings:
        # The generated files are rebuilt from the in-memory result, so its free text is
        # redacted first and the rebuilt files are sanitized again before publication.
        result.privacy_findings = findings
        result.verification_failures = [
            redact_sensitive_values(failure, secrets=secrets)
            for failure in result.verification_failures
        ]
        for name, text_value in generated().items():
            publishable[name], found = _sanitize_text(name, text_value, secrets=secrets)
            if found:
                result.privacy_findings[name] = found

    output_dir.mkdir(parents=True, exist_ok=True)
    for name, content in publishable.items():
        published = output_dir / _ARTIFACT_FILENAMES[name]
        _publish_atomically(published, content)
        result.artifact_paths[name] = str(published)


def run_scenario(config: HarnessConfig, *, output_dir: Path) -> ScenarioResult:
    ensure_safe_configuration(config)
    return asyncio.run(_run(config, output_dir))


def _parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Loopback-only multi-worker authentication rate-limit verification. Reads "
            "PSL_ENVIRONMENT, PSL_DATABASE_URL (operator role on a throwaway psl_ci or "
            "psl_integration database), and PSL_DATABASE_SCHEMA from the environment. "
            "The limiter key and the dedicated worker role are generated per run."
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
    return 0 if not result.verification_failures and not result.privacy_findings else 1


if __name__ == "__main__":
    raise SystemExit(main())
