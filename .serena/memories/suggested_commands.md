# Suggested Commands

Run only when task scope approves validation/install.

## Backend (`backend/`)
- Install/sync: `uv sync --group dev`
- Dev server: `uv run uvicorn app.main:app --reload`
- Tests: `uv run pytest`
- Focused test: `uv run pytest tests/<mapped-test>.py`
- Lint: `uv run ruff check .`
- Typecheck: `uv run mypy app tests`
- Local admin grant (protected behavior): `uv run python -m app.cli.admin grant-admin --identifier <email-or-username>`

## Frontend (`frontend/`)
- Install: `npm.cmd install`
- Dev: `npm.cmd run dev`
- Build: `npm.cmd run build`
- Tests: `npm.cmd test`
- Focused test: `npm.cmd test -- tests/<mapped-test>.tsx`
- Watch tests: `npm.cmd run test:watch`
- Typecheck: `npm.cmd run typecheck`
- Preview: `npm.cmd run preview`

No dedicated formatter command confirmed. Use `.lazytrails/maps/route-test-map.md` to choose focused tests.