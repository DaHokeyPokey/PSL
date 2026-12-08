import re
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


def test_ci_exercises_migration_failure_rollout_gate() -> None:
    workflow = (ROOT / ".github" / "workflows" / "ci-validation.yml").read_text(encoding="utf-8")

    assert "docker-migration-gate:" in workflow
    assert "run --name psl-migrate migrate" in workflow
    assert "&& docker compose" in workflow
    assert 'test ! -e "$evidence/web-started"' in workflow
    assert "docker logs psl-migrate 2>&1 | tee" in workflow
    assert "backend-postgres-integration:" in workflow
    assert "PSL_AUTH_RATE_LIMIT_KEY: ci-placeholder" in workflow
    assert "image: postgres:16" in workflow
    assert "uv run alembic upgrade head" in workflow
    assert "uv run python -m pytest tests/integration -m integration" in workflow
    assert "needs: [backend, backend-postgres-integration, frontend, docker-migration-gate]" in workflow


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


def test_ci_controls_uv_version_and_reports_installed_version() -> None:
    pyproject = (ROOT / "backend" / "pyproject.toml").read_text(encoding="utf-8")
    workflow = _workflow_text("ci.yml")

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


def test_workflow_concurrency_cancels_same_branch_runs_and_queues_channel_publishes() -> None:
    ci = _workflow_text("ci.yml")
    release = _workflow_text("release.yml")
    labeler = _workflow_text("labeler.yml")
    label_sync = _workflow_text("label-sync.yml")
    publication = ci.split("  docker-image:\n", 1)[1]

    # A push cancels only an older run of the same branch, never another feature branch's run.
    assert (
        "concurrency:\n"
        "  group: ci-${{ github.ref }}\n"
        "  cancel-in-progress: ${{ github.event_name == 'pull_request' || github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/heads/feature/') }}\n"
    ) in ci
    assert "&& 'beta' || github.ref" not in ci
    assert "github.event.pull_request.number" not in ci
    # Publishes to one channel queue behind each other instead of cancelling.
    assert (
        "    concurrency:\n"
        "      group: ghcr-${{ github.ref == 'refs/heads/main' && 'latest' || 'beta' }}\n"
        "      cancel-in-progress: false\n"
    ) in publication
    assert ci.count("concurrency:") == 2
    assert "group: image-publication-" not in ci
    assert "group: release-${{ github.ref }}" in release
    assert "cancel-in-progress: false" in release
    assert "group: labeler-${{ github.event_name }}-${{ github.event.pull_request.number }}" in labeler
    assert "cancel-in-progress: true" in labeler
    assert "group: label-sync-${{ github.ref }}" in label_sync
    assert "cancel-in-progress: false" in label_sync


def test_ci_preserves_validation_permissions_and_image_gate() -> None:
    workflow = _workflow_text("ci.yml")
    validation_workflow = _workflow_text("ci-validation.yml")

    assert "permissions:\n      contents: read" in workflow
    assert "workflow_call:" not in workflow
    assert "workflow_call:" in validation_workflow
    assert "push:\n    branches:\n      - main\n      - 'feature/**'" in workflow
    assert "workflow_dispatch:" in workflow
    assert "github.event_name == 'push'" in workflow
    assert "github.ref == 'refs/heads/main'" in workflow
    assert "inputs.publish_image" in workflow
    assert "needs: [backend, backend-postgres-integration, frontend, e2e, k6-smoke, docker-migration-gate]" in workflow
    assert "needs: [backend, backend-postgres-integration, frontend, docker-migration-gate]" in validation_workflow
    for gate in ("backend:", "backend-postgres-integration:", "frontend:", "e2e:", "k6-smoke:", "docker-migration-gate:"):
        assert gate in workflow
        assert gate in validation_workflow
    assert "packages: write" in workflow
    assert "packages: write" not in validation_workflow
    assert "password: ${{ github.token }}" in workflow


def test_ci_limits_package_write_to_image_publication() -> None:
    workflow = _workflow_text("ci.yml")
    validation = _workflow_text("ci-validation.yml")
    publication = workflow.split("  docker-image:\n", 1)[1]

    assert workflow.count("packages: write") == 1
    assert "packages: write" not in validation
    assert "packages: write" in publication
    assert "docker/login-action@" not in validation


def test_deploy_docs_define_channels_and_digest_rollback() -> None:
    root_readme = (ROOT / "README.md").read_text(encoding="utf-8")
    software_docs = (ROOT / "docs" / "software" / "README.md").read_text(encoding="utf-8")
    database_docs = (ROOT / "docs" / "database" / "README.md").read_text(encoding="utf-8")
    docs = "\n".join((root_readme, software_docs, database_docs))

    for expected in (
        "ghcr.io/dahokeypokey/psl:beta",
        "ghcr.io/dahokeypokey/psl:latest",
        "feature/*",
        "pull request",
        "immutable digest",
    ):
        assert expected in docs


def test_dependabot_schedules_github_action_maintenance() -> None:
    config = (ROOT / ".github" / "dependabot.yml").read_text(encoding="utf-8")

    assert "version: 2" in config
    assert "package-ecosystem: github-actions" in config
    assert "directory: /" in config
    assert "interval: weekly" in config


def test_pull_requests_validate_image_actions_without_publishing() -> None:
    validation = _workflow_text("ci-validation.yml")

    assert "always() &&" in validation
    assert "needs: [backend, backend-postgres-integration, frontend, docker-migration-gate]" in validation
    assert "docker/setup-buildx-action@37fe631027851001ddb9b187196cc803df7f5f0e # v4.3.0" in validation
    assert "docker/build-push-action@53b7df96c91f9c12dcc8a07bcb9ccacbed38856a # v7.3.0" in validation
    assert "push: false" in validation
    assert "tags: |\n            psl-runtime-validation:ci" in validation
    assert "docker/metadata-action@" not in validation
    assert "type=sha" not in validation
    assert "docker/login-action@" not in validation


def test_fork_pull_request_validation_has_no_package_write_ceiling() -> None:
    pull_request_workflow = _workflow_text("ci-pr.yml")
    assert "packages: none" in pull_request_workflow
    assert "packages: write" not in pull_request_workflow
    validation_workflow = _workflow_text("ci-validation.yml")
    assert "packages: write" not in validation_workflow
    assert "docker/login-action@" not in validation_workflow


def test_dependabot_pull_requests_run_reusable_validation() -> None:
    workflow = _workflow_text("ci-pr.yml")

    assert "  dependabot-validation:\n" in workflow
    assert "github.event.pull_request.head.repo.full_name == github.repository" in workflow
    assert "startsWith(github.event.pull_request.head.ref, 'dependabot/')" in workflow
    assert workflow.count("uses: ./.github/workflows/ci-validation.yml") == 2


def test_ci_deduplicates_trusted_feature_pull_requests() -> None:
    workflow = _workflow_text("ci.yml")
    pull_request_workflow = _workflow_text("ci-pr.yml")
    validation_workflow = _workflow_text("ci-validation.yml")

    trigger = workflow.split("permissions:\n", 1)[0]
    assert "  pull_request:\n" not in trigger
    assert "  workflow_call:" not in trigger
    assert "  pull_request:\n" in pull_request_workflow.split("permissions:\n", 1)[0]
    assert "  fork-validation:\n" in pull_request_workflow
    assert "github.event.pull_request.head.repo.full_name != github.repository" in pull_request_workflow
    assert "uses: ./.github/workflows/ci-validation.yml" in pull_request_workflow
    assert "packages: none" in pull_request_workflow
    assert "packages: write" not in pull_request_workflow

    for job in (
        "backend",
        "backend-postgres-integration",
        "frontend",
        "e2e",
        "k6-smoke",
        "docker-migration-gate",
    ):
        assert f"  {job}:\n    if:" not in workflow
        assert f"  {job}:\n    runs-on:" in validation_workflow

    validation = validation_workflow.split("  docker-image-validation:\n", 1)[1]
    assert "if: >-\n      always() &&" in validation
    assert "contains(needs.*.result, 'failure')" in validation
    assert "contains(needs.*.result, 'skipped')" in validation


def test_ci_publishes_only_allowlisted_moving_channel_tags() -> None:
    workflow = _workflow_text("ci.yml")
    publication = workflow.split("  docker-image:\n", 1)[1]

    assert "push:\n    branches:\n      - main\n      - 'feature/**'" in workflow
    assert "type=raw,value=beta,enable=${{ startsWith(github.ref, 'refs/heads/feature/') }}" in publication
    assert "type=raw,value=latest,enable=${{ github.ref == 'refs/heads/main' }}" in publication
    assert "github.repository == 'DaHokeyPokey/PSL'" in publication
    publication_condition = publication.split("    if: >-\n", 1)[1].split("    needs:", 1)[0]
    assert "github.event_name == 'pull_request'" not in publication_condition
    assert "latest=false" in publication
    for forbidden in ("type=raw,value=edge", "type=ref,event=branch", "type=sha"):
        assert forbidden not in workflow


def test_image_publication_reports_digest_after_all_gates() -> None:
    workflow = _workflow_text("ci.yml")
    publication = workflow.split("  docker-image:\n", 1)[1]

    assert "needs: [backend, backend-postgres-integration, frontend, e2e, k6-smoke, docker-migration-gate, docker-avatar-volume-validation]" in publication
    assert "id: build" in publication
    assert "IMAGE_DIGEST: ${{ steps.build.outputs.digest }}" in publication
    assert "GITHUB_STEP_SUMMARY" in publication
    assert "Immutable reference" in publication


def test_pull_requests_run_current_image_runtime_validation() -> None:
    validation = _workflow_text("ci-validation.yml")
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
    validation = _workflow_text("ci-validation.yml")
    e2e = validation.split("  e2e:\n", 1)[1].split("  k6-smoke:", 1)[0]
    docker = validation.split("  docker-image-validation:\n", 1)[1]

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
    workflow = _workflow_text("ci-validation.yml")

    for expected in (
        "Exercise documented Compose deployment sequence",
        "docker compose --profile ops pull",
        "docker compose --profile ops run --name psl-migrate migrate",
        "docker compose --profile ops run --rm bootstrap-admin",
        "docker compose up -d PSL",
        "http://127.0.0.1:18081/healthz",
        "http://127.0.0.1:18081/readyz",
    ):
        assert expected in workflow


def test_ci_verifies_named_avatar_volume_survives_compose_recreation() -> None:
    for workflow_name in ("ci.yml", "ci-validation.yml"):
        workflow = _workflow_text(workflow_name)

        for expected in (
            "avatar-recreation.txt",
            "docker compose exec -T PSL python -c",
            'path.read_text() == "before-recreation"',
            "docker compose up -d --force-recreate PSL",
            'path.read_text() == "after-recreation"',
        ):
            assert expected in workflow

    workflow = _workflow_text("ci.yml")
    assert "  docker-avatar-volume-validation:\n" in workflow
    assert "docker-avatar-volume-validation" in workflow.split("  docker-image:\n", 1)[1]


def _without_comment_lines(text: str) -> str:
    return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))


def test_dockerfile_and_ci_follow_frontend_nvmrc_node_version() -> None:
    node_version = (ROOT / "frontend" / ".nvmrc").read_text(encoding="utf-8").strip()
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    build_stage_versions = re.findall(
        r"^FROM node:(\S+)-bookworm-slim AS frontend-build$", dockerfile, re.MULTILINE
    )
    assert build_stage_versions == [node_version]
    for workflow_name in ("ci.yml", "ci-validation.yml"):
        workflow = _without_comment_lines(_workflow_text(workflow_name))
        setup_node_steps = workflow.count("actions/setup-node@")
        pins = re.findall(r"^\s+node-version-file:\s*(\S+)\s*(?:#.*)?$", workflow, re.MULTILINE)
        assert setup_node_steps > 0
        assert pins == ["frontend/.nvmrc"] * setup_node_steps
        assert "node-version:" not in workflow
