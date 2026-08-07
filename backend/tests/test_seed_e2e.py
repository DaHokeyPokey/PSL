from __future__ import annotations

import asyncio

import pytest

from app.core.config import Settings
from scripts import seed_e2e


@pytest.mark.parametrize(
    ("environment", "schema", "database", "message"),
    [
        ("local", "psl_e2e", "psl_e2e", "PSL_ENVIRONMENT=test"),
        ("test", "psl", "psl_e2e", "PSL_DATABASE_SCHEMA=psl_e2e"),
        ("test", "psl_e2e", "psl", "database named psl_e2e"),
    ],
)
def test_seed_e2e_rejects_unsafe_configuration_before_database_access(
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
    schema: str,
    database: str,
    message: str,
) -> None:
    monkeypatch.setenv("PSL_E2E_PASSWORD", "e2e-password")
    monkeypatch.setattr(
        seed_e2e,
        "get_settings",
        lambda: Settings(
            environment=environment,
            database_schema=schema,
            database_url=f"postgresql+asyncpg://user:password@localhost:5432/{database}",
        ),
        raising=False,
    )
    monkeypatch.setattr(
        seed_e2e,
        "get_sessionmaker",
        lambda: (_ for _ in ()).throw(AssertionError("unexpected database access")),
    )

    with pytest.raises(SystemExit, match=message):
        asyncio.run(seed_e2e.main())


def test_seed_e2e_accepts_dedicated_test_configuration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        seed_e2e,
        "get_settings",
        lambda: Settings(
            environment="test",
            database_schema="psl_e2e",
            database_url="postgresql+asyncpg://user:password@localhost:5432/psl_e2e",
        ),
        raising=False,
    )

    seed_e2e._ensure_e2e_seed_allowed()
