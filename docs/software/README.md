# Software Documentation

## Overview

Progressive Sealed League (PSL) is a planned web application for running a Magic: The Gathering Progressive Sealed League. The beta product will support authenticated and email-verified users, season participation, commissioner-sent invites, join requests, Scryfall-backed set/card search, season-scoped card pools, deck building, schedules, match result submissions, disputes, standings, leaderboards, season history/snapshots, notifications, and system-wide audit logging.

Current repo state is planning plus completed Story 001 auth foundation/app shell work, Story 002 Scryfall sync/Admin card search work, historical Story 003/004 competitive flow work, Story 003A repo-audit remediation, Story 004A practical review/remediation work through task 009, the later live profile/nav and `/cards` review, Story V2-001 RBAC roles/permissions work, Story V2-002 local seed users work, Story V2-003 season-only cleanup, Story V2-004 season structure and portal foundations, and Story V2-005 scheduling tasks 001-003. Story 004A made the active product model season-first, added backend/frontend season foundations, improved card search UX, added snapshot/history foundations, excluded `duel_deck` from future Scryfall syncs, and verified non-auth API route exposure. Story V2-001 added DB-backed RBAC roles and permissions, Admin RBAC APIs, auth response roles/permissions, backend permission helpers, and frontend permission gates. Story V2-002 added a local-only backend seed command for deterministic demo users and RBAC role assignments. Story V2-003 removed active league frontend/backend code paths and compatibility aliases, then added migration `20260530_0008` to clear stale league-shaped runtime schema names. Story V2-004 added one-current-season lifecycle/settings foundations, Commissioner/Admin portal shells, participant workflows, and member placeholders. Story V2-005 task 002 added schedule persistence and validation services; task 003 exposed backend schedule APIs for draft generation/manual edits, strict publish, member-visible published schedule reads, agreed match times, notifications, and audit. `.codex-agent/implementation-plan.md` and `.codex-agent/execution-plan.md` are historical through Story 004A; `.codex-agent/implementation-plan-v2.md` and `.codex-agent/execution-plan-v2.md` are the active remaining-roadmap plans. There is not yet a complete product application.

## Architecture

The approved foundation architecture uses two application boundaries:

- `backend/` - FastAPI backend, PostgreSQL persistence, backend-owned Scryfall integration, and future background jobs.
- `frontend/` - React/Vite frontend with TypeScript where needed, Bulma for beta styling, and lucide-react icons.

The planned durable database is PostgreSQL. Redis is planned for production cache/session infrastructure, including hot card search/autocomplete caching, server-side sessions, rate limiting, sync coordination, and job coordination. Redis is not required for beta and is not the durable source of truth.

Cloudflare Email Service REST API is the planned beta outbound email provider for verification, password reset, and season invite email. A local logged-email preview sender exists for account action and season invite emails, redacts `token=` query values before logging, and is guarded to local/development/test environments; no Cloudflare provider implementation or configuration exists yet.

Backend task 001 created `backend/pyproject.toml` for Python 3.14 with FastAPI, Uvicorn, SQLAlchemy 2.x, Alembic, asyncpg, pydantic-settings, argon2-cffi, httpx, APScheduler, pytest, ruff, and mypy. It also adds an explicit `httpcore>=1.0.8,<2.0` constraint for Python 3.14 readiness. Backend task 002 generated `backend/uv.lock` after approval. Frontend task 006 created `frontend/package.json`, `frontend/package-lock.json`, Vite/TypeScript/Vitest config, and the approved frontend dependency baseline: React, React DOM, Vite, TypeScript, @vitejs/plugin-react, React Router, Vitest, Testing Library, user-event, jsdom, Bulma, and lucide-react.

Backend task 003 added internal service foundations for approved auth/security behavior: password policy and Argon2id hashing, high-entropy hash-only account action tokens, high-entropy hash-only sessions, local account email previews, audit metadata redaction, and audit write helpers. Backend task 004 exposed the first auth API surface for registration, email verification, login, logout, `/auth/me`, HttpOnly cookie session handling, and current-session enforcement. Backend task 005 added a backend-local Admin bootstrap command; Story V2-001 updated it to sync the RBAC catalog before granting the protected `admin` role; Story V2-002 added a local-only seed users command that prompts for a throwaway password instead of storing seed credentials. Story 002 added Scryfall persistence, the Scryfall HTTP client, allowed record filtering, mapping/upsert sync service, safe sync-run status/count/error handling, in-process sync coordination, daily sync job helper, authenticated card/set search APIs, Admin-only sync status/control APIs, and protected frontend card/Admin routes. Stories 003 and 004 are historical implementation context. Story 003A hardened token logging, API base handling, auth/request behavior, and quality gates. Story 004A task 005 replaced the active backend competitive contracts with season models, services, routes, participants, invites, join requests, notifications, selected-set browse, and season card pools. Story 004A task 006 replaced the active frontend competitive routes with season routes and `/profile`. Story 004A task 007 made card search image-first with filters and a detail modal. Story 004A task 008 added season history/snapshot models, migration, and internal snapshot capture services. Story 004A task 009 excluded Scryfall `duel_deck`, added route-exposure coverage, and reconciled docs/session routing. Story V2-003 removed dead league source/API/page paths and stale runtime schema names while preserving historical migration context. Story V2-005 task 002 added schedule persistence for schedule versions, participant snapshots, rounds, matches, byes, agreed-time fields, and result-activity edit guards with migration `20260531_0010`. Story V2-005 task 003 added backend schedule API routes/schemas/services for draft generation, manual replacement, shuffle, validation, publish, published reads, published match edits, agreed-time updates, notifications, and audit. The live walkthrough UI pass then updated frontend theme, landing-login behavior, authenticated navigation, avatar menu notifications, frontend-only profile header/sidebar placeholders, light/dark menu behavior, and navbar focus styling without backend schema changes.

Approved backend module boundaries:

- `auth`
- `users`
- `seasons`
- `cards`
- `vault`
- `decks`
- `matches`
- `standings`
- `audit`

The `vault` scaffold name is retained from the original foundation scaffold, but the refined beta product scope no longer includes a profile-wide user card vault. Beta inventory is season-scoped card pools.

Approved frontend feature boundaries:

- `auth`
- `profile`
- `home`
- `seasons`
- `cards`
- `vault`
- `decks`
- `matches`
- `standings`
- `audit`
- `admin`

The frontend `vault` feature folder now hosts season card-pool UI pieces; it is not a profile-wide vault.

## Current Scaffold

Backend scaffold:

- `backend/app/api/`
- `backend/app/cli/`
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

Backend task 001 added concrete backend skeleton files in `backend/app/`, an Alembic environment under `backend/app/db/migrations/`, and `backend/tests/test_app.py`. Backend task 002 added auth/audit SQLAlchemy models, Alembic revision `20260523_0001_auth_audit_schema.py`, and `backend/tests/test_auth_schema.py`. Backend task 003 added internal auth/audit service files and `backend/tests/test_auth_services.py`. Backend task 004 added `backend/app/modules/auth/routes.py`, `backend/app/modules/auth/schemas.py`, `backend/app/modules/auth/dependencies.py`, auth service extensions, API router wiring, and `backend/tests/test_auth_api.py`. Backend task 005 added `backend/app/cli/admin.py`, `backend/app/cli/__init__.py`, Admin bootstrap service behavior, and `backend/tests/test_admin_bootstrap.py`; Story V2-002 extended the same CLI file with local seed user behavior and added `backend/tests/test_local_seed_users.py`. Frontend task 006 added `frontend/package.json`, `frontend/package-lock.json`, Vite/TypeScript config, `frontend/src/main.tsx`, app-shell files under `frontend/src/app/`, typed API files under `frontend/src/api/`, route placeholders under `frontend/src/routes/`, feature placeholders under `frontend/src/features/`, app styling under `frontend/src/styles/`, auth types under `frontend/src/types/`, and focused tests under `frontend/tests/`. Frontend task 007 replaced auth placeholders with `LoginPage.tsx`, `SignupPage.tsx`, and `VerificationRequiredPage.tsx`; added `RouteGuards.tsx`; updated app shell/session handling, routes, auth API methods, home behavior, styles, and auth tests. Story 002 task 001 added `backend/app/modules/cards/models.py`, wired cards into `backend/app/db/base.py`, added Alembic revision `backend/app/db/migrations/versions/20260524_0002_scryfall_card_schema.py`, and added `backend/tests/test_card_schema.py`. Story 002 task 002 added `backend/app/integrations/scryfall/client.py`, `backend/app/modules/cards/scryfall_sync.py`, `backend/app/jobs/scryfall_sync.py`, and `backend/tests/test_scryfall_sync.py`. Story 002 task 003 added `backend/app/modules/cards/routes.py`, `backend/app/modules/cards/schemas.py`, `backend/app/modules/cards/services.py`, cards router wiring, and `backend/tests/test_card_search_api.py`. Story 002 task 004 added `backend/app/modules/admin/`, Admin router wiring, Admin auth dependency support, `backend/tests/test_admin_scryfall_sync_api.py`, `frontend/src/api/admin.ts`, `frontend/src/api/cards.ts`, `frontend/src/features/admin/AdminSyncPage.tsx`, `frontend/src/features/cards/CardSearchPage.tsx`, app-shell/route/style updates, and frontend Admin/card tests. Story V2-001 added `backend/app/modules/auth/rbac.py`, RBAC models in `backend/app/modules/auth/models.py`, RBAC dependency/service/schema updates, Alembic revision `backend/app/db/migrations/versions/20260530_0007_rbac_roles_permissions.py`, Admin RBAC API route/service/schema updates, `backend/tests/test_rbac_services.py`, `backend/tests/test_admin_rbac_api.py`, `frontend/src/auth/permissions.ts`, frontend auth/session permission normalization, permission-based app-shell/route/Admin sync gates, and focused RBAC tests. Story 003 historically added the earlier league backend/frontend source and focused tests; V2-003 later removed dead active league source and stale validation commands after Story 004A season-first replacement. Story 003A task 001 updated `backend/app/modules/auth/email.py`, `backend/app/modules/auth/dependencies.py`, `backend/tests/test_auth_services.py`, `backend/tests/test_auth_api.py`, `frontend/src/features/auth/VerificationRequiredPage.tsx`, and `frontend/tests/app/auth-routes.test.tsx`. Story 003A task 002 updated `frontend/src/api/client.ts`, `frontend/vite.config.ts`, and frontend API/route tests to enforce the `/api/v1` base contract. Story 003A task 003 updated backend auth, audit, error, security, schema, password, and focused test files for auth/request hardening.

Story 003A task 004 updated backend historical competitive typing/lint targets, auth test helpers, `.gitignore`, `.codex-agent/security.md`, and CI template docs. Story 003A task 005 updated repo-audit remediation status, docs, workflow state, sessions, and the Story 003A PR summary. Story 004 task 001 updated card model finish support, card-pool router wiring, database metadata imports, and added `backend/app/modules/vault/`, migration `backend/app/db/migrations/versions/20260525_0004_card_pool_schema.py`, `backend/tests/test_card_pool_schema.py`, and `backend/tests/test_card_pool_api.py`. Story 004 task 002 and task 003 updated the earlier selected-set browse and card-pool UI/API surfaces on previous detail pages; those surfaces are historical after Story 004A and V2-003 cleanup. Story 004 task 004 updated docs, AGENTS guidance, sessions, workflow state, and the Story 004 PR summary.

## Key Flows

Planned user flows:

- The original self-registration and email verification implementation still exists, but the user-facing account creation workflow is under review. The current landing page exposes login only and no longer links to `/signup`.
- Users log in with email-or-username plus password.
- Users can request password reset links.
- Users land on `/profile`; the current profile body has frontend-only placeholders for username, square profile image, current/overall W-L, and Dashboard/Vault/Decks/Season History sidebar sections until backend-owned profile/dashboard/sidebar data exists.
- Unread notifications are accessed from the authenticated avatar menu with a badge and grouped season, Commissioner, and Admin sections where the current backend notification data allows.
- Verified users search seasons, request to join seasons, and accept/decline season invites.
- Season Commissioners send season invites by in-app notification and email and approve/decline join requests.
- Invited users accept or decline season invites. Acceptance adds the user only if season capacity remains.
- Season Commissioners manage season settings, participants, selected set, `season_start_date`, `week_start_day`, business timezone, `season_end_date`, playoff settings, schedules, disputes, and match outcomes for their seasons.
- Users search the local PSL set/card database, backed by stored Scryfall data.
- Season participants manually enter card quantities into a season-scoped card pool for that season's selected set.
- Users build and save up to 5 decks per season from the season-scoped card pool.
- Season pages show selected set, participant-visible card pools, member-visible decks, schedule, leaderboard, disputes, history, and season details.
- Players save result drafts, submit results for review, and matching submissions auto-apply to standings.
- Mismatched result submissions create commissioner disputes.
- Commissioners finalize regular-season standings before playoff bracket generation. Finalization locks standings-affecting regular-season changes unless Admin override is used.
- Playoffs use best-of-3 single elimination, bracket-friendly slot counts, seeding from finalized standings, commissioner draft bracket review/edit, and Admin override after finalization.
- Season participant profiles show regular-season W-L with playoff W-L in parentheses. User profiles show overall regular-season W-L across seasons with playoff W-L in parentheses.
- Admins manage system-level operations, including role/permission management APIs, audit review, and card sync controls.

Most deck, match, standings, playoff, and audit-review product flows are approved planning direction only. Auth/audit persistence, internal auth/audit services, auth API routes, the local Admin bootstrap command, DB-backed RBAC roles/permissions, Admin RBAC APIs, Scryfall persistence models, Scryfall sync service/job helper, authenticated card/set search APIs, Admin sync APIs, active season/participant/invite/join-request/notification APIs, backend season card-pool APIs, selected-set browse API, the frontend app shell, frontend auth page/route-guard behavior, protected `/cards`, protected `/admin/scryfall-sync`, protected season routes, selected-set browser UI, card-pool quantity/view UI, and avatar-menu notification surfaces now exist. Concrete backend routes are the task-001 `/healthz` endpoint, auth endpoints under `/api/v1/auth`, Story 002 card/set search endpoints under `/api/v1/cards`, Story 002 Admin sync endpoints under `/api/v1/admin`, Story V2-001 Admin RBAC endpoints under `/api/v1/admin/rbac`, Story 004A season endpoints under `/api/v1/seasons`, card-pool endpoints under `/api/v1/seasons/{season_id}/card-pool...`, and selected-set browse under `/api/v1/seasons/{season_id}/selected-set/cards`. Concrete frontend behavior includes loading `/api/v1/auth/me` through the shared API client, preserving assigned `roles` and effective `permissions`, rendering safe session states, centered login-only landing, inert unauthenticated PSL brand behavior, authenticated PSL brand navigation to `/profile`, an existing unlinked signup route pending account-creation workflow redesign, verification-required and `/verify-email` handling with query-token scrubbing, logout through the avatar menu, unauthenticated and unverified redirects, disabled-account messaging, `/home` redirecting to `/profile`, protected global card search, protected Admin sync status/control with `scryfall_sync.read`/`scryfall_sync.write` gates, protected season search/detail/settings/participant/invite/join-request flows, selected-set browsing and card-pool controls on season detail pages, protected invite accept/decline, avatar-menu notification read/archive and join-request approval actions, Admin notification grouping by Admin-facing read permissions, a light/dark mode toggle in the avatar menu, and frontend-only profile header/sidebar placeholders ready for future backend-backed dashboard work.

## Implementation Plan

`.codex-agent/implementation-plan.md` and `.codex-agent/execution-plan.md` remain historical approved planning through Story 004A. `.codex-agent/implementation-plan-v2.md` and `.codex-agent/execution-plan-v2.md` define the active remaining-roadmap replacement for old Story 005-009. The first vertical slice was auth foundation plus app shell:

- Backend: project setup, FastAPI skeleton, settings, structured errors, DB/Alembic foundation, users, sessions, account action tokens, local logged-email fallback, auth audit events, registration, verification, login/logout, `/auth/me`, and disabled/unverified enforcement.
- Frontend: Vite/React/TypeScript setup, Bulma/app CSS, React Router, typed API client, app shell loading the `/api/v1/auth/me` current-user contract, route guards, login, signup, verification-required screen, logout, protected `/home`, and minimal authenticated home page.

Story 001 tasks 001 through 008 are complete. Story 002 tasks 001 through 005 are complete. Story 003 tasks 001 through 005 are complete as historical context. Story 003A tasks 001 through 005 are complete. Story 004 tasks 001-004 are complete as historical context. Story 004A tasks 001-009 are complete. The later live profile/nav and `/cards` review is complete. Story V2-001 RBAC roles/permissions, Story V2-002 local seed users and roles, Story V2-003 season-only cleanup, Story V2-004 season structure and portal foundations, and Story V2-005 tasks 001-003 are complete. Old Story 005-009 sessions are superseded by v2 planning and must not be used for implementation approval. The next gate is approval or correction of V2-005 task 004 schedule/match frontend implementation scope.

## APIs and Contracts

Planned API boundaries from the approved architecture:

- `auth` - register, email verification, login, logout, current user, password change, and password reset.
- `users` - profile/account settings and admin user management.
- `seasons` - season creation, season search, settings, participants, commissioner-sent invites, and join requests.
- `notifications` - current user's in-app notifications, including season invites, join request outcomes, match/dispute reminders, and a future backend-owned summary/audience contract for season, Commissioner, and Admin notification categories.
- `cards` - card search and card detail from the local PostgreSQL database.
- `sets` - Scryfall-backed set search/detail and season selected-set support.
- `season card pools` - current user's card quantities for a season and member-visible season card pools.
- `decks` - season-scoped user decks and deck cards.
- `matches` - season schedules, round-robin generation, match detail, result drafts/submissions, disputes, and match outcomes.
- `standings` - season standings and leaderboard.
- `playoffs` - playoff bracket generation, review, finalization, advancement, and Admin override behavior.
- `history` - safe season history and snapshot views.
- `audit` - Admin-only system audit access.

Concrete task-004 auth API routes:

- `POST /api/v1/auth/register` - registers a pending-verification user, creates an email verification token, sends a local account email preview, returns the user envelope, and does not return the raw verification token.
- `POST /api/v1/auth/verify-email` - accepts a verification token, marks the account verified when valid, and returns the user envelope.
- `POST /api/v1/auth/login` - accepts email-or-username plus password, returns the user envelope, and sets the `psl_session` HttpOnly SameSite=Lax cookie on success.
- `POST /api/v1/auth/logout` - revokes the current session when a session cookie is present and clears the session cookie.
- `GET /api/v1/auth/me` - returns the current authenticated user envelope; pending-verification users are returned so frontend route guards can route them to the verification-required screen.

Concrete task-006 and task-007 frontend auth client and shell behavior:

- `loadCurrentUser()` calls `/api/v1/auth/me` through the typed API client with cookie credentials.
- Current-user responses are normalized into in-memory session states: authenticated, unauthenticated, unverified, disabled, loading, or safe generic error.
- `loginUser()`, `registerUser()`, `verifyEmailToken()`, and `logoutUser()` call the concrete backend auth endpoints through the typed API client.
- Route definitions include `/home`, `/login`, `/signup`, `/verification-required`, and `/verify-email`.
- Story 004A task 006 keeps `/home` only as an authenticated compatibility redirect to `/profile`; unauthenticated landing is `/login`.
- The landing page intentionally does not link to `/signup` while account creation is redesigned.
- `/verify-email` captures a query token when present and replaces the browser route without the token before submission.
- `RequireAuthenticated` redirects unauthenticated users to `/login`, redirects unverified users to `/verification-required`, shows safe disabled/error states, and protects `/home`.
- `RedirectAuthenticated` keeps authenticated users out of login/signup and routes unverified users to verification.

Concrete task-004 auth error codes include `registration_failed`, `password_policy_failed`, `invalid_credentials`, `invalid_or_expired_token`, `unauthenticated`, `account_disabled`, and `email_verification_required`, with framework validation failures returned as `validation_error`.

Concrete Story 003A task 003 auth/request hardening behavior:

- Valid `register`, `verify-email`, and `login` requests pass through a lock-guarded local-process fixed-window throttle keyed by request scope and client correlation hash. Stale throttle keys are pruned opportunistically once the in-process key map reaches its configured bound. This is a beta abuse-control layer only, not distributed production rate limiting.
- Overlong or malformed `X-Request-ID` values are replaced with bounded generated IDs before API error reflection or audit-log storage.
- Registration usernames are validated for length after trim/casefold normalization.
- Login performs password verification work for missing users against a non-secret dummy Argon2id hash to reduce missing-user timing differences.
- Registration validates password policy before duplicate-credential checks, reducing weak-password account-existence signals.
- Low-entropy IP/user-agent correlation values are stored as process-keyed `hmac-sha256:` values rather than unkeyed `sha256:` values.

Concrete local operator commands:

- `uv run python -m app.cli.admin grant-admin --identifier <email-or-username>` - syncs the RBAC catalog and grants or reactivates the protected `admin` role for an existing user by email or username. It is local-only, not a public API route, requires the configured database connection, writes a `user_roles` assignment plus an `admin.bootstrap_role_grant` audit event, and does not echo the supplied identifier in command output.
- `uv run python -m app.cli.admin seed-local-users --confirm-local-seed` - creates or reconciles deterministic local demo users and RBAC roles for role testing. It is local-only, not a public API route, requires the configured database connection, checks the local/development/test environment and confirmation flag before prompting, accepts the shared throwaway local password only through hidden prompt input, and must not store or document the password value.

Concrete Story 002 backend service and API behavior:

- `ScryfallClient.fetch_sets()` requests Scryfall `/sets`.
- `ScryfallClient.iter_default_cards()` requests the `default_cards` bulk descriptor and streams card records from the described JSON payload when a real sync job runs. `ScryfallClient.fetch_default_cards()` remains available when a caller explicitly needs a materialized list.
- The client retries transient HTTP failures with exponential backoff for up to three total attempts.
- `sync_scryfall_cards()` filters to allowed paper/playable Scryfall records, excludes non-beta set types including `duel_deck`, maps set/card fields into local models, upserts by Scryfall ID, processes card records in bounded batches with progress commits, preserves existing rows on partial failure, records safe status/count/error summaries, and rejects concurrent in-process sync calls.
- `run_scryfall_sync_job()` creates the HTTP client and database session for a sync run.
- `add_daily_scryfall_sync_job()` registers a once-daily scheduler job with `max_instances=1`.
- `GET /api/v1/cards/search` searches locally stored allowed Scryfall card printings for verified authenticated users with optional `q`, `set`, `sets`, `colors`, `rarity`, `mana_value`, `order`, `limit`, and `offset` filters. Blank search is valid and defaults to A-Z browsing.
- `GET /api/v1/cards/sets/search` searches locally stored allowed Scryfall sets for verified authenticated users.
- `GET /api/v1/admin/scryfall-sync` returns in-process running state and the latest safe sync-run summary for verified users with the protected `admin` role.
- `POST /api/v1/admin/scryfall-sync` triggers the approved backend-owned manual sync path for verified users with the protected `admin` role and returns a safe sync-run summary.
- `GET /api/v1/admin/rbac/roles` and `GET /api/v1/admin/rbac/permissions` inspect the RBAC catalog for verified users with the protected `admin` role.
- `POST /api/v1/admin/rbac/roles` and `DELETE /api/v1/admin/rbac/roles/{role_slug}` create custom roles and soft-delete non-protected roles.
- `POST /api/v1/admin/rbac/roles/{role_slug}/permissions` and `DELETE /api/v1/admin/rbac/roles/{role_slug}/permissions/{permission_key}` grant or revoke assignable role permissions while blocking protected Admin and wildcard cases.
- `GET /api/v1/admin/rbac/users/{user_id}/roles`, `POST /api/v1/admin/rbac/users/{user_id}/roles`, and `DELETE /api/v1/admin/rbac/users/{user_id}/roles/{role_slug}` inspect and mutate non-protected user-role assignments.

Concrete Story 004A backend season routes:

- `POST /api/v1/seasons`
- `GET /api/v1/seasons/search`
- `GET /api/v1/seasons/{season_id}`
- `PUT /api/v1/seasons/{season_id}/settings`
- `GET /api/v1/seasons/{season_id}/participants`
- `DELETE /api/v1/seasons/{season_id}/participants/{participant_user_id}`
- `POST /api/v1/seasons/{season_id}/invites`
- `POST /api/v1/seasons/invites/accept`
- `POST /api/v1/seasons/invites/decline`
- `POST /api/v1/seasons/{season_id}/join-requests`
- `POST /api/v1/seasons/{season_id}/join-requests/{join_request_id}/approve`
- `GET /api/v1/seasons/notifications`
- `POST /api/v1/seasons/notifications/{notification_id}/read`
- `POST /api/v1/seasons/notifications/{notification_id}/archive`

The live frontend notification dropdown currently reuses the existing season notification list and action routes, then groups items client-side where possible. Backend feedback now calls for an authoritative unread summary/count and explicit notification audience/category fields for season, Commissioner, and Admin notifications.

Concrete Story V2-005 backend schedule routes:

- `GET /api/v1/seasons/{season_id}/schedule` - reads a published schedule for season members/Admins, or a draft schedule for Commissioner/Admin callers when `view=draft`.
- `PUT /api/v1/seasons/{season_id}/schedule/draft` - replaces the draft schedule from manually supplied matches/byes for callers with `schedule.write`.
- `POST /api/v1/seasons/{season_id}/schedule/draft/generate` - generates a single round-robin draft schedule for callers with `schedule.write`.
- `POST /api/v1/seasons/{season_id}/schedule/draft/shuffle` - replaces the draft with a full draft-only shuffled round-robin schedule for callers with `schedule.write`.
- `GET /api/v1/seasons/{season_id}/schedule/draft/validation` - validates the current draft for strict round-robin publish readiness.
- `POST /api/v1/seasons/{season_id}/schedule/publish` - publishes a valid draft schedule and blocks invalid or already-published schedules.
- `PUT /api/v1/seasons/{season_id}/schedule/matches/{match_id}` - edits a published future/unplayed match when no result activity exists.
- `PUT /api/v1/seasons/{season_id}/schedule/matches/{match_id}/agreed-time` - lets either participant, or Admin, set or clear the optional agreed match time.

Schedule mutation routes enforce backend permissions and season/object boundaries. Draft schedules are hidden from ordinary members. Published schedule responses include round labels, round start dates, pairings, byes, match status, agreed match time, validation status, and draft-replacement warnings where relevant. Agreed-time changes create in-app notifications for the opponent, active Commissioners, and Admin users, and write audit events alongside generation, shuffle, manual edit, publish, and published-match edit actions.

Concrete Story 004A backend card-pool and selected-set routes:

- `PUT /api/v1/seasons/{season_id}/card-pool/entries` - update the current user's own non-negative quantity for one season selected-set card printing and finish.
- `GET /api/v1/seasons/{season_id}/card-pools/{owner_user_id}` - view safe card-pool data for an active season participant when the requester is an active season participant or global Admin.
- `GET /api/v1/seasons/{season_id}/selected-set/cards` - browse/search safe card printing data restricted to the season selected set when the requester is an active season participant or global Admin.

The update route requires the requester to be an active participant of the season and does not let commissioners/Admins edit another user's pool in beta. The view route requires the owner to be an active season participant and returns safe card/set display fields, finish, quantity, and update timestamp. The selected-set browse route accepts optional `q`, `limit`, and `offset` parameters, omits blank frontend query strings, and reuses the safe card search response shape without raw Scryfall IDs. These routes enforce selected-set scope and avoid unrelated PII, raw Scryfall IDs, provider payloads, sync metadata, credentials, and invite tokens.

Concrete Story 004A frontend season routes:

- `/profile`
- `/home` as a redirect to `/profile`
- `/seasons`
- `/seasons/:seasonId`
- `/season-invites`

Story 004A tasks 006-007 add selected-set browsing, owner card-pool quantity controls, member-visible pool views, join-request flows, invite flows, and image-first card search.

Deck, result submission, dispute, standings, playoff, and audit-review API routes have not been implemented yet. The task-001 backend skeleton also exposes `/healthz` for health checks.

Frontend API base contract:

- The shared frontend API client defaults backend calls to the same-origin `/api/v1` base path.
- Local Vite development proxies `/api/v1` to `http://127.0.0.1:8000`, matching the default FastAPI dev server without adding backend CORS middleware.
- `VITE_API_BASE_URL` is optional and must be a same-origin path. Absolute and protocol-relative values are rejected before credentialed `fetch` calls are made.
- Hosted split-origin deployment, production CORS, and reverse-proxy topology remain deferred deployment-planning decisions.

## Security Notes

PSL will handle sensitive account data, including email addresses, usernames, passwords, sessions, and audit records.

Approved security direction:

- Backend authorization is authoritative; frontend role checks are only user experience.
- Default deny when role, membership, ownership, or permission state is unclear.
- Admin is a global role.
- Commissioner is season-scoped through `season_participants`.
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

Task 003 implements the internal backend service layer for several auth decisions: password validation/hashing, hash-only account action tokens, hash-only session records, local email previews, recursive audit metadata redaction, and audit write helpers. Task 004 implements route-level generic auth errors, `psl_session` HttpOnly cookie handling, `/auth/me`, disabled-account handling, and current-session dependencies. Task 005 implements local-only Admin role grant behavior with `admin.bootstrap_role_grant` audit writes and safe CLI output. Tasks 006 and 007 keep frontend session state in React memory, use cookie credentials for auth API calls, avoid token storage, show safe disabled/unverified/error messages, and rely on backend authorization responses rather than replacing backend checks. Story V2-001 keeps RBAC backend-authoritative through DB-backed roles/permissions, `require_permission(...)`, exact/write-implies-read/module-wildcard matching, protected `admin` and `member`, audited Admin role/permission/user-role mutations, and frontend permission gates that are UX only. Story V2-005 task 003 enforces schedule writes with `schedule.write`, schedule reads with `schedule.read` plus season membership/Admin checks, draft schedule visibility only for Commissioner/Admin callers, participant/Admin-only agreed-time mutation, and safe notification/audit metadata for schedule events. Story 002 task 002 keeps Scryfall provider payload details out of client errors and sync-run safe error summaries, stores only safe sync status/count/error metadata for Admin display, and preserves existing Scryfall data on partial failure. Story 002 task 003 protects global card/set search with `require_verified_user`, validates query length/ranges through FastAPI constraints, uses ORM-safe query construction, and omits raw Scryfall IDs/provider payloads/sync metadata from responses. Story 002 task 004 protects Admin sync APIs with the protected `admin` role; frontend Admin navigation is only UX, and backend authorization remains authoritative. Historical Story 003 protected the earlier competitive write/invite flows with verified-user and commissioner/Admin checks, hash-only invite tokens, redacted invite email preview logs, and capacity checks; active flows now use the Story 004A season services and V2-003 season-only cleanup. Story 003A task 001 redacts account-action and invite token query values in local email preview logs, prevents the default local preview sender from being used outside local/development/test environments, and removes verification tokens from frontend browser URLs after capture. Story 003A task 002 keeps frontend auth, registration, verification, invite, and session requests on the same-origin `/api/v1` contract by default and rejects absolute frontend API base URLs before credentialed requests are sent. Story 003A task 003 bounds request IDs before reflection/storage, enforces username length after normalization, adds lock-guarded local-process auth throttling, reduces registration/login enumeration signals, and stores low-entropy correlation hashes with a process-keyed HMAC. Historical Story 004 enforced the earlier card-pool and selected-set browse security model; active season card-pool and selected-set behavior now lives in Story 004A season-first services and frontend routes. Cross-process or cross-restart correlation remains a later production decision if needed.

## Configuration

A local-only `backend/.env` may exist for development database access and local walkthrough-only values such as `PSL_LOCAL_PLAYTEST_PASSWORD`; it must not be committed or documented with real values. The backend settings layer reads environment variables with the `PSL_` prefix. Verified settings include `PSL_DATABASE_URL`, `PSL_DEBUG`, `PSL_SQL_ECHO`, `PSL_ENVIRONMENT`, `PSL_API_V1_PREFIX`, `PSL_FRONTEND_BASE_URL`, `PSL_SESSION_COOKIE_NAME`, and the local-only playtest reference key. The frontend supports optional `VITE_API_BASE_URL` configuration only for same-origin API base paths; it is client-exposed and must not contain secrets or absolute backend origins.

Future production configuration details are still unknown for:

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

Backend task 001 introduced local backend command documentation for `uv sync --group dev`, `uv run uvicorn app.main:app --reload`, `uv run pytest`, `uv run ruff check .`, and `uv run mypy app tests`. During task 002, dependency sync and local database migration commands were run after explicit approval. During task 003, focused pytest passed for `tests/test_auth_services.py`, `tests/test_auth_schema.py`, and `tests/test_app.py` with 18 tests. During task 004, focused pytest passed for `tests/test_auth_api.py`, `tests/test_auth_services.py`, `tests/test_auth_schema.py`, and `tests/test_app.py` with 29 tests and 1 Starlette/FastAPI deprecation warning about the deprecated 422 status constant. During task 005, focused pytest passed for `tests/test_admin_bootstrap.py`, then focused regression pytest passed for `tests/test_admin_bootstrap.py`, `tests/test_auth_services.py`, `tests/test_auth_schema.py`, `tests/test_auth_api.py`, and `tests/test_app.py` with 35 tests and the same known deprecation warning. During task 006, approved frontend focused tests passed for `tests/api/auth.test.ts` and `tests/app/app-shell.test.tsx` with 6 tests, `npm.cmd run typecheck` passed, `npm.cmd run build` passed, and a browser smoke check against local Vite passed. During task 007, focused frontend API/app/route tests passed for `tests/api/auth.test.ts`, `tests/app/app-shell.test.tsx`, and `tests/app/auth-routes.test.tsx` with 16 tests; browser smoke passed for `/login`, `/signup`, and `/verification-required`. During Story 002 task 001, focused card schema tests passed for `tests/test_card_schema.py` with 4 tests, the local database was upgraded to `20260524_0002`, `alembic current` reported `20260524_0002 (head)`, and `alembic check` found no new upgrade operations. During Story 002 task 002, focused sync tests passed for `tests/test_scryfall_sync.py` with 9 tests, combined card schema/sync tests passed with 13 tests, and the focused backend regression set passed with 48 tests and the same known Starlette/FastAPI 422 deprecation warning. An approved live Scryfall metadata check confirmed `/sets` and `/bulk-data/default-cards` descriptor shape without downloading the large bulk card file. During Story 002 task 003, focused card search API tests passed with 5 tests and focused backend auth/card regression passed with 53 tests and the same known warning. During Story 002 task 004, focused Admin sync API tests passed with 6 tests, focused backend auth/card/Admin regression passed with 59 tests and the same known warning, and focused frontend auth/card/Admin route regression passed with 23 tests. During Story 002 task 005 closeout, full backend pytest passed with 59 tests and the same known warning; full frontend Vitest passed with 6 files and 23 tests; approved live Scryfall metadata check returned `/sets` as a `list` with 1041 set records and `/bulk-data/default-cards` as a `default_cards` descriptor with a `download_uri`; Alembic `current` reported `20260524_0002 (head)` and Alembic `check` found no new upgrade operations. During Story 003, focused league backend checks passed, full backend pytest passed with 79 tests and 1 known Starlette/FastAPI 422 deprecation warning, focused frontend league tests passed with 10 tests, and full frontend Vitest passed with 8 files and 33 tests. Broad frontend typecheck/build, backend ruff/mypy, Docker checks, live Admin bootstrap command execution, full Scryfall bulk import/performance validation, live manual Scryfall sync execution, production-credential checks, and Git commands were not run during Story 003 closeout.

Story 003A validation passed token/email safety, API base contract, auth/request hardening, backend quality gates, full backend pytest, full frontend Vitest, and frontend typecheck as recorded in the Story 003A sessions. Story 004 validation is historical: at the time, earlier card-pool and selected-set checks, Ruff, mypy, full backend/frontend regressions where run, frontend typecheck/build, and browser smoke checks passed; those earlier competitive checks were superseded by Story 004A season-first coverage and V2-003 cleanup. Story 004A task 002 validation passed: RED sync tests failed as expected before implementation; focused sync tests passed with 11 tests; focused Scryfall/Admin/card regression passed with 31 tests; backend Ruff passed; backend mypy passed with no issues in 63 source files; approved live local Scryfall import succeeded with 637 allowed sets and 93,404 allowed card printings upserted; local database verification reported 637 sets, 93,404 card printings, and 2 sync-run records; 8 verified local fake users were created. Story 004A task 003 validation passed: RED sync filtering test failed as expected before implementation; focused sync tests passed with 12 tests; focused Scryfall/Admin/card regression passed with 32 tests; backend Ruff passed; backend mypy passed with no issues in 63 source files; local database verification reported zero remaining `promo` or `draft_innovation` sets/cards, 324 total Scryfall sets, and 77,294 total card printings.

Story 004A task 005 validation passed for backend season foundation: expected RED season tests failed before implementation; focused season tests passed with 13 tests; focused season/card-pool/card-search regression passed with 33 tests; season API regression passed with 5 tests; full backend pytest passed with 110 tests and 1 known warning; Ruff and mypy passed; local DB upgraded to `20260528_0005`. Story 004A task 006 validation passed for frontend season foundation: expected RED frontend tests failed before implementation; focused frontend tests passed with 25 tests; full frontend Vitest passed with 42 tests; typecheck/build passed. Story 004A task 007 validation passed for card-search UX: focused backend Scryfall/card-search tests passed with 26 tests; backend Ruff and mypy passed; focused frontend card API/route tests passed with 8 tests; full frontend Vitest passed with 43 tests; typecheck/build passed. Story 004A task 008 validation passed for snapshot/history foundation: focused snapshot/schema tests passed with 12 tests; focused schema/snapshot/card-pool regression passed with 22 tests; Ruff, mypy, Alembic upgrade/current/check, and full backend pytest passed with 119 tests and 1 known warning. Story 004A task 009 validation passed for season-pivot cleanup: RED `duel_deck` sync test failed before implementation; focused sync/route-exposure regression passed with 17 tests after implementation. The live walkthrough UI pass reran focused app-shell/auth/season route tests with 17 tests passing, full frontend Vitest with 45 tests passing, and frontend build. The profile/nav live-review follow-up reran focused app-shell tests and frontend typecheck, then verified the navbar click-focus fix in the in-app Browser in dark and light mode. Story V2-001 RBAC closeout validation passed: focused backend RBAC/auth/Admin tests passed with 67 tests and 1 known Starlette/FastAPI 422 deprecation warning; focused frontend RBAC gate tests passed with 31 tests; Alembic `current` reported `20260530_0007 (head)`; Alembic `check` found no new upgrade operations. Story V2-002 local seed users closeout validation passed: focused backend seed/Admin/RBAC/auth tests passed with 36 tests, Ruff passed, mypy passed with no issues in 78 source files, and a scoped no-secret scan returned no matches; the live local DB seed command smoke check was skipped because the task approval did not explicitly include the interactive database-writing command. Story V2-003 season-only cleanup closeout validation passed: Alembic `current` reported `20260530_0008 (head)`, Alembic `check` found no new upgrade operations, focused backend auth/season/card-pool/card-search/app tests passed with 88 tests and 1 known Starlette/FastAPI 422 deprecation warning, backend Ruff and mypy passed, focused frontend season/card/vault/auth/Admin route tests passed with 47 tests across 7 files, and frontend typecheck/build passed. Story V2-004 closeout validation passed focused frontend and backend season/portal checks, Ruff/mypy, Alembic current/check at `20260531_0009`, frontend typecheck/build, full frontend Vitest with 75 tests, and full backend pytest with 164 tests; browser review remained blocked by the in-app Browser setup failure. Story V2-005 task 002 validation passed focused schedule/schema tests with 13 tests, focused schedule/season/RBAC tests with 23 tests, Ruff/mypy, Alembic upgrade/current/check at `20260531_0010`, and full backend pytest with 169 tests. Story V2-005 task 003 validation passed focused schedule API/service tests with 10 tests, focused schedule/season/RBAC tests with 29 tests, Ruff/mypy, Alembic current/check at `20260531_0010`, and full backend pytest with 175 tests and 1 known Starlette/FastAPI warning.

Current verified state:

- Backend task-001 skeleton files exist.
- Backend task-002 auth/audit model and migration files exist.
- Backend task-003 internal auth/audit service files exist.
- Backend task-004 auth API route, schema, dependency, service, router wiring, and focused API test files exist.
- Backend task-005 local Admin bootstrap CLI, service behavior, command docs, and focused service/CLI test files exist.
- Story 002 task 001 Scryfall set/card/sync-run models, Alembic metadata wiring, migration `20260524_0002`, and focused schema tests exist.
- Story 002 task 002 Scryfall HTTP client, mapping/upsert sync service, daily job helper, safe status/count/error handling, in-process sync coordination, and focused sync tests exist. Story 004A task 002 updates that sync path to stream default-card records and process card upserts in bounded batches for local data prep. Story 004A tasks 003 and 009 exclude `promo`, `draft_innovation`, and `duel_deck` set types.
- Story 002 task 003 authenticated card/set search routes, response schemas, ORM-safe services, API router wiring, and focused card search tests exist.
- Story 002 task 004 Admin sync status/control APIs, Admin authorization dependency, typed frontend card/Admin API clients, protected card/Admin routes, and focused backend/frontend tests exist.
- Story 003 persistence and route/UI files remain as historical implementation context, but active competitive flows now use Story 004A season routes and frontend pages.
- Story 003A task 001 account-action email preview redaction, local preview sender environment guardrail, `/verify-email` URL scrubbing, and focused backend/frontend regression tests exist.
- Story 003A task 002 frontend API base contract, Vite dev proxy, relative-only API base configuration, API/route regression tests, and docs exist.
- Story 003A task 003 backend request ID bounds, username normalization checks, local auth throttling, enumeration-signal reductions, keyed correlation hashing, API/service/schema tests, and docs exist.
- Story 003A task 004 backend Ruff/mypy cleanup, local quality-cache ignore rules, stale security-note supersession, CI template documentation, and focused backend validation exist.
- Story 003A task 005 repo-audit remediation status, closeout validation, residual-risk routing, and Story 004 handoff docs exist.
- Story 004 task 001 card-pool model/service/schema/route code, card-finish enum support, Alembic revision `20260525_0004`, focused card-pool tests, and backend validation docs exist.
- Story 004 task 002 selected-set browse service/route code, typed frontend API method, previous detail-page selected-set browser UI, focused backend/frontend tests, and validation docs exist as historical context.
- Story 004 task 003 frontend vault API methods, card-pool quantity controls, member-visible pool panel, focused frontend tests, and validation docs exist.
- Story 004 task 004 validation/docs closeout, Story 004 PR summary refresh, session routing, and handoff docs exist.
- Story 004A task 005 backend season models/services/routes/tests and Alembic revision `20260528_0005` exist.
- Story 004A task 006 active frontend season routes/API/tests exist.
- Story 004A task 007 image-first card search UX and transform-card image fallback tests exist.
- Story 004A task 008 season history/snapshot models/services/tests and Alembic revision `20260528_0006` exist.
- Story V2-001 RBAC models/services/dependencies/Admin APIs/frontend gates/tests and Alembic revision `20260530_0007` exist.
- Story V2-002 local seed users command/tests/docs exist. The command is local-only, prompts for a shared throwaway password, creates or reconciles deterministic `example.test` demo users, and assigns roles through DB-backed RBAC helpers.
- Story V2-003 season-only cleanup exists. Dead league source/API/page paths and compatibility aliases were removed, migration `20260530_0008` removed stale league-shaped runtime schema names, and active docs now route to season-first validation.
- Story V2-004 season structure and portal foundation frontend/backend work exists.
- Story V2-005 task 002 schedule schema/services exist with Alembic revision `20260531_0010`; task 003 backend schedule API routes/schemas/services/tests exist.
- Story 004A task 009 Scryfall `duel_deck` filtering, route-exposure tests, and season-first docs/session routing exist.
- Live walkthrough frontend changes exist for the dark neutral theme, centered login-only landing, authenticated avatar menu, moved notification UI, light/dark menu toggle, profile username/picture/W-L header placeholders, profile sidebar placeholders, and navbar click-focus cleanup.
- Frontend task-006 package/tooling files, typed `/api/v1/auth/me` API client behavior, app shell, route placeholders, app CSS, focused tests, and frontend docs exist.
- Frontend task-007 auth mutation API methods, route guards, login/signup/verification pages, `/verify-email` route handling, logout behavior, protected `/home`, focused route tests, and auth form CSS exist.
- `backend/pyproject.toml`, `backend/uv.lock`, `frontend/package.json`, and `frontend/package-lock.json` exist.
- Alembic environment files and revisions `20260523_0001`, `20260524_0002`, `20260525_0003`, `20260525_0004`, `20260528_0005`, `20260528_0006`, `20260530_0007`, `20260530_0008`, and `20260531_0010` exist; the local development database has been migrated through `20260531_0010`.
- A local-only `backend/.env` may exist; no production runtime or deployment config exists.

Planned validation baseline:

- Backend: pytest, ruff, and mypy.
- Frontend: Vitest, Testing Library, user-event, and jsdom.
- E2E browser automation is deferred until enough app surface exists.

## Deployment / Runtime Notes

The approved runtime direction is a Docker container running on a server, but Docker for app hosting is deferred until hosted beta/production readiness. Exact production topology is not approved yet, including how frontend assets are served, how PostgreSQL is hosted, how Redis is deployed, and how Cloudflare Email Service configuration is supplied.

## Unknowns / TODOs

- Approve or correct V2-005 task 004 schedule/match frontend implementation scope before source implementation begins.
- Design and implement backend-owned notification summary/audience workflow for season, Commissioner, and Admin notifications; the current frontend grouping and unread badge are built on the existing notification list endpoint.
- Add concrete setup, run, test, lint, typecheck, build, migration, and API documentation only after approved tasks create those commands or contracts.
- Define production topology for backend, frontend serving, PostgreSQL, Redis, and Cloudflare Email Service configuration.
