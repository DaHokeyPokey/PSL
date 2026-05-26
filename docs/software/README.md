# Software Documentation

## Overview

Progressive Sealed League (PSL) is a planned web application for running a Magic: The Gathering Progressive Sealed League. The beta product will support authenticated and email-verified users, league creation and membership, limited public league search, commissioner-sent invites, Scryfall-backed set/card search, league-scoped card pools, deck building, schedules, match result submissions, disputes, standings, leaderboards, league history, notifications, and system-wide audit logging.

Current repo state is planning plus completed Story 001 auth foundation/app shell work, Story 002 Scryfall sync/Admin card search work, Story 003 leagues/members/invites/notifications work, Story 003A repo-audit remediation, and Story 004 selected-set browser/card-pool work. Story 004A practical review/remediation catch-up is in progress before Story 005; tasks 001-003 are complete, and user page-by-page site feedback is the next input before creating feedback-derived remediation sessions. Backend tasks 001 through 005, frontend tasks 006 and 007, task 008 closeout validation/docs, Story 002 tasks 001 through 005, Story 003 tasks 001 through 005, Story 003A tasks 001 through 005, Story 004 tasks 001-004, and Story 004A tasks 001-003 are complete. `.codex-agent/implementation-plan.md` is approved, `.codex-agent/execution-plan.md` exists, and planned story/task sessions have been drafted. There is not yet a complete product application.

## Architecture

The approved foundation architecture uses two application boundaries:

- `backend/` - FastAPI backend, PostgreSQL persistence, backend-owned Scryfall integration, and future background jobs.
- `frontend/` - React/Vite frontend with TypeScript where needed, Bulma for beta styling, and lucide-react icons.

The planned durable database is PostgreSQL. Redis is planned for production cache/session infrastructure, including hot card search/autocomplete caching, server-side sessions, rate limiting, sync coordination, and job coordination. Redis is not required for beta and is not the durable source of truth.

Cloudflare Email Service REST API is the planned beta outbound email provider for verification, password reset, and league invite email. A local logged-email preview sender exists for account action and league invite emails, redacts `token=` query values before logging, and is guarded to local/development/test environments; no Cloudflare provider implementation or configuration exists yet.

Backend task 001 created `backend/pyproject.toml` for Python 3.14 with FastAPI, Uvicorn, SQLAlchemy 2.x, Alembic, asyncpg, pydantic-settings, argon2-cffi, httpx, APScheduler, pytest, ruff, and mypy. It also adds an explicit `httpcore>=1.0.8,<2.0` constraint for Python 3.14 readiness. Backend task 002 generated `backend/uv.lock` after approval. Frontend task 006 created `frontend/package.json`, `frontend/package-lock.json`, Vite/TypeScript/Vitest config, and the approved frontend dependency baseline: React, React DOM, Vite, TypeScript, @vitejs/plugin-react, React Router, Vitest, Testing Library, user-event, jsdom, Bulma, and lucide-react.

Backend task 003 added internal service foundations for approved auth/security behavior: password policy and Argon2id hashing, high-entropy hash-only account action tokens, high-entropy hash-only sessions, local account email previews, audit metadata redaction, and audit write helpers. Backend task 004 exposed the first auth API surface for registration, email verification, login, logout, `/auth/me`, HttpOnly cookie session handling, and current-session enforcement. Backend task 005 added a backend-local Admin bootstrap command for granting the global Admin role to an existing user by email or username. Frontend task 006 added the React app shell, in-memory current-user session state, typed current-user API client, route placeholders, protected-home placeholder, Bulma/app CSS, and focused frontend tests. Frontend task 007 added auth mutation API methods, login/signup/verification-required pages, `/verify-email` routing, public/protected route guards, logout behavior, protected `/home`, and focused route/form tests. Story 002 task 001 added Scryfall set/card/sync-run SQLAlchemy models, Alembic metadata wiring, migration `20260524_0002`, and focused card schema tests. Story 002 task 002 added the Scryfall HTTP client, allowed record filtering, mapping/upsert sync service, safe sync-run status/count/error handling, in-process sync coordination, daily sync job helper, and focused sync tests. Story 002 task 003 added authenticated card/set search APIs. Story 002 task 004 added Admin-only sync status/control APIs, typed frontend card/Admin API clients, protected `/cards`, protected `/admin/scryfall-sync`, and focused backend/frontend tests. Story 002 task 005 reran approved backend, frontend, Scryfall metadata, and Alembic checks and reconciled docs/workflow state. Story 003 task 001 added league, membership, invite, and notification SQLAlchemy models plus Alembic migration `20260525_0003`. Story 003 task 002 added league create/search/detail/settings APIs. Story 003 task 003 added member, invite, and notification APIs. Story 003 task 004 added frontend league search/create/detail/settings pages, commissioner member/invite controls, authenticated invite-token accept/decline, Home notification surfaces, and focused tests. Story 003 task 005 reran approved backend/frontend checks and reconciled docs/workflow state. Story 003A task 001 redacted account-action local email preview token query values, guarded local email preview use outside local/development/test environments, scrubbed `/verify-email?token=...` URLs after frontend token capture, and added focused regression tests. Story 003A task 002 made the frontend API client default to the backend `/api/v1` prefix, added a local Vite proxy for `/api/v1`, rejected absolute frontend API base URLs, and updated API/route tests. Story 003A task 003 added bounded request ID handling, post-normalization username length validation, lock-guarded local-process throttling for validated auth requests, missing-user login timing mitigation, password-policy-before-duplicate registration ordering, and keyed HMAC storage for low-entropy audit/session correlation values. Story 003A task 004 resolved backend Ruff/mypy failures, added local quality-cache ignore rules, marked stale security notes as superseded by the repo audit, and clarified inactive CI template caveats. Story 003A task 005 documented remediation status, reran approved backend/frontend validation, assigned residual risks, and routed the workflow back to Story 004. Story 004 task 001 added `CardFinish`, league card-pool SQLAlchemy models, Alembic migration `20260525_0004`, owner quantity update APIs, member/Admin pool view APIs, selected-set/finish validation, audit hooks, and focused tests. Story 004 task 002 added the member/Admin selected-set browse API, a typed frontend API method, selected-set browsing on league detail pages, focused backend/frontend tests, and full backend/frontend validation. Story 004 task 003 added a typed frontend vault API client, selected-set finish/quantity controls, member-visible card-pool viewing, focused frontend tests, full frontend validation, and browser smoke. Story 004 task 004 reran focused Story 004 backend/frontend validation and reconciled docs/workflow state for handoff. Story 004A task 002 updates the Scryfall sync path to stream the `default_cards` bulk payload and upsert cards in bounded batches for local data prep. Story 004A task 003 excludes Scryfall `promo` and `draft_innovation` set types from future syncs, verifies zero remaining local records for those set types, and keeps the shared fake-user password in ignored `backend/.env`.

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

Backend task 001 added concrete backend skeleton files in `backend/app/`, an Alembic environment under `backend/app/db/migrations/`, and `backend/tests/test_app.py`. Backend task 002 added auth/audit SQLAlchemy models, Alembic revision `20260523_0001_auth_audit_schema.py`, and `backend/tests/test_auth_schema.py`. Backend task 003 added internal auth/audit service files and `backend/tests/test_auth_services.py`. Backend task 004 added `backend/app/modules/auth/routes.py`, `backend/app/modules/auth/schemas.py`, `backend/app/modules/auth/dependencies.py`, auth service extensions, API router wiring, and `backend/tests/test_auth_api.py`. Backend task 005 added `backend/app/cli/admin.py`, `backend/app/cli/__init__.py`, Admin bootstrap service behavior, and `backend/tests/test_admin_bootstrap.py`. Frontend task 006 added `frontend/package.json`, `frontend/package-lock.json`, Vite/TypeScript config, `frontend/src/main.tsx`, app-shell files under `frontend/src/app/`, typed API files under `frontend/src/api/`, route placeholders under `frontend/src/routes/`, feature placeholders under `frontend/src/features/`, app styling under `frontend/src/styles/`, auth types under `frontend/src/types/`, and focused tests under `frontend/tests/`. Frontend task 007 replaced auth placeholders with `LoginPage.tsx`, `SignupPage.tsx`, and `VerificationRequiredPage.tsx`; added `RouteGuards.tsx`; updated app shell/session handling, routes, auth API methods, home behavior, styles, and auth tests. Story 002 task 001 added `backend/app/modules/cards/models.py`, wired cards into `backend/app/db/base.py`, added Alembic revision `backend/app/db/migrations/versions/20260524_0002_scryfall_card_schema.py`, and added `backend/tests/test_card_schema.py`. Story 002 task 002 added `backend/app/integrations/scryfall/client.py`, `backend/app/modules/cards/scryfall_sync.py`, `backend/app/jobs/scryfall_sync.py`, and `backend/tests/test_scryfall_sync.py`. Story 002 task 003 added `backend/app/modules/cards/routes.py`, `backend/app/modules/cards/schemas.py`, `backend/app/modules/cards/services.py`, cards router wiring, and `backend/tests/test_card_search_api.py`. Story 002 task 004 added `backend/app/modules/admin/`, Admin router wiring, Admin auth dependency support, `backend/tests/test_admin_scryfall_sync_api.py`, `frontend/src/api/admin.ts`, `frontend/src/api/cards.ts`, `frontend/src/features/admin/AdminSyncPage.tsx`, `frontend/src/features/cards/CardSearchPage.tsx`, app-shell/route/style updates, and frontend Admin/card tests. Story 003 added `backend/app/modules/leagues/`, league router wiring, `backend/tests/test_league_schema.py`, `backend/tests/test_league_api.py`, `backend/tests/test_league_invites_api.py`, `frontend/src/api/leagues.ts`, `frontend/src/features/leagues/`, Home notification updates, app-shell/route/style updates, and frontend league tests. Story 003A task 001 updated `backend/app/modules/auth/email.py`, `backend/app/modules/auth/dependencies.py`, `backend/tests/test_auth_services.py`, `backend/tests/test_auth_api.py`, `frontend/src/features/auth/VerificationRequiredPage.tsx`, and `frontend/tests/app/auth-routes.test.tsx`. Story 003A task 002 updated `frontend/src/api/client.ts`, `frontend/vite.config.ts`, and frontend API/route tests to enforce the `/api/v1` base contract. Story 003A task 003 updated backend auth, audit, error, security, schema, password, and focused test files for auth/request hardening.

Story 003A task 004 updated backend league typing/lint targets, auth test helpers, `.gitignore`, `.codex-agent/security.md`, and CI template docs. Story 003A task 005 updated repo-audit remediation status, docs, workflow state, sessions, and the Story 003A PR summary. Story 004 task 001 updated card model finish support, card-pool router wiring, database metadata imports, and added `backend/app/modules/vault/`, migration `backend/app/db/migrations/versions/20260525_0004_card_pool_schema.py`, `backend/tests/test_card_pool_schema.py`, and `backend/tests/test_card_pool_api.py`. Story 004 task 002 updated `backend/app/modules/cards/services.py`, `backend/app/modules/leagues/routes.py`, `backend/tests/test_card_search_api.py`, `frontend/src/api/cards.ts`, `frontend/src/features/leagues/LeagueDetailPage.tsx`, `frontend/src/styles/app.css`, `frontend/tests/api/cards.test.ts`, and `frontend/tests/app/league-routes.test.tsx`. Story 004 task 003 added `frontend/src/api/vault.ts`, `frontend/src/features/vault/CardPoolPanel.tsx`, `frontend/tests/api/vault.test.ts`, and updated league detail, styles, and route tests for card-pool quantity/view behavior. Story 004 task 004 updated docs, AGENTS guidance, sessions, workflow state, and the Story 004 PR summary.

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

Most deck, match, standings, playoff, and audit-review product flows are approved planning direction only. Auth/audit persistence, internal auth/audit services, the first public auth API routes, the local Admin bootstrap command, Scryfall persistence models, Scryfall sync service/job helper, authenticated card/set search APIs, Admin sync APIs, league/member/invite/notification APIs, backend card-pool APIs, selected-set browse API, the frontend app shell, frontend auth page/route-guard behavior, protected `/cards`, protected `/admin/scryfall-sync`, protected league routes, selected-set browser UI, card-pool quantity/view UI, and Home notification surfaces now exist. Concrete backend routes are the task-001 `/healthz` endpoint, task-004 auth endpoints under `/api/v1/auth`, Story 002 card/set search endpoints under `/api/v1/cards`, Story 002 Admin sync endpoints under `/api/v1/admin`, Story 003 league endpoints under `/api/v1/leagues`, Story 004 task 001 card-pool endpoints under `/api/v1/leagues/{league_id}/card-pool...`, and Story 004 task 002 selected-set browse endpoint under `/api/v1/leagues/{league_id}/selected-set/cards`. Concrete frontend behavior includes loading `/api/v1/auth/me` through the shared API client, rendering safe session states, login and signup forms, verification-required and `/verify-email` handling with query-token scrubbing, logout, unauthenticated and unverified redirects, disabled-account messaging, protected `/home`, protected global card/set search, protected Admin sync status/control, protected league search/create/detail/settings/member/invite flows, selected-set browsing and card-pool controls on league detail pages, protected invite accept/decline, and Home notification read/archive actions.

## Implementation Plan

`.codex-agent/implementation-plan.md` is approved. `.codex-agent/execution-plan.md` maps the beta implementation into 10 planned story sessions and 48 planned task sessions, including interstitial Story 003A repo audit remediation. The first vertical slice is auth foundation plus app shell:

- Backend: project setup, FastAPI skeleton, settings, structured errors, DB/Alembic foundation, users, sessions, account action tokens, local logged-email fallback, auth audit events, registration, verification, login/logout, `/auth/me`, and disabled/unverified enforcement.
- Frontend: Vite/React/TypeScript setup, Bulma/app CSS, React Router, typed API client, app shell loading the `/api/v1/auth/me` current-user contract, route guards, login, signup, verification-required screen, logout, protected `/home`, and minimal authenticated home page.

Story 001 tasks 001 through 008 are complete. Story 002 tasks 001 through 005 are complete. Story 003 tasks 001 through 005 are complete. Story 003A tasks 001 through 005 are complete. Story 004 tasks 001-004 are complete. Story 004A tasks 001-003 are complete. The next workflow input is user page-by-page site feedback before feedback-derived Story 004A remediation sessions are created. Story 005 remains blocked until Story 004A is complete or explicitly deferred.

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

Concrete task-005 local operator command:

- `uv run python -m app.cli.admin grant-admin --identifier <email-or-username>` - grants or reactivates the global Admin role for an existing user by email or username. It is local-only, not a public API route, requires the configured database connection, writes a `user_global_roles` assignment plus an `admin.bootstrap_role_grant` audit event, and does not echo the supplied identifier in command output.

Concrete Story 002 backend service and API behavior:

- `ScryfallClient.fetch_sets()` requests Scryfall `/sets`.
- `ScryfallClient.iter_default_cards()` requests the `default_cards` bulk descriptor and streams card records from the described JSON payload when a real sync job runs. `ScryfallClient.fetch_default_cards()` remains available when a caller explicitly needs a materialized list.
- The client retries transient HTTP failures with exponential backoff for up to three total attempts.
- `sync_scryfall_cards()` filters to allowed paper/playable Scryfall records, maps set/card fields into local models, upserts by Scryfall ID, processes card records in bounded batches with progress commits, preserves existing rows on partial failure, records safe status/count/error summaries, and rejects concurrent in-process sync calls.
- `run_scryfall_sync_job()` creates the HTTP client and database session for a sync run.
- `add_daily_scryfall_sync_job()` registers a once-daily scheduler job with `max_instances=1`.
- `GET /api/v1/cards/search` searches locally stored allowed Scryfall card printings for verified authenticated users.
- `GET /api/v1/cards/sets/search` searches locally stored allowed Scryfall sets for verified authenticated users.
- `GET /api/v1/admin/scryfall-sync` returns in-process running state and the latest safe sync-run summary for verified global Admin users.
- `POST /api/v1/admin/scryfall-sync` triggers the approved backend-owned manual sync path for verified global Admin users and returns a safe sync-run summary.

Concrete Story 003 backend league routes:

- `POST /api/v1/leagues`
- `GET /api/v1/leagues/search`
- `GET /api/v1/leagues/{league_id}`
- `PUT /api/v1/leagues/{league_id}/settings`
- `GET /api/v1/leagues/{league_id}/members`
- `DELETE /api/v1/leagues/{league_id}/members/{member_user_id}`
- `POST /api/v1/leagues/{league_id}/invites`
- `POST /api/v1/leagues/{league_id}/invites/{invite_id}/resend`
- `POST /api/v1/leagues/{league_id}/invites/{invite_id}/cancel`
- `POST /api/v1/leagues/invites/accept`
- `POST /api/v1/leagues/invites/decline`
- `GET /api/v1/leagues/notifications`
- `POST /api/v1/leagues/notifications/{notification_id}/read`
- `POST /api/v1/leagues/notifications/{notification_id}/archive`

Concrete Story 004 backend card-pool and selected-set routes:

- `PUT /api/v1/leagues/{league_id}/card-pool/entries` - update the current user's own non-negative quantity for one league selected-set card printing and finish.
- `GET /api/v1/leagues/{league_id}/card-pools/{owner_user_id}` - view safe card-pool data for an active league member when the requester is an active league member or global Admin.
- `GET /api/v1/leagues/{league_id}/selected-set/cards` - browse/search safe card printing data restricted to the league selected set when the requester is an active league member or global Admin.

The update route requires the requester to be an active member of the league and does not let commissioners/Admins edit another user's pool in beta. The view route requires the owner to be an active league member and returns safe card/set display fields, finish, quantity, and update timestamp. The selected-set browse route accepts optional `q`, `limit`, and `offset` parameters, omits blank frontend query strings, and reuses the safe card search response shape without raw Scryfall IDs. These routes enforce selected-set scope and avoid unrelated PII, raw Scryfall IDs, provider payloads, sync metadata, credentials, and invite tokens.

Concrete Story 003 frontend league routes:

- `/leagues`
- `/leagues/new`
- `/leagues/:leagueId`
- `/league-invites`

Story 004 tasks 002-003 add selected-set browsing, owner card-pool quantity controls, and member-visible pool views to `/leagues/:leagueId`.

Deck, match, standings, playoff, and audit-review API routes have not been implemented yet. The task-001 backend skeleton also exposes `/healthz` for health checks.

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

Task 003 implements the internal backend service layer for several of these decisions: password validation/hashing, hash-only account action tokens, hash-only session records, local email previews, recursive audit metadata redaction, and audit write helpers. Task 004 implements route-level generic auth errors, `psl_session` HttpOnly cookie handling, `/auth/me`, disabled-account handling, and current-session dependencies. Task 005 implements local-only Admin role grant behavior with `admin.bootstrap_role_grant` audit writes and safe CLI output. Tasks 006 and 007 keep frontend session state in React memory, use cookie credentials for auth API calls, avoid token storage, show safe disabled/unverified/error messages, and rely on backend authorization responses rather than replacing backend checks. Story 002 task 002 keeps Scryfall provider payload details out of client errors and sync-run safe error summaries, stores only safe sync status/count/error metadata for Admin display, and preserves existing Scryfall data on partial failure. Story 002 task 003 protects global card/set search with `require_verified_user`, validates query length/ranges through FastAPI constraints, uses ORM-safe query construction, and omits raw Scryfall IDs/provider payloads/sync metadata from responses. Story 002 task 004 protects Admin sync APIs with the global Admin dependency; frontend Admin navigation is only UX, and backend authorization remains authoritative. Story 003 protects league writes with verified-user and commissioner/Admin checks, restricts full league detail/member lists to members/Admins, returns limited public search fields, stores invite tokens only as hashes, accepts invite tokens in request bodies, redacts local invite email preview logs, keeps raw tokens out of notifications/audit metadata, and uses capacity checks for invite send/resend/accept. Story 003 frontend permission checks are UX only and do not replace backend authorization. Story 003A task 001 redacts account-action and invite token query values in local email preview logs, prevents the default local preview sender from being used outside local/development/test environments, and removes verification tokens from frontend browser URLs after capture. Story 003A task 002 keeps frontend auth, registration, verification, invite, and session requests on the same-origin `/api/v1` contract by default and rejects absolute frontend API base URLs before credentialed requests are sent. Story 003A task 003 bounds request IDs before reflection/storage, enforces username length after normalization, adds lock-guarded local-process auth throttling, reduces registration/login enumeration signals, and stores low-entropy correlation hashes with a process-keyed HMAC. Story 004 task 001 enforces owner-only card-pool edits, active member/Admin view authorization, non-negative quantities, selected-set membership, finish availability, ORM-safe lookups, safe response DTOs, and redacted `card_pool.update_quantity` audit metadata. Story 004 task 002 enforces active member/Admin selected-set browse authorization, uses ORM-safe query construction, reuses safe card DTOs, and keeps raw provider identifiers/payloads and credentials out of frontend responses. Story 004 task 003 keeps backend authorization authoritative, adds only user-experience quantity validation, renders safe API errors, and avoids unrelated owner PII in member-visible pool views. Cross-process or cross-restart correlation remains a later production decision if needed.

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

Story 003A task 001 validation added focused token/email safety coverage: backend auth service/API tests passed with 26 tests and 1 known Starlette/FastAPI 422 deprecation warning, and frontend auth API/route tests passed with 14 tests. Story 003A task 002 validation added API base contract coverage: RED frontend tests failed as expected before implementation, full frontend Vitest passed with 9 files and 38 tests after implementation, and `npm.cmd run typecheck` passed. Story 003A task 003 validation added auth/request hardening coverage: RED backend tests failed as expected before implementation; focused backend auth/request tests passed with 45 tests and 1 known Starlette/FastAPI 422 deprecation warning; full backend pytest passed with 95 tests and the same known warning. Story 003A task 004 validation rebaselined backend quality gates: `uv run ruff check .` passed, `$env:PYTHONPATH='.'; uv run mypy app tests` passed, and focused league backend tests passed with 20 tests. Story 003A task 005 closeout validation passed: full backend pytest passed with 95 tests and 1 known Starlette/FastAPI 422 deprecation warning, backend Ruff passed, backend mypy passed with no issues in 55 source files, full frontend Vitest passed with 9 files and 38 tests, and frontend typecheck passed. Story 004 task 001 validation passed: RED backend tests failed as expected before implementation; focused card-pool tests passed with 11 tests; focused card/league/app regression passed with 43 tests; backend Ruff passed; backend mypy passed with no issues in 62 source files; full backend pytest passed with 106 tests and 1 known Starlette/FastAPI 422 deprecation warning; the local DB upgraded to `20260525_0004 (head)`, and Alembic `check` found no new upgrade operations. Frontend checks/build, Docker checks, production-credential checks, live network checks, and Git commands were not run for Story 004 task 001. Story 004 task 002 validation passed: RED backend/frontend tests failed as expected before implementation; focused backend selected-set/card search tests passed with 10 tests; focused backend card/league/card-pool regression passed with 23 tests; backend Ruff passed; backend mypy passed with no issues in 62 source files; full backend pytest passed with 111 tests and 1 known Starlette/FastAPI 422 deprecation warning; focused frontend card/league route tests passed with 15 tests; full frontend Vitest passed with 9 files and 41 tests; frontend typecheck and build passed. No schema changed, so Alembic/database checks were not run for task 002; browser smoke reached the Vite app shell with the expected session-unavailable state because the backend was not running. Story 004 task 003 validation passed: focused frontend vault/league tests passed with 9 tests; focused frontend card/league/vault regression passed with 18 tests; full frontend Vitest passed with 10 files and 44 tests; frontend typecheck and build passed; browser smoke reached the app shell and redirected unauthenticated `/leagues/league-1` access to `/login` with no console errors. Story 004 task 004 closeout validation passed: focused backend selected-set/card-pool regression passed with 23 tests, and focused frontend card/league/vault regression passed with 18 tests. No source, schema, dependency, or runtime config changed during task 004, so full backend/frontend regressions, typecheck/build, Alembic/database checks, Docker checks, production credential/data checks, live network checks, and Git commands were not run. Story 004A task 002 validation passed: RED sync tests failed as expected before implementation; focused sync tests passed with 11 tests; focused Scryfall/Admin/card regression passed with 31 tests; backend Ruff passed; backend mypy passed with no issues in 63 source files; approved live local Scryfall import succeeded with 637 allowed sets and 93,404 allowed card printings upserted; local database verification reported 637 sets, 93,404 card printings, and 2 sync-run records; 8 verified local fake users were created. Story 004A task 003 validation passed: RED sync filtering test failed as expected before implementation; focused sync tests passed with 12 tests; focused Scryfall/Admin/card regression passed with 32 tests; backend Ruff passed; backend mypy passed with no issues in 63 source files; local database verification reported zero remaining `promo` or `draft_innovation` sets/cards, 324 total Scryfall sets, and 77,294 total card printings.

Current verified state:

- Backend task-001 skeleton files exist.
- Backend task-002 auth/audit model and migration files exist.
- Backend task-003 internal auth/audit service files exist.
- Backend task-004 auth API route, schema, dependency, service, router wiring, and focused API test files exist.
- Backend task-005 local Admin bootstrap CLI, service behavior, command docs, and focused service/CLI test files exist.
- Story 002 task 001 Scryfall set/card/sync-run models, Alembic metadata wiring, migration `20260524_0002`, and focused schema tests exist.
- Story 002 task 002 Scryfall HTTP client, mapping/upsert sync service, daily job helper, safe status/count/error handling, in-process sync coordination, and focused sync tests exist. Story 004A task 002 updates that sync path to stream default-card records and process card upserts in bounded batches for local data prep, and Story 004A task 003 excludes `promo` and `draft_innovation` set types.
- Story 002 task 003 authenticated card/set search routes, response schemas, ORM-safe services, API router wiring, and focused card search tests exist.
- Story 002 task 004 Admin sync status/control APIs, Admin authorization dependency, typed frontend card/Admin API clients, protected card/Admin routes, and focused backend/frontend tests exist.
- Story 003 league persistence, league create/search/detail/settings APIs, member/invite/notification APIs, typed frontend league API client, protected league routes, Home notification surfaces, and focused backend/frontend tests exist.
- Story 003A task 001 account-action email preview redaction, local preview sender environment guardrail, `/verify-email` URL scrubbing, and focused backend/frontend regression tests exist.
- Story 003A task 002 frontend API base contract, Vite dev proxy, relative-only API base configuration, API/route regression tests, and docs exist.
- Story 003A task 003 backend request ID bounds, username normalization checks, local auth throttling, enumeration-signal reductions, keyed correlation hashing, API/service/schema tests, and docs exist.
- Story 003A task 004 backend Ruff/mypy cleanup, local quality-cache ignore rules, stale security-note supersession, CI template documentation, and focused backend validation exist.
- Story 003A task 005 repo-audit remediation status, closeout validation, residual-risk routing, and Story 004 handoff docs exist.
- Story 004 task 001 card-pool model/service/schema/route code, card-finish enum support, Alembic revision `20260525_0004`, focused card-pool tests, and backend validation docs exist.
- Story 004 task 002 selected-set browse service/route code, typed frontend API method, league detail selected-set browser UI, focused backend/frontend tests, and validation docs exist.
- Story 004 task 003 frontend vault API methods, card-pool quantity controls, member-visible pool panel, focused frontend tests, and validation docs exist.
- Story 004 task 004 validation/docs closeout, Story 004 PR summary refresh, session routing, and handoff docs exist.
- Frontend task-006 package/tooling files, typed `/api/v1/auth/me` API client behavior, app shell, route placeholders, app CSS, focused tests, and frontend docs exist.
- Frontend task-007 auth mutation API methods, route guards, login/signup/verification pages, `/verify-email` route handling, logout behavior, protected `/home`, focused route tests, and auth form CSS exist.
- `backend/pyproject.toml`, `backend/uv.lock`, `frontend/package.json`, and `frontend/package-lock.json` exist.
- Alembic environment files and revisions `20260523_0001`, `20260524_0002`, `20260525_0003`, and `20260525_0004` exist; the local development database has been migrated through `20260525_0004`.
- A local-only `backend/.env` may exist; no production runtime or deployment config exists.

Planned validation baseline:

- Backend: pytest, ruff, and mypy.
- Frontend: Vitest, Testing Library, user-event, and jsdom.
- E2E browser automation is deferred until enough app surface exists.

## Deployment / Runtime Notes

The approved runtime direction is a Docker container running on a server, but Docker for app hosting is deferred until hosted beta/production readiness. Exact production topology is not approved yet, including how frontend assets are served, how PostgreSQL is hosted, how Redis is deployed, and how Cloudflare Email Service configuration is supplied.

## Unknowns / TODOs

- Collect user page-by-page site feedback, ask clarifying questions, and create approved remediation sessions from that feedback before Story 005 begins.
- Add concrete setup, run, test, lint, typecheck, build, migration, and API documentation only after approved tasks create those commands or contracts.
- Define production topology for backend, frontend serving, PostgreSQL, Redis, and Cloudflare Email Service configuration.
