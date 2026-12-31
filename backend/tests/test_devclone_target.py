"""The dev clone harness's target check and opt-in, with fake URLs only (D-294, #950)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from pydantic import SecretStr
from sqlalchemy.engine import URL
from sqlalchemy.pool import NullPool

from tests.support import devclone
from tests.support.devclone import (
    DevcloneTargetRefused,
    check_devclone_target,
    devclone_run_requested,
    expected_vault_deletes,
    read_devclone_target,
    rolled_back_session,
)

# Fake hosts and passwords: nothing here names a real database.
_SECRETS = ("fake-user", "fake-password", "db.invalid", "other.invalid")
_LOGIN = "fake-user:fake-password"


def _url(port: str) -> SecretStr:
    return SecretStr(f"postgresql+asyncpg://{_LOGIN}@db.invalid{port}/fake_db")


# Each has the dev clone's port in its authority, yet could reach another server, or none named.
_NOT_ONE_EXPLICIT_ENDPOINT = [
    pytest.param(
        f"postgresql+asyncpg://{_LOGIN}@db.invalid:35432/fake_db?host=other.invalid",
        id="conflicting-query-host",
    ),
    pytest.param(
        f"postgresql+asyncpg://{_LOGIN}@db.invalid:35432/fake_db?port=5432",
        id="conflicting-query-port",
    ),
    pytest.param(
        f"postgresql+asyncpg://{_LOGIN}@/fake_db?host=db.invalid:35432&host=other.invalid:5432",
        id="multi-host-query",
    ),
    pytest.param(
        f"postgresql+asyncpg://{_LOGIN}@db.invalid:35432,other.invalid:5432/fake_db",
        id="multi-host-authority",
    ),
    pytest.param(f"postgresql+asyncpg://{_LOGIN}@:35432/fake_db", id="no-host"),
    pytest.param(f"postgresql://{_LOGIN}@db.invalid:35432/fake_db", id="default-driver"),
    pytest.param(f"postgresql+psycopg://{_LOGIN}@db.invalid:35432/fake_db", id="another-driver"),
    pytest.param(
        f"postgresql+asyncpg://{_LOGIN}@db.invalid:35432/fake_db?ssl=disable",
        id="another-query-option",
    ),
]


def _enter(database_url: SecretStr) -> None:
    async def enter() -> None:
        async with rolled_back_session(database_url, "psl"):
            pytest.fail("A refused target opened a session.")

    asyncio.run(enter())


def _assert_no_url(error: BaseException, capsys: pytest.CaptureFixture[str]) -> None:
    shown = str(error) + repr(error) + "".join(capsys.readouterr())
    assert [secret for secret in _SECRETS if secret in shown] == []
    assert (error.__cause__, error.__context__) == (None, None)


@pytest.mark.parametrize("port", [":5432", ":35433", ":3543", "", ":not-a-port"])
def test_a_target_that_is_not_the_dev_clones_port_is_refused_without_showing_it(
    port: str, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(DevcloneTargetRefused) as exc_info:
        check_devclone_target(_url(port))

    assert "35432" in str(exc_info.value)
    _assert_no_url(exc_info.value, capsys)


@pytest.mark.parametrize("url", ["", "not a url", "fake-password@db.invalid:35432"])
def test_a_url_that_cannot_be_read_is_refused_without_showing_it(
    url: str, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(DevcloneTargetRefused) as exc_info:
        check_devclone_target(SecretStr(url))

    _assert_no_url(exc_info.value, capsys)


@pytest.mark.parametrize("url", _NOT_ONE_EXPLICIT_ENDPOINT)
def test_a_target_that_is_not_one_explicit_asyncpg_endpoint_is_refused_without_showing_it(
    url: str, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(DevcloneTargetRefused) as exc_info:
        check_devclone_target(SecretStr(url))

    assert "35432" in str(exc_info.value)
    _assert_no_url(exc_info.value, capsys)


@pytest.mark.parametrize(
    "url", [*_NOT_ONE_EXPLICIT_ENDPOINT, pytest.param(_url(":5432").get_secret_value(), id="port")]
)
def test_a_refused_target_never_reaches_the_engine(
    url: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def no_engine(*_args: Any, **_kwargs: Any) -> None:
        pytest.fail("The engine was made for a refused target.")

    monkeypatch.setattr(devclone, "create_async_engine", no_engine)

    with pytest.raises(DevcloneTargetRefused) as exc_info:
        _enter(SecretStr(url))

    _assert_no_url(exc_info.value, capsys)


def test_the_engine_is_made_from_the_checked_url_and_a_failed_connect_hides_it(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    made: list[Any] = []

    class Engine:
        disposed = False

        async def connect(self) -> None:
            raise OSError("connect to db.invalid:35432 as fake-user failed")

        async def dispose(self) -> None:
            Engine.disposed = True

    def engine(url: Any, **kwargs: Any) -> Engine:
        made.append((url, kwargs))
        return Engine()

    monkeypatch.setattr(devclone, "create_async_engine", engine)

    with pytest.raises(DevcloneTargetRefused) as exc_info:
        _enter(_url(":35432"))

    ((url, kwargs),) = made
    assert isinstance(url, URL)
    assert url.render_as_string(hide_password=False) == _url(":35432").get_secret_value()
    assert (kwargs, Engine.disposed) == ({"poolclass": NullPool}, True)
    _assert_no_url(exc_info.value, capsys)


def test_the_dev_clones_port_passes_without_showing_it(
    capsys: pytest.CaptureFixture[str],
) -> None:
    check_devclone_target(_url(":35432"))

    assert capsys.readouterr() == ("", "")


def test_the_env_file_is_read_and_checked_before_anything_connects(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    env_file = tmp_path / ".env.devclone"
    env_file.write_text(
        f"PSL_DATABASE_URL={_url(':35432').get_secret_value()}\nPSL_DATABASE_SCHEMA=psl_clone\n",
        encoding="utf-8",
    )
    database_url, schema = read_devclone_target(env_file)
    assert (database_url, schema) == (_url(":35432"), "psl_clone")
    assert "fake-password" not in repr(database_url)

    env_file.write_text(f"PSL_DATABASE_URL={_url(':5432').get_secret_value()}\n", encoding="utf-8")
    with pytest.raises(DevcloneTargetRefused) as exc_info:
        read_devclone_target(env_file)
    _assert_no_url(exc_info.value, capsys)

    with pytest.raises(DevcloneTargetRefused):
        read_devclone_target(tmp_path / "missing")


@pytest.mark.parametrize(
    ("markexpr", "environ", "requested"),
    [
        ("devclone", {"PSL_DEVCLONE": "1"}, True),
        ("devclone", {}, False),
        ("devclone", {"PSL_DEVCLONE": "true"}, False),
        ("", {"PSL_DEVCLONE": "1"}, False),
        ("not integration", {"PSL_DEVCLONE": "1"}, False),
        ("integration", {"PSL_DEVCLONE": "1"}, False),
        ("devclone or integration", {"PSL_DEVCLONE": "1"}, False),
    ],
)
def test_the_checks_run_only_for_devclone_with_the_opt_in(
    markexpr: str, environ: dict[str, str], requested: bool
) -> None:
    assert devclone_run_requested(markexpr, environ) is requested


@pytest.mark.parametrize(
    ("removable_rows", "deletes"),
    [(0, 0), (1, 1), (29_999, 1), (30_000, 1), (30_001, 2), (60_000, 2), (60_001, 3)],
)
def test_emptying_a_vault_expects_one_delete_per_30000_removable_rows(
    removable_rows: int, deletes: int
) -> None:
    assert expected_vault_deletes(removable_rows) == deletes
