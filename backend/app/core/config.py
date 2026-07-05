from functools import lru_cache
from os import environ
from pathlib import Path
import re
from typing import Any, cast

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

_LOCAL_ENV_FILE = Path(__file__).resolve().parents[2] / ".env"
_LOCAL_ENVIRONMENTS = frozenset({"local", "development", "test"})
_POSTGRES_IDENTIFIER_PATTERN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="PSL_", extra="ignore")

    app_name: str = "Progressive Sealed League API"
    environment: str = "local"
    debug: bool = False
    api_v1_prefix: str = "/api/v1"
    frontend_base_url: str = "http://localhost:5173"
    session_cookie_name: str = "psl_session"
    profile_avatar_storage_dir: Path = _LOCAL_ENV_FILE.parent / "profile-uploads" / "avatars"
    database_url: str | None = Field(
        default=None,
        description="PostgreSQL URL. Set PSL_DATABASE_URL when database access is needed.",
    )
    database_schema: str = Field(
        default="psl",
        description="PostgreSQL schema used for application tables and Alembic migrations.",
        pattern=_POSTGRES_IDENTIFIER_PATTERN.pattern,
    )
    sql_echo: bool = False


def _should_load_local_env_file() -> bool:
    environment = environ.get("PSL_ENVIRONMENT", "local").strip().casefold()
    return environment in _LOCAL_ENVIRONMENTS


@lru_cache
def get_settings() -> Settings:
    if _should_load_local_env_file():
        settings_factory = cast(Any, Settings)
        return cast(Settings, settings_factory(_env_file=_LOCAL_ENV_FILE))
    return Settings()


def quote_postgres_identifier(identifier: str) -> str:
    if not _POSTGRES_IDENTIFIER_PATTERN.fullmatch(identifier):
        raise ValueError("PostgreSQL identifier must contain only letters, numbers, and underscores.")
    return f'"{identifier}"'
