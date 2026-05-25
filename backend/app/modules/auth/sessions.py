from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Protocol, cast

from sqlalchemy import select

from app.core.security import (
    generate_urlsafe_token,
    hash_correlation_value,
    hash_secret,
    secrets_match,
    utc_now,
)
from app.modules.auth.models import UserSession

SESSION_HASH_PURPOSE = "user-session-token"
SESSION_TTL = timedelta(days=14)


@dataclass(frozen=True)
class CreatedUserSession:
    raw_session_token: str = field(repr=False)
    session: UserSession


class SessionDbSession(Protocol):
    def add(self, value: object) -> None:
        pass

    async def execute(self, statement: Any) -> Any:
        pass

    async def flush(self) -> None:
        pass


def session_token_hash(raw_session_token: str) -> str:
    return hash_secret(raw_session_token, purpose=SESSION_HASH_PURPOSE)


def build_user_session(
    *,
    user_id: uuid.UUID,
    ip_address: str | None = None,
    user_agent: str | None = None,
    now: datetime | None = None,
) -> CreatedUserSession:
    created_at = now or utc_now()
    raw_session_token = generate_urlsafe_token()
    session = UserSession(
        id=uuid.uuid4(),
        user_id=user_id,
        session_token_hash=session_token_hash(raw_session_token),
        created_by_ip_hash=hash_correlation_value(ip_address, purpose="session-ip"),
        user_agent_hash=hash_correlation_value(user_agent, purpose="session-user-agent"),
        expires_at=created_at + SESSION_TTL,
    )
    return CreatedUserSession(raw_session_token=raw_session_token, session=session)


async def create_user_session(
    db: SessionDbSession,
    *,
    user_id: uuid.UUID,
    ip_address: str | None = None,
    user_agent: str | None = None,
    now: datetime | None = None,
) -> CreatedUserSession:
    created = build_user_session(
        user_id=user_id,
        ip_address=ip_address,
        user_agent=user_agent,
        now=now,
    )
    db.add(created.session)
    await db.flush()
    return created


def is_user_session_active(session: UserSession, *, now: datetime | None = None) -> bool:
    timestamp = now or utc_now()
    return session.revoked_at is None and session.expires_at > timestamp


async def find_active_user_session(
    db: SessionDbSession,
    *,
    raw_session_token: str,
    now: datetime | None = None,
) -> UserSession | None:
    token_hash = session_token_hash(raw_session_token)
    result = await db.execute(
        select(UserSession).where(
            UserSession.session_token_hash == token_hash,
            UserSession.revoked_at.is_(None),
        )
    )
    session = cast(UserSession | None, result.scalars().first())
    if session is None or not is_user_session_active(session, now=now):
        return None
    if not secrets_match(
        raw_session_token,
        session.session_token_hash,
        purpose=SESSION_HASH_PURPOSE,
    ):
        return None
    return session


async def revoke_user_session(
    db: SessionDbSession,
    session: UserSession,
    *,
    now: datetime | None = None,
) -> None:
    session.revoked_at = now or utc_now()
    await db.flush()


async def revoke_all_user_sessions(
    db: SessionDbSession,
    *,
    user_id: uuid.UUID,
    now: datetime | None = None,
) -> int:
    timestamp = now or utc_now()
    result = await db.execute(
        select(UserSession).where(
            UserSession.user_id == user_id,
            UserSession.revoked_at.is_(None),
        )
    )
    sessions = result.scalars().all()
    for session in sessions:
        session.revoked_at = timestamp
    await db.flush()
    return len(sessions)
