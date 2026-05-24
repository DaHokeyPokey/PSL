from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import UTC, datetime


TOKEN_BYTES = 32


def utc_now() -> datetime:
    return datetime.now(UTC)


def generate_urlsafe_token(*, nbytes: int = TOKEN_BYTES) -> str:
    return secrets.token_urlsafe(nbytes)


def hash_secret(raw_secret: str, *, purpose: str) -> str:
    digest = hashlib.sha256(f"{purpose}:{raw_secret}".encode("utf-8")).hexdigest()
    return f"sha256:{digest}"


def hash_correlation_value(value: str | None, *, purpose: str) -> str | None:
    if value is None:
        return None

    normalized = value.strip()
    if not normalized:
        return None

    return hash_secret(normalized, purpose=purpose)


def secrets_match(raw_secret: str, stored_hash: str, *, purpose: str) -> bool:
    return hmac.compare_digest(hash_secret(raw_secret, purpose=purpose), stored_hash)

