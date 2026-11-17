from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Protocol, cast

from sqlalchemy import select

from app.core.security import generate_urlsafe_token, hash_secret, secrets_match, utc_now
from app.modules.auth.models import AccountActionToken, AccountActionTokenType

TOKEN_HASH_PURPOSE = "account-action-token"
EMAIL_VERIFICATION_TOKEN_TTL = timedelta(hours=1)
PASSWORD_RESET_TOKEN_TTL = timedelta(minutes=15)
ACCOUNT_INVITE_TOKEN_TTL = timedelta(days=7)

ACCOUNT_ACTION_TOKEN_TTLS = {
    AccountActionTokenType.EMAIL_VERIFICATION: EMAIL_VERIFICATION_TOKEN_TTL,
    AccountActionTokenType.PASSWORD_RESET: PASSWORD_RESET_TOKEN_TTL,
}


@dataclass(frozen=True)
class CreatedAccountActionToken:
    raw_token: str = field(repr=False)
    token: AccountActionToken


class TokenDbSession(Protocol):
    def add(self, value: object) -> None:
        pass

    async def execute(self, statement: Any) -> Any:
        pass

    async def flush(self) -> None:
        pass


def account_action_token_hash(raw_token: str) -> str:
    return hash_secret(raw_token, purpose=TOKEN_HASH_PURPOSE)


def build_account_action_token(
    *,
    user_id: uuid.UUID,
    token_type: AccountActionTokenType,
    sent_to_email: str,
    now: datetime | None = None,
    ttl: timedelta | None = None,
) -> CreatedAccountActionToken:
    created_at = now or utc_now()
    raw_token = generate_urlsafe_token()
    token = AccountActionToken(
        id=uuid.uuid4(),
        user_id=user_id,
        token_type=token_type,
        token_hash=account_action_token_hash(raw_token),
        sent_to_email=sent_to_email,
        expires_at=created_at + (ttl or ACCOUNT_ACTION_TOKEN_TTLS[token_type]),
    )
    return CreatedAccountActionToken(raw_token=raw_token, token=token)


async def create_account_action_token(
    db: TokenDbSession,
    *,
    user_id: uuid.UUID,
    token_type: AccountActionTokenType,
    sent_to_email: str,
    now: datetime | None = None,
    ttl: timedelta | None = None,
) -> CreatedAccountActionToken:
    created = build_account_action_token(
        user_id=user_id,
        token_type=token_type,
        sent_to_email=sent_to_email,
        now=now,
        ttl=ttl,
    )
    timestamp = now or utc_now()

    existing_result = await db.execute(
        select(AccountActionToken).where(
            AccountActionToken.user_id == user_id,
            AccountActionToken.token_type == token_type,
            AccountActionToken.used_at.is_(None),
            AccountActionToken.revoked_at.is_(None),
        )
        # Lock the old tokens before the insert touches the account row; invite deletion
        # locks tokens before the account too, so the two cannot deadlock.
        .with_for_update()
    )
    existing_tokens = existing_result.scalars().all()

    # Insert first: replaced_by_token_id is a foreign key, and the flush would otherwise update before inserting.
    db.add(created.token)
    await db.flush()
    for existing_token in existing_tokens:
        existing_token.revoked_at = timestamp
        existing_token.replaced_by_token_id = created.token.id
    await db.flush()
    return created


def is_account_action_token_active(
    token: AccountActionToken,
    *,
    now: datetime | None = None,
) -> bool:
    timestamp = now or utc_now()
    return (
        token.used_at is None
        and token.revoked_at is None
        and token.expires_at > timestamp
    )


async def find_active_account_action_token(
    db: TokenDbSession,
    *,
    raw_token: str,
    token_type: AccountActionTokenType,
    now: datetime | None = None,
) -> AccountActionToken | None:
    token_hash = account_action_token_hash(raw_token)
    result = await db.execute(
        select(AccountActionToken)
        .where(
            AccountActionToken.token_hash == token_hash,
            AccountActionToken.token_type == token_type,
            AccountActionToken.used_at.is_(None),
            AccountActionToken.revoked_at.is_(None),
        )
        .with_for_update()
    )
    token = cast(AccountActionToken | None, result.scalars().first())
    if token is None or not is_account_action_token_active(token, now=now):
        return None
    if not secrets_match(raw_token, token.token_hash, purpose=TOKEN_HASH_PURPOSE):
        return None
    return token


async def mark_account_action_token_used(
    db: TokenDbSession,
    token: AccountActionToken,
    *,
    now: datetime | None = None,
) -> None:
    token.used_at = now or utc_now()
    await db.flush()

