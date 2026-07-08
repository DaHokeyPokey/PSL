from __future__ import annotations

import asyncio
import threading
import time
import uuid
from collections.abc import Coroutine, Generator
from datetime import UTC, datetime
from typing import Any, Never, TypeVar, cast, overload

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings, get_settings
from app.core.errors import ApiError
from app.db.session import get_db_session
from app.main import app
from app.modules.auth import dependencies as auth_dependencies
from app.modules.auth import services as auth_services
from app.modules.auth.dependencies import (
    get_current_auth_context,
    get_email_sender,
    require_verified_user,
)
from app.modules.auth.email import EmailDeliveryError, EmailPreview, LocalEmailPreviewSender, ResendEmailSender
from app.modules.auth.models import AccountActionTokenType, GlobalRole, UserSession
from app.modules.auth.services import (
    AuthenticatedSessionContext,
    AuthenticatedUserContext,
    InvalidCredentialsError,
    LoginResult,
    RegistrationResult,
)
from app.modules.users.models import User, UserStatus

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


class FakeClientAddress:
    host = "203.0.113.10"


class FakeAuthUrl:
    path = "/api/v1/auth/login"


class FakeAuthRequest:
    client = FakeClientAddress()
    url = FakeAuthUrl()


@pytest.fixture(autouse=True)
def clear_dependency_overrides() -> Generator[None]:
    app.dependency_overrides.clear()
    getattr(auth_dependencies, "_AUTH_RATE_LIMIT_ATTEMPTS", {}).clear()
    yield
    app.dependency_overrides.clear()
    getattr(auth_dependencies, "_AUTH_RATE_LIMIT_ATTEMPTS", {}).clear()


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


def test_register_requires_invite_token() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/register",
        json={
            "email": "Player@Example.com",
            "username": "Player",
            "display_name": " Player ",
            "password": "correct stable passphrase",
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
    user.username = "Player"

    async def fake_register_user(*args: object, **kwargs: object) -> RegistrationResult:
        assert args == (fake_db,)
        assert kwargs["email"] == "player@example.com"
        assert kwargs["username"] == "Player"
        assert kwargs["invite_token"] == "signup-invite-token"
        return RegistrationResult(user=user, global_roles=(), email_preview=None)

    monkeypatch.setattr(auth_services, "register_user", fake_register_user)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_email_sender] = lambda: sender
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/register",
        json={
            "email": "Player@Example.com",
            "username": "Player",
            "display_name": " Player ",
            "password": "correct stable passphrase",
            "invite_token": "signup-invite-token",
        },
    )

    assert response.status_code == 201
    assert response.json() == {
        "user": {
            "id": str(user.id),
            "email": "player@example.com",
            "username": "Player",
            "display_name": "Player",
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


def test_email_sender_dependency_uses_local_preview_by_default() -> None:
    sender = get_email_sender(Settings(environment="local"))

    assert isinstance(sender, LocalEmailPreviewSender)


def test_email_sender_dependency_uses_resend_when_configured_for_production() -> None:
    sender = get_email_sender(
        Settings(
            environment="production",
            email_provider="resend",
            email_from="PSL <noreply@example.com>",
            resend_api_key="resend-secret",
        )
    )

    assert isinstance(sender, ResendEmailSender)


def test_email_sender_dependency_rejects_incomplete_production_config() -> None:
    with pytest.raises(ApiError) as exc_info:
        get_email_sender(Settings(environment="production", email_provider="resend"))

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
        assert kwargs["commit"] is False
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
    assert "raw-reset-token-value" not in response.text


def test_password_reset_request_fails_closed_when_email_send_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class FailingEmailSender:
        async def send_account_action_email(self, preview: EmailPreview) -> None:
            raise EmailDeliveryError()

    fake_db = FakeDb()
    preview = EmailPreview(
        recipient_email="player@example.com",
        purpose=AccountActionTokenType.PASSWORD_RESET,
        subject="Reset your PSL password",
        action_url="http://localhost:5173/reset-password?token=raw-reset-token-value",
        expires_at=datetime(2026, 5, 24, 13, 0, tzinfo=UTC),
    )

    async def fake_request_password_reset(*args: object, **kwargs: object) -> EmailPreview:
        assert kwargs["commit"] is False
        return preview

    monkeypatch.setattr(auth_services, "request_password_reset", fake_request_password_reset)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[get_email_sender] = lambda: FailingEmailSender()
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/password-reset/request",
        json={"email": "player@example.com"},
    )

    assert response.status_code == 502
    assert response.json() == {
        "error": {
            "code": "email_send_failed",
            "message": "Email delivery failed.",
        }
    }
    assert fake_db.rollback_count == 1
    assert fake_db.commit_count == 0
    assert "raw-reset-token-value" not in response.text


def test_password_reset_request_unknown_email_keeps_generic_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    sender = CapturingEmailSender()

    async def fake_request_password_reset(*args: object, **kwargs: object) -> None:
        assert kwargs["email"] == "missing@example.com"
        assert kwargs["commit"] is False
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

    async def fake_reset_password_with_token(*args: object, **kwargs: object) -> None:
        assert args == (fake_db,)
        seen.update(kwargs)

    monkeypatch.setattr(auth_services, "reset_password_with_token", fake_reset_password_with_token)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/password-reset/confirm",
        json={"token": "raw-reset-token-value", "password": "correct stable passphrase"},
    )

    assert response.status_code == 200
    assert response.json() == {"message": "Password reset."}
    assert seen["raw_token"] == "raw-reset-token-value"
    assert seen["password"] == "correct stable passphrase"
    assert "raw-reset-token-value" not in response.text


def test_password_change_requires_current_password_for_verified_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    user = make_user()
    context = AuthenticatedSessionContext(user=user, global_roles=(GlobalRole.ADMIN,))
    seen: dict[str, object] = {}

    async def fake_change_password(*args: object, **kwargs: object) -> None:
        assert args == (fake_db,)
        seen.update(kwargs)

    monkeypatch.setattr(auth_services, "change_password", fake_change_password)
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.dependency_overrides[require_verified_user] = lambda: context
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/password-change",
        json={
            "current_password": "current stable passphrase",
            "new_password": "correct stable passphrase",
        },
    )

    assert response.status_code == 200
    assert response.json() == {"message": "Password changed."}
    assert seen["user_id"] == user.id
    assert seen["current_password"] == "current stable passphrase"
    assert seen["new_password"] == "correct stable passphrase"


def test_login_sets_httponly_lax_cookie_without_secure_in_local(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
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
            "password": "correct stable passphrase",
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
    app.dependency_overrides[get_settings] = lambda: Settings(environment="production")
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/login",
        json={
            "identifier": "player@example.com",
            "password": "correct stable passphrase",
        },
    )

    assert response.status_code == 200
    assert "Secure" in response.headers["set-cookie"]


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
            "password": "wrong stable passphrase",
        },
    )

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "invalid_credentials",
            "message": "Invalid email/username or password.",
        }
    }
    assert "set-cookie" not in response.headers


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
        "password": "wrong stable passphrase",
    }

    response = client.post("/api/v1/auth/login", json=payload)
    assert response.status_code == 401

    response = client.post("/api/v1/auth/login", json=payload)

    assert response.status_code == 429
    assert response.json() == {
        "error": {
            "code": "rate_limit_exceeded",
            "message": "Too many requests. Please try again later.",
        }
    }
    assert calls == 1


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
    limit = auth_dependencies.AUTH_RATE_LIMIT_MAX_ATTEMPTS
    payload = {
        "email": "player@example.com",
        "username": "player",
        "display_name": "Player",
        "password": "correct stable passphrase",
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
    limit = auth_dependencies.AUTH_RATE_LIMIT_MAX_ATTEMPTS
    payload = {"token": "verification-token-value"}

    for _ in range(limit):
        response = client.post("/api/v1/auth/verify-email", json=payload)
        assert response.status_code == 200

    response = client.post("/api/v1/auth/verify-email", json=payload)

    assert response.status_code == 429
    assert response.json()["error"]["code"] == "rate_limit_exceeded"
    assert calls == limit


def test_auth_rate_limit_serializes_same_key_updates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class RaceyAttempts(dict[tuple[str, str], list[float]]):
        def __init__(self) -> None:
            super().__init__()
            self.get_calls = 0
            self.second_get_started = threading.Event()

        @overload
        def get(self, key: tuple[str, str], default: None = None, /) -> list[float] | None:
            ...

        @overload
        def get(self, key: tuple[str, str], default: list[float], /) -> list[float]:
            ...

        @overload
        def get(self, key: tuple[str, str], default: _T, /) -> list[float] | _T:
            ...

        def get(
            self,
            key: tuple[str, str],
            default: object = None,
            /,
        ) -> object:
            value = super().get(key, default)
            if key not in self:
                self.get_calls += 1
                if self.get_calls == 1:
                    self.second_get_started.wait(timeout=0.1)
                elif self.get_calls == 2:
                    self.second_get_started.set()
            return value

    attempts = RaceyAttempts()
    errors: list[str] = []

    monkeypatch.setattr(auth_dependencies, "_AUTH_RATE_LIMIT_ATTEMPTS", attempts)
    settings = Settings(auth_rate_limit_max_attempts=1)

    def enforce_limit() -> None:
        try:
            auth_dependencies._enforce_auth_rate_limit(cast(Any, FakeAuthRequest()), settings)
        except ApiError as exc:
            errors.append(exc.code)

    threads = [threading.Thread(target=enforce_limit) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == ["rate_limit_exceeded"]


def test_auth_rate_limit_prunes_stale_keys_when_bounded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stale_key = ("auth.login", "stale-client")
    fresh_key = ("auth.login", "fresh-client")
    attempts = {
        stale_key: [100.0],
        fresh_key: [250.0],
    }

    monkeypatch.setattr(auth_dependencies, "_AUTH_RATE_LIMIT_ATTEMPTS", attempts)
    monkeypatch.setattr(time, "monotonic", lambda: 300.0)
    settings = Settings(auth_rate_limit_max_keys=2)

    auth_dependencies._enforce_auth_rate_limit(cast(Any, FakeAuthRequest()), settings)

    assert stale_key not in attempts
    assert attempts[fresh_key] == [250.0]
    assert len(attempts) == 2


def test_auth_rate_limit_rejects_new_keys_when_fresh_key_cap_is_full(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    attempts = {("auth.login", "other-fresh-client"): [300.0]}

    monkeypatch.setattr(auth_dependencies, "_AUTH_RATE_LIMIT_ATTEMPTS", attempts)
    monkeypatch.setattr(time, "monotonic", lambda: 300.0)
    settings = Settings(auth_rate_limit_max_keys=1)

    with pytest.raises(ApiError) as exc_info:
        auth_dependencies._enforce_auth_rate_limit(cast(Any, FakeAuthRequest()), settings)

    assert exc_info.value.code == "rate_limit_exceeded"
    assert attempts == {("auth.login", "other-fresh-client"): [300.0]}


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
            "password": "wrong stable passphrase",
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
            "password": "correct stable passphrase",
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

    response = client.post("/api/v1/auth/logout")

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


def test_me_requires_authentication() -> None:
    app.dependency_overrides[get_db_session] = lambda: FakeDb()
    client = TestClient(app)

    response = client.get("/api/v1/auth/me")

    assert response.status_code == 401
    assert response.json() == {
        "error": {
            "code": "unauthenticated",
            "message": "Authentication required.",
        }
    }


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
