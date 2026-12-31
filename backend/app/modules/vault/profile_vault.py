from __future__ import annotations

import hashlib
import uuid
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from itertools import batched
from typing import Any, Protocol, cast

from sqlalchemy import ColumnElement, delete, func, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import AuditWriteError, write_audit_event
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.imports import limits
from app.modules.seasons.models import Season
from app.modules.seasons.shared import ENDED_SEASON_STATUSES
from app.modules.users.models import User
from app.modules.vault.models import ProfileVaultEntry, SeasonCardPoolEntry

# An entry's total (personal plus season copies), for saves, imports (D-055) and season writes
# that add copies (#817). The quantity columns are PostgreSQL INTEGERs and Vault reads add them
# in SQL, so it must fit one (#304).
MAX_PROFILE_VAULT_QUANTITY = 100_000
_IMPORT_AUDIT_ACTION = "user.profile_vault_import"
PROFILE_VAULT_KEY_CONSTRAINT = "profile_vault_entries_user_card_finish_uq"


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
    # One Vault row per printing and finish (#577); an item without one is nonfoil.
    finish: CardFinish = CardFinish.NONFOIL


@dataclass(frozen=True)
class ProfileVaultSeasonHold:
    """Copies of a card that one running season's pool holds in the owner's Vault."""

    season_id: uuid.UUID
    season_name: str
    quantity: int


@dataclass(frozen=True)
class ProfileVaultImportItem:
    card_printing_id: uuid.UUID
    quantity: int
    # Only names the source row in errors.
    line_number: int | None = None
    # The file's finish; one the printing doesn't come in falls back to its preferred finish.
    finish_hint: str | None = None


@dataclass(frozen=True)
class ProfileVaultEntryResult:
    entry: ProfileVaultEntry
    card: CardPrinting
    set_record: ScryfallSet
    season_holds: tuple[ProfileVaultSeasonHold, ...] = ()

    @property
    def total_quantity(self) -> int:
        return profile_vault_total_quantity(self.entry)


@dataclass(frozen=True)
class ProfileVaultResult:
    owner: User
    items: list[ProfileVaultEntryResult]

    @property
    def version(self) -> str:
        return profile_vault_version(item.entry for item in self.items)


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


class ProfileVaultStaleError(ProfileVaultServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="profile_vault_stale",
            message="Your Vault changed since this page loaded it. Reload it and make your change again.",
        )


def profile_vault_total_quantity(entry: ProfileVaultEntry) -> int:
    return entry.personal_quantity + entry.season_floor_quantity


def profile_vault_version(entries: Iterable[ProfileVaultEntry]) -> str:
    """A digest of the owner's Vault rows, so a save can tell the Vault changed since its load.

    Built from the rows a Vault read returns (total above 0); a 0/0 row reads as no row.
    """
    rows = sorted(
        f"{entry.card_printing_id}:{entry.finish.value}:{entry.personal_quantity}:"
        f"{entry.season_floor_quantity}"
        for entry in entries
        if profile_vault_total_quantity(entry) > 0
    )
    return hashlib.sha256("\n".join(rows).encode()).hexdigest()


async def _load_user(
    db: ProfileVaultDbSession,
    *,
    user_id: uuid.UUID,
    for_update: bool = False,
    key_share: bool = False,
) -> User | None:
    statement = select(User).where(User.id == user_id)
    if for_update:
        # key_share=True renders FOR NO KEY UPDATE, which lets foreign key checks through.
        statement = statement.with_for_update(key_share=key_share)
    result = await db.execute(statement)
    return cast(User | None, result.scalars().first())


async def _lock_profile_vault_entries(
    db: ProfileVaultDbSession, *criteria: ColumnElement[bool]
) -> None:
    """Lock the matching Vault rows in id order.

    Writers that lock several Vault rows use this (the import takes its rows in id order
    itself), so two of them never take the same rows in opposite orders. Id order alone does
    not stop deadlocks with locks on other rows; writers that touch a season take, in order:
    the Season (FOR UPDATE for cancel, finalize and archive; FOR SHARE for intake), then the
    owner's intake lock, then the Vault rows here. The Vault save and import lock the owner's
    user row before their Vault rows.
    """
    await db.execute(
        select(ProfileVaultEntry.id)
        .where(*criteria)
        .order_by(ProfileVaultEntry.id)
        .with_for_update()
    )


async def _load_profile_vault_cards_and_sets(
    db: ProfileVaultDbSession,
    *,
    card_printing_ids: Iterable[uuid.UUID],
) -> dict[uuid.UUID, tuple[CardPrinting, ScryfallSet]]:
    """The cards in play among these, each with its set, by printing."""
    pairs: dict[uuid.UUID, tuple[CardPrinting, ScryfallSet]] = {}
    # In batches: PostgreSQL takes at most 32,767 values in one statement (as in #815).
    for batch in batched(set(card_printing_ids), 30_000):
        result = await db.execute(
            select(CardPrinting, ScryfallSet)
            .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
            .where(
                CardPrinting.id.in_(batch),
                CardPrinting.is_allowed_for_beta.is_(True),
                ScryfallSet.is_allowed_for_beta.is_(True),
            )
        )
        for card, set_record in result.all():
            pairs[card.id] = (card, set_record)
    return pairs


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
        .order_by(
            CardPrinting.search_name.asc(),
            CardPrinting.collector_number.asc(),
            ProfileVaultEntry.finish.asc(),
        )
    )
    rows = cast(list[tuple[ProfileVaultEntry, CardPrinting, ScryfallSet]], result.all())
    if not rows:
        return []
    season_holds = await _load_profile_vault_season_holds(db, user_id=user_id)
    return [
        ProfileVaultEntryResult(
            entry=entry,
            card=card,
            set_record=set_record,
            season_holds=tuple(season_holds.get((card.id, entry.finish), ())),
        )
        for entry, card, set_record in rows
    ]


async def _load_profile_vault_season_holds(
    db: ProfileVaultDbSession,
    *,
    user_id: uuid.UUID,
) -> dict[tuple[uuid.UUID, CardFinish], list[ProfileVaultSeasonHold]]:
    """The owner's pool copies per card, finish and running season, in one grouped query."""
    held_quantity = func.sum(SeasonCardPoolEntry.quantity)
    result = await db.execute(
        select(
            SeasonCardPoolEntry.card_printing_id,
            SeasonCardPoolEntry.finish,
            Season.id,
            Season.name,
            held_quantity,
        )
        .join(Season, Season.id == SeasonCardPoolEntry.season_id)
        .where(
            SeasonCardPoolEntry.user_id == user_id,
            # The same rule as the Vault floor: an ended season's copies are the player's own.
            Season.status.not_in(ENDED_SEASON_STATUSES),
        )
        .group_by(
            SeasonCardPoolEntry.card_printing_id,
            SeasonCardPoolEntry.finish,
            Season.id,
            Season.name,
        )
        .having(held_quantity > 0)
        .order_by(Season.name, Season.id)
    )
    holds: dict[tuple[uuid.UUID, CardFinish], list[ProfileVaultSeasonHold]] = {}
    for card_id, finish, season_id, season_name, quantity in result.all():
        holds.setdefault((card_id, finish), []).append(
            ProfileVaultSeasonHold(
                season_id=season_id, season_name=season_name, quantity=int(quantity)
            )
        )
    return holds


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


def _comes_in(card: CardPrinting, finish: CardFinish) -> bool:
    """Whether the printing comes in the finish; one with no finishes listed takes nonfoil."""
    return finish.value in card.finishes or (not card.finishes and finish is CardFinish.NONFOIL)


def _preferred_finish(finishes: Iterable[str]) -> CardFinish:
    """Nonfoil, then foil, then etched, as the Weekly Add picks one; nonfoil with none listed."""
    listed = set(finishes)
    for finish in (CardFinish.NONFOIL, CardFinish.FOIL, CardFinish.ETCHED):
        if finish.value in listed:
            return finish
    return CardFinish.NONFOIL


def _change_metadata(result: ProfileVaultEntryResult) -> dict[str, object]:
    entry = result.entry
    return {
        "card_printing_id": str(result.card.id),
        "finish": entry.finish.value,
        "personal_quantity": entry.personal_quantity,
        "season_floor_quantity": entry.season_floor_quantity,
        "total_quantity": profile_vault_total_quantity(entry),
    }


def _validate_profile_vault_quantity(personal_quantity: int) -> None:
    if personal_quantity < 0:
        raise ProfileVaultValidationError(
            code="invalid_quantity",
            message="A card count can't be below 0.",
        )


async def _write_profile_vault_failure_audit(
    db: ProfileVaultDbSession,
    *,
    action: str,
    user_id: uuid.UUID,
    request_id: str | None,
    reason: str,
    item_count: int,
) -> None:
    await write_audit_event(
        db,
        action=action,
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


async def _flush_profile_vault_entries(db: ProfileVaultDbSession) -> None:
    """Flush a Vault save's or import's rows.

    A pool write or a season end that added a row for the same card and finish after this
    write's read changed the Vault: the stale refusal, not a server error (#639).
    """
    try:
        await db.flush()
    except IntegrityError as exc:
        if PROFILE_VAULT_KEY_CONSTRAINT not in str(exc.orig):
            raise
        raise ProfileVaultStaleError() from exc


async def save_profile_vault(
    db: ProfileVaultDbSession,
    *,
    user_id: uuid.UUID,
    items: list[ProfileVaultSaveItem],
    vault_version: str | None,
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileVaultResult:
    """Replace the owner's personal quantities with `items`, per printing and finish.

    `vault_version` is the version the client loaded; if the Vault has changed since (a
    season ended or was cancelled, intake, another tab's save), the whole save is refused.
    None (a client whose Vault never loaded) is refused the same way: the save would set
    every personal copy it doesn't list to 0 (#627).
    """
    timestamp = now or utc_now()
    try:
        # An empty Vault has no rows to lock, so the owner's row is locked: a second save or an
        # import at the same time waits here, then reads this one's rows (#546). FOR NO KEY UPDATE,
        # not FOR UPDATE: writers that lock Vault rows and then insert rows naming the owner
        # (Weekly Add, finalize) need a key-share lock on this row; FOR UPDATE would deadlock them.
        user = await _load_user(db, user_id=user_id, for_update=True, key_share=True)
        if user is None:
            raise ProfileVaultNotFoundError()

        seen_keys: set[tuple[uuid.UUID, CardFinish]] = set()
        for item in items:
            _validate_profile_vault_quantity(item.personal_quantity)
            key = (item.card_printing_id, item.finish)
            if key in seen_keys:
                raise ProfileVaultValidationError(
                    code="duplicate_profile_vault_card",
                    message="A card is listed twice in this Vault save. Refresh the page.",
                )
            seen_keys.add(key)

        # Locked first, so a season floor sync (e.g. a cancel) finishes before this save reads.
        # The lock and the read cover every one of the owner's entries, not only the sent cards.
        await _lock_profile_vault_entries(db, ProfileVaultEntry.user_id == user.id)
        existing_results = await _load_profile_vault_results(db, user_id=user.id)
        # A full replacement from an outdated Vault would drop or overwrite copies that
        # changed since the client loaded it (#277).
        if vault_version != profile_vault_version(
            result.entry for result in existing_results
        ):
            raise ProfileVaultStaleError()
        existing_by_key = {
            (result.card.id, result.entry.finish): result for result in existing_results
        }
        resolved: list[ProfileVaultEntryResult] = []
        entries_to_add: list[ProfileVaultEntry] = []
        entries_to_delete: list[ProfileVaultEntry] = []
        change_metadata: list[dict[str, object]] = []
        new_cards = await _load_profile_vault_cards_and_sets(
            db,
            card_printing_ids=(
                item.card_printing_id
                for item in items
                if item.personal_quantity > 0
                and (item.card_printing_id, item.finish) not in existing_by_key
            ),
        )

        for item in items:
            existing = existing_by_key.get((item.card_printing_id, item.finish))
            floor = 0 if existing is None else existing.entry.season_floor_quantity
            if item.personal_quantity + floor > MAX_PROFILE_VAULT_QUANTITY:
                # Import's code for the same bound; the rollback undoes earlier items (#304).
                raise ProfileVaultValidationError(
                    code="import_vault_quantity_exceeded",
                    message="The save would put more copies of a card in the Vault than it can "
                    "hold. No changes were made.",
                )
            if existing is not None:
                # A saved row keeps its finish even if a later card sync no longer lists it.
                entry = existing.entry
                if entry.personal_quantity != item.personal_quantity:
                    entry.personal_quantity = item.personal_quantity
                    entry.updated_at = timestamp
                    change_metadata.append(_change_metadata(existing))
                if profile_vault_total_quantity(entry) > 0:
                    resolved.append(existing)
                else:
                    entries_to_delete.append(entry)
                continue

            if item.personal_quantity == 0:
                continue

            card_pair = new_cards.get(item.card_printing_id)
            if card_pair is None:
                raise ProfileVaultValidationError(
                    code="card_printing_not_available",
                    message="Card printing is not available.",
                )
            card, set_record = card_pair
            if not _comes_in(card, item.finish):
                # The Season Pool's code for the same rule.
                raise ProfileVaultValidationError(
                    code="finish_not_available",
                    message="This card printing doesn't come in that finish.",
                )
            entry = ProfileVaultEntry(
                id=uuid.uuid4(),
                user_id=user.id,
                card_printing_id=card.id,
                finish=item.finish,
                personal_quantity=item.personal_quantity,
                season_floor_quantity=0,
                created_at=timestamp,
                updated_at=timestamp,
            )
            entries_to_add.append(entry)
            added = ProfileVaultEntryResult(entry=entry, card=card, set_record=set_record)
            resolved.append(added)
            change_metadata.append(_change_metadata(added))

        for key, existing in existing_by_key.items():
            if key in seen_keys:
                continue
            entry = existing.entry
            if entry.personal_quantity != 0:
                entry.personal_quantity = 0
                entry.updated_at = timestamp
                change_metadata.append(_change_metadata(existing))
            if profile_vault_total_quantity(entry) > 0:
                resolved.append(existing)
            else:
                entries_to_delete.append(entry)

        if change_metadata:
            for batch in batched([entry.id for entry in entries_to_delete], 30_000):
                # "fetch": the default compares every loaded row with every id; 5,000 took 90 s.
                await db.execute(
                    delete(ProfileVaultEntry)
                    .where(ProfileVaultEntry.id.in_(batch))
                    .execution_options(synchronize_session="fetch")
                )
            # Added last, so no read or delete above flushes them before the clash check.
            for entry in entries_to_add:
                db.add(entry)
            await _flush_profile_vault_entries(db)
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
                resolved,
                # The read's order: card_finish sorts nonfoil, foil, etched.
                key=lambda result: (
                    result.card.search_name,
                    result.card.collector_number,
                    list(CardFinish).index(result.entry.finish),
                ),
            ),
        )
    except ProfileVaultServiceError as exc:
        await db.rollback()
        await _write_profile_vault_failure_audit(
            db,
            action="user.profile_vault_save",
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


def _import_rejected(
    code: str, message: str, rows: Iterable[ProfileVaultImportItem] = ()
) -> ProfileVaultValidationError:
    line_numbers = sorted({row.line_number for row in rows if row.line_number is not None})
    return ProfileVaultValidationError(
        code=code,
        message=f"{message} No changes were made.",
        details={"line_numbers": line_numbers} if line_numbers else None,
    )


def check_import_row_count(count: int) -> None:
    # Commit re-checks the import limits instead of trusting the preview.
    if count > limits.MAX_ROWS:
        raise _import_rejected(
            "import_row_limit_exceeded", f"Import must have {limits.MAX_ROWS:,} rows or fewer."
        )


async def import_profile_vault(
    db: ProfileVaultDbSession,
    *,
    user_id: uuid.UUID,
    items: list[ProfileVaultImportItem],
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileVaultResult:
    """Add reviewed import rows to the user's personal quantities: every row, or none (#112).

    Merge only: rows for one printing are summed, then added to its personal quantity.
    Season-floor quantities are never changed. Locking the owner's user row serializes
    imports into one Vault; locking the entries keeps a concurrent save from being lost.
    """
    timestamp = now or utc_now()
    try:
        check_import_row_count(len(items))
        if not items:
            raise _import_rejected("import_no_rows", "The import has no rows to add.")
        bad_quantities = [
            item for item in items if not 0 < item.quantity <= limits.MAX_ROW_QUANTITY
        ]
        if bad_quantities:
            raise _import_rejected(
                "import_invalid_quantity",
                f"Each row must add 1 to {limits.MAX_ROW_QUANTITY:,} copies.",
                bad_quantities,
            )

        # FOR NO KEY UPDATE, as the save takes it and for its reason (#546, #598).
        user = await _load_user(db, user_id=user_id, for_update=True, key_share=True)
        if user is None:
            raise ProfileVaultNotFoundError()

        card_ids = sorted({item.card_printing_id for item in items})
        # Card search's allowed-printing rule, as the Vault save and import resolution use it.
        available = await db.execute(
            select(CardPrinting.id, CardPrinting.finishes)
            .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
            .where(
                CardPrinting.id.in_(card_ids),
                CardPrinting.is_allowed_for_beta.is_(True),
                ScryfallSet.is_allowed_for_beta.is_(True),
            )
        )
        finishes_by_card_id: dict[uuid.UUID, list[str]] = {
            card_id: finishes for card_id, finishes in available.all()
        }
        unavailable = [item for item in items if item.card_printing_id not in finishes_by_card_id]
        if unavailable:
            raise _import_rejected(
                "import_printing_not_available",
                "A card printing in the import is not available in PSL.",
                unavailable,
            )

        # The file's finish when the printing comes in it, else the preferred one, as the
        # Weekly Add import picks it (#577); rows for one printing and finish are summed.
        item_keys: dict[ProfileVaultImportItem, tuple[uuid.UUID, CardFinish]] = {}
        added: Counter[tuple[uuid.UUID, CardFinish]] = Counter()
        for item in items:
            finishes = finishes_by_card_id[item.card_printing_id]
            finish = (
                CardFinish(item.finish_hint)
                if item.finish_hint in finishes and item.finish_hint in CardFinish
                else _preferred_finish(finishes)
            )
            item_keys[item] = (item.card_printing_id, finish)
            added[item.card_printing_id, finish] += item.quantity
        keys = sorted(added, key=lambda key: (key[0], key[1].value))

        existing = await db.execute(
            select(ProfileVaultEntry)
            .where(
                ProfileVaultEntry.user_id == user.id,
                ProfileVaultEntry.card_printing_id.in_(card_ids),
            )
            .order_by(ProfileVaultEntry.id)
            .with_for_update()
        )
        entries = {
            (entry.card_printing_id, entry.finish): entry for entry in existing.scalars().all()
        }
        # MAX_ROWS * MAX_ROW_QUANTITY is over the bound, so a new entry is checked too.
        too_many = {
            key
            for key in keys
            if added[key] + (profile_vault_total_quantity(entries[key]) if key in entries else 0)
            > MAX_PROFILE_VAULT_QUANTITY
        }
        if too_many:
            raise _import_rejected(
                "import_vault_quantity_exceeded",
                "The import would put more copies of a card in the Vault than it can hold.",
                [item for item in items if item_keys[item] in too_many],
            )

        for key in keys:
            entry = entries.get(key)
            if entry is None:
                card_id, finish = key
                db.add(
                    ProfileVaultEntry(
                        id=uuid.uuid4(),
                        user_id=user.id,
                        card_printing_id=card_id,
                        finish=finish,
                        personal_quantity=added[key],
                        season_floor_quantity=0,
                        created_at=timestamp,
                        updated_at=timestamp,
                    )
                )
            else:
                entry.personal_quantity += added[key]
                entry.updated_at = timestamp
        await _flush_profile_vault_entries(db)
        vault_items = await _load_profile_vault_results(db, user_id=user.id)
        await write_audit_event(
            db,
            action=_IMPORT_AUDIT_ACTION,
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=user.id,
            resource_type="user",
            resource_id=user.id,
            request_id=request_id,
            metadata={"printing_count": len(card_ids), "total_quantity": added.total()},
        )
        await db.commit()
        return ProfileVaultResult(owner=user, items=vault_items)
    except ProfileVaultServiceError as exc:
        await db.rollback()
        await _write_profile_vault_failure_audit(
            db,
            action=_IMPORT_AUDIT_ACTION,
            user_id=user_id,
            request_id=request_id,
            reason=exc.code,
            item_count=len(items),
        )
        await db.commit()
        raise
    except (SQLAlchemyError, AuditWriteError) as exc:
        await db.rollback()
        failure = ProfileVaultServiceError(
            status_code=500,
            code="import_commit_failed",
            message="The import could not be saved. No changes were made.",
        )
        await _write_profile_vault_failure_audit(
            db,
            action=_IMPORT_AUDIT_ACTION,
            user_id=user_id,
            request_id=request_id,
            reason=failure.code,
            item_count=len(items),
        )
        await db.commit()
        raise failure from exc
    except Exception:
        await db.rollback()
        raise


__all__ = [
    "MAX_PROFILE_VAULT_QUANTITY",
    "ProfileVaultDbSession",
    "ProfileVaultEntryResult",
    "ProfileVaultImportItem",
    "ProfileVaultNotFoundError",
    "ProfileVaultResult",
    "ProfileVaultSaveItem",
    "ProfileVaultSeasonHold",
    "ProfileVaultServiceError",
    "ProfileVaultStaleError",
    "ProfileVaultValidationError",
    "check_import_row_count",
    "get_profile_vault",
    "import_profile_vault",
    "profile_vault_total_quantity",
    "profile_vault_version",
    "save_profile_vault",
]
