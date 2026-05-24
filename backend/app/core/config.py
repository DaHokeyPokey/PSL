from functools import lru_cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="PSL_", extra="ignore")

    app_name: str = "Progressive Sealed League API"
    environment: str = "local"
    debug: bool = False
    api_v1_prefix: str = "/api/v1"
    frontend_base_url: str = "http://localhost:5173"
    session_cookie_name: str = "psl_session"
    database_url: str | None = Field(
        default=None,
        description="PostgreSQL URL. Set PSL_DATABASE_URL when database access is needed.",
    )
    sql_echo: bool = False


@lru_cache
def get_settings() -> Settings:
    return Settings()
