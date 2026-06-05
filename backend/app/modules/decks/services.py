from __future__ import annotations

import re
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol, cast

from sqlalchemy import delete, func, select

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks.models import (
    ProfileDeck,
    ProfileDeckCard,
    SeasonDeck,
    SeasonDeckCard,
)
from app.modules.seasons.models import (
    Season,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
)
from app.modules.vault.models import ProfileVaultEntry, SeasonCardPoolEntry

DECK_NAME_MAX_LENGTH = 120
PROFILE_DECK_COPY_SUFFIX = " (Copy)"
SEASON_DECK_EXPORT_SUFFIX = " (Season Copy)"
_COLLECTOR_NUMBER_RE = re.compile(r"^(\d+)(.*)$")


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


@dataclass(frozen=True)
class ProfileDeckResult:
    deck: ProfileDeck
    card_count: int = 0
    has_ownership_warnings: bool = False
    groups: tuple[ProfileDeckCardGroupResult, ...] = ()


@dataclass(frozen=True)
class SeasonDeckResult:
    deck: SeasonDeck
    season: Season
    card_count: int = 0
    minimum_legal_card_count: int = 0
    max_copies_per_card: int | None = None
    has_minimum_size_warning: bool = False
    minimum_size_shortfall: int = 0
    has_ownership_warnings: bool = False
    has_copy_limit_warnings: bool = False
    groups: tuple[ProfileDeckCardGroupResult, ...] = ()


class ProfileDeckServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class ProfileDeckNotFoundError(ProfileDeckServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="profile_deck_not_found",
            message="Profile deck not found.",
        )


class ProfileDeckValidationError(ProfileDeckServiceError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(status_code=422, code=code, message=message)


class SeasonDeckServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class SeasonDeckNotFoundError(SeasonDeckServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="season_deck_not_found",
            message="Season deck not found.",
        )


class SeasonDeckValidationError(SeasonDeckServiceError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(status_code=422, code=code, message=message)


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


def _normalize_season_deck_name(value: str) -> str:
    normalized = value.strip()
    if not normalized:
        raise SeasonDeckValidationError(
            code="invalid_season_deck_name",
            message="Deck name is required.",
        )
    if len(normalized) > DECK_NAME_MAX_LENGTH:
        raise SeasonDeckValidationError(
            code="invalid_season_deck_name",
            message=f"Deck name must be {DECK_NAME_MAX_LENGTH} characters or fewer.",
        )
    return normalized


def _validate_minimum_legal_card_count(value: int) -> None:
    if value < 1:
        raise ProfileDeckValidationError(
            code="invalid_minimum_legal_card_count",
            message="Minimum legal card count must be at least 1.",
        )


def _copy_name(base_name: str, existing_names: set[str], *, suffix: str) -> str:
    candidate = f"{base_name}{suffix}"
    if candidate not in existing_names:
        return candidate

    suffix_number = 2
    base_suffix = suffix[:-1]
    while True:
        candidate = f"{base_name}{base_suffix} {suffix_number})"
        if candidate not in existing_names:
            return candidate
        suffix_number += 1


def _is_basic_land(card: CardPrinting) -> bool:
    return "basic land" in (card.type_line or "").casefold()


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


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


async def _load_profile_deck(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
) -> ProfileDeck | None:
    result = await db.execute(
        select(ProfileDeck).where(
            ProfileDeck.user_id == user_id,
            ProfileDeck.id == deck_id,
        )
    )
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


async def _load_season(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
) -> Season | None:
    result = await db.execute(select(Season).where(Season.id == season_id))
    return cast(Season | None, result.scalars().first())


async def _load_active_season_participant(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> SeasonParticipant | None:
    result = await db.execute(
        select(SeasonParticipant).where(
            SeasonParticipant.season_id == season_id,
            SeasonParticipant.user_id == user_id,
            SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
        )
    )
    return cast(SeasonParticipant | None, result.scalars().first())


async def _load_season_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
) -> SeasonDeck | None:
    result = await db.execute(
        select(SeasonDeck).where(
            SeasonDeck.season_id == season_id,
            SeasonDeck.user_id == user_id,
            SeasonDeck.id == deck_id,
        )
    )
    return cast(SeasonDeck | None, result.scalars().first())


async def _load_season_deck_by_name(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    name: str,
) -> SeasonDeck | None:
    result = await db.execute(
        select(SeasonDeck).where(
            SeasonDeck.season_id == season_id,
            SeasonDeck.user_id == user_id,
            SeasonDeck.name == name,
        )
    )
    return cast(SeasonDeck | None, result.scalars().first())


async def _load_season_decks(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> list[SeasonDeck]:
    result = await db.execute(
        select(SeasonDeck)
        .where(
            SeasonDeck.season_id == season_id,
            SeasonDeck.user_id == user_id,
        )
        .order_by(SeasonDeck.sort_order.asc(), SeasonDeck.created_at.asc())
    )
    return cast(list[SeasonDeck], result.scalars().all())


async def _load_season_deck_card_rows(
    db: DeckDbSession,
    *,
    deck_id: uuid.UUID,
) -> list[tuple[SeasonDeckCard, CardPrinting, ScryfallSet]]:
    result = await db.execute(
        select(SeasonDeckCard, CardPrinting, ScryfallSet)
        .join(CardPrinting, SeasonDeckCard.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(SeasonDeckCard.season_deck_id == deck_id)
        .order_by(
            CardPrinting.search_name.asc(),
            CardPrinting.collector_number.asc(),
            SeasonDeckCard.created_at.asc(),
            SeasonDeckCard.id.asc(),
        )
    )
    return cast(list[tuple[SeasonDeckCard, CardPrinting, ScryfallSet]], result.all())


async def _load_season_deck_card_counts(
    db: DeckDbSession,
    *,
    deck_ids: list[uuid.UUID],
) -> dict[uuid.UUID, int]:
    if not deck_ids:
        return {}
    result = await db.execute(
        select(SeasonDeckCard.season_deck_id, func.count(SeasonDeckCard.id))
        .where(SeasonDeckCard.season_deck_id.in_(deck_ids))
        .group_by(SeasonDeckCard.season_deck_id)
    )
    rows = cast(list[tuple[uuid.UUID, int]], result.all())
    return {deck_id: int(count) for deck_id, count in rows}


async def _load_card_printings(
    db: DeckDbSession,
    *,
    card_printing_ids: set[uuid.UUID],
) -> dict[uuid.UUID, tuple[CardPrinting, ScryfallSet]]:
    if not card_printing_ids:
        return {}
    result = await db.execute(
        select(CardPrinting, ScryfallSet)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(
            CardPrinting.id.in_(card_printing_ids),
            CardPrinting.is_allowed_for_beta.is_(True),
            ScryfallSet.is_allowed_for_beta.is_(True),
        )
    )
    rows = cast(list[tuple[CardPrinting, ScryfallSet]], result.all())
    return {card.id: (card, set_record) for card, set_record in rows}


async def _load_profile_vault_entries(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    card_printing_ids: set[uuid.UUID],
) -> list[ProfileVaultEntry]:
    if not card_printing_ids:
        return []
    result = await db.execute(
        select(ProfileVaultEntry).where(
            ProfileVaultEntry.user_id == user_id,
            ProfileVaultEntry.card_printing_id.in_(card_printing_ids),
            (
                ProfileVaultEntry.personal_quantity + ProfileVaultEntry.season_floor_quantity
            )
            > 0,
        )
    )
    return cast(list[ProfileVaultEntry], result.scalars().all())


async def _load_season_card_pool_entries(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    card_printing_ids: set[uuid.UUID],
) -> list[SeasonCardPoolEntry]:
    if not card_printing_ids:
        return []
    result = await db.execute(
        select(SeasonCardPoolEntry).where(
            SeasonCardPoolEntry.season_id == season_id,
            SeasonCardPoolEntry.user_id == user_id,
            SeasonCardPoolEntry.card_printing_id.in_(card_printing_ids),
            SeasonCardPoolEntry.quantity > 0,
        )
    )
    return cast(list[SeasonCardPoolEntry], result.scalars().all())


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


async def _next_season_sort_order(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
) -> int:
    result = await db.execute(
        select(func.max(SeasonDeck.sort_order)).where(
            SeasonDeck.season_id == season_id,
            SeasonDeck.user_id == user_id,
        )
    )
    current_max = cast(int | None, result.scalars().first())
    return 0 if current_max is None else current_max + 1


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


def _summary_result(deck: ProfileDeck, *, card_count: int) -> ProfileDeckResult:
    return ProfileDeckResult(deck=deck, card_count=card_count)


def _results_from_decks(
    decks: list[ProfileDeck],
    *,
    counts_by_deck_id: dict[uuid.UUID, int],
) -> list[ProfileDeckResult]:
    return [
        _summary_result(deck, card_count=counts_by_deck_id.get(deck.id, 0))
        for deck in decks
    ]


def _build_profile_deck_result(
    deck: ProfileDeck,
    *,
    detail_rows: list[tuple[ProfileDeckCard, CardPrinting, ScryfallSet]],
    vault_entries: list[ProfileVaultEntry],
) -> ProfileDeckResult:
    vault_quantity_by_printing_id = {
        entry.card_printing_id: _profile_vault_total_quantity(entry)
        for entry in vault_entries
    }
    groups, has_ownership_warnings, _ = _build_group_results(
        cast(list[tuple[object, CardPrinting, ScryfallSet]], detail_rows),
        owned_quantity_by_printing_id=vault_quantity_by_printing_id,
    )
    return ProfileDeckResult(
        deck=deck,
        card_count=len(detail_rows),
        has_ownership_warnings=has_ownership_warnings,
        groups=groups,
    )


def _summary_season_result(
    deck: SeasonDeck,
    *,
    season: Season,
    card_count: int,
) -> SeasonDeckResult:
    minimum_legal_card_count = season.deck_minimum_size
    minimum_size_shortfall = max(0, minimum_legal_card_count - card_count)
    return SeasonDeckResult(
        deck=deck,
        season=season,
        card_count=card_count,
        minimum_legal_card_count=minimum_legal_card_count,
        max_copies_per_card=season.max_copies_per_card,
        has_minimum_size_warning=minimum_size_shortfall > 0,
        minimum_size_shortfall=minimum_size_shortfall,
    )


def _season_results_from_decks(
    decks: list[SeasonDeck],
    *,
    season: Season,
    counts_by_deck_id: dict[uuid.UUID, int],
) -> list[SeasonDeckResult]:
    return [
        _summary_season_result(
            deck,
            season=season,
            card_count=counts_by_deck_id.get(deck.id, 0),
        )
        for deck in decks
    ]


def _build_season_deck_result(
    deck: SeasonDeck,
    *,
    season: Season,
    detail_rows: list[tuple[SeasonDeckCard, CardPrinting, ScryfallSet]],
    season_pool_entries: list[SeasonCardPoolEntry],
) -> SeasonDeckResult:
    owned_quantity_by_printing_id: dict[uuid.UUID, int] = defaultdict(int)
    for entry in season_pool_entries:
        owned_quantity_by_printing_id[entry.card_printing_id] += entry.quantity
    groups, has_ownership_warnings, has_copy_limit_warnings = _build_group_results(
        cast(list[tuple[object, CardPrinting, ScryfallSet]], detail_rows),
        owned_quantity_by_printing_id=dict(owned_quantity_by_printing_id),
        max_copies_per_card=season.max_copies_per_card,
    )
    minimum_legal_card_count = season.deck_minimum_size
    minimum_size_shortfall = max(0, minimum_legal_card_count - len(detail_rows))
    return SeasonDeckResult(
        deck=deck,
        season=season,
        card_count=len(detail_rows),
        minimum_legal_card_count=minimum_legal_card_count,
        max_copies_per_card=season.max_copies_per_card,
        has_minimum_size_warning=minimum_size_shortfall > 0,
        minimum_size_shortfall=minimum_size_shortfall,
        has_ownership_warnings=has_ownership_warnings,
        has_copy_limit_warnings=has_copy_limit_warnings,
        groups=groups,
    )


async def _write_profile_deck_save_failure_audit(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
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


async def _write_season_deck_save_failure_audit(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
    request_id: str | None,
    reason: str,
    card_count: int,
) -> None:
    await write_audit_event(
        db,
        action="deck.save",
        outcome=AuditOutcome.FAILED,
        actor_user_id=user_id,
        season_id=season_id,
        resource_type="season_deck",
        resource_id=deck_id,
        request_id=request_id,
        metadata={"reason": reason, "card_count": card_count},
    )


def _validate_season_card_for_save(
    *,
    season: Season,
    card: CardPrinting,
    set_record: ScryfallSet,
) -> None:
    if season.selected_set_id is None or card.set_id != season.selected_set_id:
        raise SeasonDeckValidationError(
            code="card_not_in_selected_set",
            message="Card printing is not in the season selected set.",
        )
    if set_record.id != season.selected_set_id:
        raise SeasonDeckValidationError(
            code="card_not_in_selected_set",
            message="Card printing is not in the season selected set.",
        )


async def _require_season_write_participant(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
) -> tuple[Season, SeasonParticipant]:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SeasonDeckNotFoundError()
    participant = await _load_active_season_participant(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    )
    if participant is None:
        raise SeasonDeckNotFoundError()
    return season, participant


async def _require_season_deck_read_owner(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...],
) -> tuple[Season, SeasonParticipant]:
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SeasonDeckNotFoundError()
    if owner_user_id == actor_user_id:
        owner_participant = await _load_active_season_participant(
            db,
            season_id=season.id,
            user_id=owner_user_id,
        )
        if owner_participant is None:
            raise SeasonDeckNotFoundError()
        return season, owner_participant

    actor_participant = None
    if not _is_admin(actor_global_roles):
        actor_participant = await _load_active_season_participant(
            db,
            season_id=season.id,
            user_id=actor_user_id,
        )
        if (
            actor_participant is None
            or actor_participant.role is not SeasonParticipantRole.COMMISSIONER
        ):
            raise SeasonDeckNotFoundError()

    owner_participant = await _load_active_season_participant(
        db,
        season_id=season.id,
        user_id=owner_user_id,
    )
    if owner_participant is None:
        raise SeasonDeckNotFoundError()
    return season, owner_participant


async def create_profile_deck(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    name: str,
    minimum_legal_card_count: int,
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileDeckResult:
    timestamp = now or utc_now()
    normalized_name = _normalize_profile_deck_name(name)
    _validate_minimum_legal_card_count(minimum_legal_card_count)

    try:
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
            sort_order=await _next_profile_sort_order(db, user_id=user_id),
            created_at=timestamp,
            updated_at=timestamp,
        )
        db.add(deck)
        await db.flush()
        await write_audit_event(
            db,
            action="deck.create",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=user_id,
            resource_type="profile_deck",
            resource_id=deck.id,
            request_id=request_id,
            metadata={
                "name": deck.name,
                "minimum_legal_card_count": deck.minimum_legal_card_count,
                "sort_order": deck.sort_order,
            },
        )
        await db.commit()
        return _summary_result(deck, card_count=0)
    except ProfileDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def list_profile_decks(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
) -> list[ProfileDeckResult]:
    decks = await _load_profile_decks(db, user_id=user_id)
    counts_by_deck_id = await _load_profile_deck_card_counts(
        db,
        deck_ids=[deck.id for deck in decks],
    )
    return _results_from_decks(decks, counts_by_deck_id=counts_by_deck_id)


async def get_profile_deck(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
) -> ProfileDeckResult:
    deck = await _load_profile_deck(db, user_id=user_id, deck_id=deck_id)
    if deck is None:
        raise ProfileDeckNotFoundError()
    detail_rows = await _load_profile_deck_card_rows(db, deck_id=deck.id)
    vault_entries = await _load_profile_vault_entries(
        db,
        user_id=user_id,
        card_printing_ids={card.id for _, card, _ in detail_rows},
    )
    return _build_profile_deck_result(deck, detail_rows=detail_rows, vault_entries=vault_entries)


async def save_profile_deck_cards(
    db: DeckDbSession,
    *,
    user_id: uuid.UUID,
    deck_id: uuid.UUID,
    cards: list[ProfileDeckSaveCard],
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileDeckResult:
    timestamp = now or utc_now()

    try:
        deck = await _load_profile_deck(db, user_id=user_id, deck_id=deck_id)
        if deck is None:
            raise ProfileDeckNotFoundError()

        existing_rows = await _load_profile_deck_card_rows(db, deck_id=deck.id)
        existing_by_selected_card_id = {
            selected_card.id: (selected_card, card, set_record)
            for selected_card, card, set_record in existing_rows
        }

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
                    message="Selected card appears more than once in the save payload.",
                )
            existing = existing_by_selected_card_id.get(item.selected_card_id)
            if existing is None:
                raise ProfileDeckValidationError(
                    code="unknown_profile_deck_selected_card",
                    message="Selected card does not belong to this deck.",
                )
            if existing[0].card_printing_id != item.card_printing_id:
                raise ProfileDeckValidationError(
                    code="profile_deck_selected_card_mismatch",
                    message="Selected card does not match the provided card printing.",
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
        if removed_selected_card_ids:
            await db.execute(
                delete(ProfileDeckCard).where(ProfileDeckCard.id.in_(removed_selected_card_ids))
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
            sort_order=max((deck.sort_order for deck in decks), default=-1) + 1,
            created_at=timestamp,
            updated_at=timestamp,
        )
        db.add(copied_deck)
        await db.flush()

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
        deck = await _load_profile_deck(db, user_id=user_id, deck_id=deck_id)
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
                message="Deck reorder payload must contain each owned deck exactly once.",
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

        counts_by_deck_id = await _load_profile_deck_card_counts(
            db,
            deck_ids=[deck.id for deck in reordered],
        )
        return _results_from_decks(reordered, counts_by_deck_id=counts_by_deck_id)
    except ProfileDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def create_season_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    name: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonDeckResult:
    del actor_global_roles
    timestamp = now or utc_now()
    normalized_name = _normalize_season_deck_name(name)

    try:
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        if (
            await _load_season_deck_by_name(
                db,
                season_id=season.id,
                user_id=actor_user_id,
                name=normalized_name,
            )
            is not None
        ):
            raise SeasonDeckValidationError(
                code="season_deck_name_exists",
                message="Deck name already exists.",
            )

        deck = SeasonDeck(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=actor_user_id,
            name=normalized_name,
            sort_order=await _next_season_sort_order(
                db,
                season_id=season.id,
                user_id=actor_user_id,
            ),
            created_at=timestamp,
            updated_at=timestamp,
        )
        db.add(deck)
        await db.flush()
        await write_audit_event(
            db,
            action="deck.create",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck",
            resource_id=deck.id,
            request_id=request_id,
            metadata={
                "name": deck.name,
                "sort_order": deck.sort_order,
                "minimum_legal_card_count": season.deck_minimum_size,
                "max_copies_per_card": season.max_copies_per_card,
            },
        )
        await db.commit()
        return _summary_season_result(deck, season=season, card_count=0)
    except SeasonDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def list_season_decks(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
) -> list[SeasonDeckResult]:
    season, _ = await _require_season_deck_read_owner(
        db,
        season_id=season_id,
        owner_user_id=owner_user_id,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    decks = await _load_season_decks(db, season_id=season.id, user_id=owner_user_id)
    counts_by_deck_id = await _load_season_deck_card_counts(
        db,
        deck_ids=[deck.id for deck in decks],
    )
    return _season_results_from_decks(decks, season=season, counts_by_deck_id=counts_by_deck_id)


async def get_season_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
) -> SeasonDeckResult:
    season, _ = await _require_season_deck_read_owner(
        db,
        season_id=season_id,
        owner_user_id=owner_user_id,
        actor_user_id=actor_user_id,
        actor_global_roles=actor_global_roles,
    )
    deck = await _load_season_deck(
        db,
        season_id=season.id,
        user_id=owner_user_id,
        deck_id=deck_id,
    )
    if deck is None:
        raise SeasonDeckNotFoundError()
    detail_rows = await _load_season_deck_card_rows(db, deck_id=deck.id)
    season_pool_entries = await _load_season_card_pool_entries(
        db,
        season_id=season.id,
        user_id=owner_user_id,
        card_printing_ids={card.id for _, card, _ in detail_rows},
    )
    return _build_season_deck_result(
        deck,
        season=season,
        detail_rows=detail_rows,
        season_pool_entries=season_pool_entries,
    )


async def save_season_deck_cards(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    cards: list[ProfileDeckSaveCard],
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonDeckResult:
    timestamp = now or utc_now()

    try:
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        deck = await _load_season_deck(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            deck_id=deck_id,
        )
        if deck is None:
            raise SeasonDeckNotFoundError()

        existing_rows = await _load_season_deck_card_rows(db, deck_id=deck.id)
        existing_by_selected_card_id = {
            selected_card.id: (selected_card, card, set_record)
            for selected_card, card, set_record in existing_rows
        }

        seen_selected_card_ids: set[uuid.UUID] = set()
        new_card_printing_ids = {
            item.card_printing_id for item in cards if item.selected_card_id is None
        }
        for item in cards:
            if item.selected_card_id is None:
                continue
            if item.selected_card_id in seen_selected_card_ids:
                raise SeasonDeckValidationError(
                    code="duplicate_season_deck_selected_card",
                    message="Selected card appears more than once in the save payload.",
                )
            existing = existing_by_selected_card_id.get(item.selected_card_id)
            if existing is None:
                raise SeasonDeckValidationError(
                    code="unknown_season_deck_selected_card",
                    message="Selected card does not belong to this deck.",
                )
            if existing[0].card_printing_id != item.card_printing_id:
                raise SeasonDeckValidationError(
                    code="season_deck_selected_card_mismatch",
                    message="Selected card does not match the provided card printing.",
                )
            seen_selected_card_ids.add(item.selected_card_id)

        loaded_new_cards = await _load_card_printings(
            db,
            card_printing_ids=new_card_printing_ids,
        )
        missing_new_card_ids = sorted(new_card_printing_ids - loaded_new_cards.keys(), key=str)
        if missing_new_card_ids:
            raise SeasonDeckValidationError(
                code="card_printing_not_available",
                message="Card printing is not available.",
            )

        final_rows: list[tuple[SeasonDeckCard, CardPrinting, ScryfallSet]] = []
        for item in cards:
            if item.selected_card_id is not None:
                final_rows.append(existing_by_selected_card_id[item.selected_card_id])
                continue

            card, set_record = loaded_new_cards[item.card_printing_id]
            _validate_season_card_for_save(season=season, card=card, set_record=set_record)
            selected_card = SeasonDeckCard(
                id=uuid.uuid4(),
                season_deck_id=deck.id,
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
        if removed_selected_card_ids:
            await db.execute(
                delete(SeasonDeckCard).where(SeasonDeckCard.id.in_(removed_selected_card_ids))
            )

        deck.updated_at = timestamp
        await db.flush()

        season_pool_entries = await _load_season_card_pool_entries(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            card_printing_ids={card.id for _, card, _ in final_rows},
        )
        result = _build_season_deck_result(
            deck,
            season=season,
            detail_rows=final_rows,
            season_pool_entries=season_pool_entries,
        )
        await write_audit_event(
            db,
            action="deck.save",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck",
            resource_id=deck.id,
            request_id=request_id,
            metadata={
                "card_count": result.card_count,
                "group_count": len(result.groups),
                "has_ownership_warnings": result.has_ownership_warnings,
                "has_copy_limit_warnings": result.has_copy_limit_warnings,
                "minimum_size_shortfall": result.minimum_size_shortfall,
                "removed_selected_card_ids": [str(value) for value in removed_selected_card_ids],
            },
        )
        await db.commit()
        return result
    except SeasonDeckServiceError as exc:
        await db.rollback()
        await _write_season_deck_save_failure_audit(
            db,
            season_id=season_id,
            user_id=actor_user_id,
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


async def copy_season_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonDeckResult:
    timestamp = now or utc_now()

    try:
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        source = await _load_season_deck(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            deck_id=deck_id,
        )
        if source is None:
            raise SeasonDeckNotFoundError()

        decks = await _load_season_decks(db, season_id=season.id, user_id=actor_user_id)
        source_rows = await _load_season_deck_card_rows(db, deck_id=source.id)
        copied_name = _copy_name(
            source.name,
            {deck.name for deck in decks},
            suffix=PROFILE_DECK_COPY_SUFFIX,
        )
        copied_deck = SeasonDeck(
            id=uuid.uuid4(),
            season_id=season.id,
            user_id=actor_user_id,
            name=copied_name,
            sort_order=max((deck.sort_order for deck in decks), default=-1) + 1,
            created_at=timestamp,
            updated_at=timestamp,
        )
        db.add(copied_deck)
        await db.flush()

        for _, card, _ in source_rows:
            copied_card = SeasonDeckCard(
                id=uuid.uuid4(),
                season_deck_id=copied_deck.id,
                card_printing_id=card.id,
                created_at=timestamp,
            )
            db.add(copied_card)
        await db.flush()

        await write_audit_event(
            db,
            action="deck.copy",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck",
            resource_id=copied_deck.id,
            request_id=request_id,
            metadata={
                "source_deck_id": str(source.id),
                "source_name": source.name,
                "copied_name": copied_deck.name,
                "sort_order": copied_deck.sort_order,
                "card_count": len(source_rows),
            },
        )
        await db.commit()
        return _summary_season_result(copied_deck, season=season, card_count=len(source_rows))
    except SeasonDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def delete_season_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    request_id: str | None = None,
) -> None:
    try:
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        deck = await _load_season_deck(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            deck_id=deck_id,
        )
        if deck is None:
            raise SeasonDeckNotFoundError()

        await db.execute(delete(SeasonDeckCard).where(SeasonDeckCard.season_deck_id == deck.id))
        await db.execute(delete(SeasonDeck).where(SeasonDeck.id == deck.id))
        await write_audit_event(
            db,
            action="deck.delete",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck",
            resource_id=deck.id,
            request_id=request_id,
            metadata={"name": deck.name},
        )
        await db.commit()
    except SeasonDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def reorder_season_decks(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_ids: list[uuid.UUID],
    request_id: str | None = None,
    now: datetime | None = None,
) -> list[SeasonDeckResult]:
    timestamp = now or utc_now()

    try:
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        decks = await _load_season_decks(db, season_id=season.id, user_id=actor_user_id)
        existing_ids = [deck.id for deck in decks]
        if len(set(deck_ids)) != len(deck_ids) or set(existing_ids) != set(deck_ids):
            raise SeasonDeckValidationError(
                code="invalid_season_deck_order",
                message="Deck reorder payload must contain each owned deck exactly once.",
            )

        decks_by_id = {deck.id: deck for deck in decks}
        reordered: list[SeasonDeck] = []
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
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck_collection",
            request_id=request_id,
            metadata={"deck_ids": [str(deck_id) for deck_id in deck_ids]},
        )
        await db.commit()

        counts_by_deck_id = await _load_season_deck_card_counts(
            db,
            deck_ids=[deck.id for deck in reordered],
        )
        return _season_results_from_decks(
            reordered,
            season=season,
            counts_by_deck_id=counts_by_deck_id,
        )
    except SeasonDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


async def export_season_deck_to_profile(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    deck_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> ProfileDeckResult:
    timestamp = now or utc_now()

    try:
        season, _ = await _require_season_write_participant(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
        )
        source = await _load_season_deck(
            db,
            season_id=season.id,
            user_id=actor_user_id,
            deck_id=deck_id,
        )
        if source is None:
            raise SeasonDeckNotFoundError()

        existing_profile_decks = await _load_profile_decks(db, user_id=actor_user_id)
        source_rows = await _load_season_deck_card_rows(db, deck_id=source.id)
        existing_names = {deck.name for deck in existing_profile_decks}
        export_name = (
            source.name
            if source.name not in existing_names
            else _copy_name(
                source.name,
                existing_names,
                suffix=SEASON_DECK_EXPORT_SUFFIX,
            )
        )
        exported_deck = ProfileDeck(
            id=uuid.uuid4(),
            user_id=actor_user_id,
            name=export_name,
            minimum_legal_card_count=season.deck_minimum_size,
            sort_order=max((deck.sort_order for deck in existing_profile_decks), default=-1) + 1,
            created_at=timestamp,
            updated_at=timestamp,
        )
        db.add(exported_deck)
        await db.flush()

        for _, card, _ in source_rows:
            copied_card = ProfileDeckCard(
                id=uuid.uuid4(),
                profile_deck_id=exported_deck.id,
                card_printing_id=card.id,
                created_at=timestamp,
            )
            db.add(copied_card)
        await db.flush()

        await write_audit_event(
            db,
            action="deck.export",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            season_id=season.id,
            resource_type="season_deck",
            resource_id=source.id,
            request_id=request_id,
            metadata={
                "profile_deck_id": str(exported_deck.id),
                "exported_name": exported_deck.name,
                "minimum_legal_card_count": exported_deck.minimum_legal_card_count,
                "card_count": len(source_rows),
            },
        )
        await db.commit()
        return _summary_result(exported_deck, card_count=len(source_rows))
    except SeasonDeckServiceError:
        await db.rollback()
        raise
    except Exception:
        await db.rollback()
        raise


__all__ = [
    "DeckDbSession",
    "ProfileDeckCardGroupResult",
    "ProfileDeckCardResult",
    "ProfileDeckDbSession",
    "ProfileDeckNotFoundError",
    "ProfileDeckResult",
    "ProfileDeckSaveCard",
    "ProfileDeckServiceError",
    "ProfileDeckValidationError",
    "SeasonDeckNotFoundError",
    "SeasonDeckResult",
    "SeasonDeckServiceError",
    "SeasonDeckValidationError",
    "copy_profile_deck",
    "copy_season_deck",
    "create_profile_deck",
    "create_season_deck",
    "delete_profile_deck",
    "delete_season_deck",
    "export_season_deck_to_profile",
    "get_profile_deck",
    "get_season_deck",
    "list_profile_decks",
    "list_season_decks",
    "reorder_profile_decks",
    "reorder_season_decks",
    "save_profile_deck_cards",
    "save_season_deck_cards",
]
