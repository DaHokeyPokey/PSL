from collections.abc import AsyncIterator
from functools import lru_cache
from typing import Any

from sqlalchemy import event
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.config import get_settings, quote_postgres_identifier


def _set_connection_search_path(dbapi_connection: Any, schema: str) -> None:
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute(f"SET search_path TO {schema}")
    finally:
        cursor.close()


def _database_url() -> str:
    settings = get_settings()
    if not settings.database_url:
        raise RuntimeError("PSL_DATABASE_URL is required for database access.")
    return settings.database_url


@lru_cache
def get_engine() -> AsyncEngine:
    settings = get_settings()
    engine = create_async_engine(
        _database_url(),
        echo=settings.sql_echo,
        pool_pre_ping=True,
    )
    schema = quote_postgres_identifier(settings.database_schema)

    @event.listens_for(engine.sync_engine, "checkout")
    def _set_search_path(dbapi_connection, _connection_record, _connection_proxy) -> None:  # type: ignore[no-untyped-def]
        _set_connection_search_path(dbapi_connection, schema)

    return engine


@lru_cache
def get_sessionmaker() -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(
        bind=get_engine(),
        expire_on_commit=False,
    )


async def get_db_session() -> AsyncIterator[AsyncSession]:
    sessionmaker = get_sessionmaker()
    async with sessionmaker() as session:
        yield session
