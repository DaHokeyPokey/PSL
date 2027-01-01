import os
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

from app.main import app


def test_api_error_envelope_is_documented() -> None:
    schema = app.openapi()
    operation = schema["paths"]["/api/v1/seasons"]["post"]

    assert schema["components"]["schemas"]["ApiErrorResponse"] == {
        "properties": {
            "error": {
                "$ref": "#/components/schemas/ApiErrorDetail",
            }
        },
        "type": "object",
        "required": ["error"],
        "title": "ApiErrorResponse",
    }
    assert operation["responses"]["422"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ApiErrorResponse"
    }


def test_only_the_signed_in_users_own_responses_carry_a_timezone() -> None:
    schemas = app.openapi()["components"]["schemas"]

    carrying_timezone = {
        name for name, schema in schemas.items() if "timezone" in schema.get("properties", {})
    }

    # The session user, their own profile, and the profile update; never another player's data.
    assert carrying_timezone == {"AuthUserResponse", "ProfileResponse", "ProfileUpdateRequest"}


def test_season_member_avatar_is_documented_as_an_image() -> None:
    responses = app.openapi()["paths"]["/api/v1/seasons/{season_id}/members/{user_id}/avatar"][
        "get"
    ]["responses"]

    assert set(responses["200"]["content"]) == {"image/png", "image/jpeg", "image/webp"}
    assert responses["404"]["content"] == {
        "application/json": {"schema": {"$ref": "#/components/schemas/ApiErrorResponse"}}
    }


def _record_export_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """Record every variable render_openapi() changes, so monkeypatch's undo restores it."""
    from scripts.export_openapi import _EXPORT_ENVIRONMENT, _EXPORT_UNSET_ENVIRONMENT

    for name, value in _EXPORT_ENVIRONMENT.items():
        monkeypatch.setenv(name, value)
    # A present value is recorded for restoring; an absent one stays absent.
    for name in _EXPORT_UNSET_ENVIRONMENT:
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def export_environment(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """render_openapi() sets its production environment in this process; undo it afterwards.

    Otherwise later tests would see its placeholder Resend setup and its cached production settings.
    """
    from app.core.config import get_settings

    _record_export_environment(monkeypatch)
    yield
    get_settings.cache_clear()


def test_the_export_environment_is_restored_after_the_export_sets_and_deletes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from scripts.export_openapi import _EXPORT_ENVIRONMENT, _configure_export_environment

    synthetic_database_url = "postgresql+asyncpg://synthetic-user@127.0.0.1:5432/synthetic_db"
    monkeypatch.setenv("PSL_DATABASE_URL", synthetic_database_url)  # present before the export
    monkeypatch.delenv("PSL_DEBUG", raising=False)  # absent before the export
    before = {name: os.environ.get(name) for name in _EXPORT_ENVIRONMENT}

    recorded = pytest.MonkeyPatch()
    _record_export_environment(recorded)
    _configure_export_environment()  # what render_openapi() does to this process
    recorded.undo()

    assert os.environ.get("PSL_DATABASE_URL") == synthetic_database_url
    assert "PSL_DEBUG" not in os.environ
    assert {name: os.environ.get(name) for name in _EXPORT_ENVIRONMENT} == before


@pytest.mark.usefixtures("export_environment")
def test_export_openapi_is_deterministic_without_database(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import app.main as main_module
    from scripts.export_openapi import render_openapi

    def fail_if_database_is_used() -> None:
        raise AssertionError("OpenAPI export must not access the database.")

    monkeypatch.setattr(main_module, "get_sessionmaker", fail_if_database_is_used)
    monkeypatch.delenv("PSL_DATABASE_URL", raising=False)

    first = render_openapi()
    second = render_openapi()

    assert first == second
    assert '"ApiErrorResponse"' in first


@pytest.mark.usefixtures("export_environment")
def test_checked_in_openapi_artifact_matches_export() -> None:
    from scripts.export_openapi import OPENAPI_OUTPUT_PATH, render_openapi

    assert OPENAPI_OUTPUT_PATH.read_text(encoding="utf-8") == render_openapi()


def test_checked_in_openapi_artifact_has_no_midseason_import_paths() -> None:
    from scripts.export_openapi import OPENAPI_OUTPUT_PATH

    assert "/midseason-import" not in OPENAPI_OUTPUT_PATH.read_text(encoding="utf-8")


def test_export_script_runs_without_pythonpath() -> None:
    backend_root = Path(__file__).resolve().parents[1]
    environment = os.environ.copy()
    environment.pop("PYTHONPATH", None)
    environment["PSL_ENVIRONMENT"] = "production"

    result = subprocess.run(
        [sys.executable, str(backend_root / "scripts" / "export_openapi.py"), "--check"],
        cwd=backend_root,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0, result.stderr


def test_only_the_players_own_profile_carries_a_price_currency_and_nothing_carries_a_price() -> None:
    schemas = app.openapi()["components"]["schemas"]
    properties = {name: set(schema.get("properties", {})) for name, schema in schemas.items()}

    carrying_currency = {name for name, names in properties.items() if "price_currency" in names}
    carrying_a_price = {
        name
        for name, names in properties.items()
        if any(prop.startswith(("price_usd", "price_eur")) for prop in names)
    }

    # #283: the owner's profile and its update, and the owner's Collection detail with its total
    # value in that currency (D-170); card prices themselves stay server-side.
    assert carrying_currency == {
        "ProfileDeckCollectionResponse",
        "ProfileResponse",
        "ProfileUpdateRequest",
    }
    assert carrying_a_price == set()
