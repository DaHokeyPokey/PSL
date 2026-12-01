import logging
from pathlib import Path
from typing import Any, cast

import pytest
from pydantic import SecretStr, ValidationError

from app.core import config
from app.core.config import Settings, get_settings


def _audit_test_key() -> str:
    return "test-audit-correlation-config-key"


def _audit_test_secret() -> SecretStr:
    return SecretStr(_audit_test_key())


def _assert_not_exposed(value: str, output: str) -> None:
    if value in output:
        raise AssertionError("sensitive value exposed")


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


def test_sandbox_is_disabled_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("PSL_SANDBOX_ENABLED", raising=False)

    assert Settings().sandbox_enabled is False


@pytest.mark.parametrize("environment", ["local", "development", "test"])
def test_sandbox_switch_is_accepted_in_local_environments(
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
) -> None:
    monkeypatch.setenv("PSL_ENVIRONMENT", environment)
    monkeypatch.setenv("PSL_SANDBOX_ENABLED", "true")

    assert Settings().sandbox_enabled is True


@pytest.mark.parametrize("unsafe_flag", ["debug", "sql_echo", "sandbox_enabled"])
def test_production_environment_rejects_diagnostic_flags(unsafe_flag: str) -> None:
    with pytest.raises(ValidationError):
        Settings(
            environment="production",
            audit_correlation_key=_audit_test_secret(),
            **cast(dict[str, Any], {unsafe_flag: True}),
        )


def test_production_environment_requires_audit_correlation_key() -> None:
    with pytest.raises(ValidationError):
        Settings(environment="production")


@pytest.mark.parametrize("audit_key", [None, "   "])
def test_production_environment_rejects_missing_or_blank_audit_correlation_key(
    audit_key: str | None,
) -> None:
    with pytest.raises(ValidationError):
        Settings(
            environment="production",
            audit_correlation_key=SecretStr(audit_key) if audit_key is not None else None,
        )


@pytest.mark.parametrize(
    "frontend_base_url",
    [
        "",
        "   ",
        "not-a-url",
        "ftp://psl.example.test",
        "https://psl.example.test/season",
        "https://psl.example.test/?next=1",
        "https://bücher.example",
        "https://bad host.example",
    ],
)
def test_production_environment_rejects_frontend_base_url_that_is_not_an_http_origin(
    frontend_base_url: str,
) -> None:
    with pytest.raises(ValidationError) as exc_info:
        Settings(
            environment="production",
            audit_correlation_key=_audit_test_secret(),
            frontend_base_url=frontend_base_url,
        )

    assert "PSL_FRONTEND_BASE_URL" in str(exc_info.value)
    if frontend_base_url.strip():
        _assert_not_exposed(frontend_base_url, str(exc_info.value))


@pytest.mark.parametrize("environment", ["local", "development", "test"])
@pytest.mark.parametrize(
    "frontend_base_url",
    [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://[::1]:5173",
        "http://p1.localhost:5173",
        "http://LOCALHOST:5173/psl",
        "http://127.42.0.1",
    ],
)
def test_local_environments_accept_loopback_frontend_base_url(
    environment: str,
    frontend_base_url: str,
) -> None:
    settings = Settings(environment=environment, frontend_base_url=frontend_base_url)

    assert settings.frontend_base_url == frontend_base_url


# A real deployment left without PSL_ENVIRONMENT would otherwise run in local mode.
@pytest.mark.parametrize("environment", ["local", "development", "test"])
@pytest.mark.parametrize(
    "frontend_base_url",
    [
        "",
        "   ",
        "https://psl.example",
        "http://localhost.psl.example:5173",
        "http://192.168.1.10:5173",
        "http://[::1",
        # Browsers read "\" as "/", so both of these go to the public host psl.example.
        r"https://psl.example\p1.localhost",
        r"https://psl.example\@localhost",
        "http://user@localhost:5173",
    ],
)
def test_local_environments_reject_frontend_base_url_that_is_not_loopback(
    environment: str,
    frontend_base_url: str,
) -> None:
    with pytest.raises(ValidationError) as exc_info:
        Settings(environment=environment, frontend_base_url=frontend_base_url)

    message = str(exc_info.value)
    assert "PSL_FRONTEND_BASE_URL" in message
    assert "PSL_ENVIRONMENT=production" in message
    if frontend_base_url.strip():
        _assert_not_exposed(frontend_base_url, message)


def test_production_environment_accepts_public_frontend_base_url() -> None:
    settings = Settings(
        environment="production",
        audit_correlation_key=_audit_test_secret(),
        frontend_base_url="https://psl.example",
    )

    assert settings.frontend_base_url == "https://psl.example"


def test_production_environment_does_not_load_local_env_file(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    env_file = tmp_path / ".env"
    _write_env_file(env_file, "postgresql+asyncpg://local-db/psl")
    monkeypatch.setattr(config, "_LOCAL_ENV_FILE", env_file, raising=False)
    monkeypatch.setenv("PSL_ENVIRONMENT", "production")
    monkeypatch.setenv("PSL_AUDIT_CORRELATION_KEY", _audit_test_key())
    monkeypatch.delenv("PSL_DATABASE_URL", raising=False)

    settings = get_settings()

    assert settings.environment == "production"
    assert settings.database_url is None


def test_local_and_test_environments_use_ephemeral_audit_correlation_keys() -> None:
    local_settings = Settings(environment="local")
    test_settings = Settings(environment="test")

    assert local_settings.audit_correlation_key is None
    assert test_settings.audit_correlation_key is None
    assert local_settings.resolved_audit_correlation_key
    assert test_settings.resolved_audit_correlation_key
    assert (
        local_settings.resolved_audit_correlation_key
        != test_settings.resolved_audit_correlation_key
    )


def test_audit_correlation_key_is_redacted_from_diagnostics_logs_and_exceptions(
    caplog: pytest.LogCaptureFixture,
) -> None:
    settings = Settings(
        environment="production",
        audit_correlation_key=_audit_test_secret(),
    )

    with caplog.at_level(logging.INFO):
        logging.getLogger("test.config").info("settings=%r", settings)

    try:
        raise RuntimeError(str(settings))
    except RuntimeError as exc:
        _assert_not_exposed(_audit_test_key(), str(exc))

    _assert_not_exposed(_audit_test_key(), caplog.text)
    _assert_not_exposed(_audit_test_key(), repr(settings))
    _assert_not_exposed(_audit_test_key(), repr(settings.model_dump()))
    _assert_not_exposed(_audit_test_key(), settings.model_dump_json())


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


def _write_secret_bearing_env_file(path: Path) -> None:
    path.write_text(
        "PSL_DATABASE_URL=postgresql+asyncpg://local-db/psl\n"
        "PSL_RESEND_API_KEY=re_sentinel_from_env_file\n"
        "PSL_BOOTSTRAP_ADMIN_PASSWORD=bootstrap-sentinel-from-env-file\n",
        encoding="utf-8",
    )


def test_test_environment_loads_backend_env_file_without_the_ignore_flag(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    env_file = tmp_path / ".env"
    _write_secret_bearing_env_file(env_file)
    monkeypatch.setattr(config, "_LOCAL_ENV_FILE", env_file, raising=False)
    monkeypatch.setenv("PSL_ENVIRONMENT", "test")
    monkeypatch.delenv(config.IGNORE_LOCAL_ENV_FILE_VARIABLE, raising=False)
    monkeypatch.delenv("PSL_RESEND_API_KEY", raising=False)

    settings = get_settings()

    assert settings.resend_api_key == "re_sentinel_from_env_file"


@pytest.mark.parametrize("flag_value", ["1", "true", "TRUE", "yes", "on"])
def test_ignore_flag_prevents_test_environment_from_reading_backend_env_file(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    flag_value: str,
) -> None:
    env_file = tmp_path / ".env"
    _write_secret_bearing_env_file(env_file)
    monkeypatch.setattr(config, "_LOCAL_ENV_FILE", env_file, raising=False)
    monkeypatch.setenv("PSL_ENVIRONMENT", "test")
    monkeypatch.setenv(config.IGNORE_LOCAL_ENV_FILE_VARIABLE, flag_value)
    for name in ("PSL_DATABASE_URL", "PSL_RESEND_API_KEY", "PSL_BOOTSTRAP_ADMIN_PASSWORD"):
        monkeypatch.delenv(name, raising=False)

    settings = get_settings()

    assert settings.environment == "test"
    assert settings.database_url is None
    assert settings.resend_api_key is None
    assert settings.bootstrap_admin_password is None


@pytest.mark.parametrize("flag_value", ["0", "false", "", "no"])
def test_ignore_flag_falsy_values_keep_loading_backend_env_file(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    flag_value: str,
) -> None:
    env_file = tmp_path / ".env"
    _write_secret_bearing_env_file(env_file)
    monkeypatch.setattr(config, "_LOCAL_ENV_FILE", env_file, raising=False)
    monkeypatch.setenv("PSL_ENVIRONMENT", "test")
    monkeypatch.setenv(config.IGNORE_LOCAL_ENV_FILE_VARIABLE, flag_value)
    monkeypatch.delenv("PSL_RESEND_API_KEY", raising=False)

    settings = get_settings()

    assert settings.resend_api_key == "re_sentinel_from_env_file"


_FAKE_SECRET_ENVIRONMENT = {
    "PSL_AUTH_RATE_LIMIT_KEY": "fake-rate-limit-key",
    "PSL_AUDIT_CORRELATION_KEY": "fake-audit-key",
    "PSL_DATABASE_URL": "postgresql+asyncpg://fake-user:fake-db-pw@db/psl",
    "PSL_RESEND_API_KEY": "re_fake_resend_key",
    "PSL_BOOTSTRAP_ADMIN_PASSWORD": "fake-admin-pw",
}


# A failed check used to end its message with the last setting given: the Resend key
# under Compose, or the bootstrap admin password when no display name is set.
@pytest.mark.parametrize(
    "bootstrap_password_set",
    [False, True],
    ids=["resend-key-last", "bootstrap-password-last"],
)
def test_failed_production_settings_check_names_the_problem_without_secret_values(
    monkeypatch: pytest.MonkeyPatch,
    bootstrap_password_set: bool,
) -> None:
    for name, value in _FAKE_SECRET_ENVIRONMENT.items():
        monkeypatch.setenv(name, value)
    if not bootstrap_password_set:
        monkeypatch.delenv("PSL_BOOTSTRAP_ADMIN_PASSWORD")
    monkeypatch.delenv("PSL_BOOTSTRAP_ADMIN_DISPLAY_NAME", raising=False)
    monkeypatch.setenv("PSL_ENVIRONMENT", "production")
    monkeypatch.setenv("PSL_SANDBOX_ENABLED", "true")

    with pytest.raises(ValidationError) as exc_info:
        Settings()

    message = str(exc_info.value)
    assert "PSL_SANDBOX_ENABLED is allowed only in local environments." in message
    for value in _FAKE_SECRET_ENVIRONMENT.values():
        _assert_not_exposed(value, message)


def test_settings_repr_hides_secret_values_that_callers_still_read_as_strings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name, value in _FAKE_SECRET_ENVIRONMENT.items():
        monkeypatch.setenv(name, value)

    settings = Settings()

    for value in _FAKE_SECRET_ENVIRONMENT.values():
        _assert_not_exposed(value, repr(settings))
        _assert_not_exposed(value, str(settings))
    # Still plain strings, so email, database, Alembic and bootstrap code read them as before.
    assert settings.database_url == _FAKE_SECRET_ENVIRONMENT["PSL_DATABASE_URL"]
    assert settings.resend_api_key == _FAKE_SECRET_ENVIRONMENT["PSL_RESEND_API_KEY"]
    assert (
        settings.bootstrap_admin_password
        == _FAKE_SECRET_ENVIRONMENT["PSL_BOOTSTRAP_ADMIN_PASSWORD"]
    )
    assert settings.auth_rate_limit_key == _FAKE_SECRET_ENVIRONMENT["PSL_AUTH_RATE_LIMIT_KEY"]
