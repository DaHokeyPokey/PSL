from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any, Protocol, cast
from urllib.parse import quote

from sqlalchemy import or_, select

from app.core.security import generate_urlsafe_token, hash_secret, secrets_match, utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.email import LeagueInviteEmailPreview, build_league_invite_preview
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import ScryfallSet
from app.modules.leagues.models import (
    League,
    LeagueInvite,
    LeagueInviteStatus,
    LeagueMembership,
    LeagueMembershipRole,
    LeagueMembershipStatus,
    LeagueStatus,
    LeagueVisibility,
    Notification,
    NotificationStatus,
    NotificationType,
    WeekDay,
)
from app.modules.users.models import User

INVITE_TOKEN_TTL = timedelta(days=7)
INVITE_TOKEN_HASH_PURPOSE = "league-invite-token"


class LeagueDbSession(Protocol):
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
class LeagueDetailResult:
    league: League
    selected_set: ScryfallSet
    active_member_count: int
    pending_invite_count: int
    current_user_role: LeagueMembershipRole | None
    user_is_member: bool
    user_has_pending_invite: bool


@dataclass(frozen=True)
class CreatedLeagueResult:
    detail: LeagueDetailResult


@dataclass(frozen=True)
class LeagueSearchResult:
    league: League
    selected_set: ScryfallSet
    commissioner: User
    active_member_count: int
    user_is_member: bool
    user_has_pending_invite: bool


@dataclass(frozen=True)
class LeagueSearchPage:
    results: list[LeagueSearchResult]
    limit: int
    offset: int
    has_more: bool


@dataclass(frozen=True)
class LeagueMemberResult:
    membership: LeagueMembership
    user: User


@dataclass(frozen=True)
class LeagueMembersPage:
    results: list[LeagueMemberResult]
    limit: int
    offset: int
    has_more: bool


@dataclass(frozen=True)
class LeagueInviteMutationResult:
    invite: LeagueInvite
    league: League
    invitee: User
    actor: User
    raw_invite_token: str = field(default="", repr=False)
    email_preview: LeagueInviteEmailPreview | None = field(default=None, repr=False)


@dataclass(frozen=True)
class RemovedLeagueMemberResult:
    membership: LeagueMembership
    user: User | None = None


@dataclass(frozen=True)
class NotificationPage:
    notifications: list[Notification]
    limit: int
    offset: int
    has_more: bool


class LeagueServiceError(Exception):
    def __init__(self, *, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class LeagueNotFoundError(LeagueServiceError):
    def __init__(self) -> None:
        super().__init__(status_code=404, code="league_not_found", message="League not found.")


class LeagueForbiddenError(LeagueServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=403,
            code="league_permission_denied",
            message="League permission denied.",
        )


class LeagueValidationError(LeagueServiceError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(status_code=422, code=code, message=message)


class LeagueCapacityError(LeagueValidationError):
    def __init__(self) -> None:
        super().__init__(
            code="league_capacity_too_small",
            message="League size cannot be below active members plus pending invites.",
        )


class SelectedSetNotFoundError(LeagueValidationError):
    def __init__(self) -> None:
        super().__init__(
            code="selected_set_not_found",
            message="Selected set is not available.",
        )


class LeagueInviteCapacityError(LeagueServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=409,
            code="league_capacity_full",
            message="League is full.",
        )


class LeagueInviteValidationError(LeagueServiceError):
    def __init__(self, *, code: str, message: str, status_code: int = 422) -> None:
        super().__init__(status_code=status_code, code=code, message=message)


class LeagueInviteNotFoundError(LeagueServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="league_invite_not_found",
            message="League invite not found.",
        )


class InvalidLeagueInviteTokenError(LeagueServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=400,
            code="invalid_or_expired_invite",
            message="Invalid or expired invite.",
        )


class NotificationNotFoundError(LeagueServiceError):
    def __init__(self) -> None:
        super().__init__(
            status_code=404,
            code="notification_not_found",
            message="Notification not found.",
        )


def league_invite_token_hash(raw_token: str) -> str:
    return hash_secret(raw_token, purpose=INVITE_TOKEN_HASH_PURPOSE)


def _normalized_query(query: str) -> str:
    return query.strip()


def _is_admin(global_roles: tuple[GlobalRole, ...]) -> bool:
    return GlobalRole.ADMIN in global_roles


async def _load_allowed_set(
    db: LeagueDbSession,
    *,
    set_id: uuid.UUID,
) -> ScryfallSet | None:
    result = await db.execute(
        select(ScryfallSet).where(
            ScryfallSet.id == set_id,
            ScryfallSet.is_allowed_for_beta.is_(True),
        )
    )
    return cast(ScryfallSet | None, result.scalars().first())


async def _load_league(db: LeagueDbSession, *, league_id: uuid.UUID) -> League | None:
    result = await db.execute(select(League).where(League.id == league_id))
    return cast(League | None, result.scalars().first())


async def _load_league_for_update(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
) -> League | None:
    result = await db.execute(select(League).where(League.id == league_id).with_for_update())
    return cast(League | None, result.scalars().first())


async def _load_user(db: LeagueDbSession, *, user_id: uuid.UUID) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id))
    return cast(User | None, result.scalars().first())


async def _load_active_memberships(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
) -> list[LeagueMembership]:
    result = await db.execute(
        select(LeagueMembership).where(
            LeagueMembership.league_id == league_id,
            LeagueMembership.status == LeagueMembershipStatus.ACTIVE,
        )
    )
    return list(result.scalars().all())


async def _load_pending_invites(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
) -> list[LeagueInvite]:
    result = await db.execute(
        select(LeagueInvite).where(
            LeagueInvite.league_id == league_id,
            LeagueInvite.status == LeagueInviteStatus.PENDING,
        )
    )
    return list(result.scalars().all())


async def _load_active_membership(
    db: LeagueDbSession,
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


async def _load_membership(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
    user_id: uuid.UUID,
) -> LeagueMembership | None:
    result = await db.execute(
        select(LeagueMembership).where(
            LeagueMembership.league_id == league_id,
            LeagueMembership.user_id == user_id,
        )
    )
    return cast(LeagueMembership | None, result.scalars().first())


async def _has_pending_invite(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
    user_id: uuid.UUID,
) -> bool:
    result = await db.execute(
        select(LeagueInvite).where(
            LeagueInvite.league_id == league_id,
            LeagueInvite.invitee_user_id == user_id,
            LeagueInvite.status == LeagueInviteStatus.PENDING,
        )
    )
    return result.scalars().first() is not None


async def _load_pending_invite_for_user(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
    user_id: uuid.UUID,
) -> LeagueInvite | None:
    result = await db.execute(
        select(LeagueInvite).where(
            LeagueInvite.league_id == league_id,
            LeagueInvite.invitee_user_id == user_id,
            LeagueInvite.status == LeagueInviteStatus.PENDING,
        )
    )
    return cast(LeagueInvite | None, result.scalars().first())


async def _load_invite(
    db: LeagueDbSession,
    *,
    invite_id: uuid.UUID,
) -> LeagueInvite | None:
    result = await db.execute(select(LeagueInvite).where(LeagueInvite.id == invite_id))
    return cast(LeagueInvite | None, result.scalars().first())


async def _load_invite_by_raw_token(
    db: LeagueDbSession,
    *,
    raw_invite_token: str,
    now: datetime,
) -> LeagueInvite | None:
    token_hash = league_invite_token_hash(raw_invite_token)
    result = await db.execute(
        select(LeagueInvite).where(
            LeagueInvite.token_hash == token_hash,
            LeagueInvite.status == LeagueInviteStatus.PENDING,
        )
    )
    invite = cast(LeagueInvite | None, result.scalars().first())
    if invite is None or invite.expires_at <= now:
        return None
    if not secrets_match(
        raw_invite_token,
        invite.token_hash,
        purpose=INVITE_TOKEN_HASH_PURPOSE,
    ):
        return None
    return invite


async def _require_commissioner_or_admin(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
) -> LeagueMembership | None:
    actor_membership = await _load_active_membership(
        db,
        league_id=league_id,
        user_id=actor_user_id,
    )
    if actor_membership is None and not actor_is_admin:
        raise LeagueNotFoundError()
    if (
        actor_membership is not None
        and actor_membership.role is not LeagueMembershipRole.COMMISSIONER
        and not actor_is_admin
    ):
        raise LeagueForbiddenError()
    return actor_membership


def _build_invite_action_url(*, invite_base_url: str, raw_invite_token: str) -> str:
    return f"{invite_base_url.rstrip('/')}?token={quote(raw_invite_token, safe='')}"


def _new_invite_token() -> tuple[str, str]:
    raw_token = generate_urlsafe_token()
    return raw_token, league_invite_token_hash(raw_token)


async def _notify_user(
    db: LeagueDbSession,
    *,
    user_id: uuid.UUID,
    league_id: uuid.UUID,
    actor_user_id: uuid.UUID | None,
    notification_type: NotificationType,
    title: str,
    body: str | None,
    resource_type: str | None,
    resource_id: uuid.UUID | None,
    metadata: dict[str, object] | None = None,
) -> Notification:
    notification = Notification(
        id=uuid.uuid4(),
        user_id=user_id,
        league_id=league_id,
        actor_user_id=actor_user_id,
        type=notification_type,
        status=NotificationStatus.UNREAD,
        title=title,
        body=body,
        resource_type=resource_type,
        resource_id=resource_id,
        metadata_json=metadata or {},
    )
    db.add(notification)
    await db.flush()
    return notification


async def _notify_active_commissioners(
    db: LeagueDbSession,
    *,
    league: League,
    actor_user_id: uuid.UUID,
    notification_type: NotificationType,
    title: str,
    body: str | None,
    resource_type: str | None,
    resource_id: uuid.UUID | None,
    metadata: dict[str, object] | None = None,
) -> None:
    active_memberships = await _load_active_memberships(db, league_id=league.id)
    for membership in active_memberships:
        if membership.role is not LeagueMembershipRole.COMMISSIONER:
            continue
        await _notify_user(
            db,
            user_id=membership.user_id,
            league_id=league.id,
            actor_user_id=actor_user_id,
            notification_type=notification_type,
            title=title,
            body=body,
            resource_type=resource_type,
            resource_id=resource_id,
            metadata=metadata,
        )


async def _build_detail_result(
    db: LeagueDbSession,
    *,
    league: League,
    selected_set: ScryfallSet,
    actor_user_id: uuid.UUID,
) -> LeagueDetailResult:
    active_memberships = await _load_active_memberships(db, league_id=league.id)
    pending_invites = await _load_pending_invites(db, league_id=league.id)
    current_membership = next(
        (membership for membership in active_memberships if membership.user_id == actor_user_id),
        None,
    )
    user_has_pending_invite = any(
        invite.invitee_user_id == actor_user_id for invite in pending_invites
    )
    return LeagueDetailResult(
        league=league,
        selected_set=selected_set,
        active_member_count=len(active_memberships),
        pending_invite_count=len(pending_invites),
        current_user_role=current_membership.role if current_membership else None,
        user_is_member=current_membership is not None,
        user_has_pending_invite=user_has_pending_invite,
    )


def _validate_settings(
    *,
    season_start_date: date,
    season_end_date: date,
    playoff_start_date: date | None,
    playoff_end_date: date | None,
    playoff_slots: int,
    league_size_limit: int,
    deck_minimum_size: int,
    max_copies_per_card: int | None,
) -> None:
    if season_end_date < season_start_date:
        raise LeagueValidationError(
            code="invalid_season_dates",
            message="Season end date must be on or after season start date.",
        )
    if (
        playoff_start_date is not None
        and playoff_end_date is not None
        and playoff_end_date < playoff_start_date
    ):
        raise LeagueValidationError(
            code="invalid_playoff_dates",
            message="Playoff end date must be on or after playoff start date.",
        )
    if playoff_slots not in {2, 4, 8, 16}:
        raise LeagueValidationError(
            code="invalid_playoff_slots",
            message="Playoff slots must be 2, 4, 8, or 16.",
        )
    if league_size_limit < 1:
        raise LeagueValidationError(
            code="invalid_league_size_limit",
            message="League size limit must be greater than zero.",
        )
    if deck_minimum_size < 1:
        raise LeagueValidationError(
            code="invalid_deck_minimum_size",
            message="Deck minimum size must be greater than zero.",
        )
    if max_copies_per_card is not None and max_copies_per_card < 1:
        raise LeagueValidationError(
            code="invalid_max_copies_per_card",
            message="Max copies per card must be greater than zero.",
        )


async def create_league(
    db: LeagueDbSession,
    *,
    actor_user_id: uuid.UUID,
    name: str,
    description: str | None,
    selected_set_id: uuid.UUID,
    season_start_date: date,
    season_end_date: date,
    playoff_start_date: date | None,
    playoff_end_date: date | None,
    playoff_slots: int,
    league_size_limit: int,
    deck_minimum_size: int,
    max_copies_per_card: int | None,
    visibility: LeagueVisibility,
    week_start_day: WeekDay,
    request_id: str | None = None,
) -> CreatedLeagueResult:
    try:
        _validate_settings(
            season_start_date=season_start_date,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            league_size_limit=league_size_limit,
            deck_minimum_size=deck_minimum_size,
            max_copies_per_card=max_copies_per_card,
        )
        selected_set = await _load_allowed_set(db, set_id=selected_set_id)
        if selected_set is None:
            raise SelectedSetNotFoundError()

        league = League(
            id=uuid.uuid4(),
            name=name,
            description=description,
            status=LeagueStatus.DRAFT,
            visibility=visibility,
            created_by_user_id=actor_user_id,
            selected_set_id=selected_set.id,
            season_start_date=season_start_date,
            week_start_day=week_start_day,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            league_size_limit=league_size_limit,
            deck_minimum_size=deck_minimum_size,
            max_copies_per_card=max_copies_per_card,
        )
        db.add(league)
        await db.flush()

        membership = LeagueMembership(
            id=uuid.uuid4(),
            league_id=league.id,
            user_id=actor_user_id,
            role=LeagueMembershipRole.COMMISSIONER,
            status=LeagueMembershipStatus.ACTIVE,
        )
        db.add(membership)
        await db.flush()

        await write_audit_event(
            db,
            action="league.create",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="league",
            resource_id=league.id,
            league_id=league.id,
            request_id=request_id,
            metadata={"selected_set_code": selected_set.code, "visibility": visibility.value},
        )
        await db.commit()
        return CreatedLeagueResult(
            detail=LeagueDetailResult(
                league=league,
                selected_set=selected_set,
                active_member_count=1,
                pending_invite_count=0,
                current_user_role=LeagueMembershipRole.COMMISSIONER,
                user_is_member=True,
                user_has_pending_invite=False,
            )
        )
    except Exception:
        await db.rollback()
        raise


async def search_leagues(
    db: LeagueDbSession,
    *,
    actor_user_id: uuid.UUID,
    query: str,
    limit: int,
    offset: int,
) -> LeagueSearchPage:
    normalized = _normalized_query(query)
    fetch_limit = limit + 1
    statement = (
        select(League, ScryfallSet, User)
        .join(ScryfallSet, League.selected_set_id == ScryfallSet.id)
        .join(
            LeagueMembership,
            (LeagueMembership.league_id == League.id)
            & (LeagueMembership.role == LeagueMembershipRole.COMMISSIONER)
            & (LeagueMembership.status == LeagueMembershipStatus.ACTIVE),
        )
        .join(User, LeagueMembership.user_id == User.id)
        .where(
            League.visibility == LeagueVisibility.PUBLIC,
            League.status != LeagueStatus.ARCHIVED,
            or_(
                League.name.icontains(normalized, autoescape=True),
                ScryfallSet.code.icontains(normalized, autoescape=True),
                ScryfallSet.name.icontains(normalized, autoescape=True),
            ),
        )
        .order_by(League.season_start_date.desc(), League.name.asc())
        .limit(fetch_limit)
        .offset(offset)
    )
    result = await db.execute(statement)
    rows = cast(list[tuple[League, ScryfallSet, User]], result.all())
    page_rows = rows[:limit]
    search_results: list[LeagueSearchResult] = []
    for league, selected_set, commissioner in page_rows:
        active_memberships = await _load_active_memberships(db, league_id=league.id)
        search_results.append(
            LeagueSearchResult(
                league=league,
                selected_set=selected_set,
                commissioner=commissioner,
                active_member_count=len(active_memberships),
                user_is_member=any(
                    membership.user_id == actor_user_id for membership in active_memberships
                ),
                user_has_pending_invite=await _has_pending_invite(
                    db,
                    league_id=league.id,
                    user_id=actor_user_id,
                ),
            )
        )
    return LeagueSearchPage(
        results=search_results,
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
    )


async def list_league_members(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    limit: int,
    offset: int,
) -> LeagueMembersPage:
    league = await _load_league(db, league_id=league_id)
    if league is None:
        raise LeagueNotFoundError()
    membership = await _load_active_membership(db, league_id=league.id, user_id=actor_user_id)
    if membership is None and not _is_admin(actor_global_roles):
        raise LeagueNotFoundError()

    result = await db.execute(
        select(LeagueMembership, User)
        .join(User, LeagueMembership.user_id == User.id)
        .where(
            LeagueMembership.league_id == league.id,
            LeagueMembership.status == LeagueMembershipStatus.ACTIVE,
        )
        .order_by(LeagueMembership.role.asc(), User.username.asc())
        .limit(limit + 1)
        .offset(offset)
    )
    rows = cast(list[tuple[LeagueMembership, User]], result.all())
    page_rows = rows[:limit]
    return LeagueMembersPage(
        results=[
            LeagueMemberResult(membership=membership_row, user=user_row)
            for membership_row, user_row in page_rows
        ],
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
    )


async def remove_league_member(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    member_user_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> RemovedLeagueMemberResult:
    timestamp = now or utc_now()
    try:
        league = await _load_league(db, league_id=league_id)
        if league is None:
            raise LeagueNotFoundError()
        await _require_commissioner_or_admin(
            db,
            league_id=league.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        membership = await _load_active_membership(
            db,
            league_id=league.id,
            user_id=member_user_id,
        )
        if membership is None:
            raise LeagueNotFoundError()
        if membership.role is LeagueMembershipRole.COMMISSIONER:
            raise LeagueForbiddenError()

        membership.status = LeagueMembershipStatus.REMOVED
        membership.removed_at = timestamp
        membership.removed_by_user_id = actor_user_id
        await db.flush()
        await write_audit_event(
            db,
            action="membership.remove",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="league_membership",
            resource_id=membership.id,
            league_id=league.id,
            request_id=request_id,
            metadata={"member_user_id": str(member_user_id)},
        )
        await db.commit()
        return RemovedLeagueMemberResult(membership=membership)
    except Exception:
        await db.rollback()
        raise


async def send_league_invite(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    invitee_user_id: uuid.UUID,
    invite_base_url: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> LeagueInviteMutationResult:
    timestamp = now or utc_now()
    try:
        league = await _load_league_for_update(db, league_id=league_id)
        if league is None:
            raise LeagueNotFoundError()
        await _require_commissioner_or_admin(
            db,
            league_id=league.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        invitee = await _load_user(db, user_id=invitee_user_id)
        actor = await _load_user(db, user_id=actor_user_id)
        if invitee is None or actor is None:
            raise LeagueInviteValidationError(
                code="invitee_not_found",
                message="Invitee is not available.",
            )
        if await _load_active_membership(db, league_id=league.id, user_id=invitee.id):
            raise LeagueInviteValidationError(
                code="user_already_member",
                message="User is already a league member.",
                status_code=409,
            )
        if await _load_pending_invite_for_user(db, league_id=league.id, user_id=invitee.id):
            raise LeagueInviteValidationError(
                code="invite_already_pending",
                message="User already has a pending invite.",
                status_code=409,
            )

        active_memberships = await _load_active_memberships(db, league_id=league.id)
        pending_invites = await _load_pending_invites(db, league_id=league.id)
        if len(active_memberships) + len(pending_invites) >= league.league_size_limit:
            raise LeagueInviteCapacityError()

        raw_token, token_hash = _new_invite_token()
        invite = LeagueInvite(
            id=uuid.uuid4(),
            league_id=league.id,
            invitee_user_id=invitee.id,
            invited_by_user_id=actor_user_id,
            token_hash=token_hash,
            status=LeagueInviteStatus.PENDING,
            expires_at=timestamp + INVITE_TOKEN_TTL,
        )
        db.add(invite)
        await db.flush()

        await _notify_user(
            db,
            user_id=invitee.id,
            league_id=league.id,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.LEAGUE_INVITE,
            title=f"League invite: {league.name}",
            body=f"You were invited to {league.name}.",
            resource_type="league_invite",
            resource_id=invite.id,
            metadata={"league_name": league.name},
        )
        await write_audit_event(
            db,
            action="invite.send",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="league_invite",
            resource_id=invite.id,
            league_id=league.id,
            request_id=request_id,
            metadata={"invitee_user_id": str(invitee.id)},
        )
        await db.commit()
        email_preview = build_league_invite_preview(
            recipient_email=invitee.email,
            action_url=_build_invite_action_url(
                invite_base_url=invite_base_url,
                raw_invite_token=raw_token,
            ),
            expires_at=invite.expires_at,
            league_name=league.name,
            invited_by_username=actor.username,
        )
        return LeagueInviteMutationResult(
            invite=invite,
            league=league,
            invitee=invitee,
            actor=actor,
            raw_invite_token=raw_token,
            email_preview=email_preview,
        )
    except Exception:
        await db.rollback()
        raise


async def resend_league_invite(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
    invite_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    invite_base_url: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> LeagueInviteMutationResult:
    timestamp = now or utc_now()
    try:
        league = await _load_league_for_update(db, league_id=league_id)
        if league is None:
            raise LeagueNotFoundError()
        await _require_commissioner_or_admin(
            db,
            league_id=league.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        invite = await _load_invite(db, invite_id=invite_id)
        actor = await _load_user(db, user_id=actor_user_id)
        if invite is None or invite.league_id != league.id or actor is None:
            raise LeagueInviteNotFoundError()
        if invite.status is not LeagueInviteStatus.PENDING:
            raise LeagueInviteValidationError(
                code="invite_not_pending",
                message="Invite is not pending.",
                status_code=409,
            )
        invitee = await _load_user(db, user_id=invite.invitee_user_id)
        if invitee is None:
            raise LeagueInviteNotFoundError()

        active_memberships = await _load_active_memberships(db, league_id=league.id)
        if len(active_memberships) >= league.league_size_limit:
            raise LeagueInviteCapacityError()

        raw_token, token_hash = _new_invite_token()
        invite.token_hash = token_hash
        invite.expires_at = timestamp + INVITE_TOKEN_TTL
        invite.resent_at = timestamp
        await db.flush()
        await _notify_user(
            db,
            user_id=invitee.id,
            league_id=league.id,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.LEAGUE_INVITE,
            title=f"League invite resent: {league.name}",
            body=f"Your invite to {league.name} was resent.",
            resource_type="league_invite",
            resource_id=invite.id,
            metadata={"league_name": league.name},
        )
        await write_audit_event(
            db,
            action="invite.resend",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="league_invite",
            resource_id=invite.id,
            league_id=league.id,
            request_id=request_id,
            metadata={"invitee_user_id": str(invitee.id)},
        )
        await db.commit()
        return LeagueInviteMutationResult(
            invite=invite,
            league=league,
            invitee=invitee,
            actor=actor,
            raw_invite_token=raw_token,
            email_preview=build_league_invite_preview(
                recipient_email=invitee.email,
                action_url=_build_invite_action_url(
                    invite_base_url=invite_base_url,
                    raw_invite_token=raw_token,
                ),
                expires_at=invite.expires_at,
                league_name=league.name,
                invited_by_username=actor.username,
            ),
        )
    except Exception:
        await db.rollback()
        raise


async def cancel_league_invite(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
    invite_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    request_id: str | None = None,
    now: datetime | None = None,
) -> LeagueInviteMutationResult:
    timestamp = now or utc_now()
    try:
        league = await _load_league(db, league_id=league_id)
        if league is None:
            raise LeagueNotFoundError()
        await _require_commissioner_or_admin(
            db,
            league_id=league.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        invite = await _load_invite(db, invite_id=invite_id)
        actor = await _load_user(db, user_id=actor_user_id)
        if invite is None or invite.league_id != league.id or actor is None:
            raise LeagueInviteNotFoundError()
        if invite.status is not LeagueInviteStatus.PENDING:
            raise LeagueInviteValidationError(
                code="invite_not_pending",
                message="Invite is not pending.",
                status_code=409,
            )
        invitee = await _load_user(db, user_id=invite.invitee_user_id)
        if invitee is None:
            raise LeagueInviteNotFoundError()

        invite.status = LeagueInviteStatus.CANCELED
        invite.canceled_at = timestamp
        invite.canceled_by_user_id = actor_user_id
        await db.flush()
        await write_audit_event(
            db,
            action="invite.cancel",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="league_invite",
            resource_id=invite.id,
            league_id=league.id,
            request_id=request_id,
            metadata={"invitee_user_id": str(invitee.id)},
        )
        await db.commit()
        return LeagueInviteMutationResult(
            invite=invite,
            league=league,
            invitee=invitee,
            actor=actor,
        )
    except Exception:
        await db.rollback()
        raise


async def accept_league_invite(
    db: LeagueDbSession,
    *,
    actor_user_id: uuid.UUID,
    raw_invite_token: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> LeagueInviteMutationResult:
    timestamp = now or utc_now()
    try:
        invite = await _load_invite_by_raw_token(
            db,
            raw_invite_token=raw_invite_token,
            now=timestamp,
        )
        if invite is None or invite.invitee_user_id != actor_user_id:
            raise InvalidLeagueInviteTokenError()
        league = await _load_league_for_update(db, league_id=invite.league_id)
        if league is None:
            raise InvalidLeagueInviteTokenError()
        active_memberships = await _load_active_memberships(db, league_id=league.id)
        if len(active_memberships) >= league.league_size_limit:
            await _notify_active_commissioners(
                db,
                league=league,
                actor_user_id=actor_user_id,
                notification_type=NotificationType.INVITE_CAPACITY_FAILED,
                title=f"Invite could not be accepted: {league.name}",
                body="An invitee could not join because the league is full.",
                resource_type="league_invite",
                resource_id=invite.id,
                metadata={"invite_id": str(invite.id)},
            )
            await write_audit_event(
                db,
                action="invite.accept",
                outcome=AuditOutcome.DENIED,
                actor_user_id=actor_user_id,
                resource_type="league_invite",
                resource_id=invite.id,
                league_id=league.id,
                request_id=request_id,
                metadata={"invite_id": str(invite.id), "reason": "capacity_full"},
            )
            await db.commit()
            raise LeagueInviteCapacityError()

        invitee = await _load_user(db, user_id=actor_user_id)
        inviter = await _load_user(db, user_id=invite.invited_by_user_id)
        if invitee is None or inviter is None:
            raise InvalidLeagueInviteTokenError()
        membership = await _load_membership(
            db,
            league_id=league.id,
            user_id=actor_user_id,
        )
        if membership is None:
            membership = LeagueMembership(
                id=uuid.uuid4(),
                league_id=league.id,
                user_id=actor_user_id,
                role=LeagueMembershipRole.MEMBER,
                status=LeagueMembershipStatus.ACTIVE,
            )
            db.add(membership)
        else:
            membership.status = LeagueMembershipStatus.ACTIVE
            membership.role = LeagueMembershipRole.MEMBER
            membership.removed_at = None
            membership.removed_by_user_id = None
        invite.status = LeagueInviteStatus.ACCEPTED
        invite.accepted_at = timestamp
        await db.flush()
        await write_audit_event(
            db,
            action="invite.accept",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="league_invite",
            resource_id=invite.id,
            league_id=league.id,
            request_id=request_id,
            metadata={"invite_id": str(invite.id)},
        )
        await db.commit()
        return LeagueInviteMutationResult(
            invite=invite,
            league=league,
            invitee=invitee,
            actor=inviter,
        )
    except LeagueInviteCapacityError:
        raise
    except Exception:
        await db.rollback()
        raise


async def decline_league_invite(
    db: LeagueDbSession,
    *,
    actor_user_id: uuid.UUID,
    raw_invite_token: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> LeagueInviteMutationResult:
    timestamp = now or utc_now()
    try:
        invite = await _load_invite_by_raw_token(
            db,
            raw_invite_token=raw_invite_token,
            now=timestamp,
        )
        if invite is None or invite.invitee_user_id != actor_user_id:
            raise InvalidLeagueInviteTokenError()
        league = await _load_league(db, league_id=invite.league_id)
        if league is None:
            raise InvalidLeagueInviteTokenError()

        invitee = await _load_user(db, user_id=actor_user_id)
        inviter = await _load_user(db, user_id=invite.invited_by_user_id)
        if invitee is None or inviter is None:
            raise InvalidLeagueInviteTokenError()
        invite.status = LeagueInviteStatus.DECLINED
        invite.declined_at = timestamp
        await db.flush()
        await _notify_active_commissioners(
            db,
            league=league,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.INVITE_DECLINED,
            title=f"Invite declined: {league.name}",
            body="An invitee declined a league invite.",
            resource_type="league_invite",
            resource_id=invite.id,
            metadata={"invite_id": str(invite.id)},
        )
        await write_audit_event(
            db,
            action="invite.decline",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="league_invite",
            resource_id=invite.id,
            league_id=league.id,
            request_id=request_id,
            metadata={"invite_id": str(invite.id)},
        )
        await db.commit()
        return LeagueInviteMutationResult(
            invite=invite,
            league=league,
            invitee=invitee,
            actor=inviter,
        )
    except Exception:
        await db.rollback()
        raise


async def list_notifications(
    db: LeagueDbSession,
    *,
    actor_user_id: uuid.UUID,
    status_filter: NotificationStatus | None,
    limit: int,
    offset: int,
) -> NotificationPage:
    filters = [Notification.user_id == actor_user_id]
    if status_filter is not None:
        filters.append(Notification.status == status_filter)
    result = await db.execute(
        select(Notification)
        .where(*filters)
        .order_by(Notification.created_at.desc(), Notification.id.desc())
        .limit(limit + 1)
        .offset(offset)
    )
    rows = list(result.scalars().all())
    return NotificationPage(
        notifications=cast(list[Notification], rows[:limit]),
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
    )


async def mark_notification_read(
    db: LeagueDbSession,
    *,
    notification_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    now: datetime | None = None,
) -> Notification:
    timestamp = now or utc_now()
    result = await db.execute(select(Notification).where(Notification.id == notification_id))
    notification = cast(Notification | None, result.scalars().first())
    if notification is None or notification.user_id != actor_user_id:
        raise NotificationNotFoundError()
    notification.status = NotificationStatus.READ
    notification.read_at = timestamp
    await db.flush()
    await db.commit()
    return notification


async def archive_notification(
    db: LeagueDbSession,
    *,
    notification_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    now: datetime | None = None,
) -> Notification:
    timestamp = now or utc_now()
    result = await db.execute(select(Notification).where(Notification.id == notification_id))
    notification = cast(Notification | None, result.scalars().first())
    if notification is None or notification.user_id != actor_user_id:
        raise NotificationNotFoundError()
    notification.status = NotificationStatus.ARCHIVED
    notification.archived_at = timestamp
    await db.flush()
    await db.commit()
    return notification


async def get_league_detail(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
) -> LeagueDetailResult:
    league = await _load_league(db, league_id=league_id)
    if league is None:
        raise LeagueNotFoundError()
    membership = await _load_active_membership(db, league_id=league.id, user_id=actor_user_id)
    if membership is None and not _is_admin(actor_global_roles):
        raise LeagueNotFoundError()
    selected_set = await _load_allowed_set(db, set_id=league.selected_set_id)
    if selected_set is None:
        raise SelectedSetNotFoundError()
    return await _build_detail_result(
        db,
        league=league,
        selected_set=selected_set,
        actor_user_id=actor_user_id,
    )


async def update_league_settings(
    db: LeagueDbSession,
    *,
    league_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    selected_set_id: uuid.UUID,
    season_start_date: date,
    week_start_day: WeekDay,
    season_end_date: date,
    playoff_start_date: date | None,
    playoff_end_date: date | None,
    playoff_slots: int,
    league_size_limit: int,
    deck_minimum_size: int,
    max_copies_per_card: int | None,
    visibility: LeagueVisibility,
    request_id: str | None = None,
) -> LeagueDetailResult:
    try:
        _validate_settings(
            season_start_date=season_start_date,
            season_end_date=season_end_date,
            playoff_start_date=playoff_start_date,
            playoff_end_date=playoff_end_date,
            playoff_slots=playoff_slots,
            league_size_limit=league_size_limit,
            deck_minimum_size=deck_minimum_size,
            max_copies_per_card=max_copies_per_card,
        )
        league = await _load_league(db, league_id=league_id)
        if league is None:
            raise LeagueNotFoundError()

        actor_membership = await _load_active_membership(
            db,
            league_id=league.id,
            user_id=actor_user_id,
        )
        if actor_membership is None and not actor_is_admin:
            raise LeagueNotFoundError()
        if (
            actor_membership is not None
            and actor_membership.role is not LeagueMembershipRole.COMMISSIONER
            and not actor_is_admin
        ):
            raise LeagueForbiddenError()

        selected_set = await _load_allowed_set(db, set_id=selected_set_id)
        if selected_set is None:
            raise SelectedSetNotFoundError()

        active_memberships = await _load_active_memberships(db, league_id=league.id)
        pending_invites = await _load_pending_invites(db, league_id=league.id)
        if league_size_limit < len(active_memberships) + len(pending_invites):
            raise LeagueCapacityError()

        changed_fields = [
            field_name
            for field_name, old_value, new_value in (
                ("selected_set_id", league.selected_set_id, selected_set_id),
                ("season_start_date", league.season_start_date, season_start_date),
                ("week_start_day", league.week_start_day, week_start_day),
                ("season_end_date", league.season_end_date, season_end_date),
                ("playoff_start_date", league.playoff_start_date, playoff_start_date),
                ("playoff_end_date", league.playoff_end_date, playoff_end_date),
                ("playoff_slots", league.playoff_slots, playoff_slots),
                ("league_size_limit", league.league_size_limit, league_size_limit),
                ("deck_minimum_size", league.deck_minimum_size, deck_minimum_size),
                ("max_copies_per_card", league.max_copies_per_card, max_copies_per_card),
                ("visibility", league.visibility, visibility),
            )
            if old_value != new_value
        ]

        league.selected_set_id = selected_set_id
        league.season_start_date = season_start_date
        league.week_start_day = week_start_day
        league.season_end_date = season_end_date
        league.playoff_start_date = playoff_start_date
        league.playoff_end_date = playoff_end_date
        league.playoff_slots = playoff_slots
        league.league_size_limit = league_size_limit
        league.deck_minimum_size = deck_minimum_size
        league.max_copies_per_card = max_copies_per_card
        league.visibility = visibility
        await db.flush()

        await write_audit_event(
            db,
            action="league.update_settings",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="league",
            resource_id=league.id,
            league_id=league.id,
            request_id=request_id,
            metadata={"changed_fields": changed_fields},
        )
        await db.commit()
        return LeagueDetailResult(
            league=league,
            selected_set=selected_set,
            active_member_count=len(active_memberships),
            pending_invite_count=len(pending_invites),
            current_user_role=actor_membership.role if actor_membership else None,
            user_is_member=actor_membership is not None,
            user_has_pending_invite=await _has_pending_invite(
                db,
                league_id=league.id,
                user_id=actor_user_id,
            ),
        )
    except Exception:
        await db.rollback()
        raise


__all__ = [
    "CreatedLeagueResult",
    "INVITE_TOKEN_HASH_PURPOSE",
    "INVITE_TOKEN_TTL",
    "LeagueCapacityError",
    "LeagueDbSession",
    "LeagueDetailResult",
    "LeagueForbiddenError",
    "LeagueInviteCapacityError",
    "LeagueInviteMutationResult",
    "LeagueInviteNotFoundError",
    "LeagueInviteValidationError",
    "LeagueMemberResult",
    "LeagueMembersPage",
    "LeagueNotFoundError",
    "LeagueSearchPage",
    "LeagueSearchResult",
    "LeagueServiceError",
    "LeagueValidationError",
    "NotificationNotFoundError",
    "NotificationPage",
    "SelectedSetNotFoundError",
    "accept_league_invite",
    "archive_notification",
    "cancel_league_invite",
    "create_league",
    "decline_league_invite",
    "get_league_detail",
    "league_invite_token_hash",
    "list_league_members",
    "list_notifications",
    "mark_notification_read",
    "remove_league_member",
    "resend_league_invite",
    "search_leagues",
    "send_league_invite",
    "update_league_settings",
]
