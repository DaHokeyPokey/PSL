from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

BACKEND_ROOT = Path(__file__).resolve().parents[1]
OPENAPI_OUTPUT_PATH = BACKEND_ROOT / "openapi.json"

# Placeholders pass the production start-up checks (#904); the export sends no email and serves no one.
_EXPORT_ENVIRONMENT = {
    "PSL_ENVIRONMENT": "production",
    "PSL_APP_NAME": "Progressive Sealed League API",
    "PSL_API_V1_PREFIX": "/api/v1",
    "PSL_FRONTEND_BASE_URL": "https://psl.example.test",
    "PSL_AUDIT_CORRELATION_KEY": "openapi-export-placeholder",
    "PSL_AUTH_RATE_LIMIT_KEY": "openapi-export-placeholder",
    "PSL_EMAIL_PROVIDER": "resend",
    "PSL_EMAIL_FROM": "openapi-export@example.test",
    "PSL_RESEND_API_KEY": "openapi-export-placeholder",
    "FORWARDED_ALLOW_IPS": "127.0.0.1",
}
_EXPORT_UNSET_ENVIRONMENT = ("PSL_DATABASE_URL", "PSL_DEBUG", "PSL_SQL_ECHO")


def _configure_export_environment() -> None:
    for key in _EXPORT_UNSET_ENVIRONMENT:
        os.environ.pop(key, None)
    os.environ.update(_EXPORT_ENVIRONMENT)


def _build_app() -> Any:
    _configure_export_environment()
    backend_root = str(BACKEND_ROOT)
    if backend_root not in sys.path:
        sys.path.insert(0, backend_root)

    from app.core.config import get_settings
    from app.main import create_app

    get_settings.cache_clear()
    return create_app()


def render_openapi() -> str:
    document = _build_app().openapi()
    return json.dumps(document, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def _check_artifact(expected: str) -> int:
    try:
        actual = OPENAPI_OUTPUT_PATH.read_text(encoding="utf-8")
    except FileNotFoundError:
        print(f"Missing {OPENAPI_OUTPUT_PATH}. Run export_openapi.py.", file=sys.stderr)
        return 1

    if actual != expected:
        print(f"Stale {OPENAPI_OUTPUT_PATH}. Run export_openapi.py.", file=sys.stderr)
        return 1

    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export the deterministic FastAPI OpenAPI artifact.")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Fail when the checked-in OpenAPI artifact is missing or stale.",
    )
    args = parser.parse_args(argv)
    rendered = render_openapi()

    if args.check:
        return _check_artifact(rendered)

    OPENAPI_OUTPUT_PATH.write_text(rendered, encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
