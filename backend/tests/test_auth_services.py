from __future__ import annotations

import asyncio
import html
import inspect
import json
import logging
import re
import secrets
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, cast

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.security import hash_secret, hash_shared_correlation_value, secrets_match
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.audit.service import (
    REDACTED,
    AuditEventNameError,
    AuditWriteError,
    redact_metadata,
    write_audit_event,
)
from app.modules.auth import passwords as auth_passwords
from app.modules.auth import rbac as auth_rbac
from app.modules.auth import services as auth_services
from app.modules.auth.email import (
    EmailDeliveryError,
    EmailPreview,
    LocalEmailPreviewSender,
    ResendEmailSender,
    SeasonInviteEmailPreview,
    build_email_verification_preview,
    build_password_reset_preview,
    build_season_invite_preview,
    build_signup_invite_preview,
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
    ACCOUNT_INVITE_TOKEN_TTL,
    EMAIL_VERIFICATION_TOKEN_TTL,
    PASSWORD_RESET_TOKEN_TTL,
    TOKEN_HASH_PURPOSE,
    build_account_action_token,
    create_account_action_token,
    find_active_account_action_token,
    is_account_action_token_active,
)
from app.modules.users.models import User, UserStatus


def _audit_test_key(label: str) -> str:
    return f"test-audit-correlation-{label}"


def _audit_test_secret(label: str) -> SecretStr:
    return SecretStr(_audit_test_key(label))


def _assert_not_exposed(value: str, output: str) -> None:
    if value in output:
        raise AssertionError("sensitive value exposed")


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
        self.executed_statements: list[object] = []
        self.transaction_open = False

    def add(self, value: object) -> None:
        self.added.append(value)

    def in_transaction(self) -> bool:
        return self.transaction_open

    async def flush(self) -> None:
        self.flush_count += 1
        self.transaction_open = True
        if self.fail_flush:
            raise RuntimeError("flush failed")

    async def execute(self, statement: object) -> FakeExecuteResult:
        self.executed_statements.append(statement)
        self.transaction_open = True
        return FakeExecuteResult(self.execute_values)

    async def commit(self) -> None:
        self.commit_count += 1
        self.transaction_open = False

    async def rollback(self) -> None:
        self.rollback_count += 1
        self.transaction_open = False


def test_password_policy_rejects_weak_and_contextual_passwords() -> None:
    assert "password_too_short" in check_password_strength("short").errors
    assert "password_blank" in check_password_strength("   ").errors
    assert "password_common" in check_password_strength("password").errors
    assert "password_common" in check_password_strength("Password@123").errors
    for password in ("12345678", "abcdefgh", "qwertyui"):
        assert "password_sequential_pattern" in check_password_strength(password).errors
    assert "password_contains_account_context" in check_password_strength(
        "alice-strong-passphrase",
        email="alice@example.com",
        username="alice",
    ).errors


def test_password_policy_rejects_common_password_variants() -> None:
    for password in ("Password1", "qwerty123", "admin2024", "Welcome!"):
        assert "password_common" in check_password_strength(password).errors


def test_every_password_policy_reason_has_a_message_the_forms_show() -> None:
    # The refusal's message names each reason the policy check can give (#563).
    source = inspect.getsource(check_password_strength)
    assert set(re.findall(r'errors\.append\("(\w+)"\)', source)) == set(
        auth_services._PASSWORD_POLICY_MESSAGES
    )
    assert auth_services.PasswordPolicyFailedError(
        ("password_too_short", "password_common")
    ).message == (
        "Use at least 8 characters. This password is too common. "
        "Choose one that's harder to guess."
    )


def _password_pattern(length: int) -> str:
    pattern = "aA1!bB2@"
    return "".join(pattern[index % len(pattern)] for index in range(length))


def test_password_policy_accepts_minimum_long_and_maximum_but_rejects_over_maximum() -> None:
    assert check_password_strength(_password_pattern(8)).is_valid
    assert check_password_strength(
        "correct horse battery staple with additional words"
    ).is_valid
    assert check_password_strength(_password_pattern(128)).is_valid
    assert check_password_strength(_password_pattern(129)).errors == ("password_too_long",)


def test_password_policy_accepts_generated_password_manager_credential() -> None:
    credential = "P9!" + "-".join(
        secrets.choice("aA1!bB2@") for _ in range(60)
    )

    result = check_password_strength(
        credential,
        email="player@example.com",
        username="player",
        display_name="Player",
    )

    assert len(credential) <= 128
    assert result.is_valid, result.errors


def test_password_hashing_uses_argon2id_and_verifies() -> None:
    raw_password = "Passw0rd!"

    password_hash = hash_password(raw_password)

    assert raw_password not in password_hash
    assert password_hash.startswith("$argon2id$")
    assert verify_password(password_hash, raw_password) is True
    assert verify_password(password_hash, "Wrong1!") is False


def test_validate_password_raises_generic_policy_error() -> None:
    with pytest.raises(PasswordValidationError) as exc_info:
        validate_password("Password@123")

    assert str(exc_info.value) == "Password does not meet policy requirements."
    assert "password_common" in exc_info.value.errors


def test_validate_public_username_preserves_casing() -> None:
    assert auth_services.validate_public_username("  PlayerOne  ") == "PlayerOne"


def test_validate_public_username_rejects_special_characters() -> None:
    with pytest.raises(ValueError):
        auth_services.validate_public_username("Player_One")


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
    # Insert, then point the old token at it; the Postgres lane checks the foreign key order.
    assert db.flush_count == 2


def test_find_active_account_action_token_locks_token_for_single_use() -> None:
    now = datetime(2026, 5, 23, 12, 0, tzinfo=UTC)
    raw_token = "one-time-action-token"
    token = AccountActionToken(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        token_type=AccountActionTokenType.PASSWORD_RESET,
        token_hash=hash_secret(raw_token, purpose=TOKEN_HASH_PURPOSE),
        sent_to_email="user@example.com",
        expires_at=now + timedelta(minutes=10),
    )
    db = FakeSession(execute_values=[token])

    found = asyncio.run(
        find_active_account_action_token(
            db,
            raw_token=raw_token,
            token_type=AccountActionTokenType.PASSWORD_RESET,
            now=now,
        )
    )

    assert found is token
    assert "FOR UPDATE" in str(db.executed_statements[0])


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


def test_shared_correlation_hashes_use_keyed_hmac_separate_from_token_hashes() -> None:
    raw_value = "127.0.0.1"
    key = _audit_test_key("hmac")

    first = hash_shared_correlation_value(raw_value, purpose="audit-ip", key=key)
    second = hash_shared_correlation_value(raw_value, purpose="audit-ip", key=key)
    different_purpose = hash_shared_correlation_value(raw_value, purpose="session-ip", key=key)

    assert first is not None
    assert first.startswith("hmac-sha256:")
    assert first == second
    assert first != different_purpose
    assert first != hash_secret(raw_value, purpose="audit-ip")


def test_audit_correlation_hashes_stay_stable_for_same_configured_key() -> None:
    first_settings = Settings(
        environment="test",
        audit_correlation_key=_audit_test_secret("stable"),
        auth_rate_limit_key=_audit_test_key("auth-one"),
    )
    restarted_settings = Settings(
        environment="test",
        audit_correlation_key=_audit_test_secret("stable"),
        auth_rate_limit_key=_audit_test_key("auth-two"),
    )
    rotated_settings = Settings(
        environment="test",
        audit_correlation_key=_audit_test_secret("rotated"),
    )
    raw_ip = f" {'.'.join(str(part) for part in (203, 0, 113, 7))} "
    raw_user_agent = f" {'-'.join(('audit', 'agent', '1.0'))} "

    first = asyncio.run(
        write_audit_event(
            FakeSession(),
            settings=first_settings,
            action="auth.login",
            outcome=AuditOutcome.SUCCEEDED,
            ip_address=raw_ip,
            user_agent=raw_user_agent,
        )
    )
    after_restart = asyncio.run(
        write_audit_event(
            FakeSession(),
            settings=restarted_settings,
            action="auth.login",
            outcome=AuditOutcome.SUCCEEDED,
            ip_address=raw_ip.strip(),
            user_agent=raw_user_agent.strip(),
        )
    )
    after_rotation = asyncio.run(
        write_audit_event(
            FakeSession(),
            settings=rotated_settings,
            action="auth.login",
            outcome=AuditOutcome.SUCCEEDED,
            ip_address=raw_ip,
            user_agent=raw_user_agent,
        )
    )

    assert first is not None
    assert after_restart is not None
    assert after_rotation is not None
    assert first.ip_hash == after_restart.ip_hash
    assert first.user_agent_hash == after_restart.user_agent_hash
    assert first.ip_hash != after_rotation.ip_hash
    assert first.user_agent_hash != after_rotation.user_agent_hash
    assert first.ip_hash is not None and first.ip_hash.startswith("hmac-sha256:")
    assert first.user_agent_hash is not None and first.user_agent_hash.startswith("hmac-sha256:")
    _assert_not_exposed(raw_ip.strip(), repr(first.__dict__))
    _assert_not_exposed(raw_user_agent.strip(), repr(first.__dict__))
    assert first.metadata_json == {}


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
                password="Wrong1!",
            )
        )

    assert calls == [(MISSING_USER_PASSWORD_HASH, "Wrong1!")]


@pytest.mark.parametrize("account", ["real", "unknown"])
def test_login_has_no_open_transaction_while_it_waits_for_the_password_check(
    monkeypatch: pytest.MonkeyPatch,
    account: str,
) -> None:
    # #389: a sign-in waiting for a hash slot must not hold a pool connection.
    db = FakeSession([make_user()] if account == "real" else [])
    open_during_password_work: list[bool] = []

    async def recording_password_work(*args: object, **kwargs: object) -> bool:
        open_during_password_work.append(db.in_transaction())
        return False

    monkeypatch.setattr(auth_services, "run_password_work", recording_password_work)

    with pytest.raises(auth_services.InvalidCredentialsError):
        asyncio.run(
            auth_services.login_user(
                cast(AsyncSession, db),
                identifier="player@example.com",
                password="Wrong1!",
            )
        )

    assert len(db.executed_statements) == 1
    assert open_during_password_work == [False]


_HELD_WORK_FAILSAFE_SECONDS = 5.0


class _SentinelPasswordWorkError(Exception):
    pass


class _HeldPasswordWork:
    """Fake Argon2 call that holds its worker thread until the test releases it."""

    def __init__(self, error: Exception | None = None) -> None:
        self.started = threading.Event()
        self.release = threading.Event()
        self.error = error

    def __call__(self, value: str) -> str:
        self.started.set()
        if not self.release.wait(timeout=_HELD_WORK_FAILSAFE_SECONDS):
            raise TimeoutError("held password work was never released")
        if self.error is not None:
            raise self.error
        return value


async def _wait_until_set(event: threading.Event) -> None:
    deadline = time.monotonic() + _HELD_WORK_FAILSAFE_SECONDS
    while not event.is_set():
        if time.monotonic() > deadline:
            pytest.fail("timed out waiting for password work to start")
        await asyncio.sleep(0.001)


def _use_fresh_password_slots(monkeypatch: pytest.MonkeyPatch) -> None:
    # Fresh semaphore: an asyncio.Semaphore binds to the first event loop that waits on it.
    monkeypatch.setattr(
        auth_passwords,
        "_password_hash_slots",
        asyncio.Semaphore(auth_passwords.PASSWORD_HASH_MAX_CONCURRENCY),
    )


def test_login_password_check_does_not_block_event_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    verify_started = threading.Event()
    release_verify = threading.Event()
    calls: list[tuple[str, str]] = []
    released_by_test: list[bool] = []

    def held_verify_password(password_hash: str, password: str) -> bool:
        calls.append((password_hash, password))
        verify_started.set()
        released_by_test.append(release_verify.wait(timeout=_HELD_WORK_FAILSAFE_SECONDS))
        return False

    monkeypatch.setattr(auth_services, "verify_password", held_verify_password)

    async def other_request() -> str:
        await asyncio.sleep(0)
        return "served"

    async def run_login() -> None:
        try:
            login_task = asyncio.create_task(
                auth_services.login_user(
                    cast(AsyncSession, FakeSession()),
                    identifier="missing@example.com",
                    password="Wrong1!",
                )
            )
            await _wait_until_set(verify_started)

            served = await asyncio.wait_for(
                other_request(),
                timeout=_HELD_WORK_FAILSAFE_SECONDS,
            )

            assert served == "served"
            assert released_by_test == []
            assert not login_task.done()
            release_verify.set()
            with pytest.raises(auth_services.InvalidCredentialsError):
                await login_task
        finally:
            release_verify.set()

    asyncio.run(run_login())

    assert released_by_test == [True]
    assert calls == [(MISSING_USER_PASSWORD_HASH, "Wrong1!")]


def test_password_work_runs_at_most_four_at_once_and_queues_the_rest(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_fresh_password_slots(monkeypatch)
    lock = threading.Lock()
    active = 0
    peak = 0

    def slow_hash(value: str) -> str:
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.05)
        with lock:
            active -= 1
        return f"hashed-{value}"

    async def run_all() -> list[str]:
        return await asyncio.gather(
            *(auth_passwords.run_password_work(slow_hash, str(index)) for index in range(10))
        )

    results = asyncio.run(run_all())

    assert auth_passwords.PASSWORD_HASH_MAX_CONCURRENCY == 4
    assert peak == 4
    assert results == [f"hashed-{index}" for index in range(10)]


def test_password_work_cancelled_caller_retains_capacity_until_worker_finishes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_fresh_password_slots(monkeypatch)
    limit = auth_passwords.PASSWORD_HASH_MAX_CONCURRENCY
    running = [_HeldPasswordWork() for _ in range(limit)]
    cancelled_waiter = _HeldPasswordWork()
    queued = _HeldPasswordWork()
    refill = [_HeldPasswordWork() for _ in range(limit)]

    async def scenario() -> None:
        try:
            running_tasks = [
                asyncio.create_task(auth_passwords.run_password_work(work, f"running-{index}"))
                for index, work in enumerate(running)
            ]
            for work in running:
                await _wait_until_set(work.started)

            # Cancelled while still waiting for a slot: it gives up its place and takes no slot.
            waiter_task = asyncio.create_task(
                auth_passwords.run_password_work(cancelled_waiter, "waiter")
            )
            await asyncio.sleep(0)
            waiter_task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await waiter_task

            queued_task = asyncio.create_task(
                auth_passwords.run_password_work(queued, "queued")
            )
            running_tasks[0].cancel()
            with pytest.raises(asyncio.CancelledError):
                await running_tasks[0]
            await asyncio.sleep(0.05)
            assert not queued.started.is_set()

            running[0].release.set()
            await _wait_until_set(queued.started)
            assert not cancelled_waiter.started.is_set()

            for work in [*running[1:], queued]:
                work.release.set()
            assert await asyncio.gather(*running_tasks[1:], queued_task) == [
                *(f"running-{index}" for index in range(1, limit)),
                "queued",
            ]

            # Every slot came back: a full set of new calls runs at once.
            refill_tasks = [
                asyncio.create_task(auth_passwords.run_password_work(work, f"refill-{index}"))
                for index, work in enumerate(refill)
            ]
            for work in refill:
                await _wait_until_set(work.started)
            for work in refill:
                work.release.set()
            await asyncio.gather(*refill_tasks)
        finally:
            for work in [*running, cancelled_waiter, queued, *refill]:
                work.release.set()

    asyncio.run(scenario())


def test_password_work_failure_propagates_and_unblocks_queued_work(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_fresh_password_slots(monkeypatch)
    limit = auth_passwords.PASSWORD_HASH_MAX_CONCURRENCY
    held = [_HeldPasswordWork() for _ in range(limit - 1)]
    failing = _HeldPasswordWork(error=_SentinelPasswordWorkError("argon2 failed"))
    queued = _HeldPasswordWork()

    async def scenario() -> None:
        try:
            held_tasks = [
                asyncio.create_task(auth_passwords.run_password_work(work, f"held-{index}"))
                for index, work in enumerate(held)
            ]
            failing_task = asyncio.create_task(
                auth_passwords.run_password_work(failing, "failing")
            )
            for work in [*held, failing]:
                await _wait_until_set(work.started)
            queued_task = asyncio.create_task(
                auth_passwords.run_password_work(queued, "queued")
            )
            await asyncio.sleep(0)
            assert not queued.started.is_set()

            failing.release.set()
            with pytest.raises(_SentinelPasswordWorkError):
                await failing_task
            await _wait_until_set(queued.started)
            assert not any(task.done() for task in held_tasks)

            for work in [*held, queued]:
                work.release.set()
            assert await asyncio.gather(*held_tasks, queued_task) == [
                *(f"held-{index}" for index in range(limit - 1)),
                "queued",
            ]
        finally:
            for work in [*held, failing, queued]:
                work.release.set()

    asyncio.run(scenario())


def test_register_user_validates_password_policy_before_duplicate_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.email = "existing@example.com"
    token = AccountActionToken(
        id=uuid.uuid4(),
        user_id=user.id,
        token_type=AccountActionTokenType.EMAIL_VERIFICATION,
        token_hash="sha256:token",
        sent_to_email=user.email,
        expires_at=datetime(2026, 5, 30, 13, 0, tzinfo=UTC),
    )

    async def fake_find_token(*args: object, **kwargs: object) -> AccountActionToken:
        return token

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        return user

    async def fail_if_checked(*args: object, **kwargs: object) -> bool:
        raise AssertionError("duplicate lookup should not run for invalid passwords")

    monkeypatch.setattr(auth_services, "find_active_account_action_token", fake_find_token)
    monkeypatch.setattr(auth_services, "_load_user_by_id", fake_load_user)
    monkeypatch.setattr(auth_services, "_username_conflicts", fail_if_checked)

    with pytest.raises(auth_services.PasswordPolicyFailedError):
        asyncio.run(
            auth_services.register_user(
                cast(AsyncSession, FakeSession()),
                username="existing",
                password="short",
                invite_token="raw-token",
                verification_base_url="http://localhost:5173",
            )
        )


def test_request_password_reset_creates_reset_preview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.timezone = "America/Denver"
    token = AccountActionToken(
        id=uuid.uuid4(),
        user_id=user.id,
        token_type=AccountActionTokenType.PASSWORD_RESET,
        token_hash="sha256:token",
        sent_to_email=user.email,
        expires_at=datetime(2026, 5, 30, 13, 0, tzinfo=UTC),
    )
    seen: dict[str, object] = {}

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        seen["identifier"] = kwargs["identifier"]
        return user

    async def fake_create_token(*args: object, **kwargs: object) -> auth_services.CreatedAccountActionToken:
        seen["token_type"] = kwargs["token_type"]
        return auth_services.CreatedAccountActionToken(raw_token="raw-reset-token-value", token=token)

    async def fake_audit(*args: object, **kwargs: object) -> None:
        seen["audit_action"] = kwargs["action"]
        seen["audit_outcome"] = kwargs["outcome"]

    monkeypatch.setattr(auth_services, "_load_user_by_identifier", fake_load_user)
    monkeypatch.setattr(auth_services, "create_account_action_token", fake_create_token)
    monkeypatch.setattr(auth_services, "_write_auth_audit", fake_audit)

    session = FakeSession()
    preview = asyncio.run(
        auth_services.request_password_reset(
            cast(AsyncSession, session),
            email="Player@Example.com",
            reset_base_url="http://localhost:5173",
        )
    )

    assert preview is not None
    assert preview.purpose is AccountActionTokenType.PASSWORD_RESET
    # The email shows the link's expiry in the account's own zone.
    assert preview.recipient_timezone == "America/Denver"
    assert preview.action_url == "http://localhost:5173/reset-password#token=raw-reset-token-value"
    assert seen == {
        "identifier": "player@example.com",
        "token_type": AccountActionTokenType.PASSWORD_RESET,
        "audit_action": "auth.password_reset_request",
        "audit_outcome": AuditOutcome.SUCCEEDED,
    }
    assert session.commit_count == 1


def test_request_password_reset_unknown_email_returns_no_preview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: dict[str, object] = {}

    async def fake_load_user(*args: object, **kwargs: object) -> None:
        return None

    async def fail_create_token(*args: object, **kwargs: object) -> object:
        raise AssertionError("unknown email should not create a reset token")

    async def fake_audit(*args: object, **kwargs: object) -> None:
        seen["audit_action"] = kwargs["action"]
        seen["account_matched"] = cast(dict[str, Any], kwargs["metadata"])["account_matched"]

    monkeypatch.setattr(auth_services, "_load_user_by_identifier", fake_load_user)
    monkeypatch.setattr(auth_services, "create_account_action_token", fail_create_token)
    monkeypatch.setattr(auth_services, "_write_auth_audit", fake_audit)

    preview = asyncio.run(
        auth_services.request_password_reset(
            cast(AsyncSession, FakeSession()),
            email="missing@example.com",
            reset_base_url="http://localhost:5173",
        )
    )

    assert preview is None
    assert seen == {"audit_action": "auth.password_reset_request", "account_matched": False}


def test_request_password_reset_invite_placeholder_is_treated_as_unknown_email(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.username = "invite_abc123def456"
    seen: dict[str, object] = {}

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        return user

    async def fail_create_token(*args: object, **kwargs: object) -> object:
        raise AssertionError("an invite placeholder should not get a reset token")

    async def fake_audit(*args: object, **kwargs: object) -> None:
        seen["audit_action"] = kwargs["action"]
        seen["account_matched"] = cast(dict[str, Any], kwargs["metadata"])["account_matched"]
        # An audit row pointing at the placeholder would block deleting the invite.
        seen["actor_user_id"] = kwargs.get("actor_user_id")

    monkeypatch.setattr(auth_services, "_load_user_by_identifier", fake_load_user)
    monkeypatch.setattr(auth_services, "create_account_action_token", fail_create_token)
    monkeypatch.setattr(auth_services, "_write_auth_audit", fake_audit)

    preview = asyncio.run(
        auth_services.request_password_reset(
            cast(AsyncSession, FakeSession()),
            email=user.email,
            reset_base_url="http://localhost:5173",
        )
    )

    assert preview is None
    assert seen == {
        "audit_action": "auth.password_reset_request",
        "account_matched": False,
        "actor_user_id": None,
    }


def test_request_password_reset_disabled_account_is_treated_as_unknown_email(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.status = UserStatus.DISABLED
    seen: dict[str, object] = {}

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        return user

    async def fail_create_token(*args: object, **kwargs: object) -> object:
        raise AssertionError("a disabled account should not get a reset token")

    async def fake_audit(*args: object, **kwargs: object) -> None:
        seen["audit_action"] = kwargs["action"]
        seen["account_matched"] = cast(dict[str, Any], kwargs["metadata"])["account_matched"]

    monkeypatch.setattr(auth_services, "_load_user_by_identifier", fake_load_user)
    monkeypatch.setattr(auth_services, "create_account_action_token", fail_create_token)
    monkeypatch.setattr(auth_services, "_write_auth_audit", fake_audit)

    preview = asyncio.run(
        auth_services.request_password_reset(
            cast(AsyncSession, FakeSession()),
            email=user.email,
            reset_base_url="http://localhost:5173",
        )
    )

    assert preview is None
    assert seen == {"audit_action": "auth.password_reset_request", "account_matched": False}


def test_reset_password_with_token_updates_hash_marks_token_and_revokes_sessions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    token = AccountActionToken(
        id=uuid.uuid4(),
        user_id=user.id,
        token_type=AccountActionTokenType.PASSWORD_RESET,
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
        seen["marked_token"] = args[1]

    async def fake_revoke_sessions(*args: object, **kwargs: object) -> int:
        seen["revoked_user_id"] = kwargs["user_id"]
        return 2

    async def fake_audit(*args: object, **kwargs: object) -> None:
        seen["audit_action"] = kwargs["action"]
        seen["audit_outcome"] = kwargs["outcome"]

    monkeypatch.setattr(auth_services, "find_active_account_action_token", fake_find_token)
    monkeypatch.setattr(auth_services, "_load_user_by_id", fake_load_user)
    monkeypatch.setattr(auth_services, "mark_account_action_token_used", fake_mark_used)
    monkeypatch.setattr(auth_services, "revoke_all_user_sessions", fake_revoke_sessions)
    monkeypatch.setattr(auth_services, "_write_auth_audit", fake_audit)

    session = FakeSession()
    reset = asyncio.run(
        auth_services.reset_password_with_token(
            cast(AsyncSession, session),
            raw_token="raw-reset-token-value",
            password="correct horse battery staple with additional words",
        )
    )

    # What the route signs this browser's fresh trusted-browser cookie over (#903).
    assert reset == (user.id, user.password_hash)
    assert verify_password(
        user.password_hash,
        "correct horse battery staple with additional words",
    )
    assert seen["marked_token"] is token
    assert seen["revoked_user_id"] == user.id
    assert seen["audit_action"] == "auth.password_reset"
    assert seen["audit_outcome"] is AuditOutcome.SUCCEEDED
    assert session.commit_count == 1


def test_reset_password_with_token_rejects_invalid_or_used_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: dict[str, object] = {}

    async def fake_find_token(*args: object, **kwargs: object) -> None:
        return None

    async def fail_load_user(*args: object, **kwargs: object) -> object:
        raise AssertionError("invalid token should not load a user")

    async def fake_audit(*args: object, **kwargs: object) -> None:
        seen["audit_action"] = kwargs["action"]
        seen["reason"] = cast(dict[str, Any], kwargs["metadata"])["reason"]

    monkeypatch.setattr(auth_services, "find_active_account_action_token", fake_find_token)
    monkeypatch.setattr(auth_services, "_load_user_by_id", fail_load_user)
    monkeypatch.setattr(auth_services, "_write_auth_audit", fake_audit)

    with pytest.raises(auth_services.InvalidAccountActionTokenError):
        asyncio.run(
            auth_services.reset_password_with_token(
                cast(AsyncSession, FakeSession()),
                raw_token="used-or-expired-token",
                password="Passw0rd!",
            )
        )

    assert seen == {"audit_action": "auth.password_reset", "reason": "invalid_or_expired"}


def test_reset_password_with_token_rejects_invite_placeholder_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.username = "invite_abc123def456"
    original_hash = user.password_hash
    token = AccountActionToken(
        id=uuid.uuid4(),
        user_id=user.id,
        token_type=AccountActionTokenType.PASSWORD_RESET,
        token_hash="sha256:token",
        sent_to_email=user.email,
        expires_at=datetime(2026, 5, 30, 13, 0, tzinfo=UTC),
    )
    seen: dict[str, object] = {}

    async def fake_find_token(*args: object, **kwargs: object) -> AccountActionToken:
        return token

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        return user

    async def fail_mark_used(*args: object, **kwargs: object) -> None:
        raise AssertionError("a placeholder's reset token should not be used")

    async def fake_audit(*args: object, **kwargs: object) -> None:
        seen["audit_action"] = kwargs["action"]
        seen["audit_outcome"] = kwargs["outcome"]
        # An audit row pointing at the placeholder would block deleting the invite.
        seen["actor_user_id"] = kwargs.get("actor_user_id")

    monkeypatch.setattr(auth_services, "find_active_account_action_token", fake_find_token)
    monkeypatch.setattr(auth_services, "_load_user_by_id", fake_load_user)
    monkeypatch.setattr(auth_services, "mark_account_action_token_used", fail_mark_used)
    monkeypatch.setattr(auth_services, "_write_auth_audit", fake_audit)

    with pytest.raises(auth_services.InvalidAccountActionTokenError):
        asyncio.run(
            auth_services.reset_password_with_token(
                cast(AsyncSession, FakeSession()),
                raw_token="raw-token",
                password="correct horse battery staple",
            )
        )

    assert user.password_hash == original_hash
    assert seen == {
        "audit_action": "auth.password_reset",
        "audit_outcome": AuditOutcome.FAILED,
        "actor_user_id": None,
    }


def test_change_password_requires_current_password(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.password_hash = hash_password("Current1!")
    seen: dict[str, object] = {}

    async def fake_load_user(*args: object, **kwargs: object) -> User:
        return user

    async def fake_audit(*args: object, **kwargs: object) -> None:
        seen["audit_action"] = kwargs["action"]
        seen["actor_user_id"] = kwargs["actor_user_id"]
        seen["reason"] = cast(dict[str, Any], kwargs["metadata"])["reason"]

    monkeypatch.setattr(auth_services, "_load_user_by_id", fake_load_user)
    monkeypatch.setattr(auth_services, "_write_auth_audit", fake_audit)

    with pytest.raises(auth_services.InvalidCredentialsError):
        asyncio.run(
            auth_services.change_password(
                cast(AsyncSession, FakeSession()),
                user_id=user.id,
                current_password="Wrong1!",
                new_password="Passw0rd!",
            )
        )

    assert verify_password(user.password_hash, "Current1!")
    assert seen == {
        "audit_action": "auth.password_change",
        "actor_user_id": user.id,
        "reason": "invalid_credentials",
    }


def test_change_password_updates_hash_after_current_password_match(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.password_hash = hash_password("Current1!")
    seen: dict[str, object] = {}

    async def fake_audit(*args: object, **kwargs: object) -> None:
        seen["audit_action"] = kwargs["action"]
        seen["audit_outcome"] = kwargs["outcome"]

    async def fake_revoke_sessions(*args: object, **kwargs: object) -> int:
        seen["revoked_user_id"] = kwargs["user_id"]
        return 2

    monkeypatch.setattr(auth_services, "_write_auth_audit", fake_audit)
    monkeypatch.setattr(auth_services, "revoke_all_user_sessions", fake_revoke_sessions)

    session = FakeSession([user])
    open_during_password_work: list[bool] = []

    async def recording_password_work(func: Any, /, *args: Any, **kwargs: Any) -> Any:
        open_during_password_work.append(session.in_transaction())
        return func(*args, **kwargs)

    monkeypatch.setattr(auth_services, "run_password_work", recording_password_work)

    new_password_hash = asyncio.run(
        auth_services.change_password(
            cast(AsyncSession, session),
            user_id=user.id,
            current_password="Current1!",
            new_password="correct horse battery staple with additional words",
        )
    )

    # What the route signs this browser's fresh trusted-browser cookie over (#903).
    assert new_password_hash == user.password_hash
    assert verify_password(
        user.password_hash,
        "correct horse battery staple with additional words",
    )
    assert seen == {
        "audit_action": "auth.password_change",
        "audit_outcome": AuditOutcome.SUCCEEDED,
        "revoked_user_id": user.id,
    }
    # The check, then the hash: neither holds a pool connection (#808, as sign-in in #389).
    assert open_during_password_work == [False, False]
    assert not session.in_transaction()


def _refused_password_change(
    monkeypatch: pytest.MonkeyPatch,
    db: FakeSession,
    user_id: uuid.UUID,
    expected_error: type[auth_services.AuthServiceError],
    *,
    new_password: str = "correct horse battery staple with additional words",
    account_exists: bool = True,
) -> tuple[AuditOutcome, dict[str, object]]:
    """Expect a refusal that ends no session and commits one audit row; returns that row."""
    revoked: list[object] = []

    async def record_revocation(*args: object, **kwargs: object) -> int:
        revoked.append(kwargs["user_id"])
        return 0

    monkeypatch.setattr(auth_services, "verify_password", lambda *args: True)
    monkeypatch.setattr(auth_services, "revoke_all_user_sessions", record_revocation)

    with pytest.raises(expected_error):
        asyncio.run(
            auth_services.change_password(
                cast(AsyncSession, db),
                user_id=user_id,
                current_password="Current1!",
                new_password=new_password,
            )
        )

    assert revoked == []
    assert not db.in_transaction()
    (audit,) = db.added
    assert isinstance(audit, AuditLog)
    assert (audit.action, audit.resource_id) == ("auth.password_change", user_id)
    # The actor is a foreign key to users, so a missing account is only the resource (AID-734).
    assert audit.actor_user_id == (user_id if account_exists else None)
    return audit.outcome, audit.metadata_json


@pytest.mark.parametrize("change", ["password", "disabled", "deleted"])
def test_change_password_refuses_an_account_that_changed_during_the_password_work(
    monkeypatch: pytest.MonkeyPatch,
    change: str,
) -> None:
    # #808: the account is read again before the write, and refused as it would be today.
    user = make_user()
    db = FakeSession([user])

    def change_the_account_while_hashing(*args: object, **kwargs: object) -> str:
        if change == "password":
            user.password_hash = "$argon2id$accepted-first"
        elif change == "disabled":
            user.status = UserStatus.DISABLED
        else:
            db.execute_values = []
        return "$argon2id$too-late"

    monkeypatch.setattr(auth_services, "hash_password", change_the_account_while_hashing)

    expected_error, expected_audit = {
        "disabled": (
            auth_services.AccountDisabledError,
            (AuditOutcome.DENIED, {"reason": "account_disabled"}),
        ),
    }.get(
        change,
        (
            auth_services.InvalidCredentialsError,
            (AuditOutcome.FAILED, {"reason": "invalid_credentials"}),
        ),
    )
    audit = _refused_password_change(
        monkeypatch, db, user.id, expected_error, account_exists=change != "deleted"
    )

    assert audit == expected_audit
    assert user.password_hash == (
        "$argon2id$accepted-first" if change == "password" else "$argon2id$hash"
    )


def test_change_password_refuses_a_disabled_account_before_the_policy_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.status = UserStatus.DISABLED

    audit = _refused_password_change(
        monkeypatch,
        FakeSession([user]),
        user.id,
        auth_services.AccountDisabledError,
        new_password="short",
    )

    assert audit == (AuditOutcome.DENIED, {"reason": "account_disabled"})
    assert user.password_hash == "$argon2id$hash"


def test_change_password_refuses_a_new_password_that_fails_the_policy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()

    outcome, metadata = _refused_password_change(
        monkeypatch,
        FakeSession([user]),
        user.id,
        auth_services.PasswordPolicyFailedError,
        new_password="short",
    )

    assert (outcome, metadata["reason"]) == (AuditOutcome.FAILED, "policy_failed")
    assert "password_too_short" in cast(list[str], metadata["policy_error_codes"])
    assert user.password_hash == "$argon2id$hash"


def make_user() -> User:
    return User(
        id=uuid.uuid4(),
        email="player@example.com",
        username="player",
        display_name="Player",
        password_hash="$argon2id$hash",
        status=UserStatus.PENDING_VERIFICATION,
    )


def test_verify_email_rejects_invite_placeholder_account_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    user.username = "invite_abc123def456"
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

    async def fake_audit(*args: object, **kwargs: object) -> None:
        seen["audit_outcome"] = kwargs["outcome"]
        # An audit row pointing at the placeholder would block deleting the invite.
        seen["actor_user_id"] = kwargs.get("actor_user_id")
        seen["resource_id"] = kwargs.get("resource_id")

    monkeypatch.setattr(auth_services, "find_active_account_action_token", fake_find_token)
    monkeypatch.setattr(auth_services, "_load_user_by_id", fake_load_user)
    monkeypatch.setattr(auth_services, "mark_account_action_token_used", fake_mark_used)
    monkeypatch.setattr(auth_services, "_write_auth_audit", fake_audit)

    with pytest.raises(auth_services.InvalidAccountActionTokenError):
        asyncio.run(
            auth_services.verify_email(
                cast(AsyncSession, FakeSession()),
                raw_token="raw-token",
            )
        )

    assert user.status is UserStatus.PENDING_VERIFICATION
    assert user.email_verified_at is None
    assert seen == {
        "audit_outcome": AuditOutcome.FAILED,
        "actor_user_id": None,
        "resource_id": user.id,
    }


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


def test_login_repairs_missing_member_role_and_preserves_password_on_rehash_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = make_user()
    original_password_hash = user.password_hash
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

    def fake_rehash_password(*args: object, **kwargs: object) -> str:
        raise PasswordValidationError(("password_policy_failed",))

    async def fake_rbac_state(*args: object, **kwargs: object) -> auth_rbac.UserRbacState:
        return auth_rbac.UserRbacState(
            roles=("member",),
            permissions=("user_dashboard.read", "season_vault.write"),
        )

    monkeypatch.setattr(auth_services, "_load_user_by_identifier", fake_load_user)
    monkeypatch.setattr(auth_services, "verify_password", fake_verify_password)
    monkeypatch.setattr(auth_services, "create_user_session", fake_create_session)
    monkeypatch.setattr(auth_services, "password_hash_needs_rehash", lambda value: True)
    monkeypatch.setattr(auth_services, "hash_password", fake_rehash_password)
    monkeypatch.setattr(
        auth_rbac,
        "ensure_member_role_for_verified_user",
        fake_member_repair,
    )
    monkeypatch.setattr(auth_services, "_load_rbac_state", fake_rbac_state)

    result = asyncio.run(
        auth_services.login_user(
            # The sign-in reloads the user before it writes (#389).
            cast(AsyncSession, FakeSession([user])),
            identifier="player@example.com",
            password="correct horse battery staple with additional words",
        )
    )

    assert user.password_hash == original_password_hash
    assert result.roles == ("member",)
    assert result.permissions == ("user_dashboard.read", "season_vault.write")
    assert result.raw_session_token == "raw-session-token"
    assert seen == {"member_reason": "login_repair", "member_audit": True}


def test_verification_action_url_keeps_token_out_of_query_string() -> None:
    assert auth_services._verification_action_url(
        base_url="http://localhost:5173",
        raw_token="one-time-action-token",
    ) == "http://localhost:5173/verify-email#token=one-time-action-token"


def test_local_email_preview_logs_only_email_preview_fields(
    caplog: pytest.LogCaptureFixture,
) -> None:
    expires_at = datetime(2026, 5, 23, 13, 0, tzinfo=UTC)
    preview = build_email_verification_preview(
        recipient_email="user@example.com",
        action_url="http://localhost:5173/verify#token=one-time-action-token",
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


def test_resend_sender_sends_account_action_email() -> None:
    requests: list[dict[str, Any]] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append({"headers": request.headers, "json": request.read().decode()})
        return httpx.Response(200, json={"id": "email-1"})

    preview = build_password_reset_preview(
        recipient_email="user@example.com",
        action_url="http://localhost:5173/reset-password?token=raw-reset-token",
        expires_at=datetime(2026, 5, 23, 13, 0, tzinfo=UTC),
    )

    async def send() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            sender = ResendEmailSender(
                api_key="resend-secret",
                from_email="PSL <noreply@example.com>",
                reply_to="support@example.com",
                http_client=client,
            )
            await sender.send_account_action_email(preview)

    asyncio.run(send())

    assert len(requests) == 1
    assert requests[0]["headers"]["authorization"] == "Bearer resend-secret"
    payload = requests[0]["json"]
    assert '"from":"PSL <noreply@example.com>"' in payload
    assert '"to":["user@example.com"]' in payload
    assert '"reply_to":"support@example.com"' in payload
    assert "Reset your PSL password" in payload
    assert "raw-reset-token" in payload


def test_resend_sender_sends_season_invite_email() -> None:
    requests: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request.read().decode())
        return httpx.Response(200, json={"id": "email-1"})

    preview = build_season_invite_preview(
        recipient_email="invitee@example.com",
        action_url="http://localhost:5173/season-invites?token=raw-invite-token",
        expires_at=datetime(2026, 5, 30, 13, 0, tzinfo=UTC),
        season_name="Friday Sealed",
        invited_by_username="commish",
    )

    async def send() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            sender = ResendEmailSender(
                api_key="resend-secret",
                from_email="PSL <noreply@example.com>",
                reply_to=None,
                http_client=client,
            )
            await sender.send_season_invite_email(preview)

    asyncio.run(send())

    assert len(requests) == 1
    assert "invitee@example.com" in requests[0]
    assert "You were invited to Friday Sealed" in requests[0]
    assert "raw-invite-token" in requests[0]
    assert "commish" in requests[0]


# Links expire in the recipient's profile timezone, or the league's Eastern time without one, named.
@pytest.mark.parametrize(
    ("preview", "expected_expiry"),
    [
        pytest.param(
            build_email_verification_preview(
                recipient_email="user@example.com",
                action_url="http://localhost:5173/verify-email?token=raw-verify-token",
                expires_at=datetime(2026, 12, 1, 3, 15, tzinfo=UTC),
            ),
            "This link expires Mon, Nov 30, 2026, 10:15 PM EST.",
            id="verification-est",
        ),
        pytest.param(
            build_password_reset_preview(
                recipient_email="user@example.com",
                action_url="http://localhost:5173/reset-password?token=raw-reset-token",
                expires_at=datetime(2026, 5, 23, 13, 0, tzinfo=UTC),
            ),
            "This link expires Sat, May 23, 2026, 9:00 AM EDT.",
            id="reset-edt",
        ),
        pytest.param(
            build_season_invite_preview(
                recipient_email="invitee@example.com",
                action_url="http://localhost:5173/season-invites?token=raw-invite-token",
                expires_at=datetime(2027, 1, 5, 17, 5, tzinfo=UTC),
                season_name="Friday Sealed",
                invited_by_username="commish",
            ),
            "This invite expires Tue, Jan 5, 2027, 12:05 PM EST.",
            id="invite-est",
        ),
        pytest.param(
            build_email_verification_preview(
                recipient_email="user@example.com",
                action_url="http://localhost:5173/verify-email?token=verify-token",
                expires_at=datetime(2026, 12, 1, 3, 15, tzinfo=UTC),
                recipient_timezone="America/Los_Angeles",
            ),
            "This link expires Mon, Nov 30, 2026, 7:15 PM PST.",
            id="verification-recipient-pst",
        ),
        pytest.param(
            build_password_reset_preview(
                recipient_email="user@example.com",
                action_url="http://localhost:5173/reset-password#token=reset-token",
                expires_at=datetime(2026, 5, 23, 13, 0, tzinfo=UTC),
                recipient_timezone="America/Chicago",
            ),
            "This link expires Sat, May 23, 2026, 8:00 AM CDT.",
            id="reset-recipient-cdt",
        ),
        pytest.param(
            build_season_invite_preview(
                recipient_email="invitee@example.com",
                action_url="http://localhost:5173/season-invites?token=invite-token",
                expires_at=datetime(2027, 1, 5, 17, 5, tzinfo=UTC),
                season_name="Friday Sealed",
                invited_by_username="commish",
                recipient_timezone="Asia/Tokyo",
            ),
            "This invite expires Wed, Jan 6, 2027, 2:05 AM JST.",
            id="invite-recipient-jst",
        ),
    ],
)
def test_resend_sender_shows_link_expiry_in_the_recipients_zone_or_eastern(
    preview: EmailPreview | SeasonInviteEmailPreview,
    expected_expiry: str,
) -> None:
    payloads: list[dict[str, Any]] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        payloads.append(json.loads(request.read()))
        return httpx.Response(200, json={"id": "email-1"})

    async def send() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            sender = ResendEmailSender(
                api_key="resend-secret",
                from_email="PSL <noreply@example.com>",
                http_client=client,
            )
            if isinstance(preview, SeasonInviteEmailPreview):
                await sender.send_season_invite_email(preview)
            else:
                await sender.send_account_action_email(preview)

    asyncio.run(send())

    assert len(payloads) == 1
    for body in (payloads[0]["html"], payloads[0]["text"]):
        assert expected_expiry in body
        assert re.search(r"\d{4}-\d{2}-\d{2}T", body) is None


# The signup invite opens with its own subject; its link and expiry line are the verification email's (#752).
def test_signup_invite_email_opens_with_its_own_subject() -> None:
    payloads: list[dict[str, Any]] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        payloads.append(json.loads(request.read()))
        return httpx.Response(200, json={"id": "email-1"})

    async def send() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            sender = ResendEmailSender(
                api_key="resend-secret",
                from_email="PSL <noreply@example.com>",
                http_client=client,
            )
            for build in (build_signup_invite_preview, build_email_verification_preview):
                await sender.send_account_action_email(
                    build(
                        recipient_email="user@example.com",
                        action_url="http://localhost:5173/signup#token=invite-token",
                        expires_at=datetime(2026, 12, 1, 3, 15, tzinfo=UTC),
                    )
                )

    asyncio.run(send())

    invite, verification = payloads
    assert invite["subject"] == "You're invited to PSL"
    assert verification["subject"] == "Verify your PSL account"
    invite_line, invite_rest = invite["text"].split("\n\n", 1)
    verification_line, verification_rest = verification["text"].split("\n\n", 1)
    assert (invite_line, verification_line) == (invite["subject"], verification["subject"])
    assert invite_rest == verification_rest
    invite_line, invite_rest = invite["html"].split("</p>", 1)
    verification_line, verification_rest = verification["html"].split("</p>", 1)
    assert html.unescape(invite_line) == "<p>You're invited to PSL"
    assert verification_line == "<p>Verify your PSL account"
    assert invite_rest == verification_rest


# The sign-in pages say "The link works for 15 minutes." and "Invites work for 7 days." (#752).
def test_link_lifetimes_match_the_sign_in_pages_wording() -> None:
    assert PASSWORD_RESET_TOKEN_TTL == timedelta(minutes=15)
    assert ACCOUNT_INVITE_TOKEN_TTL == timedelta(days=7)


def test_resend_sender_raises_safe_delivery_error_on_failure() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"message": "invalid api key"})

    preview = build_password_reset_preview(
        recipient_email="user@example.com",
        action_url="http://localhost:5173/reset-password?token=raw-reset-token",
        expires_at=datetime(2026, 5, 23, 13, 0, tzinfo=UTC),
    )

    async def send() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            sender = ResendEmailSender(
                api_key="resend-secret",
                from_email="PSL <noreply@example.com>",
                reply_to=None,
                http_client=client,
            )
            await sender.send_account_action_email(preview)

    with pytest.raises(EmailDeliveryError) as exc_info:
        asyncio.run(send())

    assert "raw-reset-token" not in str(exc_info.value)
    assert "invalid api key" not in str(exc_info.value)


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
