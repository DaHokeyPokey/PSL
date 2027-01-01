from __future__ import annotations

import asyncio
import enum
import os
import random
import subprocess
import sys
import threading
from collections.abc import AsyncIterator, Awaitable, Callable, Collection, Iterator
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Literal, cast
from urllib.parse import unquote
from uuid import UUID, uuid4

import httpx
import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from argon2 import PasswordHasher
from sqlalchemy import Enum as SqlEnum
from sqlalchemy import column, delete, event, false, func, insert, select, table, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import QueuePool

from app.cli import admin as admin_cli
from app.core.clock import clock_offset, real_utc_now
from app.core.config import Settings, get_settings, quote_postgres_identifier
from app.core.errors import ApiError
from app.core.security import utc_now
from app.db import session as db_session
from app.integrations.scryfall.client import ScryfallBulkFile
from app.main import app
from app.modules.admin import services as admin_services
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.audit.service import AuditWriteError, write_audit_event
from app.modules.auth import dependencies as auth_dependencies
from app.modules.auth import passwords as auth_passwords
from app.modules.auth import rbac
from app.modules.auth import services as auth_services
from app.modules.auth.models import (
    AccountActionToken,
    AccountActionTokenType,
    GlobalRole,
    UserSession,
)
from app.modules.auth.sessions import SESSION_TTL, create_user_session
from app.modules.auth.tokens import create_account_action_token
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import (
    CardPrinting,
    ScryfallSet,
    ScryfallSyncRun,
    ScryfallSyncRunStatus,
)
from app.modules.cards.scryfall_sync import (
    PostgresScryfallSyncLock,
    ScryfallSyncAlreadyRunningError,
    sync_scryfall_cards,
)
from app.modules.cards.services import SearchDbSession
from app.modules.decks import profile_decks
from app.modules.decks import services as deck_services
from app.modules.decks.models import ProfileDeck, ProfileDeckCard, SeasonDeck, SeasonDeckCard
from app.modules.decks.profile_decks import ProfileDeckSaveCard
from app.modules.imports import limits as import_limits
from app.modules.imports import routes as import_routes
from app.modules.imports.dispatch import parse_import_source
from app.modules.imports.domain import ImportRow, ResolutionStatus, SourceSection
from app.modules.imports.resolution import resolve_exact_printings
from app.modules.profile import services as profile_services
from app.modules.sandbox import complete_week as sandbox_complete_week
from app.modules.sandbox import services as sandbox_services
from app.modules.sandbox import week_results as sandbox_week_results
from app.modules.seasons import lifecycle as season_lifecycle
from app.modules.seasons import playoffs as playoff_services
from app.modules.seasons import results as result_services
from app.modules.seasons import schedules as schedule_services
from app.modules.seasons import services as season_services
from app.modules.seasons import shared as season_shared
from app.modules.seasons.models import (
    Notification,
    NotificationStatus,
    NotificationType,
    Season,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonPlayoffBracket,
    SeasonPlayoffBracketStatus,
    SeasonPlayoffMatch,
    SeasonPlayoffSeed,
    SeasonResultSubmission,
    SeasonResultSubmissionDeckCard,
    SeasonRulesVersion,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.users.models import User, UserStatus
from app.modules.vault import profile_vault
from app.modules.vault import services as vault_services
from app.modules.vault.models import (
    ProfileVaultEntry,
    SeasonCardPoolEntry,
    SeasonCardPoolWeeklyIntakeEntry,
)
from tests.support.season_api_fixtures import _season_deck, _verified_context

pytestmark = pytest.mark.integration

BACKEND_ROOT = Path(__file__).resolve().parents[2]
_ALLOWED_TEST_SCHEMAS = frozenset({"psl_ci", "psl_integration"})


def _test_schema() -> str:
    environment = os.environ.get("PSL_ENVIRONMENT", "").strip().casefold()
    if environment != "test":
        pytest.fail("PSL_ENVIRONMENT=test is required for PostgreSQL integration tests.", pytrace=False)

    if not os.environ.get("PSL_DATABASE_URL"):
        pytest.fail("PSL_DATABASE_URL is required for PostgreSQL integration tests.", pytrace=False)

    schema = os.environ.get("PSL_DATABASE_SCHEMA", "").strip()
    if schema.casefold() not in _ALLOWED_TEST_SCHEMAS:
        pytest.fail(
            "PSL_DATABASE_SCHEMA must be psl_ci or psl_integration for integration tests.",
            pytrace=False,
        )
    return schema


def _alembic_scripts() -> ScriptDirectory:
    config = Config(str(BACKEND_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_ROOT / "app/db/migrations"))
    return ScriptDirectory.from_config(config)


def _alembic_head() -> str:
    head = _alembic_scripts().get_current_head()
    assert head is not None
    return head


async def _drop_test_schema(engine: AsyncEngine, schema: str) -> None:
    async with engine.begin() as connection:
        await connection.execute(
            text(f"DROP SCHEMA IF EXISTS {quote_postgres_identifier(schema)} CASCADE")
        )


@pytest.fixture(scope="module")
def integration_loop() -> Iterator[asyncio.AbstractEventLoop]:
    loop = asyncio.new_event_loop()
    try:
        yield loop
    finally:
        loop.run_until_complete(loop.shutdown_asyncgens())
        loop.close()


@pytest.fixture(scope="module")
def postgres_engine(
    integration_loop: asyncio.AbstractEventLoop,
) -> Iterator[AsyncEngine]:
    schema = _test_schema()
    db_session.get_engine.cache_clear()
    db_session.get_sessionmaker.cache_clear()
    engine = db_session.get_engine()
    try:
        yield engine
    finally:
        try:
            integration_loop.run_until_complete(_drop_test_schema(engine, schema))
        finally:
            integration_loop.run_until_complete(engine.dispose())
            db_session.get_engine.cache_clear()
            db_session.get_sessionmaker.cache_clear()


@pytest.fixture(autouse=True)
def _vault_ready_for_migration_0045(request: pytest.FixtureRequest) -> Iterator[None]:
    """This module's migration tests run migration 0045 both ways, and it refuses foil or etched
    Vault rows on the way down and floors the running pools don't add up to on the way up (#577,
    AID-499). So no test leaves either, nor a running season's foil or etched pool copy, which
    0045 would split into a foil or etched Vault row again on the next test's upgrade."""
    yield
    if "postgres_engine" not in request.fixturenames:
        return
    loop = request.getfixturevalue("integration_loop")
    sessionmaker = db_session.get_sessionmaker()

    async def forget_running_foil_and_etched_pool_copies() -> None:
        async with sessionmaker.begin() as session:
            await session.execute(
                text(
                    "DELETE FROM season_card_pool_entries AS pool USING seasons AS season "
                    "WHERE season.id = pool.season_id AND pool.finish <> 'nonfoil' "
                    "AND season.status NOT IN ('completed', 'archived')"
                )
            )

    loop.run_until_complete(forget_running_foil_and_etched_pool_copies())
    loop.run_until_complete(_align_vault_with_the_running_pools(sessionmaker))


def test_migration_head_and_runtime_search_path(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    schema = _test_schema()

    async def check_database() -> None:
        async with postgres_engine.connect() as connection:
            current_schema, search_path = (
                await connection.execute(
                    text("SELECT current_schema(), current_setting('search_path')")
                )
            ).one()
            assert current_schema == schema
            assert search_path.split(",", 1)[0].strip().strip('"') == schema

            version = await connection.scalar(
                text(
                    f"SELECT version_num FROM "
                    f"{quote_postgres_identifier(schema)}.alembic_version"
                )
            )
            assert version == _alembic_head()

            version_schema = await connection.scalar(
                text(
                    """
                    SELECT table_schema
                    FROM information_schema.tables
                    WHERE table_schema = :schema
                      AND table_name = 'alembic_version'
                    """
                ),
                {"schema": schema},
            )
            assert version_schema == schema

    integration_loop.run_until_complete(check_database())


_PRE_MIDSEASON_DROP_REVISION = "20260808_0028"
_MIDSEASON_IMPORT_OBJECTS = {"season_imports", "season_import_players", "seasons.is_hidden_import"}


_alembic_runs = 0


@pytest.fixture(autouse=True)
def _new_connections_after_alembic(request: pytest.FixtureRequest) -> Iterator[None]:
    # A downgrade below 20261204_0040 and the upgrade back recreate the
    # season_result_submission_kind type, which invalidates every statement a pooled connection
    # prepared on season_result_submissions before: later tests start on new connections.
    runs_before = _alembic_runs
    yield
    if _alembic_runs != runs_before and "postgres_engine" in request.fixturenames:
        engine = request.getfixturevalue("postgres_engine")
        request.getfixturevalue("integration_loop").run_until_complete(engine.dispose())


def _run_alembic(*args: str) -> subprocess.CompletedProcess[str]:
    global _alembic_runs
    _alembic_runs += 1
    # A subprocess keeps Alembic's logging setup and asyncio.run() out of the test process.
    return subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=BACKEND_ROOT,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


# 20261129_0032 refuses to downgrade: its Vault repair can't be undone. It changes no schema,
# so tests that need an older schema undo the revisions above it, then stamp over it to the
# revision before it.
_IRREVERSIBLE_REVISION = "20261129_0032"
_BEFORE_IRREVERSIBLE_REVISION = "20261128_0031"


def _downgrade_from_head(revision: str) -> subprocess.CompletedProcess[str]:
    # A downgrade refused below the stamp leaves the database at the stamp: start from there.
    if _BEFORE_IRREVERSIBLE_REVISION not in _run_alembic("current").stdout:
        above = _run_alembic("downgrade", _IRREVERSIBLE_REVISION)
        assert above.returncode == 0, above.stderr
        stamped = _run_alembic("stamp", _BEFORE_IRREVERSIBLE_REVISION)
        assert stamped.returncode == 0, stamped.stderr
    return _run_alembic("downgrade", revision)


async def _current_revision(engine: AsyncEngine) -> str | None:
    async with engine.connect() as connection:
        version = await connection.scalar(text("SELECT version_num FROM alembic_version"))
        return cast(str | None, version)


async def _insert_players(session: Any, *user_ids: UUID) -> None:
    # A Core insert names only these columns, so migration tests can seed older schemas too.
    await session.execute(
        insert(User).values(
            [
                {
                    "id": user_id,
                    "email": f"integration-{user_id}@example.test",
                    "username": f"integration_{user_id.hex[:20]}",
                    "password_hash": "integration-only",
                    "status": UserStatus.ACTIVE,
                }
                for user_id in user_ids
            ]
        )
    )


async def _insert_season(
    session: Any,
    season_id: UUID,
    created_by_user_id: UUID,
    status: SeasonStatus = SeasonStatus.DRAFT,
) -> None:
    # Plain SQL names only these columns, so migration tests can seed schemas from before newer
    # season columns; an ORM insert writes every mapped column.
    await session.execute(
        text(
            """
            INSERT INTO seasons (id, name, status, created_by_user_id, participant_limit)
            VALUES (:id, :name, :status, :created_by_user_id, 8)
            """
        ),
        {
            "id": season_id,
            "name": f"Integration Season {season_id.hex[:12]}",
            "status": status.value,
            "created_by_user_id": created_by_user_id,
        },
    )


async def _midseason_import_objects(engine: AsyncEngine) -> set[str]:
    async with engine.connect() as connection:
        result = await connection.execute(
            text(
                """
                SELECT table_name
                FROM information_schema.tables
                WHERE table_schema = current_schema()
                  AND table_name IN ('season_imports', 'season_import_players')
                UNION ALL
                SELECT 'seasons.' || column_name
                FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND table_name = 'seasons'
                  AND column_name = 'is_hidden_import'
                """
            )
        )
        return set(result.scalars())


def test_midseason_import_schema_is_dropped_at_head(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    objects = integration_loop.run_until_complete(_midseason_import_objects(postgres_engine))

    assert objects == set()


@pytest.mark.parametrize("leftover", ["unfinished_import", "hidden_season"])
def test_midseason_import_drop_waits_for_and_refuses_an_uncommitted_leftover(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    leftover: str,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    user_id = uuid4()
    season_id = uuid4()

    async def insert_season() -> None:
        async with sessionmaker.begin() as session:
            await _insert_players(session, user_id)
            await _insert_season(session, season_id, user_id)

    async def upgrade_while_the_leftover_is_uncommitted() -> tuple[int, str]:
        async with sessionmaker() as writer:
            if leftover == "hidden_season":
                await writer.execute(
                    text("UPDATE seasons SET is_hidden_import = true WHERE id = :season_id"),
                    {"season_id": season_id},
                )
            else:
                await writer.execute(
                    text(
                        """
                        INSERT INTO season_imports (
                            id, season_id, source_digest, status,
                            additional_pack_count, card_pool_as_of_week, created_by_user_id
                        )
                        VALUES (:id, :season_id, :digest, 'ready', 0, 1, :user_id)
                        """
                    ),
                    {
                        "id": uuid4(),
                        "season_id": season_id,
                        "digest": season_id.hex * 2,
                        "user_id": user_id,
                    },
                )
            migration = subprocess.Popen(
                [sys.executable, "-m", "alembic", "upgrade", "head"],
                cwd=BACKEND_ROOT,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            try:
                # The migration must wait on the writer's locks, then see its committed row.
                await _wait_for_a_blocked_connection(sessionmaker)
                await writer.commit()
                _, stderr = migration.communicate(timeout=120)
            finally:
                if migration.poll() is None:
                    migration.kill()
                    migration.communicate()
        return migration.returncode, stderr

    async def delete_rows() -> None:
        async with postgres_engine.begin() as connection:
            # Deleting the season cascades to its season_imports row.
            await connection.execute(
                text("DELETE FROM seasons WHERE id = :season_id"),
                {"season_id": season_id},
            )
            await connection.execute(
                text("DELETE FROM users WHERE id = :user_id"),
                {"user_id": user_id},
            )

    downgraded = _downgrade_from_head(_PRE_MIDSEASON_DROP_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        integration_loop.run_until_complete(_set_price_columns(sessionmaker, add=True))
        integration_loop.run_until_complete(insert_season())

        returncode, stderr = integration_loop.run_until_complete(
            upgrade_while_the_leftover_is_uncommitted()
        )

        assert returncode != 0
        assert "Refusing to drop the midseason import schema" in stderr
        assert (
            integration_loop.run_until_complete(_midseason_import_objects(postgres_engine))
            == _MIDSEASON_IMPORT_OBJECTS
        )
        assert integration_loop.run_until_complete(_current_revision(postgres_engine)) == (
            _PRE_MIDSEASON_DROP_REVISION
        )
    finally:
        integration_loop.run_until_complete(delete_rows())
        integration_loop.run_until_complete(_set_price_columns(sessionmaker, add=False))
        restored = _run_alembic("upgrade", "head")
        assert restored.returncode == 0, restored.stderr


_PRE_PLAYOFF_FIELD_REVISION = "20261125_0029"


async def _bracket_size_check(engine: AsyncEngine) -> str:
    async with engine.connect() as connection:
        definition = await connection.scalar(
            text(
                """
                SELECT pg_get_constraintdef(pg_constraint.oid)
                FROM pg_constraint
                JOIN pg_namespace ON pg_namespace.oid = pg_constraint.connamespace
                WHERE pg_namespace.nspname = current_schema()
                  AND pg_constraint.conname = 'season_playoff_brackets_size_ck'
                """
            )
        )
        return cast(str, definition)


def test_playoff_field_downgrade_refuses_while_a_bracket_has_a_new_size(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    user_id, season_id, schedule_id = uuid4(), uuid4(), uuid4()

    async def insert_nine_player_bracket() -> None:
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=user_id,
                    email=f"integration-{user_id}@example.test",
                    username=f"integration_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
            await session.flush()
            session.add(
                Season(
                    id=season_id,
                    name=f"Integration Season {season_id.hex[:12]}",
                    created_by_user_id=user_id,
                    participant_limit=9,
                )
            )
            await session.flush()
            session.add(
                SeasonSchedule(
                    id=schedule_id,
                    season_id=season_id,
                    kind=SeasonScheduleKind.PLAYOFF,
                    status=SeasonScheduleStatus.DRAFT,
                    version=1,
                )
            )
            await session.flush()
            session.add(
                SeasonPlayoffBracket(
                    season_id=season_id,
                    schedule_id=schedule_id,
                    status=SeasonPlayoffBracketStatus.DRAFT,
                    size=9,
                    generated_at=datetime.now(UTC),
                    generated_by_user_id=user_id,
                )
            )

    async def delete_rows() -> None:
        async with postgres_engine.begin() as connection:
            for table in ("season_playoff_brackets", "season_schedules"):
                await connection.execute(
                    text(f"DELETE FROM {table} WHERE season_id = :season_id"),
                    {"season_id": season_id},
                )
            await connection.execute(
                text("DELETE FROM seasons WHERE id = :season_id"),
                {"season_id": season_id},
            )
            await connection.execute(
                text("DELETE FROM users WHERE id = :user_id"),
                {"user_id": user_id},
            )

    assert "size <= 17" in integration_loop.run_until_complete(_bracket_size_check(postgres_engine))
    integration_loop.run_until_complete(insert_nine_player_bracket())
    try:
        refused = _downgrade_from_head(_PRE_PLAYOFF_FIELD_REVISION)

        assert refused.returncode != 0
        assert "Refusing to restore the 2, 4, 6 or 8 playoff bracket sizes" in refused.stderr
        assert integration_loop.run_until_complete(_current_revision(postgres_engine)) == (
            _BEFORE_IRREVERSIBLE_REVISION
        )
    finally:
        integration_loop.run_until_complete(delete_rows())

    downgraded = _downgrade_from_head(_PRE_PLAYOFF_FIELD_REVISION)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        assert "ARRAY[2, 4, 6, 8]" in integration_loop.run_until_complete(
            _bracket_size_check(postgres_engine)
        )
    finally:
        restored = _run_alembic("upgrade", "head")
        assert restored.returncode == 0, restored.stderr


def test_postgres_constraints_row_locks_and_rollback(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    user_id = uuid4()
    token_id = uuid4()
    email = f"integration-{user_id}@example.test"
    token_hash = f"integration-token-{token_id}"

    async def check_database() -> None:
        now = datetime.now(UTC)
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=user_id,
                    email=email,
                    username=f"integration_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
            await session.flush()
            session.add(
                AccountActionToken(
                    id=token_id,
                    user_id=user_id,
                    token_type=AccountActionTokenType.PASSWORD_RESET,
                    token_hash=token_hash,
                    sent_to_email=email,
                    expires_at=now + timedelta(hours=1),
                )
            )

        duplicate_session = sessionmaker()
        try:
            duplicate_session.add(
                User(
                    id=uuid4(),
                    email=email,
                    username=f"duplicate_{uuid4().hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
            with pytest.raises(IntegrityError):
                await duplicate_session.commit()
            await duplicate_session.rollback()

            missing_user_token = AccountActionToken(
                id=uuid4(),
                user_id=uuid4(),
                token_type=AccountActionTokenType.PASSWORD_RESET,
                token_hash=f"orphan-token-{uuid4()}",
                sent_to_email="orphan@example.test",
                expires_at=now + timedelta(hours=1),
            )
            duplicate_session.add(missing_user_token)
            with pytest.raises(IntegrityError):
                await duplicate_session.commit()
            await duplicate_session.rollback()

            assert await duplicate_session.scalar(
                select(User.id).where(User.email == email, User.id != user_id)
            ) is None
        finally:
            await duplicate_session.close()

        async with sessionmaker() as locker, sessionmaker() as waiter:
            async with locker.begin():
                locked_token = await locker.scalar(
                    select(AccountActionToken.id)
                    .where(AccountActionToken.id == token_id)
                    .with_for_update()
                )
                assert locked_token == token_id

                async with waiter.begin():
                    await waiter.execute(text("SET LOCAL lock_timeout = '250ms'"))
                    with pytest.raises(DBAPIError) as exc_info:
                        await waiter.scalar(
                            select(AccountActionToken.id)
                            .where(AccountActionToken.id == token_id)
                            .with_for_update()
                        )
                    assert "lock timeout" in str(exc_info.value).casefold()

        async with postgres_engine.begin() as connection:
            await connection.execute(
                text("DELETE FROM account_action_tokens WHERE id = :token_id"),
                {"token_id": token_id},
            )
            await connection.execute(
                text("DELETE FROM users WHERE id = :user_id"),
                {"user_id": user_id},
            )

    integration_loop.run_until_complete(check_database())


def test_reissuing_an_account_action_token_revokes_the_old_one_in_postgres(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    sessionmaker = db_session.get_sessionmaker()
    user_id = uuid4()
    email = f"reissue-{user_id}@example.test"

    async def check_database() -> None:
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=user_id,
                    email=email,
                    username=f"reissue_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.PENDING_VERIFICATION,
                )
            )

        async with sessionmaker.begin() as session:
            first = await create_account_action_token(
                session,
                user_id=user_id,
                token_type=AccountActionTokenType.EMAIL_VERIFICATION,
                sent_to_email=email,
            )

        # The old token points at the new one, so the new row must exist before that update.
        async with sessionmaker.begin() as session:
            second = await create_account_action_token(
                session,
                user_id=user_id,
                token_type=AccountActionTokenType.EMAIL_VERIFICATION,
                sent_to_email=email,
            )

        async with sessionmaker() as session:
            old_token = await session.get(AccountActionToken, first.token.id)
            assert old_token is not None
            assert old_token.revoked_at is not None
            assert old_token.replaced_by_token_id == second.token.id

    integration_loop.run_until_complete(check_database())


def test_deleting_a_pending_signup_invite_in_postgres(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    sessionmaker = db_session.get_sessionmaker()
    admin_id = uuid4()
    unused_email = f"unused-invite-{admin_id}@example.test"
    linked_email = f"linked-invite-{admin_id}@example.test"

    async def invite(email: str) -> UUID:
        async with sessionmaker() as session:
            await admin_services.create_account_invite(
                session,
                actor_user_id=admin_id,
                email=email,
                invitation_base_url="http://localhost:5173",
            )
            placeholder_id = await session.scalar(select(User.id).where(User.email == email))
            assert placeholder_id is not None
            return placeholder_id

    async def delete_invite(user_id: UUID) -> None:
        async with sessionmaker() as session:
            await admin_services.delete_account_invite(
                session,
                actor_user_id=admin_id,
                user_id=user_id,
            )

    async def check_database() -> None:
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=admin_id,
                    email=f"invite-admin-{admin_id}@example.test",
                    username=f"admin_{admin_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                    email_verified_at=datetime.now(UTC),
                )
            )

        # Sending the invite twice is the re-invite flow; the delete then removes both tokens.
        unused_id = await invite(unused_email)
        assert await invite(unused_email) == unused_id
        await delete_invite(unused_id)

        linked_id = await invite(linked_email)
        async with sessionmaker.begin() as session:
            session.add(
                AuditLog(
                    id=uuid4(),
                    actor_user_id=linked_id,
                    action="auth.register",
                    outcome=AuditOutcome.FAILED,
                )
            )
        with pytest.raises(admin_services.AccountInviteInUseError):
            await delete_invite(linked_id)

        with pytest.raises(admin_services.AccountInviteNotFoundError):
            await delete_invite(admin_id)

        async with sessionmaker() as session:
            assert await session.get(User, unused_id) is None
            assert await session.scalar(
                select(AccountActionToken.id).where(AccountActionToken.user_id == unused_id)
            ) is None
            assert await session.get(User, linked_id) is not None
            assert await session.get(User, admin_id) is not None

    integration_loop.run_until_complete(check_database())


def test_a_password_reset_for_an_invited_email_leaves_the_invite_deletable_in_postgres(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    sessionmaker = db_session.get_sessionmaker()
    admin_id = uuid4()
    invited_email = f"reset-invite-{admin_id}@example.test"

    async def check_database() -> None:
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=admin_id,
                    email=f"reset-invite-admin-{admin_id}@example.test",
                    username=f"admin_{admin_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                    email_verified_at=datetime.now(UTC),
                )
            )
        async with sessionmaker() as session:
            await admin_services.create_account_invite(
                session,
                actor_user_id=admin_id,
                email=invited_email,
                invitation_base_url="http://localhost:5173",
            )
            placeholder_id = await session.scalar(
                select(User.id).where(User.email == invited_email)
            )
            assert placeholder_id is not None

        async with sessionmaker() as session:
            preview = await auth_services.request_password_reset(
                session,
                email=invited_email,
                reset_base_url="http://localhost:5173",
            )
            assert preview is None
            assert await session.scalar(
                select(AccountActionToken.id).where(
                    AccountActionToken.user_id == placeholder_id,
                    AccountActionToken.token_type == AccountActionTokenType.PASSWORD_RESET,
                )
            ) is None

        # A reset token for the placeholder (not issued by the app any more) is refused too.
        async with sessionmaker.begin() as session:
            created_token = await create_account_action_token(
                session,
                user_id=placeholder_id,
                token_type=AccountActionTokenType.PASSWORD_RESET,
                sent_to_email=invited_email,
            )
        async with sessionmaker() as session:
            with pytest.raises(auth_services.InvalidAccountActionTokenError):
                await auth_services.reset_password_with_token(
                    session,
                    raw_token=created_token.raw_token,
                    password="correct horse battery staple",
                )

        async with sessionmaker() as session:
            assert await session.scalar(
                select(func.count())
                .select_from(AuditLog)
                .where(AuditLog.actor_user_id == placeholder_id)
            ) == 0
            await admin_services.delete_account_invite(
                session,
                actor_user_id=admin_id,
                user_id=placeholder_id,
            )

        async with sessionmaker() as session:
            assert await session.get(User, placeholder_id) is None

    integration_loop.run_until_complete(check_database())


def test_an_invite_token_refused_by_verify_email_leaves_the_invite_deletable_in_postgres(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    sessionmaker = db_session.get_sessionmaker()
    admin_id = uuid4()
    invited_email = f"verify-invite-{admin_id}@example.test"

    async def check_database() -> None:
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=admin_id,
                    email=f"verify-invite-admin-{admin_id}@example.test",
                    username=f"admin_{admin_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                    email_verified_at=datetime.now(UTC),
                )
            )
        async with sessionmaker() as session:
            preview = await admin_services.create_account_invite(
                session,
                actor_user_id=admin_id,
                email=invited_email,
                invitation_base_url="http://localhost:5173",
            )
            placeholder_id = await session.scalar(
                select(User.id).where(User.email == invited_email)
            )
            assert placeholder_id is not None
        invite_token = unquote(preview.action_url.split("#token=", 1)[1])

        # The invite email reads like a verify email, so the invitee may paste its token there.
        async with sessionmaker() as session:
            with pytest.raises(auth_services.InvalidAccountActionTokenError):
                await auth_services.verify_email(session, raw_token=invite_token)

        async with sessionmaker() as session:
            await admin_services.delete_account_invite(
                session,
                actor_user_id=admin_id,
                user_id=placeholder_id,
            )

        async with sessionmaker() as session:
            assert await session.get(User, placeholder_id) is None
            assert await session.scalar(
                select(AccountActionToken.id).where(AccountActionToken.user_id == placeholder_id)
            ) is None
            # The refusal stays on record, naming the invite only as its resource.
            assert await session.scalar(
                select(func.count())
                .select_from(AuditLog)
                .where(
                    AuditLog.action == "auth.email_verification",
                    AuditLog.resource_id == placeholder_id,
                    AuditLog.actor_user_id.is_(None),
                )
            ) == 1

    integration_loop.run_until_complete(check_database())


@pytest.mark.usefixtures("postgres_engine")
def test_admin_member_search_finds_a_pending_invite_by_its_email_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    admin_id = uuid4()
    admin_email = f"search-admin-{admin_id}@example.test"
    first_email = f"first-invitee-{admin_id}@example.test"
    second_email = f"second-invitee-{admin_id}@example.test"

    async def search(query: str) -> list[str]:
        async with sessionmaker() as session:
            page = await admin_services.list_admin_members(
                session, query=query, limit=25, offset=0
            )
            return [view.user.email for view in page.results]

    async def check_search() -> None:
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=admin_id,
                    email=admin_email,
                    username=f"admin_{admin_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                    email_verified_at=datetime.now(UTC),
                )
            )
        for email in (first_email, second_email):
            async with sessionmaker() as session:
                await admin_services.create_account_invite(
                    session,
                    actor_user_id=admin_id,
                    email=email,
                    invitation_base_url="http://localhost:5173",
                )

        assert await search(second_email.upper()) == [second_email]
        # Registered members' emails stay hidden, so they are not searchable either.
        assert await search(admin_email) == []

    integration_loop.run_until_complete(check_search())


@pytest.mark.parametrize("winner", ["signup", "delete"])
@pytest.mark.usefixtures("postgres_engine")
def test_signup_and_invite_deletion_racing_for_the_same_invite_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    winner: str,
) -> None:
    # Both paths must lock the invite token before the account, or they deadlock.
    sessionmaker = db_session.get_sessionmaker()
    admin_id, invitee_id = uuid4(), uuid4()

    async def check_race() -> None:
        winner_paused, resume_winner = asyncio.Event(), asyncio.Event()

        async def pause_winner(original: Any, *args: Any, **kwargs: Any) -> Any:
            winner_paused.set()
            await resume_winner.wait()
            return await original(*args, **kwargs)

        if winner == "signup":
            # Signup holds the token lock here, before it updates the account.
            original_conflicts = auth_services._username_conflicts
            monkeypatch.setattr(
                auth_services,
                "_username_conflicts",
                lambda *args, **kwargs: pause_winner(original_conflicts, *args, **kwargs),
            )
        else:
            # Deletion holds every lock it needs here, before it commits.
            original_audit = admin_services._write_account_invite_audit
            monkeypatch.setattr(
                admin_services,
                "_write_account_invite_audit",
                lambda *args, **kwargs: pause_winner(original_audit, *args, **kwargs),
            )

        async with sessionmaker.begin() as session:
            for user_id, username, verified_at in (
                (admin_id, f"admin_{admin_id.hex[:20]}", datetime.now(UTC)),
                (invitee_id, f"invite_{invitee_id.hex[:16]}", None),
            ):
                session.add(
                    User(
                        id=user_id,
                        email=f"race-{user_id}@example.test",
                        username=username,
                        password_hash="integration-only",
                        status=(
                            UserStatus.ACTIVE if verified_at else UserStatus.PENDING_VERIFICATION
                        ),
                        email_verified_at=verified_at,
                    )
                )
            await session.flush()
            created = await create_account_action_token(
                session,
                user_id=invitee_id,
                token_type=AccountActionTokenType.EMAIL_VERIFICATION,
                sent_to_email=f"race-{invitee_id}@example.test",
            )

        async with sessionmaker() as signup_session, sessionmaker() as delete_session:

            def start_signup() -> asyncio.Task[Any]:
                return asyncio.create_task(
                    auth_services.register_user(
                        signup_session,
                        username=f"racer{invitee_id.hex[:8]}",
                        password="Integration-Signup-Pass-2026!",
                        invite_token=created.raw_token,
                        verification_base_url="http://localhost:5173",
                    )
                )

            def start_delete() -> asyncio.Task[Any]:
                return asyncio.create_task(
                    admin_services.delete_account_invite(
                        delete_session,
                        actor_user_id=admin_id,
                        user_id=invitee_id,
                    )
                )

            start_winner, start_loser, loser_error = (
                (start_signup, start_delete, admin_services.AccountInviteNotFoundError)
                if winner == "signup"
                else (start_delete, start_signup, auth_services.InvalidAccountActionTokenError)
            )
            winner_task = start_winner()
            await asyncio.wait_for(winner_paused.wait(), timeout=10)
            loser_task = start_loser()
            await _wait_for_a_blocked_connection(sessionmaker)
            resume_winner.set()

            await asyncio.wait_for(winner_task, timeout=10)
            with pytest.raises(loser_error):
                await asyncio.wait_for(loser_task, timeout=10)

        async with sessionmaker() as session:
            invitee = await session.get(User, invitee_id)
            if winner == "signup":
                assert invitee is not None
                assert invitee.email_verified_at is not None
            else:
                assert invitee is None

    integration_loop.run_until_complete(check_race())


def test_auth_rate_limit_is_atomic_and_survives_limiter_restart(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    del postgres_engine
    settings = Settings(
        environment="test",
        auth_rate_limit_max_attempts=3,
        auth_rate_limit_window_seconds=60.0,
        auth_rate_limit_key="integration-auth-rate-limit-key",
    )
    request = cast(
        Any,
        SimpleNamespace(
            client=SimpleNamespace(host=f"auth-rate-limit-{uuid4().hex}"),
            url=SimpleNamespace(path="/api/v1/auth/login"),
        ),
    )

    async def attempt(limiter: auth_dependencies.PostgresAuthRateLimiter) -> bool:
        try:
            await limiter.enforce(request, settings=settings)
        except ApiError as exc:
            assert exc.code == "rate_limit_exceeded"
            return False
        return True

    async def check_database() -> None:
        limiters = [auth_dependencies.PostgresAuthRateLimiter() for _ in range(8)]
        results = await asyncio.gather(*(attempt(limiter) for limiter in limiters))
        assert sum(results) == settings.auth_rate_limit_max_attempts

        restarted_limiter = auth_dependencies.PostgresAuthRateLimiter()
        with pytest.raises(ApiError) as exc_info:
            await restarted_limiter.enforce(request, settings=settings)
        assert exc_info.value.code == "rate_limit_exceeded"

    integration_loop.run_until_complete(check_database())


def test_auth_rate_limit_fixed_window_resets_at_boundary(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    settings = Settings(
        environment="test",
        auth_rate_limit_max_attempts=2,
        auth_rate_limit_window_seconds=60.0,
        auth_rate_limit_key="integration-auth-rate-limit-boundary-key",
    )
    request = cast(
        Any,
        SimpleNamespace(
            client=SimpleNamespace(host=f"auth-rate-limit-boundary-{uuid4().hex}"),
            url=SimpleNamespace(path="/api/v1/auth/login"),
        ),
    )

    async def attempt(limiter: auth_dependencies.PostgresAuthRateLimiter) -> bool:
        try:
            await limiter.enforce(request, settings=settings)
        except ApiError as exc:
            assert exc.code == "rate_limit_exceeded"
            return False
        return True

    async def check_database() -> None:
        limiter = auth_dependencies.PostgresAuthRateLimiter()
        assert await attempt(limiter)
        assert await attempt(limiter)
        assert not await attempt(limiter)

        scope, client_key_hash = auth_dependencies._auth_rate_limit_key(
            request,
            scope="auth.login",
            settings=settings,
        )
        async with postgres_engine.begin() as connection:
            await connection.execute(
                text(
                    """
                    UPDATE auth_rate_limit_counters
                    SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second'
                    WHERE scope = :scope AND client_key_hash = :client_key_hash
                    """
                ),
                {"scope": scope, "client_key_hash": client_key_hash},
            )

        assert await attempt(auth_dependencies.PostgresAuthRateLimiter())
        assert await attempt(auth_dependencies.PostgresAuthRateLimiter())
        assert not await attempt(auth_dependencies.PostgresAuthRateLimiter())

    integration_loop.run_until_complete(check_database())


def test_import_rate_limit_is_shared_by_separate_engines(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Two engines with their own pools stand in for two workers on one database (#115).
    settings = Settings(environment="test", auth_rate_limit_key="integration-import-rate-limit-key")
    engines = [postgres_engine, db_session.get_engine.__wrapped__()]
    used: list[AsyncEngine] = []

    def next_engine() -> AsyncEngine:
        used.append(engines[len(used) % 2])
        return used[-1]

    monkeypatch.setattr(auth_dependencies, "get_engine", next_engine)
    user_id = uuid4()

    async def consume(scope: str, user: UUID = user_id) -> bool:
        limiter = import_routes.PostgresImportRateLimiter()
        return await limiter.consume(scope=scope, user_id=user, settings=settings)

    async def check_database() -> None:
        try:
            results = await asyncio.gather(*(consume("import.commit") for _ in range(14)))
            assert sum(results) == 10
            assert not await consume("import.commit")
            assert await consume("import.preview")
            assert await consume("import.commit", uuid4())
        finally:
            await engines[1].dispose()
        assert {id(engine) for engine in used} == {id(engine) for engine in engines}

    integration_loop.run_until_complete(check_database())


@pytest.mark.usefixtures("postgres_engine")
def test_an_import_request_needs_one_pool_connection_and_invalid_imports_still_count(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # AID-077: with a one-connection pool, a request that kept its auth read open while the
    # limiter waited for a second connection would time out into a 503.
    settings = get_settings()
    assert settings.database_url
    engine = create_async_engine(
        settings.database_url,
        pool_size=1,
        max_overflow=0,
        pool_timeout=2,
        connect_args={"server_settings": {"search_path": settings.database_schema}},
    )
    sessionmaker = async_sessionmaker(bind=engine, expire_on_commit=False)
    monkeypatch.setattr(db_session, "get_sessionmaker", lambda: sessionmaker)
    monkeypatch.setattr(auth_dependencies, "get_engine", lambda: engine)
    monkeypatch.setattr(import_limits, "MAX_ROWS", 2)
    user_id = uuid4()
    counter_key = auth_dependencies.rate_limit_client_key(
        str(user_id), purpose="import.commit-rate-limit-user", settings=settings
    )
    too_many_rows = {"rows": [{"card_printing_id": str(uuid4()), "quantity": 1}] * 3}

    async def scenario() -> None:
        async with sessionmaker.begin() as session:
            user = User(
                id=user_id,
                email=f"import-pool-{user_id}@example.test",
                username=f"import_pool_{user_id.hex[:16]}",
                password_hash="integration-only",
                status=UserStatus.ACTIVE,
                email_verified_at=utc_now(),
            )
            session.add(user)
            await session.flush()
            await rbac.ensure_member_role_for_verified_user(
                session, user=user, reason="integration", audit=False
            )
            created = await create_user_session(session, user_id=user_id)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            cookies={settings.session_cookie_name: created.raw_session_token},
            headers={"origin": "http://testserver"},
        ) as client:
            preview = await client.post(
                "/api/v1/imports/preview", json={"destination": "profile_vault", "text": "1 Opt"}
            )
            commit = await client.post("/api/v1/imports/commit/profile-vault", json=too_many_rows)

        assert preview.status_code == 200, preview.json()
        assert commit.json()["error"]["code"] == "import_row_limit_exceeded"
        async with engine.connect() as connection:
            spent = await connection.scalar(
                text(
                    "SELECT attempt_count FROM auth_rate_limit_counters"
                    " WHERE scope = 'import.commit' AND client_key_hash = :key"
                ),
                {"key": counter_key},
            )
            vault_rows = await connection.scalar(
                select(func.count())
                .select_from(ProfileVaultEntry)
                .where(ProfileVaultEntry.user_id == user_id)
            )
        # The rejected commit spent its request durably and wrote no Vault rows.
        assert spent == 1
        assert vault_rows == 0

    try:
        integration_loop.run_until_complete(scenario())
    finally:
        integration_loop.run_until_complete(engine.dispose())


class _WatchedImportSlots(asyncio.Semaphore):
    """The import slots, noting the most held at once and when a request queues for one."""

    def __init__(self) -> None:
        super().__init__(import_routes.IMPORT_PARSE_MAX_CONCURRENCY)
        self.held = self.peak = 0
        self.queued = asyncio.Event()

    async def acquire(self) -> Literal[True]:
        if self.locked():
            self.queued.set()
        await super().acquire()
        self.held += 1
        self.peak = max(self.peak, self.held)
        return True

    def release(self) -> None:
        self.held -= 1
        super().release()


@pytest.mark.usefixtures("postgres_engine")
def test_two_paused_previews_and_a_queued_export_finish_on_one_pool_connection(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # #923: a request that waited for an import slot while holding the only pool connection
    # would leave the two slot holders' card lookups to time out.
    settings = get_settings()
    assert settings.database_url
    engine = create_async_engine(
        settings.database_url,
        pool_size=1,
        max_overflow=0,
        pool_timeout=2,
        connect_args={"server_settings": {"search_path": settings.database_schema}},
    )
    sessionmaker = async_sessionmaker(bind=engine, expire_on_commit=False)
    monkeypatch.setattr(db_session, "get_sessionmaker", lambda: sessionmaker)
    monkeypatch.setattr(auth_dependencies, "get_engine", lambda: engine)
    slots = _WatchedImportSlots()
    monkeypatch.setattr(import_routes, "_import_parse_slots", slots)
    parsing = threading.Semaphore(0)
    resume = threading.Event()

    def paused_parse(**kwargs: Any) -> Any:
        parsing.release()
        resume.wait(10)
        return parse_import_source(**kwargs)

    monkeypatch.setattr(import_routes, "parse_import_source", paused_parse)
    user_id = uuid4()

    async def scenario() -> list[httpx.Response]:
        async with sessionmaker.begin() as session:
            user = User(
                id=user_id,
                email=f"import-slots-{user_id}@example.test",
                username=f"import_slots_{user_id.hex[:16]}",
                password_hash="integration-only",
                status=UserStatus.ACTIVE,
                email_verified_at=utc_now(),
            )
            session.add(user)
            await session.flush()
            await rbac.ensure_member_role_for_verified_user(
                session, user=user, reason="integration", audit=False
            )
            created = await create_user_session(session, user_id=user_id)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            cookies={settings.session_cookie_name: created.raw_session_token},
            headers={"origin": "http://testserver"},
        ) as client:
            previews = [
                asyncio.create_task(
                    client.post(
                        "/api/v1/imports/preview",
                        json={"destination": "profile_vault", "text": "1 Opt"},
                    )
                )
                for _ in range(2)
            ]
            for _ in previews:
                assert await asyncio.to_thread(parsing.acquire, timeout=10)
            export = asyncio.create_task(
                client.get("/api/v1/profile/me/vault/download", params={"format": "csv"})
            )
            await asyncio.wait_for(slots.queued.wait(), 10)
            resume.set()
            return await asyncio.wait_for(asyncio.gather(*previews, export), 30)

    try:
        responses = integration_loop.run_until_complete(scenario())
    finally:
        resume.set()
        integration_loop.run_until_complete(engine.dispose())

    assert [response.status_code for response in responses] == [200] * 3, [
        response.text for response in responses
    ]
    assert slots.peak == import_routes.IMPORT_PARSE_MAX_CONCURRENCY
    assert (slots.held, slots._value) == (0, import_routes.IMPORT_PARSE_MAX_CONCURRENCY)


@pytest.mark.usefixtures("postgres_engine")
def test_a_trusted_browser_signs_in_past_a_locked_out_name_and_the_cli_clears_one_count_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # #387: the player's own browser keeps signing in while strangers use up the shared
    # per-account count (#338), and the admin command clears one name's count.
    settings = Settings(environment="test", auth_rate_limit_key="integration-trusted-browser-key")
    suffix = uuid4().hex[:12]
    username, email = f"trusted_{suffix}", f"trusted-{suffix}@example.test"
    password, wrong = "Trusted-Browser-Passw0rd!", "Wrong-Browser-Passw0rd!"

    def counter_key(identifier: str) -> str:
        return auth_dependencies.rate_limit_client_key(
            identifier, purpose="auth.login_identifier-rate-limit-identifier", settings=settings
        )

    def client(address: str) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app, client=(address, 50000)),
            base_url="http://testserver",
            headers={"origin": "http://testserver"},
        )

    async def sign_in(browser: httpx.AsyncClient, identifier: str, secret: str = password) -> int:
        response = await browser.post(
            "/api/v1/auth/login", json={"identifier": identifier, "password": secret}
        )
        return response.status_code

    async def from_address(address: str, identifier: str, secret: str = password) -> int:
        async with client(address) as stranger:
            return await sign_in(stranger, identifier, secret)

    async def counts(scope: str) -> dict[str, int]:
        async with db_session.get_engine().connect() as connection:
            rows = await connection.execute(
                text(
                    "SELECT client_key_hash, attempt_count FROM auth_rate_limit_counters"
                    " WHERE scope = :scope"
                ),
                {"scope": scope},
            )
            return {key: count for key, count in rows.tuples()}

    async def scenario() -> None:
        async with db_session.get_sessionmaker().begin() as session:
            session.add(
                User(
                    id=uuid4(),
                    email=email,
                    username=username,
                    password_hash=auth_services.hash_password(
                        password, email=email, username=username
                    ),
                    status=UserStatus.ACTIVE,
                    email_verified_at=utc_now(),
                )
            )

        async with client("198.51.100.10") as browser:
            assert await sign_in(browser, username) == 200
            assert browser.cookies.get("psl_trusted_browser")
            for attempt in range(9):
                assert await from_address(f"203.0.113.{attempt}", username, wrong) == 401
            assert await from_address("203.0.113.100", username) == 429
            assert await sign_in(browser, username) == 200

        trusted = await counts("auth.login_trusted_browser")
        assert list(trusted.values()) == [1]
        assert all(key.startswith("hmac-sha256:") for key in trusted)
        assert await from_address("203.0.113.101", email, wrong) == 401

        async with db_session.get_sessionmaker()() as session:
            assert await admin_cli.clear_login_identifier_count(
                session, identifier=username, settings=settings
            )
        async with db_session.get_sessionmaker()() as session:
            assert not await admin_cli.clear_login_identifier_count(
                session, identifier=username, settings=settings
            )
        shared = await counts("auth.login_identifier")
        assert counter_key(username) not in shared
        assert shared[counter_key(email)] == 1

        assert await from_address("203.0.113.102", username) == 200
        assert (await counts("auth.login_identifier"))[counter_key(username)] == 1

    app.dependency_overrides[get_settings] = lambda: settings
    try:
        integration_loop.run_until_complete(scenario())
    finally:
        app.dependency_overrides.pop(get_settings, None)


@pytest.mark.usefixtures("postgres_engine")
def test_a_sign_in_burst_larger_than_the_pool_leaves_a_connection_for_readiness_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # #389: each sign-in waiting for a password check held its connection, so a burst larger
    # than the default pool (5 + 10 overflow) made /readyz miss its 1 s database check.
    pool_capacity = 5 + 10
    burst = pool_capacity + 5
    settings = Settings(
        environment="test",
        auth_rate_limit_max_attempts=1000,
        auth_rate_limit_key="integration-sign-in-burst-key",
    )
    suffix = uuid4().hex[:12]
    waiting = 0

    async def scenario() -> None:
        nonlocal waiting
        release = asyncio.Event()

        async def held_password_check(*args: object, **kwargs: object) -> bool:
            nonlocal waiting
            waiting += 1
            await release.wait()
            return False

        monkeypatch.setattr(auth_services, "run_password_work", held_password_check)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app, client=("198.51.100.89", 50000)),
            base_url="http://testserver",
            headers={"origin": "http://testserver"},
        ) as client:
            sign_ins = [
                asyncio.create_task(
                    client.post(
                        "/api/v1/auth/login",
                        json={"identifier": f"burst_{suffix}_{index}", "password": "Wrong1!"},
                    )
                )
                for index in range(burst)
            ]
            try:
                async with asyncio.timeout(5):
                    while waiting < pool_capacity:
                        await asyncio.sleep(0.01)
                ready = await client.get("/readyz")
            finally:
                release.set()
            answers = await asyncio.gather(*sign_ins)

        assert ready.status_code == 200, ready.json()
        assert [answer.status_code for answer in answers] == [401] * burst

    app.dependency_overrides[get_settings] = lambda: settings
    try:
        integration_loop.run_until_complete(scenario())
    finally:
        app.dependency_overrides.pop(get_settings, None)


def _sets_a_session_cookie(response: httpx.Response) -> bool:
    """True when a Set-Cookie header gives the session cookie a value; clearing it doesn't count."""
    prefix = f"{get_settings().session_cookie_name}="
    return any(
        header.startswith(prefix) and header.split(";", 1)[0].removeprefix(prefix).strip('"')
        for header in response.headers.get_list("set-cookie")
    )


def _clears_the_session_cookie(response: httpx.Response) -> bool:
    """True when the only Set-Cookie header is logout's clear: empty value, expired now."""
    headers = response.headers.get_list("set-cookie")
    if len(headers) != 1:
        return False
    attributes = headers[0].split("; ")
    return attributes[0] == f'{get_settings().session_cookie_name}=""' and {
        "Max-Age=0",
        "Path=/",
        "HttpOnly",
        "SameSite=lax",
    } <= set(attributes)


@pytest.mark.usefixtures("postgres_engine")
def test_an_expired_session_is_refused_and_not_extended_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # #596: a session whose stored expires_at has passed is refused and left as it was. A live
    # session for the same account signs in first, so the 401 comes from the expiry, not the setup.
    settings = get_settings()
    user_id = uuid4()

    async def me(raw_session_token: str) -> httpx.Response:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            cookies={settings.session_cookie_name: raw_session_token},
        ) as client:
            return await client.get("/api/v1/auth/me")

    async def scenario() -> None:
        async with db_session.get_sessionmaker().begin() as session:
            session.add(
                User(
                    id=user_id,
                    email=f"expired-session-{user_id}@example.test",
                    username=f"expired_{user_id.hex[:16]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                    email_verified_at=utc_now(),
                )
            )
            await session.flush()
            live = await create_user_session(session, user_id=user_id)
            expired = await create_user_session(
                session, user_id=user_id, now=utc_now() - SESSION_TTL - timedelta(minutes=1)
            )
            expires_at = expired.session.expires_at

        assert (await me(live.raw_session_token)).status_code == 200
        response = await me(expired.raw_session_token)

        assert response.status_code == 401
        assert response.json()["error"]["code"] == "unauthenticated"
        assert not _sets_a_session_cookie(response)
        # #617: the refusal tells the browser to drop the dead cookie.
        assert _clears_the_session_cookie(response)
        async with db_session.get_engine().connect() as connection:
            stored = await connection.scalar(
                select(UserSession.expires_at).where(UserSession.id == expired.session.id)
            )
        assert stored == expires_at

    integration_loop.run_until_complete(scenario())


_OLD_PARAMETER_HASHER = PasswordHasher(time_cost=1, memory_cost=8, parallelism=1)


async def _add_sign_in_user(user_id: UUID, username: str, password_hash: str) -> None:
    async with db_session.get_sessionmaker().begin() as session:
        session.add(
            User(
                id=user_id,
                email=f"{username}@example.test",
                username=username,
                password_hash=password_hash,
                status=UserStatus.ACTIVE,
                email_verified_at=utc_now(),
            )
        )


async def _sign_in(
    identifier: str,
    password: str,
    *,
    monkeypatch: pytest.MonkeyPatch,
    before_password_work: Callable[[AsyncSession], Awaitable[None]],
) -> tuple[str, type[auth_services.AuthServiceError] | None]:
    """Sign in through the service; returns the audit request id and the error class, if any."""
    request_id = f"sign-in-{uuid4().hex}"
    async with db_session.get_sessionmaker()() as session:

        async def password_work(func: Any, /, *args: Any, **kwargs: Any) -> Any:
            await before_password_work(session)
            return await auth_passwords.run_password_work(func, *args, **kwargs)

        monkeypatch.setattr(auth_services, "run_password_work", password_work)
        try:
            await auth_services.login_user(
                session,
                identifier=identifier,
                password=password,
                request_context=auth_services.AuthRequestContext(request_id=request_id),
            )
        except auth_services.AuthServiceError as exc:
            return request_id, type(exc)
    return request_id, None


async def _login_audits(request_id: str) -> list[tuple[AuditOutcome, object, UUID | None]]:
    async with db_session.get_engine().connect() as connection:
        rows = await connection.execute(
            select(AuditLog.outcome, AuditLog.metadata_json, AuditLog.actor_user_id).where(
                AuditLog.request_id == request_id, AuditLog.action == "auth.login"
            )
        )
        return [(outcome, metadata.get("reason"), actor) for outcome, metadata, actor in rows]


async def _stored_hash_and_session_count(user_id: UUID) -> tuple[str | None, int | None]:
    async with db_session.get_engine().connect() as connection:
        stored_hash = await connection.scalar(select(User.password_hash).where(User.id == user_id))
        sessions = await connection.scalar(
            select(func.count()).select_from(UserSession).where(UserSession.user_id == user_id)
        )
    return stored_hash, sessions


@pytest.mark.usefixtures("postgres_engine")
def test_sign_in_checks_the_password_with_no_open_transaction_and_answers_as_before_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # #389: a sign-in ends its read before the password check, so it waits for a hash slot
    # without a connection. Answers, audit rows, sessions and the old-hash rehash are unchanged.
    password = "Released-Connection-Passw0rd!"
    user_id = uuid4()
    username = f"released_{user_id.hex[:12]}"
    old_hash = _OLD_PARAMETER_HASHER.hash(password)
    open_transactions: list[bool] = []

    async def record_open_transaction(session: AsyncSession) -> None:
        open_transactions.append(session.in_transaction())

    async def sign_in(
        identifier: str, secret: str
    ) -> tuple[str, type[auth_services.AuthServiceError] | None]:
        return await _sign_in(
            identifier,
            secret,
            monkeypatch=monkeypatch,
            before_password_work=record_open_transaction,
        )

    async def scenario() -> None:
        await _add_sign_in_user(user_id, username, old_hash)

        unknown_request, unknown_error = await sign_in(f"missing_{user_id.hex[:12]}", password)
        wrong_request, wrong_error = await sign_in(username, "Wrong-Released-Passw0rd!")
        assert unknown_error is wrong_error is auth_services.InvalidCredentialsError
        assert await _stored_hash_and_session_count(user_id) == (old_hash, 0)

        success_request, success_error = await sign_in(username, password)
        assert success_error is None
        stored_hash, sessions = await _stored_hash_and_session_count(user_id)
        assert sessions == 1
        assert stored_hash is not None and stored_hash != old_hash
        assert auth_passwords.verify_password(stored_hash, password)
        assert not auth_passwords.password_hash_needs_rehash(stored_hash)

        failed = (AuditOutcome.FAILED, "invalid_credentials", None)
        assert await _login_audits(unknown_request) == [failed]
        assert await _login_audits(wrong_request) == [failed]
        assert await _login_audits(success_request) == [(AuditOutcome.SUCCEEDED, None, user_id)]
        # Unknown, wrong, then the success's verify and rehash: none holds a transaction.
        assert open_transactions == [False] * 4

    integration_loop.run_until_complete(scenario())


@pytest.mark.parametrize("change", ["password", "disabled"])
@pytest.mark.usefixtures("postgres_engine")
def test_a_password_change_or_disable_during_the_password_check_fails_the_sign_in_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    change: str,
) -> None:
    # #389 (AID-280): with no transaction held, the account can change while the sign-in waits
    # for its password check. The sign-in rechecks before writing: it fails as a wrong password
    # (or a disabled account) would, creates no session and never rehashes over a new hash.
    password = "Changed-While-Waiting-Passw0rd!"
    user_id = uuid4()
    username = f"changed_{user_id.hex[:12]}"
    old_hash = _OLD_PARAMETER_HASHER.hash(password)
    new_hash = auth_services.hash_password("Replaced-While-Waiting-Passw0rd!")
    changes: dict[str, dict[str, object]] = {
        "password": {"password_hash": new_hash},
        "disabled": {"status": UserStatus.DISABLED},
    }
    expected_error, expected_audit, expected_hash = {
        "password": (
            auth_services.InvalidCredentialsError,
            (AuditOutcome.FAILED, "invalid_credentials", None),
            new_hash,
        ),
        "disabled": (
            auth_services.AccountDisabledError,
            (AuditOutcome.DENIED, "account_disabled", user_id),
            old_hash,
        ),
    }[change]
    changed: list[bool] = []

    async def change_the_account_once(session: AsyncSession) -> None:
        if changed:
            return
        changed.append(True)
        async with db_session.get_sessionmaker().begin() as other:
            await other.execute(update(User).where(User.id == user_id).values(**changes[change]))

    async def scenario() -> None:
        await _add_sign_in_user(user_id, username, old_hash)
        request_id, error = await _sign_in(
            username,
            password,
            monkeypatch=monkeypatch,
            before_password_work=change_the_account_once,
        )
        assert error is expected_error
        assert await _login_audits(request_id) == [expected_audit]
        assert await _stored_hash_and_session_count(user_id) == (expected_hash, 0)

    integration_loop.run_until_complete(scenario())


@pytest.mark.usefixtures("postgres_engine")
def test_a_sign_in_locks_the_account_row_until_its_session_commits_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # #389 (AID-281): the reread after the password check locks the user row (FOR NO KEY
    # UPDATE) until the session commits, so a password change cannot land in between: it
    # waits, then its revocation removes the new session.
    password, new_password = "Locked-Reread-Passw0rd!", "Changed-After-Lock-Passw0rd!"
    user_id = uuid4()
    username = f"locked_{user_id.hex[:12]}"
    real_create_user_session = auth_services.create_user_session

    async def no_account_change(session: AsyncSession) -> None:
        return None

    async def update_the_hash() -> None:
        async with db_session.get_engine().begin() as connection:
            await connection.execute(text("SET LOCAL lock_timeout = '200ms'"))
            await connection.execute(
                update(User).where(User.id == user_id).values(password_hash="integration-only")
            )

    async def change_the_password() -> None:
        async with db_session.get_sessionmaker()() as session:
            await auth_services.change_password(
                session, user_id=user_id, current_password=password, new_password=new_password
            )

    async def scenario() -> None:
        await _add_sign_in_user(user_id, username, auth_services.hash_password(password))
        locked, resume = asyncio.Event(), asyncio.Event()

        async def paused_create_user_session(*args: Any, **kwargs: Any) -> Any:
            locked.set()
            await resume.wait()
            return await real_create_user_session(*args, **kwargs)

        monkeypatch.setattr(auth_services, "create_user_session", paused_create_user_session)
        sign_in = asyncio.create_task(
            _sign_in(
                username,
                password,
                monkeypatch=monkeypatch,
                before_password_work=no_account_change,
            )
        )
        change: asyncio.Task[None] | None = None
        try:
            async with asyncio.timeout(5):
                await locked.wait()
            with pytest.raises(DBAPIError) as exc_info:
                await update_the_hash()
            assert "lock timeout" in str(exc_info.value).casefold()

            change = asyncio.create_task(change_the_password())
            await _wait_for_a_blocked_connection(db_session.get_sessionmaker())
        finally:
            resume.set()
            await asyncio.wait([sign_in])
        assert sign_in.result()[1] is None
        assert change is not None
        await change

        stored_hash, sessions = await _stored_hash_and_session_count(user_id)
        assert sessions == 1
        assert stored_hash is not None and auth_passwords.verify_password(stored_hash, new_password)
        async with db_session.get_engine().connect() as connection:
            revoked_at = await connection.scalar(
                select(UserSession.revoked_at).where(UserSession.user_id == user_id)
            )
        assert revoked_at is not None
        await update_the_hash()

    integration_loop.run_until_complete(scenario())


@pytest.mark.usefixtures("postgres_engine")
def test_only_one_of_two_password_changes_from_the_same_password_succeeds_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # #808: both changes check the same current password before either writes. The second waits
    # for the first one's row lock, then reads the replaced hash and is refused.
    password = "Shared-Start-Passw0rd!"
    new_passwords = ("First-Rival-Passw0rd!", "Second-Rival-Passw0rd!")
    user_id = uuid4()
    real_revoke_all_user_sessions = auth_services.revoke_all_user_sessions
    both_hashed = asyncio.Barrier(2)
    first_wrote, resume = asyncio.Event(), asyncio.Event()

    async def password_work(func: Any, /, *args: Any, **kwargs: Any) -> Any:
        result = await auth_passwords.run_password_work(func, *args, **kwargs)
        if func is auth_passwords.hash_password:
            await both_hashed.wait()
        return result

    async def revoke_then_pause_the_first(*args: Any, **kwargs: Any) -> int:
        revoked = await real_revoke_all_user_sessions(*args, **kwargs)
        if not first_wrote.is_set():
            first_wrote.set()
            await resume.wait()
        return revoked

    async def change_to(new_password: str) -> type[auth_services.AuthServiceError] | None:
        async with db_session.get_sessionmaker()() as session:
            try:
                await auth_services.change_password(
                    session, user_id=user_id, current_password=password, new_password=new_password
                )
            except auth_services.AuthServiceError as exc:
                return type(exc)
        return None

    async def scenario() -> None:
        await _add_sign_in_user(
            user_id, f"rivals_{user_id.hex[:12]}", auth_services.hash_password(password)
        )
        async with db_session.get_sessionmaker().begin() as session:
            for _ in range(2):
                await create_user_session(session, user_id=user_id)
        monkeypatch.setattr(auth_services, "run_password_work", password_work)
        monkeypatch.setattr(auth_services, "revoke_all_user_sessions", revoke_then_pause_the_first)

        changes = [asyncio.create_task(change_to(new_password)) for new_password in new_passwords]
        try:
            async with asyncio.timeout(10):
                await first_wrote.wait()
            await _wait_for_a_blocked_connection(db_session.get_sessionmaker())
        finally:
            resume.set()
            async with asyncio.timeout(10):
                errors = await asyncio.gather(*changes)

        assert errors.count(None) == 1
        assert errors.count(auth_services.InvalidCredentialsError) == 1
        stored_hash, sessions = await _stored_hash_and_session_count(user_id)
        # A bare bool, so a failure prints no password or hash.
        stored_is_the_winners = auth_passwords.verify_password(
            stored_hash or "", new_passwords[errors.index(None)]
        )
        assert stored_is_the_winners
        assert sessions == 2
        async with db_session.get_engine().connect() as connection:
            live_sessions = await connection.scalar(
                select(func.count())
                .select_from(UserSession)
                .where(UserSession.user_id == user_id, UserSession.revoked_at.is_(None))
            )
            audits = await connection.execute(
                select(AuditLog.outcome, AuditLog.metadata_json).where(
                    AuditLog.actor_user_id == user_id, AuditLog.action == "auth.password_change"
                )
            )
            outcomes = sorted((outcome.value, row.get("reason")) for outcome, row in audits)
        assert live_sessions == 0
        assert outcomes == [("failed", "invalid_credentials"), ("succeeded", None)]

    integration_loop.run_until_complete(scenario())


@pytest.mark.parametrize("missing_at", ["first read", "locked reread"])
@pytest.mark.usefixtures("postgres_engine")
def test_a_password_change_for_a_missing_account_is_refused_and_audited_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    missing_at: str,
) -> None:
    # #808 (AID-734): audit_logs.actor_user_id is a foreign key to users, so the refusal names a
    # missing account only as the resource; as the actor, the audit write would fail.
    password = "Missing-Account-Passw0rd!"
    user_id = uuid4()
    revocations: list[object] = []

    async def password_work(func: Any, /, *args: Any, **kwargs: Any) -> Any:
        if func is auth_passwords.hash_password:
            async with db_session.get_sessionmaker().begin() as other:
                await other.execute(delete(User).where(User.id == user_id))
        return await auth_passwords.run_password_work(func, *args, **kwargs)

    async def record_revocation(*args: Any, **kwargs: Any) -> int:
        revocations.append(kwargs["user_id"])
        return 0

    async def scenario() -> None:
        if missing_at == "locked reread":
            await _add_sign_in_user(
                user_id, f"missing_{user_id.hex[:12]}", auth_services.hash_password(password)
            )
        monkeypatch.setattr(auth_services, "run_password_work", password_work)
        monkeypatch.setattr(auth_services, "revoke_all_user_sessions", record_revocation)

        async with asyncio.timeout(10), db_session.get_sessionmaker()() as session:
            with pytest.raises(auth_services.InvalidCredentialsError):
                await auth_services.change_password(
                    session,
                    user_id=user_id,
                    current_password=password,
                    new_password="Never-Stored-Passw0rd!",
                )

        assert revocations == []
        async with db_session.get_engine().connect() as connection:
            rows = await connection.execute(
                select(
                    AuditLog.action, AuditLog.outcome, AuditLog.actor_user_id, AuditLog.metadata_json
                ).where(AuditLog.resource_id == user_id)
            )
            audits = [tuple(row) for row in rows]
        assert audits == [
            ("auth.password_change", AuditOutcome.FAILED, None, {"reason": "invalid_credentials"})
        ]

    integration_loop.run_until_complete(scenario())


class EmptyScryfallClient:
    async def fetch_default_cards_bulk(self) -> ScryfallBulkFile:
        # No updated_at, so no run here is ever skipped as already read.
        return ScryfallBulkFile(
            updated_at=None,
            download_uri="https://data.scryfall.io/default-cards/default-cards.jsonl.gz",
        )

    async def fetch_sets(self) -> list[dict[str, object]]:
        return []

    async def iter_default_cards(self, download_uri: str) -> AsyncIterator[dict[str, object]]:
        if False:
            yield {}


# The sync reads this card but never stores it, so the shared database keeps no card or set.
_DIGITAL_CARD: dict[str, object] = {"set": "zdg", "name": "Digital Card", "digital": True}


class BlockingScryfallClient(EmptyScryfallClient):
    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.fetch_sets_count = 0

    async def fetch_sets(self) -> list[dict[str, object]]:
        self.fetch_sets_count += 1
        self.started.set()
        await self.release.wait()
        return []

    async def iter_default_cards(self, download_uri: str) -> AsyncIterator[dict[str, object]]:
        yield _DIGITAL_CARD


class DatedScryfallClient(EmptyScryfallClient):
    def __init__(self, bulk_updated_at: str, *, cards: list[dict[str, object]]) -> None:
        self.bulk_updated_at = bulk_updated_at
        self.cards = cards
        self.fetch_sets_count = 0

    async def fetch_default_cards_bulk(self) -> ScryfallBulkFile:
        return ScryfallBulkFile(
            updated_at=self.bulk_updated_at,
            download_uri="https://data.scryfall.io/default-cards/default-cards.jsonl.gz",
        )

    async def fetch_sets(self) -> list[dict[str, object]]:
        self.fetch_sets_count += 1
        return []

    async def iter_default_cards(self, download_uri: str) -> AsyncIterator[dict[str, object]]:
        for card in self.cards:
            yield card


class FailingScryfallClient(EmptyScryfallClient):
    async def iter_default_cards(self, download_uri: str) -> AsyncIterator[dict[str, object]]:
        if False:
            yield {}
        raise RuntimeError("provider failure for lock release test")


def test_postgres_advisory_lock_contends_across_connections(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    async def check_lock() -> None:
        async with postgres_engine.connect() as first_connection:
            async with postgres_engine.connect() as second_connection:
                first_lock = PostgresScryfallSyncLock(first_connection)
                second_lock = PostgresScryfallSyncLock(second_connection)

                assert await first_lock.acquire() is True
                assert await second_lock.acquire() is False

                await first_lock.release()
                assert await second_lock.acquire() is True
                await second_lock.release()

    integration_loop.run_until_complete(check_lock())


def test_postgres_lock_prevents_second_sync_from_starting_provider(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def check_sync_contention() -> None:
        first_client = BlockingScryfallClient()
        second_client = BlockingScryfallClient()
        async with postgres_engine.connect() as first_connection:
            async with postgres_engine.connect() as second_connection:
                async with sessionmaker() as first_db:
                    async with sessionmaker() as second_db:
                        first_task = asyncio.create_task(
                            sync_scryfall_cards(
                                first_db,
                                client=first_client,
                                lock=PostgresScryfallSyncLock(first_connection),
                            )
                        )
                        await first_client.started.wait()

                        with pytest.raises(ScryfallSyncAlreadyRunningError):
                            await sync_scryfall_cards(
                                second_db,
                                client=second_client,
                                lock=PostgresScryfallSyncLock(second_connection),
                            )

                        assert second_client.fetch_sets_count == 0
                        first_client.release.set()
                        first_run = await first_task
                        assert first_run.status is ScryfallSyncRunStatus.SUCCEEDED

    integration_loop.run_until_complete(check_sync_contention())


def test_postgres_lock_releases_after_failure_and_cancellation(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def check_release() -> None:
        async with postgres_engine.connect() as first_connection:
            async with postgres_engine.connect() as second_connection:
                async with sessionmaker() as first_db:
                    await sync_scryfall_cards(
                        first_db,
                        client=FailingScryfallClient(),
                        lock=PostgresScryfallSyncLock(first_connection),
                    )

                async with sessionmaker() as verification_db:
                    verification_result = await verification_db.execute(
                        select(ScryfallSyncRun)
                        .order_by(ScryfallSyncRun.started_at.desc())
                        .limit(1)
                    )
                    persisted_failed_run = verification_result.scalars().one()
                    assert persisted_failed_run.status is ScryfallSyncRunStatus.FAILED
                    assert persisted_failed_run.finished_at is not None
                    assert persisted_failed_run.safe_error_summary == "Scryfall sync failed."

                second_lock = PostgresScryfallSyncLock(second_connection)
                assert await second_lock.acquire() is True
                await second_lock.release()

                blocking_client = BlockingScryfallClient()
                async with sessionmaker() as cancelled_db:
                    cancelled_task = asyncio.create_task(
                        sync_scryfall_cards(
                            cancelled_db,
                            client=blocking_client,
                            lock=PostgresScryfallSyncLock(first_connection),
                        )
                    )
                    await blocking_client.started.wait()
                    cancelled_task.cancel()
                    with pytest.raises(asyncio.CancelledError):
                        await cancelled_task

                    cancelled_result = await cancelled_db.execute(
                        select(ScryfallSyncRun)
                        .order_by(ScryfallSyncRun.started_at.desc())
                        .limit(1)
                    )
                    cancelled_run = cancelled_result.scalars().first()
                    assert cancelled_run is not None
                    assert cancelled_run.status is ScryfallSyncRunStatus.FAILED
                    assert cancelled_run.safe_error_summary == "Scryfall sync was cancelled."

                cancellation_lock = PostgresScryfallSyncLock(second_connection)
                assert await cancellation_lock.acquire() is True
                await cancellation_lock.release()

    integration_loop.run_until_complete(check_release())


def test_postgres_sync_skips_only_a_bulk_file_a_successful_run_already_read(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    older_file = "2026-12-01T09:00:00.000+00:00"
    newer_file = "2026-12-02T09:00:00.000+00:00"

    async def run_sync(client: DatedScryfallClient) -> ScryfallSyncRun:
        async with postgres_engine.connect() as lock_connection:
            async with sessionmaker() as db:
                return await sync_scryfall_cards(
                    db, client=client, lock=PostgresScryfallSyncLock(lock_connection)
                )

    async def check_skip() -> None:
        now = utc_now()
        async with sessionmaker.begin() as db:
            db.add_all(
                [
                    ScryfallSyncRun(
                        status=ScryfallSyncRunStatus.SUCCEEDED,
                        started_at=now - timedelta(minutes=1),
                        finished_at=now - timedelta(minutes=1),
                        metadata_json={"card_bulk_updated_at": older_file},
                    ),
                    # The newest run read the newer file but failed, so that file isn't read yet.
                    ScryfallSyncRun(
                        status=ScryfallSyncRunStatus.FAILED,
                        started_at=now,
                        finished_at=now,
                        metadata_json={"card_bulk_updated_at": newer_file},
                    ),
                ]
            )

        # #818: a new file with no cards fails, so it doesn't count as read either.
        empty_run = await run_sync(DatedScryfallClient(newer_file, cards=[]))
        async with sessionmaker() as db:
            stored_empty_run = await db.get(ScryfallSyncRun, empty_run.id)
            assert stored_empty_run is not None
            assert stored_empty_run.status is ScryfallSyncRunStatus.FAILED
            assert stored_empty_run.safe_error_summary == "Scryfall sent a card file with no cards."
            assert stored_empty_run.finished_at is not None

        after_failed_run = DatedScryfallClient(newer_file, cards=[_DIGITAL_CARD])
        first_run = await run_sync(after_failed_run)
        assert first_run.status is ScryfallSyncRunStatus.SUCCEEDED
        assert first_run.cards_seen_count == 1
        assert after_failed_run.fetch_sets_count == 1

        after_successful_run = DatedScryfallClient(newer_file, cards=[_DIGITAL_CARD])
        second_run = await run_sync(after_successful_run)
        assert after_successful_run.fetch_sets_count == 0

        async with sessionmaker() as db:
            stored_run = await db.get(ScryfallSyncRun, second_run.id)
            assert stored_run is not None
            assert stored_run.status is ScryfallSyncRunStatus.SUCCEEDED
            assert (stored_run.sets_upserted_count, stored_run.cards_upserted_count) == (0, 0)
            assert stored_run.metadata_json["card_bulk_updated_at"] == newer_file

    integration_loop.run_until_complete(check_skip())


def test_commissioner_dashboard_loads_a_current_season_without_a_published_schedule(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    user_id = uuid4()
    season_id = uuid4()

    async def check_dashboard() -> None:
        today = datetime.now(UTC).date()
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=user_id,
                    email=f"integration-{user_id}@example.test",
                    username=f"integration_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
            await session.flush()
            session.add(
                Season(
                    id=season_id,
                    name=f"Integration Season {season_id.hex[:12]}",
                    status=SeasonStatus.ACTIVE,
                    created_by_user_id=user_id,
                    season_start_date=today - timedelta(days=7),
                    season_end_date=today + timedelta(days=28),
                    playoff_start_date=today + timedelta(days=35),
                    playoff_end_date=today + timedelta(days=49),
                    participant_limit=8,
                )
            )
            await session.flush()
            session.add(
                SeasonParticipant(
                    season_id=season_id,
                    user_id=user_id,
                    role=SeasonParticipantRole.COMMISSIONER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=datetime.now(UTC),
                )
            )

        try:
            # No schedule is published, so the dashboard shows the schedule as pending.
            async with sessionmaker() as session:
                result = await season_services.get_commissioner_dashboard(
                    session,
                    actor_permissions=("season_overview.write",),
                    actor_user_id=user_id,
                )
            assert result.focus == "current"
            assert result.current_week_label == "Schedule pending"
            assert [member.user.id for member in result.members] == [user_id]
        finally:
            async with postgres_engine.begin() as connection:
                await connection.execute(
                    text("DELETE FROM season_participants WHERE season_id = :season_id"),
                    {"season_id": season_id},
                )
                await connection.execute(
                    text("DELETE FROM seasons WHERE id = :season_id"),
                    {"season_id": season_id},
                )
                await connection.execute(
                    text("DELETE FROM users WHERE id = :user_id"),
                    {"user_id": user_id},
                )

    integration_loop.run_until_complete(check_dashboard())


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize("action_name", ["reset_match_result", "cancel_match"])
def test_undoing_a_playoff_result_rewinds_the_bracket_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    action_name: str,
) -> None:
    # Rows use unique ids and the schema is dropped at module teardown, so there is no cleanup.
    sessionmaker = db_session.get_sessionmaker()
    action = getattr(result_services, action_name)
    commissioner_id, semifinal_winner_id, semifinal_loser_id, other_finalist_id = (
        uuid4(),
        uuid4(),
        uuid4(),
        uuid4(),
    )
    season_id, schedule_id, bracket_id = uuid4(), uuid4(), uuid4()
    semifinal_round_id, final_round_id = uuid4(), uuid4()
    semifinal_match_id, final_match_id = uuid4(), uuid4()
    semifinal_slot_id, final_slot_id = uuid4(), uuid4()
    participant_ids = {
        semifinal_winner_id: uuid4(),
        semifinal_loser_id: uuid4(),
        other_finalist_id: uuid4(),
    }

    async def check_rewind() -> None:
        now = datetime.now(UTC)
        today = now.date()
        async with sessionmaker.begin() as session:
            for user_id in (commissioner_id, *participant_ids):
                session.add(
                    User(
                        id=user_id,
                        email=f"integration-{user_id}@example.test",
                        username=f"integration_{user_id.hex[:20]}",
                        password_hash="integration-only",
                        status=UserStatus.ACTIVE,
                    )
                )
            await session.flush()
            session.add(
                Season(
                    id=season_id,
                    name=f"Integration Season {season_id.hex[:12]}",
                    status=SeasonStatus.ACTIVE,
                    created_by_user_id=commissioner_id,
                    season_start_date=today - timedelta(days=70),
                    season_end_date=today - timedelta(days=14),
                    playoff_start_date=today - timedelta(days=7),
                    playoff_end_date=today + timedelta(days=7),
                    participant_limit=8,
                )
            )
            await session.flush()
            session.add(
                SeasonParticipant(
                    season_id=season_id,
                    user_id=commissioner_id,
                    role=SeasonParticipantRole.COMMISSIONER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=now,
                )
            )
            for user_id, participant_id in participant_ids.items():
                session.add(
                    SeasonParticipant(
                        id=participant_id,
                        season_id=season_id,
                        user_id=user_id,
                        role=SeasonParticipantRole.MEMBER,
                        status=SeasonParticipantStatus.ACTIVE,
                        joined_at=now,
                    )
                )
            session.add(
                SeasonSchedule(
                    id=schedule_id,
                    season_id=season_id,
                    kind=SeasonScheduleKind.PLAYOFF,
                    status=SeasonScheduleStatus.PUBLISHED,
                    version=1,
                )
            )
            await session.flush()
            for round_id, round_number, label in (
                (semifinal_round_id, 1, "Semifinals"),
                (final_round_id, 2, "Final"),
            ):
                session.add(
                    SeasonScheduleRound(
                        id=round_id,
                        schedule_id=schedule_id,
                        round_number=round_number,
                        label=label,
                        round_start_date=today,
                    )
                )
            await session.flush()
            for match_id, round_id, status, player_one_id, player_two_id in (
                (
                    semifinal_match_id,
                    semifinal_round_id,
                    SeasonMatchStatus.COMPLETED,
                    semifinal_winner_id,
                    semifinal_loser_id,
                ),
                (
                    final_match_id,
                    final_round_id,
                    SeasonMatchStatus.SCHEDULED,
                    semifinal_winner_id,
                    other_finalist_id,
                ),
            ):
                session.add(
                    SeasonMatch(
                        id=match_id,
                        season_id=season_id,
                        schedule_id=schedule_id,
                        round_id=round_id,
                        status=status,
                        is_bye=False,
                        player_one_participant_id=participant_ids[player_one_id],
                        player_two_participant_id=participant_ids[player_two_id],
                        player_one_user_id=player_one_id,
                        player_two_user_id=player_two_id,
                    )
                )
            await session.flush()
            session.add(
                SeasonMatchResult(
                    season_id=season_id,
                    schedule_id=schedule_id,
                    match_id=semifinal_match_id,
                    status=SeasonMatchResultStatus.CONFIRMED,
                    attempt_number=1,
                    winner_user_id=semifinal_winner_id,
                    player_one_game_wins=2,
                    player_two_game_wins=0,
                    resolved_at=now,
                    resolution_source="corrected",
                )
            )
            session.add(
                SeasonPlayoffBracket(
                    id=bracket_id,
                    season_id=season_id,
                    schedule_id=schedule_id,
                    status=SeasonPlayoffBracketStatus.PUBLISHED,
                    size=4,
                    generated_at=now,
                    generated_by_user_id=commissioner_id,
                )
            )
            await session.flush()
            session.add(
                SeasonPlayoffMatch(
                    id=final_slot_id,
                    bracket_id=bracket_id,
                    schedule_id=schedule_id,
                    round_id=final_round_id,
                    round_number=2,
                    match_number=3,
                    label="Final",
                    bracket_stage="championship",
                    match_id=final_match_id,
                    player_one_seed_number=1,
                    player_one_participant_id=participant_ids[semifinal_winner_id],
                    player_one_user_id=semifinal_winner_id,
                    player_two_seed_number=2,
                    player_two_participant_id=participant_ids[other_finalist_id],
                    player_two_user_id=other_finalist_id,
                    winner_place=1,
                    loser_place=2,
                )
            )
            await session.flush()
            session.add(
                SeasonPlayoffMatch(
                    id=semifinal_slot_id,
                    bracket_id=bracket_id,
                    schedule_id=schedule_id,
                    round_id=semifinal_round_id,
                    round_number=1,
                    match_number=1,
                    label="Semifinal 1",
                    bracket_stage="championship",
                    match_id=semifinal_match_id,
                    player_one_participant_id=participant_ids[semifinal_winner_id],
                    player_one_user_id=semifinal_winner_id,
                    player_two_participant_id=participant_ids[semifinal_loser_id],
                    player_two_user_id=semifinal_loser_id,
                    winner_user_id=semifinal_winner_id,
                    loser_user_id=semifinal_loser_id,
                    winner_to_match_id=final_slot_id,
                    winner_to_slot="player_one",
                )
            )

        async with sessionmaker() as session:
            await action(
                session,
                season_id=season_id,
                match_id=semifinal_match_id,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
            )

        async with sessionmaker() as session:
            semifinal_slot = await session.get(SeasonPlayoffMatch, semifinal_slot_id)
            final_slot = await session.get(SeasonPlayoffMatch, final_slot_id)
            assert semifinal_slot is not None
            assert final_slot is not None
            assert semifinal_slot.winner_user_id is None
            assert semifinal_slot.loser_user_id is None
            assert final_slot.player_one_user_id is None
            assert final_slot.player_two_user_id == other_finalist_id
            assert final_slot.match_id is None
            assert await session.get(SeasonMatch, final_match_id) is None

    integration_loop.run_until_complete(check_rewind())


async def _insert_ranked_season(
    sessionmaker: Any,
    *,
    player_count: int,
    today: date | None = None,
    playoff_end_date: date | None = None,
) -> tuple[UUID, list[UUID], UUID]:
    """Inserts an active season whose regular season is over and returns the commissioner,
    the players in final regular-season rank order, and the season.

    The dates count from `today`; pass one far from other tests' seasons to keep this
    season's reserved window to itself. The default end covers even a 17-player bracket."""
    commissioner_id = uuid4()
    # List order is the regular-season rank: each player beat everyone listed after them.
    player_ids = [uuid4() for _ in range(player_count)]
    participant_ids = {user_id: uuid4() for user_id in player_ids}
    season_id, regular_schedule_id, regular_round_id = uuid4(), uuid4(), uuid4()
    now = datetime.now(UTC)
    today = today or now.date()
    async with sessionmaker.begin() as session:
        for user_id in (commissioner_id, *player_ids):
            session.add(
                User(
                    id=user_id,
                    email=f"integration-{user_id}@example.test",
                    username=f"integration_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
        await session.flush()
        session.add(
            Season(
                id=season_id,
                name=f"Integration Season {season_id.hex[:12]}",
                status=SeasonStatus.ACTIVE,
                created_by_user_id=commissioner_id,
                season_start_date=today - timedelta(days=70),
                season_end_date=today - timedelta(days=14),
                playoff_start_date=today - timedelta(days=7),
                playoff_end_date=playoff_end_date or today + timedelta(days=30),
                participant_limit=player_count,
                # The commissioner runs the season without playing in it.
                include_commissioner_as_member=False,
            )
        )
        await session.flush()
        session.add(
            SeasonParticipant(
                season_id=season_id,
                user_id=commissioner_id,
                role=SeasonParticipantRole.COMMISSIONER,
                status=SeasonParticipantStatus.ACTIVE,
                joined_at=now,
            )
        )
        for user_id, participant_id in participant_ids.items():
            session.add(
                SeasonParticipant(
                    id=participant_id,
                    season_id=season_id,
                    user_id=user_id,
                    role=SeasonParticipantRole.MEMBER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=now,
                )
            )
        session.add(
            SeasonSchedule(
                id=regular_schedule_id,
                season_id=season_id,
                kind=SeasonScheduleKind.REGULAR_SEASON,
                status=SeasonScheduleStatus.PUBLISHED,
                version=1,
            )
        )
        await session.flush()
        session.add(
            SeasonScheduleRound(
                id=regular_round_id,
                schedule_id=regular_schedule_id,
                round_number=1,
                label="Round 1",
                round_start_date=today - timedelta(days=70),
            )
        )
        await session.flush()
        regular_results: list[SeasonMatchResult] = []
        for index, winner_id in enumerate(player_ids):
            for loser_id in player_ids[index + 1 :]:
                match_id = uuid4()
                session.add(
                    SeasonMatch(
                        id=match_id,
                        season_id=season_id,
                        schedule_id=regular_schedule_id,
                        round_id=regular_round_id,
                        status=SeasonMatchStatus.COMPLETED,
                        is_bye=False,
                        player_one_participant_id=participant_ids[winner_id],
                        player_two_participant_id=participant_ids[loser_id],
                        player_one_user_id=winner_id,
                        player_two_user_id=loser_id,
                    )
                )
                regular_results.append(
                    SeasonMatchResult(
                        season_id=season_id,
                        schedule_id=regular_schedule_id,
                        match_id=match_id,
                        status=SeasonMatchResultStatus.CONFIRMED,
                        attempt_number=1,
                        winner_user_id=winner_id,
                        player_one_game_wins=2,
                        player_two_game_wins=0,
                        resolved_at=now,
                        resolution_source="corrected",
                    )
                )
        await session.flush()
        session.add_all(regular_results)
    return commissioner_id, player_ids, season_id


async def _generate_and_publish_playoffs(
    sessionmaker: Any,
    *,
    season_id: UUID,
    commissioner_id: UUID,
) -> playoff_services.PlayoffBracketResult:
    async with sessionmaker() as session:
        generated = await playoff_services.generate_playoff_bracket(
            session,
            season_id=season_id,
            actor_user_id=commissioner_id,
            actor_global_roles=(),
        )
    async with sessionmaker() as session:
        await playoff_services.publish_playoff_bracket(
            session,
            season_id=season_id,
            actor_user_id=commissioner_id,
            actor_global_roles=(),
        )
    return generated


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize("player_count", range(2, 18))
def test_generated_playoff_bracket_plays_to_final_placements_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    player_count: int,
) -> None:
    # Rows use unique ids and the schema is dropped at module teardown, so there is no cleanup.
    sessionmaker = db_session.get_sessionmaker()

    async def play_playoffs() -> None:
        commissioner_id, player_ids, season_id = await _insert_ranked_season(
            sessionmaker,
            player_count=player_count,
        )
        rank_by_user = {user_id: rank for rank, user_id in enumerate(player_ids, start=1)}
        generated = await _generate_and_publish_playoffs(
            sessionmaker,
            season_id=season_id,
            commissioner_id=commissioner_id,
        )
        assert generated.bracket.size == player_count

        # Every bracket match gets played, and the better regular-season seed always wins.
        for _ in generated.matches:
            async with sessionmaker() as session:
                open_match = (
                    (
                        await session.execute(
                            select(SeasonMatch)
                            .outerjoin(
                                SeasonMatchResult, SeasonMatchResult.match_id == SeasonMatch.id
                            )
                            .where(
                                SeasonMatch.schedule_id == generated.schedule.id,
                                SeasonMatchResult.id.is_(None),
                            )
                        )
                    )
                    .scalars()
                    .first()
                )
            assert open_match is not None
            assert open_match.player_one_user_id is not None
            assert open_match.player_two_user_id is not None
            player_one_wins = (
                rank_by_user[open_match.player_one_user_id]
                < rank_by_user[open_match.player_two_user_id]
            )
            async with sessionmaker() as session:
                await result_services.resolve_match_result(
                    session,
                    season_id=season_id,
                    match_id=open_match.id,
                    actor_user_id=commissioner_id,
                    actor_global_roles=(),
                    score=result_services.MatchResultScore(
                        winner_user_id=(
                            open_match.player_one_user_id
                            if player_one_wins
                            else open_match.player_two_user_id
                        ),
                        player_one_game_wins=2 if player_one_wins else 0,
                        player_two_game_wins=0 if player_one_wins else 2,
                    ),
                )

        async with sessionmaker() as session:
            await playoff_services.finalize_playoff_bracket(
                session,
                season_id=season_id,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
            )

        async with sessionmaker() as session:
            bracket = await session.get(SeasonPlayoffBracket, generated.bracket.id)
            assert bracket is not None
            assert bracket.status is SeasonPlayoffBracketStatus.FINALIZED
            assert bracket.champion_user_id == player_ids[0]
            seeds = (
                (
                    await session.execute(
                        select(SeasonPlayoffSeed).where(SeasonPlayoffSeed.bracket_id == bracket.id)
                    )
                )
                .scalars()
                .all()
            )
            assert {seed.user_id: (seed.seed_number, seed.final_place) for seed in seeds} == {
                user_id: (rank, rank) for user_id, rank in rank_by_user.items()
            }
            season = await session.get(Season, season_id)
            assert season is not None
            assert season.playoff_start_date is not None
            # The stored end already covers every bracket, and generation never shortens it.
            assert season.playoff_end_date == season.playoff_start_date + timedelta(days=37)

    integration_loop.run_until_complete(play_playoffs())


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize(
    "new_seed_ranks",
    [(2, 1, 3, 4), (3, 1, 2, 4)],
    ids=["swap-seeds-1-and-2", "rotate-seeds-1-2-3"],
)
def test_saving_a_new_draft_playoff_seed_order_reseeds_the_draft_matches_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    new_seed_ranks: tuple[int, ...],
) -> None:
    # Rows use unique ids and the schema is dropped at module teardown, so there is no cleanup.
    sessionmaker = db_session.get_sessionmaker()

    async def reseed() -> None:
        commissioner_id, player_ids, season_id = await _insert_ranked_season(
            sessionmaker,
            player_count=4,
        )
        async with sessionmaker() as session:
            generated = await playoff_services.generate_playoff_bracket(
                session,
                season_id=season_id,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
            )
        # Each player's regular-season rank, listed in the new seed order.
        new_order = tuple(player_ids[rank - 1] for rank in new_seed_ranks)
        async with sessionmaker() as session:
            await playoff_services.adjust_draft_playoff_seeds(
                session,
                season_id=season_id,
                seed_user_ids=new_order,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
            )

        async with sessionmaker() as session:
            seeds = (
                (
                    await session.execute(
                        select(SeasonPlayoffSeed).where(
                            SeasonPlayoffSeed.bracket_id == generated.bracket.id
                        )
                    )
                )
                .scalars()
                .all()
            )
            assert {seed.user_id: seed.seed_number for seed in seeds} == {
                user_id: seed_number for seed_number, user_id in enumerate(new_order, start=1)
            }
            # A four-player draft opens with seed 1 against seed 4 and seed 2 against seed 3.
            semifinals = {(new_order[0], new_order[3]), (new_order[1], new_order[2])}
            playoff_matches = (
                (
                    await session.execute(
                        select(SeasonPlayoffMatch).where(
                            SeasonPlayoffMatch.bracket_id == generated.bracket.id,
                            SeasonPlayoffMatch.round_number == 1,
                        )
                    )
                )
                .scalars()
                .all()
            )
            assert {
                (match.player_one_user_id, match.player_two_user_id) for match in playoff_matches
            } == semifinals
            season_matches = (
                (
                    await session.execute(
                        select(SeasonMatch).where(SeasonMatch.schedule_id == generated.schedule.id)
                    )
                )
                .scalars()
                .all()
            )
            assert {
                (match.player_one_user_id, match.player_two_user_id) for match in season_matches
            } == semifinals

    integration_loop.run_until_complete(reseed())


@pytest.mark.usefixtures("postgres_engine")
def test_generating_a_reopened_draft_playoff_bracket_again_replaces_its_rows_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Rows use unique ids and the schema is dropped at module teardown, so there is no cleanup.
    sessionmaker = db_session.get_sessionmaker()
    # Inside playoff round 1, which ran for the seven days up to yesterday (#813).
    agreed_at = datetime.now(UTC) - timedelta(days=4)

    async def generate_again() -> None:
        commissioner_id, player_ids, season_id = await _insert_ranked_season(
            sessionmaker,
            player_count=6,
        )
        async with sessionmaker() as session:
            old = await playoff_services.generate_playoff_bracket(
                session, season_id=season_id, actor_user_id=commissioner_id, actor_global_roles=()
            )
        # A hand-made order with rank 4 first, so the quarterfinals are 3 v 6 and 1 v 5.
        async with sessionmaker() as session:
            await playoff_services.adjust_draft_playoff_seeds(
                session,
                season_id=season_id,
                seed_user_ids=tuple(player_ids[rank - 1] for rank in (4, 2, 3, 1, 5, 6)),
                actor_user_id=commissioner_id,
                actor_global_roles=(),
            )
        async with sessionmaker() as session:
            # The commissioner chose to keep the hand-made order over the standings' (#594).
            published = await playoff_services.publish_playoff_bracket(
                session,
                season_id=season_id,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
                keep_seed_order=True,
            )
        # Both quarterfinal pairs agree a time while the bracket is published.
        for season_match in published.season_matches:
            assert season_match.player_one_user_id is not None
            async with sessionmaker() as session:
                await schedule_services.set_agreed_match_time(
                    session,
                    season_id=season_id,
                    match_id=season_match.id,
                    actor_user_id=season_match.player_one_user_id,
                    actor_global_roles=(),
                    agreed_match_time_at=agreed_at,
                )
        async with sessionmaker() as session:
            await playoff_services.reopen_playoff_bracket(
                session, season_id=season_id, actor_user_id=commissioner_id, actor_global_roles=()
            )
        async with sessionmaker() as session:
            new = await playoff_services.generate_playoff_bracket(
                session, season_id=season_id, actor_user_id=commissioner_id, actor_global_roles=()
            )

        async with sessionmaker() as session:
            for old_rows in (
                select(SeasonPlayoffBracket.id).where(SeasonPlayoffBracket.id == old.bracket.id),
                select(SeasonPlayoffSeed.id).where(SeasonPlayoffSeed.bracket_id == old.bracket.id),
                select(SeasonPlayoffMatch.id).where(
                    SeasonPlayoffMatch.bracket_id == old.bracket.id
                ),
                select(SeasonMatch.id).where(SeasonMatch.schedule_id == old.schedule.id),
                select(SeasonScheduleParticipant.id).where(
                    SeasonScheduleParticipant.schedule_id == old.schedule.id
                ),
                select(SeasonScheduleRound.id).where(
                    SeasonScheduleRound.schedule_id == old.schedule.id
                ),
                select(SeasonSchedule.id).where(SeasonSchedule.id == old.schedule.id),
            ):
                assert (await session.execute(old_rows)).first() is None
            seeds = (
                (
                    await session.execute(
                        select(SeasonPlayoffSeed).where(
                            SeasonPlayoffSeed.bracket_id == new.bracket.id
                        )
                    )
                )
                .scalars()
                .all()
            )
            assert {seed.user_id: seed.seed_number for seed in seeds} == {
                user_id: seed_number for seed_number, user_id in enumerate(player_ids, start=1)
            }
            season_matches = (
                (
                    await session.execute(
                        select(SeasonMatch).where(SeasonMatch.schedule_id == new.schedule.id)
                    )
                )
                .scalars()
                .all()
            )
            # The standings meet 3 v 6 again and keep its date and time; 4 v 5 is a new pairing.
            assert {
                frozenset((match.player_one_user_id, match.player_two_user_id)): (
                    match.agreed_match_date,
                    match.agreed_match_time_at,
                    match.agreed_match_time_set_by_user_id,
                )
                for match in season_matches
            } == {
                frozenset((player_ids[2], player_ids[5])): (
                    season_shared._business_today(agreed_at),
                    agreed_at,
                    player_ids[2],
                ),
                frozenset((player_ids[3], player_ids[4])): (None, None, None),
            }

    integration_loop.run_until_complete(generate_again())


async def _insert_reserved_season(
    sessionmaker: Any,
    *,
    created_by_user_id: UUID,
    season_start_date: date,
) -> UUID:
    season_id = uuid4()
    async with sessionmaker.begin() as session:
        session.add(
            Season(
                id=season_id,
                name=f"Integration Next Season {season_id.hex[:12]}",
                status=SeasonStatus.SCHEDULED,
                created_by_user_id=created_by_user_id,
                season_start_date=season_start_date,
                season_end_date=season_start_date + timedelta(days=55),
                playoff_start_date=season_start_date + timedelta(days=63),
                playoff_end_date=season_start_date + timedelta(days=71),
                participant_limit=8,
            )
        )
    return season_id


@pytest.mark.usefixtures("postgres_engine")
def test_a_longer_playoff_that_overlaps_the_next_season_writes_nothing_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    # A date range of its own, so no other test's season shares the reserved window.
    today = date(2090, 3, 4)
    playoff_start = today - timedelta(days=7)
    eight_player_end = season_services.derive_playoff_end_date(
        playoff_start_date=playoff_start, player_count=8
    )
    nine_player_end = season_services.derive_playoff_end_date(
        playoff_start_date=playoff_start, player_count=9
    )

    async def playoff_rows(season_id: UUID) -> tuple[date | None, int, int]:
        async with sessionmaker() as session:
            season = await session.get(Season, season_id)
            assert season is not None
            brackets = await session.scalar(
                select(func.count())
                .select_from(SeasonPlayoffBracket)
                .where(SeasonPlayoffBracket.season_id == season_id)
            )
            playoff_schedules = await session.scalar(
                select(func.count())
                .select_from(SeasonSchedule)
                .where(
                    SeasonSchedule.season_id == season_id,
                    SeasonSchedule.kind == SeasonScheduleKind.PLAYOFF,
                )
            )
            return season.playoff_end_date, int(brackets or 0), int(playoff_schedules or 0)

    async def check_conflict() -> None:
        commissioner_id, _, season_id = await _insert_ranked_season(
            sessionmaker,
            player_count=9,
            today=today,
            playoff_end_date=eight_player_end,
        )
        # Valid next to the 8-player dates: it starts the day after their archive week.
        next_season_id = await _insert_reserved_season(
            sessionmaker,
            created_by_user_id=commissioner_id,
            season_start_date=eight_player_end + season_shared.ARCHIVE_GRACE_PERIOD + timedelta(days=1),
        )

        async with sessionmaker() as session:
            with pytest.raises(playoff_services.PlayoffServiceError) as raised:
                await playoff_services.generate_playoff_bracket(
                    session,
                    season_id=season_id,
                    actor_user_id=commissioner_id,
                    actor_global_roles=(),
                )
        assert raised.value.code == "season_lifecycle_conflict"
        assert await playoff_rows(season_id) == (eight_player_end, 0, 0)

        # With the next season moved clear of the longer playoffs, the same field generates.
        async with sessionmaker.begin() as session:
            next_season = await session.get(Season, next_season_id)
            assert next_season is not None
            next_season.season_start_date = (
                nine_player_end + season_shared.ARCHIVE_GRACE_PERIOD + timedelta(days=1)
            )
        async with sessionmaker() as session:
            generated = await playoff_services.generate_playoff_bracket(
                session,
                season_id=season_id,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
            )
        assert generated.bracket.size == 9
        assert await playoff_rows(season_id) == (nine_player_end, 1, 1)

    integration_loop.run_until_complete(check_conflict())


@pytest.mark.usefixtures("postgres_engine")
def test_a_stale_settings_save_cannot_cut_the_playoffs_short_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    # Playoffs a week away, in a date range of its own.
    today = date(2093, 3, 4)
    playoff_start = today + timedelta(days=7)
    eight_player_end = season_services.derive_playoff_end_date(
        playoff_start_date=playoff_start, player_count=8
    )
    nine_player_end = season_services.derive_playoff_end_date(
        playoff_start_date=playoff_start, player_count=9
    )

    async def check_stale_save() -> None:
        commissioner_id, _, season_id = await _insert_ranked_season(
            sessionmaker,
            player_count=9,
            today=today + timedelta(days=14),
            playoff_end_date=eight_player_end,
        )
        # A settings tab loaded before the bracket existed.
        async with sessionmaker() as session:
            stale = await session.get(Season, season_id)
            assert stale is not None
            assert stale.playoff_start_date == playoff_start
            stale_payload: dict[str, Any] = {
                "selected_set_id": stale.selected_set_id,
                "secondary_selected_set_id": stale.secondary_selected_set_id,
                "name": None,
                "season_start_date": stale.season_start_date,
                "week_start_day": stale.week_start_day,
                "business_timezone": stale.business_timezone,
                "season_end_date": stale.season_end_date,
                "playoff_start_date": stale.playoff_start_date,
                "playoff_end_date": stale.playoff_end_date,
                "playoff_slots": stale.playoff_slots,
                "participant_limit": stale.participant_limit,
                "deck_minimum_size": stale.deck_minimum_size,
                "initial_pack_count": stale.initial_pack_count,
                "season_pack_count": stale.season_pack_count,
                "secondary_season_pack_count": stale.secondary_season_pack_count,
                "max_copies_per_card": stale.max_copies_per_card,
                "include_commissioner_as_member": stale.include_commissioner_as_member,
            }
        async with sessionmaker() as session:
            await playoff_services.generate_playoff_bracket(
                session,
                season_id=season_id,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
            )

        async def save(**changes: Any) -> season_services.SeasonDetailResult:
            async with sessionmaker() as session:
                return await season_services.update_season_settings(
                    session,
                    season_id=season_id,
                    actor_user_id=commissioner_id,
                    actor_is_admin=False,
                    # The current version, so the bracket's own check is what refuses: the tab's
                    # version is old, which #909 refuses first.
                    settings_version=await _settings_version(session, season_id),
                    **{**stale_payload, **changes},
                )

        # Saving an unrelated setting from the stale tab would cut the playoffs short.
        with pytest.raises(season_services.SeasonServiceError) as raised:
            await save(deck_minimum_size=60)
        assert raised.value.code == "playoff_end_date_before_bracket"
        async with sessionmaker() as session:
            season = await session.get(Season, season_id)
            assert season is not None
            assert (season.playoff_end_date, season.deck_minimum_size) == (nine_player_end, 40)

        # A save that keeps the end on or after the bracket's last round still goes through.
        saved = await save(deck_minimum_size=60, playoff_end_date=nine_player_end + timedelta(days=7))
        assert saved.season.playoff_end_date == nine_player_end + timedelta(days=7)
        assert saved.season.deck_minimum_size == 60
        # Moving it earlier is fine too, as long as it still covers the last round.
        saved = await save(deck_minimum_size=60, playoff_end_date=nine_player_end)
        assert saved.season.playoff_end_date == nine_player_end

    integration_loop.run_until_complete(check_stale_save())


@pytest.mark.usefixtures("postgres_engine")
def test_undoing_the_play_in_clears_its_winner_from_the_bracket_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def check_rewind() -> None:
        commissioner_id, player_ids, season_id = await _insert_ranked_season(
            sessionmaker,
            player_count=5,
        )
        generated = await _generate_and_publish_playoffs(
            sessionmaker,
            season_id=season_id,
            commissioner_id=commissioner_id,
        )
        play_in = next(match for match in generated.matches if match.bracket_stage == "play_in")
        assert (play_in.player_one_user_id, play_in.player_two_user_id) == (
            player_ids[3],
            player_ids[4],
        )
        assert play_in.match_id is not None
        semifinal_id = play_in.winner_to_match_id
        assert semifinal_id is not None

        # Seed 5 wins the play-in and takes seed 4's slot against seed 1.
        async with sessionmaker() as session:
            await result_services.resolve_match_result(
                session,
                season_id=season_id,
                match_id=play_in.match_id,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
                score=result_services.MatchResultScore(
                    winner_user_id=player_ids[4],
                    player_one_game_wins=0,
                    player_two_game_wins=2,
                ),
            )
        async with sessionmaker() as session:
            semifinal = await session.get(SeasonPlayoffMatch, semifinal_id)
            assert semifinal is not None
            assert (semifinal.player_one_user_id, semifinal.player_two_user_id) == (
                player_ids[0],
                player_ids[4],
            )
            assert semifinal.player_two_seed_number == 5
            semifinal_match_id = semifinal.match_id
            assert semifinal_match_id is not None

        async with sessionmaker() as session:
            await result_services.reset_match_result(
                session,
                season_id=season_id,
                match_id=play_in.match_id,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
            )

        async with sessionmaker() as session:
            play_in_row = await session.get(SeasonPlayoffMatch, play_in.id)
            semifinal = await session.get(SeasonPlayoffMatch, semifinal_id)
            assert play_in_row is not None
            assert semifinal is not None
            assert play_in_row.winner_user_id is None
            assert semifinal.player_one_user_id == player_ids[0]
            assert semifinal.player_two_user_id is None
            assert semifinal.player_two_seed_number is None
            assert semifinal.match_id is None
            assert await session.get(SeasonMatch, semifinal_match_id) is None

    integration_loop.run_until_complete(check_rewind())


async def _wait_for_a_blocked_connection(sessionmaker: Any, *, count: int = 1) -> None:
    async with sessionmaker() as observer:
        for _ in range(200):
            blocked = await observer.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() AND wait_event_type = 'Lock'"
                )
            )
            # A new transaction is needed for a fresh view of pg_stat_activity.
            await observer.rollback()
            if blocked >= count:
                return
            await asyncio.sleep(0.05)
    pytest.fail("No connection reached a row lock in time.")


@pytest.mark.usefixtures("postgres_engine")
def test_publish_schedule_rereads_a_commissioner_flag_changed_after_the_season_was_loaded(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Rows use unique ids and the schema is dropped at module teardown, so there is no cleanup.
    sessionmaker = db_session.get_sessionmaker()
    commissioner_id, first_id, second_id = uuid4(), uuid4(), uuid4()
    season_id, schedule_id, round_id = uuid4(), uuid4(), uuid4()
    participant_ids = {first_id: uuid4(), second_id: uuid4()}

    async def check_publication() -> None:
        now = datetime.now(UTC)
        today = now.date()
        async with sessionmaker.begin() as session:
            for user_id in (commissioner_id, *participant_ids):
                session.add(
                    User(
                        id=user_id,
                        email=f"integration-{user_id}@example.test",
                        username=f"integration_{user_id.hex[:20]}",
                        password_hash="integration-only",
                        status=UserStatus.ACTIVE,
                    )
                )
            await session.flush()
            session.add(
                Season(
                    id=season_id,
                    name=f"Integration Season {season_id.hex[:12]}",
                    status=SeasonStatus.ACTIVE,
                    created_by_user_id=commissioner_id,
                    season_start_date=today,
                    season_end_date=today + timedelta(days=56),
                    playoff_start_date=today + timedelta(days=63),
                    playoff_end_date=today + timedelta(days=77),
                    participant_limit=8,
                    include_commissioner_as_member=False,
                )
            )
            await session.flush()
            session.add(
                SeasonParticipant(
                    season_id=season_id,
                    user_id=commissioner_id,
                    role=SeasonParticipantRole.COMMISSIONER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=now,
                )
            )
            for user_id, participant_id in participant_ids.items():
                session.add(
                    SeasonParticipant(
                        id=participant_id,
                        season_id=season_id,
                        user_id=user_id,
                        role=SeasonParticipantRole.MEMBER,
                        status=SeasonParticipantStatus.ACTIVE,
                        joined_at=now,
                    )
                )
            session.add(
                SeasonSchedule(
                    id=schedule_id,
                    season_id=season_id,
                    kind=SeasonScheduleKind.REGULAR_SEASON,
                    status=SeasonScheduleStatus.DRAFT,
                    version=1,
                )
            )
            await session.flush()
            session.add(
                SeasonScheduleRound(
                    id=round_id,
                    schedule_id=schedule_id,
                    round_number=1,
                    label="Week 1",
                    round_start_date=today,
                )
            )
            await session.flush()
            session.add(
                SeasonMatch(
                    season_id=season_id,
                    schedule_id=schedule_id,
                    round_id=round_id,
                    status=SeasonMatchStatus.SCHEDULED,
                    is_bye=False,
                    player_one_participant_id=participant_ids[first_id],
                    player_two_participant_id=participant_ids[second_id],
                    player_one_user_id=first_id,
                    player_two_user_id=second_id,
                )
            )
            for display_order, (user_id, participant_id) in enumerate(
                participant_ids.items(), start=1
            ):
                session.add(
                    SeasonScheduleParticipant(
                        schedule_id=schedule_id,
                        season_participant_id=participant_id,
                        user_id=user_id,
                        display_order=display_order,
                    )
                )

        async with sessionmaker() as publish_session:
            # The session loads the season before publish takes its lock.
            preloaded = await publish_session.get(Season, season_id)
            assert preloaded is not None
            assert preloaded.include_commissioner_as_member is False

            async with sessionmaker.begin() as settings_session:
                await settings_session.execute(
                    update(Season)
                    .where(Season.id == season_id)
                    .values(include_commissioner_as_member=True)
                )

            with pytest.raises(schedule_services.ScheduleValidationError) as error:
                await schedule_services.publish_schedule(
                    publish_session,
                    season_id=season_id,
                    actor_user_id=commissioner_id,
                    actor_global_roles=(),
                )

        assert "schedule_membership_changed" in error.value.blockers

    integration_loop.run_until_complete(check_publication())


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize("settings_first", [True, False], ids=["settings-first", "agreement-first"])
@pytest.mark.parametrize("in_the_round", [True, False], ids=["in-the-round", "outside-it"])
def test_dating_a_round_while_a_player_agrees_a_day_leaves_no_day_outside_it_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    settings_first: bool,
    in_the_round: bool,
) -> None:
    # Rows use unique ids and the schema is dropped at module teardown, so there is no cleanup.
    sessionmaker = db_session.get_sessionmaker()
    # A Monday, in a year of its own for each case: live seasons can't overlap.
    first_day = date(2099, 6, 1) + timedelta(weeks=52 * (2 * settings_first + in_the_round))
    agreed_on = first_day + timedelta(days=6 if in_the_round else 7)
    # The evening of that day in New York.
    agreed_at = datetime(agreed_on.year, agreed_on.month, agreed_on.day, 23, 0, tzinfo=UTC)
    first_is_paused, resume = asyncio.Event(), asyncio.Event()
    # The settings save pauses with its round dated, the agreement with its day written; neither
    # has committed or written a row that points at the season.
    owner: Any = season_lifecycle if settings_first else schedule_services
    step_name = (
        "_clear_agreements_outside_rounds" if settings_first else "_notify_agreed_time_recipients"
    )
    step = getattr(owner, step_name)

    async def pause_then_step(*args: Any, **kwargs: Any) -> Any:
        first_is_paused.set()
        await resume.wait()
        return await step(*args, **kwargs)

    monkeypatch.setattr(owner, step_name, pause_then_step)

    async def race() -> None:
        world = await _seed_sandbox_week(sessionmaker)
        async with sessionmaker.begin() as session:
            # A published schedule with no dates yet takes any day.
            season = await session.get(Season, world.season_id)
            round_record = await session.get(SeasonScheduleRound, world.round_id)
            assert season is not None
            assert round_record is not None
            season.season_start_date = round_record.round_start_date = None
            season.week_start_day = WeekDay.MONDAY
            season.season_end_date = first_day + timedelta(weeks=13)
            season.playoff_start_date = first_day + timedelta(weeks=14)
            season.playoff_end_date = None
            settings = {
                field: getattr(season, field)
                for field in (
                    "selected_set_id",
                    "secondary_selected_set_id",
                    "week_start_day",
                    "business_timezone",
                    "season_end_date",
                    "playoff_start_date",
                    "playoff_end_date",
                    "playoff_slots",
                    "participant_limit",
                    "include_commissioner_as_member",
                    "deck_minimum_size",
                    "initial_pack_count",
                    "season_pack_count",
                    "secondary_season_pack_count",
                    "max_copies_per_card",
                )
            }

        async def date_the_round() -> None:
            async with sessionmaker() as session:
                await season_services.update_season_settings(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.commissioner_id,
                    actor_is_admin=False,
                    settings_version=await _settings_version(session, world.season_id),
                    name=None,
                    season_start_date=first_day,
                    **settings,
                )

        async def agree() -> None:
            async with sessionmaker() as session:
                await schedule_services.set_agreed_match_time(
                    session,
                    season_id=world.season_id,
                    match_id=world.match_id,
                    actor_user_id=world.one_id,
                    actor_global_roles=(),
                    agreed_match_time_at=agreed_at,
                )

        first, second = (date_the_round, agree) if settings_first else (agree, date_the_round)
        first_task = asyncio.create_task(first())
        await asyncio.wait_for(first_is_paused.wait(), timeout=30)
        second_task = asyncio.create_task(second())
        # With the season lock the second waits for the first; without it, it may finish at once.
        for _ in range(200):
            if second_task.done() or await _blocked_connection_count(sessionmaker) > 0:
                break
            await asyncio.sleep(0.05)
        else:
            pytest.fail("The second save neither finished nor waited on the first one's lock.")
        resume.set()
        outcomes = await asyncio.gather(first_task, second_task, return_exceptions=True)

        async with sessionmaker() as session:
            round_record = await session.get(SeasonScheduleRound, world.round_id)
            match = await session.get(SeasonMatch, world.match_id)
            assert round_record is not None
            assert match is not None
            assert round_record.round_start_date == first_day
            stored = (
                match.agreed_match_date,
                match.agreed_match_time_at,
                match.agreed_match_time_set_by_user_id,
            )
        refused = settings_first and not in_the_round
        assert (stored, [getattr(outcome, "code", outcome) for outcome in outcomes]) == (
            (agreed_on, agreed_at, world.one_id) if in_the_round else (None, None, None),
            [None, "agreed_date_outside_round" if refused else None],
        )

    integration_loop.run_until_complete(race())


@pytest.mark.usefixtures("postgres_engine")
def test_two_settings_saves_from_the_same_version_save_once_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two tabs that loaded the same copy save at once (#909): the second waits on the season
    lock, then finds the version the first one wrote, so only one save, audit row and round of
    pack notices go through."""
    sessionmaker = db_session.get_sessionmaker()
    first_is_paused, resume = asyncio.Event(), asyncio.Event()
    clear_agreements = season_lifecycle._clear_agreements_outside_rounds

    # The first save pauses with the season locked and its settings set, before it commits.
    async def pause_then_clear(*args: Any, **kwargs: Any) -> Any:
        first_is_paused.set()
        await resume.wait()
        return await clear_agreements(*args, **kwargs)

    monkeypatch.setattr(season_lifecycle, "_clear_agreements_outside_rounds", pause_then_clear)

    async def race() -> None:
        world = await _seed_sandbox_week(sessionmaker)
        # A window of its own: the seed's dates count from today, where other seasons in this
        # module are live, and the save refuses an overlap before it pauses.
        first_day = date(2120, 6, 1)
        async with sessionmaker.begin() as session:
            season = await session.get(Season, world.season_id)
            round_record = await session.get(SeasonScheduleRound, world.round_id)
            assert season is not None
            assert round_record is not None
            season.season_start_date = round_record.round_start_date = first_day
            season.season_end_date = first_day + timedelta(days=48)
            season.playoff_start_date = first_day + timedelta(days=56)
            season.playoff_end_date = first_day + timedelta(days=70)
            settings: dict[str, Any] = {
                field: getattr(season, field)
                for field in (
                    "selected_set_id",
                    "secondary_selected_set_id",
                    "season_start_date",
                    "week_start_day",
                    "business_timezone",
                    "season_end_date",
                    "playoff_start_date",
                    "playoff_end_date",
                    "playoff_slots",
                    "participant_limit",
                    "include_commissioner_as_member",
                    "deck_minimum_size",
                    "initial_pack_count",
                    "secondary_season_pack_count",
                    "max_copies_per_card",
                )
            }
            season_packs = season.season_pack_count
        # Read once the moved dates are committed, so both saves send the season's current version.
        async with sessionmaker() as session:
            loaded = await _settings_version(session, world.season_id)

        async def save() -> None:
            async with sessionmaker() as session:
                await season_services.update_season_settings(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.commissioner_id,
                    actor_is_admin=False,
                    settings_version=loaded,
                    name=None,
                    season_pack_count=season_packs + 1,
                    **settings,
                )

        first_task = asyncio.create_task(save())
        paused = asyncio.create_task(first_is_paused.wait())
        await asyncio.wait({first_task, paused}, timeout=30, return_when=asyncio.FIRST_COMPLETED)
        if not paused.done():
            paused.cancel()
            if first_task.done():
                # Raises the first save's own error, which refused it before the pause.
                first_task.result()
            pytest.fail("The first save never paused with the season locked.")
        second_task = asyncio.create_task(save())
        for _ in range(200):
            if second_task.done() or await _blocked_connection_count(sessionmaker) > 0:
                break
            await asyncio.sleep(0.05)
        else:
            pytest.fail("The second save neither finished nor waited on the first one's lock.")
        resume.set()
        outcomes = await asyncio.gather(first_task, second_task, return_exceptions=True)

        assert [getattr(outcome, "code", outcome) for outcome in outcomes] == [
            None,
            "season_settings_stale",
        ]
        async with sessionmaker() as session:
            stored = await session.get(Season, world.season_id)
            assert stored is not None
            assert stored.season_pack_count == season_packs + 1
            assert stored.updated_at != loaded
            audit_rows = await session.scalar(
                select(func.count())
                .select_from(AuditLog)
                .where(
                    AuditLog.action == "season.update_settings",
                    AuditLog.resource_id == world.season_id,
                )
            )
            notices = (
                await session.scalars(
                    select(Notification.user_id).where(
                        Notification.season_id == world.season_id,
                        Notification.title == "Pack totals changed",
                    )
                )
            ).all()
        assert audit_rows == 1
        # One notice for each active participant: the two players and the commissioner, who
        # runs the season without a seat but is still an active participant.
        assert sorted(notices) == sorted([world.commissioner_id, world.one_id, world.two_id])

    integration_loop.run_until_complete(race())


# The seasons below play 9 weeks, then 8 players' playoffs: three 7-day rounds, the last ending
# 83 days in (#908). With the archive week that reserves 63 + 21 + 7 = 91 days; a ninth player
# adds a week.
_RESERVED_DAYS = 91


def _reserved_window(first_day: date, *, days: int = _RESERVED_DAYS) -> tuple[date, date]:
    return first_day, first_day + timedelta(days=days - 1)


def _window_settings(first_day: date) -> dict[str, Any]:
    return {
        "selected_set_id": None,
        "secondary_selected_set_id": None,
        "season_start_date": first_day,
        # A season starts on its week start day; WeekDay counts from Sunday.
        "week_start_day": list(WeekDay)[first_day.isoweekday() % 7],
        "business_timezone": season_shared.BUSINESS_TIMEZONE,
        "season_end_date": first_day + timedelta(weeks=8),
        "playoff_start_date": first_day + timedelta(weeks=9),
        "playoff_end_date": first_day + timedelta(weeks=11, days=6),
        "playoff_slots": 4,
        "participant_limit": 8,
        "deck_minimum_size": 40,
        "initial_pack_count": 6,
        "season_pack_count": 15,
        "secondary_season_pack_count": 0,
        "max_copies_per_card": None,
    }


# Each of these prepares one save that reserves dates: the season it changes (None: it creates
# one), the window stored for that season before and after the save, and the save itself.


async def _create_save(
    sessionmaker: Any, first_day: date, *, name: str | None = None
) -> SimpleNamespace:
    commissioner_id = uuid4()
    async with sessionmaker.begin() as session:
        await _insert_players(session, commissioner_id)

    async def save(session: AsyncSession) -> None:
        await season_services.create_season(
            session,
            actor_user_id=commissioner_id,
            name=name or f"Integration Created {commissioner_id.hex[:12]}",
            **_window_settings(first_day),
        )

    return SimpleNamespace(
        season_id=None, before=None, after=_reserved_window(first_day), save=save
    )


async def _settings_version(session: AsyncSession, season_id: UUID) -> datetime:
    """The settings version a page loads (#909). A column read, so the save still loads the
    season itself under its lock."""
    return (await session.execute(select(Season.updated_at).where(Season.id == season_id))).scalar_one()


async def _store_window(sessionmaker: Any, season_id: UUID, first_day: date, **values: Any) -> None:
    async with sessionmaker.begin() as session:
        await session.execute(
            update(Season)
            .where(Season.id == season_id)
            .values(**{**_window_settings(first_day), **values})
        )


async def _settings_save(sessionmaker: Any, first_day: date) -> SimpleNamespace:
    draft = await _seed_draft_season(sessionmaker)

    async def save(session: AsyncSession) -> None:
        await season_services.update_season_settings(
            session,
            season_id=draft.season_id,
            actor_user_id=draft.commissioner_id,
            actor_is_admin=False,
            settings_version=await _settings_version(session, draft.season_id),
            name=None,
            **_window_settings(first_day),
        )

    return SimpleNamespace(
        season_id=draft.season_id, before=None, after=_reserved_window(first_day), save=save
    )


async def _settings_save_that_leaves(sessionmaker: Any, first_day: date) -> SimpleNamespace:
    """Moves a draft from a window at `first_day` to a free one half a year later."""
    leaving = await _settings_save(sessionmaker, first_day + timedelta(weeks=26))
    await _store_window(sessionmaker, leaving.season_id, first_day)
    leaving.before = _reserved_window(first_day)
    return leaving


async def _publish_save(sessionmaker: Any, first_day: date) -> SimpleNamespace:
    draft = await _seed_draft_season(sessionmaker)
    card_set = ScryfallSet(
        id=uuid4(),
        scryfall_id=uuid4(),
        code=f"w{uuid4().hex[:8]}",
        name="Window Set",
        set_type="expansion",
        is_allowed_for_beta=True,
    )
    async with sessionmaker.begin() as session:
        session.add(card_set)
    await _store_window(sessionmaker, draft.season_id, first_day, selected_set_id=card_set.id)

    async def save(session: AsyncSession) -> None:
        await season_services.publish_season(
            session,
            season_id=draft.season_id,
            actor_user_id=draft.commissioner_id,
            actor_is_admin=False,
        )

    window = _reserved_window(first_day)
    return SimpleNamespace(season_id=draft.season_id, before=window, after=window, save=save)


async def _bracket_save(sessionmaker: Any, first_day: date) -> SimpleNamespace:
    """Generates 9 players' bracket in a season whose dates were planned for 8."""
    commissioner_id, _, season_id = await _insert_ranked_season(
        sessionmaker,
        player_count=9,
        today=first_day + timedelta(weeks=10),
        playoff_end_date=first_day + timedelta(weeks=11, days=6),
    )

    async def save(session: AsyncSession) -> None:
        await playoff_services.generate_playoff_bracket(
            session, season_id=season_id, actor_user_id=commissioner_id, actor_global_roles=()
        )

    return SimpleNamespace(
        season_id=season_id,
        before=_reserved_window(first_day),
        after=_reserved_window(first_day, days=_RESERVED_DAYS + 7),
        save=save,
    )


async def _waits_on(sessionmaker: Any, holder_pid: int, task: asyncio.Task[None]) -> bool:
    """Whether some connection waits on the holder's lock before `task` finishes."""
    for _ in range(200):
        if task.done():
            return False
        # A fresh session each time, for a fresh view of pg_stat_activity.
        async with sessionmaker() as observer:
            if await observer.scalar(
                text(
                    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity "
                    "WHERE :holder_pid = ANY (pg_blocking_pids(pid)))"
                ),
                {"holder_pid": holder_pid},
            ):
                return True
        await asyncio.sleep(0.05)
    return False


def _pause_the_first_save(
    monkeypatch: pytest.MonkeyPatch, *, then_fail_with: str | None = None
) -> SimpleNamespace:
    """Stops the first season save past its check, with its dates written but not committed."""
    pause = SimpleNamespace(reached=asyncio.Event(), resume=asyncio.Event(), pid=None)

    async def pause_then_audit(db: Any, **kwargs: Any) -> None:
        if pause.pid is None:
            pause.pid = await db.scalar(text("SELECT pg_backend_pid()"))
            pause.reached.set()
            await pause.resume.wait()
            if then_fail_with is not None:
                raise season_services.SeasonValidationError(code=then_fail_with, message="Stopped.")
        await write_audit_event(db, **kwargs)

    for module in (season_lifecycle, playoff_services):
        monkeypatch.setattr(module, "write_audit_event", pause_then_audit)
    return pause


_RACE_TIMEOUT = 30.0


async def _race_season_saves(
    sessionmaker: Any, first: SimpleNamespace, second: SimpleNamespace, pause: SimpleNamespace
) -> tuple[list[Any], bool]:
    """Starts `second` once `first` has paused, and resumes `first` once `second` waits on it.
    Returns what each save returned or raised, and whether `second` waited."""

    async def save_first() -> None:
        async with sessionmaker() as session:
            await first.save(session)

    async def save_second() -> None:
        async with sessionmaker() as session:
            # This session already holds the first season as it was before the first save.
            _held = await session.get(Season, first.season_id) if first.season_id else None
            await second.save(session)

    tasks = [asyncio.create_task(save_first())]
    try:
        await asyncio.wait_for(pause.reached.wait(), timeout=_RACE_TIMEOUT)
        tasks.append(asyncio.create_task(save_second()))
        waited = await asyncio.wait_for(
            _waits_on(sessionmaker, pause.pid, tasks[1]), timeout=_RACE_TIMEOUT
        )
        pause.resume.set()
        results = await asyncio.wait_for(
            asyncio.gather(*tasks, return_exceptions=True), timeout=_RACE_TIMEOUT
        )
    except BaseException:
        # Ends both saves before the error leaves, so no task, session or lock outlives the race
        # on the module's shared loop.
        pause.resume.set()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise
    return results, waited


@pytest.mark.parametrize("failure", ["first-never-pauses", "observer-raises", "observer-stalls"])
def test_a_failed_season_race_leaves_no_save_connection_or_lock_behind(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    failure: str,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    this_module = sys.modules[__name__]
    pause = _pause_the_first_save(monkeypatch)
    observe = _waits_on

    async def lock_then_hang(session: AsyncSession) -> None:
        await session.execute(season_lifecycle._SEASON_WINDOW_LOCK)
        await asyncio.Event().wait()

    async def observe_then_raise(*args: Any) -> bool:
        assert await observe(*args)
        raise RuntimeError("injected observer failure")

    async def observe_then_stall(*args: Any) -> bool:
        assert await observe(*args)
        async with sessionmaker() as observer:
            await observer.execute(text("SELECT pg_sleep(10)"))
        return True

    if failure == "observer-raises":
        monkeypatch.setattr(this_module, "_waits_on", observe_then_raise)
    else:
        monkeypatch.setattr(this_module, "_RACE_TIMEOUT", 1.0)
    if failure == "observer-stalls":
        monkeypatch.setattr(this_module, "_waits_on", observe_then_stall)

    async def race() -> None:
        # Neither save commits, so the cases share a year.
        first = await _create_save(sessionmaker, date(2118, 6, 1))
        second = await _create_save(sessionmaker, date(2118, 6, 8))
        if failure == "first-never-pauses":
            first.save = lock_then_hang
        await _race_season_saves(sessionmaker, first, second, pause)

    async def left_behind() -> tuple[int, int, bool]:
        tasks = asyncio.all_tasks() - {asyncio.current_task()}
        pool = postgres_engine.pool
        assert isinstance(pool, QueuePool)
        checked_out = pool.checkedout()
        lock_is_free = True
        async with sessionmaker() as session:
            try:
                await asyncio.wait_for(
                    session.execute(season_lifecycle._SEASON_WINDOW_LOCK), timeout=2
                )
            except TimeoutError:
                lock_is_free = False
        # So a failure here can't hang the next test or the schema drop.
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        return len(tasks), checked_out, lock_is_free

    run = integration_loop.run_until_complete
    with pytest.raises(RuntimeError if failure == "observer-raises" else TimeoutError):
        run(race())

    assert run(left_behind()) == (0, 0, True)


_WINDOW_TAKEN = "season_lifecycle_conflict"
_FIRST_FAILED = "first_save_failed"


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize(
    # Each case has a year of its own: the seasons in this module share one database.
    ("year", "first", "second", "days_later", "outcomes"),
    [
        pytest.param(2110, _create_save, _create_save, 7, [None, _WINDOW_TAKEN], id="two-creates"),
        pytest.param(
            2111, _settings_save, _settings_save, 7, [None, _WINDOW_TAKEN], id="two-moved-drafts"
        ),
        pytest.param(
            2112,
            _create_save,
            _settings_save,
            _RESERVED_DAYS - 1,
            [None, _WINDOW_TAKEN],
            id="only-the-archive-week",
        ),
        # The other season starts the day after the dates planned for 8 players, until the
        # bracket takes a week more.
        pytest.param(
            2113,
            _bracket_save,
            _create_save,
            _RESERVED_DAYS,
            [None, _WINDOW_TAKEN],
            id="bracket-then-create",
        ),
        pytest.param(
            2114,
            _settings_save,
            _bracket_save,
            -_RESERVED_DAYS,
            [None, _WINDOW_TAKEN],
            id="settings-then-bracket",
        ),
        # Publishing keeps a draft's dates, so only an overlap stored without the check can refuse
        # it. Here that overlap goes while the publish waits.
        pytest.param(
            2115,
            _settings_save_that_leaves,
            _publish_save,
            7,
            [None, None],
            id="publish-after-the-overlap-left",
        ),
        pytest.param(
            2116, _create_save, _create_save, _RESERVED_DAYS, [None, None], id="separate-windows"
        ),
        pytest.param(
            2117, _create_save, _settings_save, 7, [_FIRST_FAILED, None], id="first-rolls-back"
        ),
    ],
)
def test_a_season_save_sees_the_dates_the_save_before_it_reserved_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    year: int,
    first: Any,
    second: Any,
    days_later: int,
    outcomes: list[str | None],
) -> None:
    # Rows use unique ids and the schema is dropped at module teardown, so there is no cleanup.
    sessionmaker = db_session.get_sessionmaker()
    first_day = date(year, 6, 1)
    pause = _pause_the_first_save(monkeypatch, then_fail_with=outcomes[0])

    async def race() -> None:
        one = await first(sessionmaker, first_day)
        other = await second(sessionmaker, first_day + timedelta(days=days_later))
        results, waited = await _race_season_saves(sessionmaker, one, other, pause)

        async with sessionmaker() as session:
            seasons = await session.scalars(
                select(Season).where(
                    Season.season_start_date.between(date(year, 1, 1), date(year, 12, 31))
                )
            )
            stored = {season_shared._season_lifecycle_window(season) for season in seasons}
        kept = {
            save.after if outcome is None else save.before
            for save, outcome in zip((one, other), outcomes, strict=True)
        }
        assert ([getattr(result, "code", result) for result in results], stored, waited) == (
            outcomes,
            kept - {None},
            True,
        )

    integration_loop.run_until_complete(race())


class _KnownDeviation(Exception):
    """A race reached the wrong end state its issue documents: the only failure its xfail takes.
    Any other error, or a race that never overlapped, fails the test for real."""


def _one_name_end_state(results: list[Any], named: int, waited: bool) -> None:
    """#913's check of the two creates' results and the seasons stored with their one name."""
    for result in results:
        if (
            isinstance(result, BaseException)
            and getattr(result, "code", None) != "season_name_not_unique"
        ):
            raise result
    if not waited:
        pytest.fail("The second create never waited on the first: the race didn't overlap.")
    if results == [None, None] and named == 2:
        raise _KnownDeviation("#913: both creates stored the one name")
    assert ([getattr(result, "code", result) for result in results], named) == (
        [None, "season_name_not_unique"],
        1,
    )


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.xfail(
    strict=True,
    raises=_KnownDeviation,
    reason="#913: two seasons created at once can both take one name",
)
def test_two_seasons_created_at_once_with_one_name_store_one_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two commissioners create a season with one name at once (#913). The second waits on the
    window lock the paused first holds; their windows are apart, so only the name can refuse it."""
    sessionmaker = db_session.get_sessionmaker()
    first_day = date(2121, 6, 1)  # a year of its own: the seasons in this module share a database
    name = f"Integration One Name {uuid4().hex[:12]}"
    pause = _pause_the_first_save(monkeypatch)

    async def race() -> None:
        first = await _create_save(sessionmaker, first_day, name=name)
        second = await _create_save(
            sessionmaker, first_day + timedelta(days=_RESERVED_DAYS), name=name
        )

        async def create(save: SimpleNamespace) -> None:
            async with sessionmaker() as session:
                await save.save(session)

        tasks = [asyncio.create_task(create(first))]
        paused = asyncio.create_task(pause.reached.wait())
        try:
            await asyncio.wait(
                {tasks[0], paused}, timeout=_RACE_TIMEOUT, return_when=asyncio.FIRST_COMPLETED
            )
            if not paused.done():
                if tasks[0].done():
                    # Raises the first create's own error, which refused it before the pause.
                    tasks[0].result()
                pytest.fail("The first create never paused with the window lock held.")
            tasks.append(asyncio.create_task(create(second)))
            waited = await asyncio.wait_for(
                _waits_on(sessionmaker, pause.pid, tasks[1]), timeout=_RACE_TIMEOUT
            )
            pause.resume.set()
            results = await asyncio.wait_for(
                asyncio.gather(*tasks, return_exceptions=True), timeout=_RACE_TIMEOUT
            )
        except BaseException:
            # Ends both creates before the error leaves, so no task, session or lock outlives the
            # race on the module's shared loop.
            pause.resume.set()
            for task in (*tasks, paused):
                task.cancel()
            await asyncio.gather(*tasks, paused, return_exceptions=True)
            raise

        async with sessionmaker() as session:
            named = await session.scalar(
                select(func.count()).select_from(Season).where(Season.name == name)
            )
        _one_name_end_state(results, named or 0, waited)

    integration_loop.run_until_complete(race())


class _SlowInviteEmail:
    """An email service that answers an invite only once released."""

    def __init__(self) -> None:
        self.sending, self.release = asyncio.Event(), asyncio.Event()

    async def send_account_action_email(self, preview: Any) -> None:
        raise AssertionError("This test sends no account email.")

    async def send_season_invite_email(self, preview: Any) -> None:
        self.sending.set()
        await self.release.wait()


async def _blocking_pids(sessionmaker: Any, pid: int) -> list[int]:
    """The connections the one with this backend pid waits on."""
    async with sessionmaker() as observer:
        blockers = await observer.scalar(text("SELECT pg_blocking_pids(:pid)"), {"pid": pid})
        return list(blockers or [])


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.xfail(
    strict=True,
    raises=_KnownDeviation,
    reason="#912: an invite send holds the season row lock while it waits for the email service",
)
def test_a_slow_invite_email_holds_up_no_other_season_write_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The commissioner sends an invite and the email service is slow (#912): a rules save to the
    same season, sent while the email waits, saves at once instead of waiting on the invite."""
    sessionmaker = db_session.get_sessionmaker()
    email = _SlowInviteEmail()
    monkeypatch.setitem(app.dependency_overrides, auth_dependencies.get_email_sender, lambda: email)

    async def race() -> None:
        draft = await _seed_draft_season(sessionmaker)
        invitee_id = uuid4()
        async with sessionmaker.begin() as session:
            await _insert_players(session, invitee_id)
        # A year of its own, though neither write checks the dates.
        await _store_window(sessionmaker, draft.season_id, date(2122, 6, 1))
        async with sessionmaker() as session:
            commissioner = await session.get(User, draft.commissioner_id)
        context = _verified_context(user=commissioner, permissions=("season_invites.write",))
        monkeypatch.setitem(
            app.dependency_overrides, auth_dependencies.require_verified_user, lambda: context
        )
        # Each write's backend pid, so only the rules save waiting on the invite's own connection
        # counts as #912.
        invite_pids: list[int] = []
        rules_pids: list[int] = []

        async def invite_session() -> AsyncIterator[AsyncSession]:
            async with sessionmaker() as session:
                invite_pids.append(await session.scalar(text("SELECT pg_backend_pid()")))
                yield session

        monkeypatch.setitem(app.dependency_overrides, db_session.get_db_session, invite_session)

        async def send_invite() -> httpx.Response:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://testserver"
            ) as client:
                return await client.post(
                    f"/api/v1/seasons/{draft.season_id}/invites",
                    json={"invitee_user_id": str(invitee_id)},
                )

        async def save_rules() -> Any:
            async with sessionmaker() as session:
                rules_pids.append(await session.scalar(text("SELECT pg_backend_pid()")))
                return await season_services.save_season_rules(
                    session,
                    season_id=draft.season_id,
                    actor_user_id=draft.commissioner_id,
                    actor_is_admin=False,
                    rules_text="Bring sleeves.",
                    rules_version="",  # the draft's first rules
                )

        invite = asyncio.create_task(send_invite())
        sending = asyncio.create_task(email.sending.wait())
        tasks: list[asyncio.Task[Any]] = [invite, sending]
        try:
            await asyncio.wait(
                {invite, sending}, timeout=_RACE_TIMEOUT, return_when=asyncio.FIRST_COMPLETED
            )
            if not sending.done():
                if invite.done():
                    pytest.fail(f"The invite answered before its email: {invite.result().text}")
                pytest.fail("The invite never reached its email.")
            rules = asyncio.create_task(save_rules())
            tasks.append(rules)
            blockers: list[int] = []
            waited_on_the_invite = False
            for _ in range(200):
                if rules.done():
                    break
                if rules_pids:
                    blockers = await _blocking_pids(sessionmaker, rules_pids[0])
                    if set(blockers) & set(invite_pids):
                        waited_on_the_invite = True
                        break
                await asyncio.sleep(0.05)
            else:
                pytest.fail(
                    f"The rules save neither finished nor waited on the invite {invite_pids}; "
                    f"it waited on {blockers}."
                )
            email.release.set()
            response = await asyncio.wait_for(invite, timeout=_RACE_TIMEOUT)
            saved = await asyncio.wait_for(rules, timeout=_RACE_TIMEOUT)
        except BaseException:
            # Ends the invite and the save before the error leaves, so no task, session or lock
            # outlives the race on the module's shared loop.
            email.release.set()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise

        assert response.status_code == 201, response.text
        assert saved is not None and saved.rules_text == "Bring sleeves."
        if waited_on_the_invite:
            raise _KnownDeviation("#912: the rules save waited on the invite while its email was out")

    integration_loop.run_until_complete(race())


@pytest.mark.usefixtures("postgres_engine")
def test_moving_a_main_table_match_into_a_week_with_its_own_main_table_saves_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Rows use unique ids and the schema is dropped at module teardown, so there is no cleanup.
    sessionmaker = db_session.get_sessionmaker()
    commissioner_id = uuid4()
    participant_ids = {uuid4(): uuid4() for _ in range(4)}
    first_id, second_id, third_id, fourth_id = participant_ids
    season_id, schedule_id = uuid4(), uuid4()
    first_round_id, second_round_id = uuid4(), uuid4()
    moved_match_id, staying_match_id = uuid4(), uuid4()

    async def check_move() -> None:
        now = datetime.now(UTC)
        today = now.date()
        async with sessionmaker.begin() as session:
            for user_id in (commissioner_id, *participant_ids):
                session.add(
                    User(
                        id=user_id,
                        email=f"integration-{user_id}@example.test",
                        username=f"integration_{user_id.hex[:20]}",
                        password_hash="integration-only",
                        status=UserStatus.ACTIVE,
                    )
                )
            await session.flush()
            session.add(
                Season(
                    id=season_id,
                    name=f"Integration Season {season_id.hex[:12]}",
                    status=SeasonStatus.ACTIVE,
                    created_by_user_id=commissioner_id,
                    season_start_date=today,
                    season_end_date=today + timedelta(days=56),
                    playoff_start_date=today + timedelta(days=63),
                    playoff_end_date=today + timedelta(days=77),
                    participant_limit=8,
                    include_commissioner_as_member=False,
                )
            )
            await session.flush()
            session.add(
                SeasonParticipant(
                    season_id=season_id,
                    user_id=commissioner_id,
                    role=SeasonParticipantRole.COMMISSIONER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=now,
                )
            )
            for user_id, participant_id in participant_ids.items():
                session.add(
                    SeasonParticipant(
                        id=participant_id,
                        season_id=season_id,
                        user_id=user_id,
                        role=SeasonParticipantRole.MEMBER,
                        status=SeasonParticipantStatus.ACTIVE,
                        joined_at=now,
                    )
                )
            session.add(
                SeasonSchedule(
                    id=schedule_id,
                    season_id=season_id,
                    kind=SeasonScheduleKind.REGULAR_SEASON,
                    status=SeasonScheduleStatus.PUBLISHED,
                    version=1,
                    published_at=now,
                )
            )
            await session.flush()
            for round_number, round_id in enumerate((first_round_id, second_round_id), start=1):
                session.add(
                    SeasonScheduleRound(
                        id=round_id,
                        schedule_id=schedule_id,
                        round_number=round_number,
                        label=f"Week {round_number}",
                        round_start_date=today + timedelta(days=7 * round_number),
                    )
                )
            await session.flush()
            # Each future week has its own main-table match.
            for match_id, round_id, player_one_id, player_two_id in (
                (moved_match_id, first_round_id, first_id, second_id),
                (staying_match_id, second_round_id, third_id, fourth_id),
            ):
                session.add(
                    SeasonMatch(
                        id=match_id,
                        season_id=season_id,
                        schedule_id=schedule_id,
                        round_id=round_id,
                        status=SeasonMatchStatus.SCHEDULED,
                        is_bye=False,
                        is_main_table=True,
                        player_one_participant_id=participant_ids[player_one_id],
                        player_two_participant_id=participant_ids[player_two_id],
                        player_one_user_id=player_one_id,
                        player_two_user_id=player_two_id,
                    )
                )
            for display_order, (user_id, participant_id) in enumerate(
                participant_ids.items(), start=1
            ):
                session.add(
                    SeasonScheduleParticipant(
                        schedule_id=schedule_id,
                        season_participant_id=participant_id,
                        user_id=user_id,
                        display_order=display_order,
                    )
                )

        async with sessionmaker() as session:
            await schedule_services.edit_published_match(
                session,
                season_id=season_id,
                match_id=moved_match_id,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
                round_number=2,
                player_one_user_id=first_id,
                player_two_user_id=second_id,
            )

        async with sessionmaker() as session:
            stored = (
                await session.execute(
                    select(SeasonMatch.id, SeasonMatch.round_id, SeasonMatch.is_main_table).where(
                        SeasonMatch.schedule_id == schedule_id
                    )
                )
            ).all()
            edit_audits = await session.scalar(
                select(func.count())
                .select_from(AuditLog)
                .where(
                    AuditLog.resource_id == moved_match_id,
                    AuditLog.action == "schedule.published_match_edit",
                )
            )

        assert {tuple(row) for row in stored} == {
            (moved_match_id, second_round_id, False),
            (staying_match_id, second_round_id, True),
        }
        assert edit_audits == 1

    integration_loop.run_until_complete(check_move())


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize("new_id_sorts_first", [True, False], ids=["new_id_lower", "new_id_higher"])
def test_moving_the_main_table_within_a_week_saves_in_postgres_whatever_the_match_ids(
    integration_loop: asyncio.AbstractEventLoop,
    new_id_sorts_first: bool,
) -> None:
    # Rows use unique ids and the schema is dropped at module teardown, so there is no cleanup.
    sessionmaker = db_session.get_sessionmaker()
    commissioner_id = uuid4()
    participant_ids = {uuid4(): uuid4() for _ in range(4)}
    first_id, second_id, third_id, fourth_id = participant_ids
    season_id, schedule_id, round_id = uuid4(), uuid4(), uuid4()
    # The ORM writes both updates in primary-key order, so the id order picks the case.
    lower_id, higher_id = sorted((uuid4(), uuid4()))
    new_main_id, old_main_id = (
        (lower_id, higher_id) if new_id_sorts_first else (higher_id, lower_id)
    )

    async def check_move() -> None:
        now = datetime.now(UTC)
        today = now.date()
        async with sessionmaker.begin() as session:
            for user_id in (commissioner_id, *participant_ids):
                session.add(
                    User(
                        id=user_id,
                        email=f"integration-{user_id}@example.test",
                        username=f"integration_{user_id.hex[:20]}",
                        password_hash="integration-only",
                        status=UserStatus.ACTIVE,
                    )
                )
            await session.flush()
            session.add(
                Season(
                    id=season_id,
                    name=f"Integration Season {season_id.hex[:12]}",
                    status=SeasonStatus.ACTIVE,
                    created_by_user_id=commissioner_id,
                    season_start_date=today,
                    season_end_date=today + timedelta(days=56),
                    playoff_start_date=today + timedelta(days=63),
                    playoff_end_date=today + timedelta(days=77),
                    participant_limit=8,
                    include_commissioner_as_member=False,
                )
            )
            await session.flush()
            session.add(
                SeasonParticipant(
                    season_id=season_id,
                    user_id=commissioner_id,
                    role=SeasonParticipantRole.COMMISSIONER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=now,
                )
            )
            for user_id, participant_id in participant_ids.items():
                session.add(
                    SeasonParticipant(
                        id=participant_id,
                        season_id=season_id,
                        user_id=user_id,
                        role=SeasonParticipantRole.MEMBER,
                        status=SeasonParticipantStatus.ACTIVE,
                        joined_at=now,
                    )
                )
            session.add(
                SeasonSchedule(
                    id=schedule_id,
                    season_id=season_id,
                    kind=SeasonScheduleKind.REGULAR_SEASON,
                    status=SeasonScheduleStatus.PUBLISHED,
                    version=1,
                    published_at=now,
                )
            )
            await session.flush()
            session.add(
                SeasonScheduleRound(
                    id=round_id,
                    schedule_id=schedule_id,
                    round_number=1,
                    label="Week 1",
                    round_start_date=today + timedelta(days=7),
                )
            )
            await session.flush()
            for match_id, is_main_table, player_one_id, player_two_id in (
                (old_main_id, True, first_id, second_id),
                (new_main_id, False, third_id, fourth_id),
            ):
                session.add(
                    SeasonMatch(
                        id=match_id,
                        season_id=season_id,
                        schedule_id=schedule_id,
                        round_id=round_id,
                        status=SeasonMatchStatus.SCHEDULED,
                        is_bye=False,
                        is_main_table=is_main_table,
                        player_one_participant_id=participant_ids[player_one_id],
                        player_two_participant_id=participant_ids[player_two_id],
                        player_one_user_id=player_one_id,
                        player_two_user_id=player_two_id,
                    )
                )

        async with sessionmaker() as session:
            await schedule_services.set_main_table_match(
                session,
                season_id=season_id,
                match_id=new_main_id,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
                is_main_table=True,
            )

        async with sessionmaker() as session:
            stored = (
                await session.execute(
                    select(SeasonMatch.id, SeasonMatch.is_main_table).where(
                        SeasonMatch.schedule_id == schedule_id
                    )
                )
            ).all()

        assert {tuple(row) for row in stored} == {(new_main_id, True), (old_main_id, False)}

    integration_loop.run_until_complete(check_move())


@pytest.mark.usefixtures("postgres_engine")
def test_decline_waits_for_publication_and_keeps_its_cancellation(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Rows use unique ids and the schema is dropped at module teardown, so there is no cleanup.
    sessionmaker = db_session.get_sessionmaker()
    commissioner_id, invitee_id, season_id, invite_id = uuid4(), uuid4(), uuid4(), uuid4()

    async def check_race() -> None:
        now = datetime.now(UTC)
        today = now.date()
        async with sessionmaker.begin() as session:
            for user_id in (commissioner_id, invitee_id):
                session.add(
                    User(
                        id=user_id,
                        email=f"integration-{user_id}@example.test",
                        username=f"integration_{user_id.hex[:20]}",
                        password_hash="integration-only",
                        status=UserStatus.ACTIVE,
                    )
                )
            await session.flush()
            session.add(
                Season(
                    id=season_id,
                    name=f"Integration Season {season_id.hex[:12]}",
                    status=SeasonStatus.SCHEDULED,
                    created_by_user_id=commissioner_id,
                    season_start_date=today + timedelta(days=7),
                    season_end_date=today + timedelta(days=63),
                    playoff_start_date=today + timedelta(days=70),
                    playoff_end_date=today + timedelta(days=84),
                    participant_limit=8,
                )
            )
            await session.flush()
            session.add(
                SeasonParticipant(
                    season_id=season_id,
                    user_id=commissioner_id,
                    role=SeasonParticipantRole.COMMISSIONER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=now,
                )
            )
            session.add(
                SeasonInvite(
                    id=invite_id,
                    season_id=season_id,
                    invitee_user_id=invitee_id,
                    invited_by_user_id=commissioner_id,
                    token_hash=f"integration-{invite_id}",
                    status=SeasonInviteStatus.PENDING,
                    expires_at=now + timedelta(days=7),
                )
            )

        async with sessionmaker() as publisher, sessionmaker() as decliner:
            # Publication holds this lock while it cancels pending invites.
            assert await season_shared._load_season_for_update(publisher, season_id=season_id)
            decline = asyncio.create_task(
                season_services.decline_current_user_season_invite(
                    decliner,
                    actor_user_id=invitee_id,
                    invite_id=invite_id,
                )
            )
            await _wait_for_a_blocked_connection(sessionmaker)

            await schedule_services._cancel_pending_invites(
                publisher,
                season_id=season_id,
                actor_user_id=commissioner_id,
                request_id=None,
                timestamp=now,
            )
            await publisher.commit()

            with pytest.raises(season_services.InvalidSeasonInviteTokenError):
                await asyncio.wait_for(decline, timeout=10)

        async with sessionmaker() as session:
            invite = await session.get(SeasonInvite, invite_id)
            assert invite is not None
            assert invite.status is SeasonInviteStatus.CANCELED

    integration_loop.run_until_complete(check_race())


def _import_row(
    line_number: int,
    *,
    set_code: str,
    collector_number: str,
    scryfall_id: UUID | None = None,
) -> ImportRow:
    return ImportRow(
        line_number=line_number,
        source_text="1 Test Bolt",
        quantity=1,
        card_name="Test Bolt",
        section=SourceSection.MAINBOARD,
        set_code=set_code,
        collector_number=collector_number,
        scryfall_id=scryfall_id,
    )


# PostgreSQL text cannot hold NUL; UTF-8 cannot encode a lone surrogate.
@pytest.mark.parametrize("unusable", ["\x00", "\ud800"], ids=["nul", "lone_surrogate"])
def test_exact_import_resolution_keeps_unusable_set_numbers_row_local_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    postgres_engine: AsyncEngine,
    unusable: str,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    card_set = ScryfallSet(
        id=uuid4(),
        scryfall_id=uuid4(),
        code=f"r{uuid4().hex[:8]}",
        name="Resolution Set",
        set_type="expansion",
    )
    bolt, seven = (
        CardPrinting(
            id=uuid4(),
            scryfall_id=uuid4(),
            set_id=card_set.id,
            name="Test Bolt",
            search_name="test bolt",
            collector_number=number,
        )
        for number in ("42", "7")
    )
    rows = (
        _import_row(1, set_code=card_set.code, collector_number=f"4{unusable}2"),
        _import_row(2, set_code=card_set.code, collector_number="42"),
        _import_row(3, set_code=f"{card_set.code}{unusable}", collector_number="7"),
        # The Scryfall ID still decides; the unusable set/number is not queried.
        _import_row(
            4, set_code=f"t{unusable}st", collector_number="7", scryfall_id=seven.scryfall_id
        ),
        _import_row(5, set_code=card_set.code, collector_number="7"),
    )
    statements: list[str] = []

    def count_statement(*args: Any) -> None:
        statements.append(args[2])

    async def resolve() -> list[tuple[ImportRow, ResolutionStatus, str | None, UUID | None]]:
        async with sessionmaker.begin() as session:
            session.add(card_set)
            await session.flush()
            session.add_all([bolt, seven])
        event.listen(postgres_engine.sync_engine, "before_cursor_execute", count_statement)
        try:
            async with sessionmaker() as session:
                resolutions = await resolve_exact_printings(cast(SearchDbSession, session), rows)
        finally:
            event.remove(postgres_engine.sync_engine, "before_cursor_execute", count_statement)
        return [
            (
                resolution.row,
                resolution.status,
                None if resolution.issue is None else resolution.issue.code,
                None if resolution.printing is None else resolution.printing.card.id,
            )
            for resolution in resolutions
        ]

    invalid = (ResolutionStatus.UNRESOLVED, "import_invalid_set_or_collector_number", None)
    assert integration_loop.run_until_complete(resolve()) == [
        (rows[0], *invalid),
        (rows[1], ResolutionStatus.EXACT, None, bolt.id),
        (rows[2], *invalid),
        (rows[3], ResolutionStatus.EXACT, None, seven.id),
        (rows[4], ResolutionStatus.EXACT, None, seven.id),
    ]
    assert len(statements) == 2


@pytest.mark.usefixtures("postgres_engine")
def test_a_nul_in_a_search_or_a_json_text_field_is_a_422_not_a_500_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # #635: PostgreSQL text cannot hold NUL, so a NUL that reached a query answered 500.
    settings = get_settings()
    user_id = uuid4()

    async def scenario() -> None:
        async with db_session.get_sessionmaker().begin() as session:
            user = User(
                id=user_id,
                email=f"nul-{user_id}@example.test",
                username=f"nul_{user_id.hex[:16]}",
                password_hash="integration-only",
                status=UserStatus.ACTIVE,
                email_verified_at=utc_now(),
            )
            session.add(user)
            await session.flush()
            await rbac.ensure_member_role_for_verified_user(
                session, user=user, reason="integration", audit=False
            )
            created = await create_user_session(session, user_id=user_id)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            cookies={settings.session_cookie_name: created.raw_session_token},
            headers={"origin": "http://testserver"},
        ) as client:
            plain = await client.get("/api/v1/cards/search", params={"q": "Bolt"})
            refused = [
                await client.get("/api/v1/cards/search", params={"q": "Bo\x00lt"}),
                await client.get("/api/v1/cards/sets/search", params={"q": "Fo\x00und"}),
                await client.post(
                    "/api/v1/imports/commit/profile-deck",
                    json={
                        "name": "Mono\x00Blue",
                        "minimum_legal_card_count": 60,
                        "rows": [
                            {
                                "card_printing_id": str(uuid4()),
                                "quantity": 1,
                                "section": "mainboard",
                            }
                        ],
                    },
                ),
            ]

        assert plain.status_code == 200, plain.json()
        assert [
            (response.status_code, response.json()["error"]["code"]) for response in refused
        ] == [(422, "invalid_text_nul")] * 3
        async with db_session.get_sessionmaker()() as session:
            decks = await session.scalar(
                select(func.count()).select_from(ProfileDeck).where(ProfileDeck.user_id == user_id)
            )
        assert decks == 0

    integration_loop.run_until_complete(scenario())


@pytest.mark.usefixtures("postgres_engine")
def test_an_in_range_mana_value_with_an_extreme_exponent_searches_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # #644: asyncpg could not encode these exponents, so the search answered 500.
    settings = get_settings()
    user_id = uuid4()

    async def scenario() -> None:
        async with db_session.get_sessionmaker().begin() as session:
            user = User(
                id=user_id,
                email=f"mana-{user_id}@example.test",
                username=f"mana_{user_id.hex[:16]}",
                password_hash="integration-only",
                status=UserStatus.ACTIVE,
                email_verified_at=utc_now(),
            )
            session.add(user)
            await session.flush()
            await rbac.ensure_member_role_for_verified_user(
                session, user=user, reason="integration", audit=False
            )
            created = await create_user_session(session, user_id=user_id)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            cookies={settings.session_cookie_name: created.raw_session_token},
            headers={"origin": "http://testserver"},
        ) as client:
            responses = [
                await client.get("/api/v1/cards/search", params={"mana_value": mana_value})
                for mana_value in ("1e-20000", "0e300000")
            ]

        assert [response.status_code for response in responses] == [200, 200]

    integration_loop.run_until_complete(scenario())


@pytest.mark.usefixtures("postgres_engine")
def test_profile_vault_import_is_atomic_and_concurrent_commits_both_land_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    user_id = uuid4()
    card_set = ScryfallSet(
        id=uuid4(),
        scryfall_id=uuid4(),
        code=f"i{uuid4().hex[:8]}",
        name="Vault Import Set",
        set_type="expansion",
        is_allowed_for_beta=True,
    )
    opt, bolt, race = (
        CardPrinting(
            id=uuid4(),
            scryfall_id=uuid4(),
            set_id=card_set.id,
            name=name,
            search_name=name.casefold(),
            collector_number=str(number),
            is_allowed_for_beta=True,
        )
        for number, name in enumerate(("Import Opt", "Import Bolt", "Import Race"))
    )
    item = profile_vault.ProfileVaultImportItem

    async def commit(*items: profile_vault.ProfileVaultImportItem) -> Any:
        async with sessionmaker() as session:
            return await profile_vault.import_profile_vault(
                cast(profile_vault.ProfileVaultDbSession, session),
                user_id=user_id,
                items=list(items),
                request_id="req-112-pg",
            )

    async def quantities() -> dict[UUID, tuple[int, int]]:
        async with sessionmaker() as session:
            rows = await session.execute(
                select(
                    ProfileVaultEntry.card_printing_id,
                    ProfileVaultEntry.personal_quantity,
                    ProfileVaultEntry.season_floor_quantity,
                ).where(ProfileVaultEntry.user_id == user_id)
            )
            return {card_id: (personal, floor) for card_id, personal, floor in rows}

    async def fail_on_success(db: Any, **kwargs: Any) -> Any:
        if kwargs["outcome"] is AuditOutcome.SUCCEEDED:
            raise AuditWriteError("Audit event could not be written.")
        return await write_audit_event(db, **kwargs)

    async def scenario() -> dict[str, Any]:
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=user_id,
                    email=f"import-{user_id}@example.test",
                    username=f"import_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
            session.add(card_set)
            await session.flush()
            session.add_all([opt, bolt, race])
            await session.flush()
            session.add(
                ProfileVaultEntry(
                    id=uuid4(),
                    user_id=user_id,
                    card_printing_id=opt.id,
                    personal_quantity=2,
                    season_floor_quantity=4,
                )
            )
        seen: dict[str, Any] = {}

        # Duplicate rows are summed, then added to the personal quantity only.
        await commit(item(opt.id, 3), item(opt.id, 1), item(bolt.id, 2))
        seen["merged"] = await quantities()

        # One unavailable printing rejects every row.
        with pytest.raises(profile_vault.ProfileVaultValidationError):
            await commit(item(bolt.id, 5), item(uuid4(), 1, line_number=2))
        seen["rejected"] = await quantities()

        # A failure after both writes reached PostgreSQL rolls them back.
        monkeypatch.setattr("app.modules.vault.profile_vault.write_audit_event", fail_on_success)
        with pytest.raises(profile_vault.ProfileVaultServiceError) as failed:
            await commit(item(opt.id, 1), item(race.id, 1))
        monkeypatch.undo()
        seen["failure_code"] = failed.value.code
        seen["failed"] = await quantities()

        # Two imports at once, each adding to an existing entry and creating the same new one.
        async with sessionmaker() as blocker:
            await blocker.execute(
                select(ProfileVaultEntry)
                .where(
                    ProfileVaultEntry.user_id == user_id,
                    ProfileVaultEntry.card_printing_id == opt.id,
                )
                .with_for_update()
            )
            first = asyncio.create_task(commit(item(opt.id, 1), item(race.id, 1)))
            second = asyncio.create_task(commit(item(opt.id, 1), item(race.id, 1)))
            # The first waits on the entry, the second on the Vault owner's row.
            await _wait_for_a_blocked_connection(sessionmaker, count=2)
            await blocker.rollback()
            seen["outcomes"] = await asyncio.gather(first, second, return_exceptions=True)
        seen["concurrent"] = await quantities()

        async with sessionmaker() as session:
            audits = await session.execute(
                select(AuditLog.outcome, AuditLog.request_id, AuditLog.metadata_json)
                .where(
                    AuditLog.action == "user.profile_vault_import",
                    AuditLog.actor_user_id == user_id,
                )
                .order_by(AuditLog.created_at)
            )
            seen["audits"] = [tuple(row) for row in audits]
        return seen

    seen = integration_loop.run_until_complete(scenario())

    merged = {opt.id: (6, 4), bolt.id: (2, 0)}
    assert seen["merged"] == merged
    assert seen["rejected"] == merged
    assert seen["failure_code"] == "import_commit_failed"
    assert seen["failed"] == merged
    assert [type(outcome) for outcome in seen["outcomes"]] == [profile_vault.ProfileVaultResult] * 2
    assert seen["concurrent"] == {opt.id: (8, 4), bolt.id: (2, 0), race.id: (2, 0)}
    added = (AuditOutcome.SUCCEEDED, "req-112-pg", {"printing_count": 2, "total_quantity": 2})
    assert seen["audits"] == [
        (AuditOutcome.SUCCEEDED, "req-112-pg", {"printing_count": 2, "total_quantity": 6}),
        (
            AuditOutcome.FAILED,
            "req-112-pg",
            {"reason": "import_printing_not_available", "item_count": 2},
        ),
        (AuditOutcome.FAILED, "req-112-pg", {"reason": "import_commit_failed", "item_count": 2}),
        added,
        added,
    ]


@pytest.mark.usefixtures("postgres_engine")
def test_profile_deck_import_is_atomic_and_keeps_the_deck_order_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    user_id = uuid4()
    card_set = ScryfallSet(
        id=uuid4(),
        scryfall_id=uuid4(),
        code=f"d{uuid4().hex[:8]}",
        name="Deck Import Set",
        set_type="expansion",
        is_allowed_for_beta=True,
    )
    opt, bolt = (
        CardPrinting(
            id=uuid4(),
            scryfall_id=uuid4(),
            set_id=card_set.id,
            name=name,
            search_name=name.casefold(),
            collector_number=str(number),
            is_allowed_for_beta=True,
        )
        for number, name in enumerate(("Deck Opt", "Deck Bolt"))
    )
    item = profile_decks.ProfileDeckImportItem
    mainboard, commander = SourceSection.MAINBOARD, SourceSection.COMMANDER

    async def commit(name: str, *items: profile_decks.ProfileDeckImportItem) -> Any:
        async with sessionmaker() as session:
            return await profile_decks.import_profile_deck(
                cast(profile_decks.ProfileDeckDbSession, session),
                user_id=user_id,
                name=name,
                minimum_legal_card_count=60,
                items=list(items),
                request_id="req-113-pg",
            )

    async def fail_on_card_save(db: Any, **kwargs: Any) -> Any:
        if kwargs["action"] == "deck.save" and kwargs["outcome"] is AuditOutcome.SUCCEEDED:
            raise AuditWriteError("Audit event could not be written.")
        return await write_audit_event(db, **kwargs)

    async def scenario() -> dict[str, Any]:
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=user_id,
                    email=f"deck-import-{user_id}@example.test",
                    username=f"deck_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
            session.add(card_set)
            await session.flush()
            session.add_all([opt, bolt])
            await session.flush()
            session.add(
                ProfileVaultEntry(
                    id=uuid4(),
                    user_id=user_id,
                    card_printing_id=opt.id,
                    personal_quantity=1,
                    season_floor_quantity=0,
                )
            )
        async with sessionmaker() as session:
            await profile_decks.create_profile_deck(
                cast(profile_decks.ProfileDeckDbSession, session),
                user_id=user_id,
                name="Existing",
                minimum_legal_card_count=40,
            )
        seen: dict[str, Any] = {}

        # Duplicate rows are summed, and the commander counts toward the deck.
        imported = await commit(
            "Imported",
            item(opt.id, 3, mainboard),
            item(bolt.id, 1, commander),
            item(opt.id, 1, mainboard),
        )
        seen["imported"] = (
            imported.deck.sort_order,
            imported.card_count,
            imported.has_ownership_warnings,
        )

        # One unavailable printing rejects every row before the deck is made.
        with pytest.raises(profile_decks.ProfileDeckValidationError):
            await commit("Rejected", item(bolt.id, 1, mainboard), item(uuid4(), 1, mainboard, 2))

        # A failure after the deck and its cards reached PostgreSQL rolls both back.
        monkeypatch.setattr("app.modules.decks.profile_decks.write_audit_event", fail_on_card_save)
        with pytest.raises(AuditWriteError):
            await commit("Rolled Back", item(opt.id, 2, mainboard))
        monkeypatch.undo()

        # The failed attempts take no position: the next deck still goes last.
        await commit("Next", item(bolt.id, 1, mainboard))

        async with sessionmaker() as session:
            listed = await profile_decks.list_profile_decks(
                cast(profile_decks.ProfileDeckDbSession, session), user_id=user_id
            )
            seen["decks"] = [
                (result.deck.name, result.deck.sort_order, result.card_count) for result in listed
            ]
            seen["card_rows"] = await session.scalar(
                select(func.count())
                .select_from(ProfileDeckCard)
                .where(ProfileDeckCard.card_printing_id.in_([opt.id, bolt.id]))
            )
            vault = await session.execute(
                select(
                    ProfileVaultEntry.card_printing_id,
                    ProfileVaultEntry.personal_quantity,
                    ProfileVaultEntry.season_floor_quantity,
                ).where(ProfileVaultEntry.user_id == user_id)
            )
            seen["vault"] = {card_id: (personal, floor) for card_id, personal, floor in vault}
            audits = await session.execute(
                select(AuditLog.action, AuditLog.outcome, AuditLog.metadata_json).where(
                    AuditLog.actor_user_id == user_id
                )
            )
            seen["audits"] = sorted(
                (action, outcome.value, metadata.get("reason"))
                for action, outcome, metadata in audits
            )
        return seen

    seen = integration_loop.run_until_complete(scenario())

    assert seen["imported"] == (1, 5, True)
    assert seen["decks"] == [("Existing", 0, 0), ("Imported", 1, 5), ("Next", 2, 1)]
    assert seen["card_rows"] == 6
    assert seen["vault"] == {opt.id: (1, 0)}
    succeeded, failed = AuditOutcome.SUCCEEDED.value, AuditOutcome.FAILED.value
    assert seen["audits"] == sorted(
        [
            ("deck.create", succeeded, None),
            ("deck.create", succeeded, None),
            ("deck.save", succeeded, None),
            ("deck.save", failed, "import_printing_not_available"),
            ("deck.create", succeeded, None),
            ("deck.save", succeeded, None),
        ]
    )


@pytest.mark.usefixtures("postgres_engine")
def test_two_overlapping_profile_deck_saves_add_their_new_card_once_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Two tabs save one deck at once, each adding the same new card. The second save must
    # wait for the first before reading the deck's cards, or both add a copy (#420).
    sessionmaker = db_session.get_sessionmaker()
    first_save_written, release = asyncio.Event(), asyncio.Event()

    async def hold_the_first_save(*args: Any, **kwargs: Any) -> Any:
        # A save writes its audit after its cards and before its commit.
        if not first_save_written.is_set():
            first_save_written.set()
            await release.wait()
        return await write_audit_event(*args, **kwargs)

    monkeypatch.setattr(profile_decks, "write_audit_event", hold_the_first_save)

    async def race() -> tuple[UUID, list[UUID]]:
        user_id, deck_id = uuid4(), uuid4()
        (card_id,) = await _seed_vault_floor_printings(sessionmaker, 1)
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=user_id,
                    email=f"two-tabs-{user_id}@example.test",
                    username=f"tabs_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
            await session.flush()
            session.add(
                ProfileDeck(
                    id=deck_id, user_id=user_id, name="Two Tabs", minimum_legal_card_count=40
                )
            )

        async def save() -> None:
            async with sessionmaker() as session:
                await profile_decks.save_profile_deck_cards(
                    cast(profile_decks.ProfileDeckDbSession, session),
                    user_id=user_id,
                    deck_id=deck_id,
                    cards=[ProfileDeckSaveCard(selected_card_id=None, card_printing_id=card_id)],
                    version=profile_decks.deck_cards_version({}),
                )

        first = asyncio.create_task(save())
        try:
            await asyncio.wait_for(first_save_written.wait(), timeout=30)
            second = asyncio.create_task(save())
            await _wait_for_a_blocked_connection(sessionmaker)
        finally:
            # Ends the first save even when the second never waits, so no lock outlives the test.
            release.set()
            await first
        await second
        async with sessionmaker() as session:
            deck_cards = await session.scalars(
                select(ProfileDeckCard.card_printing_id).where(
                    ProfileDeckCard.profile_deck_id == deck_id
                )
            )
            return card_id, list(deck_cards)

    card_id, deck_cards = integration_loop.run_until_complete(race())

    assert deck_cards == [card_id]


@pytest.mark.usefixtures("postgres_engine")
def test_a_profile_deck_save_and_a_delete_of_the_same_deck_both_finish_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The save holds the deck lock and has yet to drop a card. A delete that locked the
    # deck's cards before the deck would wait on the save while the save waits on it (#420).
    sessionmaker = db_session.get_sessionmaker()
    save_locked_the_deck, release = asyncio.Event(), asyncio.Event()
    load_card_printings = profile_decks._load_card_printings

    async def hold_the_save(*args: Any, **kwargs: Any) -> Any:
        # A save calls this after locking the deck and before writing its cards.
        save_locked_the_deck.set()
        await release.wait()
        return await load_card_printings(*args, **kwargs)

    monkeypatch.setattr(profile_decks, "_load_card_printings", hold_the_save)

    async def race() -> tuple[list[Any], int | None]:
        user_id, deck_id, dropped_copy_id = uuid4(), uuid4(), uuid4()
        dropped_card_id, new_card_id = await _seed_vault_floor_printings(sessionmaker, 2)
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=user_id,
                    email=f"save-delete-{user_id}@example.test",
                    username=f"sdel_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
            await session.flush()
            session.add(
                ProfileDeck(
                    id=deck_id, user_id=user_id, name="Save Delete", minimum_legal_card_count=40
                )
            )
            await session.flush()
            session.add(
                ProfileDeckCard(
                    id=dropped_copy_id, profile_deck_id=deck_id, card_printing_id=dropped_card_id
                )
            )

        async def save() -> Any:
            # Drops the deck's card and adds another.
            async with sessionmaker() as session:
                return await profile_decks.save_profile_deck_cards(
                    cast(profile_decks.ProfileDeckDbSession, session),
                    user_id=user_id,
                    deck_id=deck_id,
                    cards=[ProfileDeckSaveCard(selected_card_id=None, card_printing_id=new_card_id)],
                    version=profile_decks.deck_cards_version({dropped_copy_id: dropped_card_id}),
                )

        async def delete() -> None:
            async with sessionmaker() as session:
                await profile_decks.delete_profile_deck(
                    cast(profile_decks.ProfileDeckDbSession, session),
                    user_id=user_id,
                    deck_id=deck_id,
                )

        saving = asyncio.create_task(save())
        try:
            await asyncio.wait_for(save_locked_the_deck.wait(), timeout=30)
            deleting = asyncio.create_task(delete())
            await _wait_for_a_blocked_connection(sessionmaker)
        finally:
            # Ends the save even when the delete never waits, so no lock outlives the test.
            release.set()
            await asyncio.wait([saving])
        outcomes = await asyncio.gather(saving, deleting, return_exceptions=True)
        async with sessionmaker() as session:
            decks_left = await session.scalar(
                select(func.count()).select_from(ProfileDeck).where(ProfileDeck.id == deck_id)
            )
        return list(outcomes), decks_left

    outcomes, decks_left = integration_loop.run_until_complete(race())

    assert [type(outcome).__name__ for outcome in outcomes] == ["ProfileDeckResult", "NoneType"]
    assert decks_left == 0


async def _seed_sandbox_week(sessionmaker: Any) -> SimpleNamespace:
    """A season in its first regular-season week with one open match between two players."""
    now = datetime.now(UTC)
    today = season_shared._business_today(now)
    commissioner_id, one_id, two_id = uuid4(), uuid4(), uuid4()
    participant_ids = {one_id: uuid4(), two_id: uuid4()}
    season_id, schedule_id, round_id, match_id = uuid4(), uuid4(), uuid4(), uuid4()
    async with sessionmaker.begin() as session:
        for user_id in (commissioner_id, one_id, two_id):
            session.add(
                User(
                    id=user_id,
                    email=f"integration-{user_id}@example.test",
                    username=f"integration_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
        await session.flush()
        session.add(
            Season(
                id=season_id,
                name=f"Integration Season {season_id.hex[:12]}",
                status=SeasonStatus.ACTIVE,
                created_by_user_id=commissioner_id,
                season_start_date=today,
                season_end_date=today + timedelta(days=48),
                playoff_start_date=today + timedelta(days=56),
                playoff_end_date=today + timedelta(days=70),
                participant_limit=8,
                include_commissioner_as_member=False,
            )
        )
        await session.flush()
        session.add(
            SeasonParticipant(
                season_id=season_id,
                user_id=commissioner_id,
                role=SeasonParticipantRole.COMMISSIONER,
                status=SeasonParticipantStatus.ACTIVE,
                joined_at=now,
            )
        )
        for user_id, participant_id in participant_ids.items():
            session.add(
                SeasonParticipant(
                    id=participant_id,
                    season_id=season_id,
                    user_id=user_id,
                    role=SeasonParticipantRole.MEMBER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=now,
                )
            )
        session.add(
            SeasonSchedule(
                id=schedule_id,
                season_id=season_id,
                kind=SeasonScheduleKind.REGULAR_SEASON,
                status=SeasonScheduleStatus.PUBLISHED,
                version=1,
            )
        )
        await session.flush()
        session.add(
            SeasonScheduleRound(
                id=round_id,
                schedule_id=schedule_id,
                round_number=1,
                label="Week 1",
                round_start_date=today,
            )
        )
        await session.flush()
        session.add(
            SeasonMatch(
                id=match_id,
                season_id=season_id,
                schedule_id=schedule_id,
                round_id=round_id,
                status=SeasonMatchStatus.SCHEDULED,
                is_bye=False,
                player_one_participant_id=participant_ids[one_id],
                player_two_participant_id=participant_ids[two_id],
                player_one_user_id=one_id,
                player_two_user_id=two_id,
            )
        )
    return SimpleNamespace(
        now=now,
        commissioner_id=commissioner_id,
        season_id=season_id,
        round_id=round_id,
        match_id=match_id,
        one_id=one_id,
        two_id=two_id,
    )


async def _agree_for_now(sessionmaker: Any, match_id: UUID, now: datetime) -> None:
    """Agrees the match for now, so a player can enter its result (#583)."""
    await _set_agreed(sessionmaker, match_id, on=season_shared._business_today(now), at=now)


async def _stored_match(sessionmaker: Any, match_id: UUID) -> SimpleNamespace:
    async with sessionmaker() as session:
        result = (
            await session.execute(
                select(SeasonMatchResult).where(SeasonMatchResult.match_id == match_id)
            )
        ).scalar_one()
        submissions = (
            (
                await session.execute(
                    select(SeasonResultSubmission).where(
                        SeasonResultSubmission.match_id == match_id
                    )
                )
            )
            .scalars()
            .all()
        )
        disputes = (
            (
                await session.execute(
                    select(AuditLog).where(
                        AuditLog.action == "dispute.create", AuditLog.resource_id == match_id
                    )
                )
            )
            .scalars()
            .all()
        )
    return SimpleNamespace(
        result=result,
        submissions={submission.user_id: submission for submission in submissions},
        disputes=disputes,
    )


def _score_of(row: Any) -> tuple[Any, ...]:
    return (row.winner_user_id, row.player_one_game_wins, row.player_two_game_wins)


@pytest.mark.usefixtures("postgres_engine")
def test_sandbox_week_report_matches_a_manual_report_that_lands_after_its_read_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Rows use unique ids and the schema is dropped at module teardown, so there is no cleanup.
    sessionmaker = db_session.get_sessionmaker()
    seed = 196

    async def overlap() -> tuple[SimpleNamespace, Any, result_services.MatchResultScore]:
        world = await _seed_sandbox_week(sessionmaker)
        await _agree_for_now(sessionmaker, world.match_id, world.now)
        planned = sandbox_week_results._random_score(
            world.one_id, world.two_id, random.Random(seed)
        )
        # Player two reports the opposite of the score the helper's seed picks.
        manual = result_services.MatchResultScore(
            winner_user_id=world.two_id if planned.winner_user_id == world.one_id else world.one_id,
            player_one_game_wins=planned.player_two_game_wins,
            player_two_game_wins=planned.player_one_game_wins,
        )
        async with sessionmaker() as manual_session:
            # Holds the season row lock every result write takes, so the helper reads the
            # week first and then waits; the manual report commits while it waits.
            await manual_session.execute(
                select(Season).where(Season.id == world.season_id).with_for_update()
            )
            async with sessionmaker() as sandbox_session:
                report = asyncio.create_task(
                    sandbox_week_results.report_week_results(
                        sandbox_session, season_id=world.season_id, random_seed=seed, now=world.now
                    )
                )
                await _wait_for_a_blocked_connection(sessionmaker)
                await result_services.submit_match_result(
                    manual_session,
                    season_id=world.season_id,
                    match_id=world.match_id,
                    actor_user_id=world.two_id,
                    actor_global_roles=(),
                    score=manual,
                    now=world.now,
                )
                outcome = await report
        return world, outcome, manual

    world, outcome, manual = integration_loop.run_until_complete(overlap())
    stored = integration_loop.run_until_complete(_stored_match(sessionmaker, world.match_id))

    assert stored.disputes == []
    assert stored.result.status is SeasonMatchResultStatus.CONFIRMED
    assert _score_of(stored.result) == _score_of(manual)
    assert _score_of(stored.submissions[world.one_id]) == _score_of(manual)
    assert outcome.confirmed_match_ids == (world.match_id,)
    assert outcome.submissions == ((world.match_id, world.one_id),)


@pytest.mark.usefixtures("postgres_engine")
def test_sandbox_week_report_keeps_a_committed_side_and_a_retry_completes_the_match_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def report(world: SimpleNamespace, **kwargs: Any) -> Any:
        async with sessionmaker() as session:
            return await sandbox_week_results.report_week_results(
                session, season_id=world.season_id, now=world.now, **kwargs
            )

    world = integration_loop.run_until_complete(_seed_sandbox_week(sessionmaker))
    one_deck = _season_deck(season_id=world.season_id, user_id=world.one_id)

    async def add_one_deck() -> None:
        async with sessionmaker.begin() as session:
            session.add(one_deck)

    integration_loop.run_until_complete(add_one_deck())
    # Player two's deck does not exist, so their side fails after player one's side committed.
    failed = integration_loop.run_until_complete(
        report(
            world,
            season_deck_ids={world.one_id: one_deck.id, world.two_id: uuid4()},
            random_seed=196,
        )
    )
    after_failure = integration_loop.run_until_complete(_stored_match(sessionmaker, world.match_id))

    assert failed.confirmed_match_ids == ()
    assert failed.failed_matches == ((world.match_id, world.two_id, "season_deck_not_found"),)
    assert failed.submissions == ((world.match_id, world.one_id),)
    assert after_failure.result.status is SeasonMatchResultStatus.PENDING
    assert list(after_failure.submissions) == [world.one_id]

    retried = integration_loop.run_until_complete(report(world, random_seed=7))
    stored = integration_loop.run_until_complete(_stored_match(sessionmaker, world.match_id))

    first_side = after_failure.submissions[world.one_id]
    assert retried.confirmed_match_ids == (world.match_id,)
    assert retried.submissions == ((world.match_id, world.two_id),)
    assert stored.result.status is SeasonMatchResultStatus.CONFIRMED
    assert stored.submissions[world.one_id].id == first_side.id
    assert _score_of(stored.submissions[world.two_id]) == _score_of(first_side)
    assert _score_of(stored.result) == _score_of(first_side)
    assert stored.disputes == []


@pytest.mark.usefixtures("postgres_engine")
def test_completing_a_sandbox_week_plays_short_pools_without_a_deck_and_moves_the_clock_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    world = integration_loop.run_until_complete(_seed_sandbox_week(sessionmaker))
    three_id, removed_id, extra_match_id = uuid4(), uuid4(), uuid4()
    card_set = ScryfallSet(
        id=uuid4(),
        scryfall_id=uuid4(),
        code=f"w{uuid4().hex[:8]}",
        name="Sandbox Week Set",
        set_type="expansion",
        is_allowed_for_beta=True,
    )

    async def add_cards_and_a_removed_players_match() -> None:
        async with sessionmaker.begin() as session:
            season = await session.get(Season, world.season_id)
            assert season is not None
            schedule_id = (
                await session.execute(
                    select(SeasonMatch.schedule_id).where(SeasonMatch.id == world.match_id)
                )
            ).scalar_one()
            round_id = (
                await session.execute(
                    select(SeasonMatch.round_id).where(SeasonMatch.id == world.match_id)
                )
            ).scalar_one()
            session.add(card_set)
            for user_id in (three_id, removed_id):
                session.add(
                    User(
                        id=user_id,
                        email=f"integration-{user_id}@example.test",
                        username=f"integration_{user_id.hex[:20]}",
                        password_hash="integration-only",
                        status=UserStatus.ACTIVE,
                    )
                )
            await session.flush()
            season.selected_set_id = card_set.id
            # Twelve names at three copies each cannot fill a 40-card deck: not_enough_cards.
            season.max_copies_per_card = 3
            session.add_all(
                CardPrinting(
                    id=uuid4(),
                    scryfall_id=uuid4(),
                    set_id=card_set.id,
                    name=f"Week Card {number}",
                    search_name=f"week card {number}",
                    collector_number=str(number),
                    type_line="Creature",
                    finishes=["nonfoil"],
                    color_identity=[],
                    is_allowed_for_beta=True,
                )
                for number in range(12)
            )
            participants = {
                user_id: SeasonParticipant(
                    id=uuid4(),
                    season_id=world.season_id,
                    user_id=user_id,
                    role=SeasonParticipantRole.MEMBER,
                    status=participant_status,
                    joined_at=world.now,
                )
                for user_id, participant_status in (
                    (three_id, SeasonParticipantStatus.ACTIVE),
                    (removed_id, SeasonParticipantStatus.REMOVED),
                )
            }
            session.add_all(participants.values())
            await session.flush()
            # The removed player has no deck step at all, so this match stays open untouched.
            session.add(
                SeasonMatch(
                    id=extra_match_id,
                    season_id=world.season_id,
                    schedule_id=schedule_id,
                    round_id=round_id,
                    status=SeasonMatchStatus.SCHEDULED,
                    is_bye=False,
                    player_one_participant_id=participants[three_id].id,
                    player_two_participant_id=participants[removed_id].id,
                    player_one_user_id=three_id,
                    player_two_user_id=removed_id,
                )
            )

    integration_loop.run_until_complete(add_cards_and_a_removed_players_match())

    async def complete() -> Any:
        async with sessionmaker() as session:
            return await sandbox_complete_week.complete_week(
                session,
                season_id=world.season_id,
                actor_user_id=world.commissioner_id,
                include_current_user=False,
                request_id="req-complete-week-postgres",
                now=world.now,
            )

    try:
        outcome = integration_loop.run_until_complete(complete())

        async def stored() -> tuple[Any, list[str], list[Any]]:
            async with sessionmaker() as session:
                offset = await sandbox_services.read_clock_offset(session)
                actions = (
                    (
                        await session.execute(
                            select(AuditLog.action).where(
                                AuditLog.request_id == "req-complete-week-postgres"
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                extra_rows = [
                    *(
                        await session.execute(
                            select(SeasonMatchResult).where(
                                SeasonMatchResult.match_id == extra_match_id
                            )
                        )
                    ).scalars(),
                    *(
                        await session.execute(
                            select(SeasonResultSubmission).where(
                                SeasonResultSubmission.match_id == extra_match_id
                            )
                        )
                    ).scalars(),
                ]
            return offset, list(actions), extra_rows

        offset, actions, extra_rows = integration_loop.run_until_complete(stored())
        match = integration_loop.run_until_complete(_stored_match(sessionmaker, world.match_id))
    finally:
        integration_loop.run_until_complete(_reset_sandbox_clock(sessionmaker))

    today = season_shared._business_today(world.now)
    assert outcome.week_completed == 1
    assert outcome.clock_advanced is True
    assert outcome.sandbox_date == today + timedelta(days=7)
    assert sandbox_services.describe_clock(offset).business_today == today + timedelta(days=7)
    # One completion row and one clock move; each step's own rows carry the request id too.
    assert actions.count("sandbox.week_completed") == actions.count("admin.sandbox_clock_set") == 1
    assert "card_pool.weekly_intake" in actions
    assert {
        player.user_id: (player.cards_added, player.deck_card_count, player.matches_reported)
        for player in outcome.players
    } == {world.one_id: (84, None, 1), world.two_id: (84, None, 1), three_id: (84, None, 0)}
    assert {player.errors for player in outcome.players} == {("not_enough_cards",)}
    assert outcome.open_matches == (
        sandbox_complete_week.OpenMatch(match_id=extra_match_id, reason="no_sandbox_deck"),
    )
    # Too few cards for a deck: both sides went in without one, and the match confirmed.
    assert match.result.status is SeasonMatchResultStatus.CONFIRMED
    assert {side.season_deck_id for side in match.submissions.values()} == {None}
    assert set(match.submissions) == {world.one_id, world.two_id}
    # No side, not even the active player's, went in for the removed player's match.
    assert extra_rows == []


async def _reset_sandbox_clock(sessionmaker: Any) -> None:
    async with sessionmaker() as session:
        await sandbox_services.set_clock_offset(session, actor_user_id=None, request_id=None)


@pytest.mark.usefixtures("postgres_engine")
def test_overlapping_weekly_intakes_for_one_player_cannot_share_one_allowance_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def overlap() -> tuple[int, list[Any], int]:
        world = await _seed_sandbox_week(sessionmaker)
        card_set = ScryfallSet(
            id=uuid4(),
            scryfall_id=uuid4(),
            code=f"v{uuid4().hex[:8]}",
            name="Vault Intake Race Set",
            set_type="expansion",
            is_allowed_for_beta=True,
        )
        printings = [
            CardPrinting(
                id=uuid4(),
                scryfall_id=uuid4(),
                set_id=card_set.id,
                name=f"Race Card {number}",
                search_name=f"race card {number}",
                collector_number=str(number),
                type_line="Creature",
                finishes=["nonfoil"],
                color_identity=[],
                is_allowed_for_beta=True,
            )
            for number in range(2)
        ]
        # Empty pool rows, so each intake updates an existing row the blocker can hold.
        entries = [
            SeasonCardPoolEntry(
                id=uuid4(),
                season_id=world.season_id,
                user_id=world.one_id,
                card_printing_id=printing.id,
                finish=CardFinish.NONFOIL,
                quantity=0,
                created_at=world.now,
                updated_at=world.now,
            )
            for printing in printings
        ]
        async with sessionmaker.begin() as session:
            session.add(card_set)
            await session.flush()
            season = await session.get(Season, world.season_id)
            assert season is not None
            season.selected_set_id = card_set.id
            session.add_all(printings)
            await session.flush()
            session.add_all(entries)
        async with sessionmaker() as session:
            allowance = await vault_services.get_weekly_intake_allowance(
                session, season_id=world.season_id, actor_user_id=world.one_id, week_number=1
            )
        budget = min(allowance.remaining_cards, allowance.season_remaining_cards)
        # Each intake fits the budget alone; the two together do not.
        quantity = budget // 2 + 1

        async def intake(printing: CardPrinting) -> Any:
            async with sessionmaker() as session:
                return await vault_services.record_weekly_intake(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.one_id,
                    week_number=1,
                    card_printing_id=printing.id,
                    finish=CardFinish.NONFOIL,
                    quantity_delta=quantity,
                    now=world.now,
                )

        async with sessionmaker() as blocker:
            # Holding both pool rows stops each intake at its write, after its allowance check,
            # so without a common lock both checks see the same remaining budget.
            await blocker.execute(
                select(SeasonCardPoolEntry)
                .where(SeasonCardPoolEntry.id.in_([entry.id for entry in entries]))
                .with_for_update()
            )
            first = asyncio.create_task(intake(printings[0]))
            await _wait_for_a_blocked_connection(sessionmaker)
            second = asyncio.create_task(intake(printings[1]))
            await _wait_for_a_blocked_connection(sessionmaker, count=2)
            await blocker.rollback()
            outcomes = list(await asyncio.gather(first, second, return_exceptions=True))
        async with sessionmaker() as session:
            total = await session.scalar(
                select(func.sum(SeasonCardPoolEntry.quantity)).where(
                    SeasonCardPoolEntry.season_id == world.season_id,
                    SeasonCardPoolEntry.user_id == world.one_id,
                )
            )
        return budget, outcomes, int(total or 0)

    budget, outcomes, total = integration_loop.run_until_complete(overlap())

    assert total <= budget
    assert isinstance(outcomes[0], vault_services.WeeklyIntakeResult)
    assert isinstance(outcomes[1], vault_services.CardPoolServiceError)


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize("save_during", [None, "breakdown", "viewer"])
def test_card_pool_breakdown_counts_each_pool_as_of_a_week_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    save_during: str | None,
) -> None:
    # The Season page Card Pool table's week and packs (#499) on PostgreSQL.
    sessionmaker = db_session.get_sessionmaker()

    async def breakdown() -> tuple[int, dict[int | None, Any], dict[int | None, int]]:
        world = await _seed_sandbox_week(sessionmaker)
        card_set = ScryfallSet(
            id=uuid4(),
            scryfall_id=uuid4(),
            code=f"b{uuid4().hex[:8]}",
            name="Card Pool Week Set",
            set_type="expansion",
            is_allowed_for_beta=True,
        )
        rare, common = (
            CardPrinting(
                id=uuid4(),
                scryfall_id=uuid4(),
                set_id=card_set.id,
                name=f"Week Card {rarity}",
                search_name=f"week card {rarity}",
                collector_number=str(number),
                rarity=rarity,
                type_line="Creature",
                finishes=["nonfoil"],
                color_identity=[],
                is_allowed_for_beta=True,
            )
            for number, rarity in enumerate(("rare", "Common"))
        )

        def intake(week_number: int, card: CardPrinting, delta: int) -> Any:
            return SeasonCardPoolWeeklyIntakeEntry(
                season_id=world.season_id,
                user_id=world.one_id,
                week_number=week_number,
                card_printing_id=card.id,
                finish=CardFinish.NONFOIL,
                quantity_delta=delta,
                entry_type="player_add",
                created_by_user_id=world.one_id,
            )

        async with sessionmaker.begin() as session:
            session.add(card_set)
            await session.flush()
            season = await session.get(Season, world.season_id)
            assert season is not None
            season.selected_set_id = card_set.id
            initial_pack_count = season.initial_pack_count
            assert season.season_start_date is not None
            round_one = await session.get(SeasonScheduleRound, world.round_id)
            assert round_one is not None
            # Round 2 starts a week in (#655).
            session.add(
                SeasonScheduleRound(
                    schedule_id=round_one.schedule_id,
                    round_number=2,
                    label="Week 2",
                    round_start_date=season.season_start_date + timedelta(days=7),
                )
            )
            session.add_all([rare, common])
            await session.flush()
            # Pre-Week 1 and Week 2 add rares; Week 1 adds a common that Week 2 takes out again.
            rare_entry = _pool_entry(world.season_id, world.one_id, rare.id, CardFinish.NONFOIL, 3)
            session.add_all(
                [
                    rare_entry,
                    intake(1, rare, 2),
                    intake(2, common, 1),
                    intake(3, rare, 1),
                    intake(3, common, -1),
                ]
            )
        rows: dict[int | None, Any] = {}
        pool_counts: dict[int | None, int] = {}
        # 11 days in, round 2 is the current week: Week 1 is before it, so it is as of Week 1,
        # though the calendar's Weekly Add week is still Week 1's (#527, #655).
        now = world.now + timedelta(days=11)
        async with sessionmaker() as session:
            execute = session.execute
            saved = False

            async def save_after_inventory_read(statement: Any, *args: Any, **kwargs: Any) -> Any:
                nonlocal saved
                result = await execute(statement, *args, **kwargs)
                # Commit a Week 2 add after the first inventory SELECT has taken its snapshot.
                tables = ("season_card_pool_entries", "season_card_pool_weekly_intake_entries")
                if reader == save_during and not saved and any(t in str(statement) for t in tables):
                    async with sessionmaker.begin() as writer:
                        entry = await writer.get(SeasonCardPoolEntry, rare_entry.id)
                        assert entry is not None
                        entry.quantity += 1
                        writer.add(intake(3, rare, 1))
                    saved = True
                return result

            monkeypatch.setattr(session, "execute", save_after_inventory_read)
            for week in (1, None):
                reader = "breakdown"
                for row in await vault_services.list_card_pool_breakdown(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.one_id,
                    week=week,
                    now=now,
                ):
                    if row.user_id == world.one_id:
                        rows[week] = row
                reader = "viewer"
                pool = await vault_services.list_card_pool(
                    session,
                    season_id=world.season_id,
                    owner_user_id=world.one_id,
                    actor_user_id=world.two_id,
                    limit=100,
                    offset=0,
                    week=week,
                    now=now,
                )
                pool_counts[week] = sum(
                    item.entry.quantity for item in pool.results if not item.included_basic_land
                )
                if week == 1:
                    assert saved == (save_during is not None)
        return initial_pack_count, rows, pool_counts

    initial_pack_count, rows, pool_counts = integration_loop.run_until_complete(breakdown())

    assert [(rows[1].common, rows[1].rare, rows[1].total)] == [(1, 2, 3)]
    today = 4 if save_during is not None else 3
    assert (rows[None].common, rows[None].rare, rows[None].total) == (0, today, today)
    # The pool pop-up at each week counts the table's Total (#655).
    assert pool_counts == {1: rows[1].total, None: rows[None].total}
    # No final result yet: only the initial packs.
    assert {rows[1].packs_earned, rows[None].packs_earned} == {initial_pack_count}


@pytest.mark.usefixtures("postgres_engine")
def test_a_sandbox_season_plays_from_publish_to_archive_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Issue #199: one whole season through the real services, moved along by the sandbox clock.
    sessionmaker = db_session.get_sessionmaker()
    commissioner_id = uuid4()
    member_ids = [uuid4() for _ in range(7)]
    players = {commissioner_id, *member_ids}  # the commissioner plays too, by default
    season_cap = 15 * 14  # the default 15 season packs of 14 cards
    one_day = timedelta(days=1)

    async def jump(target: date) -> None:
        async with sessionmaker() as session:
            offset = await sandbox_services.set_clock_offset(
                session, target_date=target, actor_user_id=commissioner_id, request_id=None
            )
        # What the sandbox middleware does for each request: later calls run on the new time.
        clock_offset.set(offset)

    async def complete_week(season_id: UUID) -> sandbox_complete_week.CompleteWeekOutcome:
        async with sessionmaker() as session:
            outcome = await sandbox_complete_week.complete_week(
                session,
                season_id=season_id,
                actor_user_id=commissioner_id,
                include_current_user=True,
                request_id="req-full-season-postgres",
            )
        clock_offset.set(await sandbox_services.load_clock_offset())
        return outcome

    async def phase(season_id: UUID) -> str:
        async with sessionmaker() as session:
            season = await session.get(Season, season_id)
        assert season is not None
        return season_shared._lifecycle_state(season, now=utc_now()).phase

    async def week_rows(
        season_id: UUID, match_ids: list[UUID]
    ) -> tuple[dict[UUID, SeasonMatchResult], dict[tuple[UUID, UUID], int], dict[UUID, int]]:
        async with sessionmaker() as session:
            results = {
                result.match_id: result
                for result in (
                    await session.execute(
                        select(SeasonMatchResult).where(SeasonMatchResult.match_id.in_(match_ids))
                    )
                ).scalars()
            }
            snapshot_cards = {
                (match_id, user_id): count
                for match_id, user_id, count in await session.execute(
                    select(
                        SeasonResultSubmission.match_id,
                        SeasonResultSubmission.user_id,
                        func.count(SeasonResultSubmissionDeckCard.id),
                    )
                    .outerjoin(
                        SeasonResultSubmissionDeckCard,
                        SeasonResultSubmissionDeckCard.submission_id == SeasonResultSubmission.id,
                    )
                    .where(SeasonResultSubmission.match_id.in_(match_ids))
                    .group_by(SeasonResultSubmission.match_id, SeasonResultSubmission.user_id)
                )
            }
            pool = {
                user_id: int(total)
                for user_id, total in await session.execute(
                    select(SeasonCardPoolEntry.user_id, func.sum(SeasonCardPoolEntry.quantity))
                    .where(SeasonCardPoolEntry.season_id == season_id)
                    .group_by(SeasonCardPoolEntry.user_id)
                )
            }
        return results, snapshot_cards, pool

    async def play_season() -> None:
        card_set = ScryfallSet(
            id=uuid4(),
            scryfall_id=uuid4(),
            code=f"f{uuid4().hex[:8]}",
            name="Full Season Set",
            set_type="expansion",
            is_allowed_for_beta=True,
        )
        async with sessionmaker.begin() as session:
            session.add(card_set)
            for user_id in players:
                session.add(
                    User(
                        id=user_id,
                        email=f"integration-{user_id}@example.test",
                        username=f"integration_{user_id.hex[:20]}",
                        password_hash="integration-only",
                        status=UserStatus.ACTIVE,
                    )
                )
            await session.flush()
            session.add_all(
                CardPrinting(
                    id=uuid4(),
                    scryfall_id=uuid4(),
                    set_id=card_set.id,
                    name=f"Season Card {number}",
                    search_name=f"season card {number}",
                    collector_number=str(number),
                    type_line="Creature",
                    finishes=["nonfoil"],
                    color_identity=[],
                    is_allowed_for_beta=True,
                )
                for number in range(120)
            )

        # 1. The commissioner creates and publishes an 8-player season with the default packs.
        async with sessionmaker() as session:
            defaults = await season_services.get_create_season_defaults(session)
        start = defaults.season_start_date  # the first Saturday no other season holds
        season_end = start + timedelta(weeks=7) - one_day
        playoff_start = start + timedelta(weeks=8)
        playoff_end = season_services.derive_playoff_end_date(
            playoff_start_date=playoff_start, player_count=8
        )
        async with sessionmaker() as session:
            created = await season_services.create_season(
                session,
                actor_user_id=commissioner_id,
                name=f"Integration Full Season {uuid4().hex[:12]}",
                selected_set_id=card_set.id,
                secondary_selected_set_id=None,
                season_start_date=start,
                season_end_date=season_end,
                playoff_start_date=playoff_start,
                playoff_end_date=playoff_end,
                playoff_slots=4,
                participant_limit=8,
                deck_minimum_size=40,
                initial_pack_count=6,
                season_pack_count=15,
                secondary_season_pack_count=0,
                max_copies_per_card=None,
                week_start_day=WeekDay.SATURDAY,
                business_timezone=season_shared.BUSINESS_TIMEZONE,
            )
        season_id = created.detail.season.id
        async with sessionmaker() as session:
            await season_services.publish_season(
                session, season_id=season_id, actor_user_id=commissioner_id, actor_is_admin=False
            )

        # 2. Seven members accept their invites.
        for member_id in member_ids:
            async with sessionmaker() as session:
                sent = await season_services.send_season_invite(
                    session,
                    season_id=season_id,
                    actor_user_id=commissioner_id,
                    actor_is_admin=False,
                    invitee_user_id=member_id,
                    invite_base_url="https://psl.example.test",
                )
            async with sessionmaker() as session:
                await season_services.accept_current_user_season_invite(
                    session, actor_user_id=member_id, invite_id=sent.invite.id
                )

        # 3. The regular-season schedule: a round robin, one round a week.
        async with sessionmaker() as session:
            await schedule_services.generate_draft_schedule(
                session,
                season_id=season_id,
                actor_user_id=commissioner_id,
                actor_global_roles=(),
                replace_existing=False,
            )
        async with sessionmaker() as session:
            schedule = await schedule_services.publish_schedule(
                session, season_id=season_id, actor_user_id=commissioner_id, actor_global_roles=()
            )
        weeks: dict[int, list[SeasonMatch]] = {}
        for item in schedule.matches:
            weeks.setdefault(item.round.round_number, []).append(item.match)
        assert {week: len(matches) for week, matches in weeks.items()} == dict.fromkeys(
            range(1, 8), 4
        )

        # 4. "Complete this week" seven times, everyone included.
        await jump(start)
        allowance = dict.fromkeys(players, 6 * 14)  # week 1 gets the 6 default initial packs
        pool = dict.fromkeys(players, 0)
        for week, matches in sorted(weeks.items()):
            outcome = await complete_week(season_id)
            results, snapshot_cards, stored_pool = await week_rows(
                season_id, [match.id for match in matches]
            )
            added = {
                user_id: min(allowance[user_id], season_cap - pool[user_id]) for user_id in players
            }
            pool = {user_id: pool[user_id] + added[user_id] for user_id in players}

            assert (outcome.phase, outcome.week_completed, outcome.open_matches) == (
                "regular_season",
                week,
                (),
            )
            assert outcome.sandbox_date == (
                start + timedelta(weeks=week) if week < 7 else season_end + one_day
            )
            assert {
                player.user_id: (
                    player.cards_added,
                    player.deck_card_count,
                    player.matches_reported,
                    player.errors,
                )
                for player in outcome.players
            } == {user_id: (added[user_id], 40, 1, ()) for user_id in players}
            assert {match_id: result.status for match_id, result in results.items()} == {
                match.id: SeasonMatchResultStatus.CONFIRMED for match in matches
            }
            # Both sides reported with their Sandbox Deck, snapshotted one row per card.
            assert snapshot_cards == {
                (match.id, user_id): 40
                for match in matches
                for user_id in (match.player_one_user_id, match.player_two_user_id)
            }
            assert stored_pool == pool
            assert max(pool.values()) <= season_cap
            winners = {result.winner_user_id for result in results.values()}
            allowance = {user_id: 14 if user_id in winners else 28 for user_id in players}

        # 5. The bracket, generated and published before the playoffs start.
        assert await phase(season_id) == "pre_playoffs"
        async with sessionmaker() as session:
            # #189: this failed on PostgreSQL while the rows went in out of foreign-key order.
            generated = await playoff_services.generate_playoff_bracket(
                session, season_id=season_id, actor_user_id=commissioner_id, actor_global_roles=()
            )
        async with sessionmaker() as session:
            await playoff_services.publish_playoff_bracket(
                session, season_id=season_id, actor_user_id=commissioner_id, actor_global_roles=()
            )
        await jump(playoff_start)

        # 6. All eight play three playoff weeks: the quarterfinals, the semifinals, then the
        # final and the placement matches.
        for playoff_week in (1, 2, 3):
            outcome = await complete_week(season_id)
            assert (outcome.phase, outcome.open_matches, outcome.playoffs_finalized) == (
                "playoffs",
                (),
                playoff_week == 3,
            )
        async with sessionmaker() as session:
            bracket = await session.get(SeasonPlayoffBracket, generated.bracket.id)
            seeds = (
                (
                    await session.execute(
                        select(SeasonPlayoffSeed).where(
                            SeasonPlayoffSeed.bracket_id == generated.bracket.id
                        )
                    )
                )
                .scalars()
                .all()
            )
        assert bracket is not None
        assert bracket.status is SeasonPlayoffBracketStatus.FINALIZED
        assert sorted(seed.final_place or 0 for seed in seeds) == list(range(1, 9))

        # 7. Playoffs over, where the last playoff week already moved the clock; then archive.
        playoffs_over = playoff_end + one_day
        assert outcome.sandbox_date == playoffs_over
        await jump(playoffs_over)
        assert await phase(season_id) == "archive_ready"
        async with sessionmaker() as session:
            archived = await season_services.archive_season(
                session, season_id=season_id, actor_user_id=commissioner_id, actor_is_admin=False
            )
        assert archived.season.status is SeasonStatus.ARCHIVED

        # Then the clock goes back to real time, as the next request's middleware reads it.
        await _reset_sandbox_clock(sessionmaker)
        clock_offset.set(await sandbox_services.load_clock_offset())
        assert clock_offset.get() == timedelta(0)
        assert abs(utc_now() - real_utc_now()) < timedelta(seconds=5)

    try:
        integration_loop.run_until_complete(play_season())
    finally:
        integration_loop.run_until_complete(_reset_sandbox_clock(sessionmaker))


async def _seed_vault_floor_printings(sessionmaker: Any, count: int) -> list[UUID]:
    set_id = uuid4()
    printings = [
        CardPrinting(
            id=uuid4(),
            scryfall_id=uuid4(),
            set_id=set_id,
            name=f"Floor Card {number}",
            search_name=f"floor card {number}",
            collector_number=str(number),
            type_line="Creature",
            finishes=["nonfoil", "foil"],
            color_identity=[],
            is_allowed_for_beta=True,
        )
        for number in range(count)
    ]
    async with sessionmaker.begin() as session:
        # A Core insert names only these columns, so migration tests can seed older schemas too.
        await session.execute(
            insert(ScryfallSet).values(
                id=set_id,
                scryfall_id=uuid4(),
                code=f"f{uuid4().hex[:8]}",
                name="Vault Floor Set",
                set_type="expansion",
                is_allowed_for_beta=True,
            )
        )
        session.add_all(printings)
    return [printing.id for printing in printings]


def _pool_entry(
    season_id: UUID, user_id: UUID, card_id: UUID, finish: CardFinish, quantity: int
) -> SeasonCardPoolEntry:
    return SeasonCardPoolEntry(
        id=uuid4(),
        season_id=season_id,
        user_id=user_id,
        card_printing_id=card_id,
        finish=finish,
        quantity=quantity,
    )


def _vault_entry(
    user_id: UUID,
    card_id: UUID,
    personal_quantity: int,
    season_floor_quantity: int,
    finish: CardFinish = CardFinish.NONFOIL,
) -> ProfileVaultEntry:
    return ProfileVaultEntry(
        id=uuid4(),
        user_id=user_id,
        card_printing_id=card_id,
        finish=finish,
        personal_quantity=personal_quantity,
        season_floor_quantity=season_floor_quantity,
    )


# A Vault row's key in these tests: nonfoil by printing, another finish by (printing, finish).
type _VaultKey = UUID | tuple[UUID, CardFinish]


async def _vault_quantities(sessionmaker: Any, user_id: UUID) -> dict[_VaultKey, tuple[int, int]]:
    """A player's Vault rows: nonfoil by printing, another finish by (printing, finish) (#577)."""
    async with sessionmaker() as session:
        rows = await session.execute(
            select(
                ProfileVaultEntry.card_printing_id,
                ProfileVaultEntry.finish,
                ProfileVaultEntry.personal_quantity,
                ProfileVaultEntry.season_floor_quantity,
            ).where(ProfileVaultEntry.user_id == user_id)
        )
        return {
            card_id if finish is CardFinish.NONFOIL else (card_id, finish): (personal, floor)
            for card_id, finish, personal, floor in rows
        }


def _picks_version(picks: dict[UUID, int] | None = None) -> str:
    """The version of a week's saved nonfoil picks, which a save built on them sends (#809)."""
    return vault_services.weekly_submission_version(
        {(card_id, CardFinish.NONFOIL): quantity for card_id, quantity in (picks or {}).items()}
    )


async def _align_vault_with_the_running_pools(sessionmaker: Any) -> None:
    """Readies the Vault for migration 0045 either way (#577): its downgrade refuses while any row is
    foil or etched (D-146), and its upgrade while a player's stored floor for a printing isn't
    the running pools' copies (AID-499). Tests seed rows freely, so this drops foil and etched
    rows and sets each printing's floor, on one row, to its running pools' copies over every
    finish. Below 0045 there is no finish to drop."""
    running_copies = (
        "SELECT pool.user_id, pool.card_printing_id, SUM(pool.quantity) AS quantity "
        "FROM season_card_pool_entries AS pool "
        "JOIN seasons AS season ON season.id = pool.season_id "
        "WHERE season.status NOT IN ('completed', 'archived') "
        "GROUP BY pool.user_id, pool.card_printing_id HAVING SUM(pool.quantity) > 0"
    )
    async with sessionmaker.begin() as session:
        await session.execute(
            text(
                "DO $$ BEGIN "
                "IF EXISTS (SELECT 1 FROM information_schema.columns "
                "WHERE table_schema = current_schema() AND table_name = 'profile_vault_entries' "
                "AND column_name = 'finish') THEN "
                "DELETE FROM profile_vault_entries WHERE finish <> 'nonfoil'; "
                "END IF; END $$"
            )
        )
        await session.execute(
            text(
                "UPDATE profile_vault_entries AS entry "
                "SET season_floor_quantity = COALESCE(held.quantity, 0) "
                "FROM profile_vault_entries AS same "
                f"LEFT JOIN ({running_copies}) AS held "
                "ON held.user_id = same.user_id AND held.card_printing_id = same.card_printing_id "
                "WHERE same.id = entry.id "
                "AND entry.season_floor_quantity <> COALESCE(held.quantity, 0)"
            )
        )
        await session.execute(
            text(
                "INSERT INTO profile_vault_entries (id, user_id, card_printing_id, "
                "personal_quantity, season_floor_quantity, created_at, updated_at) "
                "SELECT gen_random_uuid(), held.user_id, held.card_printing_id, 0, held.quantity, "
                f"now(), now() FROM ({running_copies}) AS held "
                "WHERE NOT EXISTS (SELECT 1 FROM profile_vault_entries AS entry "
                "WHERE entry.user_id = held.user_id "
                "AND entry.card_printing_id = held.card_printing_id)"
            )
        )
        await session.execute(
            text(
                "DELETE FROM profile_vault_entries "
                "WHERE personal_quantity = 0 AND season_floor_quantity = 0"
            )
        )


@pytest.mark.usefixtures("postgres_engine")
def test_cancelling_a_season_releases_its_copies_from_player_vaults_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def cancel_then_delete() -> None:
        world = await _seed_sandbox_week(sessionmaker)
        season_only, kept_personal, two_season = await _seed_vault_floor_printings(sessionmaker, 3)
        other_season_id = uuid4()
        async with sessionmaker.begin() as session:
            session.add(
                Season(
                    id=other_season_id,
                    name=f"Integration Season {other_season_id.hex[:12]}",
                    created_by_user_id=world.commissioner_id,
                    participant_limit=8,
                )
            )
            await session.flush()
            session.add_all(
                [
                    _pool_entry(world.season_id, world.one_id, season_only, CardFinish.NONFOIL, 2),
                    _pool_entry(world.season_id, world.one_id, kept_personal, CardFinish.NONFOIL, 1),
                    _pool_entry(world.season_id, world.one_id, two_season, CardFinish.FOIL, 1),
                    _pool_entry(other_season_id, world.one_id, two_season, CardFinish.NONFOIL, 2),
                    _vault_entry(world.one_id, season_only, 0, 2),
                    _vault_entry(world.one_id, kept_personal, 3, 1),
                    # The Vault holds each season copy in its pool finish (#577).
                    _vault_entry(world.one_id, two_season, 0, 2),
                    _vault_entry(world.one_id, two_season, 0, 1, CardFinish.FOIL),
                ]
            )

        async with sessionmaker() as session:
            await season_services.cancel_upcoming_season(
                session,
                season_id=world.season_id,
                actor_user_id=world.commissioner_id,
                actor_is_admin=False,
            )

        # Committed with the cancel: the season-only card is gone, the other season keeps 2.
        assert await _vault_quantities(sessionmaker, world.one_id) == {
            kept_personal: (3, 0),
            two_season: (0, 2),
        }

        # The card that used to be locked can now be deleted from the Vault.
        version, _ = await _load_vault_tab(sessionmaker, world.one_id)
        await _save_vault_tab(
            sessionmaker,
            world.one_id,
            [profile_vault.ProfileVaultSaveItem(card_printing_id=kept_personal, personal_quantity=0)],
            version,
        )
        assert await _vault_quantities(sessionmaker, world.one_id) == {two_season: (0, 2)}

    integration_loop.run_until_complete(cancel_then_delete())


async def _seed_draft_season(sessionmaker: Any) -> SimpleNamespace:
    """A draft season with its commissioner, who also plays, and one member."""
    commissioner_id, member_id, season_id = uuid4(), uuid4(), uuid4()
    async with sessionmaker.begin() as session:
        for user_id in (commissioner_id, member_id):
            session.add(
                User(
                    id=user_id,
                    email=f"integration-{user_id}@example.test",
                    username=f"integration_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
        await session.flush()
        session.add(
            Season(
                id=season_id,
                name=f"Integration Draft {season_id.hex[:12]}",
                status=SeasonStatus.DRAFT,
                created_by_user_id=commissioner_id,
                participant_limit=8,
            )
        )
        await session.flush()
        session.add_all(
            [
                SeasonParticipant(
                    season_id=season_id,
                    user_id=commissioner_id,
                    role=SeasonParticipantRole.COMMISSIONER,
                ),
                SeasonParticipant(season_id=season_id, user_id=member_id),
            ]
        )
    return SimpleNamespace(
        commissioner_id=commissioner_id, member_id=member_id, season_id=season_id
    )


async def _delete_draft(sessionmaker: Any, draft: SimpleNamespace) -> None:
    async with sessionmaker() as session:
        await season_services.delete_draft_season(
            session,
            season_id=draft.season_id,
            actor_user_id=draft.commissioner_id,
            actor_is_admin=False,
        )


async def _draft_rows(sessionmaker: Any, season_id: UUID) -> dict[str, int]:
    """The season's own rows, and the audit rows its delete wrote."""
    filters = {
        "season": Season.id == season_id,
        "participants": SeasonParticipant.season_id == season_id,
        "decks": SeasonDeck.season_id == season_id,
        "schedules": SeasonSchedule.season_id == season_id,
        "matches": SeasonMatch.season_id == season_id,
        "rules_versions": SeasonRulesVersion.season_id == season_id,
        "delete_audits": (AuditLog.resource_id == season_id)
        & (AuditLog.action == "season.delete_draft"),
    }
    async with sessionmaker() as session:
        return {
            name: await session.scalar(select(func.count()).where(where))
            for name, where in filters.items()
        }


_SEEDED_DRAFT_ROWS = {
    "season": 1,
    "participants": 2,
    "decks": 0,
    "schedules": 0,
    "matches": 0,
    "rules_versions": 0,
    "delete_audits": 0,
}
_DELETED_DRAFT_ROWS = dict.fromkeys(_SEEDED_DRAFT_ROWS, 0) | {"delete_audits": 1}


async def _add_nothing(sessionmaker: Any, draft: SimpleNamespace) -> None:
    return None


async def _add_season_deck(sessionmaker: Any, draft: SimpleNamespace) -> None:
    async with sessionmaker.begin() as session:
        session.add(_season_deck(season_id=draft.season_id, user_id=draft.member_id))


async def _save_rules(
    sessionmaker: Any,
    season_id: UUID,
    actor_user_id: UUID,
    rules_text: str,
    *,
    rules_version: str,
    actor_is_admin: bool = False,
) -> season_services.SeasonRulesState | None:
    """`rules_version` is "" before the season's first rules, then the id the last save returned."""
    async with sessionmaker() as session:
        return await season_services.save_season_rules(
            session,
            season_id=season_id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
            rules_text=rules_text,
            rules_version=rules_version,
        )


async def _save_two_rules_versions(sessionmaker: Any, draft: SimpleNamespace) -> None:
    rules_version = ""
    for rules_text in ("# Draft rules", "# Draft rules, take two"):
        saved = await _save_rules(
            sessionmaker,
            draft.season_id,
            draft.commissioner_id,
            rules_text,
            rules_version=rules_version,
        )
        assert saved is not None
        rules_version = str(saved.id)


async def _generate_draft_schedule(sessionmaker: Any, draft: SimpleNamespace) -> None:
    async with sessionmaker() as session:
        await schedule_services.generate_draft_schedule(
            session,
            season_id=draft.season_id,
            actor_user_id=draft.commissioner_id,
            actor_global_roles=(),
            replace_existing=False,
        )


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize(
    ("add_owned_rows", "owned_rows"),
    [
        (_add_nothing, {}),
        (_add_season_deck, {"decks": 1}),
        (_generate_draft_schedule, {"schedules": 1, "matches": 1}),
        (_save_two_rules_versions, {"rules_versions": 2}),
    ],
    ids=["empty", "season_deck", "draft_schedule", "rules_versions"],
)
def test_deleting_a_draft_season_deletes_everything_it_owns_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    add_owned_rows: Any,
    owned_rows: dict[str, int],
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def add_then_delete() -> tuple[dict[str, int], dict[str, int]]:
        draft = await _seed_draft_season(sessionmaker)
        await add_owned_rows(sessionmaker, draft)
        before = await _draft_rows(sessionmaker, draft.season_id)
        await _delete_draft(sessionmaker, draft)
        return before, await _draft_rows(sessionmaker, draft.season_id)

    before, after = integration_loop.run_until_complete(add_then_delete())

    assert before == _SEEDED_DRAFT_ROWS | owned_rows
    assert after == _DELETED_DRAFT_ROWS


@pytest.mark.usefixtures("postgres_engine")
def test_deleting_a_draft_season_releases_its_pool_from_player_vaults_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def delete_with_pool() -> None:
        draft = await _seed_draft_season(sessionmaker)
        kept_personal, floor_only = await _seed_vault_floor_printings(sessionmaker, 2)
        async with sessionmaker.begin() as session:
            session.add_all(
                [
                    _pool_entry(
                        draft.season_id, draft.member_id, kept_personal, CardFinish.NONFOIL, 1
                    ),
                    _pool_entry(draft.season_id, draft.member_id, floor_only, CardFinish.FOIL, 2),
                    _vault_entry(draft.member_id, kept_personal, 3, 1),
                    # Held in its pool finish (#577).
                    _vault_entry(draft.member_id, floor_only, 0, 2, CardFinish.FOIL),
                ]
            )

        await _delete_draft(sessionmaker, draft)

        assert await _draft_rows(sessionmaker, draft.season_id) == _DELETED_DRAFT_ROWS
        # The draft's copies leave the Vault: personal copies stay, the floor-only row goes.
        assert await _vault_quantities(sessionmaker, draft.member_id) == {kept_personal: (3, 0)}

    integration_loop.run_until_complete(delete_with_pool())


@pytest.mark.usefixtures("postgres_engine")
def test_only_a_draft_season_can_be_deleted_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def delete_a_published_season() -> None:
        draft = await _seed_draft_season(sessionmaker)
        async with sessionmaker.begin() as session:
            await session.execute(
                update(Season)
                .where(Season.id == draft.season_id)
                .values(status=SeasonStatus.SCHEDULED)
            )

        with pytest.raises(season_services.SeasonValidationError) as refused:
            await _delete_draft(sessionmaker, draft)

        assert refused.value.code == "season_draft_delete_not_allowed"
        assert await _draft_rows(sessionmaker, draft.season_id) == _SEEDED_DRAFT_ROWS

    integration_loop.run_until_complete(delete_a_published_season())


_PRE_RULES_REVISION = "20261201_0034"


async def _rules_schema(engine: AsyncEngine) -> tuple[bool, bool]:
    """Whether the rules table exists, and whether notification_type has the rules value."""
    async with engine.connect() as connection:
        table = await connection.scalar(
            text("SELECT to_regclass('season_rules_versions') IS NOT NULL")
        )
        enum_value = await connection.scalar(
            text(
                "SELECT 'season_rules_updated' = ANY(enum_range(NULL::notification_type)::text[])"
            )
        )
        return bool(table), bool(enum_value)


# notification_type as code from before revision 0035 maps it: no season_rules_updated.
_PRE_RULES_NOTIFICATION_TYPE = enum.StrEnum(  # type: ignore[misc]
    "_PRE_RULES_NOTIFICATION_TYPE",
    {
        member.name: member.value
        for member in NotificationType
        if member is not NotificationType.SEASON_RULES_UPDATED
    },
)


async def _read_notification_types_as_before_rules(engine: AsyncEngine) -> list[str]:
    """Reads every notification's type the way pre-0035 code does; unknown values raise."""
    notification_type = column(
        "type",
        SqlEnum(
            _PRE_RULES_NOTIFICATION_TYPE,
            name="notification_type",
            values_callable=lambda members: [member.value for member in members],
        ),
    )
    async with engine.connect() as connection:
        result = await connection.execute(select(notification_type).select_from(table("notifications")))
        return [str(value) for value in result.scalars()]


async def _seed_read_rules_notification(sessionmaker: Any) -> UUID:
    season = await _seed_draft_season(sessionmaker)
    await _save_rules(
        sessionmaker, season.season_id, season.commissioner_id, "# Rules", rules_version=""
    )
    async with sessionmaker.begin() as session:
        notification: Notification = (
            await session.execute(
                select(Notification).where(
                    Notification.season_id == season.season_id,
                    Notification.type == NotificationType.SEASON_RULES_UPDATED,
                )
            )
        ).scalar_one()
        notification.status = NotificationStatus.READ
        notification.read_at = datetime(2026, 12, 1, 12, tzinfo=UTC)
        return notification.id


async def _notification_row(engine: AsyncEngine, notification_id: UUID) -> dict[str, Any]:
    async with engine.connect() as connection:
        row = (
            await connection.execute(
                text(
                    "SELECT type::text AS type, status::text AS status, title, body, user_id,"
                    " season_id, actor_user_id, resource_type, resource_id, metadata_json, read_at,"
                    " archived_at, created_at FROM notifications WHERE id = :id"
                ),
                {"id": notification_id},
            )
        ).mappings().one()
        return dict(row)


def test_rules_migration_downgrade_remaps_rules_notifications_to_system_and_keeps_the_type(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    notification_id = integration_loop.run_until_complete(
        _seed_read_rules_notification(sessionmaker)
    )
    before = integration_loop.run_until_complete(_notification_row(postgres_engine, notification_id))
    assert before["type"] == "season_rules_updated"
    assert before["status"] == "read"
    assert integration_loop.run_until_complete(_rules_schema(postgres_engine)) == (True, True)
    with pytest.raises(LookupError):
        integration_loop.run_until_complete(_read_notification_types_as_before_rules(postgres_engine))

    downgraded = _run_alembic("downgrade", _PRE_RULES_REVISION)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        # PostgreSQL can't drop an enum value, so only the table goes.
        assert integration_loop.run_until_complete(_rules_schema(postgres_engine)) == (
            False,
            True,
        )
        # The rules notifications become system ones, otherwise unchanged, so pre-0035 code
        # can still load every inbox.
        after = integration_loop.run_until_complete(
            _notification_row(postgres_engine, notification_id)
        )
        assert after == {**before, "type": "system"}
        assert "season_rules_updated" not in integration_loop.run_until_complete(
            _read_notification_types_as_before_rules(postgres_engine)
        )
    finally:
        restored = _run_alembic("upgrade", "head")
        assert restored.returncode == 0, restored.stderr

    assert integration_loop.run_until_complete(_rules_schema(postgres_engine)) == (True, True)


@pytest.mark.usefixtures("postgres_engine")
def test_a_rules_version_is_only_read_through_its_own_season_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def read_across_seasons() -> None:
        season_a = await _seed_draft_season(sessionmaker)
        season_b = await _seed_draft_season(sessionmaker)
        for season, rules_text in ((season_a, "# A rules"), (season_b, "# B rules")):
            await _save_rules(
                sessionmaker, season.season_id, season.commissioner_id, rules_text, rules_version=""
            )
        async with sessionmaker() as session:
            [version_b] = await season_services.list_season_rules_versions(
                session,
                season_id=season_b.season_id,
                actor_user_id=season_b.commissioner_id,
                actor_is_admin=False,
                actor_permissions=("season_settings.write",),
            )
            own = await season_services.get_season_rules_version(
                session,
                season_id=season_b.season_id,
                version_id=version_b.id,
                actor_user_id=season_b.commissioner_id,
                actor_is_admin=False,
                actor_permissions=("season_settings.write",),
            )
            assert own.rules_text == "# B rules"

            # Season A's commissioner, and an admin who may read both seasons, ask for
            # season B's version through season A.
            for actor_user_id, actor_is_admin in (
                (season_a.commissioner_id, False),
                (season_a.commissioner_id, True),
            ):
                with pytest.raises(season_services.SeasonServiceError) as raised:
                    await season_services.get_season_rules_version(
                        session,
                        season_id=season_a.season_id,
                        version_id=version_b.id,
                        actor_user_id=actor_user_id,
                        actor_is_admin=actor_is_admin,
                        actor_permissions=("season_settings.write",),
                    )
                assert raised.value.status_code == 404
                assert raised.value.code == "season_rules_version_not_found"

    integration_loop.run_until_complete(read_across_seasons())


async def _rules_notifications(sessionmaker: Any, season_id: UUID) -> list[Notification]:
    async with sessionmaker() as session:
        result = await session.execute(
            select(Notification).where(
                Notification.season_id == season_id,
                Notification.type == NotificationType.SEASON_RULES_UPDATED,
            )
        )
        return list(result.scalars())


async def _count_rows(sessionmaker: Any, where: Any) -> int:
    async with sessionmaker() as session:
        return cast(int, await session.scalar(select(func.count()).where(where)))


async def _add_player(
    sessionmaker: Any,
    season_id: UUID,
    *,
    role: SeasonParticipantRole = SeasonParticipantRole.MEMBER,
    status: SeasonParticipantStatus = SeasonParticipantStatus.ACTIVE,
    user_id: UUID | None = None,
) -> UUID:
    player_id = user_id or uuid4()
    async with sessionmaker.begin() as session:
        if user_id is None:
            session.add(
                User(
                    id=player_id,
                    email=f"integration-{player_id}@example.test",
                    username=f"integration_{player_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
            await session.flush()
        session.add(
            SeasonParticipant(season_id=season_id, user_id=player_id, role=role, status=status)
        )
    return player_id


@pytest.mark.usefixtures("postgres_engine")
def test_saving_season_rules_notifies_the_other_players_and_keeps_every_version_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def save_twice_and_repeat() -> None:
        season = await _seed_draft_season(sessionmaker)
        second_member_id = await _add_player(sessionmaker, season.season_id)
        await _add_player(
            sessionmaker, season.season_id, status=SeasonParticipantStatus.REMOVED
        )
        # A season in its regular season, whose settings are locked by date.
        async with sessionmaker.begin() as session:
            await session.execute(
                update(Season)
                .where(Season.id == season.season_id)
                .values(
                    status=SeasonStatus.ACTIVE,
                    season_start_date=date(2026, 1, 3),
                    season_end_date=date(2026, 3, 28),
                )
            )

        first = await _save_rules(
            sessionmaker,
            season.season_id,
            season.commissioner_id,
            "# Rules\n\n- One",
            rules_version="",
        )
        assert first is not None
        # The repeat adds no version, so the second edit is made from the first one too.
        repeated = await _save_rules(
            sessionmaker,
            season.season_id,
            season.commissioner_id,
            "# Rules\n\n- One",
            rules_version=str(first.id),
        )
        notified_after_first = await _rules_notifications(sessionmaker, season.season_id)
        second = await _save_rules(
            sessionmaker,
            season.season_id,
            season.commissioner_id,
            "# Rules\n\n- Two",
            rules_version=str(first.id),
        )

        assert repeated == first
        assert {notification.user_id for notification in notified_after_first} == {
            season.member_id,
            second_member_id,
        }
        for notification in notified_after_first:
            assert notification.title == "Season rules updated"
            assert notification.resource_type == "season"
            assert notification.resource_id == season.season_id
        assert len(await _rules_notifications(sessionmaker, season.season_id)) == 4
        assert (
            await _count_rows(
                sessionmaker,
                (AuditLog.season_id == season.season_id)
                & (AuditLog.action == "season.rules_update"),
            )
            == 2
        )

        async with sessionmaker() as session:
            versions = await season_services.list_season_rules_versions(
                session,
                season_id=season.season_id,
                actor_user_id=season.commissioner_id,
                actor_is_admin=False,
                actor_permissions=("season_settings.write",),
            )
            oldest = await season_services.get_season_rules_version(
                session,
                season_id=season.season_id,
                version_id=versions[-1].id,
                actor_user_id=season.commissioner_id,
                actor_is_admin=False,
                actor_permissions=("season_settings.write",),
            )
            detail = await season_services.get_season_detail(
                session, season_id=season.season_id, actor_user_id=season.member_id
            )

        assert second is not None
        assert [version.created_at for version in versions] == [
            second.updated_at,
            first.updated_at,
        ]
        assert oldest.rules_text == "# Rules\n\n- One"
        assert detail.rules == second
        assert second.updated_by_name == f"integration_{season.commissioner_id.hex[:20]}"

    integration_loop.run_until_complete(save_twice_and_repeat())


@pytest.mark.usefixtures("postgres_engine")
def test_two_rules_saves_from_one_version_at_once_keep_one_and_notify_once_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two editors opened the same rules and save at once (#969): the save that waits on the
    other's season lock is refused as stale, so one version is kept and the players get one notice.
    """
    sessionmaker = db_session.get_sessionmaker()
    pause = _pause_the_first_save(monkeypatch)

    async def race() -> None:
        draft = await _seed_draft_season(sessionmaker)

        def rules_save(rules_text: str) -> SimpleNamespace:
            async def save(session: AsyncSession) -> None:
                await season_services.save_season_rules(
                    session,
                    season_id=draft.season_id,
                    actor_user_id=draft.commissioner_id,
                    actor_is_admin=False,
                    rules_text=rules_text,
                    rules_version="",  # both opened the draft before its first rules
                )

            return SimpleNamespace(season_id=draft.season_id, save=save)

        results, waited = await _race_season_saves(
            sessionmaker, rules_save("# From one tab"), rules_save("# From another"), pause
        )

        async with sessionmaker() as session:
            stored = list(
                await session.scalars(
                    select(SeasonRulesVersion.rules_text).where(
                        SeasonRulesVersion.season_id == draft.season_id
                    )
                )
            )
        notified = await _rules_notifications(sessionmaker, draft.season_id)
        assert (
            [getattr(result, "code", result) for result in results],
            waited,
            stored,
            [notification.user_id for notification in notified],
        ) == ([None, "season_rules_stale"], True, ["# From one tab"], [draft.member_id])

    integration_loop.run_until_complete(race())


@pytest.mark.usefixtures("postgres_engine")
def test_rules_copy_sources_are_the_managed_seasons_with_rules_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def copy_sources(
        actor_user_id: UUID, *, actor_is_admin: bool = False, exclude: UUID | None = None
    ) -> list[UUID]:
        async with sessionmaker() as session:
            sources = await season_services.list_season_rules_copy_sources(
                session,
                actor_user_id=actor_user_id,
                actor_is_admin=actor_is_admin,
                actor_permissions=("season_settings.write",),
                exclude_season_id=exclude,
            )
        return [source.season_id for source in sources]

    async def list_and_copy() -> None:
        with_rules = await _seed_draft_season(sessionmaker)
        commissioner_id = with_rules.commissioner_id
        without_rules = await _seed_draft_season(sessionmaker)
        blank_rules = await _seed_draft_season(sessionmaker)
        played_in = await _seed_draft_season(sessionmaker)
        for other in (without_rules, blank_rules):
            await _add_player(
                sessionmaker,
                other.season_id,
                role=SeasonParticipantRole.COMMISSIONER,
                user_id=commissioner_id,
            )
        await _add_player(sessionmaker, played_in.season_id, user_id=commissioner_id)
        await _save_rules(
            sessionmaker, with_rules.season_id, commissioner_id, "# Copy me", rules_version=""
        )
        gone = await _save_rules(
            sessionmaker, blank_rules.season_id, commissioner_id, "# Gone", rules_version=""
        )
        assert gone is not None
        await _save_rules(
            sessionmaker, blank_rules.season_id, commissioner_id, " \n", rules_version=str(gone.id)
        )
        await _save_rules(
            sessionmaker,
            played_in.season_id,
            played_in.commissioner_id,
            "# Not theirs",
            rules_version="",
        )
        versions_before = await _count_rows(
            sessionmaker, SeasonRulesVersion.season_id == with_rules.season_id
        )

        assert await copy_sources(commissioner_id) == [with_rules.season_id]
        assert await copy_sources(commissioner_id, exclude=with_rules.season_id) == []
        admin_sources = await copy_sources(commissioner_id, actor_is_admin=True)
        assert {with_rules.season_id, played_in.season_id} <= set(admin_sources)
        assert not {without_rules.season_id, blank_rules.season_id} & set(admin_sources)

        # Copying reads the source's latest version; nothing is saved.
        async with sessionmaker() as session:
            latest = (
                await season_services.list_season_rules_versions(
                    session,
                    season_id=with_rules.season_id,
                    actor_user_id=commissioner_id,
                    actor_is_admin=False,
                    actor_permissions=("season_settings.write",),
                )
            )[0]
            copied = await season_services.get_season_rules_version(
                session,
                season_id=with_rules.season_id,
                version_id=latest.id,
                actor_user_id=commissioner_id,
                actor_is_admin=False,
                actor_permissions=("season_settings.write",),
            )
        assert copied.rules_text == "# Copy me"
        assert (
            await _count_rows(sessionmaker, SeasonRulesVersion.season_id == with_rules.season_id)
            == versions_before
        )

    integration_loop.run_until_complete(list_and_copy())


async def _blocked_connection_count(sessionmaker: Any) -> int:
    async with sessionmaker() as observer:
        blocked = await observer.scalar(
            text(
                "SELECT count(*) FROM pg_stat_activity "
                "WHERE datname = current_database() AND wait_event_type = 'Lock'"
            )
        )
        return int(blocked or 0)


@pytest.mark.usefixtures("postgres_engine")
def test_a_vault_save_during_a_season_cancel_keeps_its_personal_copies_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    read_vault_entry = vault_services._load_profile_vault_entry
    cancel_read_the_vault = asyncio.Event()
    resume_cancel = asyncio.Event()

    async def pause_after_the_vault_read(*args: Any, **kwargs: Any) -> Any:
        entry = await read_vault_entry(*args, **kwargs)
        if not cancel_read_the_vault.is_set():
            cancel_read_the_vault.set()
            await resume_cancel.wait()
        return entry

    monkeypatch.setattr(vault_services, "_load_profile_vault_entry", pause_after_the_vault_read)

    async def race() -> tuple[UUID, dict[_VaultKey, tuple[int, int]]]:
        world = await _seed_sandbox_week(sessionmaker)
        (card,) = await _seed_vault_floor_printings(sessionmaker, 1)
        async with sessionmaker.begin() as session:
            session.add_all(
                [
                    _pool_entry(world.season_id, world.one_id, card, CardFinish.NONFOIL, 1),
                    _vault_entry(world.one_id, card, 0, 1),
                ]
            )

        async def cancel() -> None:
            async with sessionmaker() as session:
                await season_services.cancel_upcoming_season(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.commissioner_id,
                    actor_is_admin=False,
                )

        async def save_three_personal_copies() -> None:
            async with sessionmaker() as session:
                await profile_vault.save_profile_vault(
                    cast(profile_vault.ProfileVaultDbSession, session),
                    user_id=world.one_id,
                    items=[profile_vault.ProfileVaultSaveItem(card_printing_id=card, personal_quantity=3)],
                    # The save reads the Vault once the cancel commits: the empty Vault it leaves.
                    vault_version=profile_vault.profile_vault_version([]),
                )

        cancelling = asyncio.create_task(cancel())
        await asyncio.wait_for(cancel_read_the_vault.wait(), timeout=30)
        saving = asyncio.create_task(save_three_personal_copies())
        # Without row locks the save commits at once; with them it waits for the cancel.
        for _ in range(200):
            if saving.done() or await _blocked_connection_count(sessionmaker) > 0:
                break
            await asyncio.sleep(0.05)
        else:
            pytest.fail("The save neither finished nor waited on the cancel's row lock.")
        resume_cancel.set()
        await asyncio.gather(cancelling, saving)
        return card, await _vault_quantities(sessionmaker, world.one_id)

    card, vault = integration_loop.run_until_complete(race())

    assert vault == {card: (3, 0)}


@pytest.mark.usefixtures("postgres_engine")
def test_a_vault_save_and_a_season_cancel_over_two_cards_both_finish_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    read_vault_entry = vault_services._load_profile_vault_entry
    first_card_read: list[UUID] = []
    cancel_read_the_vault = asyncio.Event()
    resume_cancel = asyncio.Event()

    async def pause_after_the_first_vault_read(*args: Any, **kwargs: Any) -> Any:
        entry = await read_vault_entry(*args, **kwargs)
        if not cancel_read_the_vault.is_set():
            first_card_read.append(kwargs["card_printing_id"])
            cancel_read_the_vault.set()
            await resume_cancel.wait()
        return entry

    monkeypatch.setattr(
        vault_services, "_load_profile_vault_entry", pause_after_the_first_vault_read
    )

    async def race() -> tuple[UUID, UUID, dict[_VaultKey, tuple[int, int]]]:
        world = await _seed_sandbox_week(sessionmaker)
        cards = await _seed_vault_floor_printings(sessionmaker, 2)
        async with sessionmaker.begin() as session:
            for card in cards:
                session.add(_pool_entry(world.season_id, world.one_id, card, CardFinish.NONFOIL, 1))
                session.add(_vault_entry(world.one_id, card, 1, 1))

        async def cancel() -> None:
            async with sessionmaker() as session:
                await season_services.cancel_upcoming_season(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.commissioner_id,
                    actor_is_admin=False,
                )

        cancelling = asyncio.create_task(cancel())
        await asyncio.wait_for(cancel_read_the_vault.wait(), timeout=30)
        (held,) = first_card_read
        (earlier,) = [card for card in cards if card != held]
        # The card the cancel visited first now sorts last by name, so a save that took its
        # locks in card-name order would lock the other card and then wait on this one.
        async with sessionmaker.begin() as session:
            await session.execute(
                update(CardPrinting).where(CardPrinting.id == held).values(search_name="zz held")
            )

        async def save_the_earlier_card() -> None:
            async with sessionmaker() as session:
                await profile_vault.save_profile_vault(
                    cast(profile_vault.ProfileVaultDbSession, session),
                    user_id=world.one_id,
                    items=[
                        profile_vault.ProfileVaultSaveItem(card_printing_id=earlier, personal_quantity=3),
                        profile_vault.ProfileVaultSaveItem(card_printing_id=held, personal_quantity=1),
                    ],
                    # The save reads the Vault once the cancel commits: 1 own copy of each card.
                    vault_version=profile_vault.profile_vault_version(
                        [_vault_entry(world.one_id, card, 1, 0) for card in cards]
                    ),
                )

        saving = asyncio.create_task(save_the_earlier_card())
        await _wait_for_a_blocked_connection(sessionmaker)
        resume_cancel.set()
        await asyncio.gather(cancelling, saving)
        return held, earlier, await _vault_quantities(sessionmaker, world.one_id)

    held, earlier, vault = integration_loop.run_until_complete(race())

    assert vault == {earlier: (3, 0), held: (1, 0)}


async def _cancel_the_sandbox_season(sessionmaker: Any, world: SimpleNamespace) -> None:
    async with sessionmaker() as session:
        await season_services.cancel_upcoming_season(
            session,
            season_id=world.season_id,
            actor_user_id=world.commissioner_id,
            actor_is_admin=False,
        )


async def _raise_the_reduced_card_to_three(sessionmaker: Any, world: SimpleNamespace) -> None:
    # Raising: its 1 copy left is an open Weekly Add pick, which a lowering edit can't take (#537).
    async with sessionmaker() as session:
        await vault_services.update_card_pool_entry(
            session,
            season_id=world.season_id,
            actor_user_id=world.commissioner_id,
            owner_user_id=world.one_id,
            card_printing_id=world.reduced,
            finish=CardFinish.NONFOIL,
            quantity=3,
            expected_quantity=1,
        )


async def _season_pool_and_picks(
    sessionmaker: Any, world: SimpleNamespace
) -> tuple[bool, dict[UUID, int], dict[UUID, int]]:
    """Whether the season is still there, with the player's pool and net Weekly Add picks."""
    async with sessionmaker() as session:
        season = await session.get(Season, world.season_id)
        pool = await session.execute(
            select(SeasonCardPoolEntry.card_printing_id, SeasonCardPoolEntry.quantity).where(
                SeasonCardPoolEntry.season_id == world.season_id,
                SeasonCardPoolEntry.user_id == world.one_id,
            )
        )
        picks = await session.execute(
            select(
                SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
                func.sum(SeasonCardPoolWeeklyIntakeEntry.quantity_delta),
            )
            .where(
                SeasonCardPoolWeeklyIntakeEntry.season_id == world.season_id,
                SeasonCardPoolWeeklyIntakeEntry.user_id == world.one_id,
            )
            .group_by(SeasonCardPoolWeeklyIntakeEntry.card_printing_id)
        )
        return season is not None, dict(pool.tuples().all()), dict(picks.tuples().all())


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize(
    ("other_writer", "picked_before", "vault_after"),
    [
        # A Weekly Add is play (#910): the cancel waits for the submission, then is refused.
        (
            _cancel_the_sandbox_season,
            2,
            lambda world: {world.reduced: (0, 1), world.added: (1, 1)},
        ),
        # The season's first Weekly Add: the cancel that waited for it sees it too.
        (
            _cancel_the_sandbox_season,
            0,
            lambda world: {world.reduced: (0, 1), world.added: (1, 1)},
        ),
        # The edit raises the reduced card; the added card keeps its personal and season copy.
        (
            _raise_the_reduced_card_to_three,
            2,
            lambda world: {world.reduced: (0, 3), world.added: (1, 1)},
        ),
    ],
    ids=["season-cancel", "season-cancel-against-the-first-weekly-add", "direct-pool-edit"],
)
def test_a_two_card_weekly_submission_and_another_season_writer_both_finish_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    other_writer: Any,
    picked_before: int,
    vault_after: Any,
) -> None:
    # Review R4 on #277: the submission's Vault prelock against a cancel that holds the
    # Season and the pool rows, then waits for the Vault rows.
    sessionmaker = db_session.get_sessionmaker()
    lock_vault_entries = profile_vault._lock_profile_vault_entries
    submission_locked_the_vault = asyncio.Event()
    resume_submission = asyncio.Event()

    async def pause_after_the_first_vault_prelock(*args: Any, **kwargs: Any) -> None:
        await lock_vault_entries(*args, **kwargs)
        if not submission_locked_the_vault.is_set():
            submission_locked_the_vault.set()
            await resume_submission.wait()

    def week_one(**quantities: int) -> list[dict[str, object]]:
        cards = {"reduced": world.reduced, "added": world.added}
        return [
            {"card_printing_id": cards[name], "finish": CardFinish.NONFOIL, "quantity": quantity}
            for name, quantity in quantities.items()
        ]

    async def submit(items: list[dict[str, object]], version: str) -> Any:
        async with sessionmaker() as session:
            return await vault_services.upsert_weekly_submission(
                session,
                season_id=world.season_id,
                actor_user_id=world.one_id,
                week_number=1,
                items=items,
                version=version,
                now=world.now,
            )

    async def race() -> tuple[object, dict[_VaultKey, tuple[int, int]]]:
        # Week 1 already added 2 of the reduced card, or nothing yet; the player owns 1 of the
        # added card.
        async with sessionmaker.begin() as session:
            set_id = await session.scalar(
                select(CardPrinting.set_id).where(CardPrinting.id == world.reduced)
            )
            await session.execute(
                update(Season).where(Season.id == world.season_id).values(selected_set_id=set_id)
            )
            session.add(_vault_entry(world.one_id, world.added, 1, 0))
        if picked_before:
            await submit(week_one(reduced=picked_before), _picks_version())
        assert await _vault_quantities(sessionmaker, world.one_id) == {
            **({world.reduced: (0, picked_before)} if picked_before else {}),
            world.added: (1, 0),
        }

        monkeypatch.setattr(
            vault_services, "_lock_profile_vault_entries", pause_after_the_first_vault_prelock
        )
        # Reduce the first card to 1 and add the second; a negative delta goes first.
        submitting = asyncio.create_task(
            submit(
                week_one(reduced=1, added=1),
                _picks_version({world.reduced: picked_before} if picked_before else None),
            )
        )
        await asyncio.wait_for(submission_locked_the_vault.wait(), timeout=30)
        writing = asyncio.create_task(other_writer(sessionmaker, world))
        await _wait_for_a_blocked_connection(sessionmaker)
        resume_submission.set()
        outcomes: list[object] = [
            *await asyncio.gather(submitting, writing, return_exceptions=True)
        ]
        submitted, written = outcomes
        if isinstance(submitted, BaseException):
            raise submitted
        return written, await _vault_quantities(sessionmaker, world.one_id)

    world = integration_loop.run_until_complete(_seed_sandbox_week(sessionmaker))
    world.reduced, world.added = integration_loop.run_until_complete(
        _seed_vault_floor_printings(sessionmaker, 2)
    )
    written, vault = integration_loop.run_until_complete(race())

    # The submission ran first and the other writer after it, with no deadlock.
    assert vault == vault_after(world)
    if other_writer is _cancel_the_sandbox_season:
        # Only the cancel is refused, and the season keeps its pool and Weekly Add.
        assert isinstance(written, season_shared.SeasonValidationError)
        assert written.code == "season_cancel_not_allowed"
        assert integration_loop.run_until_complete(_season_pool_and_picks(sessionmaker, world)) == (
            True,
            {world.reduced: 1, world.added: 1},
            {world.reduced: 1, world.added: 1},
        )
    elif isinstance(written, BaseException):
        raise written


_VAULT_FLOOR_REPAIR_REVISION = "20261128_0031"


def test_vault_floor_repair_migration_fixes_stale_floors_and_leaves_correct_ones_alone(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    repair = _alembic_scripts().get_revision(_VAULT_FLOOR_REPAIR_REVISION)
    assert repair is not None
    before_repair = repair.down_revision
    assert isinstance(before_repair, str)
    untouched_at = datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)
    player_id, other_player_id, season_id = uuid4(), uuid4(), uuid4()

    async def seed() -> list[UUID]:
        cards = await _seed_vault_floor_printings(sessionmaker, 4)
        stale_season_only, stale_with_personal, stale_partial, correct = cards
        async with sessionmaker.begin() as session:
            await _insert_players(session, player_id, other_player_id)
            await _insert_season(session, season_id, player_id)
            session.add_all(
                [
                    # Cards with no pool rows left: a cancelled season used to hold them.
                    _vault_entry(player_id, stale_season_only, 0, 2),
                    _vault_entry(player_id, stale_with_personal, 3, 1),
                    # Pool total 2 (both finishes), stored floor 5.
                    _pool_entry(season_id, player_id, stale_partial, CardFinish.NONFOIL, 1),
                    _pool_entry(season_id, player_id, stale_partial, CardFinish.FOIL, 1),
                    _vault_entry(player_id, stale_partial, 0, 5),
                    # Already right; another player's pool rows for it must not count.
                    _pool_entry(season_id, player_id, correct, CardFinish.NONFOIL, 2),
                    _pool_entry(season_id, other_player_id, correct, CardFinish.NONFOIL, 4),
                ]
            )
            for user_id, personal, floor in ((player_id, 1, 2), (other_player_id, 0, 4)):
                entry = _vault_entry(user_id, correct, personal, floor)
                entry.updated_at = untouched_at
                session.add(entry)
        return cards

    async def correct_entry_updated_at() -> set[datetime]:
        async with sessionmaker() as session:
            return set(
                await session.scalars(
                    select(ProfileVaultEntry.updated_at).where(
                        ProfileVaultEntry.card_printing_id == correct
                    )
                )
            )

    downgraded = _downgrade_from_head(before_repair)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        integration_loop.run_until_complete(_set_price_columns(sessionmaker, add=True))
        stale_season_only, stale_with_personal, stale_partial, correct = (
            integration_loop.run_until_complete(seed())
        )
    finally:
        integration_loop.run_until_complete(_set_price_columns(sessionmaker, add=False))
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr

    # Migration 0045 then holds each season copy in its pool finish (#577).
    expected = {
        stale_with_personal: (3, 0),
        stale_partial: (0, 1),
        (stale_partial, CardFinish.FOIL): (0, 1),
        correct: (1, 2),
    }
    assert integration_loop.run_until_complete(_vault_quantities(sessionmaker, player_id)) == expected
    assert integration_loop.run_until_complete(_vault_quantities(sessionmaker, other_player_id)) == {
        correct: (0, 4)
    }
    assert integration_loop.run_until_complete(correct_entry_updated_at()) == {untouched_at}

    # Running the repair again changes nothing: it sets the floor per printing, and 0045 splits it
    # by finish again. The foil rows go first, as 0045's downgrade refuses them (#577).
    integration_loop.run_until_complete(_align_vault_with_the_running_pools(sessionmaker))
    assert _downgrade_from_head(before_repair).returncode == 0
    rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr
    assert integration_loop.run_until_complete(_vault_quantities(sessionmaker, player_id)) == expected


async def _seed_season_end_vault(sessionmaker: Any) -> SimpleNamespace:
    """A two-player season past its playoffs whose cards are locked in both players' Vaults.

    Player one owns 1 copy of `season_only` and holds 3 more from the season (2 nonfoil, 1
    foil), and holds 1 `shared` from the season next to 2 from a running season. Player two
    holds 2 `season_only` from the season. The Vault holds each in its pool finish (#577).
    """
    today = season_shared._business_today(datetime.now(UTC))
    # Its playoffs ended 10 days ago, so it can be archived.
    commissioner_id, (one_id, two_id), season_id = await _insert_ranked_season(
        sessionmaker, player_count=2, today=today - timedelta(days=40)
    )
    season_only, shared = await _seed_vault_floor_printings(sessionmaker, 2)
    running_season_id = uuid4()
    async with sessionmaker.begin() as session:
        set_id = await session.scalar(
            select(CardPrinting.set_id).where(CardPrinting.id == season_only)
        )
        await session.execute(
            update(Season).where(Season.id == season_id).values(selected_set_id=set_id)
        )
        session.add(
            Season(
                id=running_season_id,
                name=f"Integration Season {running_season_id.hex[:12]}",
                status=SeasonStatus.SCHEDULED,
                created_by_user_id=one_id,
                participant_limit=8,
            )
        )
        await session.flush()
        session.add_all(
            [
                _pool_entry(season_id, one_id, season_only, CardFinish.NONFOIL, 2),
                _pool_entry(season_id, one_id, season_only, CardFinish.FOIL, 1),
                _pool_entry(season_id, one_id, shared, CardFinish.NONFOIL, 1),
                _pool_entry(running_season_id, one_id, shared, CardFinish.NONFOIL, 2),
                _pool_entry(season_id, two_id, season_only, CardFinish.NONFOIL, 2),
                _vault_entry(one_id, season_only, 1, 2),
                _vault_entry(one_id, season_only, 0, 1, CardFinish.FOIL),
                _vault_entry(one_id, shared, 0, 3),
                _vault_entry(two_id, season_only, 0, 2),
            ]
        )
    return SimpleNamespace(
        commissioner_id=commissioner_id,
        season_id=season_id,
        running_season_id=running_season_id,
        one_id=one_id,
        two_id=two_id,
        season_only=season_only,
        shared=shared,
    )


async def _finalize_two_player_playoffs(sessionmaker: Any, world: SimpleNamespace) -> None:
    generated = await _generate_and_publish_playoffs(
        sessionmaker, season_id=world.season_id, commissioner_id=world.commissioner_id
    )
    async with sessionmaker() as session:
        final = (
            await session.execute(
                select(SeasonMatch).where(SeasonMatch.schedule_id == generated.schedule.id)
            )
        ).scalar_one()
    assert final.player_one_user_id is not None
    async with sessionmaker() as session:
        await result_services.resolve_match_result(
            session,
            season_id=world.season_id,
            match_id=final.id,
            actor_user_id=world.commissioner_id,
            actor_global_roles=(),
            score=result_services.MatchResultScore(
                winner_user_id=final.player_one_user_id,
                player_one_game_wins=2,
                player_two_game_wins=0,
            ),
        )
    async with sessionmaker() as session:
        await playoff_services.finalize_playoff_bracket(
            session,
            season_id=world.season_id,
            actor_user_id=world.commissioner_id,
            actor_global_roles=(),
        )


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize(
    "finalize_first", [True, False], ids=["playoffs-finalized", "archived-without-finalizing"]
)
def test_a_season_end_makes_its_cards_the_players_own_once_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    finalize_first: bool,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def end_the_season() -> None:
        world = await _seed_season_end_vault(sessionmaker)
        # The same totals, each copy in its finish, and only the running season's 2 `shared`
        # copies stay locked.
        player_one_after = {
            world.season_only: (3, 0),
            (world.season_only, CardFinish.FOIL): (1, 0),
            world.shared: (1, 2),
        }
        player_two_after = {world.season_only: (2, 0)}
        if finalize_first:
            await _finalize_two_player_playoffs(sessionmaker, world)
            assert await _vault_quantities(sessionmaker, world.one_id) == player_one_after
            assert await _vault_quantities(sessionmaker, world.two_id) == player_two_after

        # Archiving moves the cards only when finalizing the playoffs has not already.
        async with sessionmaker() as session:
            await season_services.archive_season(
                session,
                season_id=world.season_id,
                actor_user_id=world.commissioner_id,
                actor_is_admin=False,
            )
        assert await _vault_quantities(sessionmaker, world.one_id) == player_one_after
        assert await _vault_quantities(sessionmaker, world.two_id) == player_two_after
        # The season keeps its own pool rows for its history.
        async with sessionmaker() as session:
            season_pool_total = await session.scalar(
                select(func.sum(SeasonCardPoolEntry.quantity)).where(
                    SeasonCardPoolEntry.season_id == world.season_id
                )
            )
        assert season_pool_total == 6

        # The moved copies are the player's own now, so the main Vault can delete them.
        version, _ = await _load_vault_tab(sessionmaker, world.one_id)
        await _save_vault_tab(sessionmaker, world.one_id, [], version)
        assert await _vault_quantities(sessionmaker, world.one_id) == {world.shared: (0, 2)}

    integration_loop.run_until_complete(end_the_season())


@pytest.mark.usefixtures("postgres_engine")
def test_a_running_seasons_copies_stay_locked_under_main_vault_edits_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def edit_around_the_season_copies() -> None:
        world = await _seed_sandbox_week(sessionmaker)
        (card,) = await _seed_vault_floor_printings(sessionmaker, 1)
        async with sessionmaker.begin() as session:
            set_id = await session.scalar(
                select(CardPrinting.set_id).where(CardPrinting.id == card)
            )
            await session.execute(
                update(Season).where(Season.id == world.season_id).values(selected_set_id=set_id)
            )
            session.add_all(
                [
                    _pool_entry(world.season_id, world.one_id, card, CardFinish.NONFOIL, 2),
                    _vault_entry(world.one_id, card, 0, 2),
                ]
            )

        async def save_own_copies(quantity: int) -> dict[_VaultKey, tuple[int, int]]:
            version, _ = await _load_vault_tab(sessionmaker, world.one_id)
            await _save_vault_tab(
                sessionmaker,
                world.one_id,
                [profile_vault.ProfileVaultSaveItem(card_printing_id=card, personal_quantity=quantity)],
                version,
            )
            return await _vault_quantities(sessionmaker, world.one_id)

        # Adding 3 shows 5, with the season's 2 locked.
        assert await save_own_copies(3) == {card: (3, 2)}
        # Removing never goes below the season's 2.
        assert await save_own_copies(0) == {card: (0, 2)}
        assert await save_own_copies(3) == {card: (3, 2)}
        # When the season pool removes its 2, the Vault shows the player's 3.
        async with sessionmaker() as session:
            await vault_services.update_card_pool_entry(
                session,
                season_id=world.season_id,
                actor_user_id=world.commissioner_id,
                owner_user_id=world.one_id,
                card_printing_id=card,
                finish=CardFinish.NONFOIL,
                quantity=0,
                expected_quantity=2,
            )
        assert await _vault_quantities(sessionmaker, world.one_id) == {card: (3, 0)}

    integration_loop.run_until_complete(edit_around_the_season_copies())


async def _vault_season_holds(
    sessionmaker: Any, user_id: UUID
) -> dict[_VaultKey, list[tuple[UUID, str, int]]]:
    """Each Vault card's holds, keyed like `_vault_quantities`: nonfoil by card id, other
    finishes by (card id, finish) (#577)."""
    async with sessionmaker() as session:
        vault = await profile_vault.get_profile_vault(
            cast(profile_vault.ProfileVaultDbSession, session), user_id=user_id
        )
        return {
            item.card.id
            if item.entry.finish is CardFinish.NONFOIL
            else (item.card.id, item.entry.finish): [
                (hold.season_id, hold.season_name, hold.quantity) for hold in item.season_holds
            ]
            for item in vault.items
        }


async def _load_vault_tab(
    sessionmaker: Any, user_id: UUID
) -> tuple[str, list[profile_vault.ProfileVaultSaveItem]]:
    """A Vault tab's loaded version, and the save it sends to delete every card it shows."""
    async with sessionmaker() as session:
        vault = await profile_vault.get_profile_vault(
            cast(profile_vault.ProfileVaultDbSession, session), user_id=user_id
        )
        return vault.version, [
            profile_vault.ProfileVaultSaveItem(
                card_printing_id=item.card.id, finish=item.entry.finish, personal_quantity=0
            )
            for item in vault.items
        ]


async def _save_vault_tab(
    sessionmaker: Any,
    user_id: UUID,
    items: list[profile_vault.ProfileVaultSaveItem],
    vault_version: str,
) -> None:
    async with sessionmaker() as session:
        await profile_vault.save_profile_vault(
            cast(profile_vault.ProfileVaultDbSession, session),
            user_id=user_id,
            items=items,
            vault_version=vault_version,
        )


@pytest.mark.usefixtures("postgres_engine")
def test_the_vault_lists_each_cards_holds_by_running_season_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def list_holds_around_a_season_end() -> None:
        world = await _seed_season_end_vault(sessionmaker)
        ending, running = world.season_id, world.running_season_id
        async with sessionmaker() as session:
            seasons = await session.execute(
                select(Season.id, Season.name).where(Season.id.in_([ending, running]))
            )
            names = {season_id: name for season_id, name in seasons}

        # Each finish lists its own copies (#577), and a card two seasons hold lists both.
        assert await _vault_season_holds(sessionmaker, world.one_id) == {
            world.season_only: [(ending, names[ending], 2)],
            (world.season_only, CardFinish.FOIL): [(ending, names[ending], 1)],
            world.shared: sorted(
                [(ending, names[ending], 1), (running, names[running], 2)],
                key=lambda hold: hold[1],
            ),
        }

        async with sessionmaker() as session:
            await season_services.archive_season(
                session,
                season_id=ending,
                actor_user_id=world.commissioner_id,
                actor_is_admin=False,
            )
        # An ended season holds nothing; only the running season's copies stay listed.
        assert await _vault_season_holds(sessionmaker, world.one_id) == {
            world.season_only: [],
            (world.season_only, CardFinish.FOIL): [],
            world.shared: [(running, names[running], 2)],
        }

    integration_loop.run_until_complete(list_holds_around_a_season_end())


@pytest.mark.usefixtures("postgres_engine")
def test_a_vault_tab_loaded_before_a_season_end_cannot_save_over_its_moved_copies_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def save_from_a_stale_tab() -> None:
        world = await _seed_season_end_vault(sessionmaker)
        tab_version, tab_delete = await _load_vault_tab(sessionmaker, world.one_id)
        # After the tab loaded, the season added a card the tab has never seen.
        (late_card,) = await _seed_vault_floor_printings(sessionmaker, 1)
        async with sessionmaker.begin() as session:
            session.add_all(
                [
                    _pool_entry(world.season_id, world.one_id, late_card, CardFinish.NONFOIL, 2),
                    _vault_entry(world.one_id, late_card, 0, 2),
                ]
            )
        async with sessionmaker() as session:
            await season_services.archive_season(
                session,
                season_id=world.season_id,
                actor_user_id=world.commissioner_id,
                actor_is_admin=False,
            )
        moved = {
            world.season_only: (3, 0),
            (world.season_only, CardFinish.FOIL): (1, 0),
            world.shared: (1, 2),
            late_card: (2, 0),
        }
        assert await _vault_quantities(sessionmaker, world.one_id) == moved

        # The tab's full-replacement delete would drop the unseen card's 2 moved copies.
        with pytest.raises(profile_vault.ProfileVaultServiceError) as refused:
            await _save_vault_tab(sessionmaker, world.one_id, tab_delete, tab_version)
        assert (refused.value.status_code, refused.value.code) == (409, "profile_vault_stale")
        assert await _vault_quantities(sessionmaker, world.one_id) == moved

        # After a reload the same delete goes through and keeps the running season's 2.
        fresh_version, fresh_delete = await _load_vault_tab(sessionmaker, world.one_id)
        await _save_vault_tab(sessionmaker, world.one_id, fresh_delete, fresh_version)
        assert await _vault_quantities(sessionmaker, world.one_id) == {world.shared: (0, 2)}

    integration_loop.run_until_complete(save_from_a_stale_tab())


@pytest.mark.usefixtures("postgres_engine")
def test_a_vault_tab_loaded_before_another_tabs_save_cannot_overwrite_it_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()

    async def save_from_two_tabs() -> None:
        world = await _seed_season_end_vault(sessionmaker)
        tab_a_version, tab_a_delete = await _load_vault_tab(sessionmaker, world.one_id)
        tab_b_version, _ = await _load_vault_tab(sessionmaker, world.one_id)

        await _save_vault_tab(sessionmaker, world.one_id, tab_a_delete, tab_a_version)
        after_tab_a = {
            world.season_only: (0, 2),
            (world.season_only, CardFinish.FOIL): (0, 1),
            world.shared: (0, 3),
        }
        assert await _vault_quantities(sessionmaker, world.one_id) == after_tab_a

        # Tab B still shows 1 own season_only and adds 1, which would undo tab A's delete.
        tab_b_save = [
            profile_vault.ProfileVaultSaveItem(card_printing_id=world.season_only, personal_quantity=2),
            profile_vault.ProfileVaultSaveItem(card_printing_id=world.shared, personal_quantity=0),
        ]
        with pytest.raises(profile_vault.ProfileVaultServiceError) as refused:
            await _save_vault_tab(sessionmaker, world.one_id, tab_b_save, tab_b_version)
        assert (refused.value.status_code, refused.value.code) == (409, "profile_vault_stale")
        assert await _vault_quantities(sessionmaker, world.one_id) == after_tab_a

    integration_loop.run_until_complete(save_from_two_tabs())


@pytest.mark.usefixtures("postgres_engine")
def test_an_intake_in_another_season_during_a_season_end_keeps_the_vault_floor_right_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Review R5 on #277: an intake's floor sum taken before it waits for the Vault row would
    # still count the ending season's copies the season end has just made personal.
    sessionmaker = db_session.get_sessionmaker()
    lock_vault_entries = profile_vault._lock_profile_vault_entries
    season_end_locked_the_vault = asyncio.Event()
    resume_season_end = asyncio.Event()

    async def pause_after_the_first_vault_prelock(*args: Any, **kwargs: Any) -> None:
        await lock_vault_entries(*args, **kwargs)
        if not season_end_locked_the_vault.is_set():
            season_end_locked_the_vault.set()
            await resume_season_end.wait()

    async def race() -> SimpleNamespace:
        world = await _seed_season_end_vault(sessionmaker)
        ending, running = world.season_id, world.running_season_id
        # One Vault row both seasons hold: 3 from the ending season, 2 from the running one.
        (card,) = await _seed_vault_floor_printings(sessionmaker, 1)
        async with sessionmaker.begin() as session:
            set_id = await session.scalar(select(CardPrinting.set_id).where(CardPrinting.id == card))
            await session.execute(
                update(Season).where(Season.id == running).values(selected_set_id=set_id)
            )
            session.add(
                SeasonParticipant(
                    season_id=running,
                    user_id=world.one_id,
                    role=SeasonParticipantRole.MEMBER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=datetime.now(UTC),
                )
            )
            session.add_all(
                [
                    _pool_entry(ending, world.one_id, card, CardFinish.NONFOIL, 3),
                    _pool_entry(running, world.one_id, card, CardFinish.NONFOIL, 2),
                    _vault_entry(world.one_id, card, 0, 5),
                    SeasonCardPoolWeeklyIntakeEntry(
                        season_id=ending,
                        user_id=world.one_id,
                        week_number=1,
                        card_printing_id=card,
                        finish=CardFinish.NONFOIL,
                        quantity_delta=3,
                        entry_type="player_add",
                        created_by_user_id=world.one_id,
                    ),
                ]
            )

        async def end_the_season() -> None:
            async with sessionmaker() as session:
                await season_services.archive_season(
                    session,
                    season_id=ending,
                    actor_user_id=world.commissioner_id,
                    actor_is_admin=False,
                )

        async def add_one_in_the_running_season() -> None:
            async with sessionmaker() as session:
                await vault_services.record_commissioner_weekly_adjustment(
                    session,
                    season_id=running,
                    actor_user_id=world.commissioner_id,
                    actor_global_roles=(GlobalRole.ADMIN,),
                    owner_user_id=world.one_id,
                    week_number=1,
                    card_printing_id=card,
                    finish=CardFinish.NONFOIL,
                    quantity_delta=1,
                )

        monkeypatch.setattr(
            vault_services, "_lock_profile_vault_entries", pause_after_the_first_vault_prelock
        )
        # The season end holds the Vault row, its ended status flushed but not committed.
        ending_the_season = asyncio.create_task(end_the_season())
        await asyncio.wait_for(season_end_locked_the_vault.wait(), timeout=30)
        # The intake flushes its pool row, then waits for the Vault row.
        adding = asyncio.create_task(add_one_in_the_running_season())
        await _wait_for_a_blocked_connection(sessionmaker)
        resume_season_end.set()
        await ending_the_season
        await adding

        async with sessionmaker() as session:
            ending_pool = await session.scalar(
                select(func.sum(SeasonCardPoolEntry.quantity)).where(
                    SeasonCardPoolEntry.season_id == ending,
                    SeasonCardPoolEntry.card_printing_id == card,
                )
            )
            ending_intake_rows = await session.scalar(
                select(func.count())
                .select_from(SeasonCardPoolWeeklyIntakeEntry)
                .where(
                    SeasonCardPoolWeeklyIntakeEntry.season_id == ending,
                    SeasonCardPoolWeeklyIntakeEntry.card_printing_id == card,
                )
            )
        vault = await _vault_quantities(sessionmaker, world.one_id)
        return SimpleNamespace(
            card_vault=vault[card], ending_pool=ending_pool, ending_intake_rows=ending_intake_rows
        )

    outcome = integration_loop.run_until_complete(race())

    # The ended season's 3 are personal once; the floor is only the running season's 2 + 1.
    assert outcome.card_vault == (3, 3)
    # The ended season keeps its pool and intake rows for its history.
    assert (outcome.ending_pool, outcome.ending_intake_rows) == (3, 1)


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize("first", ["personal-save", "weekly-add"])
@pytest.mark.parametrize("own_copies", [0, 1], ids=["no-vault-row", "vault-row"])
def test_a_personal_save_and_a_weekly_add_at_once_stay_within_the_vault_limit_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    own_copies: int,
    first: str,
) -> None:
    # Each fits on its own; together they are one copy over the limit (#817). The later one waits
    # for the first one's Vault row, then must count the copies that one committed.
    sessionmaker = db_session.get_sessionmaker()
    first_wrote, release = asyncio.Event(), asyncio.Event()

    def pause_the_first(write: Any) -> Any:
        async def write_then_pause(*args: Any, **kwargs: Any) -> Any:
            result = await write(*args, **kwargs)
            if not first_wrote.is_set():
                first_wrote.set()
                await release.wait()
            return result

        return write_then_pause

    # Both run after their writer has locked or added the Vault row, and before it commits.
    monkeypatch.setattr(
        vault_services,
        "_sync_profile_vault_floor",
        pause_the_first(vault_services._sync_profile_vault_floor),
    )
    monkeypatch.setattr(
        profile_vault,
        "_flush_profile_vault_entries",
        pause_the_first(profile_vault._flush_profile_vault_entries),
    )

    async def race() -> SimpleNamespace:
        world = await _seed_sandbox_week(sessionmaker)
        (card,) = await _seed_vault_floor_printings(sessionmaker, 1)
        async with sessionmaker.begin() as session:
            set_id = await session.scalar(select(CardPrinting.set_id).where(CardPrinting.id == card))
            await session.execute(
                update(Season).where(Season.id == world.season_id).values(selected_set_id=set_id)
            )
            if own_copies:
                session.add(_vault_entry(world.one_id, card, own_copies, 0))
        tab_version, _ = await _load_vault_tab(sessionmaker, world.one_id)

        async def save_up_to_the_limit() -> None:
            await _save_vault_tab(
                sessionmaker,
                world.one_id,
                [
                    profile_vault.ProfileVaultSaveItem(
                        card_printing_id=card,
                        personal_quantity=profile_vault.MAX_PROFILE_VAULT_QUANTITY,
                    )
                ],
                tab_version,
            )

        async def add_one_in_the_season() -> None:
            async with sessionmaker() as session:
                await vault_services.upsert_weekly_submission(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.one_id,
                    week_number=1,
                    items=[{"card_printing_id": card, "finish": CardFinish.NONFOIL, "quantity": 1}],
                    version=_picks_version(),
                    now=world.now,
                )

        writes = [save_up_to_the_limit, add_one_in_the_season]
        if first == "weekly-add":
            writes.reverse()
        winner = asyncio.create_task(writes[0]())
        try:
            await asyncio.wait_for(first_wrote.wait(), timeout=30)
            loser = asyncio.create_task(writes[1]())
            await _wait_for_a_blocked_connection(sessionmaker)
        finally:
            # Ends the first write even when the second never waits, so no lock outlives the test.
            release.set()
            await winner
        with pytest.raises(
            (vault_services.CardPoolServiceError, profile_vault.ProfileVaultServiceError)
        ) as refused:
            await loser
        async with sessionmaker() as session:
            pool = await session.scalar(
                select(func.coalesce(func.sum(SeasonCardPoolEntry.quantity), 0)).where(
                    SeasonCardPoolEntry.season_id == world.season_id
                )
            )
        vault = await _vault_quantities(sessionmaker, world.one_id)
        return SimpleNamespace(refused=refused.value, pool=pool, card_vault=vault[card])

    outcome = integration_loop.run_until_complete(race())

    refusal = (outcome.refused.status_code, outcome.refused.code)
    if first == "personal-save":
        assert refusal == (422, "import_vault_quantity_exceeded")
        assert (outcome.card_vault, outcome.pool) == ((100_000, 0), 0)
    else:
        # The Vault changed after the save's page loaded it.
        assert refusal == (409, "profile_vault_stale")
        assert (outcome.card_vault, outcome.pool) == ((own_copies, 1), 1)


_VAULT_SEASON_END_REPAIR_REVISION = "20261129_0032"


def test_vault_season_end_repair_migration_moves_ended_seasons_cards_once(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    repair = _alembic_scripts().get_revision(_VAULT_SEASON_END_REPAIR_REVISION)
    assert repair is not None
    before_repair = repair.down_revision
    assert isinstance(before_repair, str)
    untouched_at = datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)
    player_id, other_player_id = uuid4(), uuid4()
    completed_id, archived_id, running_id = uuid4(), uuid4(), uuid4()

    async def seed() -> list[UUID]:
        cards = await _seed_vault_floor_printings(sessionmaker, 6)
        cancelled, cancelled_with_personal, completed, archived_and_running, no_entry, correct = (
            cards
        )
        async with sessionmaker.begin() as session:
            await _insert_players(session, player_id, other_player_id)
            for season_id, status in (
                (completed_id, SeasonStatus.COMPLETED),
                (archived_id, SeasonStatus.ARCHIVED),
                (running_id, SeasonStatus.ACTIVE),
            ):
                await _insert_season(session, season_id, player_id, status)
            session.add_all(
                [
                    # A cancelled season used to hold these; its pool rows are gone.
                    _vault_entry(player_id, cancelled, 0, 2),
                    _vault_entry(player_id, cancelled_with_personal, 3, 1),
                    # A completed season's 2 (both finishes) become the player's own.
                    _pool_entry(completed_id, player_id, completed, CardFinish.NONFOIL, 1),
                    _pool_entry(completed_id, player_id, completed, CardFinish.FOIL, 1),
                    _vault_entry(player_id, completed, 1, 2),
                    # The archived 1 moves, the running 2 stay locked, 2 stale copies drop.
                    _pool_entry(
                        archived_id, player_id, archived_and_running, CardFinish.NONFOIL, 1
                    ),
                    _pool_entry(running_id, player_id, archived_and_running, CardFinish.NONFOIL, 2),
                    _vault_entry(player_id, archived_and_running, 0, 5),
                    # Ended-season copies with no Vault entry get one.
                    _pool_entry(completed_id, player_id, no_entry, CardFinish.NONFOIL, 2),
                    # Already right: only running seasons in the floor.
                    _pool_entry(running_id, player_id, correct, CardFinish.NONFOIL, 2),
                    _pool_entry(running_id, other_player_id, correct, CardFinish.NONFOIL, 4),
                ]
            )
            for user_id, personal, floor in ((player_id, 1, 2), (other_player_id, 0, 4)):
                entry = _vault_entry(user_id, correct, personal, floor)
                entry.updated_at = untouched_at
                session.add(entry)
        return cards

    async def correct_entry_updated_at(correct: UUID) -> set[datetime]:
        async with sessionmaker() as session:
            return set(
                await session.scalars(
                    select(ProfileVaultEntry.updated_at).where(
                        ProfileVaultEntry.card_printing_id == correct
                    )
                )
            )

    downgraded = _downgrade_from_head(before_repair)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        integration_loop.run_until_complete(_set_price_columns(sessionmaker, add=True))
        _, cancelled_with_personal, completed, archived_and_running, no_entry, correct = (
            integration_loop.run_until_complete(seed())
        )
    finally:
        integration_loop.run_until_complete(_set_price_columns(sessionmaker, add=False))
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr

    expected = {
        cancelled_with_personal: (3, 0),
        completed: (3, 0),
        archived_and_running: (1, 2),
        no_entry: (2, 0),
        correct: (1, 2),
    }
    assert (
        integration_loop.run_until_complete(_vault_quantities(sessionmaker, player_id)) == expected
    )
    assert integration_loop.run_until_complete(
        _vault_quantities(sessionmaker, other_player_id)
    ) == {correct: (0, 4)}
    assert integration_loop.run_until_complete(correct_entry_updated_at(correct)) == {untouched_at}

    # 0045 refuses foil rows on the way down and floors the pools don't hold on the way up (#577,
    # AID-499), so the Vault matches the running pools before the migrations run.
    integration_loop.run_until_complete(_align_vault_with_the_running_pools(sessionmaker))
    # Undoing the repair is refused and changes nothing: upgrading again would move the
    # ended seasons' copies a second time.
    refused = _run_alembic("downgrade", before_repair)
    assert refused.returncode != 0
    assert "Refusing to undo the Vault season-end repair" in refused.stderr
    assert integration_loop.run_until_complete(_current_revision(postgres_engine)) == (
        _alembic_head()
    )
    assert (
        integration_loop.run_until_complete(_vault_quantities(sessionmaker, player_id)) == expected
    )

    # Running the repair again moves nothing a second time.
    assert _downgrade_from_head(before_repair).returncode == 0
    rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr
    assert (
        integration_loop.run_until_complete(_vault_quantities(sessionmaker, player_id)) == expected
    )


@pytest.mark.usefixtures("postgres_engine")
def test_a_weekly_add_removal_changes_only_later_result_deck_snapshots_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # A card the player removes from their Weekly Add leaves their season deck (#335), so the
    # next result snapshots only owned cards; the result already submitted keeps its snapshot.
    sessionmaker = db_session.get_sessionmaker()

    async def play() -> tuple[UUID, UUID, list[UUID], list[UUID]]:
        world = await _seed_sandbox_week(sessionmaker)
        score = result_services.MatchResultScore(
            winner_user_id=world.one_id, player_one_game_wins=2, player_two_game_wins=0
        )
        kept, removed = await _seed_vault_floor_printings(sessionmaker, 2)
        later_match_id = uuid4()
        deck = _season_deck(season_id=world.season_id, user_id=world.one_id)
        async with sessionmaker.begin() as session:
            season = cast(Season, await session.get(Season, world.season_id))
            season.selected_set_id = cast(CardPrinting, await session.get(CardPrinting, kept)).set_id
            first_match = cast(SeasonMatch, await session.get(SeasonMatch, world.match_id))
            session.add(
                SeasonMatch(
                    id=later_match_id,
                    season_id=world.season_id,
                    schedule_id=first_match.schedule_id,
                    round_id=first_match.round_id,
                    status=SeasonMatchStatus.SCHEDULED,
                    is_bye=False,
                    player_one_participant_id=first_match.player_one_participant_id,
                    player_two_participant_id=first_match.player_two_participant_id,
                    player_one_user_id=world.one_id,
                    player_two_user_id=world.two_id,
                )
            )
            session.add(deck)
            for card_id in (kept, removed):
                session.add(_pool_entry(world.season_id, world.one_id, card_id, CardFinish.NONFOIL, 1))
                session.add(
                    SeasonCardPoolWeeklyIntakeEntry(
                        id=uuid4(),
                        season_id=world.season_id,
                        user_id=world.one_id,
                        week_number=1,
                        card_printing_id=card_id,
                        finish=CardFinish.NONFOIL,
                        quantity_delta=1,
                        entry_type="player_add",
                        created_by_user_id=world.one_id,
                        created_at=world.now,
                    )
                )
            await session.flush()
            session.add_all(
                [SeasonDeckCard(season_deck_id=deck.id, card_printing_id=card_id) for card_id in (kept, removed)]
            )

        async def report(match_id: UUID) -> list[UUID]:
            await _agree_for_now(sessionmaker, match_id, world.now)
            async with sessionmaker() as session:
                await result_services.submit_match_result(
                    session,
                    season_id=world.season_id,
                    match_id=match_id,
                    actor_user_id=world.one_id,
                    actor_global_roles=(),
                    score=score,
                    season_deck_id=deck.id,
                    now=world.now,
                )
            async with sessionmaker() as session:
                return sorted(
                    await session.scalars(
                        select(SeasonResultSubmissionDeckCard.card_printing_id).where(
                            SeasonResultSubmissionDeckCard.match_id == match_id
                        )
                    ),
                    key=str,
                )

        earlier = await report(world.match_id)
        async with sessionmaker() as session:
            await vault_services.upsert_weekly_submission(
                session,
                season_id=world.season_id,
                actor_user_id=world.one_id,
                week_number=1,
                items=[{"card_printing_id": kept, "finish": CardFinish.NONFOIL, "quantity": 1}],
                version=_picks_version({kept: 1, removed: 1}),
                now=world.now,
            )
        later = await report(later_match_id)
        async with sessionmaker() as session:
            earlier_now = sorted(
                await session.scalars(
                    select(SeasonResultSubmissionDeckCard.card_printing_id).where(
                        SeasonResultSubmissionDeckCard.match_id == world.match_id
                    )
                ),
                key=str,
            )
        assert earlier_now == earlier
        return kept, removed, earlier, later

    kept, removed, earlier, later = integration_loop.run_until_complete(play())

    assert earlier == sorted([kept, removed], key=str)
    assert later == [kept]


@pytest.mark.usefixtures("postgres_engine")
def test_a_season_deck_save_waits_for_a_pool_save_and_reads_its_ownership_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A pool save fits the owner's season decks and holds the owner intake lock until it
    # commits. A deck save that adds a copy meanwhile must wait for it, then count the
    # lowered ownership, so no deck ends up past the pool unwarned (#335 review F1).
    sessionmaker = db_session.get_sessionmaker()
    fitted, release = asyncio.Event(), asyncio.Event()
    weekly_submission_for_owner = vault_services._weekly_submission_for_owner

    async def hold_after_the_fit(*args: Any, **kwargs: Any) -> Any:
        # The pool save calls this after its fit and before its commit.
        fitted.set()
        await release.wait()
        return await weekly_submission_for_owner(*args, **kwargs)

    monkeypatch.setattr(vault_services, "_weekly_submission_for_owner", hold_after_the_fit)

    async def race() -> tuple[bool, Any]:
        world = await _seed_sandbox_week(sessionmaker)
        (card_id,) = await _seed_vault_floor_printings(sessionmaker, 1)
        deck = _season_deck(season_id=world.season_id, user_id=world.one_id)
        kept_copy_id = uuid4()
        async with sessionmaker.begin() as session:
            season = cast(Season, await session.get(Season, world.season_id))
            season.selected_set_id = cast(CardPrinting, await session.get(CardPrinting, card_id)).set_id
            session.add(_pool_entry(world.season_id, world.one_id, card_id, CardFinish.NONFOIL, 2))
            session.add(
                SeasonCardPoolWeeklyIntakeEntry(
                    id=uuid4(),
                    season_id=world.season_id,
                    user_id=world.one_id,
                    week_number=1,
                    card_printing_id=card_id,
                    finish=CardFinish.NONFOIL,
                    quantity_delta=2,
                    entry_type="player_add",
                    created_by_user_id=world.one_id,
                    created_at=world.now,
                )
            )
            session.add(deck)
            await session.flush()
            session.add(
                SeasonDeckCard(id=kept_copy_id, season_deck_id=deck.id, card_printing_id=card_id)
            )

        async def pool_save() -> None:
            # Owns 2, the deck holds 1: lowering to 1 leaves the deck as it is.
            async with sessionmaker() as session:
                await vault_services.upsert_weekly_submission(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.one_id,
                    week_number=1,
                    items=[{"card_printing_id": card_id, "finish": CardFinish.NONFOIL, "quantity": 1}],
                    version=_picks_version({card_id: 2}),
                    now=world.now,
                )

        async def deck_save() -> Any:
            async with sessionmaker() as session:
                return await deck_services.save_season_deck_cards(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.one_id,
                    deck_id=deck.id,
                    cards=[
                        ProfileDeckSaveCard(selected_card_id=kept_copy_id, card_printing_id=card_id),
                        ProfileDeckSaveCard(selected_card_id=None, card_printing_id=card_id),
                    ],
                    version=profile_decks.deck_cards_version({kept_copy_id: card_id}),
                    now=world.now,
                )

        pool = asyncio.create_task(pool_save())
        try:
            await fitted.wait()
            saving = asyncio.create_task(deck_save())
            await _wait_for_a_blocked_connection(sessionmaker)
            waited = not saving.done()
        finally:
            # Ends the pool save even when the deck save never waits, so no lock outlives the test.
            release.set()
            await pool
        return waited, await saving

    waited, result = integration_loop.run_until_complete(race())

    assert waited
    (group,) = result.groups
    assert (group.total_quantity, group.owned_quantity) == (2, 1)
    assert result.has_ownership_warnings


async def _seed_open_deck(sessionmaker: Any, kind: str) -> SimpleNamespace:
    """A player's profile or season deck holding card A of A, B and C, and a page's load and save."""
    world = await _seed_sandbox_week(sessionmaker)
    cards = dict(zip("abc", await _seed_vault_floor_printings(sessionmaker, 3)))
    deck = (
        ProfileDeck(
            id=uuid4(), user_id=world.one_id, name="Two Tabs", minimum_legal_card_count=40
        )
        if kind == "profile"
        else _season_deck(season_id=world.season_id, user_id=world.one_id)
    )
    async with sessionmaker.begin() as session:
        season = cast(Season, await session.get(Season, world.season_id))
        season.selected_set_id = cast(CardPrinting, await session.get(CardPrinting, cards["a"])).set_id
        for card_id in cards.values():
            session.add(_pool_entry(world.season_id, world.one_id, card_id, CardFinish.NONFOIL, 1))
            session.add(_vault_entry(world.one_id, card_id, 0, 1))
        session.add(deck)
        await session.flush()
        session.add(
            ProfileDeckCard(profile_deck_id=deck.id, card_printing_id=cards["a"])
            if kind == "profile"
            else SeasonDeckCard(season_deck_id=deck.id, card_printing_id=cards["a"])
        )
    letters = {card_id: letter for letter, card_id in cards.items()}

    def answer(detail: Any) -> SimpleNamespace:
        """The deck's version, its save list as answered, and its cards by letter."""
        selected = [card for group in detail.groups for card in group.selected_cards]
        return SimpleNamespace(
            version=detail.version,
            draft=[ProfileDeckSaveCard(card.selected_card_id, card.card.id) for card in selected],
            letters=sorted(letters[card.card.id] for card in selected),
        )

    async def load() -> SimpleNamespace:
        async with sessionmaker() as session:
            detail: Any = (
                await profile_decks.get_profile_deck(session, user_id=world.one_id, deck_id=deck.id)
                if kind == "profile"
                else await deck_services.get_season_deck(
                    session,
                    season_id=world.season_id,
                    owner_user_id=world.one_id,
                    actor_user_id=world.one_id,
                    deck_id=deck.id,
                )
            )
        return answer(detail)

    async def save(draft: list[ProfileDeckSaveCard], version: str | None) -> SimpleNamespace:
        async with sessionmaker() as session:
            detail: Any = (
                await profile_decks.save_profile_deck_cards(
                    session, user_id=world.one_id, deck_id=deck.id, cards=draft, version=version
                )
                if kind == "profile"
                else await deck_services.save_season_deck_cards(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.one_id,
                    deck_id=deck.id,
                    cards=draft,
                    version=version,
                )
            )
        return answer(detail)

    return SimpleNamespace(
        world=world,
        cards=cards,
        load=load,
        save=save,
        added=lambda letter: ProfileDeckSaveCard(None, cards[letter]),
        stale=(
            profile_decks.ProfileDeckServiceError
            if kind == "profile"
            else deck_services.SeasonDeckServiceError
        ),
    )


@pytest.mark.usefixtures("postgres_engine")
def test_a_profile_deck_save_takes_more_ids_than_asyncpg_binds_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # asyncpg refuses a query with more than 32,767 bound values, and a 2 MiB save can name more
    # cards than that (#815).
    async def play() -> None:
        sessionmaker = db_session.get_sessionmaker()
        page = await _seed_open_deck(sessionmaker, "profile")
        loaded = await page.load()
        unknown_ids = {uuid4() for _ in range(32_768)}

        unknown = [ProfileDeckSaveCard(None, printing_id) for printing_id in unknown_ids]
        with pytest.raises(page.stale) as refused:
            await page.save([*loaded.draft, *unknown], loaded.version)
        assert (refused.value.status_code, refused.value.code) == (
            422,
            "card_printing_not_available",
        )
        assert (await page.load()).version == loaded.version

        async with sessionmaker() as session:
            owned = await profile_decks._load_profile_vault_entries(
                session,
                user_id=page.world.one_id,
                card_printing_ids={page.cards["a"], *unknown_ids},
            )
        assert [entry.card_printing_id for entry in owned] == [page.cards["a"]]

        # 32,768 more copies of card A, which only this deck holds.
        async with sessionmaker.begin() as session:
            await session.execute(
                text(
                    "INSERT INTO profile_deck_cards (id, profile_deck_id, card_printing_id)"
                    " SELECT gen_random_uuid(), profile_deck_id, card_printing_id"
                    " FROM profile_deck_cards CROSS JOIN generate_series(1, 32768)"
                    " WHERE card_printing_id = :card_id"
                ),
                {"card_id": page.cards["a"]},
            )
        full = await page.load()
        assert len(full.letters) == 32_769
        await page.save([], full.version)
        assert (await page.load()).letters == []

    integration_loop.run_until_complete(play())


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize("kind", ["profile", "season"])
def test_an_older_tabs_deck_save_keeps_the_card_another_tab_added_in_postgres(
    integration_loop: asyncio.AbstractEventLoop, kind: str
) -> None:
    # Both tabs load a deck of A. Tab one adds B and saves; tab two adds C to the deck it loaded
    # and saves without reloading, which took B out (#810).
    async def play() -> None:
        page = await _seed_open_deck(db_session.get_sessionmaker(), kind)
        loaded = await page.load()
        tab_one, tab_two = [*loaded.draft, page.added("b")], [*loaded.draft, page.added("c")]
        await page.save(tab_one, loaded.version)

        with pytest.raises(page.stale) as refused:
            await page.save(tab_two, loaded.version)
        assert (refused.value.status_code, refused.value.code) == (409, f"{kind}_deck_stale")
        assert (await page.load()).letters == ["a", "b"]

        # Tab one sends its save again, as after a lost answer: no card doubles.
        await page.save(tab_one, loaded.version)
        reloaded = await page.load()
        assert reloaded.letters == ["a", "b"]
        # Tab two reloads and adds C again; a draft of the current deck also still removes a card.
        await page.save([*reloaded.draft, page.added("c")], reloaded.version)
        current = await page.load()
        assert current.letters == ["a", "b", "c"]
        without_a = [card for card in current.draft if card.card_printing_id != page.cards["a"]]
        await page.save(without_a, current.version)
        assert (await page.load()).letters == ["b", "c"]

    integration_loop.run_until_complete(play())


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize("kind", ["profile", "season"])
def test_two_tabs_saving_the_same_change_share_its_entries_and_version_in_postgres(
    integration_loop: asyncio.AbstractEventLoop, kind: str
) -> None:
    # The second tab's list equals the cards the first one saved, so it leaves them as they are and
    # the first tab can go on from its own answer (#810).
    async def play() -> None:
        page = await _seed_open_deck(db_session.get_sessionmaker(), kind)
        loaded = await page.load()
        same_change = [*loaded.draft, page.added("b")]
        first = await page.save(same_change, loaded.version)
        second = await page.save(same_change, loaded.version)

        assert first.letters == ["a", "b"]
        assert set(second.draft) == set(first.draft) == set((await page.load()).draft)
        assert second.version == first.version
        third = await page.save([*first.draft, page.added("c")], first.version)
        assert third.letters == ["a", "b", "c"]

    integration_loop.run_until_complete(play())


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize("kind", ["profile", "season"])
def test_two_overlapping_deck_saves_of_different_drafts_keep_the_first_in_postgres(
    integration_loop: asyncio.AbstractEventLoop, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    # The second save waits for the first, then compares its version with the deck that one left.
    sessionmaker = db_session.get_sessionmaker()
    first_save_written, release = asyncio.Event(), asyncio.Event()

    async def hold_the_first_save(*args: Any, **kwargs: Any) -> Any:
        # A save writes its audit after its cards and before its commit.
        if not first_save_written.is_set():
            first_save_written.set()
            await release.wait()
        return await write_audit_event(*args, **kwargs)

    monkeypatch.setattr(
        profile_decks if kind == "profile" else deck_services, "write_audit_event", hold_the_first_save
    )

    async def race() -> None:
        page = await _seed_open_deck(sessionmaker, kind)
        loaded = await page.load()
        first = asyncio.create_task(page.save([*loaded.draft, page.added("b")], loaded.version))
        try:
            await asyncio.wait_for(first_save_written.wait(), timeout=30)
            second = asyncio.create_task(page.save([*loaded.draft, page.added("c")], loaded.version))
            await _wait_for_a_blocked_connection(sessionmaker)
        finally:
            # Ends the first save even when the second never waits, so no lock outlives the test.
            release.set()
            await first
        with pytest.raises(page.stale) as refused:
            await second
        assert (refused.value.status_code, refused.value.code) == (409, f"{kind}_deck_stale")
        assert (await page.load()).letters == ["a", "b"]

    integration_loop.run_until_complete(race())


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize(
    ("picks_after", "deck_after"),
    [((), []), (("b",), ["b"])],
    ids=["trimmed", "printing-swapped"],
)
def test_a_season_deck_a_pool_change_fitted_refuses_an_older_draft_in_postgres(
    integration_loop: asyncio.AbstractEventLoop, picks_after: tuple[str, ...], deck_after: list[str]
) -> None:
    # A Weekly Add save takes A out of the pool, so out of the deck, or swaps it for B, another
    # printing of the same card, in the deck's own entry. A page that loaded the deck before adds C.
    sessionmaker = db_session.get_sessionmaker()

    async def play() -> None:
        page = await _seed_open_deck(sessionmaker, "season")
        world, cards = page.world, page.cards
        async with sessionmaker.begin() as session:
            same_card = cast(CardPrinting, await session.get(CardPrinting, cards["b"]))
            same_card.name, same_card.search_name = "Floor Card 0", "floor card 0"
            await session.execute(
                delete(SeasonCardPoolEntry).where(
                    SeasonCardPoolEntry.season_id == world.season_id,
                    SeasonCardPoolEntry.card_printing_id == cards["b"],
                )
            )
            session.add(
                SeasonCardPoolWeeklyIntakeEntry(
                    id=uuid4(),
                    season_id=world.season_id,
                    user_id=world.one_id,
                    week_number=1,
                    card_printing_id=cards["a"],
                    finish=CardFinish.NONFOIL,
                    quantity_delta=1,
                    entry_type="player_add",
                    created_by_user_id=world.one_id,
                    created_at=world.now,
                )
            )
        loaded = await page.load()
        async with sessionmaker() as session:
            await vault_services.upsert_weekly_submission(
                session,
                season_id=world.season_id,
                actor_user_id=world.one_id,
                week_number=1,
                items=[
                    {"card_printing_id": cards[letter], "finish": CardFinish.NONFOIL, "quantity": 1}
                    for letter in picks_after
                ],
                version=_picks_version({cards["a"]: 1}),
                now=world.now,
            )
        fitted = await page.load()
        assert fitted.letters == deck_after
        # A swap keeps the entry, so its id alone would not tell the two decks apart.
        loaded_ids = [card.selected_card_id for card in loaded.draft]
        assert [card.selected_card_id for card in fitted.draft] == (loaded_ids if deck_after else [])

        with pytest.raises(page.stale) as refused:
            await page.save([*loaded.draft, page.added("c")], loaded.version)
        assert (refused.value.status_code, refused.value.code) == (409, "season_deck_stale")
        assert (await page.load()).letters == deck_after

    integration_loop.run_until_complete(play())


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize(
    ("picks_before", "saved_first", "saved_second", "pool_after"),
    [
        # Week 1 is empty and both saves send A and B: the player gets one of each.
        ((), ("a", "b"), ("a", "b"), {"a": 1, "b": 1}),
        # Week 1 holds A, the pool 2 of it, and both saves remove it: one copy leaves.
        (("a",), (), (), {"a": 1}),
        # Both windows loaded the same picks and add another card: only the first list is saved,
        # as the second would take its card out again (#809).
        (("a",), ("a", "b"), ("a", "c"), {"a": 2, "b": 1}),
        ((), ("b",), ("c",), {"b": 1}),
    ],
    ids=["same-adds", "same-removal", "different-adds", "different-adds-to-an-empty-week"],
)
def test_two_overlapping_weekly_add_saves_apply_one_list_once_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    picks_before: tuple[str, ...],
    saved_first: tuple[str, ...],
    saved_second: tuple[str, ...],
    pool_after: dict[str, int],
) -> None:
    # The second save must wait for the first before reading the week's saved picks, or it
    # diffs against the same old picks and records the change again (#405). It also compares
    # its version with those picks, so a different list is refused (#809).
    sessionmaker = db_session.get_sessionmaker()
    first_save_recorded, release = asyncio.Event(), asyncio.Event()
    fit_owner_season_decks_to_pool = vault_services._fit_owner_season_decks_to_pool

    async def hold_the_first_save(*args: Any, **kwargs: Any) -> Any:
        # A save calls this after recording its picks and before its commit.
        if not first_save_recorded.is_set():
            first_save_recorded.set()
            await release.wait()
        return await fit_owner_season_decks_to_pool(*args, **kwargs)

    monkeypatch.setattr(vault_services, "_fit_owner_season_decks_to_pool", hold_the_first_save)

    async def race() -> tuple[dict[str, UUID], dict[UUID, int], dict[_VaultKey, tuple[int, int]]]:
        world = await _seed_sandbox_week(sessionmaker)
        cards = dict(zip(("a", "b", "c"), await _seed_vault_floor_printings(sessionmaker, 3)))
        async with sessionmaker.begin() as session:
            season = cast(Season, await session.get(Season, world.season_id))
            season.selected_set_id = cast(
                CardPrinting, await session.get(CardPrinting, cards["a"])
            ).set_id
            for name in picks_before:
                # One copy is this week's pick; the other came from outside this Weekly Add.
                session.add(
                    _pool_entry(world.season_id, world.one_id, cards[name], CardFinish.NONFOIL, 2)
                )
                session.add(_vault_entry(world.one_id, cards[name], 0, 2))
                session.add(
                    SeasonCardPoolWeeklyIntakeEntry(
                        id=uuid4(),
                        season_id=world.season_id,
                        user_id=world.one_id,
                        week_number=1,
                        card_printing_id=cards[name],
                        finish=CardFinish.NONFOIL,
                        quantity_delta=1,
                        entry_type="player_add",
                        created_by_user_id=world.one_id,
                        created_at=world.now,
                    )
                )

        async def save(saved: tuple[str, ...]) -> None:
            async with sessionmaker() as session:
                await vault_services.upsert_weekly_submission(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.one_id,
                    week_number=1,
                    items=[
                        {"card_printing_id": cards[name], "finish": CardFinish.NONFOIL, "quantity": 1}
                        for name in saved
                    ],
                    version=_picks_version({cards[name]: 1 for name in picks_before}),
                    now=world.now,
                )

        first = asyncio.create_task(save(saved_first))
        try:
            await asyncio.wait_for(first_save_recorded.wait(), timeout=30)
            second = asyncio.create_task(save(saved_second))
            await _wait_for_a_blocked_connection(sessionmaker)
        finally:
            # Ends the first save even when the second never waits, so no lock outlives the test.
            release.set()
            await first
        if saved_first == saved_second:
            await second
        else:
            with pytest.raises(vault_services.WeeklySubmissionStaleError):
                await second
        async with sessionmaker() as session:
            rows = await session.execute(
                select(SeasonCardPoolEntry.card_printing_id, SeasonCardPoolEntry.quantity).where(
                    SeasonCardPoolEntry.season_id == world.season_id,
                    SeasonCardPoolEntry.user_id == world.one_id,
                )
            )
            pool = {card_id: quantity for card_id, quantity in rows}
        return cards, pool, await _vault_quantities(sessionmaker, world.one_id)

    cards, pool, vault = integration_loop.run_until_complete(race())

    assert pool == {cards[name]: quantity for name, quantity in pool_after.items()}
    assert vault == {cards[name]: (0, quantity) for name, quantity in pool_after.items()}


@pytest.mark.usefixtures("postgres_engine")
@pytest.mark.parametrize("loaded", [("a",), ()], ids=["week-with-a-pick", "empty-week"])
def test_a_weekly_add_save_built_on_older_picks_changes_nothing_in_postgres(
    integration_loop: asyncio.AbstractEventLoop, loaded: tuple[str, ...]
) -> None:
    # Two windows load the same week. The first adds B and saves; the second adds C to what it
    # loaded and saves without reloading. B must stay in the picks, pool, Vault and deck (#809).
    sessionmaker = db_session.get_sessionmaker()

    async def play() -> None:
        world = await _seed_sandbox_week(sessionmaker)
        cards = dict(zip(("a", "b", "c"), await _seed_vault_floor_printings(sessionmaker, 3)))
        async with sessionmaker.begin() as session:
            season = cast(Season, await session.get(Season, world.season_id))
            season.selected_set_id = cast(
                CardPrinting, await session.get(CardPrinting, cards["a"])
            ).set_id

        async def load() -> vault_services.WeeklySubmission:
            async with sessionmaker() as session:
                return await vault_services.get_weekly_submission(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.one_id,
                    week_number=1,
                )

        async def save(names: tuple[str, ...], version: str) -> vault_services.WeeklySubmission:
            async with sessionmaker() as session:
                return await vault_services.upsert_weekly_submission(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.one_id,
                    week_number=1,
                    items=[
                        {"card_printing_id": cards[name], "finish": CardFinish.NONFOIL, "quantity": 1}
                        for name in names
                    ],
                    version=version,
                    now=world.now,
                )

        async def everything() -> tuple[object, ...]:
            intake, pool = SeasonCardPoolWeeklyIntakeEntry, SeasonCardPoolEntry
            async with sessionmaker() as session:
                ledger = await session.execute(
                    select(intake.id, intake.card_printing_id, intake.quantity_delta)
                    .where(intake.season_id == world.season_id)
                    .order_by(intake.id)
                )
                copies = await session.execute(
                    select(pool.id, pool.card_printing_id, pool.quantity)
                    .where(pool.season_id == world.season_id)
                    .order_by(pool.id)
                )
                deck_cards = await session.scalars(
                    select(SeasonDeckCard.card_printing_id).where(
                        SeasonDeckCard.season_deck_id == deck.id
                    )
                )
                return (
                    [tuple(row) for row in ledger],
                    [tuple(row) for row in copies],
                    deck_cards.all(),
                    await _vault_quantities(sessionmaker, world.one_id),
                )

        if loaded:
            await save(loaded, (await load()).version)
        first_window, second_window = (await load()).version, (await load()).version
        await save((*loaded, "b"), first_window)
        deck = _season_deck(season_id=world.season_id, user_id=world.one_id)
        async with sessionmaker.begin() as session:
            session.add(deck)
            await session.flush()
            session.add(SeasonDeckCard(season_deck_id=deck.id, card_printing_id=cards["b"]))
        before = await everything()

        with pytest.raises(vault_services.WeeklySubmissionStaleError):
            await save((*loaded, "c"), second_window)

        assert await everything() == before
        # Built on the saved picks, the second window's card joins them.
        saved = await save((*loaded, "b", "c"), (await load()).version)
        assert {item.card.id for item in saved.items} == {
            cards[name] for name in (*loaded, "b", "c")
        }

    integration_loop.run_until_complete(play())


_EMPTY_POOL_ROWS_REVISION = "20261201_0033"


def test_empty_pool_rows_migration_deletes_rows_at_zero_and_reruns_cleanly(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    migration = _alembic_scripts().get_revision(_EMPTY_POOL_ROWS_REVISION)
    assert migration is not None
    before_migration = migration.down_revision
    assert isinstance(before_migration, str)
    player_id, season_id = uuid4(), uuid4()

    async def seed() -> list[UUID]:
        cards = await _seed_vault_floor_printings(sessionmaker, 2)
        async with sessionmaker.begin() as session:
            await _insert_players(session, player_id)
            await _insert_season(session, season_id, player_id)
            session.add_all(
                [
                    _pool_entry(season_id, player_id, cards[0], CardFinish.NONFOIL, 0),
                    _pool_entry(season_id, player_id, cards[0], CardFinish.FOIL, 2),
                    _pool_entry(season_id, player_id, cards[1], CardFinish.NONFOIL, 0),
                    # The Vault holds the pool's copies, or migration 0045 refuses (AID-499).
                    _vault_entry(player_id, cards[0], 0, 2),
                ]
            )
        return cards

    async def pool_rows() -> list[tuple[UUID, CardFinish, int]]:
        async with sessionmaker() as session:
            rows = await session.execute(
                select(
                    SeasonCardPoolEntry.card_printing_id,
                    SeasonCardPoolEntry.finish,
                    SeasonCardPoolEntry.quantity,
                ).where(SeasonCardPoolEntry.user_id == player_id)
            )
            return [(card_id, finish, quantity) for card_id, finish, quantity in rows]

    downgraded = _run_alembic("downgrade", before_migration)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        integration_loop.run_until_complete(_set_price_columns(sessionmaker, add=True))
        cards = integration_loop.run_until_complete(seed())
    finally:
        integration_loop.run_until_complete(_set_price_columns(sessionmaker, add=False))
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr

    expected = [(cards[0], CardFinish.FOIL, 2)]
    assert integration_loop.run_until_complete(pool_rows()) == expected

    # The downgrade restores nothing, and running the migration again changes nothing. 0045 has
    # split the foil copies into a foil Vault row, which its downgrade refuses (#577).
    integration_loop.run_until_complete(_align_vault_with_the_running_pools(sessionmaker))
    assert _run_alembic("downgrade", before_migration).returncode == 0
    assert integration_loop.run_until_complete(pool_rows()) == expected
    rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr
    assert integration_loop.run_until_complete(pool_rows()) == expected


_SET_GROUP_REVISION = "20261201_0034"


async def _scryfall_set_group_columns(engine: AsyncEngine) -> dict[str, str]:
    async with engine.connect() as connection:
        result = await connection.execute(
            text(
                """
                SELECT column_name, is_nullable
                FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND table_name = 'scryfall_sets'
                  AND column_name IN ('group_code', 'group_name')
                """
            )
        )
        return {column_name: is_nullable for column_name, is_nullable in result}


def test_set_group_migration_adds_nullable_group_columns_and_the_downgrade_drops_them(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    migration = _alembic_scripts().get_revision(_SET_GROUP_REVISION)
    assert migration is not None
    before_migration = migration.down_revision
    assert isinstance(before_migration, str)
    group_columns = {"group_code": "YES", "group_name": "YES"}

    def columns() -> dict[str, str]:
        return integration_loop.run_until_complete(_scryfall_set_group_columns(postgres_engine))

    assert columns() == group_columns
    downgraded = _run_alembic("downgrade", before_migration)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        assert columns() == {}
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert columns() == group_columns


_USER_TIMEZONE_REVISION = "20261202_0036"


async def _users_timezone_column(engine: AsyncEngine) -> list[tuple[str, int | None]]:
    async with engine.connect() as connection:
        result = await connection.execute(
            text(
                """
                SELECT is_nullable, character_maximum_length
                FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND table_name = 'users'
                  AND column_name = 'timezone'
                """
            )
        )
        return [(is_nullable, length) for is_nullable, length in result]


def test_user_timezone_migration_adds_a_nullable_column_and_the_downgrade_drops_it(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    migration = _alembic_scripts().get_revision(_USER_TIMEZONE_REVISION)
    assert migration is not None
    before_migration = migration.down_revision
    assert isinstance(before_migration, str)

    def column() -> list[tuple[str, int | None]]:
        return integration_loop.run_until_complete(_users_timezone_column(postgres_engine))

    assert column() == [("YES", 64)]
    downgraded = _run_alembic("downgrade", before_migration)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        assert column() == []
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert column() == [("YES", 64)]


def test_profile_timezone_saves_audits_clears_and_reaches_the_session_user(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    async def check_database() -> None:
        sessionmaker = db_session.get_sessionmaker()
        user_id = uuid4()
        async with sessionmaker() as session:
            session.add(
                User(
                    id=user_id,
                    email=f"tz-{user_id.hex[:8]}@example.test",
                    username=f"tz{user_id.hex[:8]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                    email_verified_at=datetime(2026, 12, 1, tzinfo=UTC),
                )
            )
            await session.commit()

        for zone in ("America/Los_Angeles", "America/Los_Angeles", None):
            async with sessionmaker() as session:
                view = await profile_services.update_profile(
                    session,
                    user_id=user_id,
                    settings=Settings(),
                    timezone=zone,
                    update_timezone=True,
                )
                assert view.user.timezone == zone

        async with sessionmaker() as session:
            stored = await session.scalar(select(User.timezone).where(User.id == user_id))
            audits = (
                await session.scalars(
                    select(AuditLog.metadata_json)
                    .where(
                        AuditLog.action == "profile.timezone_update",
                        AuditLog.actor_user_id == user_id,
                    )
                    .order_by(AuditLog.created_at)
                )
            ).all()
        assert stored is None
        # Saving the same zone twice audits once; clearing it audits again.
        assert audits == [
            {"timezone": {"before": None, "after": "America/Los_Angeles"}},
            {"timezone": {"before": "America/Los_Angeles", "after": None}},
        ]

    integration_loop.run_until_complete(check_database())


_CATCH_UP_REVISION = "20261202_0037"


async def _season_catch_up_columns(engine: AsyncEngine) -> list[tuple[str, str, str, str | None]]:
    async with engine.connect() as connection:
        result = await connection.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable, column_default
                FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND table_name = 'seasons'
                  AND column_name IN ('catch_up', 'catch_up_finished_at')
                ORDER BY column_name
                """
            )
        )
        return [tuple(row) for row in result]


def test_season_catch_up_migration_adds_the_columns_and_the_downgrade_drops_them(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    migration = _alembic_scripts().get_revision(_CATCH_UP_REVISION)
    assert migration is not None
    assert migration.down_revision == _USER_TIMEZONE_REVISION

    def columns() -> list[tuple[str, str, str, str | None]]:
        return integration_loop.run_until_complete(_season_catch_up_columns(postgres_engine))

    expected = [
        ("catch_up", "boolean", "NO", "false"),
        ("catch_up_finished_at", "timestamp with time zone", "YES", None),
    ]
    assert columns() == expected
    downgraded = _run_alembic("downgrade", _USER_TIMEZONE_REVISION)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        assert columns() == []
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert columns() == expected


async def _seed_catch_up_season(
    sessionmaker: Any, *, start_days_ago: int = 22, regular_season_days: int = 62
) -> SimpleNamespace:
    """A season in catch-up three weeks and a day after its start: weeks 1 to 3 have ended."""
    now = datetime.now(UTC)
    today = season_shared._business_today(now)
    start = today - timedelta(days=start_days_ago)
    (printing_id,) = await _seed_vault_floor_printings(sessionmaker, 1)
    commissioner_id, one_id, two_id = uuid4(), uuid4(), uuid4()
    participant_ids = {one_id: uuid4(), two_id: uuid4()}
    season_id, schedule_id = uuid4(), uuid4()
    match_ids = {round_number: uuid4() for round_number in (1, 2, 3)}
    async with sessionmaker.begin() as session:
        set_id = await session.scalar(
            select(CardPrinting.set_id).where(CardPrinting.id == printing_id)
        )
        for user_id in (commissioner_id, one_id, two_id):
            session.add(
                User(
                    id=user_id,
                    email=f"integration-{user_id}@example.test",
                    username=f"integration_{user_id.hex[:20]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
        await session.flush()
        session.add(
            Season(
                id=season_id,
                name=f"Catch-up Season {season_id.hex[:12]}",
                status=SeasonStatus.ACTIVE,
                created_by_user_id=commissioner_id,
                selected_set_id=set_id,
                season_start_date=start,
                season_end_date=start + timedelta(days=regular_season_days),
                playoff_start_date=start + timedelta(days=regular_season_days + 8),
                playoff_end_date=start + timedelta(days=regular_season_days + 22),
                participant_limit=8,
                include_commissioner_as_member=False,
                catch_up=True,
            )
        )
        await session.flush()
        session.add(
            SeasonParticipant(
                season_id=season_id,
                user_id=commissioner_id,
                role=SeasonParticipantRole.COMMISSIONER,
                status=SeasonParticipantStatus.ACTIVE,
                joined_at=now,
            )
        )
        for user_id, participant_id in participant_ids.items():
            session.add(
                SeasonParticipant(
                    id=participant_id,
                    season_id=season_id,
                    user_id=user_id,
                    role=SeasonParticipantRole.MEMBER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=now,
                )
            )
        session.add(
            SeasonSchedule(
                id=schedule_id,
                season_id=season_id,
                kind=SeasonScheduleKind.REGULAR_SEASON,
                status=SeasonScheduleStatus.PUBLISHED,
                version=1,
            )
        )
        await session.flush()
        for display_order, (user_id, participant_id) in enumerate(
            participant_ids.items(), start=1
        ):
            session.add(
                SeasonScheduleParticipant(
                    schedule_id=schedule_id,
                    season_participant_id=participant_id,
                    user_id=user_id,
                    display_order=display_order,
                )
            )
        for round_number, match_id in match_ids.items():
            round_id = uuid4()
            session.add(
                SeasonScheduleRound(
                    id=round_id,
                    schedule_id=schedule_id,
                    round_number=round_number,
                    label=f"Week {round_number}",
                    round_start_date=start + timedelta(weeks=round_number - 1),
                )
            )
            await session.flush()
            session.add(
                SeasonMatch(
                    id=match_id,
                    season_id=season_id,
                    schedule_id=schedule_id,
                    round_id=round_id,
                    # Week 1 already has its result.
                    status=(
                        SeasonMatchStatus.COMPLETED
                        if round_number == 1
                        else SeasonMatchStatus.SCHEDULED
                    ),
                    is_bye=False,
                    player_one_participant_id=participant_ids[one_id],
                    player_two_participant_id=participant_ids[two_id],
                    player_one_user_id=one_id,
                    player_two_user_id=two_id,
                )
            )
    return SimpleNamespace(
        now=now,
        printing_id=printing_id,
        commissioner_id=commissioner_id,
        season_id=season_id,
        match_ids=match_ids,
        one_id=one_id,
        two_id=two_id,
    )


def test_a_catch_up_season_takes_past_weekly_adds_lists_whats_missing_and_finishes_in_postgres(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    async def check_database() -> None:
        sessionmaker = db_session.get_sessionmaker()
        world = await _seed_catch_up_season(sessionmaker)

        async def save_weekly_add(week_number: int) -> None:
            async with sessionmaker() as session:
                await vault_services.upsert_weekly_submission(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.one_id,
                    week_number=week_number,
                    items=[
                        {
                            "card_printing_id": world.printing_id,
                            "finish": CardFinish.NONFOIL,
                            "quantity": 1,
                        }
                    ],
                    version=_picks_version(),
                    now=world.now,
                )

        # Week 1 ended two weeks ago; catch-up still takes its Weekly Add.
        await save_weekly_add(1)

        async def week_three_allowance() -> int:
            async with sessionmaker() as session:
                allowance = await vault_services.get_weekly_intake_allowance(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.one_id,
                    actor_global_roles=(),
                    week_number=3,
                )
            return allowance.allowance_cards

        # Week 3's allowance comes from the round 2 result, so it appears once that is in.
        assert await week_three_allowance() == 0

        # One week 2 player enters a result, the other disputes it, and the commissioner
        # resolves it: silently.
        await _agree_for_now(sessionmaker, world.match_ids[2], world.now)
        async with sessionmaker() as session:
            entered = await result_services.submit_match_result(
                session,
                season_id=world.season_id,
                match_id=world.match_ids[2],
                actor_user_id=world.one_id,
                actor_global_roles=(),
                score=result_services.MatchResultScore(
                    winner_user_id=world.one_id, player_one_game_wins=2, player_two_game_wins=0
                ),
            )
        async with sessionmaker() as session:
            await result_services.dispute_match_result(
                session,
                season_id=world.season_id,
                match_id=world.match_ids[2],
                actor_user_id=world.two_id,
                actor_global_roles=(),
                entry_version=entered.visible_submissions[0].updated_at,
            )
        async with sessionmaker() as session:
            await result_services.resolve_match_result(
                session,
                season_id=world.season_id,
                match_id=world.match_ids[2],
                actor_user_id=world.commissioner_id,
                actor_global_roles=(),
                score=result_services.MatchResultScore(
                    winner_user_id=world.one_id, player_one_game_wins=2, player_two_game_wins=1
                ),
            )
        async with sessionmaker() as session:
            notifications = (
                await session.scalars(
                    select(Notification.id).where(Notification.season_id == world.season_id)
                )
            ).all()
            match_audits = (
                await session.scalars(
                    select(AuditLog.action)
                    .where(AuditLog.resource_id == world.match_ids[2])
                    .order_by(AuditLog.created_at)
                )
            ).all()
        assert notifications == []
        assert match_audits == [
            "match.result_submit",
            "dispute.create",
            "match.result_correct",
        ]
        assert await week_three_allowance() > 0

        async with sessionmaker() as session:
            status = await season_services.get_catch_up_status(
                session,
                season_id=world.season_id,
                actor_user_id=world.commissioner_id,
                actor_is_admin=False,
            )
        assert [(item.match_id, item.round_number) for item in status.missing_results] == [
            (world.match_ids[3], 3),
        ]
        # Week 2 is not missing: round 1 has no result row, so it earned no pack (#422).
        assert {item.user_id: item.week_numbers for item in status.missing_weekly_adds} == {
            world.one_id: (3,),
            world.two_id: (1, 3),
        }

        async with sessionmaker() as session:
            finished = await season_services.finish_catch_up(
                session,
                season_id=world.season_id,
                actor_user_id=world.commissioner_id,
                actor_is_admin=False,
                request_id="catch-up-finish",
            )
        assert finished.season.catch_up_finished_at is not None
        async with sessionmaker() as session:
            stored = await session.get(Season, world.season_id)
            assert stored is not None
            assert (stored.catch_up, stored.in_catch_up) == (True, False)
            audit_actions = (
                await session.scalars(
                    select(AuditLog.action).where(
                        AuditLog.season_id == world.season_id,
                        AuditLog.request_id == "catch-up-finish",
                    )
                )
            ).all()
        assert audit_actions == ["season.catch_up_finish"]

        # Finished means the dates lock again: a past week is closed and finishing twice fails.
        with pytest.raises(vault_services.CardPoolValidationError) as closed:
            await save_weekly_add(2)
        assert closed.value.code == "weekly_intake_window_closed"
        async with sessionmaker() as session:
            with pytest.raises(season_services.SeasonServiceError) as again:
                await season_services.finish_catch_up(
                    session,
                    season_id=world.season_id,
                    actor_user_id=world.commissioner_id,
                    actor_is_admin=False,
                )
        assert again.value.code == "season_not_in_catch_up"

    integration_loop.run_until_complete(check_database())


@pytest.mark.parametrize(
    "start_days_ago",
    [45, 120],
    ids=["inside_completed_buffer", "outside_completed_buffer"],
)
def test_a_fully_past_catch_up_season_stays_open_until_it_is_finished_in_postgres(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    start_days_ago: int,
) -> None:
    async def check_database() -> None:
        sessionmaker = db_session.get_sessionmaker()
        # Three regular weeks and the playoffs all ended before today.
        world = await _seed_catch_up_season(
            sessionmaker, start_days_ago=start_days_ago, regular_season_days=20
        )

        async def dashboard() -> season_services.CommissionerDashboardResult:
            async with sessionmaker() as session:
                return await season_services.get_commissioner_dashboard(
                    session,
                    actor_permissions=("season_overview.write",),
                    actor_user_id=world.commissioner_id,
                )

        current = await dashboard()
        assert current.focus == "current"
        assert current.detail is not None
        assert current.detail.lifecycle.status is SeasonStatus.COMPLETED
        assert current.detail.season.in_catch_up
        assert {member.user.id for member in current.members} == {world.one_id, world.two_id}
        # The commissioner can still build a past week.
        async with sessionmaker() as session:
            edited = await schedule_services.edit_published_match(
                session,
                season_id=world.season_id,
                match_id=world.match_ids[3],
                actor_user_id=world.commissioner_id,
                actor_global_roles=(),
                round_number=3,
                player_one_user_id=world.two_id,
                player_two_user_id=world.one_id,
            )
        assert edited.match.player_one_user_id == world.two_id
        # Players can still report a past result and save the last week's Weekly Add,
        # whose allowance comes from that result: one enters it, the other confirms it.
        await _agree_for_now(sessionmaker, world.match_ids[2], world.now)
        async with sessionmaker() as session:
            entered = await result_services.submit_match_result(
                session,
                season_id=world.season_id,
                match_id=world.match_ids[2],
                actor_user_id=world.one_id,
                actor_global_roles=(),
                score=result_services.MatchResultScore(
                    winner_user_id=world.one_id, player_one_game_wins=2, player_two_game_wins=0
                ),
            )
        async with sessionmaker() as session:
            reported = await result_services.confirm_match_result(
                session,
                season_id=world.season_id,
                match_id=world.match_ids[2],
                actor_user_id=world.two_id,
                actor_global_roles=(),
                entry_version=entered.visible_submissions[0].updated_at,
            )
        assert reported.result.status is SeasonMatchResultStatus.CONFIRMED
        async with sessionmaker() as session:
            await vault_services.upsert_weekly_submission(
                session,
                season_id=world.season_id,
                actor_user_id=world.one_id,
                week_number=3,
                items=[
                    {
                        "card_printing_id": world.printing_id,
                        "finish": CardFinish.NONFOIL,
                        "quantity": 1,
                    }
                ],
                version=_picks_version(),
                now=world.now,
            )
        async with sessionmaker() as session:
            await season_services.finish_catch_up(
                session,
                season_id=world.season_id,
                actor_user_id=world.commissioner_id,
                actor_is_admin=False,
            )
        # Once catch-up is finished, the season falls back to its dates.
        assert (await dashboard()).focus != "current"

    integration_loop.run_until_complete(check_database())


_BYE_PICKS_REVISION = "20261203_0038"


def test_bye_picks_migration_moves_each_bye_pack_to_its_bye_week_and_reruns_cleanly(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # A round N bye pack moves from stored week N to stored week N + 1, its own bye week, so the
    # picks saved with it move along: whatever is over the week's new allowance, one pack at
    # most (#451, D-114, D-116).
    sessionmaker = db_session.get_sessionmaker()
    migration = _alembic_scripts().get_revision(_BYE_PICKS_REVISION)
    assert migration is not None
    assert migration.down_revision == _CATCH_UP_REVISION
    # One initial pack: 14 cards in Pre-Week 1. Rounds 1 and 2 have started; round 3 has not.
    # Round 1: A and C have byes, B beats D, H beats G. Round 2: B and G have byes. Round 3: D
    # has a bye. E plays no match. F has byes in rounds 1 and 2.
    a_id, b_id, c_id, d_id, e_id, f_id, g_id, h_id = (uuid4() for _ in range(8))
    participant_ids = {
        user_id: uuid4() for user_id in (a_id, b_id, c_id, d_id, e_id, f_id, g_id, h_id)
    }
    season_id, schedule_id, g_match_id = uuid4(), uuid4(), uuid4()
    round_ids = {number: uuid4() for number in (1, 2, 3)}

    async def seed() -> tuple[UUID, UUID]:
        x_card, y_card = await _seed_vault_floor_printings(sessionmaker, 2)
        async with sessionmaker.begin() as session:
            await _insert_players(session, a_id, b_id, c_id, d_id, e_id, f_id, g_id, h_id)
            session.add(
                Season(
                    id=season_id,
                    name=f"Bye Season {season_id.hex[:12]}",
                    status=SeasonStatus.ACTIVE,
                    created_by_user_id=a_id,
                    participant_limit=8,
                    initial_pack_count=1,
                    season_start_date=utc_now().date() - timedelta(days=10),
                )
            )
            await session.flush()
            session.add_all(
                SeasonParticipant(
                    id=participant_id,
                    season_id=season_id,
                    user_id=user_id,
                    role=SeasonParticipantRole.MEMBER,
                    status=SeasonParticipantStatus.ACTIVE,
                    joined_at=datetime(2026, 11, 20, tzinfo=UTC),
                )
                for user_id, participant_id in participant_ids.items()
            )
            session.add(
                SeasonSchedule(
                    id=schedule_id,
                    season_id=season_id,
                    kind=SeasonScheduleKind.REGULAR_SEASON,
                    status=SeasonScheduleStatus.PUBLISHED,
                    version=1,
                )
            )
            await session.flush()
            session.add_all(
                SeasonScheduleRound(
                    id=round_id,
                    schedule_id=schedule_id,
                    round_number=number,
                    label=f"Week {number}",
                )
                for number, round_id in round_ids.items()
            )
            await session.flush()
            match_id = uuid4()
            session.add_all(
                [
                    *(
                        SeasonMatch(
                            id=uuid4(),
                            season_id=season_id,
                            schedule_id=schedule_id,
                            round_id=round_ids[number],
                            is_bye=True,
                            bye_participant_id=participant_ids[user_id],
                            bye_user_id=user_id,
                        )
                        for number, user_id in (
                            (1, a_id),
                            (1, c_id),
                            (1, f_id),
                            (2, b_id),
                            (2, f_id),
                            (2, g_id),
                            (3, d_id),
                        )
                    ),
                    *(
                        SeasonMatch(
                            id=played_match_id,
                            season_id=season_id,
                            schedule_id=schedule_id,
                            round_id=round_ids[1],
                            is_bye=False,
                            player_one_participant_id=participant_ids[winner_id],
                            player_two_participant_id=participant_ids[loser_id],
                            player_one_user_id=winner_id,
                            player_two_user_id=loser_id,
                        )
                        for played_match_id, winner_id, loser_id in (
                            (match_id, b_id, d_id),
                            (g_match_id, h_id, g_id),
                        )
                    ),
                ]
            )
            await session.flush()
            session.add_all(
                SeasonMatchResult(
                    season_id=season_id,
                    schedule_id=schedule_id,
                    match_id=played_match_id,
                    status=SeasonMatchResultStatus.CONFIRMED,
                    attempt_number=1,
                    winner_user_id=winner_id,
                    player_one_game_wins=2,
                    player_two_game_wins=0,
                    resolved_at=utc_now(),
                    resolution_source="corrected",
                )
                for played_match_id, winner_id in ((match_id, b_id), (g_match_id, h_id))
            )
            # Picks saved under the old rules, which put a round N bye pack in stored week N:
            # - A: Pre-Week 1 with its round 1 bye pack, 28 cards, Y saved last.
            # - B: Pre-Week 1, then week 2 with the round 1 win pack and the round 2 bye pack.
            # - C: Pre-Week 1 without its bye pack, within the new allowance.
            # - D: 5 cards in week 3, over the new allowance, but its round 3 bye has not started.
            # - E: no bye, left alone even over its allowance.
            # - F: Pre-Week 1 with its round 1 bye pack, then its round 2 bye pack in week 2.
            # - G: week 2 with the round 1 loss pack (2 packs, X) and the round 2 bye pack (Y,
            #   saved last).
            saved = [
                (a_id, 1, x_card, 20, 1),
                (a_id, 1, y_card, 8, 2),
                (b_id, 1, x_card, 14, 1),
                (b_id, 2, x_card, 20, 3),
                (b_id, 2, y_card, 8, 4),
                (c_id, 1, x_card, 14, 1),
                (d_id, 3, x_card, 5, 5),
                (e_id, 1, x_card, 20, 1),
                (f_id, 1, x_card, 28, 1),
                (f_id, 2, y_card, 14, 2),
                (g_id, 2, x_card, 28, 1),
                (g_id, 2, y_card, 14, 2),
            ]
            for user_id, week_number, card_id, quantity, hour in saved:
                session.add(
                    SeasonCardPoolWeeklyIntakeEntry(
                        id=uuid4(),
                        season_id=season_id,
                        user_id=user_id,
                        week_number=week_number,
                        card_printing_id=card_id,
                        finish=CardFinish.NONFOIL,
                        quantity_delta=quantity,
                        entry_type="player_add",
                        created_by_user_id=user_id,
                        created_at=datetime(2026, 11, 28, hour, tzinfo=UTC),
                    )
                )
            totals: dict[tuple[UUID, UUID], int] = {}
            for user_id, _, card_id, quantity, _ in saved:
                totals[user_id, card_id] = totals.get((user_id, card_id), 0) + quantity
            session.add_all(
                _pool_entry(season_id, user_id, card_id, CardFinish.NONFOIL, quantity)
                for (user_id, card_id), quantity in totals.items()
            )
            # The Vault holds the pool's copies, or migration 0045 refuses (AID-499).
            session.add_all(
                _vault_entry(user_id, card_id, 0, quantity)
                for (user_id, card_id), quantity in totals.items()
            )
        return x_card, y_card

    async def saved_picks() -> dict[tuple[UUID, int, UUID], int]:
        async with sessionmaker() as session:
            net = func.sum(SeasonCardPoolWeeklyIntakeEntry.quantity_delta)
            rows = await session.execute(
                select(
                    SeasonCardPoolWeeklyIntakeEntry.user_id,
                    SeasonCardPoolWeeklyIntakeEntry.week_number,
                    SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
                    net,
                )
                .where(SeasonCardPoolWeeklyIntakeEntry.season_id == season_id)
                .group_by(
                    SeasonCardPoolWeeklyIntakeEntry.user_id,
                    SeasonCardPoolWeeklyIntakeEntry.week_number,
                    SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
                )
                .having(net != 0)
            )
            return {(user_id, week, card_id): int(total) for user_id, week, card_id, total in rows}

    async def pool() -> dict[tuple[UUID, UUID], int]:
        async with sessionmaker() as session:
            rows = await session.execute(
                select(
                    SeasonCardPoolEntry.user_id,
                    SeasonCardPoolEntry.card_printing_id,
                    SeasonCardPoolEntry.quantity,
                ).where(SeasonCardPoolEntry.season_id == season_id)
            )
            return {(user_id, card_id): quantity for user_id, card_id, quantity in rows}

    async def correct_g_to_a_win() -> None:
        async with sessionmaker.begin() as session:
            await session.execute(
                update(SeasonMatchResult)
                .where(SeasonMatchResult.match_id == g_match_id)
                .values(winner_user_id=g_id)
            )

    downgraded = _run_alembic("downgrade", _CATCH_UP_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        integration_loop.run_until_complete(_set_later_columns(sessionmaker, add=True))
        x_card, y_card = integration_loop.run_until_complete(seed())
        original = integration_loop.run_until_complete(saved_picks())
        pool_before = integration_loop.run_until_complete(pool())
    finally:
        integration_loop.run_until_complete(_set_later_columns(sessionmaker, add=False))
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr

    # A's bye pack (14 over the 14-card Pre-Week 1) moves to week 2, the last saved first: all
    # 8 Y, then 6 X. B's week 2 is 14 over its new allowance (the win pack), so its bye pack
    # moves on to week 3. F's round 1 bye pack moves to week 2, which pushes the round 2 bye
    # pack, the last saved, on to week 3. G's week 2 keeps the loss pack and moves the bye pack
    # on to week 3. C, D and E keep theirs.
    expected = {
        (a_id, 1, x_card): 14,
        (a_id, 2, x_card): 6,
        (a_id, 2, y_card): 8,
        (b_id, 1, x_card): 14,
        (b_id, 2, x_card): 14,
        (b_id, 3, x_card): 6,
        (b_id, 3, y_card): 8,
        (c_id, 1, x_card): 14,
        (d_id, 3, x_card): 5,
        (e_id, 1, x_card): 20,
        (f_id, 1, x_card): 14,
        (f_id, 2, y_card): 14,
        (f_id, 3, x_card): 14,
        (g_id, 2, x_card): 28,
        (g_id, 3, y_card): 14,
    }
    assert integration_loop.run_until_complete(saved_picks()) == expected
    assert integration_loop.run_until_complete(pool()) == pool_before

    # G's round 1 loss is then corrected to a win: its week 2 allowance drops to 1 pack.
    # The downgrade takes back exactly the migration's moves, so every pick is where it was
    # saved; upgrading again moves the same bye packs, not a second pack of G's.
    integration_loop.run_until_complete(correct_g_to_a_win())
    downgraded = _run_alembic("downgrade", _CATCH_UP_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    assert integration_loop.run_until_complete(saved_picks()) == original
    rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr
    assert integration_loop.run_until_complete(saved_picks()) == expected

    # Run again over its own moves (stamped back without a downgrade), it moves nothing more:
    # not even G's 28 X, now over the corrected 14-card allowance with all of Y moved out.
    # Only the bye picks revision runs again: the ones above it add columns, so they can't.
    stamped = _run_alembic("stamp", _CATCH_UP_REVISION)
    assert stamped.returncode == 0, stamped.stderr
    again = _run_alembic("upgrade", _BYE_PICKS_REVISION)
    assert again.returncode == 0, again.stderr
    back_at_head = _run_alembic("stamp", "head")
    assert back_at_head.returncode == 0, back_at_head.stderr
    assert integration_loop.run_until_complete(saved_picks()) == expected
    assert integration_loop.run_until_complete(pool()) == pool_before


async def _seed_round_one_bye_picks(sessionmaker: Any) -> SimpleNamespace:
    """A player with a round 1 bye who saved 28 cards in Pre-Week 1 under the old rules."""
    player_id, participant_id = uuid4(), uuid4()
    season_id, schedule_id, round_id = uuid4(), uuid4(), uuid4()
    (card_id,) = await _seed_vault_floor_printings(sessionmaker, 1)
    async with sessionmaker.begin() as session:
        await _insert_players(session, player_id)
        card = cast(CardPrinting, await session.get(CardPrinting, card_id))
        session.add(
            Season(
                id=season_id,
                name=f"Bye Save Season {season_id.hex[:12]}",
                status=SeasonStatus.ACTIVE,
                created_by_user_id=player_id,
                participant_limit=8,
                initial_pack_count=1,
                season_start_date=season_shared._business_today(utc_now()) - timedelta(days=3),
                selected_set_id=card.set_id,
            )
        )
        await session.flush()
        session.add(
            SeasonParticipant(
                id=participant_id,
                season_id=season_id,
                user_id=player_id,
                role=SeasonParticipantRole.MEMBER,
                status=SeasonParticipantStatus.ACTIVE,
                joined_at=datetime(2026, 11, 20, tzinfo=UTC),
            )
        )
        session.add(
            SeasonSchedule(
                id=schedule_id,
                season_id=season_id,
                kind=SeasonScheduleKind.REGULAR_SEASON,
                status=SeasonScheduleStatus.PUBLISHED,
                version=1,
            )
        )
        await session.flush()
        session.add(
            SeasonScheduleRound(
                id=round_id, schedule_id=schedule_id, round_number=1, label="Week 1"
            )
        )
        await session.flush()
        session.add(
            SeasonMatch(
                id=uuid4(),
                season_id=season_id,
                schedule_id=schedule_id,
                round_id=round_id,
                is_bye=True,
                bye_participant_id=participant_id,
                bye_user_id=player_id,
            )
        )
        # Pre-Week 1 and the round 1 bye pack, saved together under the old rules.
        session.add(
            SeasonCardPoolWeeklyIntakeEntry(
                id=uuid4(),
                season_id=season_id,
                user_id=player_id,
                week_number=1,
                card_printing_id=card_id,
                finish=CardFinish.NONFOIL,
                quantity_delta=28,
                entry_type="player_add",
                created_by_user_id=player_id,
                created_at=datetime(2026, 11, 28, tzinfo=UTC),
            )
        )
        session.add(_pool_entry(season_id, player_id, card_id, CardFinish.NONFOIL, 28))
        session.add(_vault_entry(player_id, card_id, 0, 28))
    return SimpleNamespace(season_id=season_id, player_id=player_id, card_id=card_id)


async def _clear_weekly_add(
    sessionmaker: Any, world: SimpleNamespace, week_number: int, *, saved_copies: int
) -> None:
    async with sessionmaker() as session:
        await vault_services.upsert_weekly_submission(
            session,
            season_id=world.season_id,
            actor_user_id=world.player_id,
            week_number=week_number,
            items=[],
            version=_picks_version({world.card_id: saved_copies}),
        )


async def _bye_player_picks_and_pool(
    sessionmaker: Any, world: SimpleNamespace
) -> tuple[dict[tuple[int, UUID], int], dict[UUID, int]]:
    async with sessionmaker() as session:
        weekly = await session.execute(
            select(
                SeasonCardPoolWeeklyIntakeEntry.week_number,
                SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
                func.sum(SeasonCardPoolWeeklyIntakeEntry.quantity_delta),
            )
            .where(
                SeasonCardPoolWeeklyIntakeEntry.season_id == world.season_id,
                SeasonCardPoolWeeklyIntakeEntry.user_id == world.player_id,
            )
            .group_by(
                SeasonCardPoolWeeklyIntakeEntry.week_number,
                SeasonCardPoolWeeklyIntakeEntry.card_printing_id,
            )
        )
        pool = await session.execute(
            select(SeasonCardPoolEntry.card_printing_id, SeasonCardPoolEntry.quantity).where(
                SeasonCardPoolEntry.season_id == world.season_id,
                SeasonCardPoolEntry.user_id == world.player_id,
            )
        )
        return (
            {(week, card_id): int(total) for week, card_id, total in weekly},
            {card_id: quantity for card_id, quantity in pool},
        )


# Columns today's models read and write that later revisions add: the deck covers (#467) and a
# match's agreed date (#527).
_LATER_COLUMNS = (
    ("profile_decks", "cover_card_printing_id", "uuid"),
    ("season_decks", "cover_card_printing_id", "uuid"),
    ("season_matches", "agreed_match_date", "date"),
)
# The card prices and the price currency (#283), and the Vault finish (#577): every test that
# seeds users, cards or Vault rows with today's models at an older revision needs these.
_PRICE_LATER_COLUMNS = (
    ("card_printings", "price_usd", "numeric(10, 2)"),
    ("card_printings", "price_usd_foil", "numeric(10, 2)"),
    ("card_printings", "price_usd_etched", "numeric(10, 2)"),
    ("card_printings", "price_eur", "numeric(10, 2)"),
    ("card_printings", "price_eur_foil", "numeric(10, 2)"),
    ("card_printings", "price_eur_etched", "numeric(10, 2)"),
    ("users", "price_currency", "varchar(3) NOT NULL DEFAULT 'usd'"),
    ("profile_vault_entries", "finish", "card_finish NOT NULL DEFAULT 'nonfoil'"),
)


async def _set_price_columns(sessionmaker: Any, *, add: bool) -> None:
    await _set_later_columns(sessionmaker, add=add, columns=_PRICE_LATER_COLUMNS)


async def _set_later_columns(
    sessionmaker: Any,
    *,
    add: bool,
    columns: tuple[tuple[str, str, str], ...] | None = None,
) -> None:
    """Adds the later revisions' columns while a test seeds at an older revision with today's
    models, and drops them again before the upgrade adds them."""
    async with sessionmaker() as session:
        for table, column, column_type in columns or (*_LATER_COLUMNS, *_PRICE_LATER_COLUMNS):
            await session.execute(
                text(
                    f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column} {column_type}"
                    if add
                    else f"ALTER TABLE {table} DROP COLUMN IF EXISTS {column}"
                )
            )
        await session.commit()


@pytest.mark.usefixtures("postgres_engine")
def test_bye_picks_migration_waits_for_a_weekly_add_save_that_read_the_picks_in_postgres(
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A Weekly Add save reads the week's picks with a plain SELECT and writes its change later.
    # Had the migration moved the bye pack in between, the save's stale change would land on
    # the old week and leave it below zero (#451). The migration must wait for the save.
    sessionmaker = db_session.get_sessionmaker()
    save_read_the_picks, release = asyncio.Event(), asyncio.Event()
    load_weekly_picks = vault_services._load_weekly_submission_quantities

    async def pause_after_the_first_read(*args: Any, **kwargs: Any) -> Any:
        picks = await load_weekly_picks(*args, **kwargs)
        if not save_read_the_picks.is_set():
            save_read_the_picks.set()
            await release.wait()
        return picks

    monkeypatch.setattr(
        vault_services, "_load_weekly_submission_quantities", pause_after_the_first_read
    )

    # Today's save joins each result's current entry through submission columns the result flow
    # revision adds, after this one (#527); the player has no result, so there is none to join.
    monkeypatch.setattr(vault_services, "_current_entry", false)

    async def no_reopened_weeks(*args: Any, **kwargs: Any) -> dict[UUID, frozenset[int]]:
        return {}

    # The table of reopened weeks comes after this revision too (#871), and none is reopened.
    monkeypatch.setattr(vault_services, "_load_reopened_weeks", no_reopened_weeks)

    async def migration_waits_for_the_picks() -> bool:
        async with sessionmaker() as observer:
            waiting = await observer.scalar(
                text(
                    "SELECT count(*) FROM pg_locks WHERE NOT granted "
                    "AND relation = 'season_card_pool_weekly_intake_entries'::regclass"
                )
            )
            return bool(waiting)

    async def race(world: SimpleNamespace) -> None:
        saving = asyncio.create_task(_clear_weekly_add(sessionmaker, world, 1, saved_copies=28))
        migration: subprocess.Popen[str] | None = None
        try:
            await asyncio.wait_for(save_read_the_picks.wait(), timeout=30)
            migration = subprocess.Popen(
                [sys.executable, "-m", "alembic", "upgrade", _BYE_PICKS_REVISION],
                cwd=BACKEND_ROOT,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            # Until the migration waits for the save, or finishes without waiting.
            for _ in range(600):
                if migration.poll() is not None or await migration_waits_for_the_picks():
                    break
                await asyncio.sleep(0.05)
            else:
                pytest.fail("The migration neither waited for the save nor finished.")
        finally:
            release.set()
            try:
                await saving
            finally:
                if migration is not None:
                    _, stderr = migration.communicate(timeout=120)
                    assert migration.returncode == 0, stderr

    downgraded = _run_alembic("downgrade", _CATCH_UP_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        # Today's code reads columns that come after the bye picks migration (#467, #527):
        # they stand in for the race, and go before the upgrade adds them.
        integration_loop.run_until_complete(_set_later_columns(sessionmaker, add=True))
        world = integration_loop.run_until_complete(_seed_round_one_bye_picks(sessionmaker))
        integration_loop.run_until_complete(race(world))
    finally:
        integration_loop.run_until_complete(_set_later_columns(sessionmaker, add=False))
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr

    picks, pool = integration_loop.run_until_complete(
        _bye_player_picks_and_pool(sessionmaker, world)
    )
    # No week is left below zero, and the weeks add up to the pool: the save cleared all 28
    # cards, so the migration found nothing left to move.
    assert all(quantity >= 0 for quantity in picks.values()), picks
    assert sum(picks.values()) == pool.get(world.card_id, 0)
    assert picks == {(1, world.card_id): 0}
    assert pool == {}


def test_bye_picks_migration_refuses_a_downgrade_that_would_leave_a_week_below_zero(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # The migration moves the bye pack: 14 cards stay in Pre-Week 1 and 14 go to week 2. The
    # player then clears week 2, a -14 save. Taking the move back would leave week 2 at -14,
    # so the downgrade refuses and changes nothing (#451).
    sessionmaker = db_session.get_sessionmaker()

    async def ledger(season_id: UUID) -> set[tuple[UUID, int, int]]:
        async with sessionmaker() as session:
            rows = await session.execute(
                select(
                    SeasonCardPoolWeeklyIntakeEntry.id,
                    SeasonCardPoolWeeklyIntakeEntry.week_number,
                    SeasonCardPoolWeeklyIntakeEntry.quantity_delta,
                ).where(SeasonCardPoolWeeklyIntakeEntry.season_id == season_id)
            )
            return {(row_id, week, quantity) for row_id, week, quantity in rows}

    async def forget_the_season(season_id: UUID) -> None:
        # So no later downgrade in this schema meets this season's below-zero week.
        async with sessionmaker.begin() as session:
            await session.execute(
                delete(SeasonCardPoolWeeklyIntakeEntry).where(
                    SeasonCardPoolWeeklyIntakeEntry.season_id == season_id
                )
            )

    downgraded = _run_alembic("downgrade", _CATCH_UP_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        integration_loop.run_until_complete(_set_later_columns(sessionmaker, add=True))
        world = integration_loop.run_until_complete(_seed_round_one_bye_picks(sessionmaker))
    finally:
        integration_loop.run_until_complete(_set_later_columns(sessionmaker, add=False))
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    try:
        integration_loop.run_until_complete(
            _clear_weekly_add(sessionmaker, world, 2, saved_copies=14)
        )
        picks, pool = integration_loop.run_until_complete(
            _bye_player_picks_and_pool(sessionmaker, world)
        )
        assert picks == {(1, world.card_id): 14, (2, world.card_id): 0}
        assert pool == {world.card_id: 14}
        before = integration_loop.run_until_complete(ledger(world.season_id))

        refused = _run_alembic("downgrade", _CATCH_UP_REVISION)

        assert refused.returncode != 0
        assert "Refusing to undo the bye-pick move" in refused.stderr
        assert integration_loop.run_until_complete(ledger(world.season_id)) == before
        assert (
            integration_loop.run_until_complete(_current_revision(postgres_engine))
            == _alembic_head()
        )
    finally:
        integration_loop.run_until_complete(forget_the_season(world.season_id))


_NOTIFICATION_TYPES_REVISION = "20261204_0039"

# Every title the app has sent as a system notification, and the type it moves to (#272).
_SYSTEM_TITLE_TYPES = {
    "Agreed match time updated": "match_time_updated",
    "Match result confirmed": "match_result",
    "Match result resolved": "match_result",
    "Match result updated": "match_result",
    "Match result reset": "match_result_reset",
    "Match cancelled": "match_cancelled",
    "Playoff bracket generated": "playoffs",
    "Playoff seeds adjusted": "playoffs",
    "Playoff bracket published": "playoffs",
    "Playoffs approved": "playoffs",
    "Playoff approval reopened": "playoffs",
    "Season reopened": "playoffs",
    "Season finalized": "season_finalized",
    "Pack totals changed": "season_settings_updated",
}


def test_notification_types_migration_relabels_system_notifications_by_title(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # Each system notification the app sent before #272 moves to its own type by its exact
    # title. Any other title stays system, and a row of another type keeps its type. The
    # downgrade turns the new types back into system; upgrading again moves them again.
    # A rules notice that 0035's downgrade left as system moves back to season_rules_updated,
    # and keeps it on the downgrade, since code at 0038 already reads that type.
    sessionmaker = db_session.get_sessionmaker()
    migration = _alembic_scripts().get_revision(_NOTIFICATION_TYPES_REVISION)
    assert migration is not None
    assert migration.down_revision == _BYE_PICKS_REVISION
    user_id = uuid4()
    titled = {uuid4(): title for title in _SYSTEM_TITLE_TYPES}
    unknown_id, invite_id, rules_id = uuid4(), uuid4(), uuid4()

    async def seed() -> None:
        async with sessionmaker.begin() as session:
            await _insert_players(session, user_id)
            rows = [
                *((row_id, "system", title) for row_id, title in titled.items()),
                (unknown_id, "system", "Welcome to the league"),
                # A season invite that happens to carry a system title keeps its type.
                (invite_id, "season_invite", "Match cancelled"),
                (rules_id, "system", "Season rules updated"),
            ]
            for row_id, kind, title in rows:
                await session.execute(
                    text(
                        "INSERT INTO notifications (id, user_id, type, title)"
                        " VALUES (:id, :user_id, CAST(:type AS notification_type), :title)"
                    ),
                    {"id": row_id, "user_id": user_id, "type": kind, "title": title},
                )

    async def types() -> dict[UUID, str]:
        async with postgres_engine.connect() as connection:
            rows = await connection.execute(
                text("SELECT id, type::text FROM notifications WHERE user_id = :user_id"),
                {"user_id": user_id},
            )
            return {row_id: kind for row_id, kind in rows}

    relabeled = {
        **{row_id: _SYSTEM_TITLE_TYPES[title] for row_id, title in titled.items()},
        unknown_id: "system",
        invite_id: "season_invite",
        rules_id: "season_rules_updated",
    }
    as_before = {
        **{row_id: "system" for row_id in titled},
        unknown_id: "system",
        invite_id: "season_invite",
        rules_id: "season_rules_updated",
    }

    downgraded = _run_alembic("downgrade", _BYE_PICKS_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        integration_loop.run_until_complete(_set_price_columns(sessionmaker, add=True))
        integration_loop.run_until_complete(seed())
    finally:
        integration_loop.run_until_complete(_set_price_columns(sessionmaker, add=False))
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert integration_loop.run_until_complete(types()) == relabeled

    downgraded = _run_alembic("downgrade", _BYE_PICKS_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr
    try:
        assert integration_loop.run_until_complete(types()) == as_before
    finally:
        rerun = _run_alembic("upgrade", "head")
    assert rerun.returncode == 0, rerun.stderr
    assert integration_loop.run_until_complete(types()) == relabeled


_DECK_COVERS_REVISION = "20261207_0042"
_AGREED_DATE_REVISION = "20261207_0043"


async def _set_agreed(
    sessionmaker: Any, match_id: UUID, *, on: date | None, at: datetime | None
) -> None:
    async with sessionmaker.begin() as session:
        await session.execute(
            text(
                "UPDATE season_matches SET agreed_match_date = :on, agreed_match_time_at = :at "
                "WHERE id = :id"
            ),
            {"id": match_id, "on": on, "at": at},
        )


async def _agreed_dates(sessionmaker: Any, match_ids: Collection[UUID]) -> dict[UUID, date | None]:
    async with sessionmaker() as session:
        rows = await session.execute(
            text("SELECT id, agreed_match_date FROM season_matches WHERE id = ANY(:ids)"),
            {"ids": list(match_ids)},
        )
        return {match_id: agreed_on for match_id, agreed_on in rows}


def test_agreed_date_migration_fills_dates_from_times_and_the_downgrade_drops_the_column(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # A time saved before the agreed date existed gets its New York date (D-155): 1:00 AM UTC on
    # Jun 3 is Jun 2 in New York. A match with no time gets no date.
    migration = _alembic_scripts().get_revision(_AGREED_DATE_REVISION)
    assert migration is not None
    assert migration.down_revision == _DECK_COVERS_REVISION
    sessionmaker = db_session.get_sessionmaker()
    world = integration_loop.run_until_complete(_seed_catch_up_season(sessionmaker))
    timed, untimed = world.match_ids[2], world.match_ids[3]
    integration_loop.run_until_complete(
        _set_agreed(sessionmaker, timed, on=None, at=datetime(2099, 6, 3, 1, 0, tzinfo=UTC))
    )

    downgraded = _run_alembic("downgrade", _DECK_COVERS_REVISION)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert integration_loop.run_until_complete(
        _agreed_dates(sessionmaker, (timed, untimed))
    ) == {timed: date(2099, 6, 2), untimed: None}

    # Every date has its time, so the downgrade loses nothing and drops the column.
    downgraded = _run_alembic("downgrade", _DECK_COVERS_REVISION)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr


def test_agreed_date_downgrade_waits_for_and_refuses_an_uncommitted_date_only_agreement(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    # The downgrade locks the table before it checks (AID-431): a date saved without a time while
    # it runs is seen once committed, and the downgrade refuses instead of losing it (D-146).
    sessionmaker = db_session.get_sessionmaker()
    world = integration_loop.run_until_complete(_seed_catch_up_season(sessionmaker))
    match_id = world.match_ids[2]
    # Later revisions come off first, so the refusal leaves this one current.
    at_revision = _run_alembic("downgrade", _AGREED_DATE_REVISION)
    assert at_revision.returncode == 0, at_revision.stderr

    async def downgrade_while_the_date_is_uncommitted() -> tuple[int, str]:
        async with sessionmaker() as writer:
            await writer.execute(
                text("UPDATE season_matches SET agreed_match_date = :on WHERE id = :id"),
                {"id": match_id, "on": date(2099, 6, 2)},
            )
            migration = subprocess.Popen(
                [sys.executable, "-m", "alembic", "downgrade", _DECK_COVERS_REVISION],
                cwd=BACKEND_ROOT,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            try:
                await _wait_for_a_blocked_connection(sessionmaker)
                await writer.commit()
                _, stderr = migration.communicate(timeout=120)
            finally:
                if migration.poll() is None:
                    migration.kill()
                    migration.communicate()
        return migration.returncode, stderr

    try:
        returncode, stderr = integration_loop.run_until_complete(
            downgrade_while_the_date_is_uncommitted()
        )

        assert returncode != 0
        assert "Refusing to drop season_matches.agreed_match_date" in stderr
        assert integration_loop.run_until_complete(_current_revision(postgres_engine)) == (
            _AGREED_DATE_REVISION
        )
        assert integration_loop.run_until_complete(_agreed_dates(sessionmaker, (match_id,))) == {
            match_id: date(2099, 6, 2)
        }
    finally:
        # A date-only agreement left behind would refuse every later downgrade in this module.
        integration_loop.run_until_complete(_set_agreed(sessionmaker, match_id, on=None, at=None))
        restored = _run_alembic("upgrade", "head")
    assert restored.returncode == 0, restored.stderr


_PRICES_REVISION = "20261208_0044"
_PRICE_COLUMNS = (
    "price_eur",
    "price_eur_etched",
    "price_eur_foil",
    "price_usd",
    "price_usd_etched",
    "price_usd_foil",
)


async def _price_columns(engine: AsyncEngine) -> list[tuple[Any, ...]]:
    async with engine.connect() as connection:
        result = await connection.execute(
            text(
                """
                SELECT table_name, column_name, data_type, is_nullable, column_default,
                       character_maximum_length, numeric_precision, numeric_scale
                FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND (
                    (table_name = 'users' AND column_name = 'price_currency')
                    OR (table_name = 'card_printings' AND column_name LIKE 'price\\_%')
                  )
                ORDER BY table_name, column_name
                """
            )
        )
        return [tuple(row) for row in result]


def test_prices_migration_adds_the_price_and_currency_columns_and_the_downgrade_drops_them(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    migration = _alembic_scripts().get_revision(_PRICES_REVISION)
    assert migration is not None
    before_migration = migration.down_revision
    assert isinstance(before_migration, str)
    user_id = uuid4()
    added = [
        *(("card_printings", name, "numeric", "YES", None, None, 10, 2) for name in _PRICE_COLUMNS),
        ("users", "price_currency", "character varying", "NO", "'usd'::character varying", 3)
        + (None, None),
    ]

    def columns() -> list[tuple[Any, ...]]:
        return integration_loop.run_until_complete(_price_columns(postgres_engine))

    async def set_currency(value: str) -> None:
        async with sessionmaker.begin() as session:
            await session.execute(
                text("UPDATE users SET price_currency = :value WHERE id = :id"),
                {"id": user_id, "value": value},
            )

    async def seed_a_eur_account() -> None:
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=user_id,
                    email=f"price-{user_id.hex[:8]}@example.test",
                    username=f"price{user_id.hex[:8]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                )
            )
        await set_currency("eur")
        # Only usd and eur are stored, whatever writes the row.
        with pytest.raises(IntegrityError, match="users_price_currency_ck"):
            await set_currency("gbp")

    async def stored_currency() -> str | None:
        async with sessionmaker() as session:
            return cast(
                str | None,
                await session.scalar(
                    text("SELECT price_currency FROM users WHERE id = :id"), {"id": user_id}
                ),
            )

    assert columns() == added
    integration_loop.run_until_complete(seed_a_eur_account())
    downgraded = _run_alembic("downgrade", before_migration)
    try:
        assert downgraded.returncode == 0, downgraded.stderr
        assert columns() == []
    finally:
        upgraded = _run_alembic("upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert columns() == added
    # An account from before the migration gets USD, with no backfill of card prices.
    assert integration_loop.run_until_complete(stored_currency()) == "usd"


class PricedScryfallClient(EmptyScryfallClient):
    def __init__(self, prices: dict[str, object]) -> None:
        self.prices = prices

    async def fetch_sets(self) -> list[dict[str, object]]:
        return [dict(_PRICED_SET)]

    async def iter_default_cards(self, download_uri: str) -> AsyncIterator[dict[str, object]]:
        yield {**_PRICED_CARD, "prices": self.prices}


_PRICED_SET: dict[str, object] = {
    "id": str(uuid4()),
    "code": "zpr",
    "name": "Priced Set",
    "set_type": "expansion",
    "released_at": "2026-12-01",
    "card_count": 1,
    "digital": False,
}
_PRICED_CARD: dict[str, object] = {
    "id": str(uuid4()),
    "oracle_id": str(uuid4()),
    "set": "zpr",
    "name": "Priced Card",
    "lang": "en",
    "collector_number": "1",
    "rarity": "common",
    "layout": "normal",
    "games": ["paper"],
    "finishes": ["nonfoil", "foil"],
    "digital": False,
    "oversized": False,
    "promo": False,
    "set_type": "expansion",
}


def test_postgres_sync_stores_prices_updates_them_and_rewrites_no_unchanged_price(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    sessionmaker = db_session.get_sessionmaker()
    card_id = UUID(str(_PRICED_CARD["id"]))

    async def run_sync(prices: dict[str, object]) -> tuple[int, tuple[Any, ...]]:
        async with postgres_engine.connect() as lock_connection:
            async with sessionmaker() as db:
                run = await sync_scryfall_cards(
                    db,
                    client=PricedScryfallClient(prices),
                    lock=PostgresScryfallSyncLock(lock_connection),
                )
        assert run.status is ScryfallSyncRunStatus.SUCCEEDED, run.safe_error_summary
        async with sessionmaker() as db:
            card = (
                await db.scalars(select(CardPrinting).where(CardPrinting.scryfall_id == card_id))
            ).one()
            stored = (
                card.price_usd,
                card.price_usd_foil,
                card.price_usd_etched,
                card.price_eur,
                card.price_eur_foil,
                card.price_eur_etched,
            )
        return run.cards_upserted_count, stored

    async def check_prices() -> None:
        first: dict[str, object] = {
            "usd": "1.5",
            "usd_foil": "12.349",
            "eur": "0.07",
            "eur_foil": None,
        }
        assert await run_sync(first) == (
            1,
            (Decimal("1.50"), Decimal("12.35"), None, Decimal("0.07"), None, None),
        )
        # The same prices read back from Postgres compare equal, so the row isn't written again.
        assert (await run_sync(first))[0] == 0
        assert await run_sync({"usd": "99999999.99", "eur_etched": "3", "usd_foil": "junk"}) == (
            1,
            (Decimal("99999999.99"), None, None, None, None, Decimal("3.00")),
        )

    integration_loop.run_until_complete(check_prices())


def test_a_new_account_shows_prices_in_usd_until_the_profile_saves_eur(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
) -> None:
    async def check_database() -> None:
        sessionmaker = db_session.get_sessionmaker()
        user_id = uuid4()
        async with sessionmaker.begin() as session:
            session.add(
                User(
                    id=user_id,
                    email=f"cur-{user_id.hex[:8]}@example.test",
                    username=f"cur{user_id.hex[:8]}",
                    password_hash="integration-only",
                    status=UserStatus.ACTIVE,
                    email_verified_at=datetime(2026, 12, 8, tzinfo=UTC),
                )
            )

        async with sessionmaker() as session:
            view = await profile_services.get_profile(session, user_id=user_id, settings=Settings())
            assert view.user.price_currency == "usd"

        for _ in range(2):
            async with sessionmaker() as session:
                view = await profile_services.update_profile(
                    session, user_id=user_id, settings=Settings(), price_currency="eur"
                )
                assert view.user.price_currency == "eur"

        async with sessionmaker() as session:
            stored = await session.scalar(select(User.price_currency).where(User.id == user_id))
            audits = (
                await session.scalars(
                    select(AuditLog.metadata_json).where(
                        AuditLog.action == "user.profile_update",
                        AuditLog.actor_user_id == user_id,
                    )
                )
            ).all()
        assert stored == "eur"
        # Saving the same currency twice audits once.
        assert audits == [{"price_currency": {"before": "usd", "after": "eur"}}]

    integration_loop.run_until_complete(check_database())
