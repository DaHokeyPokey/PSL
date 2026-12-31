"""The rolled-back real-data harness for the dev clone (D-294, #950).

The dev clone is a copy of production on the same machine, so the harness refuses every
target but one explicit host on the dev clone's port before it connects, never shows the
connection URL, and runs everything in one outer transaction that is always rolled back. The
app's commits become savepoints inside it.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import dotenv_values
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import quote_postgres_identifier

DEVCLONE_PORT = 35432
DEVCLONE_DRIVER = "postgresql+asyncpg"
DEVCLONE_ENV_FILE = Path(__file__).resolve().parents[2] / ".env.devclone"
DEVCLONE_OPT_IN = "PSL_DEVCLONE"


class DevcloneTargetRefused(RuntimeError):
    """A target that isn't the dev clone. Its message never holds the URL."""


def devclone_run_requested(markexpr: str, environ: Mapping[str, str]) -> bool:
    """Only `-m devclone` with PSL_DEVCLONE=1 runs the checks; anything else never collects them."""
    return markexpr == "devclone" and environ.get(DEVCLONE_OPT_IN) == "1"


def check_devclone_target(database_url: SecretStr) -> URL:
    """The checked URL: one explicit asyncpg host on the dev clone's port, and no query options.

    Anything else is refused before anything connects: a `?host=` or `?port=` option, or a second
    host, could send asyncpg elsewhere, and with no host it falls back to PGHOST or a local socket.
    """
    try:
        url: URL | None = make_url(database_url.get_secret_value())
    except ArgumentError, ValueError:
        url = None
    # Raised outside the except, so no chained error can carry the URL.
    if (
        url is None
        or url.drivername != DEVCLONE_DRIVER
        or not url.host
        or url.port != DEVCLONE_PORT
        or url.query
    ):
        raise DevcloneTargetRefused(
            f"Refused: only one {DEVCLONE_DRIVER} host on the dev clone's port {DEVCLONE_PORT}, "
            "with no query options, is allowed, and production shares its machine. "
            f"Check PSL_DATABASE_URL in {DEVCLONE_ENV_FILE.name}."
        )
    return url


def expected_vault_deletes(removable_rows: int) -> int:
    """The DELETE statements a Vault save runs to remove that many rows: the save deletes 30,000
    a statement (save_profile_vault), so one per 30,000 started."""
    return -(-removable_rows // 30_000)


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
    # The engine gets the checked URL itself, so nothing reparses the string differently.
    engine = create_async_engine(check_devclone_target(database_url), poolclass=NullPool)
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
