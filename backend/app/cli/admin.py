from __future__ import annotations

import argparse
import asyncio
import getpass
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from uuid import uuid4

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import utc_now
from app.db.session import get_sessionmaker
from app.modules.auth import rbac
from app.modules.auth.services import (
    AdminBootstrapUserNotFoundError,
    PasswordValidationError,
    grant_admin_role_by_identifier,
    hash_password,
    normalize_display_name,
    normalize_email,
    normalize_username,
)
from app.modules.users.models import User, UserStatus

SAFE_FAILURE_MESSAGE = "Admin bootstrap failed. Check database configuration and connectivity."
SAFE_SEED_FAILURE_MESSAGE = "Local seed failed. Check database configuration and connectivity."
LOCAL_SEED_ALLOWED_ENVIRONMENTS = frozenset({"local", "development", "test"})
LOCAL_SEED_REASON = "local_seed_users"


@dataclass(frozen=True, kw_only=True)
class LocalSeedUserSpec:
    email: str
    username: str
    display_name: str
    role_slugs: tuple[str, ...]


@dataclass(frozen=True, kw_only=True)
class LocalSeedUsersResult:
    users_created: int
    users_updated: int
    role_assignments_added: int


class LocalSeedUsersError(Exception):
    pass


class LocalSeedConfirmationRequiredError(LocalSeedUsersError):
    pass


class LocalSeedUnsafeEnvironmentError(LocalSeedUsersError):
    pass


class LocalSeedUserConflictError(LocalSeedUsersError):
    pass


LOCAL_SEED_USER_SPECS: tuple[LocalSeedUserSpec, ...] = (
    LocalSeedUserSpec(
        email="psl_admin@example.test",
        username="psl_admin",
        display_name="PSL Test Admin",
        role_slugs=(rbac.ADMIN_ROLE_SLUG, rbac.MEMBER_ROLE_SLUG),
    ),
    LocalSeedUserSpec(
        email="psl_commissioner@example.test",
        username="psl_commissioner",
        display_name="PSL Test Commissioner",
        role_slugs=(rbac.COMMISSIONER_ROLE_SLUG, rbac.MEMBER_ROLE_SLUG),
    ),
    *(
        LocalSeedUserSpec(
            email=f"psl_member_{index:02d}@example.test",
            username=f"psl_member_{index:02d}",
            display_name=f"PSL Test Member {index:02d}",
            role_slugs=(rbac.MEMBER_ROLE_SLUG,),
        )
        for index in range(1, 11)
    ),
)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.cli.admin",
        description="Run local PSL backend operator commands.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    grant_admin = subparsers.add_parser(
        "grant-admin",
        help="Grant the global Admin role to an existing user.",
    )
    grant_admin.add_argument(
        "--identifier",
        required=True,
        help="Existing user's email address or username.",
    )

    seed_local_users = subparsers.add_parser(
        "seed-local-users",
        help="Create or reconcile local-only demo users and RBAC roles.",
    )
    seed_local_users.add_argument(
        "--confirm-local-seed",
        action="store_true",
        help="Required confirmation that local seed users should be written.",
    )

    return parser


async def _grant_admin(identifier: str) -> int:
    sessionmaker = get_sessionmaker()
    async with sessionmaker() as db:
        result = await grant_admin_role_by_identifier(db, identifier=identifier)

    if result.granted:
        print("Admin role granted.")
    else:
        print("Admin role already present.")
    return 0


def _configured_environment() -> str:
    return get_settings().environment.strip().casefold()


def _ensure_local_seed_allowed(*, confirm_local_seed: bool) -> None:
    if not confirm_local_seed:
        raise LocalSeedConfirmationRequiredError()

    environment = _configured_environment()
    if environment not in LOCAL_SEED_ALLOWED_ENVIRONMENTS:
        raise LocalSeedUnsafeEnvironmentError()


async def _load_local_seed_user(
    db: AsyncSession,
    *,
    email: str,
    username: str,
) -> User | None:
    result = await db.execute(
        select(User).where(or_(User.email == email, User.username == username))
    )
    matches = list(result.scalars().all())
    if not matches:
        return None

    if len(matches) == 1 and matches[0].email == email and matches[0].username == username:
        return matches[0]

    raise LocalSeedUserConflictError()


async def seed_local_users(
    db: AsyncSession,
    *,
    password: str,
) -> LocalSeedUsersResult:
    users_created = 0
    users_updated = 0
    role_assignments_added = 0
    timestamp = utc_now()

    try:
        await rbac.sync_rbac_catalog(db, include_member_backfill=False)

        for spec in LOCAL_SEED_USER_SPECS:
            email = normalize_email(spec.email)
            username = normalize_username(spec.username)
            display_name = normalize_display_name(spec.display_name)
            password_hash = hash_password(
                password,
                email=email,
                username=username,
                display_name=display_name,
            )
            user = await _load_local_seed_user(db, email=email, username=username)

            if user is None:
                user = User(
                    id=uuid4(),
                    email=email,
                    username=username,
                    display_name=display_name,
                    password_hash=password_hash,
                    status=UserStatus.ACTIVE,
                    email_verified_at=timestamp,
                )
                db.add(user)
                users_created += 1
            else:
                user.display_name = display_name
                user.password_hash = password_hash
                user.status = UserStatus.ACTIVE
                if user.email_verified_at is None:
                    user.email_verified_at = timestamp
                users_updated += 1

            await db.flush()

            for role_slug in spec.role_slugs:
                changed = await rbac.ensure_user_role(
                    db,
                    user_id=user.id,
                    role_slug=role_slug,
                    actor_user_id=None,
                    reason=LOCAL_SEED_REASON,
                    audit=True,
                    allow_catalog_sync=False,
                    now=timestamp,
                )
                if changed:
                    role_assignments_added += 1

        await db.commit()
        return LocalSeedUsersResult(
            users_created=users_created,
            users_updated=users_updated,
            role_assignments_added=role_assignments_added,
        )
    except Exception:
        await db.rollback()
        raise


async def _seed_local_users(confirm_local_seed: bool) -> int:
    _ensure_local_seed_allowed(confirm_local_seed=confirm_local_seed)
    password = getpass.getpass("Shared local seed password: ")

    sessionmaker = get_sessionmaker()
    async with sessionmaker() as db:
        result = await seed_local_users(db, password=password)

    print(
        "Local seed users ready. "
        f"Created: {result.users_created}. "
        f"Updated: {result.users_updated}. "
        f"Role assignments added/restored: {result.role_assignments_added}."
    )
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        if args.command == "grant-admin":
            return asyncio.run(_grant_admin(args.identifier))
        if args.command == "seed-local-users":
            return asyncio.run(_seed_local_users(args.confirm_local_seed))
    except AdminBootstrapUserNotFoundError:
        print("No user found for that identifier.", file=sys.stderr)
        return 1
    except LocalSeedConfirmationRequiredError:
        print("Local seed requires --confirm-local-seed.", file=sys.stderr)
        return 1
    except LocalSeedUnsafeEnvironmentError:
        print(
            "Local seed is available only in local, development, or test environments.",
            file=sys.stderr,
        )
        return 1
    except LocalSeedUserConflictError:
        print(
            "Local seed user conflict: a seed email and username match different users.",
            file=sys.stderr,
        )
        return 1
    except PasswordValidationError:
        print("Seed password does not meet the password policy.", file=sys.stderr)
        return 1
    except Exception:
        message = (
            SAFE_SEED_FAILURE_MESSAGE
            if getattr(args, "command", None) == "seed-local-users"
            else SAFE_FAILURE_MESSAGE
        )
        print(message, file=sys.stderr)
        return 1

    parser.error("Unknown command.")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

