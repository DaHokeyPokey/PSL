from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import hash_correlation_value, hash_secret, secrets_match
from app.modules.audit.models import AuditOutcome
from app.modules.audit.service import (
    REDACTED,
    AuditEventNameError,
    AuditWriteError,
    redact_metadata,
    write_audit_event,
)
from app.modules.auth import rbac as auth_rbac
from app.modules.auth import services as auth_services
from app.modules.auth.email import (
    LocalEmailPreviewSender,
    build_email_verification_preview,
    build_password_reset_preview,
    build_season_invite_preview,
)
from app.modules.auth.models import AccountActionToken, AccountActionTokenType, UserSession
from app.modules.auth.passwords import (
    MISSING_USER_PASSWORD_HASH,
    PasswordValidationError,
    check_password_strength,
    hash_password,
    validate_password,
    verify_password,
)
from app.modules.auth.sessions import (
    SESSION_HASH_PURPOSE,
    SESSION_TTL,
    build_user_session,
    create_user_session,
    is_user_session_active,
)
from app.modules.auth.tokens import (
    EMAIL_VERIFICATION_TOKEN_TTL,
    TOKEN_HASH_PURPOSE,
    build_account_action_token,
    create_account_action_token,
    is_account_action_token_active,
)
from app.modules.users.models import User, UserStatus


class FakeScalarResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values

    def first(self) -> object | None:
        return self._values[0] if self._values else None


class FakeExecuteResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def scalars(self) -> FakeScalarResult:
        return FakeScalarResult(self._values)


class FakeSession:
    def __init__(
        self,
        execute_values: list[object] | None = None,
        *,
        fail_flush: bool = False,
    ) -> None:
        self.execute_values = execute_values or []
        self.fail_flush = fail_flush
        self.added: list[object] = []
        self.flush_count = 0
        self.commit_count = 0
        self.rollback_count = 0

    def add(self, value: object) -> None:
        self.added.append(value)

    async def flush(self) -> None:
        self.flush_count += 1
        if self.fail_flush:
            raise RuntimeError("flush failed")

    async def execute(self, statement: object) -> FakeExecuteResult:
        return FakeExecuteResult(self.execute_values)

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


def test_password_policy_rejects_weak_and_contextual_passwords() -> None:
    assert "password_too_short" in check_password_strength("short").errors
    assert "password_blank" in check_password_strength("   ").errors
    assert "password_common" in check_password_strength("Password@123").errors
    assert "password_contains_account_context" in check_password_strength(
        "alice-strong-passphrase",
        email="alice@example.com",
        username="alice",
    ).errors


def test_password_hashing_uses_argon2id_and_verifies() -> None:
    raw_password = "correct stable passphrase"

    password_hash = hash_password(raw_password)

    assert raw_password not in password_hash
    assert password_hash.startswith("$argon2id$")
    assert verify_password(password_hash, raw_password) is True
    assert verify_password(password_hash, "wrong stable passphrase") is False


def test_validate_password_raises_generic_policy_error() -> None:
    with pytest.raises(PasswordValidationError) as exc_info:
        validate_password("Password@123")

    assert str(exc_info.value) == "Password does not meet policy requirements."
    assert "password_common" in exc_info.value.errors


def test_validate_public_username_preserves_casing() -> None:
    assert auth_services.validate_public_username("  Player_One  ") == "Player_One"


def test_validate_public_username_rejects_reserved_terms() -> None:
    with pytest.raises(ValueError):
        auth_services.validate_public_username("CommissionerBot")


def test_account_action_token_is_high_entropy_hash_only_and_expiring() -> None:
    now = datetime(2026, 5, 23, 12, 0, tzinfo=UTC)
    user_id = uuid.uuid4()

    created = build_account_action_token(
        user_id=user_id,
        token_type=AccountActionTokenType.EMAIL_VERIFICATION,
        sent_to_email="user@example.com",
        now=now,
    )

    assert len(created.raw_token) >= 32
    assert created.raw_token not in created.token.token_hash
    assert created.token.token_hash.startswith("sha256:")
    assert created.token.expires_at == now + EMAIL_VERIFICATION_TOKEN_TTL
    assert is_account_action_token_active(created.token, now=now)
    assert secrets_match(
        created.raw_token,
        created.token.token_hash,
        purpose=TOKEN_HASH_PURPOSE,
    )


def test_create_account_action_token_revokes_previous_active_tokens() -> None:
    now = datetime(2026, 5, 23, 12, 0, tzinfo=UTC)
    previous = AccountActionToken(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        token_type=AccountActionTokenType.EMAIL_VERIFICATION,
        token_hash="sha256:previous",
        sent_to_email="old@example.com",
        expires_at=now + timedelta(minutes=10),
    )
    db = FakeSession(execute_values=[previous])

    created = asyncio.run(
        create_account_action_token(
            db,
            user_id=previous.user_id,
            token_type=AccountActionTokenType.EMAIL_VERIFICATION,
            sent_to_email="new@example.com",
            now=now,
        )
    )

    assert previous.revoked_at == now
    assert previous.replaced_by_token_id == created.token.id
    assert db.added == [created.token]
    assert db.flush_count == 1


def test_user_session_stores_hashes_only_and_uses_fourteen_day_ttl() -> None:
    now = datetime(2026, 5, 23, 12, 0, tzinfo=UTC)
    user_id = uuid.uuid4()

    created = build_user_session(
        user_id=user_id,
        ip_address="127.0.0.1",
        user_agent="pytest",
        now=now,
    )

    assert len(created.raw_session_token) >= 32
    assert created.raw_session_token not in created.session.session_token_hash
    assert created.session.created_by_ip_hash != "127.0.0.1"
    assert created.session.user_agent_hash != "pytest"
    assert created.session.expires_at == now + SESSION_TTL
    assert is_user_session_active(created.session, now=now)
    assert secrets_match(
        created.raw_session_token,
        created.session.session_token_hash,
        purpose=SESSION_HASH_PURPOSE,
    )


def test_create_user_session_adds_without_committing() -> None:
    db = FakeSession()
    user_id = uuid.uuid4()

    created = asyncio.run(create_user_session(db, user_id=user_id))

    assert isinstance(created.session, UserSession)
    assert db.added == [created.session]
    assert db.flush_count == 1


def test_correlation_hashes_use_keyed_hmac_separate_from_token_hashes() -> None:
    raw_value = "127.0.0.1"

    first = hash_correlation_value(raw_value, purpose="audit-ip")
    second = hash_correlation_value(raw_value, purpose="audit-ip")
    different_purpose = hash_correlation_value(raw_value, purpose="session-ip")

    assert first is not None
    assert first.startswith("hmac-sha256:")
    assert first == second
    assert first != different_purpose
    assert first != hash_secret(raw_value, purpose="audit-ip")


def test_login_missing_user_runs_password_verification_for_timing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, str]] = []

    def fake_verify_password(password_hash: str, password: str) -> bool:
        calls.append((password_hash, password))
        return False

    monkeypatch.setattr(auth_services, "verify_password", fake_verify_password)

    with pytest.raises(auth_services.InvalidCredentialsError):
        asyncio.run(
            auth_services.login_user(
                cast(AsyncSession, FakeSession()),
                identifier="missing@example.com",
                password="wrong stable passphrase",
            )
        )

    assert calls == [(MISSING_USER_PASSWORD_HASH, "wrong stable passphrase")]


def test_register_user_validates_password_policy_before_duplicate_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fail_if_checked(*args: object, **kwargs: object) -> bool:
        raise AssertionError("duplicate lookup should not run for invalid passwords")

    monkeypatch.setattr(auth_services, "_registration_conflicts", fail_if_checked)

    with pytest.raises(auth_services.PasswordPolicyFailedError):
        asyncio.run(
            auth_services.register_user(
                cast(AsyncSession, FakeSession()),
                email="existing@example.com",
                username="existing",
                display_name=None,
                password="short",
                verification_base_url="http://localhost:5173",
            )
        )


def make_user() -> User:
    return User(
        id=uuid.uuid4(),
        email="player@example.com",
        username="player",
        display_name="Player",
        password_hash="$argon2id$hash",
        status=UserStatus.PENDING_VERIFICATION,
    )


def test_verify_email_grants_member_role_and_returns_rbac_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    token = AccountActionToken(
        id=uuid.uuid4(),
        user_id=user.id,
        token_type=AccountActionTokenType.EMAIL_VERIFICATION,
        token_hash="sha256:token",
        sent_to_email=user.email,
        expires_at=datetime(2026, 5, 30, 13, 0, tzinfo=UTC),
    )
    seen: dict[str, object] = {}

    async def fake_find_token(*args: object, **kwargs: object) -> AccountActionToken:
        return token

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        return user

    async def fake_mark_used(*args: object, **kwargs: object) -> None:
        seen["marked_used"] = True

    async def fake_member_grant(*args: object, **kwargs: object) -> bool:
        seen["member_reason"] = kwargs["reason"]
        seen["member_audit"] = kwargs["audit"]
        return True

    async def fake_rbac_state(*args: object, **kwargs: object) -> auth_rbac.UserRbacState:
        return auth_rbac.UserRbacState(
            roles=("member",),
            permissions=("user_dashboard.read",),
        )

    monkeypatch.setattr(auth_services, "find_active_account_action_token", fake_find_token)
    monkeypatch.setattr(auth_services, "_load_user_by_id", fake_load_user)
    monkeypatch.setattr(auth_services, "mark_account_action_token_used", fake_mark_used)
    monkeypatch.setattr(
        auth_rbac,
        "ensure_member_role_for_verified_user",
        fake_member_grant,
    )
    monkeypatch.setattr(auth_services, "_load_rbac_state", fake_rbac_state)

    result = asyncio.run(
        auth_services.verify_email(
            cast(AsyncSession, FakeSession()),
            raw_token="raw-token",
        )
    )

    assert user.status is UserStatus.ACTIVE
    assert user.email_verified_at is not None
    assert result.roles == ("member",)
    assert result.permissions == ("user_dashboard.read",)
    assert result.global_roles == ()
    assert seen == {
        "marked_used": True,
        "member_reason": "email_verification",
        "member_audit": True,
    }


def test_login_repairs_missing_member_role_and_returns_rbac_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.status = UserStatus.ACTIVE
    user.email_verified_at = datetime(2026, 5, 30, 12, 0, tzinfo=UTC)
    session = UserSession(
        id=uuid.uuid4(),
        user_id=user.id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 13, 12, 0, tzinfo=UTC),
    )
    seen: dict[str, object] = {}

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        return user

    def fake_verify_password(*args: object, **kwargs: object) -> bool:
        return True

    async def fake_create_session(
        *args: object,
        **kwargs: object,
    ) -> auth_services.CreatedUserSession:
        return auth_services.CreatedUserSession(
            raw_session_token="raw-session-token",
            session=session,
        )

    async def fake_member_repair(*args: object, **kwargs: object) -> bool:
        seen["member_reason"] = kwargs["reason"]
        seen["member_audit"] = kwargs["audit"]
        return True

    async def fake_rbac_state(*args: object, **kwargs: object) -> auth_rbac.UserRbacState:
        return auth_rbac.UserRbacState(
            roles=("member",),
            permissions=("user_dashboard.read", "season_vault.write"),
        )

    monkeypatch.setattr(auth_services, "_load_user_by_identifier", fake_load_user)
    monkeypatch.setattr(auth_services, "verify_password", fake_verify_password)
    monkeypatch.setattr(auth_services, "create_user_session", fake_create_session)
    monkeypatch.setattr(auth_services, "password_hash_needs_rehash", lambda value: False)
    monkeypatch.setattr(
        auth_rbac,
        "ensure_member_role_for_verified_user",
        fake_member_repair,
    )
    monkeypatch.setattr(auth_services, "_load_rbac_state", fake_rbac_state)

    result = asyncio.run(
        auth_services.login_user(
            cast(AsyncSession, FakeSession()),
            identifier="player@example.com",
            password="correct stable passphrase",
        )
    )

    assert result.roles == ("member",)
    assert result.permissions == ("user_dashboard.read", "season_vault.write")
    assert result.raw_session_token == "raw-session-token"
    assert seen == {"member_reason": "login_repair", "member_audit": True}


def test_local_email_preview_logs_only_email_preview_fields(
    caplog: pytest.LogCaptureFixture,
) -> None:
    expires_at = datetime(2026, 5, 23, 13, 0, tzinfo=UTC)
    preview = build_email_verification_preview(
        recipient_email="user@example.com",
        action_url="http://localhost:5173/verify?token=one-time-action-token",
        expires_at=expires_at,
    )

    with caplog.at_level(logging.INFO, logger="app.auth.email"):
        asyncio.run(LocalEmailPreviewSender().send_account_action_email(preview))

    assert "Local account email preview" in caplog.text
    assert "user@example.com" in caplog.text
    assert "token=[REDACTED]" in caplog.text
    assert "one-time-action-token" not in caplog.text
    assert "session-cookie" not in caplog.text
    assert "sha256:" not in caplog.text


def test_local_season_invite_preview_redacts_invite_token(
    caplog: pytest.LogCaptureFixture,
) -> None:
    expires_at = datetime(2026, 5, 30, 13, 0, tzinfo=UTC)
    preview = build_season_invite_preview(
        recipient_email="invitee@example.com",
        action_url="http://localhost:5173/season-invites?token=raw-invite-token",
        expires_at=expires_at,
        season_name="Friday Sealed",
        invited_by_username="commish",
    )

    with caplog.at_level(logging.INFO, logger="app.auth.email"):
        asyncio.run(LocalEmailPreviewSender().send_season_invite_email(preview))

    assert "Local season invite email preview" in caplog.text
    assert "token=[REDACTED]" in caplog.text
    assert "raw-invite-token" not in caplog.text


def test_password_reset_preview_uses_reset_purpose() -> None:
    preview = build_password_reset_preview(
        recipient_email="user@example.com",
        action_url="http://localhost:5173/reset?token=one-time-action-token",
        expires_at=datetime(2026, 5, 23, 13, 0, tzinfo=UTC),
    )

    assert preview.purpose is AccountActionTokenType.PASSWORD_RESET
    assert preview.subject == "Reset your PSL password"


def test_audit_metadata_redacts_sensitive_values_recursively() -> None:
    redacted = redact_metadata(
        {
            "safe": "value",
            "password": "raw-password",
            "nested": {
                "token_hash": "sha256:abc",
                "session_cookie": "cookie",
                "count": 1,
            },
        }
    )

    assert redacted == {
        "safe": "value",
        "password": REDACTED,
        "nested": {
            "token_hash": REDACTED,
            "session_cookie": REDACTED,
            "count": 1,
        },
    }


def test_audit_event_requires_stable_prefixed_action_name() -> None:
    with pytest.raises(AuditEventNameError):
        asyncio.run(write_audit_event(FakeSession(), action="login", outcome=AuditOutcome.FAILED))


def test_audit_event_rejects_legacy_league_prefix() -> None:
    with pytest.raises(AuditEventNameError):
        asyncio.run(
            write_audit_event(
                FakeSession(),
                action="league.create",
                outcome=AuditOutcome.SUCCEEDED,
            )
        )


def test_audit_write_redacts_metadata_and_hashes_request_context() -> None:
    db = FakeSession()
    actor_id = uuid.uuid4()

    audit_log = asyncio.run(
        write_audit_event(
            db,
            action="auth.login",
            outcome=AuditOutcome.SUCCEEDED,
            actor_user_id=actor_id,
            ip_address="127.0.0.1",
            user_agent="pytest",
            metadata={"password_hash": "sha256:secret", "safe": "value"},
        )
    )

    assert audit_log is not None
    assert audit_log in db.added
    assert audit_log.actor_user_id == actor_id
    assert audit_log.ip_hash != "127.0.0.1"
    assert audit_log.user_agent_hash != "pytest"
    assert audit_log.metadata_json == {"password_hash": REDACTED, "safe": "value"}


def test_audit_write_bounds_malformed_request_id_before_storage() -> None:
    raw_request_id = "bad request id " + ("x" * 300)

    audit_log = asyncio.run(
        write_audit_event(
            FakeSession(),
            action="auth.login",
            outcome=AuditOutcome.FAILED,
            request_id=raw_request_id,
        )
    )

    assert audit_log is not None
    assert audit_log.request_id is not None
    assert audit_log.request_id != raw_request_id
    assert len(audit_log.request_id) <= 120


def test_audit_write_fails_closed_by_default() -> None:
    with pytest.raises(AuditWriteError):
        asyncio.run(
            write_audit_event(
                FakeSession(fail_flush=True),
                action="auth.login",
                outcome=AuditOutcome.FAILED,
            )
        )
