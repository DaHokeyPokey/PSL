# Database Documentation

## Overview

PSL's approved durable database direction is PostgreSQL. The database will store users, roles, sessions, email verification/reset token state, seasons, season participants, commissioner-sent invites, join requests, in-app notifications, Scryfall-backed sets/cards, season-scoped card pools, season schedules, decks, match result submissions, disputes, confirmed results, playoff brackets, profile records or derived record views, season history/snapshots, and system-wide audit logs.

Redis is planned only for production cache/session infrastructure. Redis is not modeled as durable storage and must not replace PostgreSQL as the source of truth.

## Schema Source

The current schema source is a reconciled DBML planning artifact:

- `.codex-agent/schema/psl.dbml`

This DBML file is not executable, has not been run against a database, and is not a migration. It reflects the approved season-first beta direction, including first-class Scryfall sets, selected-set seasons, season-scoped card pools, commissioner-sent invites, join requests, notifications, account action tokens, result submissions, disputes, playoff brackets/seeds, regular-season finalization, snapshots, history, and profile record summaries.

The approved workflow is to convert DBML into SQLAlchemy models and Alembic migrations during approved implementation execution tasks. Task 001 created the Alembic environment foundation. Task 002 created the first concrete auth/audit models and Alembic revision. Story 002 task 001 created the concrete Scryfall set/card/sync-run models and Alembic revision. Story 003 and Story 004 created earlier competitive-scope persistence that is now historical context. Story 004A task 005 renamed the active competitive persistence to season scope, Story 004A task 008 added season history/snapshot persistence, V2-003 task 004 added a narrow season-only cleanup migration for stale runtime schema names, and V2-005 task 002 added the concrete schedule schema foundation.

Concrete SQLAlchemy models and migration revision `20260523_0001_auth_audit_schema.py` exist for users, sessions, account action tokens, and base audit logs. Concrete SQLAlchemy models and migration revision `20260524_0002_scryfall_card_schema.py` exist for Scryfall sets, card printings, and Scryfall sync runs. Concrete SQLAlchemy models and migration revision `20260528_0005_season_foundation.py` exist for seasons, season participants, season invites, season join requests, notifications, and season card-pool entries. Concrete SQLAlchemy models and migration revision `20260528_0006_snapshot_history_foundation.py` exist for season history events, weekly snapshots, and final snapshots. Concrete SQLAlchemy models and migration revision `20260530_0007_rbac_roles_permissions.py` exist for DB-backed RBAC roles, permission catalog rows, role permissions, and user roles; the revision replaces the earlier `user_global_roles` table. Migration revision `20260530_0008_season_only_schema_cleanup.py` removes stale league-shaped runtime constraint names and the obsolete notification enum label while leaving historical applied migrations intact. Concrete SQLAlchemy models and migration revision `20260531_0010_schedule_schema.py` exist for schedule versions, participant snapshots, schedule rounds, regular-season matches/byes, agreed-time fields, and result-activity edit guards. Deck, result, playoff, and record-summary tables remain DBML-only until their approved execution tasks.

## Tables / Entities

| Name | Purpose | Source |
| --- | --- | --- |
| `users` | Account identity, profile fields, password hash, and account status. | DBML plus task-002 SQLAlchemy model and Alembic revision |
| `roles` | Built-in and custom RBAC roles, including protected `admin` and `member` plus removable/recreatable `commissioner`. | V2-001 SQLAlchemy model and Alembic revision |
| `module_permissions` | Developer-controlled RBAC permission catalog rows such as `season_settings.write` and module wildcards. | V2-001 SQLAlchemy model and Alembic revision |
| `role_permissions` | Active and revoked role-to-permission grants. | V2-001 SQLAlchemy model and Alembic revision |
| `user_roles` | Active and revoked user-to-role grants. | V2-001 SQLAlchemy model and Alembic revision |
| `user_sessions` | PostgreSQL-backed session token hashes for beta. | DBML plus task-002 SQLAlchemy model and Alembic revision |
| `account_action_tokens` | Hashed email verification and password reset token state. | DBML plus task-002 SQLAlchemy model and Alembic revision |
| `scryfall_sets` | First-class Scryfall set metadata. | DBML plus Story 002 task 001 SQLAlchemy model and Alembic revision |
| `card_printings` | Scryfall-backed card printing records with finish/version metadata. | DBML plus Story 002 task 001 SQLAlchemy model and Alembic revision |
| `scryfall_sync_runs` | Scryfall sync status, counts, timing, started-by user, metadata, and safe error summaries. | DBML plus Story 002 task 001 SQLAlchemy model and Alembic revision |
| `seasons` | Season records, selected set, date windows, week start, business timezone, playoff settings, size/deck settings, and finalization fields. | DBML plus Story 004A task 005 SQLAlchemy model and Alembic revision |
| `season_participants` | Users in seasons, including season-scoped member or commissioner roles. | DBML plus Story 004A task 005 SQLAlchemy model and Alembic revision |
| `season_invites` | Commissioner-sent invites to existing users, with hashed invite tokens and lifecycle status. | DBML plus Story 004A task 005 SQLAlchemy model and Alembic revision |
| `season_join_requests` | User-requested season participation with commissioner approval/decline decisions. | DBML plus Story 004A task 005 SQLAlchemy model and Alembic revision |
| `notifications` | Per-user in-app notifications with safe season metadata. | DBML plus Story 004A task 005 SQLAlchemy model and Alembic revision |
| `season_card_pool_entries` | Season-scoped player card quantities by printing and finish. | DBML plus Story 004A task 005 SQLAlchemy model and Alembic revision |
| `season_schedules` | Draft, published, and replaced schedule versions for a season. | DBML plus V2-005 task 002 SQLAlchemy model and Alembic revision |
| `season_schedule_participants` | Participant snapshots locked into a schedule version. | DBML plus V2-005 task 002 SQLAlchemy model and Alembic revision |
| `season_schedule_rounds` | Schedule round labels and optional round start dates. | DBML plus V2-005 task 002 SQLAlchemy model and Alembic revision |
| `season_matches` | Regular-season scheduled matches and non-scoring byes with agreed-time fields. | DBML plus V2-005 task 002 SQLAlchemy model and Alembic revision |
| `decks` | Season-scoped user deck metadata and validation summary. | `.codex-agent/schema/psl.dbml` |
| `deck_cards` | Cards and quantities in a deck. | `.codex-agent/schema/psl.dbml` |
| `playoff_brackets` | Draft/finalized playoff brackets. | `.codex-agent/schema/psl.dbml` |
| `playoff_seeds` | Playoff seed assignments and commissioner adjustments. | `.codex-agent/schema/psl.dbml` |
| `match_result_submissions` | Player result drafts/submissions. | `.codex-agent/schema/psl.dbml` |
| `match_disputes` | Dispute workflow for mismatched result submissions. | `.codex-agent/schema/psl.dbml` |
| `match_results` | Confirmed or commissioner/Admin-resolved match outcomes used for standings. | `.codex-agent/schema/psl.dbml` |
| `season_participant_record_summaries` | Season participant regular-season and playoff W-L summaries. | `.codex-agent/schema/psl.dbml` |
| `user_record_summaries` | Overall user regular-season and playoff W-L summaries. | `.codex-agent/schema/psl.dbml` |
| `season_history_events` | Season-safe history events. | DBML plus Story 004A task 008 SQLAlchemy model and Alembic revision |
| `season_weekly_snapshots` | Safe weekly season snapshots captured at business-week boundaries. | DBML plus Story 004A task 008 SQLAlchemy model and Alembic revision |
| `season_final_snapshots` | Safe completed-season snapshots. | DBML plus Story 004A task 008 SQLAlchemy model and Alembic revision |
| `audit_logs` | System-wide audit trail with redacted metadata. | DBML plus task-002 SQLAlchemy model and Alembic revision |

The current DBML planning artifact is season-first; historical league tables are not part of the target beta contract.

## Relationships

Key planned relationships:

- Users receive effective permissions through active `user_roles` and active `role_permissions`; no direct user-permission table exists in this pass.
- Users can have PostgreSQL-backed beta sessions through `user_sessions`.
- Users can have email verification and password reset token state through `account_action_tokens`.
- Card printings belong to Scryfall sets.
- Seasons reference a selected Scryfall set.
- Users join seasons through `season_participants`.
- Commissioner is a season-scoped role in `season_participants`, not a global role.
- Season invites connect seasons, invitees, and inviting commissioners.
- Join requests connect seasons, requesters, and deciding commissioners/Admins.
- Notifications can reference users, seasons, actors, and related resources.
- Season card pool entries belong to a season, user, card printing, and finish.
- Season card pool entries are unique by season, owner user, card printing, and finish, and reference active season/card/user records through foreign keys.
- Schedule versions belong to seasons and have at most one active draft and one published schedule per season.
- Schedule participant snapshots belong to schedule versions and reference the season participants/users locked into that schedule.
- Schedule rounds belong to schedule versions.
- Season matches belong to seasons, schedule versions, and schedule rounds; each row is either a player pairing or a non-scoring bye.
- Decks belong to a season and owner user.
- Deck cards belong to decks and reference `card_printings`.
- Playoff brackets belong to seasons and playoff seeds belong to brackets.
- Result submissions, disputes, and results will connect schedule/playoff matches to users in later tasks.
- Season participant and user record summaries connect users to derived regular-season and playoff records.
- Season history events and snapshots belong to seasons and may reference an actor/capturing user.
- Audit logs may reference an actor user and season.

## Migrations

Alembic is configured under `backend/app/db/migrations/` and `backend/alembic.ini` as a foundation from task 001.

Task 002 added revision `backend/app/db/migrations/versions/20260523_0001_auth_audit_schema.py`. That revision created the initial approved auth/audit slice:

- `users`
- `user_sessions`
- `account_action_tokens`
- `audit_logs`

Story 002 task 001 added revision `backend/app/db/migrations/versions/20260524_0002_scryfall_card_schema.py`. That revision creates the approved Scryfall persistence slice:

- `scryfall_sets`
- `card_printings`
- `scryfall_sync_runs`
- PostgreSQL enum `sync_run_status`

It also adds unique constraints for Scryfall IDs and set codes, the `card_printings` to `scryfall_sets` foreign key, non-negative sync count checks, Scryfall set/card search and linking indexes, and sync-run status/time/started-by indexes.

Story 003 task 001 added revision `backend/app/db/migrations/versions/20260525_0003_league_schema.py`. That revision created an earlier competitive persistence slice that is now historical context:

- `leagues`
- `league_memberships`
- `league_invites`
- `notifications`
- PostgreSQL enums `week_day`, `league_status`, `league_visibility`, `league_membership_role`, `league_membership_status`, `league_invite_status`, `notification_type`, and `notification_status`

It also added the historical `audit_logs.league_id` foreign key, date and settings checks for the earlier competitive rows, a unique pending-invite index per scope/invitee, hash-only invite token uniqueness, and indexes for filtering, membership lookup, invite status/expiration, and notification inbox/resource queries.

Story 003 tasks 002 through 005 exercised these historical tables through approved APIs and validation without adding additional migrations. The historical focused backend validation and full backend pytest passed at the time; those tests and active source paths were later superseded by Story 004A season-first work and V2-003 cleanup.

Story 004 task 001 added revision `backend/app/db/migrations/versions/20260525_0004_card_pool_schema.py`. That revision created the earlier card-pool persistence slice:

- `league_card_pool_entries`
- PostgreSQL enum `card_finish`

It also added foreign keys to the earlier competitive records, `users`, and `card_printings`, a non-negative `quantity` check, uniqueness across scope/user/card printing/finish, and lookup indexes for owner pool views and card-printing references.

Story 004 task 001 backend validation passed for `tests/test_card_pool_schema.py` and `tests/test_card_pool_api.py`; full backend pytest passed with 106 tests and 1 known Starlette/FastAPI 422 deprecation warning. The local development database was migrated to `20260525_0004` after approval; `alembic current` reported `20260525_0004 (head)`, and `alembic check` found no new upgrade operations. Story 004 task 002 selected-set browser validation passed without schema changes, so no Alembic/database migration checks were run for that task. Story 004 task 003 frontend card-pool UI and task 004 closeout did not change schema; task 004 reran focused Story 004 backend selected-set/card-pool regression with 23 tests passing. Future deck, result, playoff, and record-summary tables remain DBML-only until their approved execution tasks.

Story 004A task 005 added revision `backend/app/db/migrations/versions/20260528_0005_season_foundation.py`. That revision creates the active season-first persistence slice by renaming the earlier league tables and constraints:

- `seasons`
- `season_participants`
- `season_invites`
- `season_join_requests`
- `notifications`
- `season_card_pool_entries`

It also updates audit and notification season references, selected-set/card-pool scope, participant/invite/join-request indexes, and related uniqueness/check constraints. The local development database was upgraded to `20260528_0005 (head)`, and Alembic check passed after repairing stale renamed unique constraint names. The migration downgrade was not run.

Story 004A task 008 added revision `backend/app/db/migrations/versions/20260528_0006_snapshot_history_foundation.py`. That revision creates:

- `season_history_events`
- `season_weekly_snapshots`
- `season_final_snapshots`

It stores safe season history/snapshot JSON, UTC snapshot timestamps, and local business-boundary metadata for weekly snapshots. The local development database was upgraded to `20260528_0006 (head)`, and Alembic check passed. The migration downgrade was not run.

Story V2-001 task 002 added revision `backend/app/db/migrations/versions/20260530_0007_rbac_roles_permissions.py`. That revision creates:

- `roles`
- `module_permissions`
- `role_permissions`
- `user_roles`

It converts active old Admin assignments from `user_global_roles` to the protected `admin` role, backfills protected `member` for active verified users, seeds the initial role and permission catalog, and drops `user_global_roles` on upgrade. The local development database was upgraded to `20260530_0007 (head)`, and Alembic check passed. The downgrade recreates the legacy global-role table from active `admin` user roles.

Story V2-003 task 004 added revision `backend/app/db/migrations/versions/20260530_0008_season_only_schema_cleanup.py`. That revision removes stale league-shaped runtime constraint names and the obsolete `notification_type` enum label `league_invite` from the current season-first schema. Historical applied migrations remain intact for migration-chain continuity. The local development database was upgraded to `20260530_0008 (head)`, Alembic current/check passed, and post-upgrade inspection found no league-shaped runtime tables, columns, indexes, constraints, or enum entries.

Story V2-005 task 002 added revision `backend/app/db/migrations/versions/20260531_0010_schedule_schema.py`. That revision creates:

- `season_schedules`
- `season_schedule_participants`
- `season_schedule_rounds`
- `season_matches`
- PostgreSQL enums `season_schedule_status` and `season_match_status`

It adds partial unique indexes for one active draft and one published schedule per season, schedule participant snapshot uniqueness, unique round numbers per schedule, indexes for schedule and match lookups, agreed match time fields, result-activity edit guard fields, and a check constraint that each match row is either a player pairing or a bye. The local development database was upgraded to `20260531_0010 (head)`, Alembic current/check passed, and V2-005 task 003 schedule API work required no additional migration.

## Seed and Reference Data

No seed files, fixtures, migrations, or reference data files exist for local demo users.

The RBAC catalog is synchronized by backend service code rather than seed files. Admin bootstrap runs catalog sync before granting the protected `admin` role. Story V2-002 added a local-only operator command, `python -m app.cli.admin seed-local-users --confirm-local-seed`, that creates or reconciles deterministic `example.test` demo users and writes their RBAC role assignments through the backend RBAC helpers. The command is allowed only in `local`, `development`, or `test`, prompts once with hidden input for a shared throwaway local password, and must not store seed credentials in repo files, `.env*`, migrations, tests, logs, or docs.

The local seed command creates or reconciles one Admin, one Commissioner, and ten Members. Seeded users are active and email-verified for local login. Admin receives `admin` plus `member`, Commissioner receives `commissioner` plus `member`, and Members receive `member`. Repeated runs update matching deterministic seed accounts and restore missing expected roles without removing unexpected extra roles; split email/username conflicts fail safely and roll back.

Scryfall is the external source for set and card data. Story 002 task 002 added a backend Scryfall sync service and daily sync job registration helper that can populate PostgreSQL with allowed Scryfall sets and official paper/playable card data. Story 004A task 002 updates that sync path to stream the `default_cards` bulk payload and upsert card records in bounded batches without a schema migration. Story 004A task 003 excludes Scryfall `promo` and `draft_innovation` set types from future syncs. Story 004A task 009 also excludes `duel_deck`. Story 002 task 003 added authenticated card/set search APIs over the stored PostgreSQL data. Story 002 task 004 added Admin-only sync status/control APIs. Scheduler startup wiring, production worker wiring, and cross-process sync coordination do not exist yet.

No deck imports or set imports are planned for now.

## Imports / Exports / Reporting

Planned data movement and reporting:

- Scryfall API populates local set/card data. The current backend sync service fetches Scryfall sets and the `default_cards` bulk descriptor flow, streams card records from the bulk payload, filters allowed records, excludes `promo`, `draft_innovation`, and `duel_deck` set types, upserts sets/cards in bounded batches, preserves existing data on partial failure, records safe status/count/error metadata, and rejects concurrent in-process syncs. Authenticated card/set search reads locally stored data only. Admin-only manual status/control APIs exist, but scheduler startup wiring, production worker wiring, multi-process coordination, and cache namespace invalidation remain future work.
- Cloudflare Email Service sends beta email for verification, password reset, and season invites. Email provider payloads and secrets must not be stored as durable business data.
- Standings and leaderboards are derived from matching confirmed result submissions or commissioner-resolved disputes for beta.
- Season history is captured from match results, season lifecycle, safe history/audit events, weekly snapshots, and final snapshots.

No export jobs, reports, background workers, scheduler startup integration, or replication paths exist yet. A backend Scryfall sync job helper exists and is reachable through the Admin-only manual sync API, but it is not wired into a running scheduler or production worker. Story 004A task 002 live local import validation populated the local database with 637 allowed Scryfall sets and 93,404 allowed card printings without a schema change. Story 004A task 003 cleanup verification reported zero remaining `promo` or `draft_innovation` sets/cards in the local database, 324 total Scryfall sets, and 77,294 total card printings. Story 004A task 009 changed future sync filtering for `duel_deck`; local existing-data deletion for that type was not run in this task.

## Security and Compliance Notes

Sensitive data includes:

- Emails.
- Usernames.
- Password hashes.
- Session token hashes or Redis session keys.
- Email verification token hashes.
- Password reset token hashes.
- Season invite token hashes.
- Audit metadata.
- Notification metadata.
- IP/user-agent hashes if captured.

Approved database security direction:

- Never store plain-text passwords.
- Never store raw session tokens, raw reset tokens, secrets, cookies, or private credentials.
- Never store raw verification or invite tokens.
- Task-002 persistence uses hash-only columns for passwords, session tokens, and account action tokens.
- Story 004A task 005 persistence uses hash-only invite token storage in `season_invites.token_hash`.
- Story 004A task 005 persistence enforces non-negative card-pool quantities and card-pool uniqueness by season, owner, card printing, and finish.
- Story V2-005 task 002 persistence enforces schedule version positivity, schedule participant display order positivity, round number positivity, active draft/published uniqueness, and pair-or-bye match shape.
- Email verification tokens expire after 1 hour, and password reset tokens expire after 15 minutes.
- Store only redacted audit metadata.
- Store only safe Scryfall sync-run status, counts, metadata, and sanitized error summaries for future Admin display.
- Do not store raw Cloudflare Email Service credentials or raw provider payloads containing secrets.
- Avoid raw IP and raw user-agent storage by default; hash them if captured unless raw storage is explicitly approved.
- Use least-privilege application database credentials when runtime configuration is created.
- Enforce positive deck-card quantities when those DB checks are converted into SQL migrations. Non-negative season card-pool quantity enforcement exists in revision `20260528_0005`.
- RBAC role and permission changes must be audited. Wildcard permissions are reserved for protected `admin`; Admin APIs must enforce assignability metadata in backend logic, not only the frontend.

No formal compliance requirement is currently identified. No PHI is planned.

## Unknowns / TODOs

- Convert remaining reconciled DBML tables into approved SQLAlchemy models and Alembic migration revisions during approved execution tasks.
- Add remaining SQL-level checks for deck quantities, result score values, and non-negative record counts during future migration conversion. Season date, playoff-slot, capacity, deck-minimum, and max-copy checks exist in revision `20260528_0005`; card-pool non-negative quantity checks exist in revision `20260528_0005`; schedule version, round, display-order, and pair-or-bye checks exist in revision `20260531_0010`.
- Convert deck, result/dispute, standings, playoff, and record-summary tables into approved SQLAlchemy models and Alembic revisions during future approved execution tasks.
- Decide during implementation whether standings/profile summaries should remain derived views first or use persisted summary tables.
