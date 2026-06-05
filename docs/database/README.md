# Database Documentation

## Overview

PSL uses PostgreSQL as its durable application database. Implemented schema state lives in SQLAlchemy models and Alembic revisions under `backend/app/db/migrations/versions/`. The DBML file at `.codex-agent/schema/psl.dbml` remains useful for planned or not-yet-migrated areas, but it is not the authoritative source for tables that already exist in the repo.

Redis is still planned for future production cache/session/job coordination, but it is not part of the durable schema described here.

## Primary Schema Sources

Implemented database state is verified from:

- `backend/app/modules/**/models.py`
- `backend/app/db/migrations/versions/*.py`

Planning-only or partially implemented areas still appear in:

- `.codex-agent/schema/psl.dbml`

Use the live models and migrations first when they disagree with older planning notes.

## Implemented Migration History

Current Alembic revisions in the repo:

- `20260523_0001_auth_audit_schema.py`
  - creates `users`, `user_sessions`, `account_action_tokens`, and `audit_logs`
- `20260524_0002_scryfall_card_schema.py`
  - creates `scryfall_sets`, `card_printings`, and `scryfall_sync_runs`
- `20260525_0003_league_schema.py`
  - historical pre-season-first league schema retained for migration-chain continuity
- `20260525_0004_card_pool_schema.py`
  - historical pre-season-first card-pool schema retained for migration-chain continuity
- `20260528_0005_season_foundation.py`
  - establishes active season-first tables including `seasons`, `season_participants`, `season_invites`, `season_join_requests`, `notifications`, and `season_card_pool_entries`
- `20260528_0006_snapshot_history_foundation.py`
  - creates `season_history_events`, `season_weekly_snapshots`, and `season_final_snapshots`
- `20260530_0007_rbac_roles_permissions.py`
  - creates `roles`, `module_permissions`, `role_permissions`, and `user_roles`
- `20260530_0008_season_only_schema_cleanup.py`
  - removes stale league-shaped runtime names from the active season-first schema
- `20260531_0009_season_lifecycle_foundation.py`
  - adds season lifecycle fields such as `join_policy`, `published_at`, `published_by_user_id`, and `archived_by_user_id`, and updates season status handling
- `20260531_0010_schedule_schema.py`
  - creates `season_schedules`, `season_schedule_participants`, `season_schedule_rounds`, and `season_matches`
- `20260531_0011_results_disputes_standings.py`
  - creates `season_result_submissions` and `season_match_results`
- `20260531_0012_playoff_brackets.py`
  - adds playoff finalization fields to `seasons`, adds `kind` to `season_schedules`, and creates `season_playoff_brackets`, `season_playoff_seeds`, and `season_playoff_matches`
- `20260603_0013_profile_backend_foundation.py`
  - creates `titles` and `user_titles`, adds `users.selected_title_id`, adds `users.avatar_path`, and adds the case-insensitive `users_username_lower_uq` index
- `20260604_0014_profile_vault_entries.py`
  - creates `profile_vault_entries` for saved profile-vault persistence with separate `personal_quantity` and `season_floor_quantity` fields

## Implemented Tables and Entities

### Auth and audit

- `users`
- `user_sessions`
- `account_action_tokens`
- `audit_logs`

`users` now also carries profile-related fields such as `selected_title_id` and `avatar_path`.

### RBAC

- `roles`
- `module_permissions`
- `role_permissions`
- `user_roles`

These tables back the current Admin/Commissioner/member permission model.

### Card data

- `scryfall_sets`
- `card_printings`
- `scryfall_sync_runs`

These tables store the local searchable card catalog and sync-run metadata.

### Seasons and participation

- `seasons`
- `season_participants`
- `season_invites`
- `season_join_requests`
- `notifications`
- `season_card_pool_entries`
- `season_history_events`
- `season_weekly_snapshots`
- `season_final_snapshots`

The active product model is season-first. Historical league-shaped tables remain only as prior migrations, not as the current target model.

### Scheduling, results, standings, and playoffs

- `season_schedules`
- `season_schedule_participants`
- `season_schedule_rounds`
- `season_matches`
- `season_result_submissions`
- `season_match_results`
- `season_playoff_brackets`
- `season_playoff_seeds`
- `season_playoff_matches`

Important notes:

- There is no separate `match_disputes` table in the implemented schema.
- Dispute state currently lives on `season_match_results.status` plus the related submission history, notifications, and audit trail.
- There is no persisted standings table yet; standings are derived from schedule/result state.

### Profile and saved-vault foundation

- `titles`
- `user_titles`
- `profile_vault_entries`

Profile foundation keeps titles, avatar metadata, and selected-title linkage on `users` rather than a separate profile table. Saved-vault persistence now lives in `profile_vault_entries`, keyed by user and exact card printing with separate personal and season-floor quantities.

## Key Relationships

Verified live relationships include:

- `card_printings.set_id -> scryfall_sets.id`
- `season_participants.season_id -> seasons.id`
- `season_invites.season_id -> seasons.id`
- `season_join_requests.season_id -> seasons.id`
- `season_card_pool_entries` link a season, a user, and a card printing
- `season_schedules.season_id -> seasons.id`
- `season_schedule_participants.schedule_id -> season_schedules.id`
- `season_schedule_rounds.schedule_id -> season_schedules.id`
- `season_matches.schedule_id -> season_schedules.id`
- `season_result_submissions.match_id -> season_matches.id`
- `season_match_results.match_id -> season_matches.id`
- `season_playoff_brackets.schedule_id -> season_schedules.id`
- `season_playoff_seeds.bracket_id -> season_playoff_brackets.id`
- `season_playoff_matches.bracket_id -> season_playoff_brackets.id`
- `user_titles.user_id -> users.id`
- `user_titles.title_id -> titles.id`
- `users.selected_title_id -> titles.id`
- `profile_vault_entries.user_id -> users.id`
- `profile_vault_entries.card_printing_id -> card_printings.id`

## Constraints and Enum Notes

The implemented schema includes important database-level checks and enums, including:

- `user_status`
- `season_join_policy`
- `season_schedule_status`
- `season_schedule_kind`
- `season_match_status`
- `season_match_result_status`
- `season_playoff_bracket_status`
- non-negative card-pool quantities
- non-negative profile-vault personal and season-floor quantities
- unique `(user_id, card_printing_id)` enforcement on `profile_vault_entries`
- schedule version, round-number, and participant ordering checks
- schedule pair-or-bye shape enforcement
- playoff size enforcement
- match-result score and resolution consistency checks

`20260603_0013` adds a case-insensitive unique index on `lower(username)`, and `20260604_0014` adds the saved-vault persistence table plus its supporting indexes.

## Seed and Reference Data

Verified reference-data behavior:

- RBAC catalog rows are synchronized by application code, not by standalone seed files.
- Local demo accounts are created through the backend CLI command `python -m app.cli.admin seed-local-users --confirm-local-seed`.
- Scryfall remains the external source for set and card data.
- Current sync filtering excludes at least `promo`, `draft_innovation`, and `duel_deck` set types in the implemented sync path.

## Imports, Exports, and Derived Data

Implemented data movement:

- Scryfall sync populates `scryfall_sets` and `card_printings`.
- Admin-triggered sync status is recorded in `scryfall_sync_runs`.
- Standings are derived from match/result state instead of stored in a dedicated standings table.
- Season history is captured through history/snapshot tables plus audit/notification side effects.

Not implemented yet:

- dedicated export jobs
- reporting/replication pipelines
- persisted standings summary tables
- production scheduler/worker orchestration

## Security and Sensitive Data Notes

Sensitive database data includes:

- emails
- usernames
- password hashes
- session token hashes
- email verification and reset token hashes
- invite token hashes
- audit metadata
- notification metadata
- avatar path metadata

Current verified posture:

- raw passwords and raw session/token values are not meant to be stored
- invite and account-action token flows are hash-based
- audit metadata is intended to be redacted/safe
- Scryfall sync-run records store operational metadata, not external-service secrets
- permissions and role mutations are database-backed and audited through application logic

## Planned or Not Yet Migrated Areas

The planning artifact still covers areas that are not fully migrated into the live schema, including:

- season deck tables and full deck persistence workflows
- possible long-term record-summary tables
- future vault/deck summary or reporting tables beyond the current `profile_vault_entries` foundation
- any future reporting or archival summary tables beyond the current snapshot/history set

When documenting those areas, treat `.codex-agent/schema/psl.dbml` as planning context rather than live schema.
