from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol, cast

from sqlalchemy import delete, select

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.users.models import User
from app.modules.vault.models import ProfileVaultEntry


class ProfileVaultDbSession(Protocol):
    def add(self, value: object) -> None:
        pass

    async def execute(self, statement: Any) -> Any:
        pass

    async def flush(self) -> None:
        pass

    async def commit(self) -> None:
        pass

    async def rollback(self) -> None:
        pass


@dataclass(frozen=True)
class ProfileVaultSaveItem:
    card_printing_id: uuid.UUID
    personal_quantity: int


@dataclass(frozen=True)
class ProfileVaultEntryResult:
    entry: ProfileVaultEntry
    card: CardPrinting
    set_record: ScryfallSet

    @property
    def total_quantity(self) -> int:
        return profile_vault_total_quantity(self.entry)


@dataclass(frozen=True)
class ProfileVaultResult:
    owner: User
    items: list[ProfileVaultEntryResult]


class ProfileVaultServiceError(Exception):
    def __init__(
        self,
        *,
        status_code: int,
        code: str,
        message: str,
        details: dict[str, object] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


class ProfileVaultNotFoundError(ProfileVaultServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="profile_not_found",
            message="Profile not found.",
        )


class ProfileVaultValidationError(ProfileVaultServiceError):
    def __init__(
        self,
        *,
        code: str,
        message: str,
        details: dict[str, object] | None = None,
    ) -> None:
        super().__init__(status_code=422, code=code, message=message, details=details)


def profile_vault_total_quantity(entry: ProfileVaultEntry) -> int:
    return entry.personal_quantity + entry.season_floor_quantity


async def _load_user(db: ProfileVaultDbSession, *, user_id: uuid.UUID) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id))
    return cast(User | None, result.scalars().first())


async def _load_profile_vault_card_and_set(
    db: ProfileVaultDbSession,
    *,
    card_printing_id: uuid.UUID,
) -> tuple[CardPrinting, ScryfallSet] | None:
    result = await db.execute(
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(
            CardPrinting.id == card_printing_id,
            CardPrinting.is_allowed_for_beta.is_(True),
            ScryfallSet.is_allowed_for_beta.is_(True),
        )
    )
    rows = cast(list[tuple[CardPrinting, ScryfallSet]], result.all())
    return rows[0] if rows else None


async def _load_profile_vault_results(
    db: ProfileVaultDbSession,
    *,
    user_id: uuid.UUID,
) -> list[ProfileVaultEntryResult]:
    result = await db.execute(
        select(ProfileVaultEntry, CardPrinting, ScryfallSet)
        .join(CardPrinting, ProfileVaultEntry.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(
            ProfileVaultEntry.user_id == user_id,
            (ProfileVaultEntry.personal_quantity + ProfileVaultEntry.season_floor_quantity) > 0,
        )
        .order_by(CardPrinting.search_name.asc(), CardPrinting.collector_number.asc())
    )
    rows = cast(list[tuple[ProfileVaultEntry, CardPrinting, ScryfallSet]], result.all())
    return [
        ProfileVaultEntryResult(entry=entry, card=card, set_record=set_record)
        for entry, card, set_record in rows
    ]


async def get_profile_vault(
    db: ProfileVaultDbSession,
    *,
    user_id: uuid.UUID,
) -> ProfileVaultResult:
    user = await _load_user(db, user_id=user_id)
    if user is None:
        raise ProfileVaultNotFoundError()
    return ProfileVaultResult(
        owner=user,
        items=await _load_profile_vault_results(db, user_id=user.id),
    )


def _validate_profile_vault_quantity(personal_quantity: int) -> None:
    if personal_quantity < 0:
        raise ProfileVaultValidationError(
            code="invalid_quantity",
            message="Quantity must be non-negative.",
        )


async def _write_profile_vault_save_failure_audit(
    db: ProfileVaultDbSession,
    *,
    user_id: uuid.UUID,
    request_id: str | None,
    reason: str,
    item_count: int,
) -> None:
    await write_audit_event(
        db,
        action="user.profile_vault_save",
        outcome=AuditOutcome.FAILED,
        actor_user_id=user_id,
        resource_type="user",
        resource_id=user_id,
        request_id=request_id,
        metadata={
            "reason": reason,
            "item_count": item_count,
        },
    )


async def save_profile_vault(
    db: ProfileVaultDbSession,
    *,
    user_id: uuid.UUID,
    items: list[ProfileVaultSaveItem],
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileVaultResult:
    timestamp = now or utc_now()
    try:
        user = await _load_user(db, user_id=user_id)
        if user is None:
            raise ProfileVaultNotFoundError()

        seen_card_ids: set[uuid.UUID] = set()
        for item in items:
            _validate_profile_vault_quantity(item.personal_quantity)
            if item.card_printing_id in seen_card_ids:
                raise ProfileVaultValidationError(
                    code="duplicate_profile_vault_card",
                    message="Card printing appears more than once in the profile vault save.",
                )
            seen_card_ids.add(item.card_printing_id)

        existing_results = await _load_profile_vault_results(db, user_id=user.id)
        existing_by_card_id = {result.card.id: result for result in existing_results}
        resolved_by_card_id: dict[uuid.UUID, ProfileVaultEntryResult] = {}
        entries_to_delete: list[ProfileVaultEntry] = []
        change_metadata: list[dict[str, object]] = []

        for item in items:
            existing = existing_by_card_id.get(item.card_printing_id)
            if existing is not None:
                entry = existing.entry
                if entry.personal_quantity != item.personal_quantity:
                    entry.personal_quantity = item.personal_quantity
                    entry.updated_at = timestamp
                    change_metadata.append(
                        {
                            "card_printing_id": str(existing.card.id),
                            "personal_quantity": entry.personal_quantity,
                            "season_floor_quantity": entry.season_floor_quantity,
                            "total_quantity": profile_vault_total_quantity(entry),
                        }
                    )
                if profile_vault_total_quantity(entry) > 0:
                    resolved_by_card_id[item.card_printing_id] = existing
                else:
                    entries_to_delete.append(entry)
                continue

            if item.personal_quantity == 0:
                continue

            card_pair = await _load_profile_vault_card_and_set(
                db,
                card_printing_id=item.card_printing_id,
            )
            if card_pair is None:
                raise ProfileVaultValidationError(
                    code="card_printing_not_available",
                    message="Card printing is not available.",
                )
            card, set_record = card_pair
            entry = ProfileVaultEntry(
                id=uuid.uuid4(),
                user_id=user.id,
                card_printing_id=card.id,
                personal_quantity=item.personal_quantity,
                season_floor_quantity=0,
                created_at=timestamp,
                updated_at=timestamp,
            )
            db.add(entry)
            resolved_by_card_id[card.id] = ProfileVaultEntryResult(
                entry=entry,
                card=card,
                set_record=set_record,
            )
            change_metadata.append(
                {
                    "card_printing_id": str(card.id),
                    "personal_quantity": entry.personal_quantity,
                    "season_floor_quantity": entry.season_floor_quantity,
                    "total_quantity": profile_vault_total_quantity(entry),
                }
            )

        for card_id, existing in existing_by_card_id.items():
            if card_id in seen_card_ids:
                continue
            entry = existing.entry
            if entry.personal_quantity != 0:
                entry.personal_quantity = 0
                entry.updated_at = timestamp
                change_metadata.append(
                    {
                        "card_printing_id": str(existing.card.id),
                        "personal_quantity": entry.personal_quantity,
                        "season_floor_quantity": entry.season_floor_quantity,
                        "total_quantity": profile_vault_total_quantity(entry),
                    }
                )
            if profile_vault_total_quantity(entry) > 0:
                resolved_by_card_id[card_id] = existing
            else:
                entries_to_delete.append(entry)

        if change_metadata:
            for entry in entries_to_delete:
                await db.execute(delete(ProfileVaultEntry).where(ProfileVaultEntry.id == entry.id))
            await db.flush()
            await write_audit_event(
                db,
                action="user.profile_vault_save",
                outcome=AuditOutcome.SUCCEEDED,
                actor_user_id=user.id,
                resource_type="user",
                resource_id=user.id,
                request_id=request_id,
                metadata={
                    "items": change_metadata,
                    "item_count": len(change_metadata),
                },
            )
            await db.commit()

        return ProfileVaultResult(
            owner=user,
            items=sorted(
                resolved_by_card_id.values(),
                key=lambda result: (result.card.search_name, result.card.collector_number),
            ),
        )
    except ProfileVaultServiceError as exc:
        await db.rollback()
        await _write_profile_vault_save_failure_audit(
            db,
            user_id=user_id,
            request_id=request_id,
            reason=exc.code,
            item_count=len(items),
        )
        await db.commit()
        raise
    except Exception:
        await db.rollback()
        raise


__all__ = [
    "ProfileVaultDbSession",
    "ProfileVaultEntryResult",
    "ProfileVaultNotFoundError",
    "ProfileVaultResult",
    "ProfileVaultSaveItem",
    "ProfileVaultServiceError",
    "ProfileVaultValidationError",
    "get_profile_vault",
    "profile_vault_total_quantity",
    "save_profile_vault",
]
