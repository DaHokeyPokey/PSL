from __future__ import annotations

import re
import uuid
from typing import Self

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.modules.auth.models import GlobalRole
from app.modules.users.models import User, UserStatus

EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
USERNAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]*$")


class RegisterRequest(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    username: str = Field(min_length=3, max_length=64)
    display_name: str | None = Field(default=None, max_length=120)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        normalized = value.strip().casefold()
        if not EMAIL_PATTERN.fullmatch(normalized):
            raise ValueError("Enter a valid email address.")
        return normalized

    @field_validator("username")
    @classmethod
    def normalize_username(cls, value: str) -> str:
        normalized = value.strip().casefold()
        if len(normalized) < 3 or len(normalized) > 64:
            raise ValueError("Username must be between 3 and 64 characters.")
        if not USERNAME_PATTERN.fullmatch(normalized):
            raise ValueError(
                "Use lowercase letters, numbers, underscores, and hyphens."
            )
        return normalized

    @field_validator("display_name")
    @classmethod
    def normalize_display_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        return normalized or None


class VerifyEmailRequest(BaseModel):
    token: str = Field(min_length=16, max_length=512)

    @field_validator("token")
    @classmethod
    def normalize_token(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Token is required.")
        return normalized


class LoginRequest(BaseModel):
    identifier: str = Field(min_length=1, max_length=320)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("identifier")
    @classmethod
    def normalize_identifier(cls, value: str) -> str:
        normalized = value.strip().casefold()
        if not normalized:
            raise ValueError("Email or username is required.")
        return normalized


class AuthUserResponse(BaseModel):
    model_config = ConfigDict(use_enum_values=True)

    id: uuid.UUID
    email: str
    username: str
    display_name: str | None
    status: UserStatus
    email_verified: bool
    roles: list[str]
    permissions: list[str]
    global_roles: list[str]

    @classmethod
    def from_user(
        cls,
        *,
        user: User,
        roles: tuple[str, ...] = (),
        permissions: tuple[str, ...] = (),
        global_roles: tuple[GlobalRole, ...] = (),
    ) -> Self:
        response_roles = roles or tuple(role.value for role in global_roles)
        return cls(
            id=user.id,
            email=user.email,
            username=user.username,
            display_name=user.display_name,
            status=user.status,
            email_verified=user.email_verified_at is not None,
            roles=list(response_roles),
            permissions=list(permissions),
            global_roles=[role.value for role in global_roles],
        )


class AuthUserEnvelope(BaseModel):
    user: AuthUserResponse


class RegisterResponse(AuthUserEnvelope):
    verification_required: bool = True
