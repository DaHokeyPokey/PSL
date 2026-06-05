# Software Documentation

## Overview

Progressive Sealed League (PSL) is a season-first web application for running Magic: The Gathering sealed-league seasons. The current repo includes implemented auth, card-data sync/search, season management, participant workflows, card-pool flows, profile foundation, Commissioner/Admin portal shells, and schedule/result/playoff foundations.

This document describes verified repo reality only. It does not treat in-progress workflow tasks as complete.

## Architecture

PSL currently has two application boundaries:

- `backend/` - FastAPI application, SQLAlchemy models, Alembic migrations, local operator CLI commands, and backend tests.
- `frontend/` - React/Vite application with typed API clients, protected routing, feature pages, and frontend tests.

Supporting runtime pieces:

- PostgreSQL is the durable application database.
- Scryfall is the external card-data source.
- Redis is still planned for future production cache/session/job coordination, but it is not the current source of truth.
- A daily Scryfall job helper exists in code, but scheduler startup wiring and distributed coordination are not complete.
- Local email preview support exists for verification and invite flows. A production Cloudflare Email Service integration is still future work.

## Implemented Backend Surface

### Auth and session

Implemented under `backend/app/modules/auth/`:

- `POST /api/v1/auth/register`
- `POST /api/v1/auth/verify-email`
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/logout`
- `GET /api/v1/auth/me`

The backend uses server-side cookie sessions, requires verified accounts for the authenticated app surface, and keeps authorization backend-authoritative.

### Admin

Implemented under `backend/app/modules/admin/`:

- RBAC catalog and assignment APIs under `/api/v1/admin/rbac/...`
- Scryfall sync status/control APIs under `/api/v1/admin/scryfall-sync`

Local operator commands also exist for Admin bootstrap and deterministic local seed users.

### Cards

Implemented under `backend/app/modules/cards/`:

- `GET /api/v1/cards/search`
- `GET /api/v1/cards/sets/search`

These routes query locally stored Scryfall-backed PostgreSQL data rather than calling Scryfall directly at request time.

### Profile

Implemented under `backend/app/modules/profile/`:

- `GET /api/v1/profile/me`
- `GET /api/v1/profile/me/vault`
- `PUT /api/v1/profile/me/vault`
- `PATCH /api/v1/profile/me`
- `PUT /api/v1/profile/me/avatar`
- `DELETE /api/v1/profile/me/avatar`
- `GET /api/v1/profile/me/avatar`

The profile module now serves the current-user profile aggregate plus dedicated profile-vault load/save flows. `/profile/me` includes safe vault summary fields, while `/profile/me/vault` is the real saved-vault persistence surface used by `/vault`.

### Seasons, participation, and notifications

Implemented under `backend/app/modules/seasons/`:

- Season create/search/detail/settings/publish/archive routes
- Commissioner focus route
- Participant list and participant removal routes
- Invite accept/decline and join-request mutation routes
- Notification list/read/archive routes
- Selected-set browse route

### Season card-pool routes

Implemented under `backend/app/modules/vault/`:

- `PUT /api/v1/seasons/{season_id}/card-pool/entries`
- `GET /api/v1/seasons/{season_id}/card-pools/{owner_user_id}`

These routes now serve the implemented season-vault surface over selected-set data. They support member self-service plus permitted Commissioner/Admin owner targeting, and season-floor updates sync into the shared profile-vault model.

### Schedule, results, standings, and playoffs

Implemented under `backend/app/modules/seasons/`:

- Schedule draft/publish/read/edit routes under `/api/v1/seasons/{season_id}/schedule...`
- Match result submission/read/resolve/reset/forfeit/cancel routes under `/api/v1/seasons/{season_id}/matches/{match_id}/...`
- `GET /api/v1/seasons/{season_id}/standings`
- Playoff read/generate/seed-adjust/publish/finalize/reopen routes under `/api/v1/seasons/{season_id}/playoffs...`

The backend also exposes `GET /healthz` from `app.main`.

## Implemented Frontend Surface

The route tree is defined in `frontend/src/routes/AppRoutes.tsx`.

### Public and auth routes

- `/login`
- `/signup`
- `/verification-required`
- `/verify-email`

### Protected routes

- `/home`
- `/profile`
- `/cards`
- `/vault`
- `/season-invites`
- `/seasons/:seasonId`
- `/seasons/:seasonId/details`
- `/seasons/:seasonId/matches/:matchId`

### Elevated routes

- `/commissioner`
- `/commissioner/seasons/:seasonId`
- `/commissioner/seasons/:seasonId/:section`
- `/admin`
- `/admin/:section`

### Route behavior notes

- `/home` is retained as a compatibility entry point into the authenticated app.
- `/seasons/:seasonId` currently renders the main season/playoff surface.
- `/seasons/:seasonId/playoff` redirects back to the main season route.
- `/seasons` redirects to `/home`.
- `/vault` now loads the current user's saved profile vault, persists explicit vault saves, and keeps deck persistence local/deferred to Story V2-007.

## Security and Permission Model

Verified repo behavior:

- Backend authorization is authoritative. Frontend permission checks are UX only.
- Authenticated app routes depend on cookie-backed session state loaded from `/api/v1/auth/me`.
- Verified-user checks gate the main product surface.
- Global Admin access is modeled through RBAC roles and permissions.
- Commissioner access is season-scoped.
- RBAC APIs and Scryfall sync APIs are Admin-gated.
- Schedule, results, standings, and playoff routes use explicit permission checks such as `schedule.*`, `results.*`, `standings.*`, and `playoffs.*`.
- Verification and invite token values are not meant to be logged raw.
- Local email preview and request-handling code includes hardening for token redaction, same-origin API usage, bounded request IDs, and local-process throttling.

## Configuration

Verified configuration surface:

- Backend settings use the `PSL_` prefix.
- `VITE_API_BASE_URL` is optional and must be a same-origin path.
- A local-only `backend/.env` may exist for development, but production config is not committed here.

Do not treat local `.env` values, credentials, or external-service settings as documented public configuration.

## Commands

Backend dependencies are defined in `backend/pyproject.toml`. Frontend dependencies and scripts are defined in `frontend/package.json`.

Common current commands:

- Backend dev server: `uv run uvicorn app.main:app --reload`
- Backend tests: `uv run pytest`
- Backend lint: `uv run ruff check .`
- Backend typecheck: `uv run mypy app tests`
- Frontend dev server: `npm.cmd run dev`
- Frontend tests: `npm.cmd test`
- Frontend typecheck: `npm.cmd run typecheck`
- Frontend build: `npm.cmd run build`

The frontend dev script already binds Vite to `127.0.0.1`.

## Validation Posture

The repo contains focused test coverage for:

- auth
- Admin RBAC and Scryfall sync
- card search and sync
- seasons, participants, and notifications
- card-pool flows
- schedule APIs and services
- results APIs and services
- playoff APIs and services
- profile APIs, services, and schema

Static checks are configured through Ruff, mypy, TypeScript, and Vitest.

## Known Gaps

Verified missing or incomplete areas:

- Password reset API routes and frontend UI are not implemented.
- Admin Users, Health, and Audit remain limited or placeholder surfaces until safer read endpoints are added.
- Backend user search and some Admin/Commissioner read surfaces are still incomplete.
- Production scheduler startup wiring, multi-process sync coordination, deployment config, and hosted runtime topology are still future work.
- Deck persistence remains narrower than the final planned deck workflow, even though the frontend vault/deck-builder surface exists.
