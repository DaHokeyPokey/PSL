# PSL Database Documentation

## Overview

PSL uses PostgreSQL with SQLAlchemy async ORM models and Alembic migrations. The active local development schema is `psl`, not `public`.

The database stores authentication/session/RBAC data, Scryfall card data, profile/vault/deck data, season lifecycle data, schedules, results, playoffs, notifications, audit logs, and local seed data.

## Schema and search path

Runtime and Alembic use the configured database schema setting:

- Setting: `PSL_DATABASE_SCHEMA`
- Default: `psl`
- Runtime DB sessions set PostgreSQL `search_path` to the configured schema.
- Pooled runtime connections reset `search_path` on checkout.
- Alembic creates/selects the configured schema before running migrations.

Local credentials and database URLs are managed in ignored `backend/.env` or process environment variables. Do not document or commit real credential values.

## Configuration

Relevant backend settings use the `PSL_` prefix:

- `PSL_DATABASE_URL` - PostgreSQL connection URL for runtime DB sessions and Alembic.
- `PSL_DATABASE_SCHEMA` - PostgreSQL schema name, defaulting to `psl`.
- `PSL_ENVIRONMENT` - environment mode; local/development/test may load `backend/.env` automatically.
- `PSL_SQL_ECHO` - optional SQLAlchemy SQL echo.
- `PSL_AUTH_RATE_LIMIT_MAX_ATTEMPTS` - maximum attempts per endpoint/client key; defaults to `10`.
- `PSL_AUTH_RATE_LIMIT_WINDOW_SECONDS` - fixed-window duration; defaults to `60` seconds.
- `PSL_AUTH_RATE_LIMIT_KEY` - stable secret-manager value for HMAC client-key generation. Use identical value for every app worker; required in production-like environments.

`backend/.env` is local-only and must not be read, printed, committed, or used as documentation content.

## Container database/runtime notes

`compose.yaml` does not start PostgreSQL. It defines the web service plus profiled one-shot operations; all services receive `PSL_DATABASE_URL` through explicit Compose `environment:` lists, and that URL must point at a user-managed PostgreSQL database. The default database schema remains `psl` unless `PSL_DATABASE_SCHEMA` is set outside the Compose template.

The Docker image sets production-mode defaults and does not copy `.env*` files. `compose.yaml` exposes database migration and Admin bootstrap as separate `ops` profile services; the web service runs only Uvicorn. Do not bake credentials, dumps, or seed data into the image. The Admin bootstrap command is not a migration runner: run migration first, then bootstrap only when an initial Admin is needed.

Authentication rate-limit counters live in PostgreSQL table `auth_rate_limit_counters`, created by migration `20260808_0028`. Every web worker must use the same PostgreSQL database and stable `PSL_AUTH_RATE_LIMIT_KEY`; do not use per-container values. PostgreSQL provides durable counters across app-worker restarts. Missing or unavailable limiter configuration/backend fails closed with a safe `503` response on throttled auth endpoints. The limiter intentionally uses fixed windows; requests immediately before and after expiry can receive separate budgets. Use rolling-window storage if stricter boundary semantics become necessary.

`bootstrap-admin-from-env` syncs the RBAC catalog and checks for an active Admin role assignment. If an active Admin already exists, it skips user creation/update. If no active Admin exists, it creates or updates the configured env Admin and grants the Admin role.

## Deployment sequence and recovery

Run migration before starting or replacing web containers. A failed migration command must stop rollout; chain commands with `&&` and do not start the web service after a non-zero migration exit.

### Local

From `backend/`:

```text
uv run alembic upgrade head
uv run python -m app.cli.admin bootstrap-admin-from-env  # initial Admin only
uv run uvicorn app.main:app --reload
```

Bootstrap is idempotent. Omit it after an active Admin exists. Keep database credentials in `backend/.env` or the process environment.

### Local PostgreSQL integration tests

Use a throwaway database and isolated schema. Set `PSL_ENVIRONMENT=test`; do not use production credentials or data. Run from `backend/`:

```powershell
$env:PSL_ENVIRONMENT='test'
$env:PSL_DATABASE_URL='postgresql+asyncpg://psl_test:psl_test_password@localhost:5432/psl_integration'
$env:PSL_DATABASE_SCHEMA='psl_integration'
uv run alembic upgrade head
$env:PYTHONPATH='.'; uv run pytest tests/integration -m integration
```

The integration suite uses SQLAlchemy's async engine with `asyncpg`, validates the configured `search_path`, checks the current Alembic head, exercises PostgreSQL constraints and row locks, and drops its isolated schema during teardown. CI runs the same suite against PostgreSQL 16 after migrating a fresh service database.

### Beta Compose

Pull or build one image, then run the profiled one-shot services before web startup. Keep migration container so failed output remains available:

```text
docker compose --profile ops pull

# Existing Admin:
docker compose --profile ops run --name psl-migrate migrate \
  && docker rm psl-migrate \
  && docker compose up -d PSL

# Initial Admin: run this chain instead:
docker compose --profile ops run --name psl-migrate migrate \
  && docker compose --profile ops run --rm bootstrap-admin \
  && docker rm psl-migrate \
  && docker compose up -d PSL
```

`docker rm psl-migrate` runs only after migration (and optional bootstrap) succeeds. A failed migration leaves `psl-migrate` available for `docker logs psl-migrate`; remove it after capturing output and before retrying. `migrate` and `bootstrap-admin` are not started by default `docker compose up`.

### GHCR image channels

- A successful `feature/*` push publishes only `ghcr.io/dahokeypokey/psl:beta`.
- A successful `main` push publishes only `ghcr.io/dahokeypokey/psl:latest`.
- Pull request validation builds/tests without GHCR login or persistent publication.
- `beta` and `latest` are moving deployment selectors. CI reports the digest for each successful publication; use that immutable digest for deployment and rollback.

### GHCR history cleanup

`cleanup-container-images.yml` runs weekly on Sunday at 03:17 UTC, as a dry-run unless the repository variable `GHCR_SCHEDULED_DELETION_ENABLED` is exactly `true` and `.github/ghcr-protection.json` on `main` lists a deployed digest. Update that list on every deployment: cleanup accepts any valid digest, so a stale entry leaves the image actually deployed unprotected once it is untagged and outside retention. See the [GHCR retention runbook](../../README.md#ghcr-history-retention-and-cleanup). Start it manually from **Actions → GHCR container image cleanup** to verify decisions; manual runs default to dry-run. A destructive manual run requires `dry_run=false` and the exact confirmation `DELETE_GHCR_HISTORY`.

Default retention is 20 newest eligible untagged historical image roots. Set `retention_count` to change `N`; child manifests, indexes, attestations, and referrers do not consume separate slots. Each retained root keeps its complete OCI closure. All tagged versions remain protected, including `beta`, `latest`, future release/semantic-version tags, and any explicit rollback or incident tag. Supply `deployed_digest` when deployment metadata identifies an image no longer selected by a moving tag. Supply `protected_digests` for temporary operational protection.

Cleanup protects OCI indexes and child manifests, attestations, provenance, SBOM-related referrers, and other related objects required by protected images. It refreshes package metadata and protection state before each deletion. Incomplete pagination, metadata, tag resolution, deployment metadata, or OCI relationship scans cause `SKIP`, never deletion. Scheduled runs delete versions only when both conditions above are met.

The cleanup job uses repository `contents: read` and package `packages: write` only. It does not change Git tags or releases. For rollback, use the immutable publication digest:

```text
export PSL_IMAGE=ghcr.io/dahokeypokey/psl@sha256:<image-digest>
```

Do not rely on `beta` or `latest` as rollback identifiers; they move after later successful publications.

[Issue #41](https://github.com/DaHokeyPokey/PSL/issues/41) owns this retention policy.

### Production

Resolve the selected `beta` or `latest` channel from CI, then pin `PSL_IMAGE` to its immutable digest. Run same image's migration service against target database, verify success, then start web service:

```text
export PSL_IMAGE=ghcr.io/dahokeypokey/psl@sha256:<image-digest>
docker compose --profile ops pull

# Existing Admin:
docker compose --profile ops run --name psl-migrate migrate \
  && docker rm psl-migrate \
  && docker compose up -d PSL

# Initial Admin: run this chain instead:
docker compose --profile ops run --name psl-migrate migrate \
  && docker compose --profile ops run --rm bootstrap-admin \
  && docker rm psl-migrate \
  && docker compose up -d PSL
```

Keep bootstrap credentials in the deployment secret store. Do not pass them to web service when bootstrap is not needed.

### Migration failure recovery

1. Do not run `docker compose up -d PSL` after migration failure. Existing web revision stays untouched when migration runs before rollout.
2. Capture failed migration output while the named container remains (`docker logs psl-migrate`) and inspect database state (`uv run alembic current` and `uv run alembic history`).
3. Take or verify a database backup before repair. Remove the failed container with `docker rm -f psl-migrate`, fix migration or image, then rerun the one-shot migration service.
4. Do not blindly run `alembic downgrade` or restore production data. Use a migration-specific recovery plan and explicit operator approval; restore a verified backup when forward repair is unsafe.
5. After migration succeeds, start the pinned web image. Roll back by setting `PSL_IMAGE` to a known-good `ghcr.io/dahokeypokey/psl@sha256:<image-digest>` and rerunning this sequence only after confirming older code supports the current migrated schema.


### Avatar volume backup and restore

Avatar image files are not stored in PostgreSQL. Compose stores them in named Docker volume `psl_avatars`, mounted at `/app/data/avatars`. The volume survives container recreation; `docker compose down --volumes` deletes it and must not be used for ordinary rollouts.

Inspect volume metadata without reading avatar contents:

```text
docker volume inspect psl_avatars
```

From a POSIX shell, back up the volume to `backups/psl-avatars.tar.gz`:

```text
mkdir -p backups
docker run --rm \
  --mount source=psl_avatars,target=/source,readonly \
  --mount type=bind,src="$PWD/backups",target=/backup \
  busybox:1.36 \
  tar czf /backup/psl-avatars.tar.gz -C /source .
```

Restore after stopping the web service. Restore writes files as the runtime UID/GID so uploads remain writable:

```text
docker compose stop PSL
docker run --rm \
  --mount source=psl_avatars,target=/target \
  --mount type=bind,src="$PWD/backups",target=/backup \
  busybox:1.36 \
  sh -c 'find /target -mindepth 1 -exec rm -rf {} + && tar xzf /backup/psl-avatars.tar.gz -C /target && chown -R 10001:10001 /target'
docker compose up -d PSL
```

If upgrading from the old host bind mount, copy that existing avatar directory into `psl_avatars` before starting the new Compose service. Stop `PSL`, use the old host path as a read-only bind mount at `/source`, copy into `/target`, then run `chown -R 10001:10001 /target`.

## Migrations

Alembic configuration:

- `backend/alembic.ini`
- Migration environment: `backend/app/db/migrations/env.py`
- Migration revisions: `backend/app/db/migrations/versions/`

Local deployments and validation target Alembic `head`; use `uv run alembic current` to inspect the database revision.

Recent active migration topics include:

- season pack settings
- invite-only seasons
- secondary deck set/pack settings
- commissioner-member counting flag
- season result deck snapshots
- season card-pool weekly intake
- formula registry schema
- match-of-week selection

Do not edit migration revisions or run migration commands without explicit approval.

## Model/entity groups

Current SQLAlchemy model groups include:

- Audit: `AuditLog`
- Auth/RBAC/session/rate limiting: `User`, `Role`, `ModulePermission`, `RolePermission`, `UserRole`, `UserSession`, `AccountActionToken`, `AuthRateLimitCounter`
- Scryfall/card data: `ScryfallSet`, `CardPrinting`, `ScryfallSyncRun`
- Profile/title data: `Title`, `UserTitle`
- Profile decks: `ProfileDeck`, `ProfileDeckCard`
- Season decks: `SeasonDeck`, `SeasonDeckCard`
- Profile vault: `ProfileVaultEntry`
- Season card pools: `SeasonCardPoolEntry`
- Seasons: `Season`, `SeasonParticipant`, `SeasonInvite`
- Schedules/results: `SeasonSchedule`, `SeasonScheduleParticipant`, `SeasonScheduleRound`, `SeasonMatch`, `SeasonResultSubmission`, `SeasonMatchResult`
- Playoffs: `SeasonPlayoffBracket`, `SeasonPlayoffSeed`, `SeasonPlayoffMatch`
- Notifications/history/snapshots: `Notification`, `SeasonHistoryEvent`, `SeasonWeeklySnapshot`, `SeasonFinalSnapshot`

## Seed and local data commands

Local seed commands are operator-only, DB-writing commands and require explicit approval before Codex runs them.

Known local seed commands:

```text
uv run python -m app.cli.admin seed-local-users --confirm-local-seed
uv run python -m app.cli.admin seed-local-active-season --confirm-local-seed
```

`seed-local-users` creates/reconciles deterministic local accounts such as `psl_admin`, `psl_commissioner`, and member users. It prompts for a shared local password at runtime; do not put seed passwords in command arguments, `.env*`, docs, logs, migrations, tests, or committed files.

## Scryfall persistence

Scryfall data is stored locally in PostgreSQL. The backend sync path stores set/card metadata and records sync-run status/count/error summaries. Admin-only sync APIs expose safe summaries only.

Scryfall persistence should not expose:

- raw provider payloads
- credentials
- internal error details
- unrelated account data
- invite tokens
- session data

### Distributed Scryfall sync lock

Scryfall bulk sync uses PostgreSQL session-level advisory lock key `16001016`. Key is fixed in application code and is not derived from request data or runtime hashing. Lock scope is one PostgreSQL database, so every web worker and scheduled job must use the same database to coordinate.

The sync opens a dedicated PostgreSQL connection, calls non-blocking `pg_try_advisory_lock(bigint)`, and keeps that connection until all sync commits finish. A second manual request receives `scryfall_sync_already_running` / HTTP 409. A scheduled overlap is logged as skipped. The lock path never waits indefinitely and provider downloads begin only after acquisition succeeds.

Connection, query, or lock-confirmation failure stops before provider work and returns safe `scryfall_sync_lock_unavailable` / HTTP 503 for manual requests. Unlock runs in `finally`; on unlock failure the dedicated connection is invalidated so a pooled connection cannot retain the session lock. Sync failure summaries remain safe, and cancellation releases the lock while preserving failed-run state when persistence is available.

The scheduler's local `max_instances=1` setting is only an optimization. PostgreSQL advisory locking is the authority across processes, containers, and workers. PostgreSQL releases session-level advisory locks when a dedicated backend connection terminates.

## Audit and security-sensitive data

PSL stores audit events for security and operational flows. Audit behavior is security-sensitive. Failed login events remain visible in Website Logs but do not count toward Admin Database health recent-error/degraded status.

Account-action tokens and session cookies are stored as hashes in PostgreSQL. Password reset and password change revoke active sessions. Auth rate-limit client keys use a separate stable HMAC key and store only the resulting hash. Raw reset/invite/session tokens appear only in the one-time user-facing action URL or cookie value where applicable; raw rate-limit keys and secrets never appear in stored DB rows, audit metadata, docs, logs, or committed files.

Sensitive boundaries include:

- auth/session/token tables
- role and permission assignments
- season lifecycle writes
- card-pool/deck ownership writes
- Scryfall sync status/error recording
- local seed commands
- DB schema and migration changes

Do not weaken backend authorization, tenant/owner checks, validation, audit logging, or safe error shaping.

## Season and closeout data notes

Season persistence currently covers invite-only seasons, schedules, results, standings, playoffs, history events, weekly snapshots, final snapshots, season result deck snapshots, weekly card-pool intake, formula registry data, and match-of-week selection. The next product area is Seasons page / season closeout workflow, but exact closeout rules are not yet defined.

Before documenting or implementing closeout as current behavior, define:

- required completed matches/results
- standings lock behavior
- playoff handling
- status transitions
- completed-season/history behavior
- notifications
- permissions
- reversibility
- validation expectations

## Known pending schema/product decisions

- Additional sets persistence (resolved): `season_additional_sets` stores each season's Additional sets in order, unique per season and set and per season and position. The API takes them as `additional_selected_set_ids`, and `secondary_selected_set_id` must match the first one.
- Backend-defined card-pool compliance data: current UI cues are based on existing counts; explicit compliance rules/data still need design.
- Completed Seasons and season closeout behavior: pending product definition.
- Full production deployment and scheduler topology: deferred. The current Compose file is an app-only beta runtime with external PostgreSQL, email authorization, proxy/TLS, Scryfall sync, migrations/admin bootstrap, backups, and secret handling.

## Validation guidance

Database-affecting work should use focused, explicitly approved validation. Possible checks include:

```text
uv run alembic current
uv run alembic check
uv run pytest tests/test_db_session.py
uv run pytest tests/test_local_seed_users.py
```

Run DB-writing seed commands, migrations, network syncs, or destructive lifecycle commands only after explicit approval.
