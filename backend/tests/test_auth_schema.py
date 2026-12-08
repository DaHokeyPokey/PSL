import pytest
from pydantic import ValidationError

from app.db.base import Base
from app.modules.auth.schemas import (
    LoginRequest,
    PasswordChangeRequest,
    PasswordResetConfirmRequest,
    RegisterRequest,
)


def test_auth_and_audit_tables_are_registered() -> None:
    assert {
        "account_action_tokens",
        "audit_logs",
        "module_permissions",
        "role_permissions",
        "roles",
        "user_roles",
        "user_sessions",
        "users",
    }.issubset(Base.metadata.tables)


def test_auth_secret_columns_are_hash_only() -> None:
    user_sessions = Base.metadata.tables["user_sessions"]
    account_action_tokens = Base.metadata.tables["account_action_tokens"]
    users = Base.metadata.tables["users"]

    assert "session_token_hash" in user_sessions.c
    assert "session_token" not in user_sessions.c
    assert "token_hash" in account_action_tokens.c
    assert "token" not in account_action_tokens.c
    assert "password_hash" in users.c
    assert "password" not in users.c


def test_audit_log_metadata_is_redaction_friendly_json() -> None:
    audit_logs = Base.metadata.tables["audit_logs"]

    assert "metadata_json" in audit_logs.c
    assert audit_logs.c.metadata_json.nullable is False
    assert "request_id" in audit_logs.c
    assert "ip_hash" in audit_logs.c
    assert "user_agent_hash" in audit_logs.c


def test_register_request_rejects_short_username_after_normalization() -> None:
    with pytest.raises(ValidationError):
        RegisterRequest(
            invite_token="signup-invite-token",
            username="  a  ",
            password="Passw0rd!",
        )


def test_register_request_rejects_long_username() -> None:
    with pytest.raises(ValidationError):
        RegisterRequest(
            invite_token="signup-invite-token",
            username="a" * 16,
            password="Passw0rd!",
        )


def test_register_request_rejects_special_username_characters() -> None:
    with pytest.raises(ValidationError):
        RegisterRequest(
            invite_token="signup-invite-token",
            username="Player_One",
            password="Passw0rd!",
        )


def test_register_request_keeps_valid_cased_username() -> None:
    payload = RegisterRequest(
        invite_token="signup-invite-token",
        username="  PlayerOne  ",
        password="Passw0rd!",
    )

    assert payload.username == "PlayerOne"


def _password_pattern(length: int) -> str:
    pattern = "aA1!bB2@"
    return "".join(pattern[index % len(pattern)] for index in range(length))


@pytest.mark.parametrize(
    "password",
    (
        _password_pattern(8),
        "correct horse battery staple with additional words",
        _password_pattern(128),
    ),
)
def test_password_schemas_accept_minimum_long_and_maximum_passwords(
    password: str,
) -> None:
    register = RegisterRequest(
        invite_token="signup-invite-token",
        username="PlayerOne",
        password=password,
    )
    assert register.password == password
    assert PasswordResetConfirmRequest(
        token="signup-invite-token",
        password=password,
    ).password == password
    assert PasswordChangeRequest(
        current_password=password,
        new_password=password,
    ).new_password == password
    assert LoginRequest(
        identifier="player@example.com",
        password=password,
    ).password == password


def test_password_schemas_reject_password_above_maximum() -> None:
    password = _password_pattern(129)

    with pytest.raises(ValidationError):
        RegisterRequest(
            invite_token="signup-invite-token",
            username="PlayerOne",
            password=password,
        )
    with pytest.raises(ValidationError):
        PasswordResetConfirmRequest(
            token="signup-invite-token",
            password=password,
        )
    with pytest.raises(ValidationError):
        PasswordChangeRequest(
            current_password="Passw0rd!",
            new_password=password,
        )
    with pytest.raises(ValidationError):
        LoginRequest(identifier="player@example.com", password=password)


def test_new_password_schemas_enforce_minimum_but_existing_credentials_remain_permissive() -> None:
    short_password = _password_pattern(7)

    with pytest.raises(ValidationError):
        PasswordResetConfirmRequest(
            token="signup-invite-token",
            password=short_password,
        )
    with pytest.raises(ValidationError):
        PasswordChangeRequest(
            current_password="Passw0rd!",
            new_password=short_password,
        )

    assert PasswordChangeRequest(
        current_password=short_password,
        new_password=_password_pattern(8),
    ).current_password == short_password
    assert LoginRequest(
        identifier="player@example.com",
        password=short_password,
    ).password == short_password


def test_register_request_rejects_password_below_minimum() -> None:
    with pytest.raises(ValidationError):
        RegisterRequest(
            invite_token="signup-invite-token",
            username="PlayerOne",
            password=_password_pattern(7),
        )


def test_register_request_leaves_common_password_to_the_register_service() -> None:
    # The service refuses it with password_policy_failed; see test_auth_api.py.
    payload = RegisterRequest(
        invite_token="signup-invite-token",
        username="PlayerOne",
        password="Password123",
    )

    assert payload.password == "Password123"
