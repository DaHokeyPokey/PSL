# Software Documentation

## Overview

Progressive Sealed League (PSL) is a planned web application for running a Magic: The Gathering Progressive Sealed League. The beta product will support authenticated and email-verified users, league creation and membership, limited public league search, commissioner-sent invites, Scryfall-backed set/card search, league-scoped card pools, deck building, schedules, match result submissions, disputes, standings, leaderboards, league history, notifications, and system-wide audit logging.

Current repo state is planning plus approved no-code scaffold only. Implementation-planning question resolution is in progress. There is no runnable backend or frontend application yet.

## Architecture

The approved foundation architecture uses two application boundaries:

- `backend/` - FastAPI backend, PostgreSQL persistence, backend-owned Scryfall integration, and future background jobs.
- `frontend/` - React/Vite frontend with TypeScript where needed.

The planned durable database is PostgreSQL. Redis is planned for production cache/session infrastructure, including hot card search/autocomplete caching, server-side sessions, rate limiting, sync coordination, and job coordination. Redis is not required for beta and is not the durable source of truth.

Cloudflare Email Service REST API is the planned beta outbound email provider for verification, password reset, and league invite email. Local/development email may use logged-email fallback. No email implementation or configuration exists yet.

Approved backend module boundaries:

- `auth`
- `users`
- `leagues`
- `cards`
- `vault`
- `decks`
- `matches`
- `standings`
- `audit`

The `vault` scaffold name is retained from the original foundation scaffold, but the refined beta product scope no longer includes a profile-wide user card vault. Beta inventory is league-scoped card pools.

Approved frontend feature boundaries:

- `auth`
- `home`
- `leagues`
- `cards`
- `vault`
- `decks`
- `matches`
- `standings`
- `audit`
- `admin`

The frontend `vault` feature folder is a scaffold placeholder. Future planning may rename or repurpose it for league-scoped card-pool work.

## Current Scaffold

Backend scaffold:

- `backend/app/api/`
- `backend/app/core/`
- `backend/app/db/`
- `backend/app/modules/`
- `backend/app/integrations/scryfall/`
- `backend/app/jobs/`
- `backend/tests/`

Frontend scaffold:

- `frontend/src/app/`
- `frontend/src/routes/`
- `frontend/src/api/`
- `frontend/src/components/`
- `frontend/src/styles/`
- `frontend/src/types/`
- `frontend/src/features/`
- `frontend/tests/`

These directories contain no implementation files yet. The only approved files in the app boundaries are README and AGENTS instruction files.

## Key Flows

Planned user flows:

- Users self-register, verify email, and log in with email-or-username plus password.
- Users can request password reset links.
- Users land on a home page with league invite notifications, upcoming match context, result reminders, and league shortcuts.
- Users create leagues and search limited public league information.
- League Commissioners search existing users and send league invites by in-app notification and email.
- Invited users accept or decline league invites. Acceptance adds the user only if league capacity remains.
- League Commissioners manage league settings, members, selected set, playoff dates, schedules, disputes, and match outcomes for their leagues.
- Users search the local PSL set/card database, backed by stored Scryfall data.
- League members manually enter card quantities into a league-scoped card pool for that league's selected set.
- Users build and save up to 5 decks per league from the league-scoped card pool.
- League pages show selected set, member-visible card pools, member-visible decks, schedule, leaderboard, disputes, history, and league details.
- Players save result drafts, submit results for review, and matching submissions auto-apply to standings.
- Mismatched result submissions create commissioner disputes.
- Admins manage system-level operations, including audit review and card sync controls.

These flows are approved planning direction only; no routes, components, APIs, or services have been implemented.

## APIs and Contracts

Planned API boundaries from the approved architecture:

- `auth` - register, email verification, login, logout, current user, password change, and password reset.
- `users` - profile/account settings and admin user management.
- `leagues` - league CRUD, limited public league search, settings, members, and commissioner-sent invites.
- `notifications` - current user's in-app notifications, including league invites and match/dispute reminders.
- `cards` - card search and card detail from the local PostgreSQL database.
- `sets` - Scryfall-backed set search/detail and league selected-set support.
- `league card pools` - current user's card quantities for a league and member-visible league card pools.
- `decks` - league-scoped user decks and deck cards.
- `matches` - league schedules, round-robin generation, match detail, result drafts/submissions, disputes, and match outcomes.
- `standings` - league standings and leaderboard.
- `history` - safe league history views.
- `audit` - Admin-only system audit access.

No concrete API routes, request/response schemas, or backend handlers exist yet.

## Security Notes

PSL will handle sensitive account data, including email addresses, usernames, passwords, sessions, and audit records.

Approved security direction:

- Backend authorization is authoritative; frontend role checks are only user experience.
- Default deny when role, membership, ownership, or permission state is unclear.
- Admin is a global role.
- League Commissioner is league-scoped through membership or a league-scoped assignment.
- Prefer secure HttpOnly cookie sessions with opaque server-side sessions.
- Store beta session token hashes in PostgreSQL unless later planning approves another beta session store.
- Require email verification before authenticated feature access.
- Verification tokens expire after 24 hours.
- Password reset tokens expire after 1 hour.
- Verification, reset, and invite tokens must be high-entropy, single-use or lifecycle-controlled where applicable, stored hashed, and never logged or audited raw.
- Passwords must be stored as hashes only; Argon2id is preferred, bcrypt is acceptable if implementation support is better.
- Audit logs must not include secrets, passwords, password hashes, raw tokens, cookies, full sensitive request bodies, raw email-provider payloads with secrets, or private credentials.
- Public API errors should avoid stack traces, secrets, and internal implementation detail.

## Configuration

No runtime configuration files are present or approved. Future configuration details are still unknown for:

- Backend app settings.
- PostgreSQL connection settings.
- Secret keys and session settings.
- Cloudflare Email Service settings.
- Scryfall sync/runtime settings.
- Redis production cache/session settings.
- Frontend environment values.

Do not create `.env*`, dependency files, package files, runtime config, or deployment config without explicit approval.

## Validation

No test, lint, typecheck, build, migration, or run command exists yet. No package manager configuration exists.

Current verified state:

- No backend implementation files exist.
- No frontend implementation files exist.
- No package files or lockfiles exist.
- No migrations exist.
- No runtime or deployment config exists.

## Deployment / Runtime Notes

The approved runtime direction is a Docker container running on a server. Exact production topology is not approved yet, including how frontend assets are served, how PostgreSQL is hosted, how Redis is deployed, and how Cloudflare Email Service configuration is supplied.

## Unknowns / TODOs

- Choose exact backend dependencies for auth, password hashing, sessions, email, scheduler/jobs, and database access.
- Reconcile the DBML schema with refined beta decisions before drafting the implementation plan.
- Decide Scryfall sync scheduling, retries, monitoring, and cache invalidation.
- Decide round-robin defaults for match cadence, times, byes, odd member counts, and playoff handoff.
- Decide detailed playoff behavior after the beta regular season.
- Define launch audit event taxonomy.
- Define production topology for backend, frontend serving, PostgreSQL, and Redis.
