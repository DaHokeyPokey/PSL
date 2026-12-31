"""Membership operations extracted from the season service facade."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import cast

from sqlalchemy import func, or_, select

from app.core.config import Settings
from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth.email import build_season_invite_preview
from app.modules.auth.models import GlobalRole
from app.modules.cards.models import ScryfallSet
from app.modules.profile import avatars
from app.modules.seasons.models import (
    Notification,
    NotificationStatus,
    NotificationType,
    Season,
    SeasonInvite,
    SeasonInviteStatus,
    SeasonParticipant,
    SeasonParticipantRole,
    SeasonParticipantStatus,
)
from app.modules.users.models import User, UserStatus

from .shared import (
    INVITE_TOKEN_TTL,
    InvalidSeasonInviteTokenError,
    RemovedSeasonParticipantResult,
    SeasonDbSession,
    SeasonForbiddenError,
    SeasonInviteCandidatePage,
    SeasonInviteCandidateResult,
    SeasonInviteCandidateStatus,
    SeasonInviteCapacityError,
    SeasonInviteLookupResult,
    SeasonInviteMutationResult,
    SeasonInviteNotFoundError,
    SeasonInviteValidationError,
    SeasonMemberAvatarNotFoundError,
    SeasonNotFoundError,
    SeasonParticipantRemovalWindowError,
    SeasonParticipantResult,
    SeasonParticipantsPage,
    SeasonParticipationWindowError,
    SeasonServiceError,
    _build_invite_action_url,
    _count_active_members,
    _invite_live,
    _is_admin,
    _load_active_participant,
    _load_active_participants,
    _load_any_invite_by_raw_token,
    _load_invite,
    _load_invite_by_raw_token,
    _load_live_invites,
    _load_participant,
    _load_pending_invite_for_user,
    _load_pending_invite_results,
    _load_season,
    _load_season_for_update,
    _load_user,
    _new_invite_token,
    _notify_active_commissioners,
    _notify_user,
    _participant_available_actions,
    _participant_removal_window_open,
    _participation_capabilities,
    _require_commissioner_or_admin,
    _require_season_viewer,
    _season_joining_open,
    _season_removal_open,
)


async def list_season_participants(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    actor_permissions: tuple[str, ...] = (),
    limit: int,
    offset: int,
) -> SeasonParticipantsPage:
    timestamp = utc_now()
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SeasonNotFoundError()
    actor_is_admin = _is_admin(actor_global_roles)
    actor_participant = await _load_active_participant(
        db,
        season_id=season.id,
        user_id=actor_user_id,
    )
    if actor_participant is None and not actor_is_admin:
        raise SeasonNotFoundError()
    capabilities = await _participation_capabilities(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_participant=actor_participant,
        actor_is_admin=actor_is_admin,
        actor_permissions=actor_permissions,
        now=timestamp,
    )
    pending_invites = (
        await _load_pending_invite_results(db, season=season, now=timestamp)
        if capabilities.can_invite_users
        else []
    )
    result = await db.execute(
        select(SeasonParticipant, User)
        .join(User, SeasonParticipant.user_id == User.id)
        .where(SeasonParticipant.season_id == season.id)
        .order_by(SeasonParticipant.joined_at.asc(), User.username.asc())
        .limit(limit + 1)
        .offset(offset)
    )
    rows = cast(list[tuple[SeasonParticipant, User]], result.all())
    page_rows = rows[:limit]
    return SeasonParticipantsPage(
        results=[
            SeasonParticipantResult(
                participant=participant_row,
                user=user,
                available_actions=_participant_available_actions(
                    participant=participant_row,
                    actor_is_admin=actor_is_admin,
                    can_remove_participants=capabilities.can_remove_participants,
                ),
            )
            for participant_row, user in page_rows
        ],
        pending_invites=pending_invites,
        capabilities=capabilities,
        limit=limit,
        offset=offset,
        has_more=len(rows) > limit,
    )

async def get_season_member_avatar_file(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_global_roles: tuple[GlobalRole, ...] = (),
    actor_permissions: tuple[str, ...] = (),
    settings: Settings,
) -> tuple[Path, str]:
    try:
        season = await _require_season_viewer(
            db,
            season_id=season_id,
            actor_user_id=actor_user_id,
            actor_global_roles=actor_global_roles,
            actor_permissions=actor_permissions,
        )
    except SeasonNotFoundError as exc:
        raise SeasonMemberAvatarNotFoundError() from exc
    # Any seat in the season, so a player who left still shows in the schedule they played.
    result = await db.execute(
        select(User.avatar_path)
        .join(SeasonParticipant, SeasonParticipant.user_id == User.id)
        .where(SeasonParticipant.season_id == season.id, User.id == user_id)
    )
    avatar_path = cast(str | None, result.scalars().first())
    if avatar_path is None:
        raise SeasonMemberAvatarNotFoundError()
    try:
        return avatars.stored_avatar_file(settings=settings, avatar_path=avatar_path)
    except (FileNotFoundError, ValueError) as exc:
        raise SeasonMemberAvatarNotFoundError() from exc

async def search_season_invite_candidates(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    actor_permissions: tuple[str, ...] = (),
    query: str | None,
    limit: int,
    offset: int,
) -> SeasonInviteCandidatePage:
    timestamp = utc_now()
    season = await _load_season(db, season_id=season_id)
    if season is None:
        raise SeasonNotFoundError()
    actor_participant = await _require_commissioner_or_admin(
        db,
        season_id=season.id,
        actor_user_id=actor_user_id,
        actor_is_admin=actor_is_admin,
    )
    capabilities = await _participation_capabilities(
        db,
        season=season,
        actor_user_id=actor_user_id,
        actor_participant=actor_participant,
        actor_is_admin=actor_is_admin,
        actor_permissions=actor_permissions,
        now=timestamp,
    )
    if not capabilities.can_invite_users:
        raise SeasonForbiddenError()

    fetch_limit = limit + 1
    normalized_query = (query or "").strip().casefold()
    statement = select(User).where(User.status == UserStatus.ACTIVE)
    if normalized_query:
        statement = statement.where(
            or_(
                func.lower(User.username).contains(normalized_query, autoescape=True),
                func.lower(User.display_name).contains(normalized_query, autoescape=True),
            )
        )
    statement = statement.order_by(User.username.asc()).limit(fetch_limit).offset(offset)
    user_result = await db.execute(statement)
    users = cast(list[User], user_result.scalars().all())
    page_users = users[:limit]
    user_ids = [user.id for user in page_users]

    active_participant_user_ids: set[uuid.UUID] = set()
    latest_invites_by_user_id: dict[uuid.UUID, SeasonInvite] = {}
    if user_ids:
        participant_result = await db.execute(
            select(SeasonParticipant).where(
                SeasonParticipant.season_id == season.id,
                SeasonParticipant.user_id.in_(user_ids),
                SeasonParticipant.status == SeasonParticipantStatus.ACTIVE,
            )
        )
        active_participant_user_ids = {
            participant.user_id
            for participant in cast(list[SeasonParticipant], participant_result.scalars().all())
        }

        invite_result = await db.execute(
            select(SeasonInvite)
            .where(
                SeasonInvite.season_id == season.id,
                SeasonInvite.invitee_user_id.in_(user_ids),
            )
            .order_by(SeasonInvite.sent_at.desc())
        )
        for invite_row in cast(list[SeasonInvite], invite_result.scalars().all()):
            latest_invites_by_user_id.setdefault(invite_row.invitee_user_id, invite_row)

    results: list[SeasonInviteCandidateResult] = []
    for user in page_users:
        candidate_invite = latest_invites_by_user_id.get(user.id)
        if user.id in active_participant_user_ids:
            invite_status: SeasonInviteCandidateStatus = "accepted"
            can_invite = False
        elif candidate_invite is not None and _invite_live(
            candidate_invite, season, now=timestamp
        ):
            invite_status = "pending"
            can_invite = False
        elif (
            candidate_invite is not None
            and candidate_invite.status is SeasonInviteStatus.DECLINED
        ):
            invite_status = "declined"
            can_invite = True
        else:
            invite_status = "inviteable"
            can_invite = True
        results.append(
            SeasonInviteCandidateResult(
                user=user,
                invite=candidate_invite,
                invite_status=invite_status,
                can_invite=can_invite,
            )
        )

    return SeasonInviteCandidatePage(
        results=results,
        limit=limit,
        offset=offset,
        has_more=len(users) > limit,
    )

async def remove_season_participant(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    participant_user_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> RemovedSeasonParticipantResult:
    timestamp = now or utc_now()
    try:
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        if not await _season_removal_open(db, season=season, now=timestamp):
            raise SeasonParticipantRemovalWindowError(
                season_started=not _participant_removal_window_open(season, now=timestamp)
            )
        participant = await _load_active_participant(
            db,
            season_id=season.id,
            user_id=participant_user_id,
        )
        if participant is None:
            raise SeasonNotFoundError()
        if participant.role is SeasonParticipantRole.COMMISSIONER and not actor_is_admin:
            raise SeasonForbiddenError()
        participant.status = SeasonParticipantStatus.REMOVED
        participant.removed_at = timestamp
        participant.removed_by_user_id = actor_user_id
        await db.flush()
        await write_audit_event(
            db,
            action="participant.remove",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_participant",
            resource_id=participant.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"participant_user_id": str(participant_user_id)},
        )
        await db.commit()
        return RemovedSeasonParticipantResult(participant=participant)
    except Exception:
        await db.rollback()
        raise

async def send_season_invite(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    invitee_user_id: uuid.UUID,
    invite_base_url: str,
    request_id: str | None = None,
    now: datetime | None = None,
    commit: bool = True,
) -> SeasonInviteMutationResult:
    try:
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        # Read after the lock: the wait for it can outlast the season's joining (#953).
        timestamp = now or utc_now()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        if not await _season_joining_open(db, season=season, now=timestamp):
            raise SeasonParticipationWindowError()
        invitee = await _load_user(db, user_id=invitee_user_id)
        actor = await _load_user(db, user_id=actor_user_id)
        if invitee is None or actor is None:
            raise SeasonInviteValidationError(
                code="invitee_not_found",
                message="Invitee not found.",
                status_code=404,
            )
        if invitee.status is not UserStatus.ACTIVE:
            # Unverified, never-accepted or disabled accounts can't sign in to answer (#597).
            raise SeasonInviteValidationError(
                code="season_invitee_not_active",
                message="This account can't be invited until it's active.",
            )
        if await _load_active_participant(db, season_id=season.id, user_id=invitee.id):
            raise SeasonInviteValidationError(
                code="already_participating",
                message="User is already a season participant.",
                status_code=409,
            )
        existing_invite = await _load_pending_invite_for_user(
            db,
            season_id=season.id,
            user_id=invitee.id,
        )
        if existing_invite is not None:
            if _invite_live(existing_invite, season, now=timestamp):
                raise SeasonInviteValidationError(
                    code="invite_already_pending",
                    message="A pending invite already exists.",
                    status_code=409,
                )
            # The one-pending-invite-per-player index would reject the new row otherwise.
            existing_invite.status = SeasonInviteStatus.EXPIRED
            await db.flush()
        active_participants = await _load_active_participants(db, season_id=season.id)
        pending_invites = await _load_live_invites(db, season=season, now=timestamp)
        if (
            _count_active_members(season, active_participants) + len(pending_invites)
            >= season.participant_limit
        ):
            raise SeasonInviteCapacityError()

        raw_token, token_hash = _new_invite_token()
        invite = SeasonInvite(
            id=uuid.uuid4(),
            season_id=season.id,
            invitee_user_id=invitee.id,
            invited_by_user_id=actor_user_id,
            token_hash=token_hash,
            status=SeasonInviteStatus.PENDING,
            expires_at=timestamp + INVITE_TOKEN_TTL,
            sent_at=timestamp,
        )
        db.add(invite)
        await db.flush()
        await _notify_user(
            db,
            user_id=invitee.id,
            season_id=season.id,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.SEASON_INVITE,
            title=f"Season invite: {season.name}",
            body=f"You were invited to {season.name}.",
            resource_type="season_invite",
            resource_id=invite.id,
            metadata={
                "invited_by_display_name": actor.display_name,
                "invited_by_username": actor.username,
                "season_name": season.name,
            },
        )
        await write_audit_event(
            db,
            action="invite.send",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invitee_user_id": str(invitee.id)},
        )
        if commit:
            await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=actor,
            raw_invite_token=raw_token,
            email_preview=build_season_invite_preview(
                recipient_email=invitee.email,
                action_url=_build_invite_action_url(
                    invite_base_url=invite_base_url,
                    raw_invite_token=raw_token,
                ),
                expires_at=invite.expires_at,
                season_name=season.name,
                invited_by_username=actor.username,
                recipient_timezone=invitee.timezone,
            ),
        )
    except Exception:
        await db.rollback()
        raise

async def cancel_season_invite(
    db: SeasonDbSession,
    *,
    season_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    actor_is_admin: bool,
    invite_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonInviteMutationResult:
    try:
        season = await _load_season_for_update(db, season_id=season_id)
        if season is None:
            raise SeasonNotFoundError()
        await _require_commissioner_or_admin(
            db,
            season_id=season.id,
            actor_user_id=actor_user_id,
            actor_is_admin=actor_is_admin,
        )
        invite = await _load_invite(db, invite_id=invite_id)
        if invite is None or invite.season_id != season.id:
            raise SeasonInviteNotFoundError()
        # Read after the lock: the wait for it can outlast the invite's 7 days or its season's
        # joining (#953).
        timestamp = now or utc_now()
        if invite.status is SeasonInviteStatus.PENDING and not _invite_live(
            invite, season, now=timestamp
        ):
            # Its 7 days or its season's joining are over: kept as expired history, the
            # refusal's only write (#953).
            invite.status = SeasonInviteStatus.EXPIRED
            await db.commit()
        if invite.status is not SeasonInviteStatus.PENDING:
            raise SeasonInviteValidationError(
                code="invite_not_pending",
                message="Only pending invites can be canceled.",
                status_code=409,
            )
        invitee = await _load_user(db, user_id=invite.invitee_user_id)
        actor = await _load_user(db, user_id=actor_user_id)
        if invitee is None or actor is None:
            raise SeasonInviteNotFoundError()

        invite.status = SeasonInviteStatus.CANCELED
        invite.canceled_at = timestamp
        invite.canceled_by_user_id = actor_user_id
        await write_audit_event(
            db,
            action="invite.cancel",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invitee_user_id": str(invitee.id)},
        )
        await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=actor,
        )
    except Exception:
        await db.rollback()
        raise

async def lookup_season_invite(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    raw_invite_token: str,
    now: datetime | None = None,
) -> SeasonInviteLookupResult | None:
    """The invite behind an email link, for its invitee (#751, #754). Writes nothing.

    None: the invite is another account's, which learns nothing else about it.
    """
    timestamp = now or utc_now()
    invite = await _load_any_invite_by_raw_token(db, raw_invite_token=raw_invite_token)
    if invite is None:
        raise InvalidSeasonInviteTokenError()
    if invite.invitee_user_id != actor_user_id:
        return None
    season = await _load_season(db, season_id=invite.season_id)
    inviter = await _load_user(db, user_id=invite.invited_by_user_id)
    if season is None or inviter is None:
        raise InvalidSeasonInviteTokenError()
    canceler = (
        await _load_user(db, user_id=invite.canceled_by_user_id)
        if invite.status is SeasonInviteStatus.CANCELED and invite.canceled_by_user_id is not None
        else None
    )
    set_code_result = await db.execute(
        select(ScryfallSet.code).where(ScryfallSet.id == season.selected_set_id)
    )
    active_player_count = _count_active_members(
        season, await _load_active_participants(db, season_id=season.id)
    )
    expired = invite.status is SeasonInviteStatus.PENDING and invite.expires_at <= timestamp
    return SeasonInviteLookupResult(
        invite=invite,
        status=SeasonInviteStatus.EXPIRED if expired else invite.status,
        season=season,
        inviter=inviter,
        canceler=canceler,
        set_code=cast(str | None, set_code_result.scalars().first()),
        active_player_count=active_player_count,
        joining_open=await _season_joining_open(db, season=season, now=timestamp),
        # As accept counts it.
        is_full=active_player_count >= season.participant_limit,
    )

async def accept_season_invite(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    raw_invite_token: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonInviteMutationResult:
    try:
        invite = await _load_invite_by_raw_token(db, raw_invite_token=raw_invite_token)
        if invite is None or invite.invitee_user_id != actor_user_id:
            raise InvalidSeasonInviteTokenError()
        season, timestamp = await _lock_season_for_invite_answer(
            db, invite=invite, now=now, joining_closed=SeasonParticipationWindowError
        )
        if not await _season_joining_open(db, season=season, now=timestamp):
            raise SeasonParticipationWindowError()
        active_participants = await _load_active_participants(db, season_id=season.id)
        if _count_active_members(season, active_participants) >= season.participant_limit:
            await write_audit_event(
                db,
                action="invite.accept",
                outcome=AuditOutcome.DENIED,
                actor_user_id=actor_user_id,
                resource_type="season_invite",
                resource_id=invite.id,
                season_id=season.id,
                request_id=request_id,
                metadata={"invite_id": str(invite.id), "reason": "capacity_full"},
            )
            await _tell_commissioners_season_full(
                db,
                season=season,
                invite=invite,
                actor_user_id=actor_user_id,
                active_participants=active_participants,
            )
            await db.commit()
            raise SeasonInviteCapacityError()

        invitee = await _load_user(db, user_id=actor_user_id)
        inviter = await _load_user(db, user_id=invite.invited_by_user_id)
        if invitee is None or inviter is None:
            raise InvalidSeasonInviteTokenError()
        participant = await _load_participant(
            db,
            season_id=season.id,
            user_id=actor_user_id,
        )
        if participant is None:
            participant = SeasonParticipant(
                id=uuid.uuid4(),
                season_id=season.id,
                user_id=actor_user_id,
                role=SeasonParticipantRole.MEMBER,
                status=SeasonParticipantStatus.ACTIVE,
                joined_via="invite_acceptance",
            )
            db.add(participant)
        else:
            participant.status = SeasonParticipantStatus.ACTIVE
            participant.role = SeasonParticipantRole.MEMBER
            participant.joined_via = "invite_acceptance"
            participant.removed_at = None
            participant.removed_by_user_id = None
        invite.status = SeasonInviteStatus.ACCEPTED
        invite.accepted_at = timestamp
        await db.flush()
        await _mark_invite_notification_read(db, invite=invite, timestamp=timestamp)
        await write_audit_event(
            db,
            action="invite.accept",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invite_id": str(invite.id)},
        )
        await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=inviter,
        )
    except SeasonInviteCapacityError:
        raise
    except Exception:
        await db.rollback()
        raise

async def accept_current_user_season_invite(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    invite_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonInviteMutationResult:
    try:
        invite = await _load_invite(db, invite_id=invite_id)
        if (
            invite is None
            or invite.invitee_user_id != actor_user_id
            or invite.status is not SeasonInviteStatus.PENDING
        ):
            raise InvalidSeasonInviteTokenError()
        season, timestamp = await _lock_season_for_invite_answer(
            db, invite=invite, now=now, joining_closed=SeasonParticipationWindowError
        )
        if not await _season_joining_open(db, season=season, now=timestamp):
            raise SeasonParticipationWindowError()
        active_participants = await _load_active_participants(db, season_id=season.id)
        if _count_active_members(season, active_participants) >= season.participant_limit:
            await write_audit_event(
                db,
                action="invite.accept",
                outcome=AuditOutcome.DENIED,
                actor_user_id=actor_user_id,
                resource_type="season_invite",
                resource_id=invite.id,
                season_id=season.id,
                request_id=request_id,
                metadata={"invite_id": str(invite.id), "reason": "capacity_full"},
            )
            await _tell_commissioners_season_full(
                db,
                season=season,
                invite=invite,
                actor_user_id=actor_user_id,
                active_participants=active_participants,
            )
            await db.commit()
            raise SeasonInviteCapacityError()

        invitee = await _load_user(db, user_id=actor_user_id)
        inviter = await _load_user(db, user_id=invite.invited_by_user_id)
        if invitee is None or inviter is None:
            raise InvalidSeasonInviteTokenError()
        participant = await _load_participant(
            db,
            season_id=season.id,
            user_id=actor_user_id,
        )
        if participant is None:
            participant = SeasonParticipant(
                id=uuid.uuid4(),
                season_id=season.id,
                user_id=actor_user_id,
                role=SeasonParticipantRole.MEMBER,
                status=SeasonParticipantStatus.ACTIVE,
                joined_via="invite_acceptance",
            )
            db.add(participant)
        else:
            participant.status = SeasonParticipantStatus.ACTIVE
            participant.role = SeasonParticipantRole.MEMBER
            participant.joined_via = "invite_acceptance"
            participant.removed_at = None
            participant.removed_by_user_id = None
        invite.status = SeasonInviteStatus.ACCEPTED
        invite.accepted_at = timestamp
        await db.flush()
        await write_audit_event(
            db,
            action="invite.accept",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invite_id": str(invite.id)},
        )
        await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=inviter,
        )
    except SeasonInviteCapacityError:
        raise
    except Exception:
        await db.rollback()
        raise

async def _lock_season_for_invite_answer(
    db: SeasonDbSession,
    *,
    invite: SeasonInvite,
    now: datetime | None,
    joining_closed: Callable[[], SeasonServiceError] = InvalidSeasonInviteTokenError,
) -> tuple[Season, datetime]:
    """Locks the invite's season and returns it with the time the answer goes by."""
    # Take publication's lock before any write, so the two can't deadlock.
    season = await _load_season_for_update(db, season_id=invite.season_id)
    if season is None:
        raise InvalidSeasonInviteTokenError()
    # Selecting the column skips the session's copy, which may predate the lock.
    status_result = await db.execute(
        select(SeasonInvite.status).where(SeasonInvite.id == invite.id)
    )
    if status_result.scalars().first() is not SeasonInviteStatus.PENDING:
        raise InvalidSeasonInviteTokenError()
    # The wait for the lock can outlast the invite's 7 days or its season's joining.
    timestamp = now or utc_now()
    if not _invite_live(invite, season, now=timestamp):
        # Kept as expired history (#953): the refusal's only write, and no one is told.
        invite.status = SeasonInviteStatus.EXPIRED
        await db.commit()
        if invite.expires_at > timestamp:
            raise joining_closed()
        raise InvalidSeasonInviteTokenError()
    return season, timestamp

async def _tell_commissioners_season_full(
    db: SeasonDbSession,
    *,
    season: Season,
    invite: SeasonInvite,
    actor_user_id: uuid.UUID,
    active_participants: list[SeasonParticipant],
) -> None:
    # An accept the full season refused (#754); committed with the refusal's audit event. Once per
    # commissioner per invite, whatever its read state (#843): a retry, or Profile's Accept after the
    # email's, finds the first notice. The caller holds the season lock, so a racing attempt reads
    # this one's notices after it commits.
    told_result = await db.execute(
        select(Notification.user_id).where(
            Notification.type == NotificationType.INVITE_CAPACITY_FAILED,
            Notification.resource_id == invite.id,
        )
    )
    told = set(told_result.scalars().all())
    for participant in active_participants:
        if participant.role is not SeasonParticipantRole.COMMISSIONER or participant.user_id in told:
            continue
        await _notify_user(
            db,
            user_id=participant.user_id,
            season_id=season.id,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.INVITE_CAPACITY_FAILED,
            title=f"Season full: {season.name}",
            body="An invitee tried to accept a season invite, but the season is full.",
            resource_type="season_invite",
            resource_id=invite.id,
            metadata={"invite_id": str(invite.id)},
        )

async def _mark_invite_notification_read(
    db: SeasonDbSession,
    *,
    invite: SeasonInvite,
    timestamp: datetime,
) -> None:
    # Answered from the email link, the invite's own notification is done too (#754).
    result = await db.execute(
        select(Notification).where(
            Notification.user_id == invite.invitee_user_id,
            Notification.type == NotificationType.SEASON_INVITE,
            Notification.resource_id == invite.id,
            Notification.status == NotificationStatus.UNREAD,
        )
    )
    for notification in cast(list[Notification], result.scalars().all()):
        notification.status = NotificationStatus.READ
        notification.read_at = timestamp

async def decline_season_invite(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    raw_invite_token: str,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonInviteMutationResult:
    try:
        invite = await _load_invite_by_raw_token(db, raw_invite_token=raw_invite_token)
        if invite is None or invite.invitee_user_id != actor_user_id:
            raise InvalidSeasonInviteTokenError()
        season, timestamp = await _lock_season_for_invite_answer(db, invite=invite, now=now)
        invitee = await _load_user(db, user_id=actor_user_id)
        inviter = await _load_user(db, user_id=invite.invited_by_user_id)
        if invitee is None or inviter is None:
            raise InvalidSeasonInviteTokenError()
        invite.status = SeasonInviteStatus.DECLINED
        invite.declined_at = timestamp
        await db.flush()
        await _notify_active_commissioners(
            db,
            season=season,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.INVITE_DECLINED,
            title=f"Invite declined: {season.name}",
            body="An invitee declined a season invite.",
            resource_type="season_invite",
            resource_id=invite.id,
            # The key of sending and cancelling invites (#902).
            permission_key="season_invites.write",
            metadata={"invite_id": str(invite.id)},
        )
        await _mark_invite_notification_read(db, invite=invite, timestamp=timestamp)
        await write_audit_event(
            db,
            action="invite.decline",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invite_id": str(invite.id)},
        )
        await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=inviter,
        )
    except Exception:
        await db.rollback()
        raise

async def decline_current_user_season_invite(
    db: SeasonDbSession,
    *,
    actor_user_id: uuid.UUID,
    invite_id: uuid.UUID,
    request_id: str | None = None,
    now: datetime | None = None,
) -> SeasonInviteMutationResult:
    try:
        invite = await _load_invite(db, invite_id=invite_id)
        if (
            invite is None
            or invite.invitee_user_id != actor_user_id
            or invite.status is not SeasonInviteStatus.PENDING
        ):
            raise InvalidSeasonInviteTokenError()
        season, timestamp = await _lock_season_for_invite_answer(db, invite=invite, now=now)
        invitee = await _load_user(db, user_id=actor_user_id)
        inviter = await _load_user(db, user_id=invite.invited_by_user_id)
        if invitee is None or inviter is None:
            raise InvalidSeasonInviteTokenError()
        invite.status = SeasonInviteStatus.DECLINED
        invite.declined_at = timestamp
        await db.flush()
        await _notify_active_commissioners(
            db,
            season=season,
            actor_user_id=actor_user_id,
            notification_type=NotificationType.INVITE_DECLINED,
            title=f"Invite declined: {season.name}",
            body="An invitee declined a season invite.",
            resource_type="season_invite",
            resource_id=invite.id,
            # The key of sending and cancelling invites (#902).
            permission_key="season_invites.write",
            metadata={"invite_id": str(invite.id)},
        )
        await write_audit_event(
            db,
            action="invite.decline",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_user_id,
            resource_type="season_invite",
            resource_id=invite.id,
            season_id=season.id,
            request_id=request_id,
            metadata={"invite_id": str(invite.id)},
        )
        await db.commit()
        return SeasonInviteMutationResult(
            invite=invite,
            season=season,
            invitee=invitee,
            actor=inviter,
        )
    except Exception:
        await db.rollback()
        raise

__all__ = [
    "accept_current_user_season_invite",
    "accept_season_invite",
    "cancel_season_invite",
    "decline_current_user_season_invite",
    "decline_season_invite",
    "get_season_member_avatar_file",
    "list_season_participants",
    "lookup_season_invite",
    "remove_season_participant",
    "search_season_invite_candidates",
    "send_season_invite",
]
