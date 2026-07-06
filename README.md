# Progressive Sealed League

Progressive Sealed League (PSL) is a season-first Magic: The Gathering league application for local league members, commissioners, and admins. The app combines a FastAPI backend, React/Vite frontend, PostgreSQL persistence, Alembic migrations, Scryfall-backed card data, and role-gated Commissioner/Admin workflows.

## Project layout

```text
backend/      FastAPI app, SQLAlchemy async models, Alembic migrations, pytest coverage
frontend/     React 19 + Vite 6 app, route/API tests, PSL UI surfaces
.lazytrails/  Local-only workflow state and planning artifacts
docs/         Project documentation
```

Deep-dive docs:

- [Software documentation](docs/software/README.md)
- [Database documentation](docs/database/README.md)

## Runtime stack

- Backend: Python 3.14, FastAPI, SQLAlchemy async, Alembic, PostgreSQL, `uv`
- Frontend: React 19, React Router 7, Vite 6, TypeScript 5, Vitest, npm
- Data: PostgreSQL schema `psl` by default, Scryfall set/card sync, audit logging

## Local commands

Run backend commands from `backend/`:

```text
uv sync --group dev
uv run uvicorn app.main:app --reload
uv run pytest
uv run ruff check .
uv run mypy app tests
```

Run frontend commands from `frontend/`:

```text
npm.cmd install
npm.cmd run dev -- --host 127.0.0.1 --port 5173
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
```

Dependency installs, lockfile changes, database writes, migrations, deployment changes, and Git operations require explicit approval in the LazyTrails workflow.

## Core application areas

- Auth/session/RBAC: cookie-backed authenticated sessions with backend-authoritative role and permission checks; the protected Admin role acts as the backend superuser path for permission dependencies.
- Profile/home/vault: current-user profile, avatars, titles, vault entries, decks, current-season summaries, and invite notifications.
- Seasons: invite-only season lifecycle, selected-set browsing, schedules, match results, standings, playoffs, season vaults, and season decks.
- Commissioner portal: current-season operational dashboard, create season, upcoming seasons management, schedule tools, standings, and card-pool status cues; routes accept season-management permissions or the Admin role.
- Admin portal: live member summaries, role assignment/removal with refreshed backend state, effective-permission display, database health summary, Website Logs/audit feed, and Scryfall sync controls.
- Scryfall integration: backend-owned sync of allowed set/card data with safe Admin status/control endpoints.

## Local database baseline

Local development uses a user-managed `backend/.env`. The current local baseline carried in LazyTrails handoff notes is:

- Database: `dev_db`
- Schema/search path: `psl`
- Alembic revision: `20260625_0021`
- Local seed users: 12
- Scryfall sync: run locally
- Local active test season: `PSL Local Active Test Season` with 9 participants, 45 schedule rows, and 2 confirmed results

Do not commit local credentials, generated artifacts, `.env*`, or database dumps.

## Current known product follow-ups

- Seasons page and season closeout workflow need fresh intake and acceptance criteria before implementation.
- Completed Seasons/history behavior is still pending product definition.
- Additional sets currently have a multi-select frontend picker, but backend/API persistence still uses the existing single secondary-set contract.
- Backend-defined card-pool compliance rules are still pending beyond current frontend count-based cues.
- Production deployment topology and scheduler startup wiring remain deferred.

## Workflow rules

This repo is maintained with local LazyTrails workflow artifacts. Important standing rules:

- Codex must not run Git commands; the user handles Git.
- Do not edit source code, tests, migrations, lockfiles, env files, dependencies, deployment config, generated files, or DB state without explicit approved scope.
- Use focused validation selected from the affected backend/frontend area.
- Treat auth, permissions, season lifecycle, migrations, secrets, and database writes as protected boundaries.
