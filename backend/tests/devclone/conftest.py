"""Real-data checks on the dev clone (D-294, #950): run by hand only, never in CI.

    PSL_DEVCLONE=1 uv run python -m pytest tests/devclone -m devclone

Without both `-m devclone` and PSL_DEVCLONE=1, nothing here is collected or run.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from pydantic import SecretStr

from tests.support.devclone import (
    DevcloneTargetRefused,
    devclone_run_requested,
    read_devclone_target,
)

_HERE = Path(__file__).resolve().parent


def _requested(config: pytest.Config) -> bool:
    return devclone_run_requested(config.getoption("markexpr"), os.environ)


def pytest_ignore_collect(collection_path: Path, config: pytest.Config) -> bool | None:
    if collection_path.resolve().is_relative_to(_HERE) and not _requested(config):
        return True
    return None


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    # A file named on the command line skips pytest_ignore_collect; deselect it here instead.
    if _requested(config):
        return
    here = [item for item in items if item.path.resolve().is_relative_to(_HERE)]
    if here:
        config.hook.pytest_deselected(items=here)
        items[:] = [item for item in items if item not in here]


@pytest.fixture(scope="session")
def devclone_target() -> Iterator[tuple[SecretStr, str]]:
    """The dev clone's URL, kept secret, and schema; refused before connecting if it isn't."""
    try:
        target = read_devclone_target()
    except DevcloneTargetRefused as error:
        message = str(error)
    else:
        yield target
        return
    pytest.fail(message, pytrace=False)
