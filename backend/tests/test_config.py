from pathlib import Path
from typing import Any, cast

import pytest
from pydantic import ValidationError

from app.core import config
from app.core.config import Settings, get_settings


@pytest.fixture(autouse=True)
def clear_settings_cache() -> None:
    get_settings.cache_clear()


def _write_env_file(path: Path, database_url: str) -> None:
    path.write_text(f"PSL_DATABASE_URL={database_url}\n", encoding="utf-8")


def test_local_environment_loads_backend_env_file_by_default(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    env_file = tmp_path / ".env"
    local_database_url = "postgresql+asyncpg://local-db/psl"
    _write_env_file(env_file, local_database_url)
    monkeypatch.setattr(config, "_LOCAL_ENV_FILE", env_file, raising=False)
    monkeypatch.delenv("PSL_ENVIRONMENT", raising=False)
    monkeypatch.delenv("PSL_DATABASE_URL", raising=False)

    settings = get_settings()

    assert settings.environment == "local"
    assert settings.database_url == local_database_url


def test_os_environment_overrides_local_env_file(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    env_file = tmp_path / ".env"
    _write_env_file(env_file, "postgresql+asyncpg://local-db/psl")
    process_database_url = "postgresql+asyncpg://process-env/psl"
    monkeypatch.setattr(config, "_LOCAL_ENV_FILE", env_file, raising=False)
    monkeypatch.delenv("PSL_ENVIRONMENT", raising=False)
    monkeypatch.setenv("PSL_DATABASE_URL", process_database_url)

    settings = get_settings()

    assert settings.database_url == process_database_url


@pytest.mark.parametrize("unsafe_flag", ["debug", "sql_echo"])
def test_production_environment_rejects_diagnostic_flags(unsafe_flag: str) -> None:
    with pytest.raises(ValidationError):
        Settings(environment="production", **cast(dict[str, Any], {unsafe_flag: True}))


def test_production_environment_does_not_load_local_env_file(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    env_file = tmp_path / ".env"
    _write_env_file(env_file, "postgresql+asyncpg://local-db/psl")
    monkeypatch.setattr(config, "_LOCAL_ENV_FILE", env_file, raising=False)
    monkeypatch.setenv("PSL_ENVIRONMENT", "production")
    monkeypatch.delenv("PSL_DATABASE_URL", raising=False)

    settings = get_settings()

    assert settings.environment == "production"
    assert settings.database_url is None


def test_auth_rate_limit_key_loads_from_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PSL_AUTH_RATE_LIMIT_KEY", "test-only-stable-auth-rate-limit-key")

    settings = get_settings()

    assert settings.auth_rate_limit_key == "test-only-stable-auth-rate-limit-key"


def test_bootstrap_admin_settings_load_from_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PSL_BOOTSTRAP_ADMIN_EMAIL", "owner@example.com")
    monkeypatch.setenv("PSL_BOOTSTRAP_ADMIN_USERNAME", "owner")
    monkeypatch.setenv("PSL_BOOTSTRAP_ADMIN_PASSWORD", "Passw0rd!")
    monkeypatch.setenv("PSL_BOOTSTRAP_ADMIN_DISPLAY_NAME", "League Owner")

    settings = get_settings()

    assert settings.bootstrap_admin_email == "owner@example.com"
    assert settings.bootstrap_admin_username == "owner"
    assert settings.bootstrap_admin_password == "Passw0rd!"
    assert settings.bootstrap_admin_display_name == "League Owner"
