from functools import lru_cache
from os import environ
from pathlib import Path
from typing import Any, cast

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

_LOCAL_ENV_FILE = Path(__file__).resolve().parents[2] / ".env"
_LOCAL_ENVIRONMENTS = frozenset({"local", "development", "test"})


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
