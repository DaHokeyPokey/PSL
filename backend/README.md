# PSL Backend

This is the FastAPI backend for Progressive Sealed League.

Current status:

- Task 001 created the backend tooling manifest, FastAPI skeleton, settings layer, structured API error foundation, SQLAlchemy async session/base foundation, Alembic foundation, and minimal skeleton tests.
- Task 002 added users, initial global roles, sessions, account action tokens, and base audit log SQLAlchemy models plus Alembic revision `20260523_0001`; V2-001 later replaced global-role persistence with RBAC tables.
- Task 003 added internal password, token, session, local email preview, and audit helper services plus focused service tests.
- Task 004 added auth API routes for registration, email verification, login, logout, `/auth/me`, HttpOnly cookie session handling, current-session dependencies, and focused auth API tests.
- Task 005 added a backend-local Admin bootstrap command with focused service/CLI tests.
- Task 008 closeout reran the focused Story 001 backend regression checks.
- Story 002 task 001 added Scryfall set, card printing, and sync-run SQLAlchemy models plus Alembic revision `20260524_0002`.
- Story 002 task 002 added the Scryfall HTTP client, mapping/upsert sync service, safe sync-run status/count/error handling, sync job helper, and focused sync tests.
- Story 002 task 003 added authenticated card and set search APIs.
- Story 002 task 004 blocker resolution added Admin-only Scryfall sync status/control APIs.
- Story 002 task 005 closeout reran full backend pytest, approved live Scryfall metadata validation, and Alembic current/check.
- Story 003 task 001 added the earlier competitive-scope persistence plus Alembic revision `20260525_0003`; this is historical context superseded by Story 004A.
- Story 003 task 002 added earlier create/search/detail/settings APIs with participant/Admin privacy and commissioner/Admin settings permissions; this is historical context superseded by Story 004A.
- Story 003 task 003 added earlier participant management, commissioner/Admin invite send/resend/cancel, authenticated invite accept/decline, current-user notification APIs, invite email preview integration, and focused tests; this is historical context superseded by Story 004A.
- Story 003 task 005 closeout reran focused Story 003 backend tests and full backend pytest.
- Story 003A task 001 redacted account-action token query values in local email preview logs and added a local-preview sender guard outside local/development/test environments.
- Story 003A task 003 added bounded request ID handling, post-normalization username length validation, lock-guarded local-process auth throttling, missing-user login timing mitigation, password-policy-before-duplicate registration ordering, and keyed correlation hashing for IP/user-agent values.
- Story 003A task 004 rebaselined backend Ruff/mypy quality gates.
- Story 003A task 005 closeout reran full backend pytest, Ruff, and mypy.
- Story 004 task 001 added the earlier card-pool SQLAlchemy models, `CardFinish`, Alembic revision `20260525_0004`, owner quantity update APIs, member/Admin pool view APIs, selected-set/finish validation, audit hooks, and focused tests; this is historical context superseded by Story 004A.
- Story 004 task 002 added the earlier member/Admin selected-set browse API, reusing safe card search DTOs and selected-set/member authorization checks; this is historical context superseded by Story 004A.
- Story 004 task 004 closeout reran focused Story 004 backend selected-set/card-pool regression validation.
- Story 004A task 002 updates the Scryfall sync path to stream the `default_cards` bulk payload and upsert cards in bounded batches for local data prep.
- Story 004A task 003 excludes Scryfall `promo` and `draft_innovation` set types from future syncs, verifies zero remaining local records for those set types, and stores a local-only playtest password key in ignored `backend/.env`.
- Story 004A task 005 replaced the previous backend API model with season models, services, routes, invites, notifications, selected-set browse, and season-scoped card pools. V2-008 subtask 023 later removed the active join-request workflow.
- Story 004A task 008 added season history, weekly snapshot, and final snapshot models, migration, and internal snapshot capture services.
- Story 004A task 009 excludes Scryfall `duel_deck` records, verifies non-auth API route exposure, and reconciles season-first documentation/routing.
- Story V2-001 adds DB-backed RBAC with `roles`, `module_permissions`, `role_permissions`, and `user_roles`; shared backend permission helpers/dependencies; Admin role/permission APIs; and local Admin bootstrap catalog sync.
- Story V2-002 adds a local-only seed users command for one test Admin, one test Commissioner, and ten test Members with DB-backed RBAC role assignment.
- Story V2-003 removes active league-focused backend code, compatibility aliases, and stale runtime schema names. Historical migrations remain intact, but the active backend contract is season-first.
- Story V2-004 adds draft/publish/archive lifecycle behavior, Eastern-time season rules, required publish settings, one-current-season conflict checks, capability-driven participant actions, first-week join cutoffs, and permission-backed season lifecycle routes.
- Story V2-008 subtask 035 adds upcoming-season cancellation for published scheduled seasons, with a lifecycle route that detaches audit season references and deletes season-owned invites, participants, schedule/result/playoff, vault, deck, notification, and history rows before deleting the season. Subtask 042 extends the same cancellation path to active current seasons for the Commissioner Dashboard.
- Story V2-008 subtask 036 adds current-user invite accept/decline routes by invite id so authenticated in-app notifications can handle season invites without exposing raw invite tokens.
- Story V2-008 subtask 037 adds backend-backed Create Season default dates so the form can start from the next available reserved-window-safe season start date.
- Profile backend foundation adds dedicated `/profile/me` read/update routes, title assignment tables, current-user avatar upload/retrieval, finalized regular-season/playoff stat aggregation, and local profile schema migration `20260603_0013`.
- Story V2-006 tasks 002-004 add `profile_vault_entries` persistence, current-user `GET`/`PUT /api/v1/profile/me/vault`, explicit `profile_vault.read` / `profile_vault.write` plus `season_vault.read` / `season_vault.write` enforcement, owner-targeted Commissioner/Admin season-vault edits, season-to-profile sync audit metadata, and Alembic revision `20260604_0014`.
- Story V2-007 tasks 002-004 add `profile_decks`, `profile_deck_cards`, `season_decks`, and `season_deck_cards`; current-user `/api/v1/profile/me/decks...` routes; season-scoped `/api/v1/seasons/{season_id}/decks...` routes; exact-printing warning reads; season-owned validation; and one-way season-to-profile export through Alembic revisions `20260604_0015`, `20260605_0016`, and `20260605_0017`.
- PostgreSQL is the durable persistence target.
- Redis is planned for production cache/session infrastructure, but is not required for beta.
- Resend REST API provides beta outbound email when `PSL_EMAIL_PROVIDER=resend`; local/development uses a logged-email fallback that redacts token query values before logging.
- No DBML planning artifact is present in this checkout; current schema documentation is reconciled from SQLAlchemy models, Alembic migrations, and `docs/database/README.md`.
- Local development databases should be migrated to Alembic `head` before running the app or database-backed tests.
- A beta Docker/Compose runtime exists at the repo root. The web image starts Uvicorn only; Compose exposes migration/Admin bootstrap as explicit one-shot services. Full production deployment topology and scheduler startup wiring remain deferred.

## Layout

- `app/main.py` - FastAPI application factory and health endpoint.
- `app/api/` - API route composition, currently including auth, cards, profile, Admin, seasons, and card-pool routers.
- `app/cli/` - local backend operator commands, currently including Admin bootstrap and local seed users.
- `app/core/` - settings and shared error handling.
- `app/db/` - SQLAlchemy base/session setup and Alembic migration environment.
- `app/modules/` - module-oriented domain boundaries, including current Admin, auth, audit, cards, seasons, users, and card-pool handlers/services. Active contracts are season-scoped; V2-003 removed dead league source and compatibility aliases.
- `app/integrations/scryfall/` - backend-owned Scryfall integration.
- `app/jobs/` - approved backend jobs such as Scryfall sync.
- `tests/` - backend tests.

## Tooling

Backend tooling uses Python 3.14, `uv`, `pyproject.toml`, and `uv.lock`.

Dependency lower bounds are set for Python 3.14 compatibility. HTTPX is paired with an explicit `httpcore>=1.0.8` floor because that version fixes a Python 3.14 import issue in HTTP Core.

Commands below are the intended local backend commands. The user has approved Codex to run backend pytest, lint, typecheck, approved migration checks, network checks, and database-write validation when relevant for PSL. Dependency sync, dependency/lockfile updates, production-credential checks, production data checks, Docker checks, role grants, destructive commands, and Git commands still require the relevant task/session approval.

```powershell
uv sync --group dev
uv run alembic upgrade head
uv run python -m app.cli.admin bootstrap-admin-from-env  # initial Admin only
uv run uvicorn app.main:app --reload
uv run pytest -m "not integration"
uv run pytest -m "not integration" --cov=app --cov-branch --cov-report=term-missing
uv run ruff check .
uv run mypy app tests
$requirements = Join-Path $env:TEMP "psl-backend-requirements.txt"
uv export --locked --group dev --no-emit-project --format requirements.txt --output-file $requirements
uv run --with pip-audit python scripts/check_dependency_audit.py --requirements-file $requirements
Remove-Item $requirements
$env:PYTHONPATH='.'; uv run pytest tests/test_admin_bootstrap.py tests/test_auth_api.py tests/test_auth_services.py tests/test_auth_schema.py tests/test_app.py
$env:PYTHONPATH='.'; uv run pytest tests/test_scryfall_sync.py tests/test_card_schema.py tests/test_admin_bootstrap.py tests/test_auth_api.py tests/test_auth_services.py tests/test_auth_schema.py tests/test_app.py
$env:PYTHONPATH='.'; uv run pytest tests/test_admin_scryfall_sync_api.py tests/test_scryfall_sync.py tests/test_card_search_api.py tests/test_card_schema.py tests/test_admin_bootstrap.py tests/test_auth_api.py tests/test_auth_services.py tests/test_auth_schema.py tests/test_app.py
$env:PYTHONPATH='.'; uv run pytest tests/test_season_schema.py
$env:PYTHONPATH='.'; uv run pytest tests/test_season_access_api.py tests/test_season_settings_api.py tests/test_season_commissioner_api.py tests/test_season_participant_api.py tests/test_season_cancellation_api.py tests/test_season_deck_api.py tests/test_season_invites_api.py
$env:PYTHONPATH='.'; uv run pytest tests/test_season_access_api.py tests/test_season_settings_api.py tests/test_season_commissioner_api.py tests/test_season_participant_api.py tests/test_season_cancellation_api.py tests/test_season_deck_api.py tests/test_season_schema.py tests/test_season_lifecycle.py tests/test_season_invites_api.py
$env:PYTHONPATH='.'; uv run pytest tests/test_card_pool_schema.py tests/test_card_pool_api.py
$env:PYTHONPATH='.'; uv run pytest tests/test_card_search_api.py tests/test_season_access_api.py tests/test_season_settings_api.py tests/test_season_commissioner_api.py tests/test_season_participant_api.py tests/test_season_cancellation_api.py tests/test_season_deck_api.py tests/test_card_pool_api.py
$env:UV_CACHE_DIR='uv-cache'; $env:PYTHONPATH='.'; uv run pytest tests/test_rbac_services.py tests/test_admin_rbac_api.py tests/test_auth_services.py tests/test_auth_api.py tests/test_admin_bootstrap.py tests/test_admin_scryfall_sync_api.py
$env:PYTHONPATH='.'; uv run pytest tests/test_local_seed_users.py tests/test_admin_bootstrap.py tests/test_rbac_services.py tests/test_auth_services.py
$env:PYTHONPATH='.'; uv run pytest tests/test_profile_api.py tests/test_profile_schema.py tests/test_profile_services.py tests/test_auth_api.py tests/test_auth_schema.py tests/test_auth_services.py tests/test_app.py
```

### OpenAPI contract artifact

FastAPI and Pydantic schemas are the API source of truth. `scripts/export_openapi.py` builds the app without database access or live services and writes deterministic `backend/openapi.json`.

```powershell
uv run python scripts/export_openapi.py
uv run python scripts/export_openapi.py --check
```

`openapi.json` is generated output. Do not edit it manually. The frontend generator consumes this artifact.

### Real PostgreSQL integration suite

Use a throwaway local PostgreSQL database and isolated schema. Never point this command at production credentials or data. The suite drops its test schema during teardown.

```powershell
$env:PSL_ENVIRONMENT='test'
$env:PSL_DATABASE_URL='postgresql+asyncpg://psl_test:psl_test_password@localhost:5432/psl_integration'
$env:PSL_DATABASE_SCHEMA='psl_integration'
uv run alembic upgrade head
$env:PYTHONPATH='.'; uv run pytest tests/integration -m integration
```

Run commands from the `backend/` directory. Coverage commands write local reports under `backend/coverage/`; CI publishes the terminal summary and uploads HTML, XML, and JSON artifacts. Branch coverage is enabled for backend unit tests, without an enforced threshold until the baseline is reviewed.

## Docker runtime notes

The root `Dockerfile` installs backend dependencies from `pyproject.toml`/`uv.lock`, copies `alembic.ini` and `app/`, and receives the built frontend from the frontend build stage. `app.main:create_app` serves the API under `/api/v1`, `/healthz`, and the built SPA fallback when `/app/frontend/dist/index.html` exists.

The root `compose.yaml` supplies runtime values through explicit `environment:` entries instead of copying `backend/.env`. Required deployment values include `PSL_FRONTEND_BASE_URL`, `PSL_DATABASE_URL`, `PSL_AUTH_RATE_LIMIT_KEY`, `PSL_AUDIT_CORRELATION_KEY`, `PSL_EMAIL_FROM`, and `PSL_RESEND_API_KEY`; optional `PSL_EMAIL_REPLY_TO` reaches the Resend sender when configured. The auth-rate-limit and audit-correlation keys must be identical across web workers, but must be different dedicated secrets. The web image starts Uvicorn only; run the profiled `migrate` service before `PSL`, then run `bootstrap-admin` only when an initial Admin is needed. Avatar files persist via named volume `psl_avatars:/app/data/avatars`.

Use `cd backend; PYTHONPATH=. uv run pytest tests/test_app.py -k "frontend_static"` for focused static-serving regression coverage. Docker build/run, migrations, bootstrap, Scryfall sync, DB writes, and production-credential checks require explicit approval.

The focused Story 001 regression command above covers the backend app skeleton, auth/audit schema tests, auth service tests, auth API/session tests, and local Admin bootstrap tests. The focused Story 002 backend regression commands add Scryfall card schema, Scryfall sync-service, card search API, and Admin sync API coverage. The current backend season commands cover season schema, season create/settings APIs, draft listing/deletion, publish/archive/cancel lifecycle, invite-only participants, commissioner-sent invites, notifications, selected-set browse, capacity checks, token safety, route exposure, and audit metadata checks. The current card-pool focused command covers season card-pool schema, owner/member authorization, selected-set enforcement, quantity validation, finish availability, and safe response/audit behavior.

## Auth Service Foundation

Task 003 introduced internal service modules for:

- Password policy checks, Argon2id hashing, password verification, and rehash checks.
- High-entropy account action token creation and hash-only lookup for email verification and password reset.
- High-entropy session token creation and hash-only lookup/revocation with 14-day expiration.
- Local account email preview helpers for verification and password reset.
- Audit event writing, stable event-name validation, request context hashing, and recursive metadata redaction.

Task 004 exposed these foundations through the first public auth API routes.

## Auth API

Task 004 added these concrete routes under the configured API prefix, currently `/api/v1`:

- `POST /api/v1/auth/register` - creates a pending-verification user, sends a local verification email preview, and returns a user envelope without the raw verification token.
- `POST /api/v1/auth/verify-email` - verifies a valid account action token and returns a user envelope.
- `POST /api/v1/auth/login` - logs in with email-or-username plus password, returns a user envelope, and sets the session cookie.
- `POST /api/v1/auth/logout` - revokes the current session when present and clears the session cookie.
- `GET /api/v1/auth/me` - returns the current authenticated user envelope, including pending-verification state for frontend routing.

The session cookie name defaults to `psl_session`. It is HttpOnly, SameSite=Lax, scoped to `/`, non-Secure only in `local`, `development`, and `test` environments, and Secure outside those environments.

Current auth error codes include `registration_failed`, `password_policy_failed`, `invalid_credentials`, `invalid_or_expired_token`, `unauthenticated`, `account_disabled`, `email_verification_required`, and `validation_error`.

## Profile API

The current profile backend surface adds these current-user routes under `/api/v1/profile`:

- `GET /api/v1/profile/me` - returns the current user's profile aggregate, including assigned titles, selected title, avatar reference, current-season summary, finalized league stats, finalized playoff stats, and the current placeholder-safe Vault summary.
- `GET /api/v1/profile/me/vault` - returns the current user's saved profile vault with owner metadata, exact card-printing identity, personal quantity, season-floor quantity, and effective total quantity.
- `PUT /api/v1/profile/me/vault` - replaces the current user's saved profile vault through an explicit all-or-nothing save payload keyed by exact card printing.
- `PATCH /api/v1/profile/me` - updates the current user's username and/or selected title.
- `PUT /api/v1/profile/me/avatar` - uploads the current user's custom avatar as image bytes with `image/png`, `image/jpeg`, or `image/webp` content type; accepted images are decoded and deterministically re-encoded server-side with display metadata stripped, EXIF orientation applied, and animation rejected.
- `DELETE /api/v1/profile/me/avatar` - removes the current user's custom avatar and falls back to the default frontend avatar treatment.
- `GET /api/v1/profile/me/avatar` - returns the current user's stored avatar image with authenticated access.

The 5 MB avatar limit applies to uploaded request bytes before normalization; server-generated output remains bounded by the existing pixel-dimension and decoder protections.

Story V2-006 keeps `/vault` as the user's long-lived main collection. `GET/PUT /profile/me/vault` expose explicit saved-vault reads and writes keyed by exact card printing, with separate `personal_quantity` and `season_floor_quantity` values plus audit coverage on save success and save failure.

The current `/api/v1/profile/me` aggregate still reports `vault_summary.decks_created = 0`; Task 002 intentionally left `backend/app/modules/profile/services.py` outside its approved source scope, so persisted deck counts are not yet reflected in that summary.

## Deck API

The current deck backend surface adds these profile-deck routes under `/api/v1/profile/me/decks`:

- `GET /api/v1/profile/me/decks`
- `POST /api/v1/profile/me/decks`
- `PUT /api/v1/profile/me/decks/reorder`
- `POST /api/v1/profile/me/decks/{deck_id}/copy`
- `GET /api/v1/profile/me/decks/{deck_id}`
- `PUT /api/v1/profile/me/decks/{deck_id}/cards`
- `DELETE /api/v1/profile/me/decks/{deck_id}`

It also adds these season-deck routes under `/api/v1/seasons/{season_id}/decks`:

- `POST /api/v1/seasons/{season_id}/decks`
- `PUT /api/v1/seasons/{season_id}/decks/reorder`
- `GET /api/v1/seasons/{season_id}/decks/{owner_user_id}`
- `GET /api/v1/seasons/{season_id}/decks/{owner_user_id}/{deck_id}`
- `PUT /api/v1/seasons/{season_id}/decks/{deck_id}/cards`
- `POST /api/v1/seasons/{season_id}/decks/{deck_id}/copy`
- `POST /api/v1/seasons/{season_id}/decks/{deck_id}/export`
- `DELETE /api/v1/seasons/{season_id}/decks/{deck_id}`

Verified current behavior:

- Profile-deck warnings derive from the last saved profile-vault state and preserve exact selected printings beneath grouped UI stacks.
- Season-deck validation uses season settings and season-owned cards rather than profile-deck rules alone.
- Season-deck export is explicit one-way current-user copy into profile decks; live reverse sync is not implemented.
- Backend authorization remains explicit through `profile_decks.*` and `season_decks.*` permissions plus service-level season/ownership checks.

Profile usernames preserve the player's chosen casing for display, remain case-insensitive for login/uniqueness, allow only letters/numbers/underscores/hyphens, and block reserved `admin`/`commissioner` substrings for public registration/profile edits. The local demo seed command remains available for the existing lower-case local role accounts.

Auth throttling uses PostgreSQL-backed atomic fixed-window counters for validated `register`, `verify-email`, `login`, password-reset, and password-change requests. Every production-like web worker must share the PostgreSQL database and `PSL_AUTH_RATE_LIMIT_KEY`; local/development/test environments may use their local fallback. The fixed-window boundary tradeoff is intentional for these low-volume endpoints: requests immediately before and after expiry can receive separate budgets. Overlong or malformed `X-Request-ID` headers are replaced with a bounded generated request ID before error reflection or audit storage. Usernames are checked for declared length after trim/casefold normalization.

## Admin Bootstrap Command

Task 005 added a local-only operator command to grant the protected Admin role to an existing user by email address or username. Story V2-001 updates it to sync the RBAC catalog before granting `admin`. This is not exposed through a public API route and does not create users, passwords, or secrets.

Run from the `backend/` directory:

```powershell
uv run python -m app.cli.admin grant-admin --identifier <email-or-username>
```

The command requires `PSL_DATABASE_URL` to point at the intended local database and writes or restores a `user_roles` assignment for the protected `admin` role plus an `admin.bootstrap_role_grant` audit event. It prints only a safe success, already-present, or not-found message and does not echo the supplied identifier.

## Local Seed Users Command

Story V2-002 added a local-only operator command to create or reconcile demo users and RBAC roles for local development role testing. This command is not exposed through a public API route and is not a migration or production seed path.

Run from the `backend/` directory:

```powershell
uv run python -m app.cli.admin seed-local-users --confirm-local-seed
```

The command is allowed only when `PSL_ENVIRONMENT` resolves to `local`, `development`, or `test`, and it refuses to run without `--confirm-local-seed`. It checks those guards before prompting once with hidden input for a shared throwaway local password. Do not place the seed password in command arguments, `.env*`, docs, logs, migrations, tests, or committed files.

The command creates or reconciles deterministic non-secret local accounts using `example.test` identifiers: `psl_admin`, `psl_commissioner`, and `psl_member_01` through `psl_member_10`. Seeded users are active and email-verified for immediate local login. Admin receives `admin` plus `member`, Commissioner receives `commissioner` plus `member`, and Members receive `member`. Repeated runs update matching seed accounts and restore missing expected roles without removing unexpected extra roles; split email/username conflicts fail safely and roll back.

## RBAC Roles and Permissions

Story V2-001 replaced the old global-role persistence table with DB-backed RBAC:

- `roles` stores built-in and custom role metadata. Protected roles are `admin` and `member`; `commissioner` is a global Admin-assigned role but is removable/recreatable like custom roles.
- `module_permissions` stores developer-controlled permission catalog rows such as `scryfall_sync.read`, `season_settings.write`, and per-module wildcard rows such as `season_settings.*`.
- `role_permissions` stores role-to-permission grants with revoke metadata.
- `user_roles` stores user-to-role grants with revoke metadata.

`backend/app/modules/auth/rbac.py` owns catalog sync, default role grants, effective role/permission loading, exact permission matching, `{module}.write` implies `{module}.read`, and `{module}.*` wildcard matching. `/auth/me`, login, and email verification responses expose assigned `roles` and flat effective `permissions`; `global_roles` remains only as compatibility for older Admin checks until later cleanup.

Verified active users receive the protected `member` role after email verification. Login can repair missing `member` assignments for active verified legacy users with audit. Admin bootstrap runs catalog sync before granting protected `admin`.

`backend/app/modules/auth/dependencies.py` exposes `require_permission("<permission>")` for module routes such as season lifecycle actions. The protected `admin` role satisfies these permission dependencies even when the current session has no flat effective-permission entries, matching Admin as the backend superuser path. RBAC grants action capability only; ownership, season participation, season status, and explicit Admin override behavior remain service-level checks.

## Admin RBAC API

Story V2-001 added Admin-only routes under `/api/v1/admin/rbac`:

- `GET /api/v1/admin/rbac/roles`
- `GET /api/v1/admin/rbac/permissions`
- `POST /api/v1/admin/rbac/roles`
- `DELETE /api/v1/admin/rbac/roles/{role_slug}`
- `POST /api/v1/admin/rbac/roles/{role_slug}/permissions`
- `DELETE /api/v1/admin/rbac/roles/{role_slug}/permissions/{permission_key}`
- `GET /api/v1/admin/rbac/users/{user_id}/roles`
- `POST /api/v1/admin/rbac/users/{user_id}/roles`
- `DELETE /api/v1/admin/rbac/users/{user_id}/roles/{role_slug}`

These routes require the protected `admin` role. They can create custom roles, soft-delete non-protected roles, grant/revoke assignable non-wildcard permissions, and grant/revoke non-protected user roles. They block protected `admin`/`member` user-role mutation, protected `admin` permission removal, wildcard grants, and admin-only/non-assignable permission grants. Mutations write `role.*` audit events with safe metadata and return refreshed post-mutation role/user-role state so callers do not rely on partial changed-only responses.

## Scryfall Persistence and Sync

Story 002 task 001 added these PostgreSQL-backed SQLAlchemy models:

- `ScryfallSet` for stored Scryfall set metadata.
- `CardPrinting` for exact Scryfall card printings and finish/version metadata.
- `ScryfallSyncRun` for sync status, counts, timing, started-by user, metadata, and safe error summaries.

Alembic revision `20260524_0002` creates `scryfall_sets`, `card_printings`, `scryfall_sync_runs`, and enum `sync_run_status`. It includes Scryfall ID uniqueness, set-code uniqueness, card-to-set foreign keys, search/linking indexes, sync-run indexes, and non-negative count checks.

Story 002 task 002 added the backend-owned Scryfall sync service:

- `ScryfallClient.fetch_sets()` requests `/sets`.
- `ScryfallClient.iter_default_cards()` follows the `default_cards` bulk descriptor download flow and streams card records from the described JSON payload. `ScryfallClient.fetch_default_cards()` remains a list-returning helper for callers that explicitly need materialized card data.
- HTTP requests retry transient failures for up to three total attempts.
- `sync_scryfall_cards()` filters allowed paper/playable records, excludes non-beta set types including `alchemy`, `draft_innovation`, `duel_deck`, `funny`, `memorabilia`, `minigame`, `promo`, and `token`, maps Scryfall fields, upserts sets/cards by Scryfall ID, processes card records in bounded batches with progress commits, preserves existing records on partial failure, records safe status/count/error metadata, and holds a fixed-key PostgreSQL session-level advisory lock for the full sync.
- `run_scryfall_sync_job()` acquires that lock on a dedicated connection before requesting provider data, so multiple workers cannot download or mutate the same bulk sync concurrently. Manual conflicts return HTTP 409; scheduled conflicts are logged as skipped. Lock acquisition failures return a safe HTTP 503 for manual requests and never start provider work.
- `add_daily_scryfall_sync_job()` provides the scheduler registration boundary; its local `max_instances=1` setting is only an optimization because PostgreSQL is the concurrency authority.

Scheduler startup wiring and cache invalidation implementation remain separate pending work. The frontend Admin sync screen exists as of Story 002 task 004.

## Card Search API

Story 002 task 003 added authenticated verified-user card and set search routes under the configured API prefix, currently `/api/v1`:

- `GET /api/v1/cards/search` - searches locally stored allowed Scryfall card printings with optional `q`, `set`, `sets`, `colors`, `rarity`, `mana_value`, `order`, `limit`, and `offset` filters. Blank search is valid and defaults to A-Z browsing.
- `GET /api/v1/cards/sets/search?q=<query>&limit=<limit>&offset=<offset>` - searches locally stored allowed Scryfall sets.

Both routes require a verified authenticated user and return safe DTOs only. They do not expose raw Scryfall IDs, provider payloads, sync metadata, credentials, or internal search fields.

Story 004A task 005 moved selected-set browse to season scope while keeping the same safe card DTO shape:

- `GET /api/v1/seasons/{season_id}/selected-set/cards?q=<optional-query>&limit=<limit>&offset=<offset>` - searches locally stored allowed Scryfall card printings restricted to the season's selected set.

This route requires a verified authenticated active season participant or global Admin. Non-participants receive the same not-found style response used for participant-only season data. It never calls Scryfall directly and does not expose raw Scryfall IDs, provider payloads, sync metadata, credentials, invite data, or unrelated account data.

## Admin Scryfall Sync API

Story 002 task 004 blocker resolution added Admin-only Scryfall sync status/control routes under the configured API prefix, currently `/api/v1`:

- `GET /api/v1/admin/scryfall-sync` - probes the shared PostgreSQL advisory lock and returns whether a distributed sync is running, plus the latest safe sync-run status/count/error summary when one exists.
- `POST /api/v1/admin/scryfall-sync` - triggers the approved manual Scryfall sync path and returns the resulting safe sync-run summary.

These routes require a verified authenticated user with the protected `admin` role. The current frontend gates the route and control with effective permissions (`scryfall_sync.read` and `scryfall_sync.write`) as UX support, but backend authorization remains authoritative. Non-Admin users receive `admin_required`; unauthenticated users receive `unauthenticated`. If a sync is already running, the manual trigger returns `scryfall_sync_already_running` with HTTP 409. If PostgreSQL cannot confirm lock ownership, it returns `scryfall_sync_lock_unavailable` with HTTP 503 and does not contact Scryfall. Scheduled overlap is an expected skipped outcome, not an unbounded wait.

The response intentionally omits raw provider payloads, sync metadata JSON, Scryfall credentials, session data, and internal error details. The manual trigger uses the backend-owned Scryfall client; the browser never receives Scryfall credentials.

The advisory lock key is fixed at `16001016` and is scoped to the shared PostgreSQL database. It is held on a dedicated connection through all sync commits and released on success, failure, or cancellation. A failed unlock invalidates that connection so a pooled connection cannot retain the lock.

## Season Persistence

Story 004A task 005 moved the active competitive model to season scope and added these PostgreSQL-backed SQLAlchemy models:

- `Season` for season settings, selected Scryfall set, season/playoff dates, capacity, deck settings, week-start configuration, business timezone, regular-season finalization fields, and archive state.
- `SeasonParticipant` for season-scoped member and commissioner roles.
- `SeasonInvite` for commissioner-sent existing-user invites with hash-only invite token storage, expiration, lifecycle timestamps, and a pending-invite uniqueness index per season/invitee.
- `Notification` for per-user in-app notifications with safe JSON metadata and optional season, actor, and resource references.

Alembic revision `20260528_0005` renames the earlier league tables and constraints into the active season tables and updates foreign-key scope from `league_id` to `season_id`. Revision `20260528_0006` adds season history, weekly snapshot, and final snapshot tables. Revision `20260530_0008` removes stale league-shaped runtime constraint names and the obsolete notification enum label left by the historical migration chain. Revision `20260531_0009` makes season setup fields nullable for drafts and adds lifecycle, publish/archive, and finalization metadata used by V2-004. Revision `20260624_0018` adds per-season pack settings. Revision `20260625_0019` removes active season descriptions, visibility, join policy, and join-request tables/enums so current seasons are invite-only. Revision `20260625_0020` adds secondary deck set and pack settings. Revision `20260625_0021` adds the commissioner-member counting flag.

## Season APIs, Invites, and Notifications

Story 004A task 005 added active season routes under the configured API prefix, currently `/api/v1`:

- `POST /api/v1/seasons` - creates a draft season for a verified user with `season_settings.write` and makes the creator a commissioner.
- `GET /api/v1/seasons/defaults/create` - returns the next available default season start date for Create Season using reserved lifecycle windows.
- `GET /api/v1/seasons/drafts` - returns the current commissioner's unpublished drafts.
- `GET /api/v1/seasons/commissioner/upcoming` - returns the current commissioner's published scheduled seasons for the Upcoming Seasons page.
- `GET /api/v1/seasons/{season_id}` - returns participant/Admin season detail.
- `PUT /api/v1/seasons/{season_id}/settings` - updates season settings for commissioners/Admins.
- `DELETE /api/v1/seasons/{season_id}/draft` - deletes an unpublished draft for its commissioner or an Admin.
- `POST /api/v1/seasons/{season_id}/publish` - publishes a draft season when required settings are complete and no draft/scheduled/active/completed lifecycle conflict exists.
- `POST /api/v1/seasons/{season_id}/archive` - archives a season after the playoff end date when archive hooks allow it.
- `POST /api/v1/seasons/{season_id}/cancel` - cancels and deletes a published scheduled or active current season for its commissioner or an Admin.
- `GET /api/v1/seasons/{season_id}/participants` - returns season participants to participants/Admins.
- `DELETE /api/v1/seasons/{season_id}/participants/{participant_user_id}` - removes a non-commissioner participant for commissioners/Admins.
- `GET /api/v1/seasons/{season_id}/invites/search` - lets season commissioners/Admins search active users by username/display name while returning username-only invite candidate rows and current invite status.
- `POST /api/v1/seasons/{season_id}/invites` - sends an existing-user invite for commissioners/Admins.
- `POST /api/v1/seasons/{season_id}/invites/{invite_id}/cancel` - cancels a pending season invite for commissioners/Admins.
- `POST /api/v1/seasons/invites/accept` - accepts an authenticated invitee request-body token.
- `POST /api/v1/seasons/invites/decline` - declines an authenticated invitee request-body token.
- `POST /api/v1/seasons/invites/{invite_id}/accept` - accepts a pending invite for the authenticated invitee without a token body.
- `POST /api/v1/seasons/invites/{invite_id}/decline` - declines a pending invite for the authenticated invitee without a token body.
- `GET /api/v1/seasons/notifications` - returns the current user's notifications. Season invite notifications include `invite_actionable`, which is false once the invite has expired or closed.
- `POST /api/v1/seasons/notifications/{notification_id}/read` - marks one current-user notification read.
- `POST /api/v1/seasons/notifications/{notification_id}/archive` - archives one current-user notification.

Full season detail and participant lists are restricted to active season participants and Admins. Settings and invite/participant-management writes require a season commissioner or global Admin. Season create, draft deletion, publish, archive, and cancel routes also require the appropriate RBAC permission (`season_settings.write` or `season_lifecycle.write`) before service-level ownership/Admin checks run.

Draft seasons can be saved with incomplete setup fields. Start dates cannot be before the current `America/New_York` business date, playoff start must be after regular season end, and completed lifecycle windows cannot overlap existing draft, scheduled, active, or completed seasons from season start through playoff end plus the one-week archive grace window. Publishing requires a selected Magic set, start date, regular season end date, week start day, and playoff settings. V2-004 enforces PSL rules in `America/New_York`; future member timezone preferences are display-only and not implemented yet. Selected set and date mutability are restricted after publish or after the relevant dates pass. Playoff end date is derived from playoff start date and power-of-two playoff slots when needed. Effective lifecycle state is date-driven and can report scheduled, active, pre-playoffs, playoffs, archive-ready, archive-overdue, or archived behavior without adding a background scheduler. Scheduled upcoming seasons and active current seasons can be canceled; cancellation is final, releases members and pending invites by deleting the season-owned rows, detaches audit log season references, and deletes the season.

Participants and pending invitations are returned with capability/action metadata. Participation is invite-only through commissioner-sent invites, and pending invites can be canceled before the invitee accepts or declines. Participant removal is limited to the pre-start window in V2-004; post-start removal remains future scheduling work.

Account action and invite tokens are generated as high-entropy raw tokens and stored only as `sha256:` hashes. Raw account verification tokens are not returned in auth API responses, and raw invite tokens are not returned in API responses, notification metadata, or audit metadata. Email-link invite accept/decline still uses the token body route, while in-app notification accept/decline uses the notification's invite resource id plus the authenticated invitee. Local account-action and season-invite email preview logging redacts the `token=` query value before writing standard logs. The default local preview sender is allowed only in `local`, `development`, and `test` environments; production-like environments must configure a real sender before email delivery can proceed.

Low-entropy audit correlation values such as IP addresses and user agents are stored as purpose-separated `hmac-sha256:` values using the dedicated `PSL_AUDIT_CORRELATION_KEY`. Production-like replicas must share this key across workers and restarts; local, development, and test settings generate an ephemeral per-settings-instance key when persistence is unnecessary. Session/token signing and authentication rate-limit keys remain separate. Rotating the audit key starts a new correlation domain: existing hashes remain stored, but old and new audit entries cannot be correlated by recomputing hashes after rotation. The application does not dual-hash during rotation, and the key must never appear in logs, diagnostics, exceptions, or persisted audit metadata.

Invite send and invite acceptance paths lock the season row before capacity-sensitive counts. New invites are blocked when active participants plus pending invites reach the participant limit, and acceptance fails with commissioner notification if capacity fills before the invitee accepts.

## Season Vault and Card Pool API

Story 004A task 005 moved card-pool persistence and routes to season scope under the configured API prefix, currently `/api/v1`:

- `PUT /api/v1/seasons/{season_id}/card-pool/entries` - lets a verified active season participant set their own non-negative quantity for a card printing and finish from the season's selected set or additional sets, and lets permitted Commissioner/Admin tooling target `owner_user_id` for elevated season-vault edits.
- `GET /api/v1/seasons/{season_id}/card-pools/{owner_user_id}` - lets permitted participants, Commissioners, and Admins read a season-vault view for an active season participant.

Season-card-pool entries remain keyed by season, owner user, card printing, and finish. Updates reject cards outside the season's selected and additional sets, inactive/non-participant owners, negative quantities, and finishes not available on the selected card printing. Story V2-006 season-vault writes also synchronize protected season-floor quantities into shared `profile_vault_entries`, record elevated-edit and profile-sync audit metadata, and preserve selected- and additional-set enforcement plus explicit RBAC checks. Responses return safe card/set display fields and quantities only; they do not expose emails, passwords, raw Scryfall IDs, provider payloads, sync metadata, credentials, invite tokens, or unrelated account data.

Profile-wide saved-vault behavior is implemented through Story V2-006, and profile/season deck persistence plus deck validation are implemented through Story V2-007. Pack rewards and physical-card verification remain out of scope for the current backend surface. Story 004A task 006, Story V2-006 task 005, and Story V2-007 task 005 added the active frontend controls for these APIs.

## Configuration

Settings are read from environment variables with the `PSL_` prefix. In `local`, `development`, and `test` environments, the backend also loads the ignored local `backend/.env` file automatically. Process environment variables take precedence over `backend/.env`. Production-like environments must provide configuration through the process environment and do not load the local `.env` file.

- `PSL_DATABASE_URL` - required for database sessions and Alembic commands.
- `PSL_DATABASE_SCHEMA` - PostgreSQL schema for application tables and Alembic migrations; defaults to `psl`, must be a valid identifier, and is applied through runtime and migration `search_path` setup.
- `PSL_DEBUG` - enables FastAPI debug mode when set truthy.
- `PSL_SQL_ECHO` - enables SQLAlchemy SQL echo when set truthy.
- `PSL_ENVIRONMENT` - controls environment-sensitive behavior such as Secure cookie handling.
- `PSL_API_V1_PREFIX` - overrides the default `/api/v1` API prefix.
- `PSL_FRONTEND_BASE_URL` - base URL used for local account action links such as email verification.
- `PSL_SESSION_COOKIE_NAME` - overrides the default `psl_session` session cookie name.
- `PSL_AUTH_RATE_LIMIT_MAX_ATTEMPTS` - maximum attempts per endpoint/client key in one fixed window; defaults to `10`.
- `PSL_AUTH_RATE_LIMIT_WINDOW_SECONDS` - PostgreSQL counter window length; defaults to `60` seconds.
- `PSL_AUTH_RATE_LIMIT_KEY` - stable secret-manager value used to HMAC client keys consistently across workers; required in production-like environments.
- `PSL_AUDIT_CORRELATION_KEY` - dedicated stable secret-manager value used to HMAC persisted audit IP/user-agent correlation values; required in production-like environments and kept separate from auth/session/token secrets.
- `PSL_PROFILE_AVATAR_STORAGE_DIR` - avatar storage directory; the Dockerfile defaults it to `/app/data/avatars`, matching the Compose volume target.
- `PSL_SCRYFALL_SYNC_MODE` - `manual` or reserved `worker` sync mode; beta defaults to `manual`.
- `PSL_EMAIL_PROVIDER` - `local` preview or `resend` delivery provider.
- `PSL_EMAIL_FROM` - sender address for production-like delivery.
- `PSL_EMAIL_REPLY_TO` - optional reply-to address passed to Resend.
- `PSL_RESEND_API_KEY` - runtime-supplied Resend API key; never commit it.
- `PSL_BOOTSTRAP_ADMIN_EMAIL`, `PSL_BOOTSTRAP_ADMIN_USERNAME`, `PSL_BOOTSTRAP_ADMIN_PASSWORD`, `PSL_BOOTSTRAP_ADMIN_DISPLAY_NAME` - optional runtime values for the profiled Admin bootstrap command.
- `FORWARDED_ALLOW_IPS` - Uvicorn trusted proxy address/network; Compose requires it and it is not a Pydantic `PSL_` setting.
- `PSL_LOCAL_PLAYTEST_PASSWORD` - local-only shared password reference for the fake playtest users created for Story 004A walkthrough testing.

The beta template and Compose contract are checked against Pydantic settings. The only Pydantic settings intentionally absent from the beta template are default-only `PSL_APP_NAME` and Dockerfile-supplied `PSL_PROFILE_AVATAR_STORAGE_DIR`.

For local development, `backend/.env` may define `PSL_DATABASE_URL` and local walkthrough-only values such as `PSL_LOCAL_PLAYTEST_PASSWORD`. Keep real credential values local and out of docs. The V2-002 seed users command prompts for its password at runtime and does not require or document a password environment variable. Backend app startup and Alembic commands load this file automatically when `PSL_ENVIRONMENT` is unset or set to `local`, `development`, or `test`.

Refined beta backend scope:

- Email-or-username password auth, required email verification, password reset, disabled-account enforcement, and PostgreSQL-stored opaque session hashes.
- Verification tokens expire after 1 hour, Admin account invite links after 7 days, and password reset tokens after 15 minutes.
- Session cookies use HttpOnly, SameSite=Lax, 14-day normal expiration, Secure in production HTTPS, and a localhost non-Secure development exception.
- Logout revokes the current session; password reset or password change revokes all sessions.
- Password policy is 8-128 characters, accepts high-entropy passphrases without composition requirements, and uses Argon2id hashes, generic login errors, PostgreSQL-backed fixed-window throttling for auth endpoints, fail-closed limiter unavailability behavior, and common-password/context/pattern checks.
- Admin support for marking email verified and resending verification emails.
- Admin season creation, participant-only season pages, commissioner settings, commissioner-sent invites, and invite-only participation.
- Draft publish/archive lifecycle behavior with one-current-season conflict checks, Eastern-time week boundaries, and first-week join cutoffs.
- In-app notifications for invites, invite outcomes, disputes, and reminders.
- First-class Scryfall set/card storage with Admin manual sync and once-daily scheduled sync, one-sync-at-a-time coordination, transient retry/backoff up to 3 attempts, safe status/errors, partial-failure preservation of existing data, and successful-sync cache namespace invalidation if caching exists.
- Season-scoped player card pools instead of a beta profile-wide card vault. Owners can update only their own quantities for cards in the season's selected or additional sets, participants/Admins can browse the season selected set, participants/Admins can view safe pool data, and Story 004A frontend work added quantity/view controls.
- Season-scoped decks, up to 5 non-archived decks per user per season, with deck minimum and optional max-copies-per-card validation by card identity/oracle ID.
- Commissioner manual scheduling and randomized round-robin generation into weekly round windows after `season_start_date`, with `week_start_day` defaulting to Saturday and optional agreed `scheduled_at`.
- Two-stage player match result submissions, auto-confirmation when submissions match, and commissioner dispute resolution.
- Best-of-3 single-elimination playoffs with `playoff_slots`, seeding from finalized regular-season standings, draft bracket review/edit, finalization lock, and Admin override after finalization.
- Standings derived from confirmed or commissioner-resolved best-of-3 match results.
- Season participant and user profile W-L records or derived views for regular-season and playoff records.
- System-wide audit logging for auth, account, role, season, invite, schedule, result, dispute, deck/card-pool, Scryfall sync, email-support, and Admin actions. Security-sensitive audit write failure fails the user action closed.
- DB-backed RBAC roles and permissions for Admin, Commissioner, Member, and custom roles, with backend-authoritative permission checks and frontend gates used only for user experience.

Not approved yet:

- Additional backend implementation outside an approved task session.
- Backend dependency, package, or lockfile changes outside an approved task session.
- Production runtime configuration files.
- Schema outside the approved auth/audit, Scryfall persistence, season persistence/lifecycle, season card-pool, and season snapshot/history migration slices.
- Scheduler wiring or additional non-auth domain tests outside approved task scope.
- Public Admin bootstrap endpoints, hardcoded Admin credentials, or committed bootstrap secrets.

## Recent Validation

Task 008 reran the focused backend Story 001 regression set:

```powershell
$env:PYTHONPATH='.'; uv run pytest tests/test_admin_bootstrap.py tests/test_auth_api.py tests/test_auth_services.py tests/test_auth_schema.py tests/test_app.py
```

Result: 35 passed, with 1 known Starlette/FastAPI deprecation warning about the deprecated `HTTP_422_UNPROCESSABLE_ENTITY` status constant.

Story 002 task 001 validation:

```powershell
$env:PYTHONPATH='.'; uv run pytest tests/test_card_schema.py
```

Result: 4 passed. The local development database was upgraded to `20260524_0002`; `alembic current` reported `20260524_0002 (head)`, and `alembic check` found no new upgrade operations.

Story 002 task 002 validation:

```powershell
$env:PYTHONPATH='.'; uv run pytest tests/test_scryfall_sync.py
$env:PYTHONPATH='.'; uv run pytest tests/test_scryfall_sync.py tests/test_card_schema.py
$env:PYTHONPATH='.'; uv run pytest tests/test_scryfall_sync.py tests/test_card_schema.py tests/test_admin_bootstrap.py tests/test_auth_api.py tests/test_auth_services.py tests/test_auth_schema.py tests/test_app.py
```

Results: 9 passed, 13 passed, then 48 passed with the known Starlette/FastAPI 422 deprecation warning. An approved live Scryfall metadata check confirmed `/sets` and `/bulk-data/default-cards` descriptor shape without downloading the large bulk card file.

Story 002 task 003 validation:

```powershell
$env:PYTHONPATH='.'; uv run pytest tests/test_card_search_api.py
$env:PYTHONPATH='.'; uv run pytest tests/test_card_search_api.py tests/test_scryfall_sync.py tests/test_card_schema.py
$env:PYTHONPATH='.'; uv run pytest tests/test_card_search_api.py tests/test_scryfall_sync.py tests/test_card_schema.py tests/test_admin_bootstrap.py tests/test_auth_api.py tests/test_auth_services.py tests/test_auth_schema.py tests/test_app.py
```

Results: 5 passed, 18 passed, then 53 passed with the known Starlette/FastAPI 422 deprecation warning.

Story 002 task 004 Admin sync API validation:

```powershell
$env:PYTHONPATH='.'; uv run pytest tests/test_admin_scryfall_sync_api.py
$env:PYTHONPATH='.'; uv run pytest tests/test_admin_scryfall_sync_api.py tests/test_scryfall_sync.py tests/test_card_search_api.py tests/test_card_schema.py tests/test_admin_bootstrap.py tests/test_auth_api.py tests/test_auth_services.py tests/test_auth_schema.py tests/test_app.py
```

Results: 6 passed, then 59 passed with the known Starlette/FastAPI 422 deprecation warning.

Story 002 task 005 closeout validation:

```powershell
$env:PYTHONPATH='.'; uv run pytest
```

Result: 59 passed, with the known Starlette/FastAPI 422 deprecation warning.

The approved live Scryfall metadata check confirmed `/sets` returns a `list` object with 1041 set records and `/bulk-data/default-cards` returns a `default_cards` descriptor with a `download_uri`; the large bulk card file was not downloaded. The approved local DB check reported Alembic `current` as `20260524_0002 (head)`, and `alembic check` found no new upgrade operations.

Story 003 validation is historical. At the time, the earlier competitive schema/API/invite tests and full backend pytest passed with the known Starlette/FastAPI 422 deprecation warning, and the local database was upgraded to `20260525_0003`. Those historical test files and active league source were later superseded by Story 004A season-first work and removed during V2-003 cleanup; use current season-focused tests for active validation.

Frontend typecheck/build, Docker checks, production-credential checks, full Scryfall bulk import/performance validation, live Admin bootstrap/manual Scryfall sync execution, and additional Alembic/database checks were not run during the historical Story 003 closeout.

Story 003A task 003 auth/request hardening validation:

```powershell
$env:PYTHONPATH='.'; uv run pytest tests/test_auth_schema.py tests/test_auth_services.py tests/test_auth_api.py tests/test_app.py
$env:PYTHONPATH='.'; uv run pytest
```

Results: focused auth/request hardening tests passed with 45 tests and 1 known Starlette/FastAPI 422 deprecation warning. Full backend pytest passed with 95 tests and the same known warning. Backend Ruff, mypy, Alembic/database checks, frontend checks, Docker checks, production-credential checks, networked checks, and Git commands were not run for task 003.

Story 003A task 005 remediation closeout validation:

```powershell
$env:PYTHONPATH='.'; uv run pytest
uv run ruff check .
$env:PYTHONPATH='.'; uv run mypy app tests
```

Results: full backend pytest passed with 95 tests and 1 known Starlette/FastAPI 422 deprecation warning. Ruff passed. Mypy passed with no issues in 55 source files. Alembic/database checks, Docker checks, production-credential checks, networked checks, and Git commands were not run.

Story 004 validation is historical. At the time, the earlier card-pool schema/API, selected-set browse, and card-pool regression checks passed; Ruff, mypy, and full backend pytest passed where run; and the local database was upgraded to `20260525_0004`. Those earlier competitive-route tests were later superseded by Story 004A season-first coverage and V2-003 cleanup. Use current season/card-pool tests for active validation.

Story 004A task 002 Scryfall sync local data prep validation:

```powershell
$env:PYTHONPATH='.'; uv run pytest tests/test_scryfall_sync.py
$env:PYTHONPATH='.'; uv run pytest tests/test_admin_scryfall_sync_api.py tests/test_card_search_api.py tests/test_scryfall_sync.py tests/test_card_schema.py
uv run ruff check .
$env:PYTHONPATH='.'; uv run mypy app tests
```

Results: focused sync tests passed with 11 tests; focused Scryfall/Admin/card regression passed with 31 tests; Ruff passed; mypy passed with no issues in 63 source files. The approved live local Scryfall import succeeded with 1,041 sets seen, 637 sets upserted, 114,239 cards seen, 93,404 cards upserted, and no failed records. Local database verification reported 637 sets, 93,404 card printings, and 2 sync-run records. Eight verified local fake users were created for user walkthrough testing.

Story 004A task 003 playtest env and Scryfall set cleanup validation:

```powershell
$env:PYTHONPATH='.'; $env:UV_CACHE_DIR='uv-cache'; uv run pytest tests/test_scryfall_sync.py
$env:PYTHONPATH='.'; $env:UV_CACHE_DIR='uv-cache'; uv run pytest tests/test_admin_scryfall_sync_api.py tests/test_card_search_api.py tests/test_scryfall_sync.py tests/test_card_schema.py
uv run ruff check .
$env:PYTHONPATH='.'; uv run mypy app tests
```

Results: focused sync tests passed with 12 tests; focused Scryfall/Admin/card regression passed with 32 tests; Ruff passed; mypy passed with no issues in 63 source files. Local database verification reported zero remaining `promo` or `draft_innovation` sets/cards, 324 total Scryfall sets, and 77,294 total card printings.

Story 004A task 009 season-pivot cleanup verification:

```powershell
$env:PYTHONPATH='.'; $env:UV_CACHE_DIR='uv-cache'; uv run pytest tests/test_scryfall_sync.py tests/test_app.py
```

Results: the new RED check first failed because `duel_deck` was still accepted by the sync filter. After adding `duel_deck` to the disallowed set types, the focused sync/route-exposure regression passed with 17 tests. The route-exposure regression verifies all mounted non-auth `/api/v1/*` routes require the verified-user or Admin dependency; auth endpoints remain the only intentionally unauthenticated API surface at this stage.

Story V2-001 RBAC validation/docs closeout:

```powershell
$env:UV_CACHE_DIR='uv-cache'; $env:PYTHONPATH='.'; uv run pytest tests/test_rbac_services.py tests/test_admin_rbac_api.py tests/test_auth_services.py tests/test_auth_api.py tests/test_admin_bootstrap.py tests/test_admin_scryfall_sync_api.py
$env:UV_CACHE_DIR='uv-cache'; $env:PYTHONPATH='.'; uv run alembic current
$env:UV_CACHE_DIR='uv-cache'; $env:PYTHONPATH='.'; uv run alembic check
```

Results: focused RBAC/auth/Admin tests passed with 67 tests and 1 known Starlette/FastAPI 422 deprecation warning. Alembic `current` reported `20260530_0007 (head)`, and Alembic `check` found no new upgrade operations.

Story V2-002 local seed users validation/docs closeout:

```powershell
$env:PYTHONPATH='.'; uv run pytest tests/test_local_seed_users.py tests/test_admin_bootstrap.py tests/test_rbac_services.py tests/test_auth_services.py
$env:UV_CACHE_DIR='uv-cache'; $env:PYTHONPATH='.'; uv run ruff check app tests
$env:UV_CACHE_DIR='uv-cache'; $env:PYTHONPATH='.'; uv run mypy app tests
```

Results: focused seed/Admin/RBAC/auth tests passed with 36 tests, Ruff passed, and mypy passed with no issues in 78 source files. A scoped no-secret scan of the changed seed command, tests, documentation, and workflow handoff files returned no matches. The live local DB seed command smoke check was skipped because the approval did not explicitly include the interactive database-writing command.

Story V2-003 season-only cleanup validation/docs closeout:

```powershell
$env:UV_CACHE_DIR='uv-cache'; $env:PYTHONPATH='.'; uv run alembic current
$env:UV_CACHE_DIR='uv-cache'; $env:PYTHONPATH='.'; uv run alembic check
$env:PYTHONPATH='.'; uv run pytest tests/test_auth_services.py tests/test_auth_api.py tests/test_season_access_api.py tests/test_season_settings_api.py tests/test_season_commissioner_api.py tests/test_season_participant_api.py tests/test_season_cancellation_api.py tests/test_season_deck_api.py tests/test_season_schema.py tests/test_card_pool_schema.py tests/test_card_pool_api.py tests/test_card_search_api.py tests/test_app.py
$env:UV_CACHE_DIR='uv-cache'; uv run ruff check app tests
$env:PYTHONPATH='.'; uv run mypy app tests
```

Results: Alembic `current` reported `20260530_0008 (head)`, Alembic `check` found no new upgrade operations, focused auth/season/card-pool/card-search/app tests passed with 88 tests and 1 known Starlette/FastAPI 422 deprecation warning, Ruff passed, and mypy passed with no issues in 75 source files.

Story V2-004 season structure and portal foundations validation/docs closeout:

```powershell
$env:PYTHONPATH='.'; uv run pytest tests/test_season_access_api.py tests/test_season_settings_api.py tests/test_season_commissioner_api.py tests/test_season_participant_api.py tests/test_season_cancellation_api.py tests/test_season_deck_api.py tests/test_season_schema.py tests/test_season_lifecycle.py tests/test_season_invites_api.py tests/test_rbac_services.py tests/test_admin_rbac_api.py tests/test_auth_services.py tests/test_auth_api.py tests/test_admin_bootstrap.py tests/test_admin_scryfall_sync_api.py
$env:UV_CACHE_DIR='uv-cache'; $env:PYTHONPATH='.'; uv run alembic current
$env:UV_CACHE_DIR='uv-cache'; $env:PYTHONPATH='.'; uv run alembic check
$env:UV_CACHE_DIR='uv-cache'; $env:PYTHONPATH='.'; uv run ruff check app tests
$env:PYTHONPATH='.'; $env:UV_CACHE_DIR='uv-cache'; uv run mypy app tests
$env:PYTHONPATH='.'; uv run pytest
```

Results: focused season/RBAC/Admin/auth tests passed with 92 tests and 1 known Starlette/FastAPI 422 deprecation warning. Alembic `current` reported `20260531_0009 (head)`, and Alembic `check` found no new upgrade operations. Ruff passed. Mypy passed with no issues in 77 source files. Full backend pytest passed with 164 tests and 1 known warning after updating the route-exposure scanner to inspect nested `require_permission(...)` dependencies.
