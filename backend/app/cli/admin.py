from __future__ import annotations

import argparse
import asyncio
import getpass
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import cast
from uuid import NAMESPACE_DNS, uuid4, uuid5

from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.security import utc_now
from app.db.session import get_sessionmaker
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth import rbac
from app.modules.auth.dependencies import login_identifier_rate_limit_key
from app.modules.auth.models import AuthRateLimitCounter, Role, UserRole
from app.modules.auth.schemas import LoginRequest
from app.modules.auth.services import (
    AdminBootstrapUserNotFoundError,
    PasswordValidationError,
    grant_admin_role_by_identifier,
    hash_password,
    normalize_display_name,
    normalize_email,
    normalize_username,
)
from app.modules.cards.models import ScryfallSet
from app.modules.seasons import schedules as schedule_services
from app.modules.seasons.models import (
    Season,
    SeasonMatch,
    SeasonMatchResult,
    SeasonMatchResultStatus,
    SeasonMatchStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
    SeasonSchedule,
    SeasonScheduleKind,
    SeasonScheduleParticipant,
    SeasonScheduleRound,
    SeasonScheduleStatus,
    SeasonStatus,
    WeekDay,
)
from app.modules.users.models import User, UserStatus

SAFE_FAILURE_MESSAGE = "Admin bootstrap failed. Check database configuration and connectivity."
SAFE_SEED_FAILURE_MESSAGE = "Local seed failed. Check database configuration and connectivity."
LOCAL_SEED_ALLOWED_ENVIRONMENTS = frozenset({"local", "development", "test"})
LOCAL_SEED_REASON = "local_seed_users"
LOCAL_ACTIVE_SEASON_NAME = "PSL Local Active Test Season"
LOCAL_ACTIVE_SEASON_SLUG = "psl-local-active-test-season"
LOCAL_FALLBACK_SET_CODE = "psl-local"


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


@dataclass(frozen=True, kw_only=True)
class LocalSeedActiveSeasonResult:
    season_created: bool
    fallback_set_created: bool
    participant_count: int
    match_count: int
    completed_result_count: int


@dataclass(frozen=True, kw_only=True)
class BootstrapAdminResult:
    created: bool
    granted: bool
    skipped_existing_admin: bool = False


class LocalSeedUsersError(Exception):
    pass


class LocalSeedConfirmationRequiredError(LocalSeedUsersError):
    pass


class LocalSeedUnsafeEnvironmentError(LocalSeedUsersError):
    pass


class LocalSeedUserConflictError(LocalSeedUsersError):
    pass


class LocalSeedRequiredUsersMissingError(LocalSeedUsersError):
    pass


class BootstrapAdminEnvMissingError(Exception):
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

    seed_local_active_season = subparsers.add_parser(
        "seed-local-active-season",
        help="Create a local-only in-progress test season for portal testing.",
    )
    seed_local_active_season.add_argument(
        "--confirm-local-seed",
        action="store_true",
        help="Required confirmation that local seed data should be written.",
    )

    subparsers.add_parser(
        "bootstrap-admin-from-env",
        help="Create or reconcile the initial admin from PSL_BOOTSTRAP_ADMIN_* environment variables.",
    )

    clear_login_limit = subparsers.add_parser(
        "clear-login-limit",
        help="Clear one email address or username's shared sign-in count.",
    )
    clear_login_limit.add_argument(
        "--identifier",
        required=True,
        type=LoginRequest.normalize_identifier,
        help="Email address or username, normalised the way sign-in normalises it.",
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


async def clear_login_identifier_count(
    db: AsyncSession,
    *,
    identifier: str,
    settings: Settings,
) -> bool:
    """Delete one normalised account name's shared sign-in count (#387); True if it had one."""
    scope, client_key_hash = login_identifier_rate_limit_key(identifier, settings=settings)
    result = await db.execute(
        delete(AuthRateLimitCounter)
        .where(
            AuthRateLimitCounter.scope == scope,
            AuthRateLimitCounter.client_key_hash == client_key_hash,
        )
        .returning(AuthRateLimitCounter.attempt_count)
    )
    cleared = result.first() is not None
    await write_audit_event(
        db,
        action="admin.login_rate_limit_clear",
        outcome=AuditOutcome.SUCCEEDED,
        metadata={
            "identifier_type": "email" if "@" in identifier else "username",
            "cleared": cleared,
        },
    )
    await db.commit()
    return cleared


async def _clear_login_limit(identifier: str) -> int:
    settings = get_settings()
    if not settings.auth_rate_limit_key:
        # Without the shared key each process hashes with its own key, so no count can match.
        print("Clearing a sign-in count needs PSL_AUTH_RATE_LIMIT_KEY.", file=sys.stderr)
        return 1

    sessionmaker = get_sessionmaker()
    async with sessionmaker() as db:
        cleared = await clear_login_identifier_count(db, identifier=identifier, settings=settings)

    print("Sign-in count cleared." if cleared else "No sign-in count to clear.")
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


async def _active_admin_exists(db: AsyncSession) -> bool:
    result = await db.execute(
        select(User.id)
        .join(UserRole, UserRole.user_id == User.id)
        .join(Role, Role.id == UserRole.role_id)
        .where(
            Role.slug == rbac.ADMIN_ROLE_SLUG,
            UserRole.revoked_at.is_(None),
            User.status == UserStatus.ACTIVE,
        )
        .limit(1)
    )
    return result.scalars().first() is not None


async def bootstrap_admin_from_env_settings(db: AsyncSession) -> BootstrapAdminResult:
    settings = get_settings()
    if not (
        settings.bootstrap_admin_email
        and settings.bootstrap_admin_username
        and settings.bootstrap_admin_password
    ):
        raise BootstrapAdminEnvMissingError()

    email = normalize_email(settings.bootstrap_admin_email)
    username = normalize_username(settings.bootstrap_admin_username)
    display_name = normalize_display_name(settings.bootstrap_admin_display_name or username)
    timestamp = utc_now()

    try:
        await rbac.sync_rbac_catalog(db)
        if await _active_admin_exists(db):
            await db.commit()
            return BootstrapAdminResult(
                created=False,
                granted=False,
                skipped_existing_admin=True,
            )

        user = await _load_local_seed_user(db, email=email, username=username)
        password_hash = hash_password(
            settings.bootstrap_admin_password,
            email=email,
            username=username,
            display_name=display_name,
        )
        created = user is None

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
        else:
            user.email = email
            user.username = username
            user.display_name = display_name
            user.password_hash = password_hash
            user.status = UserStatus.ACTIVE
            if user.email_verified_at is None:
                user.email_verified_at = timestamp

        await db.flush()
        granted = await rbac.ensure_user_role(
            db,
            user_id=user.id,
            role_slug=rbac.ADMIN_ROLE_SLUG,
            actor_user_id=None,
            reason="admin_env_bootstrap",
            audit=True,
            allow_catalog_sync=False,
            now=timestamp,
        )
        await db.commit()
        return BootstrapAdminResult(created=created, granted=granted)
    except Exception:
        await db.rollback()
        raise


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


async def _load_seed_users_by_username(
    db: AsyncSession,
    *,
    usernames: tuple[str, ...],
) -> dict[str, User]:
    result = await db.execute(select(User).where(User.username.in_(usernames)))
    users = cast(list[User], result.scalars().all())
    return {user.username: user for user in users}


async def _load_local_active_season(db: AsyncSession) -> Season | None:
    result = await db.execute(select(Season).where(Season.slug == LOCAL_ACTIVE_SEASON_SLUG))
    return result.scalars().first()


async def _load_or_create_local_seed_set(db: AsyncSession) -> tuple[ScryfallSet, bool]:
    allowed_set_result = await db.execute(
        select(ScryfallSet)
        .where(ScryfallSet.is_allowed_for_beta.is_(True))
        .order_by(ScryfallSet.released_at.desc().nulls_last(), ScryfallSet.code.asc())
    )
    allowed_set = allowed_set_result.scalars().first()
    if allowed_set is not None:
        return allowed_set, False

    fallback_set_result = await db.execute(
        select(ScryfallSet).where(ScryfallSet.code == LOCAL_FALLBACK_SET_CODE)
    )
    fallback_set = fallback_set_result.scalars().first()
    if fallback_set is not None:
        return fallback_set, False

    fallback_set = ScryfallSet(
        id=uuid5(NAMESPACE_DNS, "psl.local.seed.set"),
        scryfall_id=uuid5(NAMESPACE_DNS, "psl.local.seed.set.scryfall"),
        code=LOCAL_FALLBACK_SET_CODE,
        mtgo_code=None,
        arena_code=None,
        name="PSL Local Test Set",
        set_type="expansion",
        released_at=utc_now().date(),
        card_count=0,
        digital=False,
        icon_svg_uri=None,
        scryfall_uri=None,
        search_uri=None,
        is_allowed_for_beta=True,
    )
    db.add(fallback_set)
    await db.flush()
    return fallback_set, True


async def seed_local_active_season(db: AsyncSession) -> LocalSeedActiveSeasonResult:
    existing_season = await _load_local_active_season(db)
    if existing_season is not None:
        return LocalSeedActiveSeasonResult(
            season_created=False,
            fallback_set_created=False,
            participant_count=0,
            match_count=0,
            completed_result_count=0,
        )

    try:
        required_usernames = (
            "psl_commissioner",
            *(f"psl_member_{index:02d}" for index in range(1, 9)),
        )
        users_by_username = await _load_seed_users_by_username(db, usernames=required_usernames)
        missing_usernames = sorted(set(required_usernames) - set(users_by_username))
        if missing_usernames:
            raise LocalSeedRequiredUsersMissingError()

        selected_set, fallback_set_created = await _load_or_create_local_seed_set(db)
        timestamp = utc_now()
        today = timestamp.date()
        season_start_date = today - timedelta(days=14)
        commissioner = users_by_username["psl_commissioner"]
        season = Season(
            id=uuid4(),
            name=LOCAL_ACTIVE_SEASON_NAME,
            slug=LOCAL_ACTIVE_SEASON_SLUG,
            status=SeasonStatus.ACTIVE,
            created_by_user_id=commissioner.id,
            selected_set_id=selected_set.id,
            secondary_selected_set_id=None,
            season_start_date=season_start_date,
            # A season starts on its week start day (#600).
            week_start_day=WeekDay(season_start_date.strftime("%A").lower()),
            business_timezone="America/New_York",
            season_end_date=today + timedelta(days=28),
            playoff_start_date=today + timedelta(days=35),
            playoff_end_date=today + timedelta(days=42),
            playoff_slots=4,
            participant_limit=len(required_usernames),
            include_commissioner_as_member=True,
            deck_minimum_size=40,
            initial_pack_count=6,
            season_pack_count=15,
            secondary_season_pack_count=0,
            max_copies_per_card=None,
            published_at=timestamp,
            published_by_user_id=commissioner.id,
        )
        db.add(season)
        await db.flush()

        participants: list[SeasonParticipant] = []
        for username in required_usernames:
            user = users_by_username[username]
            participant = SeasonParticipant(
                id=uuid4(),
                season_id=season.id,
                user_id=user.id,
                role=(
                    SeasonParticipantRole.COMMISSIONER
                    if username == "psl_commissioner"
                    else SeasonParticipantRole.MEMBER
                ),
                status=SeasonParticipantStatus.ACTIVE,
                joined_via="local_seed_active_season",
                joined_at=timestamp,
            )
            db.add(participant)
            participants.append(participant)
        await db.flush()

        generated = schedule_services.generate_round_robin_draft(
            participant_user_ids=tuple(participant.user_id for participant in participants)
        )
        schedule = SeasonSchedule(
            id=uuid4(),
            season_id=season.id,
            kind=SeasonScheduleKind.REGULAR_SEASON,
            status=SeasonScheduleStatus.PUBLISHED,
            version=1,
            published_at=timestamp,
            published_by_user_id=commissioner.id,
            metadata_json={
                "source": "local_seed_active_season",
                "round_count": len(participants),
            },
        )
        db.add(schedule)
        await db.flush()

        for index, participant in enumerate(participants, start=1):
            db.add(
                SeasonScheduleParticipant(
                    id=uuid4(),
                    schedule_id=schedule.id,
                    season_participant_id=participant.id,
                    user_id=participant.user_id,
                    display_order=index,
                )
            )

        round_records = {
            round_number: SeasonScheduleRound(
                id=uuid4(),
                schedule_id=schedule.id,
                round_number=round_number,
                label=f"Round {round_number}",
                round_start_date=season_start_date + timedelta(weeks=round_number - 1),
            )
            for round_number in range(1, len(participants) + 1)
        }
        for round_record in round_records.values():
            db.add(round_record)
        await db.flush()

        participants_by_user_id = {
            participant.user_id: participant for participant in participants
        }
        matches: list[SeasonMatch] = []
        for draft_match in generated.matches:
            player_one = participants_by_user_id[draft_match.player_one_user_id]
            player_two = participants_by_user_id[draft_match.player_two_user_id]
            match = SeasonMatch(
                id=uuid4(),
                season_id=season.id,
                schedule_id=schedule.id,
                round_id=round_records[draft_match.round_number].id,
                status=SeasonMatchStatus.SCHEDULED,
                is_bye=False,
                player_one_participant_id=player_one.id,
                player_two_participant_id=player_two.id,
                player_one_user_id=player_one.user_id,
                player_two_user_id=player_two.user_id,
            )
            db.add(match)
            matches.append(match)

        for draft_bye in generated.byes:
            bye_participant = participants_by_user_id[draft_bye.user_id]
            match = SeasonMatch(
                id=uuid4(),
                season_id=season.id,
                schedule_id=schedule.id,
                round_id=round_records[draft_bye.round_number].id,
                status=SeasonMatchStatus.SCHEDULED,
                is_bye=True,
                bye_participant_id=bye_participant.id,
                bye_user_id=bye_participant.user_id,
            )
            db.add(match)
            matches.append(match)
        await db.flush()

        first_round_id = round_records[1].id
        first_round_matches = [
            match for match in matches if not match.is_bye and match.round_id == first_round_id
        ]
        completed_results = 0
        for match in first_round_matches[:2]:
            match.status = SeasonMatchStatus.COMPLETED
            match.result_activity_started_at = timestamp
            db.add(
                SeasonMatchResult(
                    id=uuid4(),
                    season_id=season.id,
                    schedule_id=schedule.id,
                    match_id=match.id,
                    status=SeasonMatchResultStatus.CONFIRMED,
                    attempt_number=1,
                    winner_user_id=match.player_one_user_id,
                    player_one_game_wins=2,
                    player_two_game_wins=1,
                    resolved_by_user_id=commissioner.id,
                    resolved_at=timestamp,
                    resolution_source="local_seed_active_season",
                )
            )
            completed_results += 1

        await db.commit()
        return LocalSeedActiveSeasonResult(
            season_created=True,
            fallback_set_created=fallback_set_created,
            participant_count=len(participants),
            match_count=len(matches),
            completed_result_count=completed_results,
        )
    except Exception:
        await db.rollback()
        raise


async def _bootstrap_admin_from_env() -> int:
    settings = get_settings()
    if not (
        settings.bootstrap_admin_email
        and settings.bootstrap_admin_username
        and settings.bootstrap_admin_password
    ):
        raise BootstrapAdminEnvMissingError()

    sessionmaker = get_sessionmaker()
    async with sessionmaker() as db:
        result = await bootstrap_admin_from_env_settings(db)

    if result.skipped_existing_admin:
        print("Bootstrap admin skipped. Admin already exists.")
        return 0

    status = "created" if result.created else "updated"
    role_status = "granted" if result.granted else "already present"
    print(f"Bootstrap admin ready. User {status}. Admin role {role_status}.")
    return 0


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


async def _seed_local_active_season(confirm_local_seed: bool) -> int:
    _ensure_local_seed_allowed(confirm_local_seed=confirm_local_seed)

    sessionmaker = get_sessionmaker()
    async with sessionmaker() as db:
        result = await seed_local_active_season(db)

    if result.season_created:
        print(
            "Local active season ready. "
            f"Participants: {result.participant_count}. "
            f"Matches: {result.match_count}. "
            f"Completed results: {result.completed_result_count}. "
            f"Fallback set created: {result.fallback_set_created}."
        )
    else:
        print("Local active season already present.")
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        if args.command == "grant-admin":
            return asyncio.run(_grant_admin(args.identifier))
        if args.command == "bootstrap-admin-from-env":
            return asyncio.run(_bootstrap_admin_from_env())
        if args.command == "seed-local-users":
            return asyncio.run(_seed_local_users(args.confirm_local_seed))
        if args.command == "seed-local-active-season":
            return asyncio.run(_seed_local_active_season(args.confirm_local_seed))
        if args.command == "clear-login-limit":
            return asyncio.run(_clear_login_limit(args.identifier))
    except AdminBootstrapUserNotFoundError:
        print("No user found for that identifier.", file=sys.stderr)
        return 1
    except BootstrapAdminEnvMissingError:
        print("Bootstrap admin environment variables are required.", file=sys.stderr)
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
    except LocalSeedRequiredUsersMissingError:
        print(
            "Local active season seed requires local seed users. Run seed-local-users first.",
            file=sys.stderr,
        )
        return 1
    except PasswordValidationError:
        print("Seed password does not meet the password policy.", file=sys.stderr)
        return 1
    except Exception:
        message = (
            SAFE_SEED_FAILURE_MESSAGE
            if getattr(args, "command", None) in {"seed-local-users", "seed-local-active-season"}
            else SAFE_FAILURE_MESSAGE
        )
        print(message, file=sys.stderr)
        return 1

    parser.error("Unknown command.")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

