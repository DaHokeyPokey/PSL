# Progressive Sealed League

Progressive Sealed League (PSL) is a season-first Magic: The Gathering league application for local league members, commissioners, and admins. The app combines a FastAPI backend, React/Vite frontend, PostgreSQL persistence, Alembic migrations, Scryfall-backed card data, and role-gated Commissioner/Admin workflows.

## Project layout

```text
backend/      FastAPI app, SQLAlchemy async models, Alembic migrations, pytest suites
frontend/     React 19 + Vite 6 app, Vitest and Playwright tests, PSL UI surfaces
docs/         Deep-dive documentation
.serena/      Local Serena tool state; gitignored, not part of the repository
```

Documentation:

- [Backend developer guide](backend/README.md): configuration contract, local startup, API and security behavior to preserve.
- [Frontend developer guide](frontend/README.md): commands, routes, API contract, and feature notes.
- [Software documentation](docs/software/README.md): architecture, CI, GHCR channels and cleanup, container runtime, auth and permissions.
- [Testing a season in the sandbox](docs/software/season-sandbox.md): turn on the test-only season sandbox and play a whole season in the real UI.
- [Database documentation](docs/database/README.md): schema, deployment sequence, migration recovery, avatar backup and restore.
- [Dependency security audit](docs/security/dependency-audit.md): audit policy, commands, and the exception process.
- [Project history](docs/history/README.md): where completed implementation history lives.

## Runtime stack

- Backend: Python 3.14, FastAPI, SQLAlchemy async, Alembic, PostgreSQL, `uv`. Python 3.14 is the intentional baseline for now.
- Frontend: React 19, React Router 7, Vite 6, TypeScript 5, Vitest, Playwright, npm. CI and the image build use Node 22 (`frontend/.nvmrc`).
- Data: PostgreSQL schema `psl` by default, Scryfall set/card sync, audit logging.

## Local commands

Run backend commands from `backend/`:

```text
uv sync --group dev
uv run alembic upgrade head
uv run uvicorn app.main:app --reload
uv run pytest -m "not integration"
uv run pytest -m "not integration" --cov=app --cov-branch --cov-report=term-missing
uv run ruff check .
uv run mypy app tests
uv run python scripts/export_openapi.py --check
```

Database-backed commands need `PSL_DATABASE_URL` in a user-managed `backend/.env` or the process environment. Never commit local credentials, `.env*`, generated artifacts, or database dumps. The real-PostgreSQL integration suite (`-m integration`) needs a throwaway database: see [Local PostgreSQL integration tests](docs/database/README.md#local-postgresql-integration-tests).

Run frontend commands from `frontend/`:

```text
npm.cmd install
npm.cmd run dev -- --host 127.0.0.1 --port 5173
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:coverage
npm.cmd run api:check
npm.cmd run build
npm.cmd run e2e
```

Backend (`pip-audit` through `scripts/check_dependency_audit.py`) and frontend (`npm.cmd run security:audit`) dependency audits, and how to record an exception, are in the [dependency security audit](docs/security/dependency-audit.md).

## CI and quality gates

Target feature pull requests at `nightly`, the default branch. Promote reviewed batches from `nightly` to `beta`, then from `beta` to `main`. Both promotions require owner approval. Start `hotfix/**` branches from `main` and sync approved fixes back through `beta` to `nightly`.

`ci.yml` validates pushes to those three permanent branches, `feature/**` and `hotfix/**`, plus manual runs. It calls the shared suite in `ci-validation.yml`, so its checks show as `validation / backend`, `validation / frontend` and so on. Backend and frontend tests, lint, type checks, dependency audits, API contract checks and the frontend build always run. Full validation adds PostgreSQL integration, Playwright E2E and k6 smoke. Only narrowly scoped feature pushes can skip selected checks. No push or pull request builds, starts or publishes an image.

Pull requests never publish. For a same-repository `feature/**` pull request into `nightly`, verify the push run for the exact head commit. All other pull requests get [full read-only validation](docs/software/README.md#ci-reproducibility-and-maintenance).

## Image channels and deployment

Only the manual image run (`image.yml`) builds and publishes an image, from one of these branches in the canonical repository:

| Branch | GHCR image | Purpose |
| --- | --- | --- |
| `nightly` | `ghcr.io/dahokeypokey/psl:nightly` | Integration |
| `beta` | `ghcr.io/dahokeypokey/psl:beta` | Release candidate |
| `main` | `ghcr.io/dahokeypokey/psl:latest` | Stable release |

Start it on request with `gh workflow run image.yml --ref nightly` (or `beta`, `main`); it refuses any other branch. It runs the full validation suite on that commit, builds the image once, checks that image (the Compose sequence with `migrate` and a ready `/readyz`, migrations inside the image, a PostgreSQL outage, the avatar volume and the production CSP), then pushes that same image. Pushes never publish. **Publishing does not deploy.** See the [controlled rollout checklist](docs/software/README.md#controlled-rollout).

Tags move. Pin `PSL_IMAGE=ghcr.io/dahokeypokey/psl@sha256:<image-digest>` to the immutable digest in the publication summary for both migration and web startup. Before rollback, confirm schema compatibility and [protect the known-good digest](docs/software/README.md#ghcr-history-retention-and-cleanup) in `.github/ghcr-protection.json` on `main`.

### Deployment sequence

The web image starts Uvicorn only. `migrate` and `bootstrap-admin` are explicit one-shot services under Compose's `ops` profile, and ordinary `docker compose up` does not run them:

1. Pull the pinned image (`docker compose --profile ops pull`), with the target environment's own settings loaded.
2. Check the migration target with the [non-secret target check](docs/database/README.md#beta-compose) and stop unless it shows the intended database. Development and acceptance environments must never use the production database.
3. Run `migrate` and confirm it succeeded. If it fails, do not start the web service.
4. Run `bootstrap-admin` only when an initial Admin is needed. It skips user changes when an active Admin already exists.
5. Start the web service (`docker compose up -d PSL`).

Exact commands and recovery steps: [Deployment sequence and recovery](docs/database/README.md#deployment-sequence-and-recovery) and [Migration failure recovery](docs/database/README.md#migration-failure-recovery).

## Container runtime

The included Compose file is an app-only beta runtime. PostgreSQL, the HTTPS reverse proxy, email authorization, backups, and secrets management are external.

- `Dockerfile` builds the React frontend and the FastAPI backend into one image that runs one Uvicorn worker on container port `8000` as non-root UID/GID `10001:10001`.
- `compose.yaml` defines service/container `PSL` from `PSL_IMAGE` (default `ghcr.io/dahokeypokey/psl:latest`) on loopback-only host port `127.0.0.1:8000`, with restart policy `unless-stopped`, all capabilities dropped, and `no-new-privileges`.
- `/healthz` is liveness only. `/readyz` checks PostgreSQL readiness and is what the image healthcheck probes.
- Remote access needs a same-host HTTPS reverse proxy. Set `FORWARDED_ALLOW_IPS` to that proxy's exact Docker-visible address or network; never use `*` while the API is directly reachable. The app sends HSTS outside local environments; it only takes effect when the proxy serves HTTPS and keeps the header.
- Behind Cloudflare, the proxy sees Cloudflare's address, not the player's. The proxy must take the client address from `CF-Connecting-IP`, trusting that header only from Cloudflare's published IP ranges, and pass it on as `X-Forwarded-For`; otherwise every player at one Cloudflare location shares one sign-in rate limit and one audit `ip_hash`. The app does not read `CF-Connecting-IP` itself. Nginx Proxy Manager snippet and the checks to run afterwards: [Client address behind Cloudflare](docs/software/README.md#client-address-behind-cloudflare).
- Auth throttling uses PostgreSQL-backed counters. Every web worker must share the same database and stable `PSL_AUTH_RATE_LIMIT_KEY`; missing limiter configuration fails closed.
- Audit IP/user-agent correlation uses a separate stable `PSL_AUDIT_CORRELATION_KEY` shared by every worker across restarts.
- Set `PSL_SCRYFALL_SYNC_MODE=worker` to sync at startup and every 6 hours; the default `manual` syncs only from the Admin portal's Run sync button.

Fill the Compose environment values before running the container:

```text
PSL_FRONTEND_BASE_URL=
FORWARDED_ALLOW_IPS=
PSL_DATABASE_URL=
PSL_AUTH_RATE_LIMIT_KEY=
PSL_AUDIT_CORRELATION_KEY=
PSL_EMAIL_PROVIDER=resend
PSL_EMAIL_FROM=
PSL_EMAIL_REPLY_TO=
PSL_RESEND_API_KEY=
PSL_BOOTSTRAP_ADMIN_EMAIL=
PSL_BOOTSTRAP_ADMIN_USERNAME=
PSL_BOOTSTRAP_ADMIN_PASSWORD=
PSL_BOOTSTRAP_ADMIN_DISPLAY_NAME=
```

The `PSL_BOOTSTRAP_ADMIN_*` values are needed only for `bootstrap-admin`; keep them out of the web service otherwise. Which values are required, and how to check them without printing secrets: [Container runtime](docs/software/README.md#container-runtime). Do not commit real database URLs, Resend keys, bootstrap passwords, `.env*`, or production secrets, and rotate any credential that was ever stored in a tracked file or shared log.

## Where data lives

- PostgreSQL (external) holds all application data in schema `psl` by default.
- Avatar uploads live in named Docker volume `psl_avatars`, mounted at `/app/data/avatars`. It survives container recreation; `docker compose down --volumes` deletes it. Backup and restore: [Avatar volume backup and restore](docs/database/README.md#avatar-volume-backup-and-restore).

## Core application areas

- Auth/session/RBAC: cookie-backed sessions, invite-token signup, password reset/change, password-change session revocation, backend-authoritative role and permission checks, and protected Admin superuser permission behavior.
- Profile/home/vault: current-user profile, avatars, titles, vault entries, decks, current-season summaries, and invite notifications.
- Seasons: invite-only season lifecycle, selected-set browsing, schedules, match results, standings, playoffs, season vaults, and season decks.
- Commissioner portal: current-season operational dashboard, create season, upcoming seasons management, schedule tools, standings, and card-pool status cues; routes accept season-management permissions or the Admin role.
- Admin portal: live member summaries, role assignment/removal with refreshed backend state, effective-permission display, database health summary, Website Logs/audit feed, and Scryfall sync controls.
- Scryfall integration: backend-owned sync of allowed set/card data with safe Admin status/control endpoints.

## Known gaps

None of these has an open issue yet.

- Completed Seasons: the Commissioner portal shows it as not available yet.
- Card-pool compliance: the Commissioner portal shows count-based cues; the backend stores a `card_compliance` formula slot but does not evaluate compliance rules.
