"""The rolled-back real-data harness for the dev clone (D-294, #950).

The dev clone is a copy of production on the same machine, so the harness refuses every
target but the dev clone's port before it connects, never shows the connection URL, and runs
everything in one outer transaction that is always rolled back. The app's commits become
savepoints inside it.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import dotenv_values
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import quote_postgres_identifier

DEVCLONE_PORT = 35432
DEVCLONE_ENV_FILE = Path(__file__).resolve().parents[2] / ".env.devclone"
DEVCLONE_OPT_IN = "PSL_DEVCLONE"


class DevcloneTargetRefused(RuntimeError):
    """A target that isn't the dev clone. Its message never holds the URL."""


def devclone_run_requested(markexpr: str, environ: Mapping[str, str]) -> bool:
    """Only `-m devclone` with PSL_DEVCLONE=1 runs the checks; anything else never collects them."""
    return markexpr == "devclone" and environ.get(DEVCLONE_OPT_IN) == "1"


def check_devclone_target(database_url: SecretStr) -> None:
    """Refuses any database whose port isn't the dev clone's, before anything connects."""
    try:
        port = make_url(database_url.get_secret_value()).port
    except ArgumentError, ValueError:
        port = None
    # Raised outside the except, so no chained error can carry the URL.
    if port != DEVCLONE_PORT:
        raise DevcloneTargetRefused(
            f"Refused: only the dev clone's port {DEVCLONE_PORT} is allowed, and production "
            f"shares its machine. Check PSL_DATABASE_URL in {DEVCLONE_ENV_FILE.name}."
        )


def read_devclone_target(path: Path = DEVCLONE_ENV_FILE) -> tuple[SecretStr, str]:
    """The dev clone's URL, kept secret, and its schema, from backend/.env.devclone."""
    values = dotenv_values(path) if path.is_file() else {}
    database_url = SecretStr(values.get("PSL_DATABASE_URL") or "")
    schema = values.get("PSL_DATABASE_SCHEMA") or "psl"
    del values
    check_devclone_target(database_url)
    return database_url, schema


@asynccontextmanager
async def rolled_back_session(database_url: SecretStr, schema: str) -> AsyncIterator[AsyncSession]:
    """A session whose every write is rolled back: one outer transaction, commits as savepoints."""
    check_devclone_target(database_url)
    engine = create_async_engine(database_url.get_secret_value(), poolclass=NullPool)
    try:
        try:
            connection = await engine.connect()
        except Exception:  # noqa: BLE001 - the driver's error names the host
            connection = None
        if connection is None:
            raise DevcloneTargetRefused("Could not connect to the dev clone.")
        transaction = await connection.begin()
        try:
            await connection.execute(
                text(f"SET LOCAL search_path TO {quote_postgres_identifier(schema)}")
            )
            session = AsyncSession(
                bind=connection,
                expire_on_commit=False,
                join_transaction_mode="create_savepoint",
            )
            try:
                yield session
            finally:
                await session.close()
        finally:
            await transaction.rollback()
            await connection.close()
    finally:
        await engine.dispose()
