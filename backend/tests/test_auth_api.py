from __future__ import annotations

import asyncio
import threading
import time
import uuid
from collections.abc import Generator
from datetime import UTC, datetime
from typing import Any, TypeVar, cast, overload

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
from app.modules.auth.email import EmailPreview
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
    pass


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


def test_register_returns_user_and_sends_preview_without_returning_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = FakeDb()
    sender = CapturingEmailSender()
    user = make_user(status=UserStatus.PENDING_VERIFICATION, verified=False)
    user.username = "Player"
    preview = EmailPreview(
        recipient_email=user.email,
        purpose=AccountActionTokenType.EMAIL_VERIFICATION,
        subject="Verify your PSL account",
        action_url="http://localhost:5173/verify-email?token=raw-token",
        expires_at=datetime(2026, 5, 24, 13, 0, tzinfo=UTC),
    )

    async def fake_register_user(*args: object, **kwargs: object) -> RegistrationResult:
        assert args == (fake_db,)
        assert kwargs["email"] == "player@example.com"
        assert kwargs["username"] == "Player"
        return RegistrationResult(user=user, global_roles=(), email_preview=preview)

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
        },
    )

    assert response.status_code == 201
    assert response.json() == {
        "user": {
            "id": str(user.id),
            "email": "player@example.com",
            "username": "Player",
            "display_name": "Player",
            "status": "pending_verification",
            "email_verified": False,
            "roles": [],
            "permissions": [],
            "global_roles": [],
        },
        "verification_required": True,
    }
    assert sender.sent == [preview]
    assert "raw-token" not in response.text


def test_local_email_sender_dependency_rejects_production_environment() -> None:
    with pytest.raises(ApiError) as exc_info:
        get_email_sender(Settings(environment="production"))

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


def test_login_rate_limit_blocks_repeated_attempts(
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
    client = TestClient(app)
    limit = getattr(auth_dependencies, "AUTH_RATE_LIMIT_MAX_ATTEMPTS", 10)
    payload = {
        "identifier": "missing@example.com",
        "password": "wrong stable passphrase",
    }

    for _ in range(limit):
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
    assert calls == limit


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
    monkeypatch.setattr(auth_dependencies, "AUTH_RATE_LIMIT_MAX_ATTEMPTS", 1)

    def enforce_limit() -> None:
        try:
            auth_dependencies._enforce_auth_rate_limit(cast(Any, FakeAuthRequest()))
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
    monkeypatch.setattr(auth_dependencies, "AUTH_RATE_LIMIT_MAX_KEYS", 2)
    monkeypatch.setattr(time, "monotonic", lambda: 300.0)

    auth_dependencies._enforce_auth_rate_limit(cast(Any, FakeAuthRequest()))

    assert stale_key not in attempts
    assert attempts[fresh_key] == [250.0]
    assert len(attempts) == 2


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
        asyncio.run(dependency(context))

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

    result = asyncio.run(dependency(context))

    assert result is context
