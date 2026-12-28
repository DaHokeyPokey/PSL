"""Profile-deck operations and shared deck-card result primitives.

This module owns profile-deck reads and mutations, including their transaction
boundaries. ``decks.services`` remains a compatibility facade for callers and
continues to own season-deck orchestration; it imports the shared deck-card
loaders and builders from here.
"""

from __future__ import annotations

import hashlib
import re
import uuid
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from itertools import batched
from typing import Any, Protocol, cast

from sqlalchemy import ColumnElement, delete, func, select
from sqlalchemy.exc import IntegrityError

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import (
    CardPrinting,
    ScryfallSet,
    ScryfallSyncRun,
    ScryfallSyncRunStatus,
)
from app.modules.decks.models import ProfileDeck, ProfileDeckCard, ProfileDeckCollectionSet
from app.modules.imports import limits
from app.modules.imports.domain import SourceSection
from app.modules.users.models import PriceCurrency, User
from app.modules.vault.models import ProfileVaultEntry

DECK_NAME_MAX_LENGTH = 120
PROFILE_DECK_COPY_SUFFIX = " (Copy)"
DECK_STALE_MESSAGE = (
    "This deck changed since you opened it. Reload it, then make your changes again."
)
# The unique name constraint on a player's profile decks (models.py).
PROFILE_DECK_NAME_CONSTRAINT = "profile_decks_user_name_uq"
_COLLECTOR_NUMBER_RE = re.compile(r"^(\d+)(.*)$")
# PSL has no commander zone, so commander rows count toward the deck (#113).
_IMPORT_DECK_SECTIONS = frozenset({SourceSection.MAINBOARD, SourceSection.COMMANDER})


class DeckDbSession(Protocol):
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


ProfileDeckDbSession = DeckDbSession


@dataclass(frozen=True)
class ProfileDeckSaveCard:
    selected_card_id: uuid.UUID | None
    card_printing_id: uuid.UUID


@dataclass(frozen=True)
class ProfileDeckImportItem:
    card_printing_id: uuid.UUID
    quantity: int
    section: SourceSection
    # Only names the source row in errors.
    line_number: int | None = None


@dataclass(frozen=True)
class ProfileDeckCardResult:
    selected_card_id: uuid.UUID
    card: CardPrinting
    set_record: ScryfallSet
    is_owned: bool
    has_ownership_warning: bool


@dataclass(frozen=True)
class ProfileDeckCardGroupResult:
    name: str
    representative_card: CardPrinting
    representative_set: ScryfallSet
    total_quantity: int
    owned_quantity: int
    uncovered_quantity: int
    has_ownership_warning: bool
    selected_cards: tuple[ProfileDeckCardResult, ...]
    allowed_quantity: int | None = None
    excess_quantity: int = 0
    has_copy_limit_warning: bool = False


def deck_cards_version(saved_cards: Mapping[uuid.UUID, uuid.UUID]) -> str:
    """A digest of a deck's cards (entry id to printing id), so a save can tell they changed
    since its page loaded them (#810).

    Both ids: a pool change can swap an entry's printing in place.
    """
    rows = sorted(f"{entry_id}:{printing_id}" for entry_id, printing_id in saved_cards.items())
    return hashlib.sha256("\n".join(rows).encode()).hexdigest()


def _current_save_cards(
    version: str | None,
    cards: list[ProfileDeckSaveCard],
    saved_cards: Mapping[uuid.UUID, uuid.UUID],
) -> list[ProfileDeckSaveCard] | None:
    """The list a save writes, or None when it was built on other cards than the deck holds.

    A list equal to the saved cards, with every entry it names still among them, is safe to
    repeat: a retry after a lost answer, or two tabs saving the same change (#420). It becomes the
    saved entries, so they and their version stay.
    """
    if version == deck_cards_version(saved_cards):
        return cards
    if Counter(item.card_printing_id for item in cards) != Counter(saved_cards.values()) or any(
        item.selected_card_id is not None
        and saved_cards.get(item.selected_card_id) != item.card_printing_id
        for item in cards
    ):
        return None
    named_entries = [item.selected_card_id for item in cards if item.selected_card_id is not None]
    if len(set(named_entries)) < len(named_entries):
        # Not a repeat: the save's own check refuses an entry listed twice.
        return cards
    return [
        ProfileDeckSaveCard(selected_card_id=entry_id, card_printing_id=printing_id)
        for entry_id, printing_id in saved_cards.items()
    ]


def _groups_version(groups: Iterable[ProfileDeckCardGroupResult]) -> str:
    return deck_cards_version(
        {
            selected.selected_card_id: selected.card.id
            for group in groups
            for selected in group.selected_cards
        }
    )


KEY_CARD_LIMIT = 3
# Mana values 0 to 6, then 7+ (the frontend deck analytics' buckets).
EMPTY_MANA_CURVE: tuple[int, ...] = (0,) * 8
_KEY_CARD_RARITY_RANK = {"mythic": 0, "rare": 1, "uncommon": 2, "common": 3}


@dataclass(frozen=True)
class DeckSummaryMetadata:
    representative_card: CardPrinting | None = None
    representative_set: ScryfallSet | None = None
    color_identity: tuple[str, ...] = ()
    key_cards: tuple[tuple[CardPrinting, ScryfallSet], ...] = ()
    mana_curve: tuple[int, ...] = EMPTY_MANA_CURVE


@dataclass(frozen=True)
class CollectionSetResult:
    """One of a Collection's sets (#283): X out of Y, with Y the set's own card count."""

    set_record: ScryfallSet
    # X: different printings from the set in the owner's Vault, whatever their copies and finishes.
    owned_printing_count: int


@dataclass(frozen=True)
class CollectionCardResult:
    """One Vault row in a Collection's sets: a printing in one finish, with its copies."""

    card: CardPrinting
    set_record: ScryfallSet
    finish: CardFinish
    # Personal plus season-held copies, as the Vault shows them.
    quantity: int


@dataclass(frozen=True)
class ProfileDeckCollectionResult:
    sets: tuple[CollectionSetResult, ...]
    cards: tuple[CollectionCardResult, ...]
    price_currency: PriceCurrency
    # Copies times their finish's Scryfall price in price_currency, priced copies only (D-170).
    value: Decimal
    unpriced_card_count: int
    # The last successful card sync, which stored the prices; None before the first.
    prices_synced_at: datetime | None


@dataclass(frozen=True)
class ProfileDeckResult:
    deck: ProfileDeck
    card_count: int = 0
    has_ownership_warnings: bool = False
    groups: tuple[ProfileDeckCardGroupResult, ...] = ()
    representative_card: CardPrinting | None = None
    representative_set: ScryfallSet | None = None
    color_identity: tuple[str, ...] = ()
    key_cards: tuple[tuple[CardPrinting, ScryfallSet], ...] = ()
    mana_curve: tuple[int, ...] = EMPTY_MANA_CURVE
    # A Collection's detail only (#283).
    collection: ProfileDeckCollectionResult | None = None

    @property
    def version(self) -> str:
        """Of a detail's cards; summaries list none."""
        return _groups_version(self.groups)


@dataclass(frozen=True)
class DeckOwnershipCheckResult:
    """A deck-builder draft's groups and warnings, worked out as for a saved deck (#495)."""

    groups: tuple[ProfileDeckCardGroupResult, ...] = ()
    has_ownership_warnings: bool = False
    has_copy_limit_warnings: bool = False


@dataclass(frozen=True)
class DeckCardUsage:
    """One deck holding a card, all printings counted together (the card pop-up's deck tags)."""

    deck_id: uuid.UUID
    name: str
    copy_count: int


class ProfileDeckServiceError(Exception):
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


class ProfileDeckNotFoundError(ProfileDeckServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="profile_deck_not_found",
            message="Profile deck not found.",
        )


class ProfileDeckStaleError(ProfileDeckServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=409, code="profile_deck_stale", message=DECK_STALE_MESSAGE)


class ProfileDeckValidationError(ProfileDeckServiceError):
    def __init__(
        self, *, code: str, message: str, details: dict[str, object] | None = None
    ) -> None:
        super().__init__(status_code=422, code=code, message=message, details=details)


def _normalize_deck_name(value: str) -> str:
    normalized = value.strip()
    if not normalized:
        raise ProfileDeckValidationError(
            code="invalid_profile_deck_name",
            message="Deck name is required.",
        )
    if len(normalized) > DECK_NAME_MAX_LENGTH:
        raise ProfileDeckValidationError(
            code="invalid_profile_deck_name",
            message=f"Deck name must be {DECK_NAME_MAX_LENGTH} characters or fewer.",
        )
    return normalized


def _normalize_profile_deck_name(value: str) -> str:
    return _normalize_deck_name(value)


def _validate_minimum_legal_card_count(value: int | None) -> None:
    if value is None:
        raise ProfileDeckValidationError(
            code="invalid_minimum_legal_card_count",
            message="Minimum legal card count is required.",
        )
    if value < 1:
        raise ProfileDeckValidationError(
            code="invalid_minimum_legal_card_count",
            message="Minimum legal card count must be at least 1.",
        )
    if value > limits.MAX_DECK_CARDS:
        raise ProfileDeckValidationError(
            code="invalid_minimum_legal_card_count",
            message=f"Minimum legal card count must be {limits.MAX_DECK_CARDS:,} or fewer.",
        )


async def _new_deck_set_ids(
    db: DeckDbSession,
    *,
    minimum_legal_card_count: int | None,
    is_collection: bool,
    set_ids: Sequence[uuid.UUID],
) -> list[uuid.UUID]:
    """Check a new deck's shape; a Collection's sets (#283), each once, or none for a deck.

    A deck has a size and no sets. A Collection has no size and at least one set, every one of
    them stored; a set closed to the beta still counts (AID-500).
    """
    if not is_collection:
        if set_ids:
            raise ProfileDeckValidationError(
                code="invalid_profile_deck_sets",
                message="Only a Collection has sets.",
            )
        _validate_minimum_legal_card_count(minimum_legal_card_count)
        return []
    if minimum_legal_card_count is not None:
        raise ProfileDeckValidationError(
            code="invalid_minimum_legal_card_count",
            message="A Collection has no deck size.",
        )
    unique_set_ids = list(dict.fromkeys(set_ids))
    if not unique_set_ids:
        raise ProfileDeckValidationError(
            code="collection_sets_required",
            message="Pick at least one set for the Collection.",
        )
    result = await db.execute(select(ScryfallSet.id).where(ScryfallSet.id.in_(unique_set_ids)))
    if len(cast(list[uuid.UUID], result.scalars().all())) != len(unique_set_ids):
        raise ProfileDeckValidationError(
            code="collection_set_not_found",
            message="A set for this Collection is not available. Refresh the page and try again.",
        )
    return unique_set_ids


def _copy_name(base_name: str, existing_names: set[str], *, suffix: str) -> str:
    def fit(name_suffix: str) -> str:
        # Trim the base so base plus suffix still fits the deck name column.
        room = DECK_NAME_MAX_LENGTH - len(name_suffix)
        base = base_name if len(base_name) <= room else base_name[:room].rstrip()
        return f"{base}{name_suffix}"

    candidate = fit(suffix)
    if candidate not in existing_names:
        return candidate

    suffix_number = 2
    base_suffix = suffix[:-1]
    while True:
        candidate = fit(f"{base_suffix} {suffix_number})")
        if candidate not in existing_names:
            return candidate
        suffix_number += 1


def _is_basic_land(card: CardPrinting) -> bool:
    return "basic land" in (card.type_line or "").casefold()


def _profile_vault_total_quantity(entry: ProfileVaultEntry) -> int:
    return entry.personal_quantity + entry.season_floor_quantity


def _collector_number_sort_key(card: CardPrinting) -> tuple[int, int, str]:
    match = _COLLECTOR_NUMBER_RE.match(card.collector_number)
    if match is None:
        return (0, 0, card.collector_number.casefold())
    return (1, int(match.group(1)), match.group(2).casefold())


def _removal_order_key(result: ProfileDeckCardResult) -> tuple[int, int, int, str, str]:
    collector_kind, collector_number, collector_suffix = _collector_number_sort_key(result.card)
    return (
        0 if not result.is_owned else 1,
        0 if collector_kind else 1,
        -collector_number,
        collector_suffix,
        str(result.selected_card_id),
    )


def _summary_metadata_from_cards(
    cards: list[tuple[CardPrinting, ScryfallSet]],
    *,
    cover_card_printing_id: uuid.UUID | None = None,
) -> DeckSummaryMetadata:
    if not cards:
        return DeckSummaryMetadata()

    colors = {color for card, _ in cards for color in (card.color_identity or [])}
    # Each deck card is its own row, so counts are row counts. Lands stay out of curve and key cards,
    # as in the frontend deck analytics.
    spells = [(card, set_record) for card, set_record in cards if not _is_land(card)]
    mana_curve = list(EMPTY_MANA_CURVE)
    for card, _ in spells:
        # A missing mana value stays off the curve.
        if card.cmc is not None and card.cmc >= 0:
            mana_curve[min(int(card.cmc), len(mana_curve) - 1)] += 1
    key_cards = _key_cards(spells)
    # The chosen cover while its card is in the deck (#467); else the top key card, which is the
    # top non-land card. An all-land deck has none: the deck box draws its empty box.
    cover = next(
        (row for row in cards if row[0].id == cover_card_printing_id),
        key_cards[0] if key_cards else (None, None),
    )
    return DeckSummaryMetadata(
        representative_card=cover[0],
        representative_set=cover[1],
        color_identity=tuple(color for color in ("W", "U", "B", "R", "G") if color in colors),
        key_cards=key_cards,
        mana_curve=tuple(mana_curve),
    )


def _is_land(card: CardPrinting) -> bool:
    return "Land" in (card.type_line or "").split("//")[0].split()


def _key_cards(
    spells: list[tuple[CardPrinting, ScryfallSet]],
) -> tuple[tuple[CardPrinting, ScryfallSet], ...]:
    """Highest rarity, then highest mana value, then name; one printing per card name."""
    ranked = sorted(
        spells,
        key=lambda row: (
            _KEY_CARD_RARITY_RANK.get((row[0].rarity or "").casefold(), len(_KEY_CARD_RARITY_RANK)),
            -(row[0].cmc or 0),
            row[0].name.casefold(),
        ),
    )
    picked: dict[str, tuple[CardPrinting, ScryfallSet]] = {}
    for card, set_record in ranked:
        picked.setdefault(card.name, (card, set_record))
        if len(picked) == KEY_CARD_LIMIT:
            break
    return tuple(picked.values())


async def _load_profile_deck(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
    for_update: bool = False,
) -> ProfileDeck | None:
    statement = select(ProfileDeck).where(
        ProfileDeck.user_id == user_id,
        ProfileDeck.id == deck_id,
    )
    if for_update:
        statement = statement.with_for_update()
    result = await db.execute(statement)
    return cast(ProfileDeck | None, result.scalars().first())


async def _load_profile_deck_by_name(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    name: str,
) -> ProfileDeck | None:
    result = await db.execute(
        select(ProfileDeck).where(
            ProfileDeck.user_id == user_id,
            ProfileDeck.name == name,
        )
    )
    return cast(ProfileDeck | None, result.scalars().first())


async def _load_profile_decks(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
) -> list[ProfileDeck]:
    result = await db.execute(
        select(ProfileDeck)
        .where(ProfileDeck.user_id == user_id)
        .order_by(ProfileDeck.sort_order.asc(), ProfileDeck.created_at.asc())
    )
    return cast(list[ProfileDeck], result.scalars().all())


async def _load_profile_deck_card_rows(
    db: DeckDbSession,
    *,
    deck_id: uuid.UUID,
) -> list[tuple[ProfileDeckCard, CardPrinting, ScryfallSet]]:
    result = await db.execute(
        select(ProfileDeckCard, CardPrinting, ScryfallSet)
        .join(CardPrinting, ProfileDeckCard.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(ProfileDeckCard.profile_deck_id == deck_id)
        .order_by(
            CardPrinting.search_name.asc(),
            CardPrinting.collector_number.asc(),
            ProfileDeckCard.created_at.asc(),
            ProfileDeckCard.id.asc(),
        )
    )
    return cast(list[tuple[ProfileDeckCard, CardPrinting, ScryfallSet]], result.all())


async def _load_profile_deck_card_counts(
    db: DeckDbSession,
    *,
    deck_ids: list[uuid.UUID],
) -> dict[uuid.UUID, int]:
    if not deck_ids:
        return {}
    result = await db.execute(
        select(ProfileDeckCard.profile_deck_id, func.count(ProfileDeckCard.id))
        .where(ProfileDeckCard.profile_deck_id.in_(deck_ids))
        .group_by(ProfileDeckCard.profile_deck_id)
    )
    rows = cast(list[tuple[uuid.UUID, int]], result.all())
    return {deck_id: int(count) for deck_id, count in rows}


def _vault_copies() -> ColumnElement[int]:
    return ProfileVaultEntry.personal_quantity + ProfileVaultEntry.season_floor_quantity


async def _load_collection_card_counts(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_ids: list[uuid.UUID],
) -> dict[uuid.UUID, int]:
    """Each Collection's copies: the owner's Vault copies in its sets, every finish (AID-500)."""
    if not deck_ids:
        return {}
    result = await db.execute(
        select(ProfileDeckCollectionSet.profile_deck_id, func.sum(_vault_copies()))
        .join(CardPrinting, CardPrinting.set_id == ProfileDeckCollectionSet.set_id)
        .join(ProfileVaultEntry, ProfileVaultEntry.card_printing_id == CardPrinting.id)
        .where(
            ProfileDeckCollectionSet.profile_deck_id.in_(deck_ids),
            ProfileVaultEntry.user_id == user_id,
        )
        .group_by(ProfileDeckCollectionSet.profile_deck_id)
    )
    rows = cast(list[tuple[uuid.UUID, int]], result.all())
    return {deck_id: int(count) for deck_id, count in rows}


async def _load_profile_deck_counts(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    decks: list[ProfileDeck],
) -> dict[uuid.UUID, int]:
    """Each deck's card count; a Collection's comes from the Vault (#283)."""
    counts = await _load_profile_deck_card_counts(
        db, deck_ids=[deck.id for deck in decks if not deck.is_collection]
    )
    counts.update(
        await _load_collection_card_counts(
            db, user_id=user_id, deck_ids=[deck.id for deck in decks if deck.is_collection]
        )
    )
    return counts


# Each finish's Scryfall price in each currency (D-170).
_PRICES: dict[tuple[PriceCurrency, CardFinish], Callable[[CardPrinting], Decimal | None]] = {
    ("usd", CardFinish.NONFOIL): lambda card: card.price_usd,
    ("usd", CardFinish.FOIL): lambda card: card.price_usd_foil,
    ("usd", CardFinish.ETCHED): lambda card: card.price_usd_etched,
    ("eur", CardFinish.NONFOIL): lambda card: card.price_eur,
    ("eur", CardFinish.FOIL): lambda card: card.price_eur_foil,
    ("eur", CardFinish.ETCHED): lambda card: card.price_eur_etched,
}


async def _load_collection_set_ids(db: DeckDbSession, *, deck_id: uuid.UUID) -> list[uuid.UUID]:
    result = await db.execute(
        select(ProfileDeckCollectionSet.set_id).where(
            ProfileDeckCollectionSet.profile_deck_id == deck_id
        )
    )
    return cast(list[uuid.UUID], result.scalars().all())


async def _load_collection(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
) -> ProfileDeckCollectionResult:
    """A Collection's sets, Vault cards and value, read from the owner's Vault now (#283)."""
    sets_result = await db.execute(
        select(ScryfallSet)
        .join(ProfileDeckCollectionSet, ProfileDeckCollectionSet.set_id == ScryfallSet.id)
        .where(ProfileDeckCollectionSet.profile_deck_id == deck_id)
        .order_by(ScryfallSet.name.asc(), ScryfallSet.code.asc())
    )
    sets = cast(list[ScryfallSet], sets_result.scalars().all())
    rows_result = await db.execute(
        select(ProfileVaultEntry, CardPrinting, ScryfallSet)
        .join(CardPrinting, CardPrinting.id == ProfileVaultEntry.card_printing_id)
        .join(ScryfallSet, ScryfallSet.id == CardPrinting.set_id)
        .join(ProfileDeckCollectionSet, ProfileDeckCollectionSet.set_id == ScryfallSet.id)
        .where(
            ProfileDeckCollectionSet.profile_deck_id == deck_id,
            ProfileVaultEntry.user_id == user_id,
            _vault_copies() > 0,
        )
        .order_by(
            CardPrinting.search_name.asc(),
            CardPrinting.collector_number.asc(),
            ProfileVaultEntry.finish.asc(),
        )
    )
    rows = cast(list[tuple[ProfileVaultEntry, CardPrinting, ScryfallSet]], rows_result.all())
    currency_result = await db.execute(select(User.price_currency).where(User.id == user_id))
    currency = cast(PriceCurrency, currency_result.scalars().first())
    synced_result = await db.execute(
        select(func.max(ScryfallSyncRun.finished_at)).where(
            ScryfallSyncRun.status == ScryfallSyncRunStatus.SUCCEEDED
        )
    )
    prices_synced_at = cast(datetime | None, synced_result.scalars().first())

    printings_by_set: defaultdict[uuid.UUID, set[uuid.UUID]] = defaultdict(set)
    cards: list[CollectionCardResult] = []
    value = Decimal("0.00")
    unpriced_card_count = 0
    for entry, card, set_record in rows:
        quantity = _profile_vault_total_quantity(entry)
        printings_by_set[set_record.id].add(card.id)
        cards.append(CollectionCardResult(card, set_record, entry.finish, quantity))
        price = _PRICES[(currency, entry.finish)](card)
        if price is None:
            unpriced_card_count += quantity
        else:
            value += price * quantity
    return ProfileDeckCollectionResult(
        sets=tuple(
            CollectionSetResult(set_record, len(printings_by_set[set_record.id]))
            for set_record in sets
        ),
        cards=tuple(cards),
        price_currency=currency,
        value=value,
        unpriced_card_count=unpriced_card_count,
        prices_synced_at=prices_synced_at,
    )


async def _load_profile_deck_summary_metadata(
    db: DeckDbSession,
    *,
    deck_ids: list[uuid.UUID],
) -> dict[uuid.UUID, DeckSummaryMetadata]:
    if not deck_ids:
        return {}

    result = await db.execute(
        select(ProfileDeckCard, CardPrinting, ScryfallSet, ProfileDeck.cover_card_printing_id)
        .join(CardPrinting, ProfileDeckCard.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .join(ProfileDeck, ProfileDeckCard.profile_deck_id == ProfileDeck.id)
        .where(ProfileDeckCard.profile_deck_id.in_(deck_ids))
        .order_by(
            ProfileDeckCard.profile_deck_id.asc(),
            CardPrinting.search_name.asc(),
            CardPrinting.collector_number.asc(),
            ProfileDeckCard.created_at.asc(),
            ProfileDeckCard.id.asc(),
        )
    )
    rows = cast(
        list[tuple[ProfileDeckCard, CardPrinting, ScryfallSet, uuid.UUID | None]], result.all()
    )
    cards_by_deck_id: defaultdict[uuid.UUID, list[tuple[CardPrinting, ScryfallSet]]] = defaultdict(list)
    cover_by_deck_id: dict[uuid.UUID, uuid.UUID | None] = {}
    for deck_card, card, set_record, cover_card_printing_id in rows:
        cards_by_deck_id[deck_card.profile_deck_id].append((card, set_record))
        cover_by_deck_id[deck_card.profile_deck_id] = cover_card_printing_id
    return {
        deck_id: _summary_metadata_from_cards(
            cards, cover_card_printing_id=cover_by_deck_id[deck_id]
        )
        for deck_id, cards in cards_by_deck_id.items()
    }


# asyncpg refuses a query with more than 32,767 bound values, and a 2 MiB deck save can name more
# cards than that (#815).
_MAX_IDS_PER_QUERY = 30_000


async def _load_card_printings(
    db: DeckDbSession,
    *,
    card_printing_ids: set[uuid.UUID],
) -> dict[uuid.UUID, tuple[CardPrinting, ScryfallSet]]:
    rows: list[tuple[CardPrinting, ScryfallSet]] = []
    for batch in batched(card_printing_ids, _MAX_IDS_PER_QUERY):
        result = await db.execute(
            select(CardPrinting, ScryfallSet)
            .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
            .where(
                CardPrinting.id.in_(batch),
                CardPrinting.is_allowed_for_beta.is_(True),
                ScryfallSet.is_allowed_for_beta.is_(True),
            )
        )
        rows.extend(cast(list[tuple[CardPrinting, ScryfallSet]], result.all()))
    return {card.id: (card, set_record) for card, set_record in rows}


async def _load_profile_vault_entries(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    card_printing_ids: set[uuid.UUID],
) -> list[ProfileVaultEntry]:
    entries: list[ProfileVaultEntry] = []
    for batch in batched(card_printing_ids, _MAX_IDS_PER_QUERY):
        result = await db.execute(
            select(ProfileVaultEntry).where(
                ProfileVaultEntry.user_id == user_id,
                ProfileVaultEntry.card_printing_id.in_(batch),
                (
                    ProfileVaultEntry.personal_quantity + ProfileVaultEntry.season_floor_quantity
                )
                > 0,
            )
        )
        entries.extend(cast(list[ProfileVaultEntry], result.scalars().all()))
    return entries


async def _next_profile_sort_order(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
) -> int:
    result = await db.execute(
        select(func.max(ProfileDeck.sort_order)).where(ProfileDeck.user_id == user_id)
    )
    current_max = cast(int | None, result.scalars().first())
    return 0 if current_max is None else current_max + 1


async def _flush_profile_deck_name(db: DeckDbSession) -> None:
    """Flush a profile deck's new or changed name.

    A deck that took the name after the caller's name check, in a request that ran at the same
    time, is the same clash as one before it, not a server error (#546).
    """
    try:
        await db.flush()
    except IntegrityError as exc:
        if PROFILE_DECK_NAME_CONSTRAINT not in str(exc.orig):
            raise
        raise ProfileDeckValidationError(
            code="profile_deck_name_exists",
            message="Deck name already exists.",
        ) from exc


def _build_group_results(
    detail_rows: list[tuple[object, CardPrinting, ScryfallSet]],
    *,
    owned_quantity_by_printing_id: dict[uuid.UUID, int],
    max_copies_per_card: int | None = None,
) -> tuple[tuple[ProfileDeckCardGroupResult, ...], bool, bool]:
    grouped_rows: dict[str, list[tuple[object, CardPrinting, ScryfallSet]]] = defaultdict(list)
    for selected_card, card, set_record in detail_rows:
        grouped_rows[card.search_name].append((selected_card, card, set_record))

    groups: list[ProfileDeckCardGroupResult] = []
    has_ownership_warnings = False
    has_copy_limit_warnings = False
    for rows in grouped_rows.values():
        rows_by_printing_id: dict[uuid.UUID, list[tuple[object, CardPrinting, ScryfallSet]]] = (
            defaultdict(list)
        )
        for row in rows:
            rows_by_printing_id[row[1].id].append(row)

        selected_cards: list[ProfileDeckCardResult] = []
        for printing_rows in rows_by_printing_id.values():
            card = printing_rows[0][1]
            set_record = printing_rows[0][2]
            available_owned = (
                len(printing_rows)
                if _is_basic_land(card)
                else owned_quantity_by_printing_id.get(card.id, 0)
            )
            for index, (selected_card, _, _) in enumerate(printing_rows):
                selected_card_id = cast(uuid.UUID, getattr(selected_card, "id"))
                is_owned = index < available_owned
                selected_cards.append(
                    ProfileDeckCardResult(
                        selected_card_id=selected_card_id,
                        card=card,
                        set_record=set_record,
                        is_owned=is_owned,
                        has_ownership_warning=not is_owned,
                    )
                )

        ordered_selected_cards = tuple(sorted(selected_cards, key=_removal_order_key))
        owned_selected_cards = [result for result in selected_cards if result.is_owned]
        representative_source = (
            max(
                owned_selected_cards,
                key=lambda result: (_collector_number_sort_key(result.card), str(result.card.id)),
            )
            if owned_selected_cards
            else min(
                selected_cards,
                key=lambda result: (_collector_number_sort_key(result.card), str(result.card.id)),
            )
        )
        owned_quantity = sum(1 for result in selected_cards if result.is_owned)
        uncovered_quantity = len(selected_cards) - owned_quantity
        has_ownership_warning = uncovered_quantity > 0
        allowed_quantity = (
            None if _is_basic_land(representative_source.card) else max_copies_per_card
        )
        excess_quantity = (
            max(0, len(selected_cards) - allowed_quantity)
            if allowed_quantity is not None
            else 0
        )
        has_copy_limit_warning = excess_quantity > 0
        has_ownership_warnings = has_ownership_warnings or has_ownership_warning
        has_copy_limit_warnings = has_copy_limit_warnings or has_copy_limit_warning
        groups.append(
            ProfileDeckCardGroupResult(
                name=representative_source.card.name,
                representative_card=representative_source.card,
                representative_set=representative_source.set_record,
                total_quantity=len(selected_cards),
                owned_quantity=owned_quantity,
                uncovered_quantity=uncovered_quantity,
                has_ownership_warning=has_ownership_warning,
                selected_cards=ordered_selected_cards,
                allowed_quantity=allowed_quantity,
                excess_quantity=excess_quantity,
                has_copy_limit_warning=has_copy_limit_warning,
            )
        )

    ordered_groups = tuple(
        sorted(
            groups,
            key=lambda group: (
                group.representative_card.search_name,
                _collector_number_sort_key(group.representative_card),
            ),
        )
    )
    return ordered_groups, has_ownership_warnings, has_copy_limit_warnings


def _summary_result(
    deck: ProfileDeck,
    *,
    card_count: int,
    summary_metadata: DeckSummaryMetadata | None = None,
) -> ProfileDeckResult:
    metadata = summary_metadata or DeckSummaryMetadata()
    return ProfileDeckResult(
        deck=deck,
        card_count=card_count,
        representative_card=metadata.representative_card,
        representative_set=metadata.representative_set,
        color_identity=metadata.color_identity,
        key_cards=metadata.key_cards,
        mana_curve=metadata.mana_curve,
    )


def _results_from_decks(
    decks: list[ProfileDeck],
    *,
    counts_by_deck_id: dict[uuid.UUID, int],
    summary_metadata_by_deck_id: dict[uuid.UUID, DeckSummaryMetadata] | None = None,
) -> list[ProfileDeckResult]:
    metadata_by_deck_id = summary_metadata_by_deck_id or {}
    return [
        _summary_result(
            deck,
            card_count=counts_by_deck_id.get(deck.id, 0),
            summary_metadata=metadata_by_deck_id.get(deck.id),
        )
        for deck in decks
    ]


def _profile_vault_quantities(vault_entries: list[ProfileVaultEntry]) -> dict[uuid.UUID, int]:
    # Decks keep no finish: a printing owns its copies over every finish's row (#577).
    quantities: Counter[uuid.UUID] = Counter()
    for entry in vault_entries:
        quantities[entry.card_printing_id] += _profile_vault_total_quantity(entry)
    return quantities


def _build_profile_deck_result(
    deck: ProfileDeck,
    *,
    detail_rows: list[tuple[ProfileDeckCard, CardPrinting, ScryfallSet]],
    vault_entries: list[ProfileVaultEntry],
) -> ProfileDeckResult:
    groups, has_ownership_warnings, _ = _build_group_results(
        cast(list[tuple[object, CardPrinting, ScryfallSet]], detail_rows),
        owned_quantity_by_printing_id=_profile_vault_quantities(vault_entries),
    )
    summary_metadata = _summary_metadata_from_cards(
        [(card, set_record) for _, card, set_record in detail_rows],
        cover_card_printing_id=deck.cover_card_printing_id,
    )
    return ProfileDeckResult(
        deck=deck,
        card_count=len(detail_rows),
        has_ownership_warnings=has_ownership_warnings,
        groups=groups,
        representative_card=summary_metadata.representative_card,
        representative_set=summary_metadata.representative_set,
        color_identity=summary_metadata.color_identity,
        key_cards=summary_metadata.key_cards,
        mana_curve=summary_metadata.mana_curve,
    )


@dataclass(frozen=True)
class _DraftDeckCard:
    """Stands in for a saved deck card row: a draft check saves nothing (#495)."""

    id: uuid.UUID


async def _load_draft_detail_rows(
    db: DeckDbSession,
    *,
    quantities: dict[uuid.UUID, int],
) -> list[tuple[object, CardPrinting, ScryfallSet]] | None:
    """One row per copy, as a saved deck holds them; None when a printing does not exist."""
    if not quantities:
        return []
    # No beta rule, unlike adding a card: a saved deck can keep a printing that lost beta
    # permission, and the builder still needs its tags (AID-383).
    result = await db.execute(
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(CardPrinting.id.in_(quantities))
    )
    rows = cast(list[tuple[CardPrinting, ScryfallSet]], result.all())
    loaded = {card.id: (card, set_record) for card, set_record in rows}
    if loaded.keys() != quantities.keys():
        return None
    return [
        (_DraftDeckCard(id=uuid.uuid4()), *loaded[card_printing_id])
        for card_printing_id, quantity in quantities.items()
        for _ in range(quantity)
    ]


def _draft_check_result(
    detail_rows: list[tuple[object, CardPrinting, ScryfallSet]],
    *,
    owned_quantity_by_printing_id: dict[uuid.UUID, int],
    max_copies_per_card: int | None = None,
) -> DeckOwnershipCheckResult:
    groups, has_ownership_warnings, has_copy_limit_warnings = _build_group_results(
        detail_rows,
        owned_quantity_by_printing_id=owned_quantity_by_printing_id,
        max_copies_per_card=max_copies_per_card,
    )
    return DeckOwnershipCheckResult(
        groups=groups,
        has_ownership_warnings=has_ownership_warnings,
        has_copy_limit_warnings=has_copy_limit_warnings,
    )


async def check_profile_deck_ownership(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    quantities: dict[uuid.UUID, int],
) -> DeckOwnershipCheckResult:
    """A deck-builder draft's groups against the user's own Vault, as a saved deck reads them."""
    detail_rows = await _load_draft_detail_rows(db, quantities=quantities)
    if detail_rows is None:
        raise ProfileDeckValidationError(
            code="card_printing_not_available",
            message="Card printing is not available.",
        )
    vault_entries = await _load_profile_vault_entries(
        db,
        user_id=user_id,
        card_printing_ids=set(quantities),
    )
    return _draft_check_result(
        detail_rows,
        owned_quantity_by_printing_id=_profile_vault_quantities(vault_entries),
    )


async def _write_profile_deck_save_failure_audit(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    # None when the deck was never made (a rejected import).
    deck_id: uuid.UUID | None,
    request_id: str | None,
    reason: str,
    card_count: int,
) -> None:
    await write_audit_event(
        db,
        action="deck.save",
        outcome=AuditOutcome.FAILED,
        actor_user_id=user_id,
        resource_type="profile_deck",
        resource_id=deck_id,
        request_id=request_id,
        metadata={"reason": reason, "card_count": card_count},
    )


async def _add_profile_deck(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    name: str,
    minimum_legal_card_count: int | None,
    request_id: str | None,
    timestamp: datetime,
    is_collection: bool = False,
    set_ids: Sequence[uuid.UUID] = (),
) -> ProfileDeck:
    """Validate and add one empty profile deck or Collection with its create audit; the caller
    commits."""
    normalized_name = _normalize_profile_deck_name(name)
    collection_set_ids = await _new_deck_set_ids(
        db,
        minimum_legal_card_count=minimum_legal_card_count,
        is_collection=is_collection,
        set_ids=set_ids,
    )
    if await _load_profile_deck_by_name(db, user_id=user_id, name=normalized_name) is not None:
        raise ProfileDeckValidationError(
            code="profile_deck_name_exists",
            message="Deck name already exists.",
        )

    deck = ProfileDeck(
        id=uuid.uuid4(),
        user_id=user_id,
        name=normalized_name,
        minimum_legal_card_count=minimum_legal_card_count,
        is_collection=is_collection,
        sort_order=await _next_profile_sort_order(db, user_id=user_id),
        created_at=timestamp,
        updated_at=timestamp,
    )
    db.add(deck)
    await _flush_profile_deck_name(db)
    for set_id in collection_set_ids:
        db.add(ProfileDeckCollectionSet(profile_deck_id=deck.id, set_id=set_id))
    metadata: dict[str, object] = {
        "name": deck.name,
        "minimum_legal_card_count": deck.minimum_legal_card_count,
        "sort_order": deck.sort_order,
    }
    if is_collection:
        metadata["collection_set_ids"] = [str(set_id) for set_id in collection_set_ids]
    await write_audit_event(
        db,
        action="deck.create",
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=user_id,
        resource_type="profile_deck",
        resource_id=deck.id,
        request_id=request_id,
        metadata=metadata,
    )
    return deck


async def create_profile_deck(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    name: str,
    minimum_legal_card_count: int | None,
    is_collection: bool = False,
    set_ids: Sequence[uuid.UUID] = (),
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileDeckResult:
    try:
        deck = await _add_profile_deck(
            db,
            user_id=user_id,
            name=name,
            minimum_legal_card_count=minimum_legal_card_count,
            request_id=request_id,
            timestamp=now or utc_now(),
            is_collection=is_collection,
            set_ids=set_ids,
        )
        await db.commit()
        if is_collection:
            # A new Collection already holds its sets' Vault cards.
            return await _load_profile_deck_summary(db, deck)
        return _summary_result(deck, card_count=0)
    except Exception:
        await db.rollback()
        raise


async def list_profile_decks(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
) -> list[ProfileDeckResult]:
    decks = await _load_profile_decks(db, user_id=user_id)
    counts_by_deck_id = await _load_profile_deck_counts(db, user_id=user_id, decks=decks)
    summary_metadata_by_deck_id = await _load_profile_deck_summary_metadata(
        db,
        deck_ids=[deck.id for deck in decks],
    )
    return _results_from_decks(
        decks,
        counts_by_deck_id=counts_by_deck_id,
        summary_metadata_by_deck_id=summary_metadata_by_deck_id,
    )


async def list_profile_deck_card_usage(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    card_name: str,
) -> list[DeckCardUsage]:
    # By search name, as deck grouping matches, so every printing of the card counts.
    result = await db.execute(
        select(ProfileDeck.id, ProfileDeck.name, func.count(ProfileDeckCard.id))
        .join(ProfileDeckCard, ProfileDeckCard.profile_deck_id == ProfileDeck.id)
        .join(CardPrinting, CardPrinting.id == ProfileDeckCard.card_printing_id)
        .where(
            ProfileDeck.user_id == user_id,
            CardPrinting.search_name == card_name.casefold(),
        )
        .group_by(ProfileDeck.id, ProfileDeck.name, ProfileDeck.sort_order, ProfileDeck.created_at)
        .order_by(ProfileDeck.sort_order.asc(), ProfileDeck.created_at.asc())
    )
    rows = cast(list[tuple[uuid.UUID, str, int]], result.all())
    return [
        DeckCardUsage(deck_id=deck_id, name=name, copy_count=int(count))
        for deck_id, name, count in rows
    ]


async def get_profile_deck(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
) -> ProfileDeckResult:
    deck = await _load_profile_deck(db, user_id=user_id, deck_id=deck_id)
    if deck is None:
        raise ProfileDeckNotFoundError()
    if deck.is_collection:
        collection = await _load_collection(db, user_id=user_id, deck_id=deck.id)
        return ProfileDeckResult(
            deck=deck,
            card_count=sum(card.quantity for card in collection.cards),
            collection=collection,
        )
    detail_rows = await _load_profile_deck_card_rows(db, deck_id=deck.id)
    vault_entries = await _load_profile_vault_entries(
        db,
        user_id=user_id,
        card_printing_ids={card.id for _, card, _ in detail_rows},
    )
    return _build_profile_deck_result(deck, detail_rows=detail_rows, vault_entries=vault_entries)


async def _write_profile_deck_cards(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
    cards: list[ProfileDeckSaveCard],
    version: str | None,
    request_id: str | None,
    timestamp: datetime,
) -> ProfileDeckResult:
    """Validate and write a deck's full card list with its save audit; the caller commits."""
    # Locked before its cards are read, so a second save of this deck (another tab) waits
    # and reads this one's cards instead of adding the same new cards again (#420).
    deck = await _load_profile_deck(db, user_id=user_id, deck_id=deck_id, for_update=True)
    if deck is None:
        raise ProfileDeckNotFoundError()
    if deck.is_collection:
        raise ProfileDeckValidationError(
            code="collection_cards_from_vault",
            message="A Collection's cards come from your Vault. Add or remove them in your Vault.",
        )

    existing_rows = await _load_profile_deck_card_rows(db, deck_id=deck.id)
    existing_by_selected_card_id = {
        selected_card.id: (selected_card, card, set_record)
        for selected_card, card, set_record in existing_rows
    }
    # Checked under the deck lock and before the entry ids, so an old draft hears the deck changed.
    current_cards = _current_save_cards(
        version, cards, {selected_card.id: card.id for selected_card, card, _ in existing_rows}
    )
    if current_cards is None:
        raise ProfileDeckStaleError()
    cards = current_cards

    seen_selected_card_ids: set[uuid.UUID] = set()
    new_card_printing_ids = {
        item.card_printing_id for item in cards if item.selected_card_id is None
    }
    for item in cards:
        if item.selected_card_id is None:
            continue
        if item.selected_card_id in seen_selected_card_ids:
            raise ProfileDeckValidationError(
                code="duplicate_profile_deck_selected_card",
                message="A card in this deck is listed twice. Refresh the page and save again.",
            )
        existing = existing_by_selected_card_id.get(item.selected_card_id)
        if existing is None:
            raise ProfileDeckValidationError(
                code="unknown_profile_deck_selected_card",
                message="A card in this save left the deck. Refresh the page and save again.",
            )
        if existing[0].card_printing_id != item.card_printing_id:
            raise ProfileDeckValidationError(
                code="profile_deck_selected_card_mismatch",
                message="A card in this save doesn't match the deck. Refresh the page.",
            )
        seen_selected_card_ids.add(item.selected_card_id)

    loaded_new_cards = await _load_card_printings(
        db,
        card_printing_ids=new_card_printing_ids,
    )
    missing_new_card_ids = sorted(new_card_printing_ids - loaded_new_cards.keys(), key=str)
    if missing_new_card_ids:
        raise ProfileDeckValidationError(
            code="card_printing_not_available",
            message="Card printing is not available.",
        )

    final_rows: list[tuple[ProfileDeckCard, CardPrinting, ScryfallSet]] = []
    for item in cards:
        if item.selected_card_id is not None:
            final_rows.append(existing_by_selected_card_id[item.selected_card_id])
            continue

        card, set_record = loaded_new_cards[item.card_printing_id]
        selected_card = ProfileDeckCard(
            id=uuid.uuid4(),
            profile_deck_id=deck.id,
            card_printing_id=card.id,
            created_at=timestamp,
        )
        db.add(selected_card)
        final_rows.append((selected_card, card, set_record))

    removed_selected_card_ids = [
        selected_card_id
        for selected_card_id in existing_by_selected_card_id
        if selected_card_id not in seen_selected_card_ids
    ]
    for batch in batched(removed_selected_card_ids, _MAX_IDS_PER_QUERY):
        # "fetch": the default compares every loaded card with every id, 8 seconds for 10,000.
        await db.execute(
            delete(ProfileDeckCard)
            .where(ProfileDeckCard.id.in_(batch))
            .execution_options(synchronize_session="fetch")
        )

    deck.updated_at = timestamp
    await db.flush()

    vault_entries = await _load_profile_vault_entries(
        db,
        user_id=user_id,
        card_printing_ids={card.id for _, card, _ in final_rows},
    )
    result = _build_profile_deck_result(
        deck,
        detail_rows=final_rows,
        vault_entries=vault_entries,
    )
    await write_audit_event(
        db,
        action="deck.save",
        outcome=AuditOutcome.SUCCEEDED,
        actor_user_id=user_id,
        resource_type="profile_deck",
        resource_id=deck.id,
        request_id=request_id,
        metadata={
            "card_count": result.card_count,
            "group_count": len(result.groups),
            "has_ownership_warnings": result.has_ownership_warnings,
            "removed_selected_card_ids": [str(value) for value in removed_selected_card_ids],
        },
    )
    return result


async def save_profile_deck_cards(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
    cards: list[ProfileDeckSaveCard],
    version: str | None = None,
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileDeckResult:
    """Replace the deck's cards with `cards`.

    `version` is the version of the cards the list was built on; a different list built on
    cards the deck no longer holds, or with no version, is refused (#810).
    """
    try:
        result = await _write_profile_deck_cards(
            db,
            user_id=user_id,
            deck_id=deck_id,
            cards=cards,
            version=version,
            request_id=request_id,
            timestamp=now or utc_now(),
        )
        await db.commit()
        return result
    except ProfileDeckServiceError as exc:
        await db.rollback()
        await _write_profile_deck_save_failure_audit(
            db,
            user_id=user_id,
            deck_id=deck_id,
            request_id=request_id,
            reason=exc.code,
            card_count=len(cards),
        )
        await db.commit()
        raise
    except Exception:
        await db.rollback()
        raise


def check_import_row_count(count: int) -> None:
    # Commit re-checks the import limits instead of trusting the preview.
    if count > limits.MAX_ROWS:
        raise _import_rejected(
            "import_row_limit_exceeded", f"Import must have {limits.MAX_ROWS:,} rows or fewer."
        )


def _import_rejected(
    code: str, message: str, items: Iterable[ProfileDeckImportItem] = ()
) -> ProfileDeckValidationError:
    line_numbers = sorted({item.line_number for item in items if item.line_number is not None})
    return ProfileDeckValidationError(
        code=code,
        message=f"{message} No changes were made.",
        details={"line_numbers": line_numbers} if line_numbers else None,
    )


def _has_valid_quantity(item: ProfileDeckImportItem) -> bool:
    return 0 < item.quantity <= limits.MAX_ROW_QUANTITY


async def import_profile_deck(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    name: str,
    minimum_legal_card_count: int,
    items: list[ProfileDeckImportItem],
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileDeckResult:
    """Create one profile deck from reviewed import rows: the deck and every card, or nothing (#113).

    Mainboard and commander rows go into the deck; a row from any other section rejects
    the import. Rows for one printing are summed. The deck uses the same name, size,
    position and card rules as a deck made and saved by hand; the Vault is never changed.
    """
    timestamp = now or utc_now()
    try:
        check_import_row_count(len(items))
        if not items:
            raise _import_rejected("import_no_rows", "The import has no rows to add.")
        excluded = [item for item in items if item.section not in _IMPORT_DECK_SECTIONS]
        if excluded:
            raise _import_rejected(
                "import_section_not_supported",
                "Only mainboard and commander rows can be added to a deck.",
                excluded,
            )
        bad_quantities = [item for item in items if not _has_valid_quantity(item)]
        if bad_quantities:
            raise _import_rejected(
                "import_invalid_quantity",
                f"Each row must add 1 to {limits.MAX_ROW_QUANTITY:,} copies.",
                bad_quantities,
            )

        quantities: Counter[uuid.UUID] = Counter()
        for item in items:
            quantities[item.card_printing_id] += item.quantity
        if quantities.total() > limits.MAX_DECK_CARDS:
            raise _import_rejected(
                "import_deck_too_large",
                f"The deck must have {limits.MAX_DECK_CARDS:,} cards or fewer.",
            )
        # The card save checks these again; checking here first names the rejected rows.
        available = await _load_card_printings(db, card_printing_ids=set(quantities))
        unavailable = [item for item in items if item.card_printing_id not in available]
        if unavailable:
            raise _import_rejected(
                "import_printing_not_available",
                "A card printing in the import is not available in PSL.",
                unavailable,
            )

        deck = await _add_profile_deck(
            db,
            user_id=user_id,
            name=name,
            minimum_legal_card_count=minimum_legal_card_count,
            request_id=request_id,
            timestamp=timestamp,
        )
        result = await _write_profile_deck_cards(
            db,
            user_id=user_id,
            deck_id=deck.id,
            # One exact-printing deck card per copy, in first-row order.
            cards=[
                ProfileDeckSaveCard(selected_card_id=None, card_printing_id=card_id)
                for card_id, quantity in quantities.items()
                for _ in range(quantity)
            ],
            # The deck was just made, so it is empty.
            version=deck_cards_version({}),
            request_id=request_id,
            timestamp=timestamp,
        )
        await db.commit()
        return result
    except ProfileDeckServiceError as exc:
        await db.rollback()
        await _write_profile_deck_save_failure_audit(
            db,
            user_id=user_id,
            deck_id=None,
            request_id=request_id,
            reason=exc.code,
            # Copies, as a deck save counts them; a row with an invalid quantity adds none.
            card_count=sum(item.quantity for item in items if _has_valid_quantity(item)),
        )
        await db.commit()
        raise
    except Exception:
        await db.rollback()
        raise


async def copy_profile_deck(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileDeckResult:
    timestamp = now or utc_now()

    try:
        source = await _load_profile_deck(db, user_id=user_id, deck_id=deck_id)
        if source is None:
            raise ProfileDeckNotFoundError()

        decks = await _load_profile_decks(db, user_id=user_id)
        source_rows = await _load_profile_deck_card_rows(db, deck_id=source.id)
        copied_name = _copy_name(
            source.name,
            {deck.name for deck in decks},
            suffix=PROFILE_DECK_COPY_SUFFIX,
        )
        copied_deck = ProfileDeck(
            id=uuid.uuid4(),
            user_id=user_id,
            name=copied_name,
            minimum_legal_card_count=source.minimum_legal_card_count,
            is_collection=source.is_collection,
            sort_order=max((deck.sort_order for deck in decks), default=-1) + 1,
            cover_card_printing_id=_kept_cover(source.cover_card_printing_id, source_rows),
            created_at=timestamp,
            updated_at=timestamp,
        )
        db.add(copied_deck)
        await _flush_profile_deck_name(db)
        # A Collection's copy keeps its sets (AID-500); it has no cards of its own.
        if source.is_collection:
            for set_id in await _load_collection_set_ids(db, deck_id=source.id):
                db.add(ProfileDeckCollectionSet(profile_deck_id=copied_deck.id, set_id=set_id))

        copied_rows: list[tuple[ProfileDeckCard, CardPrinting, ScryfallSet]] = []
        for _, card, set_record in source_rows:
            copied_card = ProfileDeckCard(
                id=uuid.uuid4(),
                profile_deck_id=copied_deck.id,
                card_printing_id=card.id,
                created_at=timestamp,
            )
            db.add(copied_card)
            copied_rows.append((copied_card, card, set_record))
        await db.flush()

        await write_audit_event(
            db,
            action="deck.copy",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=user_id,
            resource_type="profile_deck",
            resource_id=copied_deck.id,
            request_id=request_id,
            metadata={
                "source_deck_id": str(source.id),
                "source_name": source.name,
                "copied_name": copied_deck.name,
                "minimum_legal_card_count": copied_deck.minimum_legal_card_count,
                "sort_order": copied_deck.sort_order,
                "card_count": len(copied_rows),
            },
        )
        await db.commit()

        if copied_deck.is_collection:
            return await _load_profile_deck_summary(db, copied_deck)
        vault_entries = await _load_profile_vault_entries(
            db,
            user_id=user_id,
            card_printing_ids={card.id for _, card, _ in copied_rows},
        )
        return _build_profile_deck_result(
            copied_deck,
            detail_rows=copied_rows,
            vault_entries=vault_entries,
        )
    except ProfileDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def delete_profile_deck(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
    request_id: str | None = None,
) -> None:
    try:
        # Deck before cards, the order a save locks them in, so the two cannot deadlock (#420).
        deck = await _load_profile_deck(db, user_id=user_id, deck_id=deck_id, for_update=True)
        if deck is None:
            raise ProfileDeckNotFoundError()

        await db.execute(delete(ProfileDeckCard).where(ProfileDeckCard.profile_deck_id == deck.id))
        await db.execute(delete(ProfileDeck).where(ProfileDeck.id == deck.id))
        await write_audit_event(
            db,
            action="deck.delete",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=user_id,
            resource_type="profile_deck",
            resource_id=deck.id,
            request_id=request_id,
            metadata={
                "name": deck.name,
                "minimum_legal_card_count": deck.minimum_legal_card_count,
            },
        )
        await db.commit()
    except ProfileDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def rename_profile_deck(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
    name: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileDeckResult:
    normalized_name = _normalize_profile_deck_name(name)

    try:
        # Locked first, so a rename racing this one waits and audits the name this one leaves.
        deck = await _load_profile_deck(db, user_id=user_id, deck_id=deck_id, for_update=True)
        if deck is None:
            raise ProfileDeckNotFoundError()
        # Deck creation's name rule; the deck's own name is no clash.
        same_name = await _load_profile_deck_by_name(db, user_id=user_id, name=normalized_name)
        if same_name is not None and same_name.id != deck.id:
            raise ProfileDeckValidationError(
                code="profile_deck_name_exists",
                message="Deck name already exists.",
            )

        old_name = deck.name
        deck.name = normalized_name
        deck.updated_at = now or utc_now()
        await _flush_profile_deck_name(db)
        await write_audit_event(
            db,
            action="profile_deck.rename",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=user_id,
            resource_type="profile_deck",
            resource_id=deck.id,
            request_id=request_id,
            metadata={"old_name": old_name, "new_name": deck.name},
        )
        await db.commit()
        return await _load_profile_deck_summary(db, deck)
    except Exception:
        await db.rollback()
        raise


def _cover_change_metadata(
    old_cover: uuid.UUID | None, new_cover: uuid.UUID | None
) -> dict[str, str | None]:
    return {
        "old_cover_card_printing_id": str(old_cover) if old_cover else None,
        "new_cover_card_printing_id": str(new_cover) if new_cover else None,
    }


def _kept_cover(
    cover_card_printing_id: uuid.UUID | None,
    rows: Iterable[tuple[object, CardPrinting, ScryfallSet]],
) -> uuid.UUID | None:
    """A copied deck's cover: the source's chosen cover when its card is among the copied rows."""
    return next((card.id for _, card, _ in rows if card.id == cover_card_printing_id), None)


async def _profile_deck_holds_card(
    db: DeckDbSession, *, deck_id: uuid.UUID, card_printing_id: uuid.UUID
) -> bool:
    result = await db.execute(
        select(ProfileDeckCard.id)
        .where(
            ProfileDeckCard.profile_deck_id == deck_id,
            ProfileDeckCard.card_printing_id == card_printing_id,
        )
        .limit(1)
    )
    return result.scalar_one_or_none() is not None


async def set_profile_deck_cover(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
    cover_card_printing_id: uuid.UUID | None,
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileDeckResult:
    """Chooses the deck's cover from its cards (#467); None goes back to the default cover."""
    try:
        # Locked first, so a cover change racing this one waits and audits the cover this one leaves.
        deck = await _load_profile_deck(db, user_id=user_id, deck_id=deck_id, for_update=True)
        if deck is None:
            raise ProfileDeckNotFoundError()
        if cover_card_printing_id is not None and not await _profile_deck_holds_card(
            db, deck_id=deck.id, card_printing_id=cover_card_printing_id
        ):
            raise ProfileDeckValidationError(
                code="cover_card_not_in_deck",
                message="That card is not in this deck.",
            )

        old_cover = deck.cover_card_printing_id
        # Use default is always offered (AID-430): with nothing chosen it changes and audits nothing.
        if old_cover is not None or cover_card_printing_id is not None:
            deck.cover_card_printing_id = cover_card_printing_id
            deck.updated_at = now or utc_now()
            await db.flush()
            await write_audit_event(
                db,
                action="profile_deck.cover",
                outcome=AuditOutcome.SUCCEEDED,
                actor_user_id=user_id,
                resource_type="profile_deck",
                resource_id=deck.id,
                request_id=request_id,
                metadata=_cover_change_metadata(old_cover, cover_card_printing_id),
            )
        await db.commit()
        return await _load_profile_deck_summary(db, deck)
    except Exception:
        await db.rollback()
        raise


async def _load_profile_deck_summary(db: DeckDbSession, deck: ProfileDeck) -> ProfileDeckResult:
    """The deck as a deck library lists it, cover included."""
    counts_by_deck_id = await _load_profile_deck_counts(db, user_id=deck.user_id, decks=[deck])
    summary_metadata_by_deck_id = await _load_profile_deck_summary_metadata(db, deck_ids=[deck.id])
    return _summary_result(
        deck,
        card_count=counts_by_deck_id.get(deck.id, 0),
        summary_metadata=summary_metadata_by_deck_id.get(deck.id),
    )


async def reorder_profile_decks(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_ids: list[uuid.UUID],
    request_id: str | None = None,
    now: datetime | None = None,
) -> list[ProfileDeckResult]:
    timestamp = now or utc_now()

    try:
        decks = await _load_profile_decks(db, user_id=user_id)
        existing_ids = [deck.id for deck in decks]
        if len(set(deck_ids)) != len(deck_ids) or set(existing_ids) != set(deck_ids):
            raise ProfileDeckValidationError(
                code="invalid_profile_deck_order",
                message="The new order must list each of your decks once. Refresh the page.",
            )

        decks_by_id = {deck.id: deck for deck in decks}
        reordered: list[ProfileDeck] = []
        for position, deck_id in enumerate(deck_ids):
            deck = decks_by_id[deck_id]
            deck.sort_order = position
            deck.updated_at = timestamp
            reordered.append(deck)

        await db.flush()
        await write_audit_event(
            db,
            action="deck.reorder",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=user_id,
            resource_type="profile_deck_collection",
            request_id=request_id,
            metadata={"deck_ids": [str(deck_id) for deck_id in deck_ids]},
        )
        await db.commit()

        counts_by_deck_id = await _load_profile_deck_counts(db, user_id=user_id, decks=reordered)
        return _results_from_decks(reordered, counts_by_deck_id=counts_by_deck_id)
    except ProfileDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


__all__ = [
    "CollectionCardResult",
    "CollectionSetResult",
    "DeckCardUsage",
    "DeckDbSession",
    "DeckOwnershipCheckResult",
    "ProfileDeckCardGroupResult",
    "ProfileDeckCardResult",
    "ProfileDeckCollectionResult",
    "ProfileDeckDbSession",
    "ProfileDeckImportItem",
    "ProfileDeckNotFoundError",
    "ProfileDeckResult",
    "ProfileDeckSaveCard",
    "ProfileDeckServiceError",
    "ProfileDeckValidationError",
    "check_import_row_count",
    "check_profile_deck_ownership",
    "copy_profile_deck",
    "create_profile_deck",
    "delete_profile_deck",
    "get_profile_deck",
    "import_profile_deck",
    "list_profile_deck_card_usage",
    "list_profile_decks",
    "rename_profile_deck",
    "reorder_profile_decks",
    "save_profile_deck_cards",
    "set_profile_deck_cover",
]
