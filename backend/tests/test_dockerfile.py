import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from app.core.config import Settings

ROOT = Path(__file__).resolve().parents[2]


def _require_placeholder(example: str, expected_line: str) -> None:
    if expected_line not in example:
        key = expected_line.split("=", 1)[0]
        raise AssertionError(f"{key} must use a non-secret placeholder")


def test_production_image_copies_frontend_dist_where_backend_serves_it() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    assert "COPY --from=frontend-build /app/frontend/dist /frontend/dist" in dockerfile


def test_production_image_pins_uv_to_project_required_version() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    pyproject = (ROOT / "backend" / "pyproject.toml").read_text(encoding="utf-8")
    required_version = re.search(r'required-version = "==([^\"]+)"', pyproject)

    assert required_version is not None
    assert "FROM python:3.14-slim-bookworm" in dockerfile
    assert f"COPY --from=ghcr.io/astral-sh/uv:{required_version.group(1)} /uv /uvx /bin/" in dockerfile


def test_production_image_uses_fixed_non_root_identity_and_avatar_ownership() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    assert "addgroup --system --gid 10001 psl" in dockerfile
    assert "adduser --system --uid 10001 --gid 10001 --no-create-home psl" in dockerfile
    assert "chown -R 10001:10001 /app/data/avatars" in dockerfile
    assert "USER 10001:10001" in dockerfile


def test_non_root_runtime_has_writable_uv_runtime_paths() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    assert "HOME=/tmp" in dockerfile
    assert "UV_CACHE_DIR=/tmp/uv-cache" in dockerfile
    assert dockerfile.index("RUN uv sync --frozen --no-dev") < dockerfile.index("HOME=/tmp")


def test_production_image_healthcheck_probes_readyz() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    assert (
        'HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 '
        'CMD ["python", "-c",'
    ) in dockerfile
    assert "urllib.request" in dockerfile
    assert "/readyz" in dockerfile


@pytest.mark.parametrize("service_name", ["PSL", "migrate", "bootstrap-admin"])
def test_compose_service_drops_capabilities_without_read_only_root(service_name: str) -> None:
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")
    # A service block is its header plus every following blank or 4+-space-indented line.
    match = re.search(rf"^  {re.escape(service_name)}:\n((?:    .*\n|\n)*)", compose, re.MULTILINE)

    assert match is not None
    service = match.group(1)
    assert "    cap_drop:\n      - ALL" in service
    assert "    security_opt:\n      - no-new-privileges:true" in service
    assert "read_only: true" not in service


def test_software_docs_cover_readiness_runtime_identity_and_image_policy() -> None:
    docs = (ROOT / "docs" / "software" / "README.md").read_text(encoding="utf-8")

    assert "/readyz" in docs
    assert "10001:10001" in docs
    assert "immutable digest" in docs


def test_production_image_startup_only_runs_api_server() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    assert "alembic upgrade head" not in dockerfile
    assert "bootstrap-admin-from-env" not in dockerfile
    assert 'CMD ["uv", "run", "--no-sync", "uvicorn"' in dockerfile


def test_compose_declares_explicit_one_shot_database_operations() -> None:
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")

    assert "  migrate:" in compose
    assert 'profiles: ["ops"]' in compose
    assert 'command: ["uv", "run", "--no-sync", "alembic", "upgrade", "head"]' in compose
    assert "restart: \"no\"" in compose
    assert "  bootstrap-admin:" in compose
    migrate_service = compose.split("  migrate:", 1)[1].split("  bootstrap-admin:", 1)[0]
    assert "PSL_AUDIT_CORRELATION_KEY=${PSL_AUDIT_CORRELATION_KEY:?" in migrate_service
    assert (
        'command: ["uv", "run", "--no-sync", "python", "-m", "app.cli.admin", '
        '"bootstrap-admin-from-env"]'
    ) in compose
    web_service = compose.split("  migrate:", 1)[0]
    assert "alembic upgrade head" not in web_service
    assert "bootstrap-admin-from-env" not in web_service
    assert "PSL_BOOTSTRAP_ADMIN_" not in web_service


def test_deployment_docs_gate_web_start_on_migration_success() -> None:
    docs = (ROOT / "docs" / "database" / "README.md").read_text(encoding="utf-8")

    assert "docker compose --profile ops run --name psl-migrate migrate" in docs
    assert "docker rm psl-migrate" in docs
    assert "docker logs psl-migrate" in docs
    assert "Do not run `docker compose up -d PSL` after migration failure." in docs


def test_ci_runs_postgres_integration_against_a_migrated_database() -> None:
    workflow = _workflow_text("ci-validation.yml")

    assert "backend-postgres-integration:" in workflow
    assert "image: postgres:16" in workflow
    assert "uv run alembic upgrade head" in workflow
    assert "uv run python -m pytest tests/integration -m integration" in workflow
    # The alpine stand-in for migrate and web is gone; the image run migrates the real image.
    assert "docker-migration-gate" not in workflow
    assert "alpine:" not in workflow


def test_compose_passes_shared_auth_rate_limit_key_to_web_service() -> None:
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")
    web_service = compose.split("  migrate:", 1)[0]

    assert "PSL_AUTH_RATE_LIMIT_KEY=${PSL_AUTH_RATE_LIMIT_KEY:?" in web_service


def test_compose_passes_sandbox_switch_to_web_service_off_by_default() -> None:
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")
    web_service = compose.split("  migrate:", 1)[0]

    assert "PSL_SANDBOX_ENABLED=${PSL_SANDBOX_ENABLED:-false}" in web_service


def test_beta_runtime_forces_one_worker_and_explicit_proxy_headers() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")

    assert '"--workers", "1"' in dockerfile
    assert '"--proxy-headers"' in dockerfile
    assert "FORWARDED_ALLOW_IPS=${FORWARDED_ALLOW_IPS:?" in compose


def test_beta_runtime_is_reachable_only_through_local_host_proxy() -> None:
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")

    assert '"127.0.0.1:8000:8000"' in compose


def test_beta_runtime_uses_portable_named_avatar_volume() -> None:
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")

    assert "      - psl_avatars:/app/data/avatars" in compose
    assert "  psl_avatars:\n    name: psl_avatars" in compose
    assert "/app/data/avatars:/app/data/avatars" not in compose


def _environment_assignment_names(text: str) -> set[str]:
    return set(re.findall(r"^\s*(?:-\s*)?([A-Z][A-Z0-9_]*)=", text, re.MULTILINE))


def test_beta_environment_is_complete_across_template_compose_and_settings() -> None:
    example = (ROOT / "backend" / ".env.beta-test.example").read_text(encoding="utf-8")
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    dockerignore = (ROOT / ".dockerignore").read_text(encoding="utf-8")

    template_names = _environment_assignment_names(example)
    compose_names = _environment_assignment_names(compose)
    settings_names = {f"PSL_{name.upper()}" for name in Settings.model_fields}

    assert template_names - compose_names == set()
    assert template_names - settings_names == {"FORWARDED_ALLOW_IPS"}
    assert settings_names - template_names == {
        "PSL_APP_NAME",
        "PSL_PROFILE_AVATAR_STORAGE_DIR",
    }
    assert ".env\n" in dockerignore and ".env.*" in dockerignore
    for secret_name in (
        "PSL_DATABASE_URL",
        "PSL_AUTH_RATE_LIMIT_KEY",
        "PSL_AUDIT_CORRELATION_KEY",
        "PSL_RESEND_API_KEY",
        "PSL_BOOTSTRAP_ADMIN_PASSWORD",
    ):
        assert secret_name not in dockerfile


def test_beta_environment_example_contains_placeholders_not_credentials() -> None:
    example = (ROOT / "backend" / ".env.beta-test.example").read_text(encoding="utf-8")

    for expected_line in (
        "PSL_FRONTEND_BASE_URL=https://<public-hostname>",
        "PSL_DATABASE_URL=postgresql+asyncpg://<user>:<password>@<host>:5432/<database>",
        "FORWARDED_ALLOW_IPS=<trusted-local-proxy-ip-or-network>",
        "PSL_EMAIL_FROM=<sender-email>",
        "PSL_EMAIL_REPLY_TO=<reply-to-email>",
        "PSL_RESEND_API_KEY=<resend-api-key>",
        "PSL_BOOTSTRAP_ADMIN_EMAIL=<admin-email>",
        "PSL_BOOTSTRAP_ADMIN_USERNAME=<admin-username>",
        "PSL_BOOTSTRAP_ADMIN_PASSWORD=<admin-password>",
        "PSL_BOOTSTRAP_ADMIN_DISPLAY_NAME=<admin-display-name>",
    ):
        _require_placeholder(example, expected_line)


def _workflow_text(name: str) -> str:
    return (ROOT / ".github" / "workflows" / name).read_text(encoding="utf-8")


def _workflow_job(workflow: str, name: str) -> str:
    _, header, body = _without_comment_lines(workflow).partition(f"\n  {name}:\n")
    assert header, f"Missing workflow job: {name}"
    return re.split(r"\n  [\w-]+:\n", body, maxsplit=1)[0]


def _job_needs(job: str) -> set[str]:
    needs = job.partition("    needs: ")[2].partition("\n")[0].strip("[]")
    return {name.strip() for name in needs.split(",") if name.strip()}


def _workflow_jobs(workflow: str) -> set[str]:
    jobs = _without_comment_lines(workflow).partition("\njobs:\n")[2]
    return set(re.findall(r"^  ([\w-]+):\n", jobs, re.MULTILINE))


def _workflow_triggers(workflow: str) -> set[str]:
    on = _without_comment_lines(workflow).partition("\non:\n")[2]
    block = re.split(r"\n(?=\S)", on, maxsplit=1)[0]
    return set(re.findall(r"^  ([a-z_]+):", block, re.MULTILINE))


def _workflows_started_by(events: set[str]) -> dict[str, str]:
    """Each workflow one of these events starts, plus every reusable workflow it calls."""
    pending = [
        path.name
        for path in sorted((ROOT / ".github" / "workflows").glob("*.yml"))
        if _workflow_triggers(path.read_text(encoding="utf-8")) & events
    ]
    started: dict[str, str] = {}
    while pending:
        name = pending.pop()
        if name not in started:
            started[name] = _workflow_text(name)
            pending += re.findall(r"uses: \./\.github/workflows/([\w.-]+)", started[name])
    return started


def _workflow_step(job: str, name: str) -> str:
    _, header, body = job.partition(f"      - name: {name}\n")
    assert header, f"Missing workflow step: {name}"
    return body.partition("\n      - ")[0]


def _step_script(job: str, name: str) -> str:
    script = _workflow_step(job, name).partition("        run: |\n")[2]
    return "\n".join(line.removeprefix("          ") for line in script.splitlines())


def _step_env(job: str, name: str, expressions: dict[str, str]) -> dict[str, str]:
    # The step's env block, with each ${{ }} value taken from `expressions` as Actions would fill it.
    block = _workflow_step(job, name).partition("        env:\n")[2].partition("        run: |\n")[0]
    env = {}
    for line in block.splitlines():
        key, _, value = line.strip().partition(": ")
        if value.startswith("${{ "):
            expression = value.removeprefix("${{ ").removesuffix(" }}")
            assert expression in expressions, f"{name} reads {value}"
            value = expressions[expression]
        env[key] = value
    return env


def test_ci_controls_uv_version_and_reports_installed_version() -> None:
    pyproject = (ROOT / "backend" / "pyproject.toml").read_text(encoding="utf-8")
    workflow = _workflow_text("ci-validation.yml")

    assert 'required-version = "==0.13.5"' in pyproject
    assert workflow.count("version-file: backend/pyproject.toml") == 4
    assert "id: setup-uv" in workflow
    assert "steps.setup-uv.outputs.uv-version" in workflow
    assert "uv --version" in workflow
    assert "uv sync --frozen" in workflow
    assert "npm ci" in workflow


def test_all_workflow_actions_use_full_sha_and_release_comment() -> None:
    action_pattern = re.compile(
        r"^\s*(?:-\s+)?uses: (?P<action>[^@\s]+)@(?P<sha>[0-9a-f]{40})\s+# (?P<version>v\d+(?:\.\d+){0,2})$"
    )

    for workflow_path in sorted((ROOT / ".github" / "workflows").glob("*.yml")):
        for line_number, line in enumerate(
            workflow_path.read_text(encoding="utf-8").splitlines(), start=1
        ):
            if "uses:" not in line:
                continue
            if "uses: ./.github/workflows/" in line:
                continue
            assert action_pattern.match(line), f"unreviewed Action ref at {workflow_path}:{line_number}"


def test_no_workflow_triggers_on_pull_request_target() -> None:
    # GitHub refuses to start pull_request_target on public repositories by default, so such a
    # run ends in startup_failure on every PR; it would also hand fork code a write token.
    for workflow_path in sorted((ROOT / ".github" / "workflows").glob("*.yml")):
        workflow = _without_comment_lines(workflow_path.read_text(encoding="utf-8"))
        assert "pull_request_target" not in workflow, workflow_path.name


def test_workflow_concurrency_cancels_same_branch_runs_and_queues_channel_publishes() -> None:
    ci = _workflow_text("ci.yml")
    image = _workflow_text("image.yml")
    release = _workflow_text("release.yml")
    labeler = _workflow_text("labeler.yml")
    label_sync = _workflow_text("label-sync.yml")
    publication = _workflow_job(image, "docker-image")

    # Each publishing branch owns one channel. Nightly and main must not share a queue.
    assert (
        "    concurrency:\n"
        "      group: ghcr-${{ github.ref_name }}\n"
        "      cancel-in-progress: false\n"
    ) in publication
    assert image.count("concurrency:") == 1
    # Only feature and hotfix pushes share a per-ref group and cancel a superseded run. Every
    # other run (each nightly or main push, a rerun, a dispatch) gets its own group, so
    # nothing cancels it: each of those commits keeps its own complete result.
    assert (
        "concurrency:\n"
        "  group: ${{ github.event_name == 'push' && (startsWith(github.ref, 'refs/heads/feature/') || "
        "startsWith(github.ref, 'refs/heads/hotfix/')) && format('ci-{0}', github.ref) || "
        "format('ci-{0}-{1}', github.ref, github.run_id) }}\n"
        "  cancel-in-progress: true\n"
    ) in _without_comment_lines(ci)
    assert "github.event.pull_request.number" not in ci
    assert ci.count("concurrency:") == 1
    assert "group: release-${{ github.ref }}" in release
    assert "cancel-in-progress: false" in release
    assert "group: labeler-${{ github.event_name }}-${{ github.event.pull_request.number }}" in labeler
    assert "cancel-in-progress: true" in labeler
    assert "group: label-sync-${{ github.ref }}" in label_sync
    assert "cancel-in-progress: false" in label_sync


def test_ci_validates_all_development_and_release_branch_pushes() -> None:
    workflow = _without_comment_lines(_workflow_text("ci.yml"))
    push = workflow.partition("  push:\n    branches:\n")[2].partition("\n\n")[0]
    branches = {line.strip().removeprefix("- ").strip("'\"") for line in push.splitlines()}
    assert branches == {"feature/**", "hotfix/**", "nightly", "main"}


def test_push_and_pull_request_ci_never_builds_starts_or_publishes_an_image() -> None:
    # D-314: only image.yml builds an image, and the only push that starts it is a push to main
    # (its push filter is checked with its triggers). A called suite runs as its caller.
    started = _workflows_started_by({"push", "pull_request", "pull_request_target"})

    assert {"ci.yml", "ci-pr.yml", "ci-validation.yml", "image.yml"} <= started.keys()
    assert "image.yml" not in _workflows_started_by({"pull_request", "pull_request_target"})
    for name, workflow in started.items():
        if name == "image.yml":
            continue
        for forbidden in (
            "docker/build-push-action@",
            "docker/setup-buildx-action@",
            "docker/login-action@",
            "docker build",
            "docker buildx",
            "docker push",
            "docker run",
            "docker compose",
            "packages: write",
        ):
            assert forbidden not in workflow, (name, forbidden)


def test_push_ci_calls_the_shared_suite_and_defines_no_validation_job_of_its_own() -> None:
    workflow = _workflow_text("ci.yml")
    validation = _workflow_job(workflow, "validation")

    assert _workflow_jobs(workflow) == {"risk", "validation"}
    assert workflow.count("runs-on:") == 1
    assert _job_needs(validation) == {"risk"}
    # A failed risk job leaves its outputs empty, and the suite runs a check on an empty input.
    assert "    if: ${{ !cancelled() }}\n" in validation
    assert "    permissions:\n      contents: read\n" in validation
    assert "    uses: ./.github/workflows/ci-validation.yml\n" in validation
    inputs = validation.partition("    with:\n")[2]
    assert {line.strip() for line in inputs.splitlines() if line.strip()} == {
        f"{name}: ${{{{ needs.risk.outputs.{name} }}}}" for name in ("full", "postgres", "e2e")
    }
    assert "workflow_call:" not in workflow
    assert "workflow_call:" in _workflow_text("ci-validation.yml")
    assert "publish_image" not in workflow
    assert "inputs:" not in workflow.partition("\njobs:\n")[0]


def test_ci_limits_package_write_to_image_publication() -> None:
    image = _workflow_text("image.yml")
    publication = _workflow_job(image, "docker-image")

    assert image.count("packages: write") == 1
    # The publisher holds only packages: write; a same-run artifact download needs no token scope.
    permissions = publication.partition("    permissions:\n")[2].partition("\n    steps:")[0]
    assert {line.strip() for line in permissions.splitlines() if line.strip()} == {"packages: write"}
    assert image.count("docker/login-action@") == 1
    assert "uses: docker/login-action@" in publication
    assert "password: ${{ github.token }}" in publication
    assert "    permissions:\n      contents: read\n    outputs:\n" in _workflow_job(image, "image-checks")
    for name in ("ci.yml", "ci-validation.yml", "ci-pr.yml"):
        workflow = _workflow_text(name)
        assert "packages: write" not in workflow, name
        assert "docker/login-action@" not in workflow, name


def test_no_job_that_can_write_packages_runs_npm_or_browser_code() -> None:
    # A compromised dependency on that runner could read the job token or the registry login.
    for path in sorted((ROOT / ".github" / "workflows").glob("*.yml")):
        workflow = path.read_text(encoding="utf-8")
        for name in _workflow_jobs(workflow):
            job = _workflow_job(workflow, name)
            if "packages: write" not in job:
                continue
            for forbidden in ("npm ", "npx ", "playwright", "actions/setup-node@"):
                assert forbidden not in job.casefold(), (path.name, name, forbidden)
    publication = _workflow_job(_workflow_text("image.yml"), "docker-image")
    # It runs no repository code: no checkout, and nothing is built there.
    for forbidden in ("actions/checkout@", "docker/build-push-action@", "docker build", "scripts/"):
        assert forbidden not in publication, forbidden


def test_every_checkout_in_the_image_run_drops_its_credentials() -> None:
    workflow = _without_comment_lines(_workflow_text("image.yml"))
    checkouts = re.findall(r"- uses: actions/checkout@\S+ # v[\d.]+\n(?:\s+with:\n((?:\s{10}.*\n)*))?", workflow)

    assert checkouts
    for options in checkouts:
        assert "          persist-credentials: false\n" in options


def test_image_checks_hand_the_checked_image_to_the_publisher_without_a_rebuild() -> None:
    workflow = _workflow_text("image.yml")
    checks = _workflow_job(workflow, "image-checks")
    publication = _workflow_job(workflow, "docker-image")
    save = _workflow_step(checks, "Save the checked image")
    upload = _workflow_step(checks, "Upload the checked image")
    download = _workflow_step(publication, "Download the checked image")
    load = _workflow_step(publication, "Load the checked image")

    assert "      image-id: ${{ steps.save.outputs.image-id }}\n" in checks
    # The checker hands over the image and its ID only; the publisher picks its own tag.
    assert "steps.metadata.outputs.tags" not in workflow
    assert "needs.image-checks.outputs.tag" not in workflow
    assert "image_id=\"$(docker image inspect --format '{{.Id}}' psl-runtime-validation:ci)\"" in save
    assert 'docker save --output "$RUNNER_TEMP/psl-image.tar" psl-runtime-validation:ci' in save
    # The image is saved only after every image check passed.
    assert checks.index("Exercise hardened image with PostgreSQL outage recovery") < checks.index(
        "Save the checked image"
    )
    assert "uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1" in upload
    assert "          name: checked-image\n" in upload
    assert "          retention-days: 1\n" in upload
    assert "uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2" in download
    assert "          name: checked-image\n" in download
    assert "          path: ${{ runner.temp }}/checked-image\n" in download
    assert "gh run download" not in publication
    assert 'docker load --input "$RUNNER_TEMP/checked-image/psl-image.tar"' in load
    assert "        id: load\n" in load
    push = _workflow_step(publication, "Push the checked image and report its digest")
    assert "          IMAGE_TAG: ${{ steps.load.outputs.tag }}\n" in push
    # The image ID check and the tag choice both happen before the GHCR token is used.
    login = publication.index("      - name: Log in to GHCR\n")
    assert publication.index("test \"$(docker image inspect --format '{{.Id}}'") < login
    assert publication.index('refs/heads/main) image_tag="${IMAGE_NAME}:latest"') < login
    # Stale check, then download and load, then the login, then the push.
    order = [
        "      - name: Skip a stale run inside the channel queue\n",
        "      - name: Download the checked image\n",
        "      - name: Load the checked image\n",
        "      - name: Log in to GHCR\n",
        "      - name: Push the checked image and report its digest\n",
    ]
    positions = [publication.index(step) for step in order]
    assert positions == sorted(positions)
    assert publication.partition("    steps:\n")[2].startswith(order[0])


def test_deploy_docs_define_channels_and_digest_rollback() -> None:
    root_readme = (ROOT / "README.md").read_text(encoding="utf-8")
    software_docs = (ROOT / "docs" / "software" / "README.md").read_text(encoding="utf-8")
    database_docs = (ROOT / "docs" / "database" / "README.md").read_text(encoding="utf-8")
    docs = "\n".join((root_readme, software_docs, database_docs))

    for expected in (
        "ghcr.io/dahokeypokey/psl:nightly",
        "ghcr.io/dahokeypokey/psl:latest",
        "feature/*",
        "pull request",
        "immutable digest",
    ):
        assert expected in docs
    # D-310: two channels, nightly and main. No beta branch or :beta image is left to deploy.
    assert "psl:beta" not in docs
    assert "`beta`" not in docs


def test_ci_docs_name_the_image_run_schedule_and_no_removed_job() -> None:
    docs = {
        name: (ROOT / name).read_text(encoding="utf-8")
        for name in (
            "README.md",
            "docs/software/README.md",
            "docs/security/dependency-audit.md",
            "performance/k6/README.md",
        )
    }

    for name, text in docs.items():
        for removed in (
            "publish_image",
            "docker-migration-gate",
            "docker-avatar-volume-validation",
            "docker-image-validation",
            "Docker migration",
            "Both Docker checks",
            "both Docker checks",
            # D-314: the image run also starts by itself, so it is no longer the "manual" one.
            "manual image run",
            "Pushes never publish",
            "No push or pull request",
            "No push builds",
            # Any push to main starts the image run, not only a merge.
            "every merge into `main`",
            "No other push",
            # D-317: the channel ruleset requires the checks, so nobody verifies a push run by hand.
            "push run for the exact head commit",
            "check the push run",
            "not proof that the push passed",
            "fork-validation /",
            "dependabot-validation /",
            "trusted-validation /",
        ):
            assert removed not in text, (name, removed)
    for name in ("README.md", "docs/software/README.md"):
        for expected in (
            "only when all five `validation / <job>` checks pass on its head commit",
            "A job CI skips counts as passed, and an admin can still bypass the rule.",
            "`:nightly` every day at 05:00 UTC",
            "when `nightly` has new commits",
            "`:latest` on every push to `main`, merges included",
            "For a rebuild, start it with `gh workflow run image.yml --ref nightly`",
        ):
            assert expected in docs[name], (name, expected)
    assert "nightly is unchanged since the current :nightly image; nothing to build" in docs["docs/software/README.md"]
    assert "`validation / backend`" in docs["docs/software/README.md"]
    assert "ci-validation.yml" in docs["docs/security/dependency-audit.md"]
    assert "hotfix/**" in docs["performance/k6/README.md"]
    # Every caller job is named `validation` (D-317); the ids of the pull request jobs are not shown.
    k6 = docs["performance/k6/README.md"]
    assert "`validation / k6-smoke` in push, pull request and image runs" in k6
    for name in ("<caller job>", "`fork-validation`", "`dependabot-validation`", "`trusted-validation`"):
        assert name not in k6, name
    # A red or stale run does not prove the tag stayed put: a push can land before a later check fails.
    software = docs["docs/software/README.md"]
    assert "the earlier run's publish still completes" not in software
    assert "docker buildx imagetools inspect ghcr.io/dahokeypokey/psl:<tag>" in software
    assert "before you retry" in software


def test_release_docs_keep_acceptance_off_production_and_gate_redesigns_on_references() -> None:
    database_docs = (ROOT / "docs" / "database" / "README.md").read_text(encoding="utf-8")
    software_docs = (ROOT / "docs" / "software" / "README.md").read_text(encoding="utf-8")
    beta = database_docs.partition("### Beta Compose\n")[2].partition("\n### ")[0]
    production = database_docs.partition("### Production\n")[2].partition("\n### ")[0]
    root_readme = (ROOT / "README.md").read_text(encoding="utf-8")
    sequence = root_readme.partition("### Deployment sequence\n")[2].partition("\n## ")[0]

    # PSL_IMAGE picks the image only; PSL_DATABASE_URL picks the database the chain migrates.
    # Anyone following the steps meets the isolation rule before the pull and the stop before
    # either migration chain, in the database docs and in the root checklist.
    target_check = "url.hostname, url.port, url.path.lstrip('/'), os.environ['PSL_DATABASE_SCHEMA']"
    pull = "docker compose --profile ops pull"
    first_migration = "docker compose --profile ops run --name psl-migrate migrate"
    assert database_docs.count(target_check) == 1
    assert "docker compose --profile ops run --rm migrate python -c" in beta
    assert beta.index("isolated non-production database") < beta.index(pull)
    assert beta.index(pull) < beta.index(target_check) < beta.index("Stop unless")
    assert database_docs.index(target_check) < database_docs.index(first_migration)
    assert database_docs.index("Stop unless") < database_docs.index(first_migration)
    assert "must never use the production database" in production
    assert "[Beta Compose](#beta-compose)" in production
    assert sequence.index(pull) < sequence.index("Check the migration target")
    assert sequence.index("Check the migration target") < sequence.index("Run `migrate`")
    assert "stop unless" in sequence.partition("Check the migration target")[2].partition("\n")[0]

    # CI cannot compare a redesign with the approved references; the operator records it.
    for expected in (
        "approved desktop and mobile references",
        "documented amendments",
        "exact head commit",
        "Do not commit or upload",
    ):
        assert expected in software_docs
    # The selector runs before any check; job statuses, not its summary, show what ran.
    assert "the checks it selected" in software_docs
    assert "checks that ran" not in software_docs


def test_dependabot_schedules_github_action_maintenance() -> None:
    config = (ROOT / ".github" / "dependabot.yml").read_text(encoding="utf-8")

    assert "version: 2" in config
    assert "package-ecosystem: github-actions" in config
    assert "directory: /" in config
    assert "interval: weekly" in config


def test_image_run_builds_the_image_once_and_checks_it_before_any_push() -> None:
    workflow = _workflow_text("image.yml")
    checks = _workflow_job(workflow, "image-checks")
    build = _workflow_step(checks, "Build the image once")

    assert workflow.count("docker/setup-buildx-action@") == 1
    assert "docker/setup-buildx-action@37fe631027851001ddb9b187196cc803df7f5f0e # v4.3.0" in checks
    assert workflow.count("docker/build-push-action@") == 1
    assert "docker/build-push-action@53b7df96c91f9c12dcc8a07bcb9ccacbed38856a # v7.3.0" in build
    assert "          load: true\n          push: false\n" in build
    # The checks use the validation tag; the publisher tags that same image for its channel.
    assert "          tags: psl-runtime-validation:ci\n" in build
    assert "          labels: ${{ steps.metadata.outputs.labels }}\n" in build
    for second_build in ("push: true", "docker buildx build", "docker commit"):
        assert second_build not in workflow, second_build
    # The scheduled nightly check only reads the registry; nothing else may call docker build.
    assert not re.search(r"docker build(?!x imagetools inspect )", workflow)
    assert "type=sha" not in workflow
    assert "docker/metadata-action@" not in _workflow_text("ci-validation.yml")


def test_fork_pull_request_validation_has_no_package_write_ceiling() -> None:
    pull_request_workflow = _workflow_text("ci-pr.yml")
    assert "packages: none" in pull_request_workflow
    assert "packages: write" not in pull_request_workflow
    validation_workflow = _workflow_text("ci-validation.yml")
    assert "packages: write" not in validation_workflow
    assert "docker/login-action@" not in validation_workflow


def test_dependabot_pull_requests_run_reusable_validation() -> None:
    workflow = _workflow_text("ci-pr.yml")

    job = _workflow_job(workflow, "dependabot-validation")
    assert "github.event.pull_request.head.repo.full_name == github.repository" in job
    assert "startsWith(github.event.pull_request.head.ref, 'dependabot/')" in job
    assert "uses: ./.github/workflows/ci-validation.yml" in job


def test_ci_deduplicates_trusted_feature_pull_requests() -> None:
    workflow = _workflow_text("ci.yml")
    pull_request_workflow = _workflow_text("ci-pr.yml")

    trigger = workflow.split("permissions:\n", 1)[0]
    assert "  pull_request:\n" not in trigger
    assert "  workflow_call:" not in trigger
    assert "  pull_request:\n" in pull_request_workflow.split("permissions:\n", 1)[0]
    fork = _workflow_job(pull_request_workflow, "fork-validation")
    assert "github.event.pull_request.head.repo.full_name != github.repository" in fork
    assert "uses: ./.github/workflows/ci-validation.yml" in fork
    assert "packages: none" in pull_request_workflow
    assert "packages: write" not in pull_request_workflow

    # Only feature -> nightly has equivalent coverage from the feature push. Expressions compare
    # case-insensitively, so a bash step decides; a failed or silent route runs full validation.
    trusted = _workflow_job(pull_request_workflow, "trusted-validation")
    assert _job_needs(trusted) == {"route"}
    assert " ".join(trusted.partition("    if: >-")[2].partition("    permissions:")[0].split()) == (
        "!cancelled() && "
        "github.event.pull_request.head.repo.full_name == github.repository && "
        "!startsWith(github.head_ref, 'dependabot/') && "
        "needs.route.outputs.push-covered != 'true'"
    )
    assert "base_ref" not in _without_comment_lines(pull_request_workflow)
    assert "uses: ./.github/workflows/ci-validation.yml" in trusted
    assert pull_request_workflow.count("uses: ./.github/workflows/ci-validation.yml") == 3


def _job_display_names(workflow: str) -> dict[str, str]:
    # GitHub shows a job, and names its check, by the job's `name:` if it has one, else its id.
    names = {}
    for job_id in _workflow_jobs(workflow):
        display = re.search(r"^    name: (.+)$", _workflow_job(workflow, job_id), re.MULTILINE)
        names[job_id] = display.group(1).strip().strip("'\"") if display else job_id
    return names


def test_every_pull_request_reports_the_checks_the_channel_rule_requires() -> None:
    # The channel-branch ruleset requires `validation / <job>` for each suite job (D-317). Push CI
    # covers feature PRs and PR CI covers the rest, so every caller must report that name.
    suite_jobs = ("backend", "backend-postgres-integration", "frontend", "e2e", "k6-smoke")
    assert _job_display_names(_workflow_text("ci-validation.yml")) == {job: job for job in suite_jobs}
    callers = []
    for name in ("ci.yml", "ci-pr.yml", "image.yml"):
        workflow = _workflow_text(name)
        for job_id, display in sorted(_job_display_names(workflow).items()):
            if "uses: ./.github/workflows/ci-validation.yml" in _workflow_job(workflow, job_id):
                callers.append((name, job_id, display))
    assert callers == [
        ("ci.yml", "validation", "validation"),
        ("ci-pr.yml", "dependabot-validation", "validation"),
        ("ci-pr.yml", "fork-validation", "validation"),
        ("ci-pr.yml", "trusted-validation", "validation"),
        ("image.yml", "validation", "validation"),
    ]


@pytest.mark.parametrize(
    ("head_repo", "head_ref", "base_ref", "covered"),
    [
        ("DaHokeyPokey/PSL", "feature/x", "nightly", "true"),
        ("DaHokeyPokey/PSL", "feature/a/b", "nightly", "true"),
        ("DaHokeyPokey/PSL", "Feature/x", "nightly", "false"),
        ("DaHokeyPokey/PSL", "feature/x", "Nightly", "false"),
        ("DaHokeyPokey/PSL", "feature/x", "nightly-old", "false"),
        ("DaHokeyPokey/PSL", "feature/x", "main", "false"),
        ("DaHokeyPokey/PSL", "hotfix/x", "nightly", "false"),
        ("someone/PSL", "feature/x", "nightly", "false"),
    ],
)
def test_pull_request_route_matches_feature_push_ci_case_sensitively(
    tmp_path: Path, head_repo: str, head_ref: str, base_ref: str, covered: str
) -> None:
    route = _workflow_job(_workflow_text("ci-pr.yml"), "route")
    assert "permissions:\n      contents: read" in route
    assert "HEAD_REPO: ${{ github.event.pull_request.head.repo.full_name }}" in route
    assert "HEAD_REF: ${{ github.event.pull_request.head.ref }}" in route
    assert "BASE_REF: ${{ github.event.pull_request.base.ref }}" in route
    assert "push-covered: ${{ steps.route.outputs.push-covered }}" in route
    script = "\n".join(
        line.removeprefix("          ") for line in route.partition("        run: |\n")[2].splitlines()
    )
    bash = shutil.which("bash")
    assert bash, "bash runs the routing step in CI"
    output = tmp_path / "github-output"

    subprocess.run(
        [bash, "-c", script],
        check=True,
        env={
            "PATH": os.environ["PATH"],
            "GITHUB_REPOSITORY": "DaHokeyPokey/PSL",
            "GITHUB_OUTPUT": output.as_posix(),
            "HEAD_REPO": head_repo,
            "HEAD_REF": head_ref,
            "BASE_REF": base_ref,
        },
    )

    assert output.read_text(encoding="utf-8") == f"push-covered={covered}\n"


def test_promotion_and_hotfix_prs_run_full_validation_without_publishing() -> None:
    validation = _without_comment_lines(_workflow_text("ci-validation.yml"))
    inputs = validation.partition("  workflow_call:\n    inputs:\n")[2].partition("\njobs:\n")[0]

    assert _workflow_jobs(validation) == {
        "backend",
        "backend-postgres-integration",
        "frontend",
        "e2e",
        "k6-smoke",
    }
    # Only ci.yml passes risk inputs. Every other caller passes none, and none means "run it".
    assert set(re.findall(r"^      ([\w-]+):\n", inputs, re.MULTILINE)) == {"full", "postgres", "e2e"}
    for name in ("full", "postgres", "e2e"):
        assert f"      {name}:\n        type: string\n        default: 'true'\n" in inputs, name
    for caller in ("ci-pr.yml", "image.yml"):
        workflow = _workflow_text(caller)
        assert "uses: ./.github/workflows/ci-validation.yml" in workflow, caller
        assert not re.search(r"^    with:", workflow, re.MULTILINE), caller
    assert "push: true" not in validation


def test_ci_keeps_baseline_checks_unconditional() -> None:
    workflow = _workflow_text("ci-validation.yml")
    for name, commands in {
        "backend": ("pytest", "ruff check", "mypy", "export_openapi.py --check", "pip-audit"),
        "frontend": (
            "npm run test:coverage",
            "npm run lint",
            "npm run typecheck",
            "npm run api:check",
            "npm run security:audit",
        ),
    }.items():
        job = _workflow_job(workflow, name)
        assert "    if:" not in job.partition("    steps:")[0], name
        for command in commands:
            assert command in job, (name, command)


@pytest.mark.parametrize(
    ("job", "risk_input"),
    [
        ("backend-postgres-integration", "postgres"),
        ("e2e", "e2e"),
        ("k6-smoke", "full"),
    ],
)
def test_only_feature_pushes_can_skip_explicitly_unneeded_checks(job: str, risk_input: str) -> None:
    header = _workflow_job(_workflow_text("ci-validation.yml"), job).partition("    steps:")[0]
    # The github context is the caller's. A missing input must not read as permission to skip.
    required = (
        "github.event_name != 'push' || !startsWith(github.ref, 'refs/heads/feature/') || "
        "inputs.full != 'false'"
    )
    if risk_input != "full":
        required += f" || inputs.{risk_input} != 'false'"
    condition = header.partition("    if: >-\n")[2].partition("    runs-on:")[0]
    assert " ".join(condition.split()) == required, job


def test_ci_risk_job_runs_the_tested_selector_and_defaults_to_full() -> None:
    risk = _workflow_job(_workflow_text("ci.yml"), "risk")
    header, _, steps = risk.partition("    steps:")
    # A failed, skipped or silent selector leaves no outputs; each flag then reads as "run it".
    for name in ("full", "postgres", "e2e"):
        assert f"      {name}: ${{{{ steps.scope.outputs.{name} || 'true' }}}}\n" in header
    # Push CI builds no image, so the selector has no docker flag to pass on.
    assert "      docker:" not in header
    assert "fetch-depth: 0" in steps
    assert "    if:" not in steps
    assert "run: python scripts/select_ci_checks.py" in steps
    # The selection logic lives only in the tested script.
    assert "case " not in steps
    assert "merge-base" not in steps


def test_image_run_starts_nightly_on_schedule_main_on_push_or_on_request_and_runs_the_suite_first() -> None:
    workflow = _workflow_text("image.yml")
    ref = _workflow_job(workflow, "ref")
    validation = _workflow_job(workflow, "validation")
    publication = _workflow_job(workflow, "docker-image")

    # D-314: nightly at 05:00 UTC (a scheduled run uses the default branch, nightly), main on
    # every push to it (merges included), and either on request. No other branch's push and no
    # pull request.
    assert _workflow_triggers(workflow) == {"workflow_dispatch", "schedule", "push"}
    assert (
        '\non:\n  workflow_dispatch:\n  schedule:\n    - cron: "0 5 * * *"\n  push:\n    branches:\n      - main\n\n'
    ) in _without_comment_lines(workflow)
    assert "inputs:" not in workflow.partition("\njobs:\n")[0]
    assert _workflow_jobs(workflow) == {"ref", "validation", "image-checks", "channel-tip", "docker-image"}
    assert "    if: github.repository == 'DaHokeyPokey/PSL'\n" in ref
    assert "    permissions: {}\n" in ref
    # An unchanged nightly skips the suite, and with it every later job (AID-1033).
    assert "    outputs:\n      build: ${{ steps.changed.outputs.build }}\n" in ref
    assert "    if: needs.ref.outputs.build != 'false'\n" in validation
    assert _job_needs(validation) == {"ref"}
    assert "    permissions:\n      contents: read\n" in validation
    assert "    uses: ./.github/workflows/ci-validation.yml\n" in validation
    assert _job_needs(_workflow_job(workflow, "image-checks")) == {"validation"}
    # The tip is checked once the image checks are done, right before the queue.
    assert _job_needs(_workflow_job(workflow, "channel-tip")) == {"image-checks"}
    assert _job_needs(publication) == {"image-checks", "channel-tip"}
    condition = publication.partition("    if: ")[2].partition("\n    needs:")[0]
    assert " ".join(condition.split()) == (
        "github.repository == 'DaHokeyPokey/PSL' && needs.channel-tip.outputs.stale != 'true'"
    )
    # A failing suite or tip check publishes nothing: the publisher keeps the implicit success().
    assert "always()" not in publication
    assert "cancelled()" not in publication


TIP_SHA = "1" * 40
NEWER_SHA = "2" * 40


@pytest.mark.parametrize(
    ("ref", "status"),
    [
        ("refs/heads/nightly", 0),
        ("refs/heads/main", 0),
        # D-310: beta is no longer a channel, so it is refused like any other branch.
        ("refs/heads/beta", 1),
        ("refs/heads/feature/x", 1),
        ("refs/heads/Main", 1),
        ("refs/heads/nightly-old", 1),
        ("refs/tags/v1.0.0", 1),
    ],
)
@pytest.mark.parametrize("event", ["workflow_dispatch", "schedule", "push"])
def test_image_run_refuses_every_ref_but_the_two_channels(ref: str, status: int, event: str) -> None:
    job = _workflow_job(_workflow_text("image.yml"), "ref")
    script = _step_script(job, "Refuse any branch but nightly and main")
    bash = shutil.which("bash")
    assert bash, "bash runs the ref guard in CI"

    result = subprocess.run(
        [bash, "-c", script],
        env={"PATH": os.environ["PATH"], "GITHUB_REF": ref, "GITHUB_EVENT_NAME": event},
        capture_output=True,
        text=True,
    )

    assert result.returncode == status, result.stdout + result.stderr


NIGHTLY_CHECK = "Skip a scheduled run when nightly is unchanged"
REVISION_FORMAT = '{{ index .Image.Config.Labels "org.opencontainers.image.revision" }}'


def _run_nightly_check(
    tmp_path: Path, script: str, event: str, ref: str, image_revision: str
) -> subprocess.CompletedProcess[str]:
    # Stands in for the public registry, asked without a credential. It logs every call and
    # answers only the query for :nightly's revision label: that label, a failure as for an image
    # that does not exist ("missing"), or the run's commit and then a failure ("partial").
    fake_docker = (
        "docker() {\n"
        '  echo "$*" >> "$DOCKER_CALLS"\n'
        '  [ "$#" -eq 6 ] || return 2\n'
        '  [ "$*" = "buildx imagetools inspect ghcr.io/dahokeypokey/psl:nightly --format $REVISION_FORMAT" ] || return 2\n'
        '  case "$IMAGE_REVISION" in\n'
        '    missing) echo "not found" >&2; return 1 ;;\n'
        '    partial) printf "%s\\n" "$GITHUB_SHA"; return 1 ;;\n'
        "  esac\n"
        '  printf "%s\\n" "$IMAGE_REVISION"\n'
        "}\n"
    )
    bash = shutil.which("bash")
    assert bash, "bash runs the nightly check in CI"
    return subprocess.run(
        [bash, "-c", fake_docker + script],
        env={
            "PATH": os.environ["PATH"],
            "GITHUB_EVENT_NAME": event,
            "GITHUB_REF": ref,
            "GITHUB_SHA": TIP_SHA,
            "GITHUB_OUTPUT": (tmp_path / "github-output").as_posix(),
            "IMAGE_NAME": "ghcr.io/dahokeypokey/psl",
            "IMAGE_REVISION": image_revision,
            "REVISION_FORMAT": REVISION_FORMAT,
            "DOCKER_CALLS": (tmp_path / "docker-calls").as_posix(),
        },
        capture_output=True,
        text=True,
    )


@pytest.mark.parametrize(
    ("event", "ref", "image_revision", "output"),
    [
        pytest.param("schedule", "refs/heads/nightly", TIP_SHA, "build=false\n", id="unchanged"),
        pytest.param("schedule", "refs/heads/nightly", NEWER_SHA, "build=true\n", id="changed"),
        # Fail open: no :nightly image yet, or a revision the run cannot read, builds.
        pytest.param("schedule", "refs/heads/nightly", "missing", "build=true\n", id="no-image"),
        pytest.param("schedule", "refs/heads/nightly", "", "build=true\n", id="no-label"),
        # A failed inspection never counts, even when it printed the run's commit first.
        pytest.param("schedule", "refs/heads/nightly", "partial", "build=true\n", id="inspect-fails-after-sha"),
        # Only the schedule skips: a manual run and a push to main always build.
        pytest.param("workflow_dispatch", "refs/heads/nightly", TIP_SHA, "build=true\n", id="manual-nightly"),
        pytest.param("workflow_dispatch", "refs/heads/main", TIP_SHA, "build=true\n", id="manual-main"),
        pytest.param("push", "refs/heads/main", TIP_SHA, "build=true\n", id="push-to-main"),
    ],
)
def test_a_scheduled_image_run_skips_an_unchanged_nightly_and_fails_open(
    tmp_path: Path, event: str, ref: str, image_revision: str, output: str
) -> None:
    script = _step_script(_workflow_job(_workflow_text("image.yml"), "ref"), NIGHTLY_CHECK)

    result = _run_nightly_check(tmp_path, script, event, ref, image_revision)

    assert result.returncode == 0, result.stdout + result.stderr
    assert (tmp_path / "github-output").read_text(encoding="utf-8") == output
    unchanged = "::notice::nightly is unchanged since the current :nightly image; nothing to build."
    assert (unchanged in result.stdout) == (output == "build=false\n"), result.stdout
    # Only a scheduled run asks the registry; a manual run or a push to main never does.
    assert (tmp_path / "docker-calls").exists() == (event == "schedule")


@pytest.mark.parametrize(
    ("original", "patched"),
    [
        pytest.param('"org.opencontainers.image.revision"', '"org.opencontainers.image.version"', id="other-label"),
        pytest.param(f" --format '{REVISION_FORMAT}'", "", id="no-format"),
    ],
)
def test_the_nightly_check_skips_only_on_the_oci_revision_label(tmp_path: Path, original: str, patched: str) -> None:
    # Reading any other field must build, not skip: the fake registry answers only the exact query.
    script = _step_script(_workflow_job(_workflow_text("image.yml"), "ref"), NIGHTLY_CHECK)
    assert original in script

    result = _run_nightly_check(tmp_path, script.replace(original, patched), "schedule", "refs/heads/nightly", TIP_SHA)

    assert result.returncode == 0, result.stdout + result.stderr
    assert (tmp_path / "github-output").read_text(encoding="utf-8") == "build=true\n"


def test_ci_publishes_only_allowlisted_moving_channel_tags() -> None:
    workflow = _workflow_text("image.yml")
    checks = _workflow_job(workflow, "image-checks")
    tags = _workflow_step(checks, "Create image metadata").partition("          tags: |\n")[2]
    assert {line.strip() for line in tags.splitlines() if line.strip()} == {
        "type=raw,value=nightly,enable=${{ github.ref == 'refs/heads/nightly' }}",
        "type=raw,value=latest,enable=${{ github.ref == 'refs/heads/main' }}",
    }
    assert "latest=false" in checks
    assert workflow.count("docker/metadata-action@") == 1
    assert workflow.count('docker push "$IMAGE_TAG"') == 1
    for forbidden in ("type=raw,value=edge", "type=ref,event=branch", "type=sha"):
        assert forbidden not in workflow


def test_ci_rechecks_branch_tip_inside_the_publication_queue() -> None:
    publication = _workflow_job(_workflow_text("image.yml"), "docker-image")
    before, tip, after = publication.partition("      - name: Skip a stale run inside the channel queue\n")
    assert tip
    # An older run can reach the channel queue after a newer run has published; inside the
    # queue the tip is checked first, before the image is loaded, the login and the push.
    assert before.endswith("    steps:\n")
    assert 'git ls-remote --exit-code "https://github.com/${GITHUB_REPOSITORY}.git" "$GITHUB_REF"' in (
        after.partition("\n      - ")[0]
    )
    assert after.index("uses: docker/login-action@") < after.index('docker push "$IMAGE_TAG"')


def test_ci_rejects_a_stale_run_before_it_joins_the_channel_queue() -> None:
    workflow = _workflow_text("image.yml")
    publication = _workflow_job(workflow, "docker-image")
    tip = _workflow_job(workflow, "channel-tip")
    tip_header, _, tip_steps = tip.partition("    steps:")

    # A queued run replaces the run waiting in its group. A stale rerun that reached the queue
    # would replace the newest tip's waiting run and then stop at its own tip check, leaving
    # the newest tip unpublished. So the tip is checked before the queue as well as inside it.
    assert "channel-tip" in _job_needs(publication)
    assert "concurrency:" not in tip
    assert "packages: write" not in tip
    assert "    outputs:\n      stale: ${{ steps.tip.outputs.stale }}\n" in tip_header
    # No checkout: the public remote answers without the job token.
    assert "actions/checkout@" not in tip
    assert 'git ls-remote --exit-code "https://github.com/${GITHUB_REPOSITORY}.git" "$GITHUB_REF"' in tip_steps
    assert _step_script(tip, "Skip a stale run before the channel queue") == _step_script(
        publication, "Skip a stale run inside the channel queue"
    )
    for step in (
        "Download the checked image",
        "Load the checked image",
        "Log in to GHCR",
        "Push the checked image and report its digest",
    ):
        assert "        if: steps.tip.outputs.stale != 'true'\n" in _workflow_step(publication, step), step


@pytest.mark.parametrize(
    ("job", "step"),
    [
        ("channel-tip", "Skip a stale run before the channel queue"),
        ("docker-image", "Skip a stale run inside the channel queue"),
    ],
)
@pytest.mark.parametrize(
    ("ref", "remote_tip", "succeeds", "output"),
    [
        pytest.param("refs/heads/nightly", TIP_SHA, True, "stale=false\n", id="current"),
        pytest.param("refs/heads/main", NEWER_SHA, True, "stale=true\n", id="stale"),
        pytest.param("refs/heads/feature/x", TIP_SHA, False, "", id="other-branch"),
        pytest.param("refs/heads/beta", TIP_SHA, False, "", id="beta-is-no-channel"),
        pytest.param("refs/heads/Nightly", TIP_SHA, False, "", id="case-differs"),
        # A failed or empty lookup must stop the run, not read as "current" or "stale".
        pytest.param("refs/heads/nightly", "fail", False, "", id="lookup-fails"),
        pytest.param("refs/heads/nightly", "none", False, "", id="lookup-empty"),
        # The matching row arrives before the failure, so only pipefail stops this one.
        pytest.param("refs/heads/nightly", "partial", False, "", id="lookup-answers-then-fails"),
    ],
)
def test_a_stale_image_run_ends_green_with_a_notice_and_publishes_nothing(
    tmp_path: Path, job: str, step: str, ref: str, remote_tip: str, succeeds: bool, output: str
) -> None:
    script = _step_script(_workflow_job(_workflow_text("image.yml"), job), step)
    # Stands in for the public remote, asked without a credential: ls-remote prints the branch
    # tip for the ref it was asked about, fails ("fail"), answers nothing ("none"), or prints the
    # current tip's row and then fails ("partial").
    fake_git = (
        "git() {\n"
        '  [ "$3" = "https://github.com/DaHokeyPokey/PSL.git" ] || return 2\n'
        '  case "$REMOTE_TIP" in\n'
        "    fail) return 128 ;;\n"
        "    none) return 0 ;;\n"
        '    partial) printf "%s\\t%s\\n" "$GITHUB_SHA" "$4"; return 128 ;;\n'
        '    *) printf "%s\\t%s\\n" "$REMOTE_TIP" "$4" ;;\n'
        "  esac\n"
        "}\n"
    )
    bash = shutil.which("bash")
    assert bash, "bash runs the tip check in CI"
    github_output = tmp_path / "github-output"

    result = subprocess.run(
        [bash, "-c", fake_git + script],
        env={
            "PATH": os.environ["PATH"],
            "GITHUB_REF": ref,
            "GITHUB_REF_NAME": ref.removeprefix("refs/heads/"),
            "GITHUB_REPOSITORY": "DaHokeyPokey/PSL",
            "GITHUB_SHA": TIP_SHA,
            "GITHUB_OUTPUT": github_output.as_posix(),
            "REMOTE_TIP": remote_tip,
        },
        capture_output=True,
        text=True,
    )

    assert (result.returncode == 0) == succeeds, result.stdout + result.stderr
    written = github_output.read_text(encoding="utf-8") if github_output.exists() else ""
    assert written == output
    assert ("::notice::" in result.stdout) == (output == "stale=true\n")
    if output == "stale=true\n":
        assert "::notice::A newer commit is on main; nothing was published." in result.stdout


CHECKED_ID = "sha256:" + "a" * 64
PUSHED_DIGEST = "sha256:" + "b" * 64
DIGESTS = f"ghcr.io/dahokeypokey/psl@{PUSHED_DIGEST}"


@pytest.mark.parametrize(
    ("ref", "claimed_tag", "checked_id", "loaded_id", "repo_digests", "pushed", "published"),
    [
        pytest.param("refs/heads/nightly", "ghcr.io/dahokeypokey/psl:nightly", CHECKED_ID, CHECKED_ID, DIGESTS,
                     "ghcr.io/dahokeypokey/psl:nightly", True, id="nightly"),
        pytest.param("refs/heads/main", "ghcr.io/dahokeypokey/psl:latest", CHECKED_ID, CHECKED_ID, DIGESTS,
                     "ghcr.io/dahokeypokey/psl:latest", True, id="main"),
        # D-310: beta is no longer a channel, so nothing is tagged or pushed for it.
        pytest.param("refs/heads/beta", "ghcr.io/dahokeypokey/psl:beta", CHECKED_ID, CHECKED_ID, DIGESTS,
                     None, False, id="beta-is-no-channel"),
        # A wrong or compromised checker output cannot move another channel or repository.
        pytest.param("refs/heads/nightly", "ghcr.io/dahokeypokey/psl:latest", CHECKED_ID, CHECKED_ID, DIGESTS,
                     "ghcr.io/dahokeypokey/psl:nightly", True, id="checker-claims-latest"),
        pytest.param("refs/heads/nightly", "ghcr.io/someone-else/psl:nightly", CHECKED_ID, CHECKED_ID, DIGESTS,
                     "ghcr.io/dahokeypokey/psl:nightly", True,
                     id="checker-claims-other-repository"),
        pytest.param("refs/heads/feature/x", "ghcr.io/dahokeypokey/psl:nightly", CHECKED_ID, CHECKED_ID, DIGESTS,
                     None, False, id="other-ref"),
        pytest.param("refs/heads/Main", "ghcr.io/dahokeypokey/psl:latest", CHECKED_ID, CHECKED_ID, DIGESTS,
                     None, False, id="ref-case-differs"),
        pytest.param("refs/heads/nightly", "ghcr.io/dahokeypokey/psl:nightly", CHECKED_ID, "sha256:" + "c" * 64, DIGESTS,
                     None, False, id="other-image"),
        # No checked ID; the inspect answers nothing either, so only the empty-ID guard stops it.
        pytest.param("refs/heads/nightly", "ghcr.io/dahokeypokey/psl:nightly", "", "", DIGESTS,
                     None, False, id="no-checked-id"),
        pytest.param("refs/heads/nightly", "ghcr.io/dahokeypokey/psl:nightly", CHECKED_ID, CHECKED_ID,
                     "ghcr.io/dahokeypokey/psl@sha256:short", "ghcr.io/dahokeypokey/psl:nightly", False,
                     id="invalid-digest"),
        pytest.param("refs/heads/nightly", "ghcr.io/dahokeypokey/psl:nightly", CHECKED_ID, CHECKED_ID, "",
                     "ghcr.io/dahokeypokey/psl:nightly", False, id="no-digest"),
        pytest.param("refs/heads/nightly", "ghcr.io/dahokeypokey/psl:nightly", CHECKED_ID, CHECKED_ID, "fail",
                     "ghcr.io/dahokeypokey/psl:nightly", False, id="digest-inspect-fails"),
    ],
)
def test_image_publication_pushes_only_the_checked_image_to_its_channel_tag(
    tmp_path: Path,
    ref: str,
    claimed_tag: str,
    checked_id: str,
    loaded_id: str,
    repo_digests: str,
    pushed: str | None,
    published: bool,
) -> None:
    publication = _workflow_job(_workflow_text("image.yml"), "docker-image")
    # Stands in for docker: load works, tag and push are logged, inspect answers the loaded image's
    # ID or its repo digests; "fail" prints a digest and still fails, as a broken inspect can.
    fake_docker = (
        "docker() {\n"
        '  case "$1" in\n'
        "    load) ;;\n"
        '    tag) printf "%s\\n" "$3" >> "$TAG_LOG" ;;\n'
        '    image) if [[ "$4" != *RepoDigests* ]]; then printf "%s\\n" "$FAKE_IMAGE_ID"\n'
        '      elif [ "$FAKE_REPO_DIGESTS" = fail ]; then printf "%s\\n" "$DIGESTS"; return 1\n'
        '      else printf "%s\\n" "$FAKE_REPO_DIGESTS"; fi ;;\n'
        '    push) printf "%s\\n" "$2" >> "$PUSH_LOG" ;;\n'
        "    *) return 1 ;;\n"
        "  esac\n"
        "}\n"
    )
    bash = shutil.which("bash")
    assert bash, "bash runs the publish steps in CI"
    tag_log, push_log = tmp_path / "tags", tmp_path / "pushes"
    github_output, summary = tmp_path / "github-output", tmp_path / "step-summary"
    runner_env = {
        "PATH": os.environ["PATH"],
        "GITHUB_REF": ref,
        "IMAGE_NAME": "ghcr.io/dahokeypokey/psl",
        "RUNNER_TEMP": tmp_path.as_posix(),
        "GITHUB_OUTPUT": github_output.as_posix(),
        "GITHUB_STEP_SUMMARY": summary.as_posix(),
        "FAKE_IMAGE_ID": loaded_id,
        "FAKE_REPO_DIGESTS": repo_digests,
        "DIGESTS": DIGESTS,
        "TAG_LOG": tag_log.as_posix(),
        "PUSH_LOG": push_log.as_posix(),
    }
    # What image-checks hands over, including a tag claim in case any step still reads one.
    expressions = {"needs.image-checks.outputs.image-id": checked_id, "needs.image-checks.outputs.tag": claimed_tag}

    def run_step(name: str) -> subprocess.CompletedProcess[str]:
        env = runner_env | _step_env(publication, name, expressions)
        script = _step_script(publication, name)
        return subprocess.run([bash, "-c", fake_docker + script], env=env, capture_output=True, text=True)

    load = run_step("Load the checked image")
    outputs = github_output.read_text(encoding="utf-8").splitlines() if github_output.exists() else []
    expressions |= {f"steps.load.outputs.{key}": value for key, _, value in (line.partition("=") for line in outputs)}
    # As in Actions, the push step runs only after the load step succeeds.
    push = run_step("Push the checked image and report its digest") if load.returncode == 0 else None
    output = load.stdout + load.stderr + (push.stdout + push.stderr if push else "")

    def logged(log: Path) -> list[str]:
        return log.read_text(encoding="utf-8").splitlines() if log.exists() else []

    assert logged(push_log) == ([pushed] if pushed else []), output
    assert logged(tag_log) == ([pushed] if pushed else []), output
    assert (push is not None and push.returncode == 0) == published, output
    if published:
        report = summary.read_text(encoding="utf-8")
        assert f"- Tag: `{pushed}`" in report
        assert f"- Checked image ID: `{CHECKED_ID}`" in report
        assert f"- Immutable reference: `ghcr.io/dahokeypokey/psl@{PUSHED_DIGEST}`" in report
    else:
        # A failed run writes no success summary; after a push, it says the tag may have moved.
        assert not summary.exists()
        assert ("may already have moved" in output) == (pushed is not None), output


def test_image_run_migrates_inside_the_image_before_it_waits_for_ready() -> None:
    publication = _workflow_job(_workflow_text("image.yml"), "image-checks")
    hardened = _workflow_step(publication, "Exercise hardened image with PostgreSQL outage recovery")
    migrated = hardened.partition("uv run --no-sync alembic upgrade head")[2]

    assert migrated
    ready = "[[ \"$readyz\" == '{\"status\":\"ready\"}' ]]"
    assert ready in migrated.partition('docker stop "$postgres"')[0]


def test_image_run_exercises_the_hardened_image_runtime() -> None:
    validation = _workflow_job(_workflow_text("image.yml"), "image-checks")
    web_run = validation.split('          docker run -d \\\n            --name "$web"', 1)[1].split('          for attempt in {1..60}; do', 1)[0]
    migration_run = validation.split(
        '          docker run --rm \\\n            --network "$network" \\\n',
        1,
    )[1].split('          # Migrate an existing root-owned bind mount', 1)[0]

    for expected in (
        "load: true",
        "psl-runtime-validation:ci",
        "docker network create",
        "pg_isready",
        "--cap-drop ALL",
        "--security-opt no-new-privileges:true",
        "/app/data/avatars",
        "/readyz",
        "docker stop \"$postgres\"",
        "docker start \"$postgres\"",
        "{{.Config.User}}",
    ):
        assert expected in validation
    assert "--user 10001:10001" not in web_run
    assert "-e PSL_AUDIT_CORRELATION_KEY=ci-placeholder" in migration_run


def test_ci_caches_playwright_browsers_and_avoids_duplicate_os_install() -> None:
    e2e = _workflow_job(_workflow_text("ci-validation.yml"), "e2e")
    docker = _workflow_job(_workflow_text("image.yml"), "image-checks")

    for job in (e2e, docker):
        assert "uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0" in job
        assert "path: ~/.cache/ms-playwright" in job
        assert "key: ${{ runner.os }}-playwright-${{ hashFiles('frontend/package-lock.json') }}" in job

    assert "npx playwright install --with-deps chromium" in e2e
    assert "npx playwright install chromium" in docker
    assert "npx playwright install --with-deps chromium" not in docker


def test_database_docs_document_existing_avatar_ownership_migration() -> None:
    docs = (ROOT / "docs" / "database" / "README.md").read_text(encoding="utf-8")

    assert "docker compose stop PSL" in docs
    assert "chown -R 10001:10001" in docs
    assert "existing avatar" in docs.casefold()


def test_documentation_uses_current_layout_and_deployment_contract() -> None:
    root_readme = (ROOT / "README.md").read_text(encoding="utf-8")
    backend_readme = (ROOT / "backend" / "README.md").read_text(encoding="utf-8")
    frontend_readme = (ROOT / "frontend" / "README.md").read_text(encoding="utf-8")
    software_docs = (ROOT / "docs" / "software" / "README.md").read_text(encoding="utf-8")
    database_docs = (ROOT / "docs" / "database" / "README.md").read_text(encoding="utf-8")
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")

    docs = "\\n".join((root_readme, backend_readme, frontend_readme, software_docs, database_docs))

    assert "20260706_0025" not in docs
    assert "current local handoff baseline records" not in docs
    assert "uv run alembic upgrade head" in docs
    assert "web image starts Uvicorn only" in docs
    assert "`migrate` and `bootstrap-admin` are explicit one-shot services" in docs

    assert ".lazytrails/" not in root_readme
    assert ".lazytrails/" not in frontend_readme
    assert ".lazytrails/" not in software_docs
    assert ".serena/" in root_readme

    assert "PSL_EMAIL_REPLY_TO" in docs
    assert "PSL_EMAIL_REPLY_TO=${PSL_EMAIL_REPLY_TO:-}" in compose

    assert 'CMD ["uv", "run", "--no-sync", "uvicorn"' in dockerfile
    assert 'profiles: ["ops"]' in compose
    assert 'command: ["uv", "run", "--no-sync", "alembic", "upgrade", "head"]' in compose
    assert 'command: ["uv", "run", "--no-sync", "python", "-m", "app.cli.admin",' in compose

    assert "psl_avatars:/app/data/avatars" in backend_readme
    assert "/app/data/avatars:/app/data/avatars" not in backend_readme
    assert "/docker/psl/avatars:/app/data/avatars" not in backend_readme
    assert "Cloudflare Email Service REST API is planned" not in backend_readme
    assert "PSL_EMAIL_PROVIDER=resend" in backend_readme
    assert "Resend REST API" in backend_readme
    assert "Playwright E2E" in root_readme
    assert "k6" in root_readme


def test_avatar_backup_and_safe_configuration_docs_cover_named_volume() -> None:
    database_docs = (ROOT / "docs" / "database" / "README.md").read_text(encoding="utf-8")
    software_docs = (ROOT / "docs" / "software" / "README.md").read_text(encoding="utf-8")

    assert "docker volume inspect psl_avatars" in database_docs
    assert "psl-avatars.tar.gz" in database_docs
    assert "docker compose exec PSL python -c" in software_docs
    assert "set/unset" in software_docs
    assert "PSL_RESEND_API_KEY" in software_docs


PRIMARY_DOCS = (
    "README.md",
    "backend/README.md",
    "frontend/README.md",
    "docs/software/README.md",
    "docs/database/README.md",
    "docs/security/dependency-audit.md",
    "docs/history/README.md",
)
MARKDOWN_LINK = re.compile(r"\]\(([^)\s]+)\)")


def _heading_anchors(markdown: str) -> set[str]:
    # GitHub's heading anchor: lowercase, punctuation dropped, spaces turned into hyphens.
    return {
        re.sub(r"[^\w\- ]", "", heading.strip().lower()).replace(" ", "-")
        for heading in re.findall(r"^#+ (.+)$", markdown, flags=re.MULTILINE)
    }


def test_primary_docs_link_history_and_resolve_every_relative_link() -> None:
    assert "docs/history/README.md" in (ROOT / "README.md").read_text(encoding="utf-8")

    for doc in PRIMARY_DOCS:
        doc_path = ROOT / doc
        for target in MARKDOWN_LINK.findall(doc_path.read_text(encoding="utf-8")):
            if target.startswith(("http://", "https://", "mailto:")):
                continue
            path, _, anchor = target.partition("#")
            target_path = doc_path.parent / path if path else doc_path
            assert target_path.exists(), f"{doc} links to missing {target}"
            if anchor and target_path.suffix == ".md":
                anchors = _heading_anchors(target_path.read_text(encoding="utf-8"))
                assert anchor in anchors, f"{doc} links to missing anchor {target}"


def test_beta_deployment_docs_cover_pull_migrate_bootstrap_and_web_start() -> None:
    docs = (ROOT / "docs" / "database" / "README.md").read_text(encoding="utf-8")

    for expected in (
        "docker compose --profile ops pull",
        "docker compose --profile ops run --name psl-migrate migrate",
        "docker compose --profile ops run --rm bootstrap-admin",
        "docker compose up -d PSL",
        "docker logs psl-migrate",
        "Do not run `docker compose up -d PSL` after migration failure.",
    ):
        assert expected in docs


def test_ci_exercises_documented_compose_deployment_sequence() -> None:
    workflow = _workflow_step(
        _workflow_job(_workflow_text("image.yml"), "image-checks"),
        "Exercise documented Compose deployment sequence",
    )

    for expected in (
        "docker compose --profile ops pull",
        "docker compose --profile ops run --name psl-migrate migrate",
        "docker compose --profile ops run --rm bootstrap-admin",
        "docker compose up -d PSL",
        "http://127.0.0.1:18081/healthz",
        "http://127.0.0.1:18081/readyz",
    ):
        assert expected in workflow


def test_ci_verifies_named_avatar_volume_survives_compose_recreation() -> None:
    compose = _workflow_step(
        _workflow_job(_workflow_text("image.yml"), "image-checks"),
        "Exercise documented Compose deployment sequence",
    )

    for expected in (
        "docker volume inspect psl_avatars >/dev/null",
        "avatar-recreation.txt",
        "docker compose exec -T PSL python -c",
        'path.read_text() == "before-recreation"',
        "docker compose up -d --force-recreate PSL",
        'path.read_text() == "after-recreation"',
    ):
        assert expected in compose
    assert compose.index("docker compose up -d PSL") < compose.index("docker volume inspect psl_avatars")


def test_image_run_runs_the_production_csp_spec_against_the_built_image() -> None:
    # Plain E2E skips this spec without PSL_E2E_BASE_URL; only the image run has the built image.
    publication = _workflow_job(_workflow_text("image.yml"), "image-checks")
    steps = publication.partition("    steps:")[2]
    for expected in (
        "node-version-file: frontend/.nvmrc",
        "path: ~/.cache/ms-playwright",
        "key: ${{ runner.os }}-playwright-${{ hashFiles('frontend/package-lock.json') }}",
        "run: npm ci",
        "run: npx playwright install chromium",
        "path: frontend/test-results",
    ):
        assert expected in steps
    hardened = _workflow_step(publication, "Exercise hardened image with PostgreSQL outage recovery")
    run_spec = "PSL_E2E_BASE_URL=http://127.0.0.1:18080 npx playwright test e2e/production-csp.spec.ts"
    assert steps.count("npx playwright test e2e/production-csp.spec.ts") == 1
    # It runs against the ready production web container before the step's cleanup removes it.
    assert hardened.index("trap cleanup EXIT") < hardened.index("/readyz") < hardened.index(run_spec)
    assert "production-csp" not in _workflow_text("ci-validation.yml")


def _without_comment_lines(text: str) -> str:
    return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))


def test_dockerfile_and_ci_follow_frontend_nvmrc_node_version() -> None:
    node_version = (ROOT / "frontend" / ".nvmrc").read_text(encoding="utf-8").strip()
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    build_stage_versions = re.findall(
        r"^FROM node:(\S+)-bookworm-slim AS frontend-build$", dockerfile, re.MULTILINE
    )
    assert build_stage_versions == [node_version]
    for workflow_name in ("ci-validation.yml", "image.yml"):
        workflow = _without_comment_lines(_workflow_text(workflow_name))
        setup_node_steps = workflow.count("actions/setup-node@")
        pins = re.findall(r"^\s+node-version-file:\s*(\S+)\s*(?:#.*)?$", workflow, re.MULTILINE)
        assert setup_node_steps > 0
        assert pins == ["frontend/.nvmrc"] * setup_node_steps
        assert "node-version:" not in workflow
