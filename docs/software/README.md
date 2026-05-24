# Software Documentation

## Overview

Progressive Sealed League (PSL) is a planned web application for running a Magic: The Gathering Progressive Sealed League. The beta product will support authenticated and email-verified users, league creation and membership, limited public league search, commissioner-sent invites, Scryfall-backed set/card search, league-scoped card pools, deck building, schedules, match result submissions, disputes, standings, leaderboards, league history, notifications, and system-wide audit logging.

Current repo state is planning plus completed backend tasks 001 through 003. `.codex-agent/implementation-plan.md` is approved, `.codex-agent/execution-plan.md` exists, and planned story/task sessions have been drafted. There is not yet a complete runnable application.

## Architecture

The approved foundation architecture uses two application boundaries:

- `backend/` - FastAPI backend, PostgreSQL persistence, backend-owned Scryfall integration, and future background jobs.
- `frontend/` - React/Vite frontend with TypeScript where needed, Bulma for beta styling, and lucide-react icons.

The planned durable database is PostgreSQL. Redis is planned for production cache/session infrastructure, including hot card search/autocomplete caching, server-side sessions, rate limiting, sync coordination, and job coordination. Redis is not required for beta and is not the durable source of truth.

Cloudflare Email Service REST API is the planned beta outbound email provider for verification, password reset, and league invite email. Local/development email may use logged-email fallback. No email implementation or configuration exists yet.

Backend task 001 created `backend/pyproject.toml` for Python 3.14 with FastAPI, Uvicorn, SQLAlchemy 2.x, Alembic, asyncpg, pydantic-settings, argon2-cffi, httpx, APScheduler, pytest, ruff, and mypy. It also adds an explicit `httpcore>=1.0.8,<2.0` constraint for Python 3.14 readiness. Backend task 002 generated `backend/uv.lock` after approval. Frontend planning baseline remains React, React DOM, Vite, TypeScript, @vitejs/plugin-react, React Router, Vitest, Testing Library, user-event, jsdom, Bulma, and lucide-react. No frontend package files exist yet.

Backend task 003 added internal service foundations for approved auth/security behavior: password policy and Argon2id hashing, high-entropy hash-only account action tokens, high-entropy hash-only sessions, local account email previews, audit metadata redaction, and audit write helpers. These are internal backend services only; public auth routes are still pending task 004.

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

Backend task 001 added concrete backend skeleton files in `backend/app/`, an Alembic environment under `backend/app/db/migrations/`, and `backend/tests/test_app.py`. Backend task 002 added auth/audit SQLAlchemy models, Alembic revision `20260523_0001_auth_audit_schema.py`, and `backend/tests/test_auth_schema.py`. Backend task 003 added internal auth/audit service files and `backend/tests/test_auth_services.py`. The frontend boundary still contains only README and AGENTS instruction files.

## Key Flows

Planned user flows:

- Users self-register, verify email, and log in with email-or-username plus password.
- Users can request password reset links.
- Users land on a home page with league invite notifications, upcoming match context, result reminders, and league shortcuts.
- Users create leagues and search limited public league information.
- League Commissioners search existing users and send league invites by in-app notification and email.
- Invited users accept or decline league invites. Acceptance adds the user only if league capacity remains.
- League Commissioners manage league settings, members, selected set, `season_start_date`, `week_start_day`, `season_end_date`, playoff settings, schedules, disputes, and match outcomes for their leagues.
- Users search the local PSL set/card database, backed by stored Scryfall data.
- League members manually enter card quantities into a league-scoped card pool for that league's selected set.
- Users build and save up to 5 decks per league from the league-scoped card pool.
- League pages show selected set, member-visible card pools, member-visible decks, schedule, leaderboard, disputes, history, and league details.
- Players save result drafts, submit results for review, and matching submissions auto-apply to standings.
- Mismatched result submissions create commissioner disputes.
- Commissioners finalize regular-season standings before playoff bracket generation. Finalization locks standings-affecting regular-season changes unless Admin override is used.
- Playoffs use best-of-3 single elimination, bracket-friendly slot counts, seeding from finalized standings, commissioner draft bracket review/edit, and Admin override after finalization.
- League member profiles show all-time league regular-season W-L with playoff W-L in parentheses. User profiles show overall regular-season W-L across leagues with playoff W-L in parentheses.
- Admins manage system-level operations, including audit review and card sync controls.

These flows are approved planning direction only; no business routes, components, or public APIs have been implemented. Auth/audit persistence and internal auth/audit services exist, and the only concrete backend route is the task-001 `/healthz` skeleton endpoint.

## Implementation Plan

`.codex-agent/implementation-plan.md` is approved. `.codex-agent/execution-plan.md` maps the beta implementation into 9 planned story sessions and 43 planned task sessions. The first vertical slice is auth foundation plus app shell:

- Backend: project setup, FastAPI skeleton, settings, structured errors, DB/Alembic foundation, users, sessions, account action tokens, local logged-email fallback, auth audit events, registration, verification, login/logout, `/auth/me`, and disabled/unverified enforcement.
- Frontend: Vite/React/TypeScript setup, Bulma/app CSS, React Router, typed API client, app shell loading `/auth/me`, route guards, login, signup, verification-required screen, logout, protected `/home`, and minimal authenticated home page.

Tasks 001, 002, and 003 are complete. The next recommended task session is `.codex-agent/sessions/story-001-auth-foundation-app-shell/tasks/task-004-auth-api-session-enforcement/session.md`. Additional implementation must not start until that specific task session is approved.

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
- `playoffs` - playoff bracket generation, review, finalization, advancement, and Admin override behavior.
- `history` - safe league history views.
- `audit` - Admin-only system audit access.

No concrete business API routes, request/response schemas, or backend handlers exist yet. The task-001 backend skeleton exposes `/healthz` for health checks.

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
- Verification tokens expire after 1 hour.
- Password reset tokens expire after 15 minutes.
- Verification, reset, and invite tokens must be high-entropy, single-use or lifecycle-controlled where applicable, stored hashed, and never logged or audited raw.
- Passwords must be 12-128 characters, allow passphrases without arbitrary symbol/number rules, reject blank/all-whitespace values, and be stored only as Argon2id hashes.
- Login errors must remain generic, and basic throttling/rate limiting should be used where practical.
- Backend validation should reject common/context/pattern passwords.
- Audit logs must not include secrets, passwords, password hashes, raw tokens, cookies, full sensitive request bodies, raw email-provider payloads with secrets, or private credentials.
- Security-sensitive audit write failure fails the user action closed.
- Public API errors should avoid stack traces, secrets, and internal implementation detail.

Task 003 implements the internal backend service layer for several of these decisions: password validation/hashing, hash-only account action tokens, hash-only session records, local email previews, recursive audit metadata redaction, and audit write helpers. Route-level generic errors, cookies, `/auth/me`, and session enforcement remain pending task 004.

## Configuration

A local-only `backend/.env` may exist for development database access and must not be committed or documented with real values. The backend settings layer reads environment variables with the `PSL_` prefix. Future production configuration details are still unknown for:

- Backend app settings.
- PostgreSQL connection settings.
- Secret keys and session settings.
- Cloudflare Email Service settings.
- Scryfall sync/runtime settings.
- Redis production cache/session settings.
- Frontend environment values.

Do not create or change `.env*`, dependency files, package files, runtime config, or deployment config without explicit approval.

Local development direction is a local PostgreSQL Docker container, `npm` for frontend tooling, and Python 3.14 in a `.venv` managed by `uv` for backend tooling. Local `.env` files may hold credentials and database URLs, but real values must remain local.

## Validation

Backend task 001 introduced local backend command documentation for `uv sync --group dev`, `uv run uvicorn app.main:app --reload`, `uv run pytest`, `uv run ruff check .`, and `uv run mypy app tests`. During task 002, dependency sync and local database migration commands were run after explicit approval. During task 003, focused pytest passed for `tests/test_auth_services.py`, `tests/test_auth_schema.py`, and `tests/test_app.py` with 18 tests. Broad lint, typecheck, build, Docker checks, and production-credential checks were not run.

Current verified state:

- Backend task-001 skeleton files exist.
- Backend task-002 auth/audit model and migration files exist.
- Backend task-003 internal auth/audit service files exist.
- No frontend implementation files exist.
- `backend/pyproject.toml` and `backend/uv.lock` exist; no frontend package files exist.
- Alembic environment files and revision `20260523_0001` exist; the local development database has been migrated through that revision.
- A local-only `backend/.env` may exist; no production runtime or deployment config exists.

Planned validation baseline:

- Backend: pytest, ruff, and mypy.
- Frontend: Vitest, Testing Library, user-event, and jsdom.
- E2E browser automation is deferred until enough app surface exists.

## Deployment / Runtime Notes

The approved runtime direction is a Docker container running on a server, but Docker for app hosting is deferred until hosted beta/production readiness. Exact production topology is not approved yet, including how frontend assets are served, how PostgreSQL is hosted, how Redis is deployed, and how Cloudflare Email Service configuration is supplied.

## Unknowns / TODOs

- Approve task 004 before additional implementation begins.
- Add concrete setup, run, test, lint, typecheck, build, migration, and API documentation only after approved tasks create those commands or contracts.
- Define production topology for backend, frontend serving, PostgreSQL, Redis, and Cloudflare Email Service configuration.
