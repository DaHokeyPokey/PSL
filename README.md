# Progressive Sealed League

Progressive Sealed League (PSL) is a season-first Magic: The Gathering web app in active development. The current repo contains a FastAPI backend, a React/Vite frontend, PostgreSQL/Alembic schema history, and workflow artifacts for the remaining v2 roadmap.

## Current Status

- Auth, cookie-session, and email-verification foundations are implemented.
- Scryfall-backed set/card sync, shared card-search APIs, and authenticated card search inside vault and season flows are implemented.
- Season lifecycle, invite-only participants, commissioner-sent invites, notifications, and selected-set browsing are implemented.
- Commissioner Create Season and Upcoming Seasons workflows are implemented, with Admin portal shells in place.
- Schedule, result submission, standings, and playoff backend/frontend foundations are implemented.
- Profile, saved-vault, and deck foundations are implemented, including `/api/v1/profile/me`, `/api/v1/profile/me/vault`, current-user profile deck APIs, season deck APIs, title selection, avatar upload/remove, season-vault sync rules, explicit `/vault` load/save behavior, and the season-scoped deck workspace route.
- The authenticated shell now uses `/home` as the landing page, includes an honest `/history` placeholder route, and keeps `Home`, `Profile`, `Season / Playoffs`, `Vault / Deck Builder`, and `History` navigation in the avatar-menu flow.
- Database migrations currently run through `20260625_0021`.
- Safe Admin user-list/search, Admin health/audit data feeds, full invite-list endpoints, profile dashboard deck-count summary reconciliation, scheduler startup wiring, and production deployment/runtime configuration are not complete yet.

## Project Layout

- `backend/` - FastAPI backend, SQLAlchemy models, Alembic migrations, CLI commands, and tests.
- `frontend/` - React/Vite frontend, typed API clients, feature routes, and tests.
- `docs/software/README.md` - software architecture, runtime surface, routes, commands, and known gaps.
- `docs/database/README.md` - implemented schema, migrations, and database notes.
- `.lazytrails/` - workflow state, plans, sessions, schema, and design artifacts used by the local LazyTrails workflow.

## Verified Stack

- Backend: Python 3.14, FastAPI, SQLAlchemy async, Alembic, asyncpg, httpx, APScheduler, `uv`.
- Frontend: React 19, React Router 7, Vite 6, TypeScript 5, Bulma, Vitest.
- Database: PostgreSQL, with `.lazytrails/schema/psl.dbml` retained as a planning artifact for not-yet-migrated areas.

## Current App Surface

- Public/auth routes: `/login`, `/reset-password`, `/signup`, `/verification-required`, `/verify-email`
- `/signup` remains implemented, but the current login and landing flow does not promote it while account-creation UX is still under review.
- Protected routes: `/home`, `/history`, `/profile`, `/vault`, `/season-invites`, `/seasons/:seasonId`, `/seasons/:seasonId/details`, `/seasons/:seasonId/season-vault-deck-builder`, `/seasons/:seasonId/matches/:matchId`
- Shared card search now lives inside `/vault` and season selected-set browsing; the standalone `/cards` page was removed.
- Elevated routes: `/commissioner/...`, `/admin/...`
- Compatibility redirects: `/seasons` redirects to `/home`, and `/seasons/:seasonId/playoff` redirects to the main season route

## Documentation

- Software documentation: `docs/software/README.md`
- Database documentation: `docs/database/README.md`
- Backend repo notes: `backend/README.md`
- Frontend repo notes: `frontend/README.md`

## Known Gaps

- The final password reset workflow is not implemented yet; `/reset-password` is still a placeholder route.
- Profile-vault persistence, profile-deck persistence, and season-deck persistence are implemented, but the `/api/v1/profile/me` deck-count summary still does not reflect persisted deck rows.
- `/history`, profile sidebar actions, and deeper `League Insights` and archive workflows remain placeholder-only surfaces.
- Commissioner Dashboard, Current Season, and Completed Seasons content remain placeholder sidebar surfaces.
- Admin Users, Health, and Audit remain limited or placeholder surfaces until safer backend read endpoints are added.
- Production topology, background scheduler wiring, external worker coordination, and deployment config remain future work.
