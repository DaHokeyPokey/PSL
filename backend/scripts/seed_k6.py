from __future__ import annotations

import asyncio
import json
import os
from datetime import date
from uuid import NAMESPACE_DNS, UUID, uuid5

from sqlalchemy import delete, select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.cli.admin import LOCAL_ACTIVE_SEASON_SLUG, seed_local_active_season, seed_local_users
from app.core.config import get_settings
from app.db.session import get_sessionmaker
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks.models import ProfileDeck, ProfileDeckCard
from app.modules.seasons.models import Season, SeasonMatchResult, SeasonMatchResultStatus
from app.modules.users.models import User

K6_DATABASE_NAME = "psl_k6"
K6_DATABASE_SCHEMA = "psl_k6"
K6_PASSWORD_ENV = "PSL_K6_PASSWORD"
K6_SET_CODE = "k6"
K6_SET_ID = uuid5(NAMESPACE_DNS, "psl.issue12.k6.set")
K6_SET_SCRYFALL_ID = uuid5(NAMESPACE_DNS, "psl.issue12.k6.set.scryfall")
K6_DECK_NAME = "PSL K6 Deck"
K6_CARD_NAMES = ("PSL K6 Alpha", "PSL K6 Beta", "PSL K6 Gamma")
K6_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


def _stable_id(label: str) -> UUID:
    return uuid5(NAMESPACE_DNS, f"psl.issue12.k6.{label}")


def _ensure_k6_seed_allowed() -> None:
    settings = get_settings()
    if settings.environment.strip().casefold() != "test":
        raise SystemExit("K6 seeding requires PSL_ENVIRONMENT=test")
    if settings.database_schema.strip().casefold() != K6_DATABASE_SCHEMA:
        raise SystemExit(f"K6 seeding requires PSL_DATABASE_SCHEMA={K6_DATABASE_SCHEMA}")
    if not settings.database_url:
        raise SystemExit(f"K6 seeding requires a PostgreSQL database named {K6_DATABASE_NAME}")

    try:
        database_url = make_url(settings.database_url)
    except (ArgumentError, ValueError):
        raise SystemExit(
            f"K6 seeding requires a PostgreSQL database named {K6_DATABASE_NAME}"
        ) from None

    if (
        database_url.get_backend_name() != "postgresql"
        or database_url.database is None
        or database_url.database.strip().casefold() != K6_DATABASE_NAME
    ):
        raise SystemExit(f"K6 seeding requires a PostgreSQL database named {K6_DATABASE_NAME}")

    database_host = (database_url.host or "").strip().casefold().strip("[]")
    if database_host not in K6_LOOPBACK_HOSTS:
        raise SystemExit("K6 seeding requires a loopback PostgreSQL host")


def _password() -> str:
    password = os.environ.get(K6_PASSWORD_ENV, "").strip()
    if not password:
        raise SystemExit(f"{K6_PASSWORD_ENV} is required")
    return password


async def _ensure_cards(db: AsyncSession) -> list[CardPrinting]:
    set_record = await db.scalar(select(ScryfallSet).where(ScryfallSet.id == K6_SET_ID))
    if set_record is None:
        set_record = ScryfallSet(
            id=K6_SET_ID,
            scryfall_id=K6_SET_SCRYFALL_ID,
            code=K6_SET_CODE,
            name="PSL K6 Fixture Set",
            set_type="expansion",
            released_at=date(2026, 1, 1),
            card_count=len(K6_CARD_NAMES),
            digital=False,
            is_allowed_for_beta=True,
        )
        db.add(set_record)
        await db.flush()

    cards: list[CardPrinting] = []
    for index, name in enumerate(K6_CARD_NAMES, start=1):
        card_id = _stable_id(f"card-{index}")
        card = await db.scalar(select(CardPrinting).where(CardPrinting.id == card_id))
        if card is None:
            card = CardPrinting(
                id=card_id,
                scryfall_id=_stable_id(f"card-{index}.scryfall"),
                oracle_id=_stable_id(f"card-{index}.oracle"),
                set_id=set_record.id,
                name=name,
                search_name=name.casefold(),
                collector_number=str(index),
                rarity="common",
                mana_cost="{1}",
                cmc=1,
                type_line="Artifact",
                oracle_text="PSL load-test fixture card.",
                colors=[],
                color_identity=[],
                keywords=[],
                layout="normal",
                image_uris={},
                legalities={},
                games=["paper"],
                finishes=[CardFinish.NONFOIL.value],
                is_allowed_for_beta=True,
            )
            db.add(card)
        cards.append(card)

    await db.flush()
    return cards


async def _ensure_profile_deck(db: AsyncSession, *, user_id: UUID, card_id: UUID) -> ProfileDeck:
    deck = await db.scalar(
        select(ProfileDeck).where(
            ProfileDeck.user_id == user_id,
            ProfileDeck.name == K6_DECK_NAME,
        )
    )
    if deck is None:
        deck = ProfileDeck(
            id=_stable_id("profile-deck"),
            user_id=user_id,
            name=K6_DECK_NAME,
            minimum_legal_card_count=1,
            sort_order=0,
        )
        db.add(deck)
        await db.flush()

    await db.execute(delete(ProfileDeckCard).where(ProfileDeckCard.profile_deck_id == deck.id))
    db.add(
        ProfileDeckCard(
            id=_stable_id("profile-deck-card"),
            profile_deck_id=deck.id,
            card_printing_id=card_id,
        )
    )
    await db.flush()
    return deck


async def _fixture_manifest(
    sessionmaker: async_sessionmaker[AsyncSession],
) -> dict[str, object]:
    async with sessionmaker() as db:
        season = await db.scalar(select(Season).where(Season.slug == LOCAL_ACTIVE_SEASON_SLUG))
        commissioner = await db.scalar(select(User).where(User.username == "psl_commissioner"))
        member = await db.scalar(select(User).where(User.username == "psl_member_01"))
        if season is None or commissioner is None or member is None:
            raise RuntimeError("K6 fixture reconciliation did not produce required users or season")
        deck = await db.scalar(
            select(ProfileDeck).where(
                ProfileDeck.user_id == member.id,
                ProfileDeck.name == K6_DECK_NAME,
            )
        )
        cards = list(
            (
                await db.scalars(
                    select(CardPrinting)
                    .where(CardPrinting.set_id == K6_SET_ID)
                    .order_by(CardPrinting.collector_number)
                )
            ).all()
        )
        confirmed_result = await db.scalar(
            select(SeasonMatchResult)
            .where(
                SeasonMatchResult.season_id == season.id,
                SeasonMatchResult.status == SeasonMatchResultStatus.CONFIRMED,
            )
            .order_by(SeasonMatchResult.match_id)
        )

    if deck is None:
        raise RuntimeError("K6 fixture reconciliation did not produce required profile deck")
    if confirmed_result is None:
        raise RuntimeError(
            "K6 fixture reconciliation did not produce required confirmed match result"
        )

    return {
        "season_id": str(season.id),
        "commissioner_user_id": str(commissioner.id),
        "member_user_id": str(member.id),
        "profile_deck_id": str(deck.id),
        "result_match_id": str(confirmed_result.match_id),
        "card_printing_ids": [str(card.id) for card in cards],
    }


async def main() -> None:
    _ensure_k6_seed_allowed()
    password = _password()
    sessionmaker = get_sessionmaker()

    async with sessionmaker() as db:
        await seed_local_users(db, password=password)
        await _ensure_cards(db)
        await db.commit()

    async with sessionmaker() as db:
        await seed_local_active_season(db)

    async with sessionmaker.begin() as db:
        member = await db.scalar(select(User).where(User.username == "psl_member_01"))
        card = await db.scalar(
            select(CardPrinting).where(
                CardPrinting.id == _stable_id("card-1"),
            )
        )
        if member is None or card is None:
            raise RuntimeError("K6 fixture prerequisites are missing")
        await _ensure_profile_deck(db, user_id=member.id, card_id=card.id)

    print(json.dumps(await _fixture_manifest(sessionmaker), sort_keys=True))


if __name__ == "__main__":
    asyncio.run(main())
