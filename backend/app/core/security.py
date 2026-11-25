from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from datetime import datetime

from app.core.clock import clock_offset, real_utc_now

TOKEN_BYTES = 32
REQUEST_ID_MAX_LENGTH = 120
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")
_CORRELATION_HASH_KEY = secrets.token_bytes(32)


def utc_now() -> datetime:
    return real_utc_now() + clock_offset.get()


def generate_urlsafe_token(*, nbytes: int = TOKEN_BYTES) -> str:
    return secrets.token_urlsafe(nbytes)


def hash_secret(raw_secret: str, *, purpose: str) -> str:
    digest = hashlib.sha256(f"{purpose}:{raw_secret}".encode()).hexdigest()
    return f"sha256:{digest}"


def generate_request_id() -> str:
    return f"req-{secrets.token_hex(16)}"


def normalize_request_id(value: str | None) -> str | None:
    if value is None:
        return None

    normalized = value.strip()
    if _REQUEST_ID_RE.fullmatch(normalized):
        return normalized

    return generate_request_id()


def hash_correlation_value(value: str | None, *, purpose: str) -> str | None:
    if value is None:
        return None

    normalized = value.strip()
    if not normalized:
        return None

    # Callers that do not require cross-process stability use a process-local
    # HMAC key instead of a deterministic unkeyed digest. Persisted audit values
    # use a configured dedicated key.
    digest = hmac.new(
        _CORRELATION_HASH_KEY,
        f"{purpose}:{normalized}".encode(),
        hashlib.sha256,
    ).hexdigest()
    return f"hmac-sha256:{digest}"


def hash_shared_correlation_value(
    value: str | None,
    *,
    purpose: str,
    key: str,
) -> str | None:
    if value is None:
        return None

    normalized = value.strip()
    if not normalized:
        return None

    digest = hmac.new(
        key.encode("utf-8"),
        f"{purpose}:{normalized}".encode(),
        hashlib.sha256,
    ).hexdigest()
    return f"hmac-sha256:{digest}"


def secrets_match(raw_secret: str, stored_hash: str, *, purpose: str) -> bool:
    return hmac.compare_digest(hash_secret(raw_secret, purpose=purpose), stored_hash)
