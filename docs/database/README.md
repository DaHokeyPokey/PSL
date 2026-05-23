# Database Documentation

## Overview

PSL's approved durable database direction is PostgreSQL. The database will store users, roles, email verification/reset token state, leagues, memberships, commissioner-sent invites, in-app notifications, Scryfall-backed sets/cards, league-scoped card pools, decks, match result submissions, disputes, confirmed results, league history, and system-wide audit logs.

Redis is planned only for production cache/session infrastructure. Redis is not modeled as durable storage and must not replace PostgreSQL as the source of truth.

## Schema Source

The current schema source is a draft DBML planning artifact:

- `.codex-agent/schema/psl.dbml`

This DBML file is not executable, has not been run against a database, and is not a migration. It is also currently stale against the refined beta scope recorded in the design doc, architecture plan, workflow state, and decision log.

Known DBML reconciliation needs:

- Add email verification and password reset token support.
- Add first-class Scryfall sets.
- Link leagues to a selected set.
- Replace beta profile-vault assumptions with league-scoped player card pools.
- Replace beta request-to-join assumptions with commissioner-sent invites.
- Add in-app notifications.
- Add match result drafts/submissions.
- Add match disputes.
- Add playoff date fields.
- Reconcile deck validation and league settings for deck minimum size and optional max-copies-per-card limit.

The approved workflow is to review DBML first, then convert approved schema decisions into SQL DDL or SQLAlchemy/Alembic migrations during later implementation planning.

No SQL DDL, migrations, ORM models, database package files, or runtime database config exists yet.

## Tables / Entities

| Name | Purpose | Source |
| --- | --- | --- |
| `users` | Account identity, profile fields, password hash, and account status. | `.codex-agent/schema/psl.dbml` |
| `user_global_roles` | Global role assignments, especially Admin. | `.codex-agent/schema/psl.dbml` |
| `user_sessions` | Optional PostgreSQL-backed session planning table for beta/simple deployment. | `.codex-agent/schema/psl.dbml` |
| `leagues` | League records, settings, status, visibility, and date fields. | `.codex-agent/schema/psl.dbml` |
| `league_memberships` | Users in leagues, including league-scoped member or commissioner roles. | `.codex-agent/schema/psl.dbml` |
| `league_join_requests` | Earlier request-to-join planning table. This is stale for beta because request-to-join is deferred. | `.codex-agent/schema/psl.dbml` |
| `card_printings` | Scryfall-backed local card printing records for search, future league card pools, and decks. | `.codex-agent/schema/psl.dbml` |
| `scryfall_sync_runs` | Scryfall sync status, counts, timing, and safe error summaries. | `.codex-agent/schema/psl.dbml` |
| `card_vault_entries` | Earlier profile-vault planning table. This is stale for beta because beta uses league-scoped card pools. | `.codex-agent/schema/psl.dbml` |
| `decks` | User-created deck metadata. Needs reconciliation for beta league-scoped deck limits and league card-pool ownership. | `.codex-agent/schema/psl.dbml` |
| `deck_cards` | Cards and quantities in a deck. | `.codex-agent/schema/psl.dbml` |
| `matches` | Scheduled league matches and match status. | `.codex-agent/schema/psl.dbml` |
| `match_participants` | Users participating in a match and their results. | `.codex-agent/schema/psl.dbml` |
| `match_results` | Reported or confirmed match outcomes. Needs reconciliation for two-stage submissions and disputes. | `.codex-agent/schema/psl.dbml` |
| `league_history_events` | League-safe history events. | `.codex-agent/schema/psl.dbml` |
| `audit_logs` | System-wide audit trail with redacted metadata. | `.codex-agent/schema/psl.dbml` |

The current DBML planning artifact contains 16 tables, 14 enums, and 30 refs, but those counts describe the stale draft rather than the reconciled beta schema.

## Relationships

Key planned relationships:

- Users can have global roles through `user_global_roles`.
- Leagues are created by users.
- Users join leagues through `league_memberships`.
- League Commissioner is a league-scoped role in `league_memberships`, not a global role.
- The current DBML still models join requests through `league_join_requests`, but beta now uses commissioner-sent invites to selected existing users instead.
- The current DBML still models profile-vault entries through `card_vault_entries`, but beta now uses league-scoped player card pools tied to the league's selected set.
- Decks belong to users and may optionally associate with a league.
- Deck cards belong to decks and reference `card_printings`.
- Matches belong to leagues.
- Match participants and match results connect matches to users. The current DBML still needs result-submission and dispute tables for the refined beta workflow.
- League history events belong to leagues and may reference an actor user.
- Audit logs may reference an actor user and league.

## Migrations

No migration tool, migration directory, migration file, or executable schema has been approved or created.

The approved architecture recommends SQLAlchemy plus Alembic for PostgreSQL access and migrations, pending dependency approval during implementation planning.

## Seed and Reference Data

No seed files, fixtures, or reference data files exist yet.

Scryfall is the planned external source for set and card data. The PSL backend will populate PostgreSQL with Scryfall sets and official paper card data, then serve set/card search from the local database. No Scryfall import or sync implementation exists yet.

No deck imports or set imports are planned for now.

## Imports / Exports / Reporting

Planned data movement and reporting:

- Scryfall API populates local set/card data.
- Cloudflare Email Service sends beta email for verification, password reset, and league invites. Email provider payloads and secrets must not be stored as durable business data.
- Standings and leaderboards are derived from matching confirmed result submissions or commissioner-resolved disputes for beta.
- League history is captured from match results, league lifecycle, and safe history/audit events.

No import jobs, export jobs, reports, background workers, or replication paths exist yet.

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
- Store only redacted audit metadata.
- Do not store raw Cloudflare Email Service credentials or raw provider payloads containing secrets.
- Avoid raw IP and raw user-agent storage by default; hash them if captured unless raw storage is explicitly approved.
- Use least-privilege application database credentials when runtime configuration is created.
- Enforce non-negative league card-pool quantities and positive deck-card quantities when DB checks are converted into SQL migrations.

No formal compliance requirement is currently identified. No PHI is planned.

## Unknowns / TODOs

- Revise DBML for email verification, password reset, Scryfall sets, league selected sets, league card pools, invites, notifications, match result submissions, disputes, and playoff dates.
- Decide whether league card-pool/deck quantity rules should track card printing, oracle identity, version/finish, or a combination.
- Define exact beta match result submission and dispute schema.
- Promote approved league settings from `settings_json` into first-class columns where needed, including playoff dates, selected set, league size, deck minimum, and optional max-copies-per-card limit.
- Define exact audit event taxonomy for launch.
- Convert reviewed DBML into approved SQL DDL or SQLAlchemy/Alembic migrations.
