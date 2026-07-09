import pytest
from pydantic import ValidationError

from app.db.base import Base
from app.modules.profile.schemas import ProfileUpdateRequest


def test_profile_tables_and_user_profile_columns_are_registered() -> None:
    assert {"titles", "user_titles", "users"}.issubset(Base.metadata.tables)
    users = Base.metadata.tables["users"]

    assert "selected_title_id" in users.c
    assert "avatar_path" in users.c


def test_profile_update_request_requires_at_least_one_field() -> None:
    with pytest.raises(ValidationError):
        ProfileUpdateRequest()


def test_profile_update_request_preserves_username_casing() -> None:
    payload = ProfileUpdateRequest(username="  PlayerOne  ")

    assert payload.username == "PlayerOne"


def test_profile_update_request_rejects_special_username_characters() -> None:
    with pytest.raises(ValidationError):
        ProfileUpdateRequest(username="Player_One")


def test_profile_update_request_rejects_reserved_username_terms() -> None:
    with pytest.raises(ValidationError):
        ProfileUpdateRequest(username="AdminMage")
