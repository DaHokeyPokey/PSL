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

`backend/.env` is local-only and must not be read, printed, committed, or used as documentation content.

## Container database/runtime notes

`compose.yaml` is app-only and does not start PostgreSQL. The container receives `PSL_DATABASE_URL` through its explicit Compose `environment:` list, and that URL must point at a user-managed PostgreSQL database. The default database schema remains `psl` unless `PSL_DATABASE_SCHEMA` is set outside the Compose template.

The Docker image sets production-mode defaults and does not copy `.env*` files. Run Alembic migrations, admin bootstrap, and Scryfall sync as separate operator actions against the intended database; do not bake credentials, dumps, or seed data into the image. The admin bootstrap command is not a migration runner: run `uv run alembic upgrade head` first, then `uv run python -m app.cli.admin bootstrap-admin-from-env` only when an initial Admin is needed.

`bootstrap-admin-from-env` syncs the RBAC catalog and checks for an active Admin role assignment. If an active Admin already exists, it skips user creation/update. If no active Admin exists, it creates or updates the configured env Admin and grants the Admin role.

Avatar image files are not stored in PostgreSQL. The default Dockerfile avatar storage path is `/app/data/avatars`, and the current Compose file maps host `/app/data/avatars` to that container path. Operators may change the host-side path for their deployment.

## Migrations

Alembic configuration:

- `backend/alembic.ini`
- Migration environment: `backend/app/db/migrations/env.py`
- Migration revisions: `backend/app/db/migrations/versions/`

The current local handoff baseline records Alembic revision `20260706_0025`.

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
- Auth/RBAC/session: `User`, `Role`, `ModulePermission`, `RolePermission`, `UserRole`, `UserSession`, `AccountActionToken`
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

The current local handoff baseline records:

- Database: `dev_db`
- Schema/search path: `psl`
- Alembic revision: `20260706_0025`
- Seeded users: 12
- Scryfall sync: run locally
- Local active test season: `PSL Local Active Test Season`
- Local active season participants: 9
- Local active season schedule rows: 45 total, including 36 pairings and 9 byes
- Confirmed results: 2
- Fallback set: not created

## Scryfall persistence

Scryfall data is stored locally in PostgreSQL. The backend sync path stores set/card metadata and records sync-run status/count/error summaries. Admin-only sync APIs expose safe summaries only.

Scryfall persistence should not expose:

- raw provider payloads
- credentials
- internal error details
- unrelated account data
- invite tokens
- session data

## Audit and security-sensitive data

PSL stores audit events for security and operational flows. Audit behavior is security-sensitive. Failed login events remain visible in Website Logs but do not count toward Admin Database health recent-error/degraded status.

Account-action tokens and session cookies are stored as hashes in PostgreSQL. Password reset and password change revoke active sessions. Raw reset/invite/session tokens should appear only in the one-time user-facing action URL or cookie value, never in stored DB rows, audit metadata, docs, logs, or committed files.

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

- Additional sets persistence: frontend UI can select multiple Additional sets, but backend/API/schema still persists the existing single `secondary_selected_set_id` contract. A future schema design must define association tables, migration/backfill/deprecation behavior, ordering, duplicate prevention, pack-count modeling, API request/response contracts, and downstream deck/card-pool/search legality.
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
