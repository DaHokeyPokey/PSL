from __future__ import annotations

import asyncio
import os
from uuid import NAMESPACE_DNS, uuid4, uuid5

from sqlalchemy import delete, select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

from app.cli.admin import LOCAL_SEED_USER_SPECS, seed_local_active_season, seed_local_users
from app.core.config import get_settings
from app.db.session import get_sessionmaker
from app.modules.auth.passwords import hash_password
from app.modules.decks.models import ProfileDeck, ProfileDeckCard
from app.modules.profile.models import Title, UserTitle
from app.modules.seasons import services as season_services
from app.modules.seasons.models import Season
from app.modules.users.models import User, UserStatus

E2E_DECK_NAME = "Issue 11 E2E Deck"
E2E_DRAFT_NAME = "Issue 11 E2E Draft"
E2E_TITLE_NAME = "Issue 11 Tester"
E2E_TITLE_SLUG = "issue-11-tester"
PENDING_EMAIL = "psl_pending@example.test"
PENDING_USERNAME = "psl_pending"
PENDING_DISPLAY_NAME = "PSL Pending User"
E2E_DATABASE_NAME = "psl_e2e"
E2E_DATABASE_SCHEMA = "psl_e2e"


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

    await _seed_pending_user(password)
    print("E2E fixture ready: local roles, active season, and pending user.")


if __name__ == "__main__":
    asyncio.run(main())
