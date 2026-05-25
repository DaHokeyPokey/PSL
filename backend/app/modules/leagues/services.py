from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date
from typing import Any, Protocol, cast

from sqlalchemy import or_, select

from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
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
    WeekDay,
)
from app.modules.users.models import User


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
    "LeagueCapacityError",
    "LeagueDbSession",
    "LeagueDetailResult",
    "LeagueForbiddenError",
    "LeagueNotFoundError",
    "LeagueSearchPage",
    "LeagueSearchResult",
    "LeagueServiceError",
    "LeagueValidationError",
    "SelectedSetNotFoundError",
    "create_league",
    "get_league_detail",
    "search_leagues",
    "update_league_settings",
]
