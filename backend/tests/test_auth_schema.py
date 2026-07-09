import pytest
from pydantic import ValidationError

from app.db.base import Base
from app.modules.auth.schemas import RegisterRequest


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


def test_register_request_rejects_password_without_number_or_special_character() -> None:
    with pytest.raises(ValidationError):
        RegisterRequest(
            invite_token="signup-invite-token",
            username="PlayerOne",
            password="password",
        )
