from __future__ import annotations

import argparse
import asyncio
import sys
from collections.abc import Sequence

from app.db.session import get_sessionmaker
from app.modules.auth.services import (
    AdminBootstrapUserNotFoundError,
    grant_admin_role_by_identifier,
)


SAFE_FAILURE_MESSAGE = "Admin bootstrap failed. Check database configuration and connectivity."


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.cli.admin",
        description="Run local PSL backend operator commands.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    grant_admin = subparsers.add_parser(
        "grant-admin",
        help="Grant the global Admin role to an existing user.",
    )
    grant_admin.add_argument(
        "--identifier",
        required=True,
        help="Existing user's email address or username.",
    )

    return parser


async def _grant_admin(identifier: str) -> int:
    sessionmaker = get_sessionmaker()
    async with sessionmaker() as db:
        result = await grant_admin_role_by_identifier(db, identifier=identifier)

    if result.granted:
        print("Admin role granted.")
    else:
        print("Admin role already present.")
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        if args.command == "grant-admin":
            return asyncio.run(_grant_admin(args.identifier))
    except AdminBootstrapUserNotFoundError:
        print("No user found for that identifier.", file=sys.stderr)
        return 1
    except Exception:
        print(SAFE_FAILURE_MESSAGE, file=sys.stderr)
        return 1

    parser.error("Unknown command.")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

