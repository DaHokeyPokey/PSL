from __future__ import annotations

import argparse
import asyncio
import sys
from collections.abc import Sequence
from datetime import date

from app.core.config import get_settings
from app.db.session import get_sessionmaker
from app.modules.sandbox.services import (
    SandboxClockOutOfRangeError,
    SandboxClockState,
    describe_clock,
    read_clock_offset,
    sandbox_is_enabled,
    set_clock_offset,
)

SANDBOX_DISABLED_MESSAGE = (
    "The sandbox clock needs PSL_SANDBOX_ENABLED in a local, development, or test environment."
)
OUT_OF_RANGE_MESSAGE = "The sandbox clock can move at most 10 years from real time."
SAFE_FAILURE_MESSAGE = (
    "Sandbox clock command failed. Check database configuration and connectivity."
)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.cli.sandbox",
        description="Run local season sandbox commands.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    clock = subparsers.add_parser(
        "clock",
        help="Show the sandbox clock, or move it with one of the options.",
    )
    move = clock.add_mutually_exclusive_group()
    move.add_argument(
        "--advance-days",
        type=int,
        help="Move the sandbox clock by this many days; negative moves back.",
    )
    move.add_argument(
        "--date",
        type=date.fromisoformat,
        help="Move the sandbox clock to midday on this date (YYYY-MM-DD) in America/New_York.",
    )
    move.add_argument(
        "--reset",
        action="store_true",
        help="Move the sandbox clock back to real time.",
    )
    return parser


async def _clock(args: argparse.Namespace) -> SandboxClockState:
    async with get_sessionmaker()() as db:
        if args.reset or args.advance_days is not None or args.date is not None:
            offset = await set_clock_offset(
                db,
                advance_days=args.advance_days,
                target_date=args.date,
                actor_user_id=None,
                request_id=None,
            )
        else:
            offset = await read_clock_offset(db)
            await db.commit()
    return describe_clock(offset)


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    try:
        if not sandbox_is_enabled(get_settings()):
            print(SANDBOX_DISABLED_MESSAGE, file=sys.stderr)
            return 1
        state = asyncio.run(_clock(args))
    except SandboxClockOutOfRangeError:
        print(OUT_OF_RANGE_MESSAGE, file=sys.stderr)
        return 1
    except Exception:
        print(SAFE_FAILURE_MESSAGE, file=sys.stderr)
        return 1

    print(f"Sandbox now: {state.now.isoformat()}")
    print(f"Real now: {state.real_now.isoformat()}")
    print(f"Offset: {state.offset_seconds} seconds")
    print(f"Business today: {state.business_today.isoformat()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
