"""Choose which push-CI checks a feature branch needs (#462).

A feature push may skip the PostgreSQL, Playwright, k6 or Docker checks only when the whole
branch diff against origin/nightly stays inside one known area. Anything else (another event
or ref, missing or ambiguous history, a failed or empty diff, an unknown path, or more than
one area) selects the full suite. Writes the step outputs ``full``, ``postgres``, ``e2e`` and
``docker`` plus a step summary that names the area or the reason for the full suite.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from dataclasses import dataclass
from fnmatch import fnmatchcase

BASE_REF = "refs/remotes/origin/nightly"
FEATURE_REF_PREFIX = "refs/heads/feature/"
# Feature folders a change may stay inside alone; shared and security code stays full.
REDUCED_FEATURES = frozenset(
    {"decks", "home", "matches", "playoffs", "results", "schedule", "seasons", "standings", "vault"}
)
# (pattern, area, checks), first match wins. Like a bash case pattern, * also matches "/".
_AREAS = (
    ("README.md", "docs", ()),
    ("docs/*.md", "docs", ()),
    ("backend/tests/integration/test_*.py", "postgres", ("postgres",)),
    # Plain E2E skips this spec; only the built-image Docker check gives it a server.
    ("frontend/e2e/production-csp.spec.ts", "production-browser", ("docker",)),
    ("frontend/e2e/*.spec.ts", "e2e", ("e2e",)),
    ("frontend/src/features/*/*.css", "feature", ("e2e", "docker")),
    ("frontend/src/features/*/*.tsx", "feature", ("e2e", "docker")),
)
_CHECK_NAMES = (
    ("postgres", "PostgreSQL integration"),
    ("e2e", "Playwright E2E"),
    ("full", "k6 smoke"),
    ("docker", "Docker migration gate, built image and production CSP browser check"),
)


@dataclass(frozen=True)
class Selection:
    full: bool = True
    postgres: bool = True
    e2e: bool = True
    docker: bool = True
    area: str = ""
    reason: str = ""


def _git(*args: str) -> str | None:
    """Return git's output, or None when the command fails."""
    result = subprocess.run(
        ["git", *args], capture_output=True, encoding="utf-8", errors="surrogateescape"
    )
    return result.stdout if result.returncode == 0 else None


def _code(text: str) -> str:
    """Render a file name as one Markdown code span on one line.

    JSON escapes newlines and other control characters, so a name can neither break the
    summary nor start a workflow command in the log; the backtick escape keeps the span whole.
    """
    return "`" + json.dumps(text).replace("`", "\\u0060") + "`"


def _area(path: str) -> tuple[str, tuple[str, ...]] | None:
    for pattern, area, checks in _AREAS:
        if fnmatchcase(path, pattern):
            if area == "feature":
                area = path.removeprefix("frontend/src/features/").split("/", 1)[0]
                if area not in REDUCED_FEATURES:
                    return None
            return area, checks
    return None


def select(event_name: str, ref: str) -> Selection:
    if event_name != "push" or not ref.startswith(FEATURE_REF_PREFIX):
        return Selection(reason="not a feature branch push")
    bases = (_git("merge-base", "--all", BASE_REF, "HEAD") or "").split()
    if not bases:
        return Selection(reason="no merge base with origin/nightly")
    if len(bases) > 1:
        return Selection(reason="more than one merge base with origin/nightly")
    # The whole branch counts, not the last commit, and both sides of a rename count.
    diff = _git("diff", "--name-only", "--no-renames", "-z", bases[0], "HEAD", "--")
    if diff is None:
        return Selection(reason="branch diff failed")
    paths = [path for path in diff.split("\0") if path]
    if not paths:
        return Selection(reason="branch diff is empty")
    area = ""
    checks: set[str] = set()
    for path in paths:
        match = _area(path)
        if match is None:
            return Selection(reason=f"path outside the reduced areas: {_code(path)}")
        if area and match[0] != area:
            return Selection(reason=f"branch spans more than one area: `{area}`, `{match[0]}`")
        area = match[0]
        checks.update(match[1])
    return Selection(
        full=False,
        postgres="postgres" in checks,
        e2e="e2e" in checks,
        docker="docker" in checks,
        area=area,
    )


def main() -> int:
    selection = select(os.environ.get("GITHUB_EVENT_NAME", ""), os.environ.get("GITHUB_REF", ""))
    flags = {
        "full": selection.full,
        "postgres": selection.postgres,
        "e2e": selection.e2e,
        "docker": selection.docker,
    }
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        output.writelines(f"{name}={str(value).lower()}\n" for name, value in flags.items())

    checks = ["backend, frontend"] + [label for name, label in _CHECK_NAMES if flags[name]]
    result = (
        f"full suite ({selection.reason})"
        if selection.full
        else f"reduced to the `{selection.area}` area"
    )
    summary = (
        "## Push CI check selection\n\n"
        f"- Selection: {result}\n"
        f"- Selected checks: {'; '.join(checks)}\n"
    )
    print(summary)
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as step_summary:
            step_summary.write(summary)
    return 0


if __name__ == "__main__":
    sys.exit(main())
