"""PostgreSQL coverage of profile picture changes that overlap (#819, AID-840).

An upload and a removal lock the player's row before they read which file to retire, so the later
of two overlapping changes retires the earlier one's file. Once both finish, the only file left
for the player is the stored one.

test_postgres.py drops the schema when its module finishes, so this module migrates it again
first, then drops it the same way when it finishes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from io import BytesIO
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.config import Settings
from app.db import session as db_session
from app.modules.profile import services as profile_services
from app.modules.users.models import User
from tests.integration.test_postgres import _drop_test_schema, _run_alembic, _test_schema
from tests.integration.test_postgres_deck_rename import _race, _seed, _user
from tests.integration.test_postgres_racing_inserts import _hold_the_first

pytestmark = pytest.mark.integration

_AUDIT_ACTIONS = {"upload": "user.avatar_upload", "remove": "user.avatar_remove"}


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
    migrated = _run_alembic("upgrade", "head")
    assert migrated.returncode == 0, migrated.stderr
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


def _png() -> bytes:
    output = BytesIO()
    Image.new("RGB", (96, 96), (255, 0, 0)).save(output, format="PNG")
    return output.getvalue()


async def _change_in(db: AsyncSession, change: str, user_id: UUID, storage: Path) -> Any:
    # The sign-in check reads the player in the request's session first, so the session holds the
    # path from before any wait. The name keeps the row in the session, which holds it weakly.
    signed_in = await db.get_one(User, user_id)
    settings = Settings(profile_avatar_storage_dir=storage)
    if change == "remove":
        return await profile_services.remove_avatar(db, user_id=signed_in.id, settings=settings)
    return await profile_services.upload_avatar(
        db,
        user_id=signed_in.id,
        settings=settings,
        data=_png(),
        declared_content_type="image/png",
    )


async def _change(change: str, user_id: UUID, storage: Path) -> Any:
    async with db_session.get_sessionmaker()() as db:
        return await _change_in(db, change, user_id, storage)


async def _player_with_a_picture(storage: Path) -> UUID:
    player = _user()
    await _seed(player)
    await _change("upload", player.id, storage)
    return player.id


async def _stored_path(user_id: UUID) -> str | None:
    async with db_session.get_sessionmaker()() as db:
        return await db.scalar(select(User.avatar_path).where(User.id == user_id))


def _files(storage: Path) -> list[str]:
    return [file.name for file in storage.iterdir()]


@pytest.mark.parametrize(
    ("first", "second"),
    [("upload", "upload"), ("upload", "remove"), ("remove", "upload")],
)
def test_overlapping_picture_changes_leave_only_the_stored_picture(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    first: str,
    second: str,
) -> None:
    async def scenario() -> None:
        player_id = await _player_with_a_picture(tmp_path)
        held = _hold_the_first(monkeypatch, profile_services, _AUDIT_ACTIONS[first])

        outcomes = await _race(
            _change(first, player_id, tmp_path), _change(second, player_id, tmp_path), held
        )

        for outcome in outcomes:
            assert isinstance(outcome, profile_services.ProfileView), outcome
        stored = await _stored_path(player_id)
        assert (stored is None) == (second == "remove")
        assert _files(tmp_path) == ([] if stored is None else [stored])

    integration_loop.run_until_complete(scenario())


@pytest.mark.parametrize("failing_step", ["commit", "profile read"])
@pytest.mark.parametrize("second", ["upload", "remove"])
def test_a_picture_change_overlapping_a_failed_upload_leaves_only_the_stored_picture(
    postgres_engine: AsyncEngine,
    integration_loop: asyncio.AbstractEventLoop,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    failing_step: str,
    second: str,
) -> None:
    async def failing_upload(player_id: UUID) -> Any:
        async with db_session.get_sessionmaker()() as db:
            build_profile_view = profile_services._build_profile_view

            async def fail() -> None:
                raise RuntimeError("commit failed")

            async def fail_for_this_upload(view_db: Any, **kwargs: Any) -> Any:
                if view_db is db:
                    raise RuntimeError("profile read failed")
                return await build_profile_view(view_db, **kwargs)

            if failing_step == "commit":
                monkeypatch.setattr(db, "commit", fail)
            else:
                monkeypatch.setattr(profile_services, "_build_profile_view", fail_for_this_upload)
            return await _change_in(db, "upload", player_id, tmp_path)

    async def scenario() -> None:
        player_id = await _player_with_a_picture(tmp_path)
        held = _hold_the_first(monkeypatch, profile_services, "user.avatar_upload")

        failed, changed = await _race(
            failing_upload(player_id), _change(second, player_id, tmp_path), held
        )

        assert isinstance(failed, RuntimeError), failed
        assert str(failed) == f"{failing_step} failed"
        assert isinstance(changed, profile_services.ProfileView), changed
        stored = await _stored_path(player_id)
        assert (stored is None) == (second == "remove")
        assert _files(tmp_path) == ([] if stored is None else [stored])

    integration_loop.run_until_complete(scenario())
