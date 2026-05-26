# Database Documentation

## Overview

PSL's approved durable database direction is PostgreSQL. The database will store users, roles, sessions, email verification/reset token state, leagues, memberships, commissioner-sent invites, in-app notifications, Scryfall-backed sets/cards, league-scoped card pools, decks, match result submissions, disputes, confirmed results, playoff brackets, profile records or derived record views, league history, and system-wide audit logs.

Redis is planned only for production cache/session infrastructure. Redis is not modeled as durable storage and must not replace PostgreSQL as the source of truth.

## Schema Source

The current schema source is a reconciled DBML planning artifact:

- `.codex-agent/schema/psl.dbml`

This DBML file is not executable, has not been run against a database, and is not a migration. It reflects approved beta decisions through implementation-planning question 100, including first-class Scryfall sets, selected-set leagues, league-scoped card pools, commissioner-sent invites, notifications, account action tokens, result submissions, disputes, playoff brackets/seeds, regular-season finalization, and profile record summaries.

The approved workflow is to convert DBML into SQLAlchemy models and Alembic migrations during approved implementation execution tasks. Task 001 created the Alembic environment foundation. Task 002 created the first concrete auth/audit models and Alembic revision. Story 002 task 001 created the concrete Scryfall set/card/sync-run models and Alembic revision. Story 003 task 001 created the concrete league, membership, invite, and notification models and Alembic revision. Story 004 task 001 created the concrete league card-pool model and Alembic revision. Story 004 task 002 selected-set browsing reused existing league/card schema and did not add a migration.

Concrete SQLAlchemy models and migration revision `20260523_0001_auth_audit_schema.py` exist for users, global roles, sessions, account action tokens, and base audit logs. Concrete SQLAlchemy models and migration revision `20260524_0002_scryfall_card_schema.py` exist for Scryfall sets, card printings, and Scryfall sync runs. Concrete SQLAlchemy models and migration revision `20260525_0003_league_schema.py` exist for leagues, league memberships, league invites, and notifications. Concrete SQLAlchemy model and migration revision `20260525_0004_card_pool_schema.py` exist for league card-pool entries and enum `card_finish`. Other planned tables remain DBML-only until their approved execution tasks.

## Tables / Entities

| Name | Purpose | Source |
| --- | --- | --- |
| `users` | Account identity, profile fields, password hash, and account status. | DBML plus task-002 SQLAlchemy model and Alembic revision |
| `user_global_roles` | Global role assignments, especially Admin. | DBML plus task-002 SQLAlchemy model and Alembic revision |
| `user_sessions` | PostgreSQL-backed session token hashes for beta. | DBML plus task-002 SQLAlchemy model and Alembic revision |
| `account_action_tokens` | Hashed email verification and password reset token state. | DBML plus task-002 SQLAlchemy model and Alembic revision |
| `scryfall_sets` | First-class Scryfall set metadata. | DBML plus Story 002 task 001 SQLAlchemy model and Alembic revision |
| `card_printings` | Scryfall-backed card printing records with finish/version metadata. | DBML plus Story 002 task 001 SQLAlchemy model and Alembic revision |
| `scryfall_sync_runs` | Scryfall sync status, counts, timing, started-by user, metadata, and safe error summaries. | DBML plus Story 002 task 001 SQLAlchemy model and Alembic revision |
| `leagues` | League records, selected set, season dates, week start day, playoff settings, size/deck settings, and finalization fields. | DBML plus Story 003 task 001 SQLAlchemy model and Alembic revision |
| `league_memberships` | Users in leagues, including league-scoped member or commissioner roles. | DBML plus Story 003 task 001 SQLAlchemy model and Alembic revision |
| `league_invites` | Commissioner-sent invites to existing users, with hashed invite tokens and lifecycle status. | DBML plus Story 003 task 001 SQLAlchemy model and Alembic revision |
| `notifications` | Per-user in-app notifications with safe metadata. | DBML plus Story 003 task 001 SQLAlchemy model and Alembic revision |
| `league_card_pool_entries` | League-scoped player card quantities by printing and finish. | DBML plus Story 004 task 001 SQLAlchemy model and Alembic revision |
| `decks` | League-scoped user deck metadata and validation summary. | `.codex-agent/schema/psl.dbml` |
| `deck_cards` | Cards and quantities in a deck. | `.codex-agent/schema/psl.dbml` |
| `league_rounds` | Regular-season weekly round windows. | `.codex-agent/schema/psl.dbml` |
| `playoff_brackets` | Draft/finalized playoff brackets. | `.codex-agent/schema/psl.dbml` |
| `playoff_seeds` | Playoff seed assignments and commissioner adjustments. | `.codex-agent/schema/psl.dbml` |
| `matches` | Regular-season and playoff matches. | `.codex-agent/schema/psl.dbml` |
| `match_participants` | Users participating in a match and their results. | `.codex-agent/schema/psl.dbml` |
| `match_result_submissions` | Player result drafts/submissions. | `.codex-agent/schema/psl.dbml` |
| `match_disputes` | Dispute workflow for mismatched result submissions. | `.codex-agent/schema/psl.dbml` |
| `match_results` | Confirmed or commissioner/Admin-resolved match outcomes used for standings. | `.codex-agent/schema/psl.dbml` |
| `league_member_record_summaries` | League member regular-season and playoff W-L summaries. | `.codex-agent/schema/psl.dbml` |
| `user_record_summaries` | Overall user regular-season and playoff W-L summaries. | `.codex-agent/schema/psl.dbml` |
| `league_history_events` | League-safe history events. | `.codex-agent/schema/psl.dbml` |
| `audit_logs` | System-wide audit trail with redacted metadata. | DBML plus task-002 SQLAlchemy model and Alembic revision |

The current DBML planning artifact contains 26 tables, 23 enums, and 61 refs.

## Relationships

Key planned relationships:

- Users can have global roles through `user_global_roles`.
- Users can have PostgreSQL-backed beta sessions through `user_sessions`.
- Users can have email verification and password reset token state through `account_action_tokens`.
- Card printings belong to Scryfall sets.
- Leagues are created by users and reference a selected Scryfall set.
- Users join leagues through `league_memberships`.
- League Commissioner is a league-scoped role in `league_memberships`, not a global role.
- League invites connect leagues, invitees, and inviting commissioners.
- Notifications can reference users, leagues, actors, and related resources.
- League card pool entries belong to a league, user, card printing, and finish.
- League card pool entries are unique by league, owner user, card printing, and finish, and reference active league/card/user records through foreign keys.
- Decks belong to a league and owner user.
- Deck cards belong to decks and reference `card_printings`.
- League rounds belong to leagues.
- Playoff brackets belong to leagues and playoff seeds belong to brackets.
- Matches belong to leagues and can optionally belong to a round or playoff bracket.
- Match participants, submissions, disputes, and results connect matches to users.
- League and user record summaries connect users to derived regular-season and playoff records.
- League history events belong to leagues and may reference an actor user.
- Audit logs may reference an actor user and league.

## Migrations

Alembic is configured under `backend/app/db/migrations/` and `backend/alembic.ini` as a foundation from task 001.

Task 002 added revision `backend/app/db/migrations/versions/20260523_0001_auth_audit_schema.py`. That revision creates only the approved auth/audit slice:

- `users`
- `user_global_roles`
- `user_sessions`
- `account_action_tokens`
- `audit_logs`

Story 002 task 001 added revision `backend/app/db/migrations/versions/20260524_0002_scryfall_card_schema.py`. That revision creates the approved Scryfall persistence slice:

- `scryfall_sets`
- `card_printings`
- `scryfall_sync_runs`
- PostgreSQL enum `sync_run_status`

It also adds unique constraints for Scryfall IDs and set codes, the `card_printings` to `scryfall_sets` foreign key, non-negative sync count checks, Scryfall set/card search and linking indexes, and sync-run status/time/started-by indexes.

Story 003 task 001 added revision `backend/app/db/migrations/versions/20260525_0003_league_schema.py`. That revision creates the approved league persistence slice:

- `leagues`
- `league_memberships`
- `league_invites`
- `notifications`
- PostgreSQL enums `week_day`, `league_status`, `league_visibility`, `league_membership_role`, `league_membership_status`, `league_invite_status`, `notification_type`, and `notification_status`

It also adds a foreign key from `audit_logs.league_id` to `leagues.id`, date and settings checks for league rows, a unique pending-invite index per league/invitee, hash-only invite token uniqueness, and indexes for league filtering, membership lookup, invite status/expiration, and notification inbox/resource queries.

Story 003 tasks 002 through 005 exercised these league tables through approved APIs and validation without adding additional migrations. Focused Story 003 backend validation passed for `tests/test_league_schema.py`, `tests/test_league_api.py`, and `tests/test_league_invites_api.py`; full backend pytest passed with the local model/migration state unchanged.

Story 004 task 001 added revision `backend/app/db/migrations/versions/20260525_0004_card_pool_schema.py`. That revision creates the approved league card-pool persistence slice:

- `league_card_pool_entries`
- PostgreSQL enum `card_finish`

It also adds foreign keys to `leagues`, `users`, and `card_printings`, a non-negative `quantity` check, uniqueness across league/user/card printing/finish, and lookup indexes for league-owner pool views and card-printing references.

Story 004 task 001 backend validation passed for `tests/test_card_pool_schema.py` and `tests/test_card_pool_api.py`; full backend pytest passed with 106 tests and 1 known Starlette/FastAPI 422 deprecation warning. The local development database was migrated to `20260525_0004` after approval; `alembic current` reported `20260525_0004 (head)`, and `alembic check` found no new upgrade operations. Story 004 task 002 selected-set browser validation passed without schema changes, so no Alembic/database migration checks were run for that task. Story 004 task 003 frontend card-pool UI and task 004 closeout did not change schema; task 004 reran focused Story 004 backend selected-set/card-pool regression with 23 tests passing. Future deck, schedule, result, playoff, history, and record-summary tables remain DBML-only until their approved execution tasks.

## Seed and Reference Data

No seed files, fixtures, or reference data files exist yet.

Scryfall is the external source for set and card data. Story 002 task 002 added a backend Scryfall sync service and daily sync job registration helper that can populate PostgreSQL with allowed Scryfall sets and official paper/playable card data. Story 004A task 002 updates that sync path to stream the `default_cards` bulk payload and upsert card records in bounded batches without a schema migration. Story 004A task 003 excludes Scryfall `promo` and `draft_innovation` set types from future syncs. Story 002 task 003 added authenticated card/set search APIs over the stored PostgreSQL data. Story 002 task 004 added Admin-only sync status/control APIs. Scheduler startup wiring, production worker wiring, and cross-process sync coordination do not exist yet.

No deck imports or set imports are planned for now.

## Imports / Exports / Reporting

Planned data movement and reporting:

- Scryfall API populates local set/card data. The current backend sync service fetches Scryfall sets and the `default_cards` bulk descriptor flow, streams card records from the bulk payload, filters allowed records, excludes `promo` and `draft_innovation` set types, upserts sets/cards in bounded batches, preserves existing data on partial failure, records safe status/count/error metadata, and rejects concurrent in-process syncs. Authenticated card/set search reads locally stored data only. Admin-only manual status/control APIs exist, but scheduler startup wiring, production worker wiring, multi-process coordination, and cache namespace invalidation remain future work.
- Cloudflare Email Service sends beta email for verification, password reset, and league invites. Email provider payloads and secrets must not be stored as durable business data.
- Standings and leaderboards are derived from matching confirmed result submissions or commissioner-resolved disputes for beta.
- League history is captured from match results, league lifecycle, and safe history/audit events.

No export jobs, reports, background workers, scheduler startup integration, or replication paths exist yet. A backend Scryfall sync job helper exists and is reachable through the Admin-only manual sync API, but it is not wired into a running scheduler or production worker. Story 004A task 002 live local import validation populated the local database with 637 allowed Scryfall sets and 93,404 allowed card printings without a schema change. Story 004A task 003 cleanup verification reported zero remaining `promo` or `draft_innovation` sets/cards in the local database, 324 total Scryfall sets, and 77,294 total card printings.

## Security and Compliance Notes

Sensitive data includes:

- Emails.
- Usernames.
- Password hashes.
- Session token hashes or Redis session keys.
- Email verification token hashes.
- Password reset token hashes.
- League invite token hashes.
- Audit metadata.
- Notification metadata.
- IP/user-agent hashes if captured.

Approved database security direction:

- Never store plain-text passwords.
- Never store raw session tokens, raw reset tokens, secrets, cookies, or private credentials.
- Never store raw verification or invite tokens.
- Task-002 persistence uses hash-only columns for passwords, session tokens, and account action tokens.
- Story 003 task 001 persistence uses hash-only invite token storage in `league_invites.token_hash`.
- Story 004 task 001 persistence enforces non-negative card-pool quantities and card-pool uniqueness by league, owner, card printing, and finish.
- Email verification tokens expire after 1 hour, and password reset tokens expire after 15 minutes.
- Store only redacted audit metadata.
- Store only safe Scryfall sync-run status, counts, metadata, and sanitized error summaries for future Admin display.
- Do not store raw Cloudflare Email Service credentials or raw provider payloads containing secrets.
- Avoid raw IP and raw user-agent storage by default; hash them if captured unless raw storage is explicitly approved.
- Use least-privilege application database credentials when runtime configuration is created.
- Enforce positive deck-card quantities when those DB checks are converted into SQL migrations. Non-negative league card-pool quantity enforcement exists in revision `20260525_0004`.

No formal compliance requirement is currently identified. No PHI is planned.

## Unknowns / TODOs

- Convert remaining reconciled DBML tables into approved SQLAlchemy models and Alembic migration revisions during approved execution tasks.
- Add remaining SQL-level checks for deck quantities, result score values, and non-negative record counts during future migration conversion. League date, playoff-slot, capacity, deck-minimum, and max-copy checks exist in revision `20260525_0003`; card-pool non-negative quantity checks exist in revision `20260525_0004`.
- Convert deck, match, standings, playoff, and history tables into approved SQLAlchemy models and Alembic revisions during future approved execution tasks.
- Decide during implementation whether standings/profile summaries should remain derived views first or use persisted summary tables.
