# Software Documentation

## Overview

Progressive Sealed League (PSL) is a season-first web application for running Magic: The Gathering sealed-league seasons. The current repo includes implemented auth, card-data sync/search, season management, participant workflows, card-pool flows, profile foundation with invite notifications, saved-vault plus profile/season deck persistence, Commissioner Dashboard/Create Season/Upcoming Seasons workflows, Admin portal shells, and schedule/result/playoff foundations.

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

These routes query locally stored Scryfall-backed PostgreSQL data rather than calling Scryfall directly at request time. They continue to back the shared card-search flows used by `/vault` and season selected-set browsing even though there is no longer a standalone authenticated frontend `/cards` route.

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

The current `/profile/me` aggregate still returns a placeholder-safe `vault_summary.decks_created` value that does not yet derive from persisted profile deck rows.

### Profile deck routes

Implemented under `backend/app/modules/decks/`:

- `GET /api/v1/profile/me/decks`
- `POST /api/v1/profile/me/decks`
- `PUT /api/v1/profile/me/decks/reorder`
- `POST /api/v1/profile/me/decks/{deck_id}/copy`
- `GET /api/v1/profile/me/decks/{deck_id}`
- `PUT /api/v1/profile/me/decks/{deck_id}/cards`
- `DELETE /api/v1/profile/me/decks/{deck_id}`

These routes back the real profile-deck side of `/vault`. Deck saves are explicit all-or-nothing payloads keyed by exact card-printing identity, and ownership-warning data is derived from the last saved profile-vault state.

### Seasons, participation, and notifications

Implemented under `backend/app/modules/seasons/`:

- Season create/defaults/draft-list/detail/settings/draft-delete/publish/archive/cancel routes
- Commissioner focus and Dashboard routes
- Commissioner upcoming-season list route
- Participant list and participant removal routes
- Commissioner invite-candidate search, commissioner-sent invite/cancel routes, and invite accept/decline routes by email-link token or authenticated invite id
- Notification list/read/archive routes
- Selected-set browse route

### Season card-pool routes

Implemented under `backend/app/modules/vault/`:

- `PUT /api/v1/seasons/{season_id}/card-pool/entries`
- `GET /api/v1/seasons/{season_id}/card-pools/{owner_user_id}`

These routes now serve the implemented season-vault surface over selected-set data. They support member self-service plus permitted Commissioner/Admin owner targeting, and season-floor updates sync into the shared profile-vault model.

### Season deck routes

Implemented across `backend/app/modules/decks/` and `backend/app/modules/seasons/`:

- `POST /api/v1/seasons/{season_id}/decks`
- `PUT /api/v1/seasons/{season_id}/decks/reorder`
- `GET /api/v1/seasons/{season_id}/decks/{owner_user_id}`
- `GET /api/v1/seasons/{season_id}/decks/{owner_user_id}/{deck_id}`
- `PUT /api/v1/seasons/{season_id}/decks/{deck_id}/cards`
- `POST /api/v1/seasons/{season_id}/decks/{deck_id}/copy`
- `POST /api/v1/seasons/{season_id}/decks/{deck_id}/export`
- `DELETE /api/v1/seasons/{season_id}/decks/{deck_id}`

These routes back the season-scoped `Season Vault / Deck Builder` workspace. They enforce season-owned-card validation, season deck setting rules, explicit Member/Commissioner/Admin access boundaries, and one-way season-to-profile export.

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
- `/reset-password`
- `/signup`
- `/verification-required`
- `/verify-email`

`/signup` remains implemented, but the current login and landing flow does not promote it while account-creation UX is still under review.

### Protected routes

- `/home`
- `/history`
- `/profile`
- `/vault`
- `/season-invites`
- `/seasons/:seasonId`
- `/seasons/:seasonId/season-vault-deck-builder`
- `/seasons/:seasonId/details`
- `/seasons/:seasonId/matches/:matchId`

### Elevated routes

- `/commissioner`
- `/commissioner/create-season`
- `/commissioner/upcoming-seasons`
- `/commissioner/seasons/:seasonId`
- `/commissioner/seasons/:seasonId/:section`
- `/admin`
- `/admin/:section`

### Route behavior notes

- `/home` now renders the authenticated landing page with card entry points for `Profile`, `Season / Playoffs`, `Vault / Deck Builder`, `History`, and permission-gated Commissioner/Admin surfaces. The Profile card shows a red unread-notification badge when the current user has unread messages.
- `/reset-password` is an honest placeholder route until a later approved auth slice adds backend reset APIs and the final frontend flow.
- `/history` is an honest authenticated placeholder route for future archive/history work.
- The authenticated shell routes the PSL brand back to `/home` and uses the avatar menu for `Home`, `Profile`, `Season / Playoffs`, `Vault / Deck Builder`, and `History` navigation.
- There is no standalone `/cards` route anymore; live card search is surfaced through `/vault` and season selected-set browsing.
- `/profile` currently exposes editable avatar/title/username controls, current-season summary cards, league/playoff stat panels, a Notifications sidebar action for unread season invite messages, and placeholder `League Insights` / non-notification sidebar actions.
- `/seasons/:seasonId` currently renders the main season/playoff surface.
- `/seasons/:seasonId/playoff` redirects back to the main season route.
- `/seasons` redirects to `/home`.
- `/vault` now loads the current user's saved profile vault, persists explicit vault saves, loads real profile decks, and persists explicit profile-deck saves against the backend deck APIs.
- `/commissioner` renders the Commissioner sidebar with Dashboard, Create Season, Upcoming Seasons, and Completed Seasons actions. The Dashboard focuses the current season first, otherwise upcoming or recently completed seasons, shows current-season summary/member cards, supports editing future scheduled matches, and supports current-season cancel/delete after two confirmations.
- `/commissioner/create-season` loads backend-backed default season start dates, defaults playoff start to the day after regular season end until manually overridden, and blocks publish readiness when playoff start is not after regular season end.
- `/commissioner/upcoming-seasons` now lists all returned published scheduled seasons as start-date-ordered collapsed rows, shows read-only required fields and accepted-member counts, supports optional setting edits with confirmation, provides a collapsible Members section, and lets Commissioners search invite candidates by username/display name while displaying usernames only, send individual or selected invites, cancel pending invites, and cancel/delete an upcoming season from edit mode after two confirmation windows.
- `/commissioner/seasons/:seasonId` and `/commissioner/seasons/:seasonId/:section` still mount the Commissioner portal shell but currently fall back to Dashboard until dedicated season subsections are rebuilt.
- `/seasons/:seasonId/season-vault-deck-builder` now loads the season-scoped vault/deck workspace, supports explicit season-deck save/copy/delete/reorder flows, and exposes one-way season-to-profile export.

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
- In-app invite notifications use notification resource ids and current-user authorization; they do not expose raw invite tokens.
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

- Password reset API routes and the final frontend reset workflow are not implemented; `/reset-password` is placeholder-only.
- Admin Users, Health, and Audit remain limited or placeholder surfaces until safer read endpoints are added.
- Full invite-list endpoints and invite-list management UI outside `/commissioner/upcoming-seasons` remain future work.
- Completed Seasons remains a placeholder sidebar surface; `/commissioner/seasons/:seasonId` and `/commissioner/seasons/:seasonId/:section` currently fall back to Dashboard.
- Production scheduler startup wiring, multi-process sync coordination, deployment config, and hosted runtime topology are still future work.
- `/history`, non-notification profile sidebar actions, and the `League Insights` dashboard section remain placeholder-only surfaces.
- Profile and season deck persistence are implemented, but deck rename, submitted/active deck state, playoff deck locks, and `/profile/me` deck-count summary reconciliation remain future work.
