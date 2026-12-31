"""The dev clone harness's target check and opt-in, with fake URLs only (D-294, #950)."""

from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import SecretStr

from tests.support.devclone import (
    DevcloneTargetRefused,
    check_devclone_target,
    devclone_run_requested,
    read_devclone_target,
)

# Fake hosts and passwords: nothing here names a real database.
_SECRETS = ("fake-user", "fake-password", "db.invalid")


def _url(port: str) -> SecretStr:
    return SecretStr(f"postgresql+asyncpg://fake-user:fake-password@db.invalid{port}/fake_db")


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
