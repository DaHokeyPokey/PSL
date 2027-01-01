"""The 30 Dec audit's Vault checks, on the dev clone's real data and always rolled back (#950).

Run by hand before each `main` promotion; see tests/devclone/conftest.py.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import pytest
from pydantic import SecretStr
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.vault import profile_vault
from app.modules.vault.models import ProfileVaultEntry
from tests.support.devclone import expected_vault_deletes, rolled_back_session

pytestmark = pytest.mark.devclone

# The rows a Vault save sees: it never loads a row with no copies left.
_VISIBLE = (ProfileVaultEntry.personal_quantity + ProfileVaultEntry.season_floor_quantity) > 0


@contextmanager
def _statements(session_connection: Any) -> Iterator[list[str]]:
    ran: list[str] = []

    def record(_connection: Any, _cursor: Any, statement: str, *_: Any) -> None:
        ran.append(statement)

    event.listen(session_connection, "before_cursor_execute", record)
    try:
        yield ran
    finally:
        event.remove(session_connection, "before_cursor_execute", record)


async def _biggest_vault_owner(session: AsyncSession) -> uuid.UUID:
    owner = await session.scalar(
        select(ProfileVaultEntry.user_id)
        .where(_VISIBLE)
        .group_by(ProfileVaultEntry.user_id)
        .order_by(func.count().desc(), ProfileVaultEntry.user_id)
        .limit(1)
    )
    if owner is None:
        pytest.skip("The dev clone has no Vault rows.")
    return owner


async def _rows(session: AsyncSession, owner: uuid.UUID, *conditions: Any) -> int:
    count = await session.scalar(
        select(func.count()).where(ProfileVaultEntry.user_id == owner, *conditions)
    )
    return int(count or 0)


def _vault_rows(items: list[Any]) -> list[tuple[object, ...]]:
    return [
        (
            item.card.id,
            item.entry.finish,
            item.entry.personal_quantity,
            item.entry.season_floor_quantity,
        )
        for item in items
    ]


async def _empty_the_biggest_vault(database_url: SecretStr, schema: str) -> None:
    async with rolled_back_session(database_url, schema) as session:
        owner = await _biggest_vault_owner(session)
        # Emptying deletes the visible rows with only the player's own copies; a row with season
        # copies stays, at 0 of their own.
        removable = await _rows(
            session,
            owner,
            ProfileVaultEntry.personal_quantity > 0,
            ProfileVaultEntry.season_floor_quantity == 0,
        )
        if removable == 0:
            pytest.skip("The biggest real Vault holds only season copies.")
        kept = await _rows(session, owner, ProfileVaultEntry.season_floor_quantity > 0)
        vault = await profile_vault.get_profile_vault(session, user_id=owner)
        connection = (await session.connection()).sync_connection

        with _statements(connection) as ran:
            emptied = await profile_vault.save_profile_vault(
                session, user_id=owner, items=[], vault_version=vault.version
            )

        deletes = sum(statement.lstrip().upper().startswith("DELETE") for statement in ran)
        remaining = await _rows(session, owner, _VISIBLE)
    # One DELETE per 30,000 rows; one per row took 90 s for 5,000 (#918).
    assert (deletes, remaining, len(emptied.items)) == (
        expected_vault_deletes(removable),
        kept,
        kept,
    )


def test_emptying_the_biggest_real_vault_deletes_its_rows_in_batches(
    devclone_target: tuple[SecretStr, str],
) -> None:
    asyncio.run(_empty_the_biggest_vault(*devclone_target))


async def _resave_the_biggest_vault(database_url: SecretStr, schema: str) -> None:
    async with rolled_back_session(database_url, schema) as session:
        owner = await _biggest_vault_owner(session)
        vault = await profile_vault.get_profile_vault(session, user_id=owner)
        items = [
            profile_vault.ProfileVaultSaveItem(
                card_printing_id=item.card.id,
                finish=item.entry.finish,
                personal_quantity=item.entry.personal_quantity,
            )
            for item in vault.items
        ]
        connection = (await session.connection()).sync_connection

        with _statements(connection) as ran:
            saved = await profile_vault.save_profile_vault(
                session, user_id=owner, items=items, vault_version=vault.version
            )

        again = await profile_vault.get_profile_vault(session, user_id=owner)
    writes = [
        statement
        for statement in ran
        if statement.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))
    ]
    # Rows over 10,000 copies are refused here while #933 is open.
    assert writes == []
    assert _vault_rows(saved.items) == _vault_rows(again.items) == _vault_rows(vault.items)
    assert again.version == vault.version


def test_saving_the_biggest_real_vault_unchanged_writes_nothing_and_reads_back_the_same(
    devclone_target: tuple[SecretStr, str],
) -> None:
    asyncio.run(_resave_the_biggest_vault(*devclone_target))
