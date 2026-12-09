from __future__ import annotations

import asyncio
import os
from datetime import date
from uuid import NAMESPACE_DNS, UUID, uuid4, uuid5

from sqlalchemy import delete, select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.ext.asyncio import AsyncSession

from app.cli.admin import LOCAL_SEED_USER_SPECS, seed_local_active_season, seed_local_users
from app.core.config import get_settings
from app.db.session import get_sessionmaker
from app.modules.auth.passwords import hash_password
from app.modules.cards.enums import CardFinish
from app.modules.cards.models import CardPrinting, ScryfallSet
from app.modules.decks.models import ProfileDeck, ProfileDeckCard
from app.modules.profile.models import Title, UserTitle
from app.modules.seasons import services as season_services
from app.modules.seasons.models import Season
from app.modules.users.models import User, UserStatus
from app.modules.vault.models import ProfileVaultEntry

E2E_DECK_NAME = "Issue 11 E2E Deck"
E2E_DRAFT_NAME = "Issue 11 E2E Draft"
E2E_TITLE_NAME = "Issue 11 Tester"
E2E_TITLE_SLUG = "issue-11-tester"
PENDING_EMAIL = "psl_pending@example.test"
PENDING_USERNAME = "psl_pending"
PENDING_DISPLAY_NAME = "PSL Pending User"
E2E_DATABASE_NAME = "psl_e2e"
E2E_DATABASE_SCHEMA = "psl_e2e"

# The import journeys' card catalog (#123, #124): (label, code, name, released_at).
E2E_CATALOG_SETS = (
    ("set-a", "e2ea", "PSL E2E Set A", date(2025, 1, 15)),
    ("set-b", "e2eb", "PSL E2E Set B", date(2025, 6, 15)),
)
# (label, name, set label, collector number). Twin Herald is in both sets, so a name-only
# row is inferred for a deck (newest set first: Set B) and ambiguous for the Vault.
E2E_CATALOG_CARDS = (
    ("ember-scout", "PSL E2E Ember Scout", "set-a", "1"),
    ("twin-herald-a", "PSL E2E Twin Herald", "set-a", "2"),
    ("twin-herald-b", "PSL E2E Twin Herald", "set-b", "1"),
    ("ward-keeper", "PSL E2E Ward Keeper", "set-b", "2"),
)
# The Vault import journey's member (#124); no other spec uses it.
E2E_VAULT_EMAIL = "psl_member_03@example.test"
# (card label, finish, personal quantity, season floor quantity), restored on every run.
E2E_STARTING_VAULT = (("ember-scout", CardFinish.NONFOIL, 1, 2),)


def _ensure_e2e_seed_allowed() -> None:
    settings = get_settings()
    if settings.environment.strip().casefold() != "test":
        raise SystemExit("E2E seeding requires PSL_ENVIRONMENT=test")
    if settings.database_schema.strip().casefold() != E2E_DATABASE_SCHEMA:
        raise SystemExit("E2E seeding requires PSL_DATABASE_SCHEMA=psl_e2e")
    if not settings.database_url:
        raise SystemExit("E2E seeding requires a PostgreSQL database named psl_e2e")

    try:
        database_url = make_url(settings.database_url)
    except (ArgumentError, ValueError):
        raise SystemExit("E2E seeding requires a PostgreSQL database named psl_e2e") from None

    if (
        database_url.get_backend_name() != "postgresql"
        or database_url.database is None
        or database_url.database.strip().casefold() != E2E_DATABASE_NAME
    ):
        raise SystemExit("E2E seeding requires a PostgreSQL database named psl_e2e")


def _password() -> str:
    password = os.environ.get("PSL_E2E_PASSWORD", "").strip()
    if not password:
        raise SystemExit("PSL_E2E_PASSWORD is required")
    return password


async def _reset_seed_user_identifiers() -> None:
    sessionmaker = get_sessionmaker()
    async with sessionmaker.begin() as db:
        for spec in LOCAL_SEED_USER_SPECS:
            user = await db.scalar(select(User).where(User.email == spec.email))
            if user is not None:
                user.username = spec.username
                user.display_name = spec.display_name
                user.avatar_path = None


async def _seed_profile_title() -> None:
    sessionmaker = get_sessionmaker()
    async with sessionmaker.begin() as db:
        user = await db.scalar(
            select(User).where(User.email == "psl_member_01@example.test")
        )
        if user is None:
            return

        title = await db.scalar(select(Title).where(Title.slug == E2E_TITLE_SLUG))
        if title is None:
            title = Title(
                id=uuid5(NAMESPACE_DNS, "psl.issue11.e2e-title"),
                slug=E2E_TITLE_SLUG,
                name=E2E_TITLE_NAME,
                description="Issue 11 browser-test title.",
            )
            db.add(title)
            await db.flush()

        assignment = await db.scalar(
            select(UserTitle).where(UserTitle.user_id == user.id, UserTitle.title_id == title.id)
        )
        if assignment is None:
            db.add(UserTitle(id=uuid4(), user_id=user.id, title_id=title.id))
        user.selected_title_id = None


async def _remove_e2e_deck() -> None:
    sessionmaker = get_sessionmaker()
    async with sessionmaker.begin() as db:
        user_id = await db.scalar(
            select(User.id).where(User.email == "psl_member_01@example.test")
        )
        if user_id is None:
            return

        deck_ids = select(ProfileDeck.id).where(
            ProfileDeck.user_id == user_id,
            ProfileDeck.name == E2E_DECK_NAME,
        )
        await db.execute(delete(ProfileDeckCard).where(ProfileDeckCard.profile_deck_id.in_(deck_ids)))
        await db.execute(
            delete(ProfileDeck).where(
                ProfileDeck.user_id == user_id,
                ProfileDeck.name == E2E_DECK_NAME,
            )
        )


async def _remove_e2e_draft() -> None:
    sessionmaker = get_sessionmaker()
    async with sessionmaker() as db:
        commissioner_id = await db.scalar(
            select(User.id).where(User.email == "psl_commissioner@example.test")
        )
        if commissioner_id is None:
            return

        drafts = list(
            (
                await db.scalars(
                    select(Season).where(
                        Season.created_by_user_id == commissioner_id,
                        Season.name == E2E_DRAFT_NAME,
                    )
                )
            ).all()
        )
        for draft in drafts:
            await season_services.delete_draft_season(
                db,
                season_id=draft.id,
                actor_user_id=commissioner_id,
                actor_is_admin=False,
            )


async def _seed_pending_user(password: str) -> None:
    sessionmaker = get_sessionmaker()
    async with sessionmaker.begin() as db:
        user = await db.scalar(select(User).where(User.email == PENDING_EMAIL))
        if user is None:
            user = User(id=uuid4(), email=PENDING_EMAIL)
            db.add(user)

        user.username = PENDING_USERNAME
        user.display_name = PENDING_DISPLAY_NAME
        user.password_hash = hash_password(
            password,
            email=PENDING_EMAIL,
            username=PENDING_USERNAME,
            display_name=PENDING_DISPLAY_NAME,
        )
        user.status = UserStatus.PENDING_VERIFICATION
        user.email_verified_at = None


def _catalog_id(label: str) -> UUID:
    return uuid5(NAMESPACE_DNS, f"psl.e2e.catalog.{label}")


async def _seed_card_catalog(db: AsyncSession) -> None:
    """Insert the catalog rows that are missing; existing rows are never changed or deleted."""
    for label, code, name, released_at in E2E_CATALOG_SETS:
        if await db.get(ScryfallSet, _catalog_id(label)) is None:
            db.add(
                ScryfallSet(
                    id=_catalog_id(label),
                    scryfall_id=_catalog_id(f"{label}.scryfall"),
                    code=code,
                    name=name,
                    set_type="expansion",
                    released_at=released_at,
                    card_count=sum(card[2] == label for card in E2E_CATALOG_CARDS),
                    digital=False,
                    is_allowed_for_beta=True,
                )
            )
    await db.flush()

    for label, name, set_label, collector_number in E2E_CATALOG_CARDS:
        if await db.get(CardPrinting, _catalog_id(label)) is None:
            db.add(
                CardPrinting(
                    id=_catalog_id(label),
                    scryfall_id=_catalog_id(f"{label}.scryfall"),
                    oracle_id=_catalog_id(f"oracle.{name}"),
                    set_id=_catalog_id(set_label),
                    name=name,
                    search_name=name.strip().casefold(),
                    collector_number=collector_number,
                    rarity="common",
                    mana_cost="{1}",
                    cmc=1,
                    type_line="Artifact",
                    oracle_text="PSL browser-test fixture card.",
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
            )
    await db.flush()


async def _seed_starting_vault(db: AsyncSession) -> None:
    """Reset the reserved member's catalog entries to the fixture, so imports never carry over."""
    user_id = await db.scalar(select(User.id).where(User.email == E2E_VAULT_EMAIL))
    if user_id is None:
        return

    await db.execute(
        delete(ProfileVaultEntry).where(
            ProfileVaultEntry.user_id == user_id,
            ProfileVaultEntry.card_printing_id.in_(
                [_catalog_id(label) for label, *_ in E2E_CATALOG_CARDS]
            ),
        )
    )
    for label, finish, personal_quantity, season_floor_quantity in E2E_STARTING_VAULT:
        db.add(
            ProfileVaultEntry(
                id=uuid4(),
                user_id=user_id,
                card_printing_id=_catalog_id(label),
                finish=finish,
                personal_quantity=personal_quantity,
                season_floor_quantity=season_floor_quantity,
            )
        )


async def main() -> None:
    _ensure_e2e_seed_allowed()
    password = _password()
    await _reset_seed_user_identifiers()

    sessionmaker = get_sessionmaker()
    async with sessionmaker() as db:
        await seed_local_users(db, password=password)

    await _seed_profile_title()
    await _remove_e2e_draft()
    await _remove_e2e_deck()

    async with sessionmaker() as db:
        await seed_local_active_season(db)

    # After the season: on a fresh database it takes the newest beta set, which stays the local one.
    async with sessionmaker.begin() as db:
        await _seed_card_catalog(db)
        await _seed_starting_vault(db)

    await _seed_pending_user(password)
    print("E2E fixture ready: local roles, active season, card catalog, and pending user.")


if __name__ == "__main__":
    asyncio.run(main())
