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
- [Dependency security audit](docs/security/dependency-audit.md)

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
uv run pytest -m "not integration" --cov=app --cov-branch --cov-report=term-missing
uv run ruff check .
uv run mypy app tests
$requirements = Join-Path $env:TEMP "psl-backend-requirements.txt"
uv export --locked --group dev --no-emit-project --format requirements.txt --output-file $requirements
uv run --with pip-audit python scripts/check_dependency_audit.py --requirements-file $requirements
Remove-Item $requirements
```

Run frontend commands from `frontend/`:

```text
npm.cmd install
npm.cmd run lint
npm.cmd run dev -- --host 127.0.0.1 --port 5173
npm.cmd test
npm.cmd run test:coverage
npm.cmd run typecheck
npm.cmd run build
npm.cmd run security:audit
```

Dependency installs, lockfile changes, database writes, migrations, deployment changes, and Git operations require explicit approval in the LazyTrails workflow.

## GHCR image channels and deployment

CI publishes two moving GHCR channels after the backend, PostgreSQL integration, frontend, and Docker migration gates required by the image job succeed; separate Playwright E2E and k6 validation jobs remain intact:

- A `feature/*` branch push publishes only `ghcr.io/dahokeypokey/psl:beta`.
- A `main` push publishes only `ghcr.io/dahokeypokey/psl:latest`.
- A trusted manual dispatch with `publish_image` enabled uses the same branch-to-channel mapping.
- Pull request validation builds and tests the image locally with `push: false`; it does not log in to GHCR or publish a persistent image.

`beta` is shared pre-release feature-channel deployment. `latest` is the current main-channel deployment. Neither moving tag is an immutable rollback identifier. CI prints the published digest and immutable reference in its job output and GitHub Step Summary. Publication waits for all required validation gates. Failed builds do not publish; superseded workflows are cancelled from workflow start per moving channel so stale runs do not replace newer channel images.

Deployment selection:

- Use `PSL_IMAGE=ghcr.io/dahokeypokey/psl:beta` for beta evaluation.
- Use `PSL_IMAGE=ghcr.io/dahokeypokey/psl:latest` for the current main-channel image.
- For rollout and rollback, use the CI digest as `PSL_IMAGE=ghcr.io/dahokeypokey/psl@sha256:<image-digest>` and run the documented migration sequence for that exact image. Rollback requires a known-good digest whose application code supports the database revision.

CI does not create persistent `edge`, branch-name, SHA, `main`, cross-channel, or semver GHCR aliases. GitHub release publication remains separate from container image channel publication. Issue #41 owns GHCR retention and cleanup; this channel policy does not delete or expire images.

## Container / beta Compose runtime

This repo includes a single-container runtime suitable for local and beta use:

- `Dockerfile` builds the React frontend, builds the FastAPI backend, copies `frontend/dist` into the backend image, and runs one `uvicorn app.main:app` worker on container port `8000`.
- `compose.yaml` defines service/container `PSL`, selects `PSL_IMAGE` (default `ghcr.io/dahokeypokey/psl:latest`), uses loopback-only host port `127.0.0.1:8000`, and sets restart policy `unless-stopped`. Set `PSL_IMAGE` to `ghcr.io/dahokeypokey/psl:beta` for beta-channel evaluation.
- A same-host HTTPS reverse proxy is required for remote access. Set `FORWARDED_ALLOW_IPS` to that proxy's exact Docker-visible address or network; never use `*` while the API is directly reachable.
- Auth throttling uses PostgreSQL-backed counters. Every web worker must use the same database and stable `PSL_AUTH_RATE_LIMIT_KEY`; missing limiter configuration fails closed.
- Scaling beyond one application worker requires the same shared PostgreSQL limiter and key across workers.
- FastAPI serves `/healthz`, `/api/v1/*`, and the built frontend SPA fallback from `frontend/dist` when present.
- FastAPI adds baseline security headers plus production HSTS. HSTS is effective only when the reverse proxy serves the response over HTTPS and preserves the header.
- Avatar uploads persist through the Compose volume `/app/data/avatars:/app/data/avatars`; operators may change the host path for their deployment.
- `compose.yaml` keeps the web service separate from profiled one-shot `migrate` and `bootstrap-admin` operator services. PostgreSQL, HTTPS proxy, email authorization, Scryfall sync, and secrets remain external.

Fill the blank Compose environment values before running the container:

```text
PSL_FRONTEND_BASE_URL=
FORWARDED_ALLOW_IPS=
PSL_DATABASE_URL=
PSL_AUTH_RATE_LIMIT_KEY=
PSL_EMAIL_PROVIDER=resend
PSL_EMAIL_FROM=
PSL_EMAIL_REPLY_TO=
PSL_RESEND_API_KEY=
PSL_BOOTSTRAP_ADMIN_EMAIL=
PSL_BOOTSTRAP_ADMIN_USERNAME=
PSL_BOOTSTRAP_ADMIN_PASSWORD=
PSL_BOOTSTRAP_ADMIN_DISPLAY_NAME=
```

Do not commit real database URLs, Resend keys, bootstrap passwords, `.env*`, or production secrets. Rotate any credential that was ever stored in a tracked example or shared log. Initial setup is explicit: run Alembic migrations first, then run `python -m app.cli.admin bootstrap-admin-from-env` only when an initial Admin is needed. Bootstrap syncs roles/permissions and skips user creation/update when an active Admin already exists.

Local, beta, production, and migration-recovery sequences: [database deployment operations](docs/database/README.md#deployment-sequence-and-recovery).

## Core application areas

- Auth/session/RBAC: cookie-backed sessions, invite-token signup, password reset/change, password-change session revocation, backend-authoritative role and permission checks, and protected Admin superuser permission behavior.
- Profile/home/vault: current-user profile, avatars, titles, vault entries, decks, current-season summaries, and invite notifications.
- Seasons: invite-only season lifecycle, selected-set browsing, schedules, match results, standings, playoffs, season vaults, and season decks.
- Commissioner portal: current-season operational dashboard, create season, upcoming seasons management, schedule tools, standings, and card-pool status cues; routes accept season-management permissions or the Admin role.
- Admin portal: live member summaries, role assignment/removal with refreshed backend state, effective-permission display, database health summary, Website Logs/audit feed, and Scryfall sync controls.
- Scryfall integration: backend-owned sync of allowed set/card data with safe Admin status/control endpoints.

## Local database baseline

Local development uses a user-managed `backend/.env`. The current local baseline carried in LazyTrails handoff notes is:

- Database: `dev_db`
- Schema/search path: `psl`
- Alembic revision: `20260706_0025`
- Local seed users: 12
- Scryfall sync: run locally
- Local active test season: `PSL Local Active Test Season` with 9 participants, 45 schedule rows, and 2 confirmed results

Do not commit local credentials, generated artifacts, `.env*`, or database dumps.

## Current known product follow-ups

- Seasons page and season closeout workflow need fresh intake and acceptance criteria before implementation.
- Completed Seasons/history behavior is still pending product definition.
- Additional sets currently have a multi-select frontend picker, but backend/API persistence still uses the existing single secondary-set contract.
- Backend-defined card-pool compliance rules are still pending beyond current frontend count-based cues.
- Production deployment topology and scheduler startup wiring remain deferred; the included Compose file is an app-only beta runtime and still expects external database, email, proxy/TLS, Scryfall sync, migrations/admin bootstrap, and secrets management.
- Resend live invite delivery still needs operator-side API key/domain/sender/recipient verification if `POST /api/v1/admin/account-invites` returns `502` from a Resend `403`.

## Workflow rules

This repo is maintained with local LazyTrails workflow artifacts. Important standing rules:

- Codex must not run Git commands; the user handles Git.
- Do not edit source code, tests, migrations, lockfiles, env files, dependencies, deployment config, generated files, or DB state without explicit approved scope.
- Use focused validation selected from the affected backend/frontend area.
- Treat auth, permissions, season lifecycle, migrations, secrets, and database writes as protected boundaries.
