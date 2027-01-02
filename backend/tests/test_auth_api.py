from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Coroutine, Generator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, Never, TypeVar, cast
from unittest.mock import ANY

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from starlette.types import Message, Receive, Scope, Send

from app.core.config import Settings, get_settings
from app.core.errors import ApiError, register_exception_handlers
from app.core.security import utc_now
from app.db.session import get_db_session
from app.main import app
from app.modules.audit.models import AuditLog, AuditOutcome
from app.modules.auth import dependencies as auth_dependencies
from app.modules.auth import routes as auth_routes
from app.modules.auth import services as auth_services
from app.modules.auth.dependencies import (
    get_current_auth_context,
    get_email_sender,
    require_verified_user,
)
from app.modules.auth.email import (
    EmailDeliveryError,
    EmailPreview,
    LocalEmailPreviewSender,
    ResendEmailSender,
)
from app.modules.auth.models import AccountActionTokenType, GlobalRole, UserSession
from app.modules.auth.services import (
    AuthenticatedSessionContext,
    AuthenticatedUserContext,
    InvalidCredentialsError,
    LoginResult,
    RegistrationResult,
)
from app.modules.auth.sessions import SESSION_TTL, build_user_session
from app.modules.users.models import User, UserStatus
from tests.support.db_fakes import FakeExecuteResult

_T = TypeVar("_T")


class FakeDb:
    def __init__(self) -> None:
        self.commit_count = 0
        self.rollback_count = 0

    async def commit(self) -> None:
        self.commit_count += 1

    async def rollback(self) -> None:
        self.rollback_count += 1


class CapturingEmailSender:
    def __init__(self) -> None:
        self.sent: list[EmailPreview] = []

    async def send_account_action_email(self, preview: EmailPreview) -> None:
        self.sent.append(preview)


class AuditCapturingDb(FakeDb):
    """Stands in for a session opened by a background task; keeps the rows it is given."""

    def __init__(self) -> None:
        super().__init__()
        self.added: list[object] = []

    def add(self, row: object) -> None:
        self.added.append(row)

    async def flush(self) -> None:
        return None

    async def __aenter__(self) -> AuditCapturingDb:
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        return None


class StoredSessionDb(AuditCapturingDb):
    """Answers the real session check's queries from one stored session and its user."""

    def __init__(self, session: UserSession, user: User) -> None:
        super().__init__()
        self.rows: dict[object, list[object]] = {UserSession: [session], User: [user]}

    async def execute(self, statement: Any) -> FakeExecuteResult:
        # Role and permission lookups find nothing: the checks under test need only these rows.
        return FakeExecuteResult(self.rows.get(statement.column_descriptions[0]["entity"], []))


class FakeAuthRateLimiter:
    def __init__(self) -> None:
        self.attempts: dict[tuple[str, str], int] = {}

    async def enforce(self, request: Any, *, settings: Settings) -> None:
        scope = auth_dependencies._rate_limit_scope(request.url.path)
        if scope is None:
            return

        client_ip = request.client.host if request.client else "unknown-client"
        key = (scope, client_ip)
        attempts = self.attempts.get(key, 0)
        if attempts >= settings.auth_rate_limit_max_attempts:
            raise ApiError(
                status_code=429,
                code="rate_limit_exceeded",
                message="Too many requests. Please try again later.",
            )
        self.attempts[key] = attempts + 1

    async def enforce_login_identifier(self, identifier: str, *, settings: Settings) -> None:
        return None

    async def enforce_trusted_browser_login(self, nonce: str, *, settings: Settings) -> None:
        return None

    async def enforce_password_change(self, user_id: uuid.UUID, *, settings: Settings) -> None:
        return None

    async def allow_password_reset_email(self, email: str, *, settings: Settings) -> bool:
        return True


class CountingRateLimitStore:
    """Stands in for the PostgreSQL counters behind the real PostgresAuthRateLimiter."""

    def __init__(self) -> None:
        self.attempts: dict[tuple[str, str], int] = {}
        self.limits: dict[str, tuple[int, float]] = {}
        self.window_starts: dict[tuple[str, str], float] = {}
        # Seconds; a test moves it forward to let a fixed window expire.
        self.now = 0.0

    async def consume(
        self,
        *,
        scope: str,
        client_key_hash: str,
        max_attempts: int,
        window_seconds: float,
    ) -> bool:
        self.limits[scope] = (max_attempts, window_seconds)
        key = (scope, client_key_hash)
        if key not in self.window_starts or self.now >= self.window_starts[key] + window_seconds:
            self.window_starts[key] = self.now
            self.attempts[key] = 0
        self.attempts[key] += 1
        return self.attempts[key] <= max_attempts


@pytest.mark.parametrize(
    ("path", "expected_scope"),
    [
        ("/api/v1/auth/login", "auth.login"),
        ("/api/v1/auth/register", "auth.register"),
        ("/api/v1/auth/verify-email", "auth.email_verification"),
        ("/api/v1/auth/password-reset/request", "auth.password_reset_request"),
        ("/api/v1/auth/password-reset/confirm", "auth.password_reset_confirm"),
        ("/api/v1/auth/password-change", "auth.password_change"),
        ("/api/v1/sandbox/switch-user", "auth.sandbox_switch_user"),
        ("/api/v1/auth/logout", None),
    ],
)
def test_auth_rate_limit_scopes(path: str, expected_scope: str | None) -> None:
    assert auth_dependencies._rate_limit_scope(path) == expected_scope


def test_production_auth_rate_limiter_requires_shared_key() -> None:
    request = cast(
        Any,
        SimpleNamespace(
            client=SimpleNamespace(host="203.0.113.10"),
            url=SimpleNamespace(path="/api/v1/auth/login"),
        ),
    )

    with pytest.raises(auth_dependencies.AuthRateLimiterUnavailableError):
        auth_dependencies._auth_rate_limit_key(
            request,
            scope="auth.login",
            settings=Settings(
                environment="production",
                audit_correlation_key=SecretStr("test-" + "audit-correlation-key"),
            ),
        )


def test_auth_rate_limiter_shared_store_simulation_is_atomic() -> None:
    settings = Settings(auth_rate_limit_max_attempts=3)

    class SharedStore:
        def __init__(self) -> None:
            self.attempts = 0
            self.lock = asyncio.Lock()

        async def increment_if_allowed(self, *, max_attempts: int) -> None:
            await asyncio.sleep(0)
            async with self.lock:
                if self.attempts >= max_attempts:
                    raise ApiError(
                        status_code=429,
                        code="rate_limit_exceeded",
                        message="Too many requests. Please try again later.",
                    )
                self.attempts += 1

    class LimiterClient:
        def __init__(self, store: SharedStore) -> None:
            self.store = store

        async def enforce(self, *, max_attempts: int) -> bool:
            try:
                await self.store.increment_if_allowed(max_attempts=max_attempts)
            except ApiError:
                return False
            return True

    async def run_concurrent_attempts() -> None:
        store = SharedStore()
        clients = [LimiterClient(store), LimiterClient(store)]
        results = await asyncio.gather(
            *(client.enforce(max_attempts=settings.auth_rate_limit_max_attempts) for client in clients * 4)
        )
        assert sum(results) == settings.auth_rate_limit_max_attempts

    asyncio.run(run_concurrent_attempts())


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    limiter = FakeAuthRateLimiter()
    app.dependency_overrides[auth_dependencies.get_auth_rate_limiter] = lambda: limiter
    yield
    app.dependency_overrides.clear()


def make_user(
    *,
    status: UserStatus = UserStatus.ACTIVE,
    verified: bool = True,
) -> User:
    return User(
        id=uuid.uuid4(),
        email="player@example.com",
        username="player",
        display_name="Player",
        password_hash="$argon2id$hash",
        status=status,
        email_verified_at=datetime(2026, 5, 24, 12, 0, tzinfo=UTC) if verified else None,
    )


def make_session(user_id: uuid.UUID) -> UserSession:
    return UserSession(
        id=uuid.uuid4(),
        user_id=user_id,
        session_token_hash="sha256:session",
        expires_at=datetime(2026, 6, 7, 12, 0, tzinfo=UTC),
    )


def _sets_a_session_cookie(response: Any) -> bool:
    """True when a Set-Cookie header gives the session cookie a value; clearing it doesn't count."""
    prefix = f"{get_settings().session_cookie_name}="
    return any(
        header.startswith(prefix) and header.split(";", 1)[0].removeprefix(prefix).strip('"')
        for header in response.headers.get_list("set-cookie")
    )


def _clears_the_session_cookie(response: Any) -> bool:
    """True when the only Set-Cookie header is logout's clear: empty value, expired now."""
    headers = response.headers.get_list("set-cookie")
    if len(headers) != 1:
        return False
    attributes = headers[0].split("; ")
    return attributes[0] == f'{get_settings().session_cookie_name}=""' and {
        "Max-Age=0",
        "Path=/",
        "HttpOnly",
        "SameSite=lax",
    } <= set(attributes)


def test_register_requires_invite_token() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/register",
        json={
            "username": "Player1",
            "password": "Passw0rd!",
        },
    )

    assert response.status_code == 422
    assert "invite_token" in response.text


def test_register_with_invite_token_returns_verified_user_without_returning_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    sender = CapturingEmailSender()
    user = make_user(status=UserStatus.ACTIVE, verified=True)
    user.username = "Player1"
    user.display_name = None

    async def fake_register_user(*args: object, **kwargs: object) -> RegistrationResult:
        assert args == (fake_db,)
        assert kwargs["username"] == "Player1"
        assert kwargs["invite_token"] == "signup-invite-token"
        return RegistrationResult(user=user, global_roles=(), email_preview=None)

    monkeypatch.setattr(auth_services, "register_user", fake_register_user)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_email_sender] = lambda: sender
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/register",
        json={
            "username": "Player1",
            "password": "Passw0rd!",
            "invite_token": "signup-invite-token",
        },
    )

    assert response.status_code == 201
    assert response.json() == {
        "user": {
            "id": str(user.id),
            "email": "player@example.com",
            "username": "Player1",
            "display_name": None,
            "timezone": None,
            "status": "active",
            "email_verified": True,
            "roles": [],
            "permissions": [],
            "global_roles": [],
        },
        "verification_required": False,
    }
    assert sender.sent == []
    assert "signup-invite-token" not in response.text


def test_register_with_common_password_names_the_policy_failure_and_audits_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    audit_db = AuditCapturingDb()
    invited_user = make_user(status=UserStatus.PENDING_VERIFICATION, verified=False)

    async def fake_find_active_account_action_token(*args: object, **kwargs: object) -> object:
        assert kwargs["raw_token"] == "signup-invite-token"
        return SimpleNamespace(user_id=invited_user.id)

    async def fake_load_user_by_id(*args: object, **kwargs: object) -> User:
        return invited_user

    monkeypatch.setattr(
        auth_services,
        "find_active_account_action_token",
        fake_find_active_account_action_token,
    )
    monkeypatch.setattr(auth_services, "_load_user_by_id", fake_load_user_by_id)
    app.dependency_overrides[get_db_session] = lambda: audit_db
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/register",
        json={
            "username": "Player1",
            "password": "password1234",
            "invite_token": "signup-invite-token",
        },
    )

    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "password_policy_failed"
    # The message names the reason the form shows (#563).
    assert "This password is too common. Choose one that's harder to guess." in error["message"]
    assert "password_common" in error["details"]["policy_error_codes"]
    assert len(audit_db.added) == 1
    audit_row = audit_db.added[0]
    assert isinstance(audit_row, AuditLog)
    assert audit_row.action == "auth.register"
    assert audit_row.outcome is AuditOutcome.FAILED
    assert audit_row.metadata_json["reason"] == "policy_failed"


def test_email_sender_dependency_uses_local_preview_by_default() -> None:
    sender = get_email_sender(Settings(environment="local"))

    assert isinstance(sender, LocalEmailPreviewSender)


@pytest.mark.parametrize("environment", ["local ", " LOCAL"])
def test_an_environment_name_with_spaces_or_capitals_is_still_local(environment: str) -> None:
    # Every other environment check strips and casefolds the name (#422).
    settings = Settings(environment=environment)

    assert isinstance(get_email_sender(settings), LocalEmailPreviewSender)
    assert auth_dependencies.session_cookie_is_secure(settings) is False


def test_email_sender_dependency_uses_resend_when_configured_for_production() -> None:
    sender = get_email_sender(
        Settings(
            environment="production",
            audit_correlation_key=SecretStr("test-" + "audit-correlation-key"),
            email_provider="resend",
            email_from="PSL <noreply@example.com>",
            resend_api_key="resend-secret",
        )
    )

    assert isinstance(sender, ResendEmailSender)


def test_email_sender_dependency_rejects_incomplete_production_config() -> None:
    with pytest.raises(ApiError) as exc_info:
        get_email_sender(
            Settings(
                environment="production",
                audit_correlation_key=SecretStr("test-" + "audit-correlation-key"),
                email_provider="resend",
            )
        )

    assert exc_info.value.status_code == 500
    assert exc_info.value.code == "email_sender_unavailable"


def test_verify_email_returns_verified_user(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_db = FakeDb()
    user = make_user()

    async def fake_verify_email(*args: object, **kwargs: object) -> AuthenticatedUserContext:
        assert args == (fake_db,)
        assert kwargs["raw_token"] == "verification-token-value"
        return AuthenticatedUserContext(user=user, global_roles=())

    monkeypatch.setattr(auth_services, "verify_email", fake_verify_email)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/verify-email",
        json={"token": "verification-token-value"},
    )

    assert response.status_code == 200
    assert response.json()["user"]["status"] == "active"
    assert response.json()["user"]["email_verified"] is True
    assert "verification-token-value" not in response.text


def test_password_reset_request_sends_preview_with_generic_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    sender = CapturingEmailSender()
    preview = EmailPreview(
        recipient_email="player@example.com",
        purpose=AccountActionTokenType.PASSWORD_RESET,
        subject="Reset your PSL password",
        action_url="http://localhost:5173/reset-password?token=raw-reset-token-value",
        expires_at=datetime(2026, 5, 24, 13, 0, tzinfo=UTC),
    )

    async def fake_request_password_reset(*args: object, **kwargs: object) -> EmailPreview:
        assert args == (fake_db,)
        assert kwargs["email"] == "player@example.com"
        assert kwargs["reset_base_url"] == "http://localhost:5173"
        # The service commits the token itself, so no transaction stays open across the send.
        assert kwargs.get("commit", True) is True
        return preview

    monkeypatch.setattr(auth_services, "request_password_reset", fake_request_password_reset)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_email_sender] = lambda: sender
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/password-reset/request",
        json={"email": "Player@Example.com"},
    )

    assert response.status_code == 202
    assert response.json() == {"message": "If an account exists, reset instructions were sent."}
    assert sender.sent == [preview]
    assert fake_db.rollback_count == 0
    assert "raw-reset-token-value" not in response.text


def test_password_reset_request_replies_before_the_email_is_sent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    preview = EmailPreview(
        recipient_email="player@example.com",
        purpose=AccountActionTokenType.PASSWORD_RESET,
        subject="Reset your PSL password",
        action_url="http://localhost:5173/reset-password#token=raw-reset-token-value",
        expires_at=datetime(2026, 5, 24, 13, 0, tzinfo=UTC),
    )
    reply_sent = asyncio.Event()
    sent: list[EmailPreview] = []

    class ReplyGatedEmailSender:
        """Blocks until the reply has gone out, so a route that awaits the send first stalls."""

        async def send_account_action_email(self, preview: EmailPreview) -> None:
            await asyncio.wait_for(reply_sent.wait(), timeout=2)
            sent.append(preview)

    async def reply_recording_app(scope: Scope, receive: Receive, send: Send) -> None:
        async def recording_send(message: Message) -> None:
            await send(message)
            if message["type"] == "http.response.body" and not message.get("more_body", False):
                reply_sent.set()

        await app(scope, receive, recording_send)

    async def fake_request_password_reset(*args: object, **kwargs: object) -> EmailPreview:
        return preview

    monkeypatch.setattr(auth_services, "request_password_reset", fake_request_password_reset)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_email_sender] = lambda: ReplyGatedEmailSender()
    client = TestClient(reply_recording_app)

    response = client.post(
        "/api/v1/auth/password-reset/request",
        json={"email": "player@example.com"},
    )

    assert response.status_code == 202
    assert response.json() == {"message": "If an account exists, reset instructions were sent."}
    assert sent == [preview]


def test_password_reset_request_logs_and_audits_a_failed_send_without_changing_the_reply(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    class FailingEmailSender:
        async def send_account_action_email(self, preview: EmailPreview) -> None:
            raise EmailDeliveryError()

    fake_db = FakeDb()
    audit_db = AuditCapturingDb()
    preview = EmailPreview(
        recipient_email="player@example.com",
        purpose=AccountActionTokenType.PASSWORD_RESET,
        subject="Reset your PSL password",
        action_url="http://localhost:5173/reset-password?token=raw-reset-token-value",
        expires_at=datetime(2026, 5, 24, 13, 0, tzinfo=UTC),
    )

    async def fake_request_password_reset(*args: object, **kwargs: object) -> EmailPreview:
        return preview

    monkeypatch.setattr(auth_services, "request_password_reset", fake_request_password_reset)
    # The send runs after the reply, so it audits through a session of its own.
    monkeypatch.setattr(auth_routes, "get_sessionmaker", lambda: lambda: audit_db)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_email_sender] = lambda: FailingEmailSender()
    client = TestClient(app)

    with caplog.at_level(logging.WARNING, logger=auth_routes.__name__):
        response = client.post(
            "/api/v1/auth/password-reset/request",
            json={"email": "player@example.com"},
            headers={"x-request-id": "reset-request-1"},
        )

    assert response.status_code == 202
    assert response.json() == {"message": "If an account exists, reset instructions were sent."}
    assert "raw-reset-token-value" not in response.text
    # The committed token is kept; unused, it expires.
    assert fake_db.rollback_count == 0
    assert len(audit_db.added) == 1
    audit_row = audit_db.added[0]
    assert isinstance(audit_row, AuditLog)
    assert audit_row.action == "auth.password_reset.email_failed"
    assert audit_row.outcome is AuditOutcome.FAILED
    assert audit_row.request_id == "reset-request-1"
    assert audit_row.metadata_json == {}
    assert audit_db.commit_count == 1
    assert "Password reset email delivery failed." in caplog.text
    assert "player@example.com" not in caplog.text
    assert "raw-reset-token-value" not in caplog.text


def test_password_reset_request_unknown_email_keeps_generic_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    sender = CapturingEmailSender()

    async def fake_request_password_reset(*args: object, **kwargs: object) -> None:
        assert kwargs["email"] == "missing@example.com"
        return None

    monkeypatch.setattr(auth_services, "request_password_reset", fake_request_password_reset)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_email_sender] = lambda: sender
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/password-reset/request",
        json={"email": "missing@example.com"},
    )

    assert response.status_code == 202
    assert response.json() == {"message": "If an account exists, reset instructions were sent."}
    assert sender.sent == []


def test_password_reset_confirm_submits_token_without_returning_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    seen: dict[str, object] = {}

    async def fake_reset_password_with_token(
        *args: object, **kwargs: object
    ) -> tuple[uuid.UUID, str]:
        assert args == (fake_db,)
        seen.update(kwargs)
        return uuid.uuid4(), "$argon2id$new-hash"

    monkeypatch.setattr(auth_services, "reset_password_with_token", fake_reset_password_with_token)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/password-reset/confirm",
        json={"token": "raw-reset-token-value", "password": "Passw0rd!"},
    )

    assert response.status_code == 200
    assert response.json() == {"message": "Password reset."}
    assert seen["raw_token"] == "raw-reset-token-value"
    assert seen["password"] == "Passw0rd!"
    assert "raw-reset-token-value" not in response.text


def test_password_change_requires_current_password_for_verified_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    context = AuthenticatedSessionContext(user=user, global_roles=(GlobalRole.ADMIN,))
    seen: dict[str, object] = {}

    async def fake_change_password(*args: object, **kwargs: object) -> str:
        assert args == (fake_db,)
        seen.update(kwargs)
        return "$argon2id$new-hash"

    monkeypatch.setattr(auth_services, "change_password", fake_change_password)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: context
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/password-change",
        json={
            "current_password": "Current1!",
            "new_password": "Passw0rd!",
        },
    )

    assert response.status_code == 200
    assert response.json() == {"message": "Password changed."}
    assert seen["user_id"] == user.id
    assert seen["current_password"] == "Current1!"
    assert seen["new_password"] == "Passw0rd!"


def test_login_sets_httponly_lax_cookie_without_secure_in_local(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Also the guard for the 16 KiB auth body limit (#388, D-092): a normal sign-in gets through.
    fake_db = FakeDb()
    user = make_user()
    session = make_session(user.id)

    async def fake_login_user(*args: object, **kwargs: object) -> LoginResult:
        assert args == (fake_db,)
        assert kwargs["identifier"] == "player@example.com"
        return LoginResult(
            user=user,
            global_roles=(GlobalRole.ADMIN,),
            session=session,
            raw_session_token="raw-session-token",
            session_expires_at=session.expires_at,
        )

    monkeypatch.setattr(auth_services, "login_user", fake_login_user)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/login",
        json={
            "identifier": "Player@Example.com",
            "password": "Passw0rd!",
        },
    )

    assert response.status_code == 200
    assert response.json()["user"]["global_roles"] == ["admin"]
    assert response.json()["user"]["roles"] == ["admin"]
    assert response.json()["user"]["permissions"] == []
    assert "raw-session-token" not in response.text
    set_cookie = response.headers["set-cookie"]
    assert "psl_session=raw-session-token" in set_cookie
    assert "HttpOnly" in set_cookie
    assert "SameSite=lax" in set_cookie
    assert "Secure" not in set_cookie


def test_login_uses_secure_cookie_outside_local_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    session = make_session(user.id)

    async def fake_login_user(*args: object, **kwargs: object) -> LoginResult:
        return LoginResult(
            user=user,
            global_roles=(),
            session=session,
            raw_session_token="raw-session-token",
            session_expires_at=session.expires_at,
        )

    monkeypatch.setattr(auth_services, "login_user", fake_login_user)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings(
        environment="production",
        audit_correlation_key=SecretStr("test-" + "audit-correlation-key"),
    )
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/login",
        json={
            "identifier": "player@example.com",
            "password": "Passw0rd!",
        },
    )

    assert response.status_code == 200
    assert "Secure" in response.headers["set-cookie"]
    # Outside local environments no rate-limit key means no trusted-browser cookie (#387).
    assert _TRUSTED_BROWSER_COOKIE not in response.headers["set-cookie"]


def test_login_failure_is_generic_and_does_not_set_cookie(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()

    async def fake_login_user(*args: object, **kwargs: object) -> LoginResult:
        raise InvalidCredentialsError()

    monkeypatch.setattr(auth_services, "login_user", fake_login_user)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/login",
        json={
            "identifier": "missing@example.com",
            "password": "Wrong1!",
        },
    )

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "invalid_credentials",
            "message": "Invalid email/username or password.",
            "request_id": ANY,
        }
    }
    assert "set-cookie" not in response.headers


def test_auth_rate_limiter_backend_failure_returns_safe_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    calls = 0

    async def fake_login_user(*args: object, **kwargs: object) -> LoginResult:
        nonlocal calls
        calls += 1
        raise InvalidCredentialsError()

    async def fail_enforce(*args: object, **kwargs: object) -> None:
        raise auth_dependencies.AuthRateLimiterUnavailableError()

    monkeypatch.setattr(auth_services, "login_user", fake_login_user)
    monkeypatch.setattr(auth_dependencies, "_enforce_auth_rate_limit", fail_enforce)
    app.dependency_overrides.pop(auth_dependencies.get_auth_rate_limiter)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    client = TestClient(app, raise_server_exceptions=False)

    response = client.post(
        "/api/v1/auth/login",
        json={
            "identifier": "missing@example.com",
            "password": "Wrong1!",
        },
    )

    assert response.status_code == 503
    assert response.json() == {
        "error": {
            "code": "auth_rate_limiter_unavailable",
            "message": "Authentication is temporarily unavailable.",
            "request_id": ANY,
        }
    }
    assert calls == 0


def test_login_rate_limit_uses_configured_attempt_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    calls = 0

    async def fake_login_user(*args: object, **kwargs: object) -> LoginResult:
        nonlocal calls
        calls += 1
        raise InvalidCredentialsError()

    monkeypatch.setattr(auth_services, "login_user", fake_login_user)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_settings] = lambda: Settings(auth_rate_limit_max_attempts=1)
    client = TestClient(app)
    payload = {
        "identifier": "missing@example.com",
        "password": "Wrong1!",
    }

    response = client.post("/api/v1/auth/login", json=payload)
    assert response.status_code == 401

    response = client.post("/api/v1/auth/login", json=payload)

    assert response.status_code == 429
    assert response.json() == {
        "error": {
            "code": "rate_limit_exceeded",
            "message": "Too many requests. Please try again later.",
            "request_id": ANY,
        }
    }
    assert calls == 1


_RATE_LIMITED = {
    "error": {
        "code": "rate_limit_exceeded",
        "message": "Too many requests. Please try again later.",
        "request_id": ANY,
    }
}


@pytest.fixture
def rate_limit_counters(monkeypatch: pytest.MonkeyPatch) -> CountingRateLimitStore:
    """The real limiter (both counters) over in-memory counters instead of PostgreSQL."""
    store = CountingRateLimitStore()
    monkeypatch.setattr(auth_dependencies, "consume_rate_limit", store.consume)
    app.dependency_overrides.pop(auth_dependencies.get_auth_rate_limiter)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    return store


def _count_login_calls(monkeypatch: pytest.MonkeyPatch, *, succeed: bool = False) -> list[str]:
    identifiers: list[str] = []
    user = make_user()
    session = make_session(user.id)

    async def fake_login_user(*args: object, **kwargs: object) -> LoginResult:
        identifiers.append(str(kwargs["identifier"]))
        if not succeed:
            raise InvalidCredentialsError()
        return LoginResult(
            user=user,
            global_roles=(),
            session=session,
            raw_session_token="session-token",
            session_expires_at=session.expires_at,
        )

    monkeypatch.setattr(auth_services, "login_user", fake_login_user)
    return identifiers


def _login_from(address: str, identifier: str) -> Any:
    client = TestClient(app, client=(address, 50000))
    return client.post(
        "/api/v1/auth/login",
        json={"identifier": identifier, "password": "guess-Passw0rd!"},
    )


@pytest.mark.parametrize(
    ("identifier", "succeed", "status_code"),
    [("player@example.com", True, 200), ("missing@example.com", False, 401)],
    ids=["real-account-signing-in", "unknown-identifier"],
)
def test_login_identifier_limit_applies_from_every_address(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
    identifier: str,
    succeed: bool,
    status_code: int,
) -> None:
    calls = _count_login_calls(monkeypatch, succeed=succeed)

    for attempt in range(10):
        assert _login_from(f"203.0.113.{attempt}", identifier).status_code == status_code

    response = _login_from("198.51.100.7", identifier)

    assert response.status_code == 429
    assert response.json() == _RATE_LIMITED
    assert "set-cookie" not in response.headers
    assert len(calls) == 10
    assert rate_limit_counters.limits["auth.login_identifier"] == (10, 15 * 60)
    assert all(
        identifier not in client_key_hash for _, client_key_hash in rate_limit_counters.attempts
    )


def test_login_identifier_limit_ignores_case_and_surrounding_spaces(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
) -> None:
    calls = _count_login_calls(monkeypatch)
    spellings = ["Alice", "alice", " ALICE "] * 3 + ["aLiCe"]

    for attempt, identifier in enumerate(spellings):
        assert _login_from(f"203.0.113.{attempt}", identifier).status_code == 401

    response = _login_from("198.51.100.7", "alice")

    assert response.status_code == 429
    assert response.json() == _RATE_LIMITED
    assert len(calls) == 10


def test_other_identifiers_from_the_same_address_see_only_the_address_limit(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
) -> None:
    calls = _count_login_calls(monkeypatch)
    app.dependency_overrides[get_settings] = lambda: Settings(auth_rate_limit_max_attempts=12)
    address = "203.0.113.20"

    for _ in range(10):
        assert _login_from(address, "alice").status_code == 401
    assert _login_from(address, "alice").status_code == 429

    assert _login_from(address, "bobby").status_code == 401
    response = _login_from(address, "carol")

    assert response.status_code == 429
    assert response.json() == _RATE_LIMITED
    assert calls == ["alice"] * 10 + ["bobby"]


def test_login_identifier_limiter_failure_fails_closed(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
) -> None:
    calls = _count_login_calls(monkeypatch)

    async def fail_identifier_counter(*, scope: str, **kwargs: Any) -> bool:
        if scope == "auth.login_identifier":
            raise auth_dependencies.AuthRateLimiterUnavailableError()
        return await rate_limit_counters.consume(scope=scope, **kwargs)

    monkeypatch.setattr(auth_dependencies, "consume_rate_limit", fail_identifier_counter)

    response = _login_from("203.0.113.30", "alice")

    assert response.status_code == 503
    assert response.json() == {
        "error": {
            "code": "auth_rate_limiter_unavailable",
            "message": "Authentication is temporarily unavailable.",
            "request_id": ANY,
        }
    }
    assert calls == []


def _count_password_change_calls(
    monkeypatch: pytest.MonkeyPatch, *, succeed: bool = False
) -> tuple[User, list[str]]:
    """Signs `player` in and fakes the service: the current passwords it was asked to check."""
    player = make_user()
    checked: list[str] = []

    async def fake_change_password(*args: object, **kwargs: object) -> str:
        checked.append(str(kwargs["current_password"]))
        if not succeed:
            raise InvalidCredentialsError()
        return "$argon2id$new-hash"

    monkeypatch.setattr(auth_services, "change_password", fake_change_password)
    app.dependency_overrides[require_verified_user] = lambda: AuthenticatedSessionContext(
        user=player, global_roles=()
    )
    return player, checked


def _change_password_from(address: str) -> Any:
    client = TestClient(app, client=(address, 50000))
    return client.post(
        "/api/v1/auth/password-change",
        json={"current_password": "guess-Passw0rd!", "new_password": "new-Passw0rd!"},
    )


@pytest.mark.parametrize(
    "send",
    [
        lambda attempt: _change_password_from(f"203.0.113.{attempt}"),
        lambda attempt: _change_password_from("198.51.100.20"),
        lambda attempt: _login_from(f"203.0.113.{attempt}", "alice"),
    ],
    ids=["password-change-from-30-addresses", "password-change-from-one-address", "sign-in"],
)
def test_thirty_wrong_passwords_for_one_account_get_ten_checked_then_429(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
    send: Any,
) -> None:
    _, checked = _count_password_change_calls(monkeypatch)
    signed_in = _count_login_calls(monkeypatch)

    responses = [send(attempt) for attempt in range(30)]

    assert [response.status_code for response in responses] == [401] * 10 + [429] * 20
    assert all(response.json() == _RATE_LIMITED for response in responses[10:])
    assert len(checked) + len(signed_in) == 10


def test_every_password_change_spends_the_accounts_own_count_keyed_on_the_hmac_of_its_id(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
) -> None:
    player, _ = _count_password_change_calls(monkeypatch, succeed=True)

    assert _change_password_from("203.0.113.40").status_code == 200

    assert rate_limit_counters.limits["auth.password_change_user"] == (10, 15 * 60)
    assert {
        key for scope, key in rate_limit_counters.attempts if scope == "auth.password_change_user"
    } == {
        auth_dependencies.rate_limit_client_key(
            str(player.id),
            purpose="auth.password_change_user-rate-limit-user",
            settings=get_settings(),
        )
    }
    assert all(str(player.id) not in key for _, key in rate_limit_counters.attempts)


def test_password_change_account_counter_failure_fails_closed(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
) -> None:
    _, checked = _count_password_change_calls(monkeypatch)

    async def fail_account_counter(*, scope: str, **kwargs: Any) -> bool:
        if scope == "auth.password_change_user":
            raise auth_dependencies.AuthRateLimiterUnavailableError()
        return await rate_limit_counters.consume(scope=scope, **kwargs)

    monkeypatch.setattr(auth_dependencies, "consume_rate_limit", fail_account_counter)

    response = _change_password_from("203.0.113.41")

    assert response.status_code == 503
    assert response.json() == {
        "error": {
            "code": "auth_rate_limiter_unavailable",
            "message": "Authentication is temporarily unavailable.",
            "request_id": ANY,
        }
    }
    assert checked == []


_RESET_REPLY = {"message": "If an account exists, reset instructions were sent."}
_RESET_EMAIL = "player@example.com"


def _count_reset_calls(
    monkeypatch: pytest.MonkeyPatch, *, account_exists: bool = True
) -> tuple[list[str], CapturingEmailSender]:
    """Fakes the reset service: the emails it was asked for, and the sender of its links."""
    emails: list[str] = []
    sender = CapturingEmailSender()

    async def fake_request_password_reset(*args: object, **kwargs: object) -> EmailPreview | None:
        emails.append(str(kwargs["email"]))
        if not account_exists:
            return None
        return EmailPreview(
            recipient_email=_RESET_EMAIL,
            purpose=AccountActionTokenType.PASSWORD_RESET,
            subject="Reset your PSL password",
            action_url=f"http://localhost:5173/reset-password#link-{len(emails)}",
            expires_at=datetime(2026, 5, 24, 13, 0, tzinfo=UTC),
        )

    monkeypatch.setattr(auth_services, "request_password_reset", fake_request_password_reset)
    app.dependency_overrides[get_email_sender] = lambda: sender
    return emails, sender


def _request_reset_from(address: str, email: str = _RESET_EMAIL) -> Any:
    client = TestClient(app, client=(address, 50000))
    return client.post("/api/v1/auth/password-reset/request", json={"email": email})


@pytest.mark.parametrize("account_exists", [True, False], ids=["real-account", "unknown-email"])
def test_password_reset_email_limit_applies_from_every_address(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
    account_exists: bool,
) -> None:
    emails, sender = _count_reset_calls(monkeypatch, account_exists=account_exists)

    responses = [_request_reset_from(f"203.0.113.{attempt}") for attempt in range(4)]

    assert [response.status_code for response in responses] == [202] * 4
    assert [response.json() for response in responses] == [_RESET_REPLY] * 4
    # The fourth never reaches the service, so it doesn't revoke the third link.
    assert emails == [_RESET_EMAIL] * 3
    expected_links = [f"http://localhost:5173/reset-password#link-{n}" for n in (1, 2, 3)]
    assert [preview.action_url for preview in sender.sent] == (
        expected_links if account_exists else []
    )
    assert rate_limit_counters.limits["auth.password_reset_email"] == (3, 15 * 60)
    # The only per-email count (#631, D-188): no daily cap a stranger could use up.
    email_scopes = {scope for scope in rate_limit_counters.limits if "email" in scope}
    assert email_scopes == {"auth.password_reset_email"}


def test_password_reset_email_limit_has_no_daily_cap(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
) -> None:
    """Spent requests never add up to a daily cap (#631, D-188), so the member's own request
    still sends a link after someone else has spent every 15-minute window."""
    emails, sender = _count_reset_calls(monkeypatch)
    attempt = 0
    # Five 15-minute windows of 4 requests, well inside 24 hours: 3 sent and 1 refused in each.
    for window in range(1, 6):
        for _ in range(4):
            response = _request_reset_from(f"203.0.113.{attempt}")
            assert (response.status_code, response.json()) == (202, _RESET_REPLY)
            attempt += 1
        assert len(emails) == len(sender.sent) == 3 * window
        rate_limit_counters.now += 15 * 60

    assert len(sender.sent) == 15


def test_password_reset_email_limit_keys_on_the_hmac_of_the_normalised_email(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
) -> None:
    emails, _ = _count_reset_calls(monkeypatch)
    spellings = ["Player@Example.com", " player@example.com ", "PLAYER@EXAMPLE.COM", _RESET_EMAIL]

    for attempt, email in enumerate(spellings):
        assert _request_reset_from(f"203.0.113.{attempt}", email).status_code == 202

    assert len(emails) == 3
    email_keys = {
        key
        for scope, key in rate_limit_counters.attempts
        if scope.startswith("auth.password_reset_email")
    }
    assert email_keys == {
        auth_dependencies.rate_limit_client_key(
            _RESET_EMAIL,
            purpose="auth.password_reset_email-rate-limit-email",
            settings=get_settings(),
        )
    }
    assert all(_RESET_EMAIL not in key.casefold() for key in email_keys)


def test_password_reset_email_limiter_failure_fails_closed(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
) -> None:
    emails, sender = _count_reset_calls(monkeypatch)

    async def fail_email_counter(*, scope: str, **kwargs: Any) -> bool:
        if scope == "auth.password_reset_email":
            raise auth_dependencies.AuthRateLimiterUnavailableError()
        return await rate_limit_counters.consume(scope=scope, **kwargs)

    monkeypatch.setattr(auth_dependencies, "consume_rate_limit", fail_email_counter)

    response = _request_reset_from("203.0.113.30")

    assert response.status_code == 503
    assert response.json() == {
        "error": {
            "code": "auth_rate_limiter_unavailable",
            "message": "Authentication is temporarily unavailable.",
            "request_id": ANY,
        }
    }
    assert emails == []
    assert sender.sent == []


_PASSWORD = "right-Passw0rd!"
_TRUSTED_BROWSER_COOKIE = "psl_trusted_browser"


def _two_accounts(monkeypatch: pytest.MonkeyPatch, player: User | None = None) -> list[str]:
    """login_user and the account lookup over `player` and `rival`; returns the lookups made."""
    player = make_user() if player is None else player
    rival = make_user()
    rival.email, rival.username = "rival@example.com", "rival"
    accounts = {name: user for user in (player, rival) for name in (user.email, user.username)}
    lookups: list[str] = []

    async def fake_login_user(*args: object, **kwargs: object) -> LoginResult:
        user = accounts.get(str(kwargs["identifier"]))
        if user is None or kwargs["password"] != _PASSWORD:
            raise InvalidCredentialsError()
        session = make_session(user.id)
        return LoginResult(
            user=user,
            global_roles=(),
            session=session,
            raw_session_token="session-token",
            session_expires_at=session.expires_at,
        )

    async def fake_account(db: object, *, identifier: str) -> tuple[uuid.UUID, str] | None:
        lookups.append(identifier)
        user = accounts.get(identifier)
        return (user.id, user.password_hash) if user is not None else None

    monkeypatch.setattr(auth_services, "login_user", fake_login_user)
    monkeypatch.setattr(
        auth_services, "user_id_and_password_hash_for_login_identifier", fake_account
    )
    return lookups


def _browser(address: str, cookie: str | None = None) -> TestClient:
    cookies = {_TRUSTED_BROWSER_COOKIE: cookie} if cookie is not None else None
    return TestClient(
        app,
        client=(address, 50000),
        cookies=cookies,
        headers={"origin": "http://testserver"},
    )


def _sign_in(browser: TestClient, identifier: str, password: str = _PASSWORD) -> Any:
    return browser.post(
        "/api/v1/auth/login", json={"identifier": identifier, "password": password}
    )


def _issued_cookie(identifier: str) -> str:
    browser = _browser("192.0.2.1")
    assert _sign_in(browser, identifier).status_code == 200
    cookie = browser.cookies.get(_TRUSTED_BROWSER_COOKIE)
    assert cookie
    return str(cookie)


def _lock_out(identifier: str) -> None:
    """Guess wrong from fresh addresses until the shared per-account count is used up."""
    for attempt in range(11):
        if _login_from(f"203.0.113.{attempt}", identifier).status_code == 429:
            return
    pytest.fail("the shared count never ran out")


def _spent(counters: CountingRateLimitStore, scope: str) -> int:
    return sum(count for (counted, _), count in counters.attempts.items() if counted == scope)


def test_a_trusted_browser_signs_in_while_its_account_name_is_locked_out(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
) -> None:
    lookups = _two_accounts(monkeypatch)
    browser = _browser("198.51.100.1")
    assert _sign_in(browser, "player").status_code == 200
    assert lookups == []

    _lock_out("player")
    stranger = _sign_in(_browser("198.51.100.2"), "player")
    trusted = _sign_in(browser, "player")

    assert stranger.status_code == 429
    assert stranger.json() == _RATE_LIMITED
    assert trusted.status_code == 200
    assert lookups == ["player"]
    assert _spent(rate_limit_counters, "auth.login_trusted_browser") == 1
    assert rate_limit_counters.limits["auth.login_trusted_browser"] == (10, 15 * 60)


@pytest.mark.parametrize(
    "case", ["other-account", "swapped-user-id", "tampered-signature", "malformed"]
)
def test_a_cookie_for_another_account_or_a_forged_one_gives_no_extra_attempts(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
    case: str,
) -> None:
    _two_accounts(monkeypatch)
    player_cookie = _issued_cookie("player")
    rival_cookie = _issued_cookie("rival")
    player_id = player_cookie.split(".")[0]
    _, rival_nonce, rival_signature = rival_cookie.split(".")
    last = "0" if player_cookie[-1] != "0" else "1"
    cookie = {
        "other-account": rival_cookie,
        "swapped-user-id": f"{player_id}.{rival_nonce}.{rival_signature}",
        "tampered-signature": player_cookie[:-1] + last,
        "malformed": "not-a-trusted-browser-cookie",
    }[case]
    _lock_out("player")

    response = _sign_in(_browser("198.51.100.3", cookie), "player")

    assert response.status_code == 429
    assert response.json() == _RATE_LIMITED
    assert _spent(rate_limit_counters, "auth.login_trusted_browser") == 0


def test_a_trusted_browser_has_its_own_limit_and_never_falls_back_to_the_shared_count(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
) -> None:
    _two_accounts(monkeypatch)
    app.dependency_overrides[get_settings] = lambda: Settings(auth_rate_limit_max_attempts=50)
    browser = _browser("198.51.100.4")
    assert _sign_in(browser, "player").status_code == 200
    cookie = browser.cookies.get(_TRUSTED_BROWSER_COOKIE)

    for _ in range(10):
        assert _sign_in(browser, "player", "guess-Passw0rd!").status_code == 401
    response = _sign_in(browser, "player")

    assert response.status_code == 429
    assert response.json() == _RATE_LIMITED
    assert browser.cookies.get(_TRUSTED_BROWSER_COOKIE) == cookie
    assert _spent(rate_limit_counters, "auth.login_trusted_browser") == 11
    assert _spent(rate_limit_counters, "auth.login_identifier") == 1
    assert all(
        cookie.split(".")[1] not in client_key_hash
        for _, client_key_hash in rate_limit_counters.attempts
    )


@pytest.mark.parametrize("identifier", ["rival", "missing"])
def test_a_trusted_browser_gets_the_shared_429_for_real_and_unknown_accounts(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
    identifier: str,
) -> None:
    _two_accounts(monkeypatch)
    cookie = _issued_cookie("player")
    _lock_out(identifier)

    response = _sign_in(_browser("198.51.100.5", cookie), identifier)

    assert response.status_code == 429
    assert response.json() == _RATE_LIMITED
    assert _spent(rate_limit_counters, "auth.login_trusted_browser") == 0


def test_a_trusted_browser_counter_failure_fails_closed(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
) -> None:
    _two_accounts(monkeypatch)
    cookie = _issued_cookie("player")

    async def fail_trusted_counter(*, scope: str, **kwargs: Any) -> bool:
        if scope == "auth.login_trusted_browser":
            raise auth_dependencies.AuthRateLimiterUnavailableError()
        return await rate_limit_counters.consume(scope=scope, **kwargs)

    monkeypatch.setattr(auth_dependencies, "consume_rate_limit", fail_trusted_counter)

    response = _sign_in(_browser("198.51.100.7", cookie), "player")

    assert response.status_code == 503
    assert response.json() == {
        "error": {
            "code": "auth_rate_limiter_unavailable",
            "message": "Authentication is temporarily unavailable.",
            "request_id": ANY,
        }
    }
    assert "set-cookie" not in response.headers


@pytest.mark.parametrize(("environment", "secure"), [("local", False), ("production", True)])
def test_a_successful_sign_in_sets_and_renews_the_trusted_browser_cookie(
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
    secure: bool,
) -> None:
    _two_accounts(monkeypatch)
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[get_settings] = lambda: Settings(
        environment=environment,
        audit_correlation_key=SecretStr("test-" + "audit-correlation-key"),
        auth_rate_limit_key="unit-test-auth-rate-limit-key",
    )
    browser = _browser("198.51.100.6")

    issued = [
        next(
            header
            for header in _sign_in(browser, "player").headers.get_list("set-cookie")
            if header.startswith(f"{_TRUSTED_BROWSER_COOKIE}=")
        )
        for _ in range(2)
    ]

    for header in issued:
        attributes = {part.strip().casefold() for part in header.split(";")[1:]}
        assert {"httponly", "samesite=strict", "path=/api/v1/auth", "max-age=31536000"} <= (
            attributes
        )
        assert ("secure" in attributes) is secure
        assert "domain" not in {attribute.split("=")[0] for attribute in attributes}
    assert issued[0].split(";")[0] != issued[1].split(";")[0]
    assert _sign_in(browser, "player", "guess-Passw0rd!").headers.get("set-cookie") is None


_NEW_PASSWORD_HASH = "$argon2id$new-hash"


def _reset_or_change_password(
    monkeypatch: pytest.MonkeyPatch, browser: TestClient, player: User, password_flow: str
) -> Any:
    """`browser` resets or changes `player`'s password; the service stores a new hash."""

    async def store_a_new_password_hash(*args: object, **kwargs: object) -> object:
        player.password_hash = _NEW_PASSWORD_HASH  # what both real services store
        return (player.id, player.password_hash) if password_flow == "reset" else _NEW_PASSWORD_HASH

    if password_flow == "reset":
        monkeypatch.setattr(auth_services, "reset_password_with_token", store_a_new_password_hash)
        return browser.post(
            "/api/v1/auth/password-reset/confirm",
            json={"token": "reset-token-from-email", "password": _PASSWORD},
        )
    monkeypatch.setattr(auth_services, "change_password", store_a_new_password_hash)
    app.dependency_overrides[require_verified_user] = lambda: AuthenticatedSessionContext(
        user=player, global_roles=()
    )
    return browser.post(
        "/api/v1/auth/password-change",
        json={"current_password": _PASSWORD, "new_password": _PASSWORD},
    )


@pytest.mark.parametrize("password_flow", ["reset", "change"])
def test_a_password_reset_or_change_sets_a_trusted_browser_cookie_for_the_new_password(
    monkeypatch: pytest.MonkeyPatch,
    password_flow: str,
) -> None:
    player = make_user()
    settings = Settings(auth_rate_limit_key="unit-test-auth-rate-limit-key")
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    app.dependency_overrides[get_settings] = lambda: settings

    response = _reset_or_change_password(
        monkeypatch, _browser("198.51.100.11"), player, password_flow
    )

    assert response.status_code == 200
    issued = "".join(
        header.split(";")[0].removeprefix(f"{_TRUSTED_BROWSER_COOKIE}=")
        for header in response.headers.get_list("set-cookie")
        if header.startswith(f"{_TRUSTED_BROWSER_COOKIE}=")
    )
    assert issued, "no trusted-browser cookie was set"
    user_id, nonce, signature = issued.split(".")
    assert user_id == str(player.id)
    assert signature == auth_dependencies._trusted_browser_signature(
        user_id, nonce, _NEW_PASSWORD_HASH, settings=settings
    )


@pytest.mark.parametrize("password_flow", ["reset", "change"])
def test_a_password_reset_or_change_ends_older_trusted_cookies_and_keeps_its_own_browser_trusted(
    monkeypatch: pytest.MonkeyPatch,
    rate_limit_counters: CountingRateLimitStore,
    password_flow: str,
) -> None:
    player = make_user()
    _two_accounts(monkeypatch, player)
    issued_before = _issued_cookie("player")
    flow = _browser("198.51.100.8")

    assert _reset_or_change_password(monkeypatch, flow, player, password_flow).status_code == 200
    assert flow.cookies.get(_TRUSTED_BROWSER_COOKIE)
    _lock_out("player")

    stale = _sign_in(_browser("198.51.100.9", issued_before), "player")
    assert stale.status_code == 429
    assert stale.json() == _RATE_LIMITED
    assert _spent(rate_limit_counters, "auth.login_trusted_browser") == 0

    assert _sign_in(flow, "player").status_code == 200
    assert _spent(rate_limit_counters, "auth.login_trusted_browser") == 1


def test_register_rate_limit_blocks_repeated_attempts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    sender = CapturingEmailSender()
    user = make_user(status=UserStatus.PENDING_VERIFICATION, verified=False)
    preview = EmailPreview(
        recipient_email=user.email,
        purpose=AccountActionTokenType.EMAIL_VERIFICATION,
        subject="Verify your PSL account",
        action_url="http://localhost:5173/verify-email?token=raw-token",
        expires_at=datetime(2026, 5, 24, 13, 0, tzinfo=UTC),
    )
    calls = 0

    async def fake_register_user(*args: object, **kwargs: object) -> RegistrationResult:
        nonlocal calls
        calls += 1
        return RegistrationResult(user=user, global_roles=(), email_preview=preview)

    monkeypatch.setattr(auth_services, "register_user", fake_register_user)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_email_sender] = lambda: sender
    client = TestClient(app)
    limit = Settings().auth_rate_limit_max_attempts
    payload = {
        "email": "player@example.com",
        "username": "player",
        "display_name": "Player",
        "password": "Passw0rd!",
        "invite_token": "signup-invite-token",
    }

    for _ in range(limit):
        response = client.post("/api/v1/auth/register", json=payload)
        assert response.status_code == 201

    response = client.post("/api/v1/auth/register", json=payload)

    assert response.status_code == 429
    assert response.json()["error"]["code"] == "rate_limit_exceeded"
    assert calls == limit


def test_verify_email_rate_limit_blocks_repeated_attempts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    calls = 0

    async def fake_verify_email(*args: object, **kwargs: object) -> AuthenticatedUserContext:
        nonlocal calls
        calls += 1
        return AuthenticatedUserContext(user=user, global_roles=())

    monkeypatch.setattr(auth_services, "verify_email", fake_verify_email)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    client = TestClient(app)
    limit = Settings().auth_rate_limit_max_attempts
    payload = {"token": "verification-token-value"}

    for _ in range(limit):
        response = client.post("/api/v1/auth/verify-email", json=payload)
        assert response.status_code == 200

    response = client.post("/api/v1/auth/verify-email", json=payload)

    assert response.status_code == 429
    assert response.json()["error"]["code"] == "rate_limit_exceeded"
    assert calls == limit


def test_auth_error_response_uses_same_sanitized_request_id_as_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    raw_request_id = "bad request id " + ("x" * 300)
    context_request_ids: list[str | None] = []

    async def fake_login_user(*args: object, **kwargs: object) -> LoginResult:
        request_context = cast(auth_services.AuthRequestContext, kwargs["request_context"])
        context_request_ids.append(request_context.request_id)
        raise InvalidCredentialsError()

    monkeypatch.setattr(auth_services, "login_user", fake_login_user)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/login",
        headers={"X-Request-ID": raw_request_id},
        json={
            "identifier": "missing@example.com",
            "password": "Wrong1!",
        },
    )

    assert response.status_code == 401
    assert context_request_ids[0] is not None
    assert context_request_ids[0] != raw_request_id
    assert len(context_request_ids[0]) <= 120
    assert response.json()["error"]["request_id"] == context_request_ids[0]


def test_login_rejects_blank_identifier() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/login",
        json={
            "identifier": "   ",
            "password": "Passw0rd!",
        },
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_logout_revokes_session_when_cookie_exists_and_clears_cookie(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    revoked_tokens: list[str] = []

    async def fake_logout_user_session(*args: object, **kwargs: object) -> bool:
        assert args == (fake_db,)
        revoked_tokens.append(str(kwargs["raw_session_token"]))
        return True

    monkeypatch.setattr(
        auth_services,
        "logout_user_session",
        fake_logout_user_session,
    )
    app.dependency_overrides[get_db_session] = lambda: fake_db
    client = TestClient(app)
    client.cookies.set("psl_session", "raw-session-token")

    response = client.post(
        "/api/v1/auth/logout",
        headers={"Origin": "http://testserver"},
    )

    assert response.status_code == 204
    assert revoked_tokens == ["raw-session-token"]
    set_cookie = response.headers["set-cookie"]
    assert "psl_session=" in set_cookie
    assert "Max-Age=0" in set_cookie


def test_me_returns_pending_user_for_frontend_verification_routing() -> None:
    user = make_user(status=UserStatus.PENDING_VERIFICATION, verified=False)
    context = AuthenticatedSessionContext(
        user=user,
        global_roles=(),
        session=make_session(user.id),
    )
    app.dependency_overrides[get_current_auth_context] = lambda: context
    client = TestClient(app)

    response = client.get("/api/v1/auth/me")

    assert response.status_code == 200
    assert response.json()["user"]["status"] == "pending_verification"
    assert response.json()["user"]["email_verified"] is False


@pytest.mark.parametrize("timezone", ["America/Los_Angeles", None])
def test_me_returns_the_users_own_timezone(timezone: str | None) -> None:
    user = make_user()
    user.timezone = timezone
    context = AuthenticatedSessionContext(
        user=user,
        global_roles=(),
        session=make_session(user.id),
    )
    app.dependency_overrides[get_current_auth_context] = lambda: context
    client = TestClient(app)

    response = client.get("/api/v1/auth/me")

    assert response.status_code == 200
    assert response.json()["user"]["timezone"] == timezone


def test_me_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.get("/api/v1/auth/me")

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
            "request_id": ANY,
        }
    }
    # No cookie came in, so there is none to clear.
    assert "set-cookie" not in response.headers


def test_an_api_error_without_headers_adds_none_to_its_response() -> None:
    bare_app = FastAPI()
    register_exception_handlers(bare_app)

    @bare_app.get("/refuse")
    async def refuse() -> None:
        raise ApiError(status_code=403, code="permission_required", message="Permission required.")

    response = TestClient(bare_app).get("/refuse")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "permission_required"
    assert set(response.headers) == {"content-length", "content-type"}


def test_me_blocks_disabled_accounts() -> None:
    async def fake_get_current_auth_context() -> None:
        raise ApiError(
            status_code=403,
            code="account_disabled",
            message="Account disabled.",
        )

    app.dependency_overrides[get_current_auth_context] = fake_get_current_auth_context
    client = TestClient(app)

    response = client.get("/api/v1/auth/me")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "account_disabled"


def test_an_expired_session_is_refused_and_not_extended() -> None:
    user = make_user()
    expired = build_user_session(
        user_id=user.id, now=utc_now() - SESSION_TTL - timedelta(minutes=1)
    )
    expires_at = expired.session.expires_at
    app.dependency_overrides[get_db_session] = lambda: StoredSessionDb(expired.session, user)
    client = TestClient(app, cookies={"psl_session": expired.raw_session_token})

    response = client.get("/api/v1/auth/me")

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
            "request_id": ANY,
        }
    }
    assert expired.session.expires_at == expires_at
    assert not _sets_a_session_cookie(response)
    assert _clears_the_session_cookie(response)


def test_a_disabled_account_with_a_live_session_is_refused_and_signed_out() -> None:
    user = make_user(status=UserStatus.DISABLED)
    live = build_user_session(user_id=user.id)
    app.dependency_overrides[get_db_session] = lambda: StoredSessionDb(live.session, user)
    client = TestClient(app, cookies={"psl_session": live.raw_session_token})

    response = client.get("/api/v1/auth/me")

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "account_disabled"
    assert live.session.revoked_at is not None
    assert not _sets_a_session_cookie(response)
    assert _clears_the_session_cookie(response)


def test_require_verified_user_blocks_pending_users() -> None:
    user = make_user(status=UserStatus.PENDING_VERIFICATION, verified=False)
    context = AuthenticatedSessionContext(
        user=user,
        global_roles=(),
        session=make_session(user.id),
    )

    with pytest.raises(ApiError) as exc_info:
        asyncio.run(require_verified_user(context))

    assert exc_info.value.status_code == 403
    assert exc_info.value.code == "email_verification_required"


def test_require_permission_blocks_non_admin_without_effective_permission() -> None:
    user = make_user()
    context = AuthenticatedSessionContext(
        user=user,
        roles=("member",),
        permissions=(),
        session=make_session(user.id),
    )
    dependency = auth_dependencies.require_permission("schedule.read")

    with pytest.raises(ApiError) as exc_info:
        asyncio.run(cast(Coroutine[Any, Any, Never], dependency(context)))

    assert exc_info.value.status_code == 403
    assert exc_info.value.code == "permission_required"


def test_require_permission_allows_admin_role_without_effective_permissions() -> None:
    user = make_user()
    context = AuthenticatedSessionContext(
        user=user,
        global_roles=(GlobalRole.ADMIN,),
        permissions=(),
        session=make_session(user.id),
    )
    dependency = auth_dependencies.require_permission("schedule.read")

    result: AuthenticatedSessionContext = asyncio.run(
        cast(Coroutine[Any, Any, AuthenticatedSessionContext], dependency(context))
    )

    assert result is context
