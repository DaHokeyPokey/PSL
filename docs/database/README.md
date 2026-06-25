# Database Documentation

## Overview

PSL uses PostgreSQL as its durable application database. Implemented schema state lives in SQLAlchemy models and Alembic revisions under `backend/app/db/migrations/versions/`. The DBML file at `.lazytrails/schema/psl.dbml` remains useful for planned or not-yet-migrated areas, but it is not the authoritative source for tables that already exist in the repo.

Redis is still planned for future production cache/session/job coordination, but it is not part of the durable schema described here.

## Primary Schema Sources

Implemented database state is verified from:

- `backend/app/modules/**/models.py`
- `backend/app/db/migrations/versions/*.py`

Planning-only or partially implemented areas still appear in:

- `.lazytrails/schema/psl.dbml`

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
  - establishes the original season-first tables including `seasons`, `season_participants`, `season_invites`, `season_join_requests`, `notifications`, and `season_card_pool_entries`; `season_join_requests` is removed from the active schema by `20260625_0019`
- `20260528_0006_snapshot_history_foundation.py`
  - creates `season_history_events`, `season_weekly_snapshots`, and `season_final_snapshots`
- `20260530_0007_rbac_roles_permissions.py`
  - creates `roles`, `module_permissions`, `role_permissions`, and `user_roles`
- `20260530_0008_season_only_schema_cleanup.py`
  - removes stale league-shaped runtime names from the active season-first schema
- `20260531_0009_season_lifecycle_foundation.py`
  - adds season lifecycle fields such as `join_policy`, `published_at`, `published_by_user_id`, and `archived_by_user_id`, and updates season status handling; `join_policy` is removed from the active schema by `20260625_0019`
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
- `20260604_0015_profile_decks.py`
  - creates `profile_decks` for current-user non-season deck metadata and ordering
- `20260605_0016_profile_deck_cards.py`
  - creates `profile_deck_cards` for exact profile-deck card-printing persistence
- `20260605_0017_season_decks.py`
  - creates `season_decks` and `season_deck_cards` for season-scoped deck persistence and ordering
- `20260624_0018_season_pack_settings.py`
  - adds `initial_pack_count` and `season_pack_count` to `seasons`
- `20260625_0019_invite_only_seasons.py`
  - removes active season descriptions, visibility, join policy, join requests, and join-request notification enum values so seasons are invite-only through commissioner-sent invites
  - intentionally drops `season_join_requests` and removes join-request notification values from the active schema
- `20260625_0020_season_secondary_set_pack_settings.py`
  - adds optional secondary deck set selection and secondary season pack count settings to `seasons`
- `20260625_0021_season_commissioner_member_flag.py`
  - adds `include_commissioner_as_member` to `seasons` so Create Season drafts can choose whether active commissioners count toward member totals and participant-limit capacity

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

### Profile, saved-vault, and deck foundation

- `titles`
- `user_titles`
- `profile_vault_entries`
- `profile_decks`
- `profile_deck_cards`
- `season_decks`
- `season_deck_cards`

Profile foundation keeps titles, avatar metadata, and selected-title linkage on `users` rather than a separate profile table. Saved-vault persistence now lives in `profile_vault_entries`, keyed by user and exact card printing with separate personal and season-floor quantities. Deck persistence now lives in `profile_decks` / `profile_deck_cards` for current-user non-season decks and `season_decks` / `season_deck_cards` for season-scoped decks.

## Key Relationships

Verified live relationships include:

- `card_printings.set_id -> scryfall_sets.id`
- `season_participants.season_id -> seasons.id`
- `season_invites.season_id -> seasons.id`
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
- `profile_decks.user_id -> users.id`
- `profile_deck_cards.profile_deck_id -> profile_decks.id`
- `profile_deck_cards.card_printing_id -> card_printings.id`
- `season_decks.season_id -> seasons.id`
- `season_decks.user_id -> users.id`
- `season_deck_cards.season_deck_id -> season_decks.id`
- `season_deck_cards.card_printing_id -> card_printings.id`

## Constraints and Enum Notes

The implemented schema includes important database-level checks and enums, including:

- `user_status`
- `season_schedule_status`
- `season_schedule_kind`
- `season_match_status`
- `season_match_result_status`
- `season_playoff_bracket_status`
- non-negative card-pool quantities
- non-negative profile-vault personal and season-floor quantities
- unique `(user_id, card_printing_id)` enforcement on `profile_vault_entries`
- unique `(user_id, name)` enforcement on `profile_decks`
- unique `(season_id, user_id, name)` enforcement on `season_decks`
- positive `minimum_legal_card_count` enforcement on `profile_decks`
- non-negative deck sort-order checks on `profile_decks` and `season_decks`
- schedule version, round-number, and participant ordering checks
- schedule pair-or-bye shape enforcement
- playoff size enforcement
- match-result score and resolution consistency checks

`20260603_0013` adds a case-insensitive unique index on `lower(username)`, `20260604_0014` adds the saved-vault persistence table plus its supporting indexes, and `20260604_0015` through `20260605_0017` add the live deck tables plus their supporting uniqueness/order indexes.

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

- possible long-term record-summary tables
- future vault/deck summary or reporting tables beyond the current `profile_vault_entries`, `profile_decks`, and `season_decks` foundations
- any future reporting or archival summary tables beyond the current snapshot/history set

When documenting those areas, treat `.lazytrails/schema/psl.dbml` as planning context rather than live schema.
