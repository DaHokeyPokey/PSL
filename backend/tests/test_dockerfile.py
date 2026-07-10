from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_production_image_copies_frontend_dist_where_backend_serves_it() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    assert "COPY --from=frontend-build /app/frontend/dist /frontend/dist" in dockerfile


def test_production_image_runs_migrations_and_admin_bootstrap_before_api() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")

    migration_index = dockerfile.index("alembic upgrade head")
    bootstrap_index = dockerfile.index("python -m app.cli.admin bootstrap-admin-from-env")
    api_index = dockerfile.index("uvicorn")

    assert migration_index < bootstrap_index < api_index
