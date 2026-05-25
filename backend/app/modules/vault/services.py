from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol, cast

from sqlalchemy import select

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import CardFinish, CardPrinting, ScryfallSet
from app.modules.leagues.models import League, LeagueMembership, LeagueMembershipStatus
from app.modules.users.models import User
from app.modules.vault.models import LeagueCardPoolEntry


class CardPoolDbSession(Protocol):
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
class CardPoolEntryResult:
    entry: LeagueCardPoolEntry
    card: CardPrinting
    set_record: ScryfallSet


@dataclass(frozen=True)
class CardPoolPage:
    league: League
    owner: User
    results: list[CardPoolEntryResult]
    limit: int
    offset: int
    has_more: bool


class CardPoolServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class CardPoolNotFoundError(CardPoolServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="card_pool_not_found",
            message="Card pool not found.",
        )


class CardPoolValidationError(CardPoolServiceError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(status_code=422, code=code, message=message)


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


async def _load_league(db: CardPoolDbSession, *, league_id: uuid.UUID) -> League | None:
    result = await db.execute(select(League).where(League.id == league_id))
    return cast(League | None, result.scalars().first())


async def _load_active_membership(
    db: CardPoolDbSession,
    *,
    league_id: uuid.UUID,
    user_id: uuid.UUID,
) -> LeagueMembership | None:
    result = await db.execute(
        select(LeagueMembership).where(
            LeagueMembership.league_id == league_id,
            LeagueMembership.user_id == user_id,
            LeagueMembership.status == LeagueMembershipStatus.ACTIVE,
        )
    )
    return cast(LeagueMembership | None, result.scalars().first())


async def _load_user(db: CardPoolDbSession, *, user_id: uuid.UUID) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id))
    return cast(User | None, result.scalars().first())


async def _load_card_and_set(
    db: CardPoolDbSession,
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


async def _load_pool_entry(
    db: CardPoolDbSession,
    *,
    league_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
) -> LeagueCardPoolEntry | None:
    result = await db.execute(
        select(LeagueCardPoolEntry).where(
            LeagueCardPoolEntry.league_id == league_id,
            LeagueCardPoolEntry.user_id == owner_user_id,
            LeagueCardPoolEntry.card_printing_id == card_printing_id,
            LeagueCardPoolEntry.finish == finish,
        )
    )
    return cast(LeagueCardPoolEntry | None, result.scalars().first())


def _validate_quantity(quantity: int) -> None:
    if quantity < 0:
        raise CardPoolValidationError(
            code="invalid_quantity",
            message="Quantity must be non-negative.",
        )


def _validate_card_for_league(
    *,
    league: League,
    card: CardPrinting,
    set_record: ScryfallSet,
    finish: CardFinish,
) -> None:
    if card.set_id != league.selected_set_id or set_record.id != league.selected_set_id:
        raise CardPoolValidationError(
            code="card_not_in_selected_set",
            message="Card printing is not in the league selected set.",
        )
    if not card.is_allowed_for_beta or not set_record.is_allowed_for_beta:
        raise CardPoolValidationError(
            code="card_printing_not_available",
            message="Card printing is not available.",
        )
    if finish.value not in card.finishes:
        raise CardPoolValidationError(
            code="finish_not_available",
            message="Finish is not available for this card printing.",
        )


async def update_card_pool_entry(
    db: CardPoolDbSession,
    *,
    league_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    card_printing_id: uuid.UUID,
    finish: CardFinish,
    quantity: int,
    request_id: str | None = None,
    now: datetime | None = None,
) -> CardPoolEntryResult:
    timestamp = now or utc_now()
    try:
        _validate_quantity(quantity)
        league = await _load_league(db, league_id=league_id)
        if league is None:
            raise CardPoolNotFoundError()
        actor_membership = await _load_active_membership(
            db,
            league_id=league.id,
            user_id=actor_user_id,
        )
        if actor_membership is None:
            raise CardPoolNotFoundError()

        card_pair = await _load_card_and_set(db, card_printing_id=card_printing_id)
        if card_pair is None:
            raise CardPoolValidationError(
                code="card_printing_not_available",
                message="Card printing is not available.",
            )
        card, set_record = card_pair
        _validate_card_for_league(
            league=league,
            card=card,
            set_record=set_record,
            finish=finish,
        )

        entry = await _load_pool_entry(
            db,
            league_id=league.id,
            owner_user_id=actor_user_id,
            card_printing_id=card.id,
            finish=finish,
        )
        if entry is None:
            entry = LeagueCardPoolEntry(
                id=uuid.uuid4(),
                league_id=league.id,
                user_id=actor_user_id,
                card_printing_id=card.id,
                finish=finish,
                quantity=quantity,
                created_at=timestamp,
                updated_at=timestamp,
            )
            db.add(entry)
        else:
            entry.quantity = quantity
            entry.updated_at = timestamp
        await db.flush()

        await write_audit_event(
            db,
            action="card_pool.update_quantity",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="league_card_pool_entry",
            resource_id=entry.id,
            league_id=league.id,
            request_id=request_id,
            metadata={
                "owner_user_id": str(actor_user_id),
                "card_printing_id": str(card.id),
                "finish": finish.value,
                "quantity": quantity,
            },
        )
        await db.commit()
        return CardPoolEntryResult(entry=entry, card=card, set_record=set_record)
    except Exception:
        await db.rollback()
        raise


async def list_card_pool(
    db: CardPoolDbSession,
    *,
    league_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    limit: int,
    offset: int,
) -> CardPoolPage:
    league = await _load_league(db, league_id=league_id)
    if league is None:
        raise CardPoolNotFoundError()
    actor_membership = await _load_active_membership(
        db,
        league_id=league.id,
        user_id=actor_user_id,
    )
    if actor_membership is None and not _is_admin(actor_global_roles):
        raise CardPoolNotFoundError()
    owner_membership = await _load_active_membership(
        db,
        league_id=league.id,
        user_id=owner_user_id,
    )
    if owner_membership is None:
        raise CardPoolNotFoundError()
    owner = await _load_user(db, user_id=owner_user_id)
    if owner is None:
        raise CardPoolNotFoundError()

    result = await db.execute(
        select(LeagueCardPoolEntry, CardPrinting, ScryfallSet)
        .join(CardPrinting, LeagueCardPoolEntry.card_printing_id == CardPrinting.id)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(
            LeagueCardPoolEntry.league_id == league.id,
            LeagueCardPoolEntry.user_id == owner_user_id,
            CardPrinting.set_id == league.selected_set_id,
        )
        .order_by(CardPrinting.search_name.asc(), CardPrinting.collector_number.asc())
        .limit(limit + 1)
        .offset(offset)
    )
    rows = cast(list[tuple[LeagueCardPoolEntry, CardPrinting, ScryfallSet]], result.all())
    page_rows = rows[:limit]
    return CardPoolPage(
        league=league,
        owner=owner,
        results=[
            CardPoolEntryResult(entry=entry, card=card, set_record=set_record)
            for entry, card, set_record in page_rows
        ],
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
    )


__all__ = [
    "CardPoolDbSession",
    "CardPoolEntryResult",
    "CardPoolNotFoundError",
    "CardPoolPage",
    "CardPoolServiceError",
    "CardPoolValidationError",
    "list_card_pool",
    "update_card_pool_entry",
]
