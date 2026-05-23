# Database Documentation

## Overview

PSL's approved durable database direction is PostgreSQL. The database will store users, roles, leagues, memberships, join requests, Scryfall-backed card records, vault entries, decks, matches, league history, and system-wide audit logs.

Redis is planned only for production cache/session infrastructure. Redis is not modeled as durable storage and must not replace PostgreSQL as the source of truth.

## Schema Source

The current schema source is a draft DBML planning artifact:

- `.codex-agent/schema/psl.dbml`

This DBML file is not executable, has not been run against a database, and is not a migration. The approved workflow is to review DBML first, then convert approved schema decisions into SQL DDL or SQLAlchemy/Alembic migrations during later implementation planning.

No SQL DDL, migrations, ORM models, database package files, or runtime database config exists yet.

## Tables / Entities

| Name | Purpose | Source |
| --- | --- | --- |
| `users` | Account identity, profile fields, password hash, and account status. | `.codex-agent/schema/psl.dbml` |
| `user_global_roles` | Global role assignments, especially Admin. | `.codex-agent/schema/psl.dbml` |
| `user_sessions` | Optional PostgreSQL-backed session planning table for beta/simple deployment. | `.codex-agent/schema/psl.dbml` |
| `leagues` | League records, settings, status, visibility, and date fields. | `.codex-agent/schema/psl.dbml` |
| `league_memberships` | Users in leagues, including league-scoped member or commissioner roles. | `.codex-agent/schema/psl.dbml` |
| `league_join_requests` | User requests to join leagues and commissioner/admin decisions. | `.codex-agent/schema/psl.dbml` |
| `card_printings` | Scryfall-backed local card printing records for search, vaults, and decks. | `.codex-agent/schema/psl.dbml` |
| `scryfall_sync_runs` | Scryfall sync status, counts, timing, and safe error summaries. | `.codex-agent/schema/psl.dbml` |
| `card_vault_entries` | User-owned card quantities. | `.codex-agent/schema/psl.dbml` |
| `decks` | User-created deck metadata. | `.codex-agent/schema/psl.dbml` |
| `deck_cards` | Cards and quantities in a deck. | `.codex-agent/schema/psl.dbml` |
| `matches` | Scheduled league matches and match status. | `.codex-agent/schema/psl.dbml` |
| `match_participants` | Users participating in a match and their results. | `.codex-agent/schema/psl.dbml` |
| `match_results` | Reported or confirmed match outcomes. | `.codex-agent/schema/psl.dbml` |
| `league_history_events` | League-safe history events. | `.codex-agent/schema/psl.dbml` |
| `audit_logs` | System-wide audit trail with redacted metadata. | `.codex-agent/schema/psl.dbml` |

The current DBML planning artifact contains 16 tables, 14 enums, and 30 refs.

## Relationships

Key planned relationships:

- Users can have global roles through `user_global_roles`.
- Leagues are created by users.
- Users join leagues through `league_memberships`.
- League Commissioner is a league-scoped role in `league_memberships`, not a global role.
- Join requests connect users and leagues through `league_join_requests`.
- Card vault entries belong to users and reference `card_printings`.
- Decks belong to users and may optionally associate with a league.
- Deck cards belong to decks and reference `card_printings`.
- Matches belong to leagues.
- Match participants and match results connect matches to users.
- League history events belong to leagues and may reference an actor user.
- Audit logs may reference an actor user and league.

## Migrations

No migration tool, migration directory, migration file, or executable schema has been approved or created.

The approved architecture recommends SQLAlchemy plus Alembic for PostgreSQL access and migrations, pending dependency approval during implementation planning.

## Seed and Reference Data

No seed files, fixtures, or reference data files exist yet.

Scryfall is the planned external source for card data. The PSL backend will populate PostgreSQL with Scryfall card data and serve card search from the local database. No Scryfall import or sync implementation exists yet.

No deck imports or set imports are planned for now.

## Imports / Exports / Reporting

Planned data movement and reporting:

- Scryfall API populates local card data.
- Standings and leaderboards are derived from match results for beta.
- League history is captured from match results, league lifecycle, and safe history/audit events.

No import jobs, export jobs, reports, background workers, or replication paths exist yet.

## Security and Compliance Notes

Sensitive data includes:

- Emails.
- Usernames.
- Password hashes.
- Session token hashes or Redis session keys.
- Reset/invite tokens if later approved.
- Audit metadata.
- IP/user-agent hashes if captured.

Approved database security direction:

- Never store plain-text passwords.
- Never store raw session tokens, raw reset tokens, secrets, cookies, or private credentials.
- Store only redacted audit metadata.
- Avoid raw IP and raw user-agent storage by default; hash them if captured unless raw storage is explicitly approved.
- Use least-privilege application database credentials when runtime configuration is created.
- Enforce non-negative vault quantities and positive deck-card quantities when DB checks are converted into SQL migrations.

No formal compliance requirement is currently identified. No PHI is planned.

## Unknowns / TODOs

- Decide whether password reset is beta scope and where reset token state should live.
- Decide whether vault/deck quantity rules should track card printing, oracle identity, or both.
- Define beta match scoring rules for results and standings.
- Promote approved league settings from `settings_json` into first-class columns where needed.
- Define exact audit event taxonomy for launch.
- Convert reviewed DBML into approved SQL DDL or SQLAlchemy/Alembic migrations.
