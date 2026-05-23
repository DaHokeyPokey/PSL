# Software Documentation

## Overview

Progressive Sealed League (PSL) is a planned web application for running a Magic: The Gathering Progressive Sealed League. The product will support authenticated users, league creation and membership, card database search, personal card vaults, deck building, schedules, match outcomes, standings, leaderboards, league history, and system-wide audit logging.

Current repo state is planning plus approved no-code scaffold only. There is no runnable backend or frontend application yet.

## Architecture

The approved foundation architecture uses two application boundaries:

- `backend/` - FastAPI backend, PostgreSQL persistence, backend-owned Scryfall integration, and future background jobs.
- `frontend/` - React/Vite frontend with TypeScript where needed.

The planned durable database is PostgreSQL. Redis is planned for production cache/session infrastructure, including hot card search/autocomplete caching, server-side sessions, rate limiting, sync coordination, and job coordination. Redis is not required for beta and is not the durable source of truth.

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

- Users sign up or log in.
- Users land on a home page with next match, last deck, and card vault context.
- Users search leagues, request to join leagues, and create leagues.
- League Commissioners manage league settings, members, schedules, and match outcomes for their leagues.
- Users search the local PSL card database, backed by stored Scryfall data.
- Users add cards to their card vault.
- Users build and save decks from owned cards.
- League pages show schedule, leaderboard, history, and league details.
- Admins manage system-level operations, including audit review and card sync controls.

These flows are approved planning direction only; no routes, components, APIs, or services have been implemented.

## APIs and Contracts

Planned API boundaries from the approved architecture:

- `auth` - register, login, logout, current user, password change, optional password reset.
- `users` - profile/account settings and admin user management.
- `leagues` - league CRUD, league search, join requests, settings, and members.
- `cards` - card search and card detail from the local PostgreSQL database.
- `vault` - current user's card vault entries.
- `decks` - current user's decks and deck cards.
- `matches` - league schedules, match detail, and match outcomes.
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
- Passwords must be stored as hashes only; Argon2id is preferred, bcrypt is acceptable if implementation support is better.
- Audit logs must not include secrets, passwords, password hashes, raw tokens, cookies, full sensitive request bodies, or private credentials.
- Public API errors should avoid stack traces, secrets, and internal implementation detail.

## Configuration

No runtime configuration files are present or approved. Future configuration details are still unknown for:

- Backend app settings.
- PostgreSQL connection settings.
- Secret keys and session settings.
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

The approved runtime direction is a Docker container running on a server. Exact production topology is not approved yet, including how frontend assets are served, how PostgreSQL is hosted, and how Redis is deployed.

## Unknowns / TODOs

- Choose exact auth/session libraries and persistence implementation.
- Decide whether password reset is beta scope.
- Decide Scryfall sync scheduling, retries, monitoring, and cache invalidation.
- Decide first beta league scheduling rules.
- Define launch audit event taxonomy.
- Define production topology for backend, frontend serving, PostgreSQL, and Redis.
