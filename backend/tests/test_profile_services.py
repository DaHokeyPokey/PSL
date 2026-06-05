from __future__ import annotations

import asyncio
import uuid
import zlib
from datetime import UTC, datetime
from pathlib import Path
from struct import pack
from typing import cast

import pytest

from app.core.config import Settings
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.profile import services as profile_services
from app.modules.profile.models import Title
from app.modules.users.models import User, UserStatus
from app.modules.vault import models as vault_models


class FakeScalarResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values

    def first(self) -> object | None:
        return self._values[0] if self._values else None


class FakeExecuteResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self._values)


class FakeSession:
    def __init__(self, execute_results: list[list[object]] | None = None) -> None:
        self.execute_results = execute_results or []
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def execute(self, statement: object) -> FakeExecuteResult:
        del statement
        if not self.execute_results:
            return FakeExecuteResult([])
        return FakeExecuteResult(self.execute_results.pop(0))

    async def flush(self) -> None:
        self.flush_count += 1

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


def make_user() -> User:
    return User(
        id=uuid.uuid4(),
        email="player@example.com",
        username="player",
        display_name="Player",
        password_hash="$argon2id$hash",
        status=UserStatus.ACTIVE,
        email_verified_at=datetime(2026, 6, 3, 12, 0, tzinfo=UTC),
    )


def make_set_record(*, code: str = "dmu", name: str = "Dominaria United") -> ScryfallSet:
    return ScryfallSet(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        code=code,
        name=name,
        set_type="expansion",
        is_allowed_for_beta=True,
    )


def make_card_printing(
    set_id: uuid.UUID,
    *,
    name: str,
    collector_number: str,
) -> CardPrinting:
    return CardPrinting(
        id=uuid.uuid4(),
        scryfall_id=uuid.uuid4(),
        set_id=set_id,
        name=name,
        search_name=name.casefold(),
        collector_number=collector_number,
        image_uris={"small": "https://example.com/card.png"},
        finishes=["nonfoil", "foil"],
        is_allowed_for_beta=True,
    )


def make_profile_vault_entry(
    *,
    user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    personal_quantity: int,
    season_floor_quantity: int,
) -> object:
    entry_cls = getattr(vault_models, "ProfileVaultEntry")
    return entry_cls(
        id=uuid.uuid4(),
        user_id=user_id,
        card_printing_id=card_printing_id,
        personal_quantity=personal_quantity,
        season_floor_quantity=season_floor_quantity,
        created_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
        updated_at=datetime(2026, 6, 4, 12, 0, tzinfo=UTC),
    )


def make_profile_view(user: User) -> profile_services.ProfileView:
    return profile_services.ProfileView(
        user=user,
        available_titles=(),
        selected_title=None,
        avatar_url=None,
        current_season=profile_services.CurrentSeasonSummary(
            state="none",
            message="No active season",
        ),
        league_stats=profile_services.LeagueStatsSummary(),
        playoff_stats=profile_services.PlayoffStatsSummary(),
        vault_summary=profile_services.VaultSummary(),
    )


def make_png(width: int, height: int) -> bytes:
    def chunk(tag: bytes, payload: bytes) -> bytes:
        return (
            len(payload).to_bytes(4, "big")
            + tag
            + payload
            + zlib.crc32(tag + payload).to_bytes(4, "big")
        )

    raw_rows = b"".join(b"\x00" + (b"\x00\x00\x00\xff" * width) for _ in range(height))
    header = b"\x89PNG\r\n\x1a\n"
    ihdr = pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(raw_rows)
    return header + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def test_inspect_avatar_upload_accepts_valid_png() -> None:
    inspection = profile_services.inspect_avatar_upload(
        data=make_png(64, 64),
        declared_content_type="image/png",
    )

    assert inspection.extension == "png"
    assert inspection.content_type == "image/png"
    assert (inspection.width, inspection.height) == (64, 64)


def test_inspect_avatar_upload_rejects_too_small_image() -> None:
    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        profile_services.inspect_avatar_upload(
            data=make_png(16, 16),
            declared_content_type="image/png",
        )

    assert exc_info.value.code == "avatar_too_small"


def test_update_profile_changes_username_and_selected_title(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    title = Title(id=uuid.uuid4(), slug="champion", name="Champion")
    db = FakeSession(execute_results=[[], [title]])
    settings = Settings()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    async def fake_build_profile_view(
        *args: object,
        **kwargs: object,
    ) -> profile_services.ProfileView:
        del args, kwargs
        return make_profile_view(user)

    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)
    monkeypatch.setattr(profile_services, "_build_profile_view", fake_build_profile_view)

    result = asyncio.run(
        profile_services.update_profile(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            settings=settings,
            username="PlayerOne",
            selected_title_id=title.id,
            update_username=True,
            update_selected_title=True,
            request_id="req-123",
        )
    )

    assert result.user.username == "PlayerOne"
    assert user.selected_title_id == title.id
    assert db.commit_count == 1
    assert db.rollback_count == 0


def test_update_profile_rejects_unassigned_title(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    db = FakeSession(execute_results=[[]])

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)

    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        asyncio.run(
            profile_services.update_profile(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                settings=Settings(),
                selected_title_id=uuid.uuid4(),
                update_selected_title=True,
            )
        )

    assert exc_info.value.code == "title_not_assigned"
    assert db.rollback_count == 1


def test_get_avatar_file_uses_saved_avatar_path(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    avatar_file = tmp_path / "avatar.png"
    avatar_file.write_bytes(make_png(64, 64))
    user = make_user()
    user.avatar_path = avatar_file.name
    db = FakeSession()

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        del args, kwargs
        return user

    settings = Settings(profile_avatar_storage_dir=tmp_path)
    monkeypatch.setattr(profile_services, "_load_user", fake_load_user)

    path, content_type = asyncio.run(
        profile_services.get_avatar_file(
            cast(profile_services.ProfileDbSession, db),
            user_id=uuid.uuid4(),
            settings=settings,
        )
    )

    assert path == avatar_file
    assert content_type == "image/png"


def test_get_profile_vault_returns_saved_items_with_total_quantities() -> None:
    user = make_user()
    set_record = make_set_record()
    card = make_card_printing(
        set_record.id,
        name="Llanowar Stalker",
        collector_number="168",
    )
    entry = make_profile_vault_entry(
        user_id=user.id,
        card_printing_id=card.id,
        personal_quantity=2,
        season_floor_quantity=1,
    )
    db = FakeSession(execute_results=[[user], [(entry, card, set_record)]])

    get_profile_vault = getattr(profile_services, "get_profile_vault")
    result = asyncio.run(
        get_profile_vault(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
        )
    )

    assert result.owner.id == user.id
    assert len(result.items) == 1
    assert result.items[0].entry.personal_quantity == 2
    assert result.items[0].entry.season_floor_quantity == 1
    assert result.items[0].total_quantity == 3


def test_save_profile_vault_replaces_personal_quantities_and_preserves_floor(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    removed_set = make_set_record(code="one", name="Phyrexia: All Will Be One")
    kept_set = make_set_record(code="bro", name="The Brothers' War")
    added_set = make_set_record(code="mom", name="March of the Machine")
    removed_card = make_card_printing(
        removed_set.id,
        name="Mandible Justiciar",
        collector_number="21",
    )
    kept_card = make_card_printing(
        kept_set.id,
        name="Thopter Architect",
        collector_number="69",
    )
    added_card = make_card_printing(
        added_set.id,
        name="Halo Hopper",
        collector_number="260",
    )
    removed_entry = make_profile_vault_entry(
        user_id=user.id,
        card_printing_id=removed_card.id,
        personal_quantity=2,
        season_floor_quantity=0,
    )
    kept_entry = make_profile_vault_entry(
        user_id=user.id,
        card_printing_id=kept_card.id,
        personal_quantity=0,
        season_floor_quantity=2,
    )
    db = FakeSession(
        execute_results=[
            [user],
            [
                (removed_entry, removed_card, removed_set),
                (kept_entry, kept_card, kept_set),
            ],
            [(added_card, added_set)],
        ]
    )

    async def fake_write_audit_event(*args: object, **kwargs: object) -> None:
        del args, kwargs

    monkeypatch.setattr(profile_services, "write_audit_event", fake_write_audit_event)

    save_item_cls = getattr(profile_services, "ProfileVaultSaveItem")
    save_profile_vault = getattr(profile_services, "save_profile_vault")
    result = asyncio.run(
        save_profile_vault(
            cast(profile_services.ProfileDbSession, db),
            user_id=user.id,
            items=[
                save_item_cls(card_printing_id=kept_card.id, personal_quantity=0),
                save_item_cls(card_printing_id=added_card.id, personal_quantity=1),
            ],
            request_id="req-456",
        )
    )

    assert db.commit_count == 1
    items_by_card_id = {item.card.id: item for item in result.items}
    assert set(items_by_card_id) == {kept_card.id, added_card.id}
    assert items_by_card_id[kept_card.id].entry.personal_quantity == 0
    assert items_by_card_id[kept_card.id].entry.season_floor_quantity == 2
    assert items_by_card_id[kept_card.id].total_quantity == 2
    assert items_by_card_id[added_card.id].entry.personal_quantity == 1
    assert items_by_card_id[added_card.id].entry.season_floor_quantity == 0
    assert items_by_card_id[added_card.id].total_quantity == 1


def test_save_profile_vault_audits_failed_duplicate_card_save() -> None:
    user = make_user()
    db = FakeSession(execute_results=[[user]])

    save_item_cls = getattr(profile_services, "ProfileVaultSaveItem")
    save_profile_vault = getattr(profile_services, "save_profile_vault")
    card_id = uuid.uuid4()

    with pytest.raises(profile_services.ProfileValidationError) as exc_info:
        asyncio.run(
            save_profile_vault(
                cast(profile_services.ProfileDbSession, db),
                user_id=user.id,
                items=[
                    save_item_cls(card_printing_id=card_id, personal_quantity=1),
                    save_item_cls(card_printing_id=card_id, personal_quantity=2),
                ],
                request_id="req-789",
            )
        )

    audit_logs = [item for item in db.added if isinstance(item, AuditLog)]
    assert exc_info.value.code == "duplicate_profile_vault_card"
    assert db.commit_count == 1
    assert db.rollback_count == 1
    assert len(audit_logs) == 1
    assert audit_logs[0].action == "user.profile_vault_save"
    assert audit_logs[0].outcome is AuditOutcome.FAILED
    assert audit_logs[0].actor_user_id == user.id
    assert audit_logs[0].resource_type == "user"
    assert audit_logs[0].resource_id == user.id
    assert audit_logs[0].request_id == "req-789"
    assert audit_logs[0].metadata_json == {
        "reason": "duplicate_profile_vault_card",
        "item_count": 2,
    }
