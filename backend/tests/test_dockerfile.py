from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def _require_placeholder(example: str, expected_line: str) -> None:
    if expected_line not in example:
        key = expected_line.split("=", 1)[0]
        raise AssertionError(f"{key} must use a non-secret placeholder")


def test_production_image_copies_frontend_dist_where_backend_serves_it() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    assert "COPY --from=frontend-build /app/frontend/dist /frontend/dist" in dockerfile


def test_production_image_runs_migrations_and_admin_bootstrap_before_api() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    migration_index = dockerfile.index("alembic upgrade head")
    bootstrap_index = dockerfile.index("python -m app.cli.admin bootstrap-admin-from-env")
    api_index = dockerfile.index("uvicorn")

    assert migration_index < bootstrap_index < api_index


def test_beta_runtime_forces_one_worker_and_explicit_proxy_headers() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")

    assert "--workers 1" in dockerfile
    assert "--proxy-headers" in dockerfile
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
