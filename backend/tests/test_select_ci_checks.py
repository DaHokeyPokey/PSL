"""Push-CI check selection on real, disposable git histories (#462)."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import scripts.select_ci_checks as select_ci_checks  # type: ignore[import-not-found]  # noqa: E402

FULL = {"full": "true", "postgres": "true", "e2e": "true"}


class Repo:
    def __init__(self, path: Path) -> None:
        self.path = path

    def git(self, *args: str) -> str:
        result = subprocess.run(
            ["git", *args], cwd=self.path, check=True, capture_output=True, text=True
        )
        return result.stdout.strip()

    def commit(self, files: dict[str, str], message: str = "change") -> str:
        for name, text in files.items():
            target = self.path / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text, encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Repo:
    """A nightly branch mirrored to origin/nightly, with feature/x checked out on top."""
    # Keep the developer's git config (signing, hooks, templates) out of the fixture.
    config = tmp_path / "gitconfig"
    config.write_text("", encoding="utf-8")
    for name, value in {
        "GIT_CONFIG_GLOBAL": str(config),
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_AUTHOR_NAME": "CI test",
        "GIT_AUTHOR_EMAIL": "ci@example.test",
        "GIT_COMMITTER_NAME": "CI test",
        "GIT_COMMITTER_EMAIL": "ci@example.test",
    }.items():
        monkeypatch.setenv(name, value)
    path = tmp_path / "repo"
    path.mkdir()
    repo = Repo(path)
    repo.git("init", "-q", "-b", "nightly")
    repo.commit(
        {
            "README.md": "base\n",
            "backend/app/main.py": "app\n",
            "frontend/src/features/decks/Card.tsx": "card\n",
        }
    )
    repo.git("update-ref", "refs/remotes/origin/nightly", "HEAD")
    repo.git("switch", "-q", "-c", "feature/x")
    monkeypatch.chdir(path)
    return repo


def select(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    event: str = "push",
    ref: str = "refs/heads/feature/x",
) -> tuple[dict[str, str], str]:
    output = tmp_path / "github-output"
    summary = tmp_path / "step-summary"
    monkeypatch.setenv("GITHUB_EVENT_NAME", event)
    monkeypatch.setenv("GITHUB_REF", ref)
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))

    assert select_ci_checks.main() == 0

    lines = output.read_text(encoding="utf-8").splitlines()
    outputs = dict(line.split("=", 1) for line in lines)
    assert len(outputs) == len(lines)
    return outputs, summary.read_text(encoding="utf-8")


@pytest.mark.parametrize(
    ("files", "area", "checks"),
    [
        pytest.param(
            {"frontend/src/features/decks/Card.tsx": "x\n", "frontend/src/features/decks/deck.css": "x\n"},
            "decks",
            {"e2e": "true"},
            id="one-feature-folder",
        ),
        pytest.param({"README.md": "x\n", "docs/software/README.md": "x\n"}, "docs", {}, id="docs"),
        pytest.param(
            {"backend/tests/integration/test_vault.py": "x\n"},
            "postgres",
            {"postgres": "true"},
            id="integration-tests",
        ),
        pytest.param({"frontend/e2e/login.spec.ts": "x\n"}, "e2e", {"e2e": "true"}, id="e2e-spec"),
        # Plain E2E skips this spec; only the manual image run (image.yml) gives it a server.
        pytest.param(
            {"frontend/e2e/production-csp.spec.ts": "x\n"},
            "production-browser",
            {},
            id="production-csp-spec",
        ),
    ],
)
def test_one_known_area_runs_the_baseline_and_only_its_checks(
    repo: Repo,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    files: dict[str, str],
    area: str,
    checks: dict[str, str],
) -> None:
    for name, text in files.items():
        repo.commit({name: text})

    outputs, summary = select(tmp_path, monkeypatch)

    assert outputs == {"full": "false", "postgres": "false", "e2e": "false"} | checks
    assert f"reduced to the `{area}` area" in summary
    assert "- Selected checks: backend, frontend" in summary


@pytest.mark.parametrize(
    ("files", "checks"),
    [
        pytest.param(
            {"backend/app/main.py": "changed\n"},
            "backend, frontend; PostgreSQL integration; Playwright E2E; k6 smoke",
            id="full-suite",
        ),
        pytest.param({"frontend/e2e/production-csp.spec.ts": "x\n"}, "backend, frontend", id="production-csp-spec"),
        pytest.param({"frontend/src/features/decks/deck.css": "x\n"}, "backend, frontend; Playwright E2E", id="feature-css"),
    ],
)
def test_selector_emits_no_docker_flag_and_names_no_docker_check(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, files: dict[str, str], checks: str
) -> None:
    # Push CI builds no image (D-276): only the manual image run has the Docker checks.
    repo.commit(files)

    outputs, summary = select(tmp_path, monkeypatch)

    assert "docker" not in outputs
    assert "docker" not in summary.casefold()
    assert f"- Selected checks: {checks}\n" in summary


def test_earlier_risky_commit_followed_by_docs_runs_full(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo.commit({"backend/app/main.py": "changed\n"})
    repo.commit({"docs/software/README.md": "docs only\n"})

    outputs, summary = select(tmp_path, monkeypatch)

    assert outputs == FULL
    assert "full suite" in summary
    assert "backend/app/main.py" in summary
    assert "k6 smoke" in summary


@pytest.mark.parametrize(
    ("source", "target"),
    [
        ("frontend/src/features/decks/Card.tsx", "frontend/src/features/home/Card.tsx"),
        ("backend/app/main.py", "docs/main.md"),
    ],
)
def test_rename_counts_both_sides(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, source: str, target: str
) -> None:
    (repo.path / target).parent.mkdir(parents=True, exist_ok=True)
    repo.git("mv", source, target)
    repo.git("commit", "-q", "-m", "rename")

    outputs, summary = select(tmp_path, monkeypatch)

    assert outputs == FULL
    assert "full suite" in summary


@pytest.mark.parametrize(
    "files",
    [
        pytest.param({"docs/a.md": "x\n", "frontend/src/features/decks/A.tsx": "x\n"}, id="two-areas"),
        pytest.param({"frontend/src/features/admin/Admin.tsx": "x\n"}, id="unlisted-feature"),
        pytest.param({"frontend/src/components/Button.tsx": "x\n"}, id="shared-component"),
        pytest.param({"frontend/src/features/decks/deckApi.ts": "x\n"}, id="feature-logic"),
        pytest.param({"Docs/a.md": "x\n"}, id="case-differs"),
        pytest.param({".github/workflows/ci.yml": "x\n"}, id="workflow"),
    ],
)
def test_mixed_or_unknown_paths_run_full(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, files: dict[str, str]
) -> None:
    repo.commit(files)

    outputs, summary = select(tmp_path, monkeypatch)

    assert outputs == FULL
    assert "full suite" in summary


def test_missing_merge_base_runs_full(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo.commit({"docs/a.md": "x\n"})
    repo.git("update-ref", "-d", "refs/remotes/origin/nightly")

    outputs, summary = select(tmp_path, monkeypatch)

    assert outputs == FULL
    assert "no merge base" in summary


def test_unrelated_history_runs_full(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo.git("switch", "-q", "--orphan", "feature/orphan")
    repo.commit({"docs/a.md": "x\n"})

    outputs, summary = select(tmp_path, monkeypatch, ref="refs/heads/feature/orphan")

    assert outputs == FULL
    assert "no merge base" in summary


def test_multiple_merge_bases_run_full(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Criss-cross merges leave two best common ancestors.
    feature_side = repo.commit({"docs/a.md": "feature\n"})
    repo.git("switch", "-q", "nightly")
    nightly_side = repo.commit({"docs/b.md": "nightly\n"})
    repo.git("merge", "-q", "--no-edit", feature_side)
    repo.git("update-ref", "refs/remotes/origin/nightly", "HEAD")
    repo.git("switch", "-q", "feature/x")
    repo.git("merge", "-q", "--no-edit", nightly_side)
    assert len(repo.git("merge-base", "--all", "refs/remotes/origin/nightly", "HEAD").split()) == 2

    outputs, summary = select(tmp_path, monkeypatch)

    assert outputs == FULL
    assert "more than one merge base" in summary


def test_empty_branch_diff_runs_full(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo.commit({"backend/app/main.py": "changed\n"})
    repo.commit({"backend/app/main.py": "app\n"})

    outputs, summary = select(tmp_path, monkeypatch)

    assert outputs == FULL
    assert "branch diff is empty" in summary


def test_failed_diff_runs_full(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo.commit({"docs/a.md": "x\n"})
    real_git = select_ci_checks._git

    def git_without_diff(*args: str) -> str | None:
        return None if args[0] == "diff" else real_git(*args)

    monkeypatch.setattr(select_ci_checks, "_git", git_without_diff)

    outputs, summary = select(tmp_path, monkeypatch)

    assert outputs == FULL
    assert "branch diff failed" in summary


@pytest.mark.parametrize(
    ("event", "ref"),
    [
        ("push", "refs/heads/nightly"),
        ("push", "refs/heads/beta"),
        ("push", "refs/heads/main"),
        ("push", "refs/heads/hotfix/x"),
        ("push", "refs/heads/Feature/x"),
        ("workflow_dispatch", "refs/heads/feature/x"),
    ],
)
def test_only_feature_pushes_can_reduce_checks(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, event: str, ref: str
) -> None:
    repo.commit({"docs/a.md": "x\n"})

    outputs, summary = select(tmp_path, monkeypatch, event=event, ref=ref)

    assert outputs == FULL
    assert "not a feature branch push" in summary


def assert_escaped_reason(summary: str, name: str) -> None:
    lines = summary.splitlines()
    assert len(lines) == 4
    escaped = json.dumps(name).replace("`", "\\u0060")
    assert lines[2] == f"- Selection: full suite (path outside the reduced areas: `{escaped}`)"
    assert lines[2].count("`") == 2


def test_summary_escapes_a_backtick_in_a_path_without_changing_outputs(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo.commit({"backend/a`b.py": "x\n"})

    outputs, summary = select(tmp_path, monkeypatch)

    assert outputs == FULL
    assert_escaped_reason(summary, "backend/a`b.py")


def test_summary_escapes_a_newline_in_a_path_without_changing_outputs(
    repo: Repo, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The Windows build of git drops such a name from the index, so stub the diff output.
    name = "backend/a\n## b.py"
    repo.commit({"docs/a.md": "x\n"})
    real_git = select_ci_checks._git

    def git_with_odd_name(*args: str) -> str | None:
        return f"{name}\0" if args[0] == "diff" else real_git(*args)

    monkeypatch.setattr(select_ci_checks, "_git", git_with_odd_name)

    outputs, summary = select(tmp_path, monkeypatch)

    assert outputs == FULL
    assert_escaped_reason(summary, name)
