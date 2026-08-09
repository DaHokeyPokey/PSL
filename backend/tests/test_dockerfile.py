from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _require_placeholder(example: str, expected_line: str) -> None:
    if expected_line not in example:
        key = expected_line.split("=", 1)[0]
        raise AssertionError(f"{key} must use a non-secret placeholder")


def test_production_image_copies_frontend_dist_where_backend_serves_it() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    assert "COPY --from=frontend-build /app/frontend/dist /frontend/dist" in dockerfile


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
    workflow = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")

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


def test_beta_runtime_forces_one_worker_and_explicit_proxy_headers() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")

    assert '"--workers", "1"' in dockerfile
    assert '"--proxy-headers"' in dockerfile
    assert "FORWARDED_ALLOW_IPS=${FORWARDED_ALLOW_IPS:?" in compose


def test_beta_runtime_is_reachable_only_through_local_host_proxy() -> None:
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")

    assert '"127.0.0.1:8000:8000"' in compose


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
