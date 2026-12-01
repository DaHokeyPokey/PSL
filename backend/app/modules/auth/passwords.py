from __future__ import annotations

import asyncio
import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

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
        "abc",
        "admin",
        "adminpassword",
        "baseball",
        "changeme",
        "changeme12345",
        "default",
        "dragon",
        "football",
        "iloveyou",
        "letmein",
        "letmein12345",
        "login",
        "master",
        "monkey",
        "password",
        "password123",
        "password1234",
        "password@123",
        "princess",
        "qwerty",
        "qwerty123456",
        "secret",
        "sunshine",
        "trustno1",
        "whatever",
        "welcome",
        "welcome12345",
    }
)

SEQUENTIAL_PATTERNS = tuple(
    sequence[index : index + MIN_PASSWORD_LENGTH]
    for sequence in (
        "0123456789",
        "9876543210",
        "abcdefghijklmnopqrstuvwxyz",
        "zyxwvutsrqponmlkjihgfedcba",
        "qwertyuiop",
        "poiuytrewq",
    )
    for index in range(len(sequence) - MIN_PASSWORD_LENGTH + 1)
)

REPEATED_CHAR_RE = re.compile(r"(.)\1{7,}", re.IGNORECASE)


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


def _is_common_password(normalized: str) -> bool:
    if normalized in COMMON_PASSWORDS:
        return True
    base = re.sub(r"[\W\d_]+$", "", normalized)
    return base in COMMON_PASSWORDS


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
    if _is_common_password(normalized):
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


PASSWORD_HASH_MAX_CONCURRENCY = 4
_password_hash_slots = asyncio.Semaphore(PASSWORD_HASH_MAX_CONCURRENCY)


def _release_password_hash_slot(task: asyncio.Task[Any]) -> None:
    try:
        task.exception()
    except asyncio.CancelledError:
        pass
    _password_hash_slots.release()


async def run_password_work[**P, T](
    func: Callable[P, T],
    /,
    *args: P.args,
    **kwargs: P.kwargs,
) -> T:
    """Run a blocking Argon2 call (hash_password, verify_password) off the event loop.

    At most PASSWORD_HASH_MAX_CONCURRENCY run at once; extra calls wait for a slot.
    """
    await _password_hash_slots.acquire()
    try:
        task = asyncio.create_task(asyncio.to_thread(func, *args, **kwargs))
    except BaseException:
        _password_hash_slots.release()
        raise
    # A thread cannot be stopped, so its slot is freed when it finishes, even if the caller is cancelled.
    task.add_done_callback(_release_password_hash_slot)
    return await asyncio.shield(task)
