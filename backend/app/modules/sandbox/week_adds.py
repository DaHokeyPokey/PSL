from __future__ import annotations

import random
import uuid
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime
from typing import cast

from sqlalchemy import select

from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks.profile_decks import (
    DeckDbSession,
    ProfileDeckSaveCard,
    _is_basic_land,
    deck_cards_version,
)
from app.modules.decks.services import (
    SeasonDeckServiceError,
    _load_season_deck_by_name,
    _load_season_deck_card_rows,
    _require_season_write_participant,
    create_season_deck,
    save_season_deck_cards,
)
from app.modules.seasons.models import Season
from app.modules.vault.models import SeasonCardPoolEntry
from app.modules.vault.services import (
    CardPoolDbSession,
    CardPoolServiceError,
    _load_allowed_season_set_ids,
    _load_season,
    get_weekly_intake_allowance,
    record_weekly_intake,
)

SANDBOX_DECK_NAME = "Sandbox Deck"


@dataclass(frozen=True)
class WeekAddsOutcome:
    added_cards: int = 0
    error_code: str | None = None
    # Allowance left unused because of the error; a full fill leaves none.
    remaining_cards: int = 0


@dataclass(frozen=True)
class SandboxDeckOutcome:
    deck_id: uuid.UUID | None = None
    error_code: str | None = None
    card_count: int = 0


def _finish(card: CardPrinting) -> CardFinish:
    if CardFinish.NONFOIL in card.finishes:
        return CardFinish.NONFOIL
    return CardFinish(card.finishes[0])


async def _allowed_printings(db: CardPoolDbSession, *, season: Season) -> list[CardPrinting]:
    allowed_set_ids = await _load_allowed_season_set_ids(db, season=season)
    result = await db.execute(
        select(CardPrinting)
        .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
        .where(
            CardPrinting.set_id.in_(allowed_set_ids),
            CardPrinting.is_allowed_for_beta.is_(True),
            ScryfallSet.is_allowed_for_beta.is_(True),
        )
        # A stable order, so a seed always picks the same cards.
        .order_by(CardPrinting.id)
    )
    return [card for card in cast(list[CardPrinting], result.scalars().all()) if card.finishes]


async def fill_weekly_adds(
    db: CardPoolDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    week_number: int,
    random_seed: int | None = None,
    request_id: str | None = None,
    now: datetime | None = None,
) -> WeekAddsOutcome:
    """Adds random cards up to the player's remaining allowance, acting as that player.

    Each card goes in as an add on top of the week's current items, checked against the
    allowance at write time, so an edit that commits meanwhile is never undone; if it used
    up the allowance, the adds stop and the outcome says why.
    """
    added = count = 0
    try:
        allowance = await get_weekly_intake_allowance(
            db, season_id=season_id, actor_user_id=user_id, week_number=week_number, now=now
        )
        count = min(allowance.remaining_cards, allowance.season_remaining_cards)
        if count == 0:
            return WeekAddsOutcome()
        # get_weekly_intake_allowance has already found the season.
        season = cast(Season, await _load_season(db, season_id=season_id))
        printings = await _allowed_printings(db, season=season)
        if not printings:
            return WeekAddsOutcome(error_code="no_allowed_card_printings", remaining_cards=count)
        picks = Counter(
            (card.id, _finish(card))
            for card in random.Random(random_seed).choices(printings, k=count)
        )
        for (card_printing_id, finish), quantity in picks.items():
            await record_weekly_intake(
                db,
                season_id=season_id,
                actor_user_id=user_id,
                week_number=week_number,
                card_printing_id=card_printing_id,
                finish=finish,
                quantity_delta=quantity,
                request_id=request_id,
                now=now,
            )
            added += quantity
    except CardPoolServiceError as exc:
        # A week waiting on a result has nothing to add yet, which holds no clock (#451).
        if exc.code == "weekly_intake_not_open":
            return WeekAddsOutcome(added_cards=added)
        return WeekAddsOutcome(
            added_cards=added, error_code=exc.code, remaining_cards=count - added
        )
    return WeekAddsOutcome(added_cards=added)


async def update_sandbox_deck(
    db: DeckDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SandboxDeckOutcome:
    """Keeps the player's "Sandbox Deck" at the minimum size, filled from their season pool."""
    deck_id: uuid.UUID | None = None
    try:
        season, _ = await _require_season_write_participant(
            db, season_id=season_id, actor_user_id=user_id
        )
        # A pool can still hold cards from a set removed while the season was a draft.
        allowed_set_ids = await _load_allowed_season_set_ids(db, season=season)
        result = await db.execute(
            select(SeasonCardPoolEntry, CardPrinting)
            .join(CardPrinting, SeasonCardPoolEntry.card_printing_id == CardPrinting.id)
            .join(ScryfallSet, CardPrinting.set_id == ScryfallSet.id)
            .where(
                SeasonCardPoolEntry.season_id == season.id,
                SeasonCardPoolEntry.user_id == user_id,
                SeasonCardPoolEntry.quantity > 0,
                CardPrinting.set_id.in_(allowed_set_ids),
                CardPrinting.is_allowed_for_beta.is_(True),
                ScryfallSet.is_allowed_for_beta.is_(True),
            )
            .order_by(CardPrinting.search_name, CardPrinting.id)
        )
        # The copy limit counts every printing of a card name; basic lands have none.
        copies_by_name: defaultdict[str, list[uuid.UUID]] = defaultdict(list)
        limit_by_name: dict[str, int | None] = {}
        for entry, card in cast(list[tuple[SeasonCardPoolEntry, CardPrinting]], result.all()):
            copies_by_name[card.search_name] += [card.id] * entry.quantity
            limit_by_name[card.search_name] = (
                None if _is_basic_land(card) else season.max_copies_per_card
            )
        # One copy of every card first, then second copies, and so on.
        ranked = sorted(
            (copy_index, name, card_printing_id)
            for name, card_printing_ids in copies_by_name.items()
            for copy_index, card_printing_id in enumerate(card_printing_ids[: limit_by_name[name]])
        )
        if len(ranked) < season.deck_minimum_size:
            return SandboxDeckOutcome(error_code="not_enough_cards")

        cards = [
            ProfileDeckSaveCard(selected_card_id=None, card_printing_id=card_printing_id)
            for _, _, card_printing_id in ranked[: season.deck_minimum_size]
        ]
        deck = await _load_season_deck_by_name(
            db, season_id=season_id, user_id=user_id, name=SANDBOX_DECK_NAME
        )
        if deck is None:
            created = await create_season_deck(
                db,
                season_id=season_id,
                actor_user_id=user_id,
                name=SANDBOX_DECK_NAME,
                request_id=request_id,
                now=now,
            )
            deck = created.deck
        # Create and save commit separately; a failed save keeps the deck id in the outcome,
        # and the next run fills that same deck.
        deck_id = deck.id
        saved_rows = await _load_season_deck_card_rows(db, deck_id=deck_id)
        saved = await save_season_deck_cards(
            db,
            season_id=season_id,
            actor_user_id=user_id,
            deck_id=deck_id,
            cards=cards,
            version=deck_cards_version({deck_card.id: card.id for deck_card, card, _ in saved_rows}),
            request_id=request_id,
            now=now,
        )
    except SeasonDeckServiceError as exc:
        return SandboxDeckOutcome(deck_id=deck_id, error_code=exc.code)
    return SandboxDeckOutcome(deck_id=deck_id, card_count=saved.card_count)
