# Progressive Sealed League

Progressive Sealed League (PSL) is a season-first Magic: The Gathering league application for local league members, commissioners, and admins. The app combines a FastAPI backend, React/Vite frontend, PostgreSQL persistence, Alembic migrations, Scryfall-backed card data, and role-gated Commissioner/Admin workflows.

## Project layout

```text
backend/      FastAPI app, SQLAlchemy async models, Alembic migrations, pytest coverage
frontend/     React 19 + Vite 6 app, route/API tests, PSL UI surfaces
docs/         Project documentation
.serena/      Tracked Serena project configuration and memories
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


## GHCR image channels and deployment

CI publishes two moving GHCR channels only after the backend, PostgreSQL integration, frontend, Playwright E2E, k6, and Docker migration gates required by the image job succeed:

- A `feature/*` branch push publishes only `ghcr.io/dahokeypokey/psl:beta`.
- A `main` push publishes only `ghcr.io/dahokeypokey/psl:latest`.
- A trusted manual dispatch with `publish_image` enabled uses the same branch-to-channel mapping.
- Fork pull request validation builds and tests the image locally with `push: false`; it does not log in to GHCR or publish a persistent image.
- For trusted same-repository `feature/**` pull requests, the feature-branch `push` is authoritative: backend, PostgreSQL integration, frontend, Playwright E2E, k6, and Docker migration validation run there once. The pull-request workflow uses one fork-only gate and does not create duplicate full-suite check names.
- Fork pull requests invoke the full validation suite through `pull_request`; they never use GHCR credentials or publish persistent images.

`beta` is shared pre-release feature-channel deployment. `latest` is the current main-channel deployment. Neither moving tag is an immutable rollback identifier. CI prints the published digest and immutable reference in its job output and GitHub Step Summary. Publication waits for all required validation gates. Failed builds do not publish; superseded workflows are cancelled from workflow start per moving channel so stale runs do not replace newer channel images.

Deployment selection:

- Use `PSL_IMAGE=ghcr.io/dahokeypokey/psl:beta` for beta evaluation.
- Use `PSL_IMAGE=ghcr.io/dahokeypokey/psl:latest` for the current main-channel image.
- For rollout and rollback, use the CI digest as `PSL_IMAGE=ghcr.io/dahokeypokey/psl@sha256:<image-digest>` and run the documented migration sequence for that exact image. Rollback requires a known-good digest whose application code supports the database revision.

CI does not create persistent `edge`, branch-name, SHA, `main`, cross-channel, or semver GHCR aliases. GitHub release publication remains separate from container image channel publication. [Issue #41](https://github.com/DaHokeyPokey/PSL/issues/41) owns GHCR retention and cleanup; this channel policy does not delete or expire images.

### GHCR history retention and cleanup

`.github/workflows/cleanup-container-images.yml` checks GHCR every Sunday at 03:17 UTC. Scheduled runs are non-destructive dry runs unless scheduled deletion is explicitly enabled (below). Manual runs default to dry-run; manual deletion requires `dry_run=false` and typing `DELETE_GHCR_HISTORY`.

Durable protection lives in the committed file `.github/ghcr-protection.json` on `main`:

```json
{
  "deployed_digests": ["sha256:<currently-deployed-digest>"],
  "protected_digests": ["sha256:<rollback-or-incident-digest>"]
}
```

- `deployed_digests`: digests currently deployed. At least one is required for scheduled deletion. Update it on every deploy: the cleanup checks that each value is a valid digest, not that it is still the deployed one, so a stale value leaves the real deployed image unprotected once it is untagged and outside the retention window. Each run prints the configured deployed and protected digests so drift is visible.
- `protected_digests`: rollback or incident digests to keep.

The cleanup reads the file from `main` through the GitHub contents API (using the job's `contents: read` token) at the start of every run and again immediately before each deletion group, so a protection change merged to `main` mid-run stops later deletions. Digests in the file are combined with any manual dispatch inputs. A missing, unreadable, or malformed file (unknown keys, non-list values, invalid digests) fails safe: at start the run stops with `SKIP` before scanning the registry, and during deletion the affected group is skipped. If the refreshed file no longer lists a deployed digest, scheduled deletion stops.

Scheduled deletion is switched on by the GitHub Actions repository variable `GHCR_SCHEDULED_DELETION_ENABLED` (Settings → Secrets and variables → Actions → Variables). Set it to exactly `true` to let the weekly run delete; any other value, or no variable, keeps the schedule report-only. If it is enabled but the protection file lists no deployed digest, the run stays report-only and prints why. To disable automatic deletion, delete the variable or set it to anything other than `true`; no code change is needed.

Enable scheduled deletion only after a verified rollout: publish enough `beta`/`latest` images to create eligible history, review a dry-run's `KEEP`/`DELETE`/`SKIP` output, protect a deliberately old digest and confirm it is kept, run one confirmed manual deletion, confirm both channels and a retained digest still pull, then record the deployed digest in the protection file, set the variable, and monitor the first scheduled destructive runs.

The cleanup retains the newest 20 eligible untagged historical image roots by default. Change `retention_count` in the manual workflow dispatch input; `N` counts roots, not OCI child/referrer records. Each retained root keeps its complete OCI closure. Cleanup does not parse or depend on old `edge`, `main`, branch-name, or SHA tags.

Cleanup always keeps current `beta`, `latest`, every other tagged version, rollback or incident digests from the protection file or the manual input, and deployed digests from the protection file or the manual input. Older untagged history outside the retention window is eligible for deletion. OCI index children, manifests, referrers, provenance, attestations, SBOM-related objects, configs, and layers reachable from protected or retained roots are retained. A version is deleted only when it is untagged, outside the retention window, not operationally protected, and every OCI/API safety check succeeds.

Destructive cleanup deletes in groups: each old historical root together with the unretained OCI records only it uses (index children, referrers, attestations). Before each group, cleanup re-reads the protection file, refreshes the complete paginated version list, re-resolves moving tags, rechecks metadata and the retention window, and rescans OCI relationships. Every member must still be deletable and the group must be unchanged, otherwise the whole group is skipped. Members are then deleted parent first, so a remaining parent never references a deleted child and orphaned children are never re-counted as retention roots. Immediately before each member's deletion, cleanup re-reads the protection file, re-resolves `beta` and `latest`, and refreshes the full paginated package-version list so every currently tagged version, not only the moving channels, protects its OCI closure. It checks those closures against the group's freshly scanned OCI relationships instead of rescanning a partly deleted group. If the member became protected, tagged, a moving-channel digest, or required by a protected or tagged object, if any package metadata became ambiguous, if any package version (tagged or not) appeared after the group scan, which can happen during a concurrent image publication, if a protected or tagged digest was not covered by the group scan, or if anything else changed since the group scan apart from that group's own deletions (for example a newer retained root gaining a tag or protection, or disappearing, which can move the member back inside the retention window), the rest of that group is kept and cleanup moves on to the next group, which gets its own full revalidation. If a delete fails partway through a group, the run stops and exits non-zero; the leftover records are picked up by a later run. Pagination, metadata, tag resolution, protection-file, or OCI relationship failures produce `SKIP` and never deletion. A tag change during revalidation also produces `SKIP`. Output reports `KEEP`, `DELETE`, and `SKIP` decisions plus auditable counts without credentials, including execution mode, whether scheduled deletion is enabled, resolved moving-tag roots, and the number of operationally protected roots. The job uses `contents: read` and `packages: write` only; no application or repository write permission is granted.

For rollback, record the immutable digest printed by image publication and set `PSL_IMAGE=ghcr.io/dahokeypokey/psl@sha256:<image-digest>`. Protect that digest by adding it to `protected_digests` in `.github/ghcr-protection.json` on `main` (durable across scheduled runs, and honored by a run already in progress) or through the cleanup dispatch input for a single manual run. `beta` and `latest` remain convenience selectors, not immutable history.

## Container / beta Compose runtime

This repo includes a single-container runtime suitable for local and beta use:

- `Dockerfile` builds the React frontend, builds the FastAPI backend, copies `frontend/dist` into the backend image, and runs one `uvicorn app.main:app` worker on container port `8000`.
- `compose.yaml` defines service/container `PSL`, selects `PSL_IMAGE` (default `ghcr.io/dahokeypokey/psl:latest`), uses loopback-only host port `127.0.0.1:8000`, and sets restart policy `unless-stopped`. Set `PSL_IMAGE` to `ghcr.io/dahokeypokey/psl:beta` for beta-channel evaluation.
- A same-host HTTPS reverse proxy is required for remote access. Set `FORWARDED_ALLOW_IPS` to that proxy's exact Docker-visible address or network; never use `*` while the API is directly reachable.
- Auth throttling uses PostgreSQL-backed counters. Every web worker must use the same database and stable `PSL_AUTH_RATE_LIMIT_KEY`; missing limiter configuration fails closed.
- Persisted audit IP/user-agent correlation uses separate stable `PSL_AUDIT_CORRELATION_KEY`; every production worker must share it across restarts and replicas.
- Scaling beyond one application worker requires the same shared PostgreSQL limiter and key across workers.
- FastAPI serves `/healthz`, `/api/v1/*`, and the built frontend SPA fallback from `frontend/dist` when present.
- FastAPI adds baseline security headers plus production HSTS. HSTS is effective only when the reverse proxy serves the response over HTTPS and preserves the header.
- Avatar uploads persist in named Docker volume `psl_avatars`, mounted at `/app/data/avatars`; the volume survives container recreation. Do not run `docker compose down --volumes` unless intentionally deleting avatar data.
- The web image starts Uvicorn only. `migrate` and `bootstrap-admin` are explicit one-shot services under Compose's `ops` profile; PostgreSQL, HTTPS proxy, email authorization, Scryfall sync, and secrets remain external.

Fill the blank Compose environment values before running the container:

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

Do not commit real database URLs, Resend keys, bootstrap passwords, `.env*`, or production secrets. Rotate any credential that was ever stored in a tracked example or shared log. The Docker `CMD` starts Uvicorn only. Run `migrate` first and `bootstrap-admin` only when an initial Admin is needed; these Compose `ops` services are not run by ordinary `docker compose up`. Bootstrap syncs roles/permissions and skips user creation/update when an active Admin already exists.

Local, beta, production, and migration-recovery sequences: [database deployment operations](docs/database/README.md#deployment-sequence-and-recovery).

## Core application areas

- Auth/session/RBAC: cookie-backed sessions, invite-token signup, password reset/change, password-change session revocation, backend-authoritative role and permission checks, and protected Admin superuser permission behavior.
- Profile/home/vault: current-user profile, avatars, titles, vault entries, decks, current-season summaries, and invite notifications.
- Seasons: invite-only season lifecycle, selected-set browsing, schedules, match results, standings, playoffs, season vaults, and season decks.
- Commissioner portal: current-season operational dashboard, create season, upcoming seasons management, schedule tools, standings, and card-pool status cues; routes accept season-management permissions or the Admin role.
- Admin portal: live member summaries, role assignment/removal with refreshed backend state, effective-permission display, database health summary, Website Logs/audit feed, and Scryfall sync controls.
- Scryfall integration: backend-owned sync of allowed set/card data with safe Admin status/control endpoints.

## Local database setup

Use a user-managed `backend/.env` or process environment. From `backend/`, run `uv run alembic upgrade head` before database-backed app or test commands. Do not commit local credentials, generated artifacts, `.env*`, or database dumps.

## Current known product follow-ups

- Seasons page and season closeout workflow need fresh intake and acceptance criteria before implementation.
- Completed Seasons/history behavior is still pending product definition.
- Additional sets currently have a multi-select frontend picker, but backend/API persistence still uses the existing single secondary-set contract.
- Backend-defined card-pool compliance rules are still pending beyond current frontend count-based cues.
- Production deployment topology and scheduler startup wiring remain deferred; the included Compose file is an app-only beta runtime and still expects external database, email, proxy/TLS, Scryfall sync, and secrets management.
