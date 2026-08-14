import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _rules(name: str) -> list[str]:
    return [
        line.strip()
        for line in (ROOT / name).read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]


def _is_git_ignored(path: str) -> bool:
    result = subprocess.run(
        ["git", "check-ignore", "--no-index", "--quiet", "--", path],
        cwd=ROOT,
        check=False,
    )
    return result.returncode == 0


def test_gitignore_rules_are_unique_grouped_and_project_tools_remain_local() -> None:
    text = (ROOT / ".gitignore").read_text(encoding="utf-8")
    rules = _rules(".gitignore")

    assert len(rules) == len(set(rules))
    for heading in (
        "# Python",
        "# Node",
        "# IDE and editor",
        "# Environment and secrets",
        "# Runtime data",
        "# Project tooling",
    ):
        assert heading in text

    assert {"prompts/", ".lazytrails/", ".agents/", ".pi-subagents/"} <= set(rules)
    assert {"AGENTS.md", "**/AGENTS.md", "skills-lock.json"} <= set(rules)
    assert not any(
        rule.startswith(".lazytrails/") and rule != ".lazytrails/" for rule in rules
    )


def test_gitignore_preserves_secrets_examples_dependencies_and_local_outputs() -> None:
    secret_paths = (
        ".env",
        ".env.production",
        "backend/.env",
        "backend/.env.production",
        "frontend/.env",
        "frontend/.env.production",
    )
    example_paths = (".env.example", ".env.sample", "backend/.env.beta-test.example")
    ignored_paths = (
        "node_modules/package.json",
        "frontend/node_modules/package.json",
        ".venv/pyvenv.cfg",
        "backend/.venv/pyvenv.cfg",
        "venv/pyvenv.cfg",
        "env/pyvenv.cfg",
        "__pycache__/module.pyc",
        ".pytest_cache/v/cache/nodeids",
        ".mypy_cache/3.14/app/data.json",
        ".ruff_cache/content/cache",
        "frontend/.vite/manifest.json",
        "dist/app.js",
        "build/app.js",
        "coverage/index.html",
        "local-data/cards.json",
        "logs/app.log",
        "tmp/session.json",
        "temp/session.json",
        "local.sqlite",
        "database.db",
    )

    for path in secret_paths + ignored_paths:
        assert _is_git_ignored(path), path
    for path in example_paths:
        assert not _is_git_ignored(path), path


def test_dockerignore_remains_restrictive_and_unique() -> None:
    rules = set(_rules(".dockerignore"))

    assert len(rules) == len(_rules(".dockerignore"))
    assert {
        ".env",
        ".env.*",
        "backend/.env.*",
        "frontend/.env.*",
        "node_modules",
        "frontend/node_modules",
        ".venv",
        "venv",
        "backend/.venv",
        "backend/venv",
        "frontend/dist",
        "backend/profile-uploads",
        "__pycache__",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
        "coverage",
        "*.pyc",
        "*.log",
        "*.sqlite",
        "*.db",
        ".lazytrails",
        "backend/tests",
        "frontend/tests",
    } <= rules


def test_lazytrails_workflow_state_stays_ignored_and_untracked() -> None:
    assert _is_git_ignored(".lazytrails/state/workflow-state.md")
    assert _is_git_ignored(".lazytrails/output/check.txt")

    tracked = subprocess.run(
        ["git", "ls-files", "--", ".lazytrails"],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.splitlines()
    assert tracked == []
