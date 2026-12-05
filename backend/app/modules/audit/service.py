from __future__ import annotations

import uuid
from collections.abc import Mapping
from typing import Any, Protocol, cast

from app.core.config import Settings, get_settings
from app.core.security import hash_shared_correlation_value, normalize_request_id
from app.modules.audit.models import AuditLog, AuditOutcome

ALLOWED_AUDIT_PREFIXES = frozenset(
    {
        "admin",
        "auth",
        "card_pool",
        "deck",
        "dispute",
        "invite",
        "join_request",
        "match",
        "membership",
        "notification",
        "participant",
        "profile",
        "profile_deck",
        "role",
        "sandbox",
        "schedule",
        "scryfall",
        "season",
        "season_deck",
        "user",
    }
)

SENSITIVE_METADATA_KEY_PARTS = (
    "authorization",
    "cookie",
    "password",
    "secret",
    "session",
    "token",
    "hash",
)

REDACTED = "[REDACTED]"


class AuditEventNameError(ValueError):
    pass


class AuditWriteError(RuntimeError):
    pass


class AuditDbSession(Protocol):
    def add(self, value: object) -> None:
        pass

    async def flush(self) -> None:
        pass


def validate_audit_action(action: str) -> None:
    prefix, separator, event_name = action.partition(".")
    if not separator or not prefix or not event_name or prefix not in ALLOWED_AUDIT_PREFIXES:
        raise AuditEventNameError(f"Invalid audit action name: {action!r}")


def _is_sensitive_metadata_key(key: str) -> bool:
    normalized = key.casefold()
    return any(part in normalized for part in SENSITIVE_METADATA_KEY_PARTS)


def redact_metadata(value: object) -> object:
    if isinstance(value, Mapping):
        redacted: dict[str, object] = {}
        for raw_key, raw_value in value.items():
            key = str(raw_key)
            redacted[key] = (
                REDACTED if _is_sensitive_metadata_key(key) else redact_metadata(raw_value)
            )
        return redacted

    if isinstance(value, list | tuple):
        return [redact_metadata(item) for item in value]

    if isinstance(value, str | int | float | bool) or value is None:
        return value

    return str(value)


def redact_metadata_mapping(metadata: Mapping[str, Any]) -> dict[str, object]:
    return cast(dict[str, object], redact_metadata(metadata))


async def write_audit_event(
    db: AuditDbSession,
    *,
    action: str,
    outcome: AuditOutcome,
    actor_user_id: uuid.UUID | None = None,
    resource_type: str | None = None,
    resource_id: uuid.UUID | None = None,
    season_id: uuid.UUID | None = None,
    request_id: str | None = None,
    ip_address: str | None = None,
    user_agent: str | None = None,
    metadata: Mapping[str, Any] | None = None,
    fail_closed: bool = True,
    settings: Settings | None = None,
) -> AuditLog | None:
    validate_audit_action(action)
    audit_settings = settings if settings is not None else get_settings()
    audit_correlation_key = audit_settings.resolved_audit_correlation_key
    audit_log = AuditLog(
        id=uuid.uuid4(),
        actor_user_id=actor_user_id,
        action=action,
        outcome=outcome,
        resource_type=resource_type,
        resource_id=resource_id,
        season_id=season_id,
        request_id=normalize_request_id(request_id),
        ip_hash=hash_shared_correlation_value(
            ip_address,
            purpose="audit-ip",
            key=audit_correlation_key,
        ),
        user_agent_hash=hash_shared_correlation_value(
            user_agent,
            purpose="audit-user-agent",
            key=audit_correlation_key,
        ),
        metadata_json=redact_metadata_mapping(metadata or {}),
    )
    try:
        db.add(audit_log)
        await db.flush()
    except Exception as exc:
        if fail_closed:
            raise AuditWriteError("Audit event could not be written.") from exc
        return None
    return audit_log
