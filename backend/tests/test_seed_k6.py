from __future__ import annotations

import asyncio

import pytest

from app.core.config import Settings
from scripts import seed_k6


@pytest.mark.parametrize(
    ("environment", "schema", "database", "message"),
    [
        ("local", "psl_k6", "psl_k6", "PSL_ENVIRONMENT=test"),
        ("test", "psl", "psl_k6", "PSL_DATABASE_SCHEMA=psl_k6"),
        ("test", "psl_k6", "psl", "database named psl_k6"),
    ],
)
def test_seed_k6_rejects_unsafe_configuration_before_database_access(
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
    schema: str,
    database: str,
    message: str,
) -> None:
    monkeypatch.setenv("PSL_K6_PASSWORD", "k6-password")
    monkeypatch.setattr(
        seed_k6,
        "get_settings",
        lambda: Settings(
            environment=environment,
            database_schema=schema,
            database_url=f"postgresql+asyncpg://user:password@localhost:5432/{database}",
        ),
        raising=False,
    )
    monkeypatch.setattr(
        seed_k6,
        "get_sessionmaker",
        lambda: (_ for _ in ()).throw(AssertionError("unexpected database access")),
    )

    with pytest.raises(SystemExit, match=message):
        asyncio.run(seed_k6.main())


def test_seed_k6_accepts_dedicated_test_configuration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        seed_k6,
        "get_settings",
        lambda: Settings(
            environment="test",
            database_schema="psl_k6",
            database_url="postgresql+asyncpg://user:password@localhost:5432/psl_k6",
        ),
        raising=False,
    )

    seed_k6._ensure_k6_seed_allowed()


def test_seed_k6_rejects_non_loopback_database_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        seed_k6,
        "get_settings",
        lambda: Settings(
            environment="test",
            database_schema="psl_k6",
            database_url="postgresql+asyncpg://user:password@postgres.internal:5432/psl_k6",
        ),
        raising=False,
    )

    with pytest.raises(SystemExit, match="loopback PostgreSQL host"):
        seed_k6._ensure_k6_seed_allowed()


def test_seed_k6_requires_password_without_database_access(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("PSL_K6_PASSWORD", raising=False)
    monkeypatch.setattr(
        seed_k6,
        "get_settings",
        lambda: Settings(
            environment="test",
            database_schema="psl_k6",
            database_url="postgresql+asyncpg://user:password@localhost:5432/psl_k6",
        ),
        raising=False,
    )

    with pytest.raises(SystemExit, match="PSL_K6_PASSWORD is required"):
        seed_k6._password()
