from __future__ import annotations

import re
from dataclasses import dataclass

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from argon2.low_level import Type

MIN_PASSWORD_LENGTH = 8
MAX_PASSWORD_LENGTH = 128
MISSING_USER_PASSWORD_HASH = (
    "$argon2id$v=19$m=65536,t=3,p=4$fuXOZiV9PUIf+qwmFVWZjw"
    "$2ynZ3YVJFQeUEJHPieppBRaiADLliUbT2yEUOLJBxps"
)

COMMON_PASSWORDS = frozenset(
    {
        "123456789012",
        "adminpassword",
        "changeme12345",
        "letmein12345",
        "password123",
        "password1234",
        "password@123",
        "qwerty123456",
        "welcome12345",
    }
)

SEQUENTIAL_PATTERNS = (
    "0123456789",
    "9876543210",
    "abcdefghijklmnopqrstuvwxyz",
    "zyxwvutsrqponmlkjihgfedcba",
    "qwertyuiop",
    "poiuytrewq",
)

REPEATED_CHAR_RE = re.compile(r"(.)\1{7,}", re.IGNORECASE)
NUMBER_RE = re.compile(r"\d")
SPECIAL_RE = re.compile(r"[^A-Za-z0-9]")


@dataclass(frozen=True)
class PasswordValidationResult:
    errors: tuple[str, ...]

    @property
    def is_valid(self) -> bool:
        return not self.errors


class PasswordValidationError(ValueError):
    def __init__(self, errors: tuple[str, ...]) -> None:
        super().__init__("Password does not meet policy requirements.")
        self.errors = errors


_password_hasher = PasswordHasher(
    time_cost=3,
    memory_cost=65536,
    parallelism=4,
    hash_len=32,
    salt_len=16,
    type=Type.ID,
)


def _normalize(value: str) -> str:
    return value.strip().casefold()


def _context_tokens(
    *,
    email: str | None,
    username: str | None,
    display_name: str | None,
) -> set[str]:
    tokens: set[str] = set()
    if email:
        local_part, _, _domain = _normalize(email).partition("@")
        tokens.add(local_part)
    if username:
        tokens.add(_normalize(username))
    if display_name:
        tokens.update(part for part in re.split(r"\W+", _normalize(display_name)) if part)
    return {token for token in tokens if len(token) >= 3}


def check_password_strength(
    password: str,
    *,
    email: str | None = None,
    username: str | None = None,
    display_name: str | None = None,
) -> PasswordValidationResult:
    errors: list[str] = []
    normalized = _normalize(password)

    if not password or not password.strip():
        errors.append("password_blank")
    if len(password) < MIN_PASSWORD_LENGTH:
        errors.append("password_too_short")
    if len(password) > MAX_PASSWORD_LENGTH:
        errors.append("password_too_long")
    if not NUMBER_RE.search(password):
        errors.append("password_missing_number")
    if not SPECIAL_RE.search(password):
        errors.append("password_missing_special")
    if normalized in COMMON_PASSWORDS:
        errors.append("password_common")
    if REPEATED_CHAR_RE.search(password):
        errors.append("password_repeated_pattern")
    if any(pattern in normalized for pattern in SEQUENTIAL_PATTERNS):
        errors.append("password_sequential_pattern")
    if any(token in normalized for token in _context_tokens(
        email=email,
        username=username,
        display_name=display_name,
    )):
        errors.append("password_contains_account_context")

    return PasswordValidationResult(errors=tuple(dict.fromkeys(errors)))


def validate_password(
    password: str,
    *,
    email: str | None = None,
    username: str | None = None,
    display_name: str | None = None,
) -> None:
    result = check_password_strength(
        password,
        email=email,
        username=username,
        display_name=display_name,
    )
    if not result.is_valid:
        raise PasswordValidationError(result.errors)


def hash_password(
    password: str,
    *,
    email: str | None = None,
    username: str | None = None,
    display_name: str | None = None,
) -> str:
    validate_password(
        password,
        email=email,
        username=username,
        display_name=display_name,
    )
    return _password_hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _password_hasher.verify(password_hash, password)
    except (InvalidHashError, VerificationError, VerifyMismatchError):
        return False


def password_hash_needs_rehash(password_hash: str) -> bool:
    try:
        return _password_hasher.check_needs_rehash(password_hash)
    except InvalidHashError:
        return True
