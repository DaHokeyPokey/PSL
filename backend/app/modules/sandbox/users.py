from __future__ import annotations

import uuid
from typing import cast

from sqlalchemy import select, update

from app.core.security import utc_now
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import write_audit_event
from app.modules.auth import rbac
from app.modules.auth.models import Role, UserRole, UserSession
from app.modules.auth.services import AuthenticatedSessionContext, AuthRequestContext
from app.modules.auth.sessions import CreatedUserSession, create_user_session
from app.modules.sandbox.schemas import SandboxUserSummary
from app.modules.seasons.shared import SeasonDbSession
from app.modules.users.models import User, UserStatus

SANDBOX_USER_LIMIT = 200


class SandboxUserNotFoundError(Exception):
    pass


class SandboxSessionClaimLostError(Exception):
    """The caller's session was revoked or expired after auth loaded it."""


# The users the status lists are exactly the users switch-user accepts.
SWITCHABLE_USER = (User.status == UserStatus.ACTIVE, User.email_verified_at.is_not(None))


async def list_sandbox_users(db: SeasonDbSession) -> list[SandboxUserSummary]:
    result = await db.execute(
        select(User)
        .where(*SWITCHABLE_USER)
        .order_by(User.username.asc(), User.id.asc())
        .limit(SANDBOX_USER_LIMIT)
    )
    users = cast(list[User], result.scalars().all())
    if not users:
        return []
    roles_result = await db.execute(
        select(UserRole.user_id, Role.slug)
        .join(Role, Role.id == UserRole.role_id)
        .where(
            UserRole.user_id.in_([user.id for user in users]),
            UserRole.revoked_at.is_(None),
            Role.deleted_at.is_(None),
        )
    )
    role_slugs: dict[uuid.UUID, set[str]] = {}
    for user_id, slug in roles_result.all():
        role_slugs.setdefault(user_id, set()).add(slug)
    return [
        SandboxUserSummary(
            id=user.id,
            username=user.username,
            display_name=user.display_name,
            role_slugs=sorted(role_slugs.get(user.id, ())),
        )
        for user in users
    ]


async def switch_user(
    db: SeasonDbSession,
    *,
    caller: AuthenticatedSessionContext,
    target_user_id: uuid.UUID,
    request_context: AuthRequestContext,
) -> CreatedUserSession:
    previous_session = caller.session
    if previous_session is None:
        # Fail closed: a switch must always revoke the session it was made from.
        raise RuntimeError("Switch user needs the caller's session.")
    result = await db.execute(select(User).where(User.id == target_user_id, *SWITCHABLE_USER))
    target = cast(User | None, result.scalars().first())
    if target is None:
        # No identity, session or audit writes yet, so the caller's session stays as it was.
        raise SandboxUserNotFoundError()

    try:
        # Claim the source session in the database, not on the object auth loaded: of two
        # overlapping switches from one session, only one can revoke it and go on.
        now = utc_now()
        claim = await db.execute(
            update(UserSession)
            .where(
                UserSession.id == previous_session.id,
                UserSession.revoked_at.is_(None),
                UserSession.expires_at > now,
            )
            .values(revoked_at=now)
        )
        if claim.rowcount != 1:
            raise SandboxSessionClaimLostError()
        await rbac.ensure_member_role_for_verified_user(
            db, user=target, reason="login_repair", audit=True
        )
        created = await create_user_session(
            db,
            user_id=target.id,
            ip_address=request_context.ip_address,
            user_agent=request_context.user_agent,
        )
        await write_audit_event(
            db,
            action="auth.sandbox_switch_user",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=caller.user.id,
            resource_type="user",
            resource_id=target.id,
            request_id=request_context.request_id,
            ip_address=request_context.ip_address,
            user_agent=request_context.user_agent,
        )
        await db.commit()
    except Exception:
        await db.rollback()
        raise
    return created
