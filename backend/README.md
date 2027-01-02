# PSL Backend

This is the FastAPI backend for Progressive Sealed League. This guide covers what you need to change and run the backend safely: configuration, local startup, the database workflow, test and quality commands, and the auth, RBAC, security, and Scryfall behavior to preserve.

Elsewhere: deployment, migration recovery, and backups are in the [database documentation](../docs/database/README.md); CI, image channels, and the container runtime are in the [software documentation](../docs/software/README.md); completed implementation history is in [project history](../docs/history/README.md).

## Overview

- PostgreSQL is the durable store. Migrate local databases to Alembic `head` before running the app or database-backed tests.
- Resend REST API provides outbound email when `PSL_EMAIL_PROVIDER=resend`; local/development uses a logged-email fallback that redacts token query values before logging.
- Schema documentation is reconciled from the SQLAlchemy models, Alembic migrations, and `docs/database/README.md`.
- The beta Docker/Compose runtime lives at the repo root. The web image starts Uvicorn only; Compose exposes migration and Admin bootstrap as explicit one-shot services.

## Layout

- `app/main.py` - FastAPI application factory, `/healthz` liveness, and `/readyz` PostgreSQL readiness.
- `app/api/` - API route composition: Admin, auth, cards, decks, profile, seasons, and vault/card-pool routers.
- `app/cli/` - local operator commands: `grant-admin`, `bootstrap-admin-from-env`, `clear-login-limit`, `seed-local-users`, and `seed-local-active-season`.
- `app/core/` - settings and shared error handling.
- `app/db/` - SQLAlchemy base/session setup and Alembic migration environment.
- `app/modules/` - module-oriented domain boundaries (Admin, auth, audit, cards, decks, profile, seasons, users, vault). Active contracts are season-scoped.
- `app/integrations/scryfall/` - backend-owned Scryfall integration.
- `app/jobs/` - backend jobs such as Scryfall sync and the match result auto-confirm.
- `tests/` - backend tests; `tests/integration/` holds the real-PostgreSQL suite.

## Tooling

Backend tooling uses Python 3.14, `uv`, `pyproject.toml`, and `uv.lock`.

Dependency lower bounds are set for Python 3.14 compatibility. HTTPX is paired with an explicit `httpcore>=1.0.8` floor because that version fixes a Python 3.14 import issue in HTTP Core.

Run commands from `backend/`:

```powershell
uv sync --group dev
uv run alembic upgrade head
uv run python -m app.cli.admin bootstrap-admin-from-env  # initial Admin only
uv run uvicorn app.main:app --reload
uv run pytest -m "not integration"
uv run pytest -m "not integration" --cov=app --cov-branch --cov-report=term-missing
uv run ruff check .
uv run mypy app tests
```

For a scoped change, run the focused test files for that area; the [validation guidance](../docs/software/README.md#validation-guidance) lists them by area. The backend dependency audit (`pip-audit` through `scripts/check_dependency_audit.py`) and its exception process are in the [dependency security audit](../docs/security/dependency-audit.md).

Coverage commands write local reports under `backend/coverage/`; CI publishes the terminal summary and uploads HTML, XML, and JSON artifacts. Branch coverage is enabled for backend unit tests, without an enforced threshold.

### OpenAPI contract artifact

FastAPI and Pydantic schemas are the API source of truth. `scripts/export_openapi.py` builds the app without database access or live services and writes deterministic `backend/openapi.json`.

```powershell
uv run python scripts/export_openapi.py
uv run python scripts/export_openapi.py --check
```

`openapi.json` is generated output. Do not edit it manually. After an API change, export it, then regenerate the frontend types with `npm.cmd run api:generate` from `frontend/`. CI fails if either artifact drifts (`export_openapi.py --check` and `npm run api:check`).

### Real PostgreSQL integration suite

Tests marked `integration` need a throwaway PostgreSQL database and an isolated schema; never point them at production credentials or data. The suite drops its test schema during teardown. Commands: [Local PostgreSQL integration tests](../docs/database/README.md#local-postgresql-integration-tests).

### Dev clone real-data checks

`tests/devclone/` (marker `devclone`) runs a few of the 30 Dec audit's checks on the dev clone's real data. Run them by hand before each `main` promotion; CI never runs them, and a plain `pytest` run never collects them:

```powershell
$env:PSL_DEVCLONE = "1"; uv run python -m pytest tests/devclone -m devclone; Remove-Item Env:PSL_DEVCLONE
```

They read `PSL_DATABASE_URL` (and `PSL_DATABASE_SCHEMA`, default `psl`) from `backend/.env.devclone` at run time and never print it. Before connecting they refuse any target but one explicit `postgresql+asyncpg` host on the dev clone's port `35432` with no query options (no `?host=`, `?port=` or other option), because production shares its machine. Everything runs in one outer transaction that is always rolled back; the app's commits become savepoints inside it, so nothing is written.

## Docker runtime notes

The root `Dockerfile` installs backend dependencies from `pyproject.toml`/`uv.lock`, copies `alembic.ini` and `app/`, and receives the built frontend from the frontend build stage at `/frontend/dist`. `app.main:create_app` serves the API under `/api/v1`, `/healthz` (liveness), `/readyz` (PostgreSQL readiness, used by the image healthcheck), and the built SPA fallback when `/frontend/dist/index.html` exists. The runtime process uses non-root UID/GID `10001:10001`.

The root `compose.yaml` supplies runtime values through explicit `environment:` entries instead of copying `backend/.env`. Required deployment values include `FORWARDED_ALLOW_IPS`, `PSL_FRONTEND_BASE_URL`, `PSL_DATABASE_URL`, `PSL_AUTH_RATE_LIMIT_KEY`, `PSL_AUDIT_CORRELATION_KEY`, `PSL_EMAIL_FROM`, and `PSL_RESEND_API_KEY`; optional `PSL_EMAIL_REPLY_TO` reaches the Resend sender when configured. The auth-rate-limit and audit-correlation keys must be identical across web workers, but must be different dedicated secrets; the `migrate` and `bootstrap-admin` services need `PSL_AUDIT_CORRELATION_KEY` too. Outside local environments the web app refuses to start, naming the setting, when `PSL_AUTH_RATE_LIMIT_KEY`, `PSL_RESEND_API_KEY` or `PSL_EMAIL_FROM` is missing, `PSL_EMAIL_PROVIDER` isn't `resend`, `PSL_FRONTEND_BASE_URL` is a loopback host, or `FORWARDED_ALLOW_IPS` is unset, blank or `*` (see Configuration). The web image starts Uvicorn only; run the profiled `migrate` service before `PSL`, then run `bootstrap-admin` only when an initial Admin is needed. Avatar files persist via named volume `psl_avatars:/app/data/avatars`.

Use `PYTHONPATH=. uv run pytest tests/test_app.py -k "frontend_static"` for focused static-serving regression coverage.

## Auth services

Internal auth service modules provide:

- Password policy checks, Argon2id hashing, password verification, and rehash checks.
- High-entropy account action token creation and hash-only lookup for email verification and password reset.
- High-entropy session token creation and hash-only lookup/revocation with 14-day expiration.
- Account email helpers for verification and password reset (Resend, or the redacting local preview).
- Audit event writing, stable event-name validation, request context hashing, and recursive metadata redaction.

## Auth API

Routes under the configured API prefix, currently `/api/v1`:

- `POST /api/v1/auth/register` - registers an account from a single-use invite token (`invite_token`) and returns a user envelope; signup is invite-only.
- `POST /api/v1/auth/verify-email` - verifies a valid account action token and returns a user envelope.
- `POST /api/v1/auth/password-reset/request` - starts a password reset with a generic response that does not reveal whether the account exists.
- `POST /api/v1/auth/password-reset/confirm` - sets a new password from a one-time reset token and revokes active sessions.
- `POST /api/v1/auth/password-change` - changes the signed-in user's password and revokes active sessions.
- `POST /api/v1/auth/login` - logs in with email-or-username plus password, returns a user envelope, and sets the session cookie.
- `POST /api/v1/auth/logout` - revokes the current session when present and clears the session cookie.
- `GET /api/v1/auth/me` - returns the current authenticated user envelope, including pending-verification state for frontend routing.

The session cookie name defaults to `psl_session`. It is HttpOnly, SameSite=Lax, scoped to `/`, non-Secure only in `local`, `development`, and `test` environments, and Secure outside those environments.

Current auth error codes include `registration_failed`, `password_policy_failed`, `invalid_credentials`, `invalid_or_expired_token`, `unauthenticated`, `account_disabled`, `email_verification_required`, and `validation_error`.

Auth throttling uses PostgreSQL-backed atomic fixed-window counters for validated `register`, `verify-email`, `login`, password-reset, and password-change requests. Every production-like web worker must share the PostgreSQL database and `PSL_AUTH_RATE_LIMIT_KEY`; local/development/test environments may use their local fallback. The fixed-window boundary tradeoff is intentional for these low-volume endpoints: requests immediately before and after expiry can receive separate budgets. `login` also spends from a second counter keyed on the HMAC of the normalised email or username (`auth.login_identifier`, #338): 10 attempts per 15 minutes from any address, counted before the password check for real and unknown accounts alike and not cleared by a successful sign-in (code constants in `app/modules/auth/dependencies.py`); over it, login answers the same `429 rate_limit_exceeded`. `password-reset/request` likewise spends, after its per-address limit, from a counter keyed on the HMAC of the normalised email (#536): 3 requests per 15 minutes (`auth.password_reset_email`) from any address, for real and unknown emails alike. There is no daily cap (#631, D-188), so someone who knows a member's email can't use up the member's resets for the day. Over the limit, it answers the same `202` without making, revoking or sending a link, so the newest link stays valid; an unavailable limiter returns `503 auth_rate_limiter_unavailable`. `password-change` likewise spends, after its per-address limit, from a counter keyed on the HMAC of the signed-in user's ID (`auth.password_change_user`, #903): 10 tries per 15 minutes from any address, counted before the current password is checked and not cleared by a successful change, so a stolen session can't keep guessing from new addresses; over it, the same `429 rate_limit_exceeded`, and an unavailable limiter returns `503 auth_rate_limiter_unavailable` without checking the password. Each successful sign-in, password reset and password change also sets or renews a trusted-browser cookie (`psl_trusted_browser`, #387): the user ID, a fresh random nonce and an HMAC under `PSL_AUTH_RATE_LIMIT_KEY` of both plus the account's stored password hash (with the same local fallback; elsewhere no key means no cookie). The hash is signed, never sent, so a password change or reset ends every cookie issued before it (#423); the browser that made the change or reset gets a fresh one for the new password (#903). The cookie is HttpOnly, `SameSite=Strict`, Secure outside local environments, path `/api/v1/auth`, one year. A sign-in that carries a valid one for the account its identifier names spends from that cookie's own counter (`auth.login_trusted_browser`, keyed by the HMAC of the nonce, 10 attempts per 15 minutes) instead of the shared one, and over it gets the same 429 without falling back to the shared count; checking a well-formed cookie costs one extra account lookup. Every other sign-in (no cookie, a forged one, one for another account, one issued before the last password change or reset, an unknown account) counts in the shared counter exactly as before, so guessing at a username can lock out unknown browsers but not the player's own. The cookie only picks the counter; it never decides whether a sign-in succeeds. A locked-out player can also sign in with their other identifier (username or email address), which has its own count, and an operator can clear one name's count with `clear-login-limit` (see Sign-in limit command). The import endpoints use the same counters per signed-in user (#115): `POST /imports/preview` and `/imports/preview/file` share 30 requests a minute, `POST /imports/commit/profile-vault` and `/imports/commit/profile-deck` share 10 (code constants in `app/modules/imports/limits.py`). Invalid imports still count, including commits over the row limit and file previews over the byte cap (the upload is read after the limiter, so it spends a request and then returns 413). Commit bodies over the byte cap, malformed JSON on the JSON routes and anonymous requests are rejected before the limiter and do not count. An unavailable limiter returns `503 import_rate_limiter_unavailable`. The four export downloads (#274: `GET /profile/me/vault/download`, `/profile/me/decks/{deck_id}/download`, `/seasons/{season_id}/card-pool/download`, `/seasons/{season_id}/decks/{deck_id}/download`) share an `export` budget of 10 a minute on the same counters: over it is `429 export_rate_limit_exceeded`, an unavailable limiter `503 export_rate_limiter_unavailable`, and each successful export writes one audit entry. Overlong or malformed `X-Request-ID` headers are replaced with a bounded generated request ID before error reflection or audit storage.

Public usernames, set at registration and in profile edits, go through `validate_public_username`: after trimming they must be 6-15 ASCII letters or digits, with no underscores, hyphens, or other symbols, and must not contain the reserved substrings `admin` or `commissioner` in any casing. The chosen casing is kept for display; login and uniqueness use the case-folded name. The privileged Admin bootstrap (`PSL_BOOTSTRAP_ADMIN_USERNAME`) and the local seed commands only trim usernames and skip these public rules, which is why seeded accounts such as `psl_admin` and `psl_member_01` keep lower-case names with underscores.

## Profile API

Current-user routes under `/api/v1/profile`:

- `GET /api/v1/profile/me` - returns the current user's profile aggregate, including assigned titles, selected title, display time zone, avatar reference, current-season summary, finalized league stats, finalized playoff stats, and the Vault summary.
- `GET /api/v1/profile/me/vault` - returns the current user's saved profile vault with owner metadata, exact card-printing identity (with the finishes the printing comes in), each entry's `finish` (`nonfoil`, `foil` or `etched`; one entry per printing and finish, #577), personal quantity, season-floor quantity, effective total quantity, and `season_holds`: the running seasons whose pools hold the floor in that finish, as `{season_id, season_name, quantity}`. The vault also carries `vault_version`, a SHA-256 digest of every one of the owner's entries (card printing, finish, personal and season-floor quantities).
- `PUT /api/v1/profile/me/vault` - replaces the current user's saved profile vault through an explicit all-or-nothing save payload keyed by exact card printing and finish. An item without a `finish` is `nonfoil`; a printing and finish sent twice is refused with `duplicate_profile_vault_card`, and a new row in a finish the printing doesn't come in with `finish_not_available` (a printing with no finish list takes `nonfoil`). Rows already saved keep their finish when a later card sync changes the printing's finish list. The request carries the `vault_version` the client loaded; if the Vault has changed since (a season ended or was cancelled, intake, another tab's save), or the request has no `vault_version` (a Vault that never loaded, #627), the whole save is refused with `409` `profile_vault_stale` and nothing is written. The response carries the new `vault_version` for the next save.
- `PATCH /api/v1/profile/me` - updates the current user's username, selected title, and/or display time zone (`timezone`, an IANA name; `null` clears it). An unknown name is refused with `422 timezone_unknown`.
- `PUT /api/v1/profile/me/avatar` - uploads the current user's custom avatar as image bytes with `image/png`, `image/jpeg`, or `image/webp` content type; accepted images are decoded and deterministically re-encoded server-side with display metadata stripped, EXIF orientation applied, and animation rejected.
- `DELETE /api/v1/profile/me/avatar` - removes the current user's custom avatar and falls back to the default frontend avatar treatment.
- `GET /api/v1/profile/me/avatar` - returns the current user's stored avatar image with authenticated access. The profile's `avatar_url` adds a `v` version (the stored file name's random part, new on each upload) so a replaced picture loads fresh; the route ignores it.

The 5 MB avatar limit applies to uploaded request bytes before normalization; server-generated output remains bounded by the existing pixel-dimension and decoder protections.

`/vault` is the user's long-lived main collection. `GET/PUT /profile/me/vault` are explicit saved-vault reads and writes keyed by exact card printing and finish (#577), with separate `personal_quantity` and `season_floor_quantity` values plus audit coverage on save success and save failure. `season_floor_quantity` counts only the pool copies of seasons that have not ended. When a season ends (its playoffs are finalized or it is archived, whichever comes first), the same transaction moves each player's pool copies of that season into `personal_quantity` once, so the Vault total stays the same and the main Vault manages those copies from then on; the season's own pool rows stay for its history and can no longer be edited. Season-held copies keep their Season Pool finish (#577, D-174): the floor is synced per printing and finish, a pool finish change moves the held copy to the new finish, and a season end moves each copy into the player's own copies in that finish. Profile decks keep no finish: deck ownership counts a printing's copies over every finish. The Vault import puts each row's copies in the file's finish (`finish_hint`) when the printing comes in it, else in the printing's preferred finish (nonfoil, then foil, then etched), and the Vault export writes each row's finish.

Known gap: the `/api/v1/profile/me` aggregate still reports `vault_summary.decks_created = 0`; `backend/app/modules/profile/services.py` does not yet count persisted decks.

## Deck API

Profile-deck routes under `/api/v1/profile/me/decks`:

- `GET /api/v1/profile/me/decks`
- `POST /api/v1/profile/me/decks`
- `PUT /api/v1/profile/me/decks/reorder`
- `POST /api/v1/profile/me/decks/{deck_id}/copy`
- `GET /api/v1/profile/me/decks/{deck_id}`
- `PUT /api/v1/profile/me/decks/{deck_id}/cards`
- `DELETE /api/v1/profile/me/decks/{deck_id}`

Season-deck routes under `/api/v1/seasons/{season_id}/decks`:

- `POST /api/v1/seasons/{season_id}/decks`
- `PUT /api/v1/seasons/{season_id}/decks/reorder`
- `GET /api/v1/seasons/{season_id}/decks/{owner_user_id}`
- `GET /api/v1/seasons/{season_id}/decks/{owner_user_id}/{deck_id}`
- `PUT /api/v1/seasons/{season_id}/decks/{deck_id}/cards`
- `POST /api/v1/seasons/{season_id}/decks/{deck_id}/copy`
- `POST /api/v1/seasons/{season_id}/decks/{deck_id}/export`
- `DELETE /api/v1/seasons/{season_id}/decks/{deck_id}`

An archived season's decks only open and export (#914): create, reorder, card saves, copy, rename and cover (`PATCH .../decks/{deck_id}`) and delete are refused with `422 season_archived` and change nothing, though a refused card save still writes its failed `deck.save` audit row. The ownership check (`POST .../decks/ownership-check`) and export to Profile stay open, so a player keeps their decks. Each of these writes reads the season under a lock an archive waits for, so a write and an archive of its season queue: a write after the archive is refused, and an archive after a write waits for it.

A profile or season deck's detail has a `version` of its cards. A card save (`PUT .../cards`) sends back the `version` its list was built on. When the deck changed since, or no `version` is sent, a different list is refused with `409` `profile_deck_stale` or `season_deck_stale`; the list the deck already holds can be sent again.

Behavior to preserve:

- Profile-deck warnings derive from the last saved profile-vault state and preserve exact selected printings beneath grouped UI stacks.
- Season-deck validation uses season settings and season-owned cards rather than profile-deck rules alone.
- Season-deck export is explicit one-way current-user copy into profile decks; live reverse sync is not implemented.
- Backend authorization remains explicit through `profile_decks.*` and `season_decks.*` permissions plus service-level season/ownership checks.

## Admin bootstrap commands

`bootstrap-admin-from-env` syncs the RBAC catalog, then creates or updates the Admin described by the `PSL_BOOTSTRAP_ADMIN_*` settings and grants the protected `admin` role, but only when no active Admin exists; otherwise it skips user changes. Compose runs it as the one-shot `bootstrap-admin` service.

`grant-admin` grants the protected Admin role to an existing user by email address or username, after syncing the RBAC catalog. It is not exposed through a public API route and does not create users, passwords, or secrets.

Run from the `backend/` directory:

```powershell
uv run python -m app.cli.admin grant-admin --identifier <email-or-username>
```

The command requires `PSL_DATABASE_URL` to point at the intended database and writes or restores a `user_roles` assignment for the protected `admin` role plus an `admin.bootstrap_role_grant` audit event. It prints only a safe success, already-present, or not-found message and does not echo the supplied identifier.

## Sign-in limit command

`clear-login-limit` deletes the shared sign-in count (`auth.login_identifier`, #338) of one email address or username, so a player locked out by someone guessing at that name can sign in again at once. A rate-limited player can also sign in with their other identifier straight away: the username and the email address are counted separately.

Run from the `backend/` directory:

```powershell
uv run python -m app.cli.admin clear-login-limit --identifier <email-or-username>
```

The identifier is normalised the way sign-in normalises it (trimmed, case-folded). Only that name's count is cleared; the other identifier's count, the per-address counts and every trusted-browser count stay. The command needs `PSL_DATABASE_URL` and the web workers' `PSL_AUTH_RATE_LIMIT_KEY` (without the key it stops with an error, since each process would hash with its own key and no count could match). It writes an `admin.login_rate_limit_clear` audit event and prints only whether there was a count to clear, never the identifier. Someone who keeps guessing can use the count up again; the player's usual browser keeps its own count either way.

## Local seed commands

Local-only operator commands create or reconcile demo users and a demo active season for local role testing. They are not exposed through a public API route and are not a migration or production seed path.

Run from the `backend/` directory:

```powershell
uv run python -m app.cli.admin seed-local-users --confirm-local-seed
uv run python -m app.cli.admin seed-local-active-season --confirm-local-seed
```

Both commands are allowed only when `PSL_ENVIRONMENT` resolves to `local`, `development`, or `test`, and refuse to run without `--confirm-local-seed`. `seed-local-users` checks those guards before prompting once with hidden input for a shared throwaway local password. Do not place the seed password in command arguments, `.env*`, docs, logs, migrations, tests, or committed files.

`seed-local-users` creates or reconciles deterministic non-secret local accounts using `example.test` identifiers: `psl_admin`, `psl_commissioner`, and `psl_member_01` through `psl_member_10`. Seeded users are active and email-verified for immediate local login. Admin receives `admin` plus `member`, Commissioner receives `commissioner` plus `member`, and Members receive `member`. Repeated runs update matching seed accounts and restore missing expected roles without removing unexpected extra roles; split email/username conflicts fail safely and roll back.

## Season sandbox clock

Test-only. It exists only when `PSL_SANDBOX_ENABLED` is on in `local`, `development`, or `test` (see Configuration), and gives the sandbox a simulated "today" so season phases and weekly add windows can be reached on demand. Use it only against an isolated test database or schema that holds test accounts, with a database role that may create a table in that schema for the on-demand setup.

- `app.core.security.utc_now()` returns real UTC time plus a per-request offset from `app.core.clock`. With the sandbox off, the offset is always zero.
- The offset lives in the single-row `sandbox_clock` table. It is not in Alembic metadata or any migration, and autogenerate ignores it: the app creates it on first use with `CREATE TABLE IF NOT EXISTS` in the `PSL_DATABASE_SCHEMA` schema.
- A middleware loads the offset for each `/api/v1/*` request. If the clock cannot be read, it logs a warning and the request runs on real time.
- `GET /api/v1/sandbox/status` includes a `clock` section: `now`, `real_now`, `offset_seconds`, and `business_today` (America/New_York).
- `PUT /api/v1/sandbox/clock` takes exactly one of `reset: true`, `advance_days` (relative to the sandbox time, may be negative), `target_date` (midday America/New_York), or `target_now` (an instant with a timezone). Zero or several choices return `422`; offsets beyond 10 years either way return `400`. A forward move extends `expires_at` on every non-revoked session by the same amount, so each server-side session keeps its remaining lifetime across the jump. Every move writes an `admin.sandbox_clock_set` audit event with the old and new offsets. Moves from the API and the CLI are serialized by a transaction-level PostgreSQL advisory lock, and each move commits once.

Run from the `backend/` directory; the CLI uses the same flag and environment guard as the API:

```powershell
uv run python -m app.cli.sandbox clock                      # show
uv run python -m app.cli.sandbox clock --advance-days 7
uv run python -m app.cli.sandbox clock --date 2027-01-16
uv run python -m app.cli.sandbox clock --reset
```

Known limits:

- Database-side timestamps stay in real time: `server_default=now()` columns such as `created_at`, and the auth rate-limit counters that use `CURRENT_TIMESTAMP`.
- The Admin "last 24 hours" audit view compares real `created_at` values with the simulated now, so it may look empty after a big jump.
- Invites and account tokens expire naturally once the clock passes their expiry. This is intended: it matches real life.
- Work outside API requests, such as other CLI commands and jobs, runs on real time. The one exception is the match result auto-confirm job, which reads the sandbox clock on every pass, so a jump past a week's end confirms that week's unanswered entries within 5 minutes.
- Session extensions are permanent: a reset, a backward move or turning the sandbox off does not undo `expires_at` changes that were already committed.
- The forward adjustment only keeps the server-side session lifetime. It does not extend the browser cookie, whose 14-day max-age runs in real time, so it cannot guarantee that nobody is signed out.

## Season sandbox: switch user

Test-only, behind the same switch as the sandbox clock. `GET /api/v1/sandbox/status` includes a `users` section: up to 200 active, email-verified accounts sorted by username, each with `id`, `username`, `display_name`, and `role_slugs`. `POST /api/v1/sandbox/switch-user` with `{"user_id": "<uuid>"}` signs the caller in as one of them with no password. It revokes the caller's session, sets a new session cookie, writes an `auth.sandbox_switch_user` audit event, and returns `204`. An unknown, disabled, or unverified target returns `404 sandbox_user_not_found`. It shares the sign-in rate limit settings under its own scope, `auth.sandbox_switch_user`.

Warning: any verified tester can switch into any active, verified account, including privileged fixture accounts such as `psl_admin`. Run the sandbox only against an isolated store of test accounts, never one that holds real users.

## Season sandbox: complete this week

Test-only, behind the same switch as the sandbox clock. `POST /api/v1/sandbox/seasons/{season_id}/complete-week` with `{"include_current_user": false}` plays the season's current week for every active player except the caller (set `include_current_user` to `true` to include them), acting as each player through the real services. Any verified signed-in user may call it on any season.

- Regular season: for each player, the week's adds up to the remaining allowance, then a "Sandbox Deck" at the season's minimum size, then the week's matches: one player enters a random best-of-three score and the other confirms it (a player whose pool is too small for the deck, `not_enough_cards`, plays without one); then the clock jumps to the next week's start, or to the day after `season_end_date` after the last week.
- Playoffs: every ready playoff match is played, then the clock jumps to the next round's date, or to the archive-ready date once the bracket is final.
- `409 sandbox_week_not_available` names the next step instead: "Jump to Season start." before the season; "Generate and publish the regular-season schedule, then complete this week." in a regular season with no published schedule round for the current week; "Generate and publish the playoff bracket, then jump to Playoffs start." between the seasons or in the playoffs without a published bracket; "Archive the season." after the playoffs. These checks run before any write.
- Matches left open, with their reason: `excluded_player` (the caller, when not included, is either player, whatever sides are already in), `no_sandbox_deck` (a player's Sandbox Deck step failed in this run with an error other than `not_enough_cards`, which `error_code` gives, or did not run for them), `disputed`, and `error` (entering or confirming failed; `error_code` says why).
- Failed work (an adds error, a deck error other than `not_enough_cards`, or a failed side) holds the clock: the response has `clock_advanced: false` and lists the errors per player. Calling again runs the same week and reuses what was committed: adds only fill the remaining allowance, the Sandbox Deck keeps its id, and an entry already in sets the score: the other player confirms it as it stands. `not_enough_cards`, excluded players and a used-up allowance or season cap do not hold the clock. In the playoffs, `clock_advanced: false` with no errors means there was no date to move to: the bracket is not final and no later round has a start date, for example while the final is left open.
- Each step commits as it goes, so one player's failure does not undo the others' work. Each call that gets past the `404 season_not_found` and `409` checks writes one `sandbox.week_completed` audit event (`failed` when the clock was held or a step raised); those refusals write none. Every step's own audit events carry the request's `X-Request-ID`.
- The route never generates, publishes, or finalizes a playoff bracket as an action of its own. Its results helper finalizes a bracket only once every placement match has a winner, acting as the season's earliest-joined active commissioner, as a commissioner's manual reports would.

## RBAC Roles and Permissions

RBAC is database-backed:

- `roles` stores built-in and custom role metadata. Protected roles are `admin` and `member`; `commissioner` is a global Admin-assigned role but is removable/recreatable like custom roles.
- `module_permissions` stores developer-controlled permission catalog rows such as `scryfall_sync.read`, `season_settings.write`, and per-module wildcard rows such as `season_settings.*`.
- `role_permissions` stores role-to-permission grants with revoke metadata.
- `user_roles` stores user-to-role grants with revoke metadata.

`backend/app/modules/auth/rbac.py` owns catalog sync, default role grants, effective role/permission loading, exact permission matching, `{module}.write` implies `{module}.read`, and `{module}.*` wildcard matching. `/auth/me`, login, and email verification responses expose assigned `roles` and flat effective `permissions`; `global_roles` remains only as compatibility for older Admin checks.

Verified active users receive the protected `member` role after email verification. Login can repair missing `member` assignments for active verified legacy users with audit. Admin bootstrap runs catalog sync before granting protected `admin`.

`backend/app/modules/auth/dependencies.py` exposes `require_permission("<permission>")` for module routes such as season lifecycle actions. The protected `admin` role satisfies these permission dependencies even when the current session has no flat effective-permission entries, matching Admin as the backend superuser path. RBAC grants action capability only; ownership, season participation, season status, and explicit Admin override behavior remain service-level checks.

## Admin RBAC API

Admin-only routes under `/api/v1/admin/rbac`:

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

PostgreSQL-backed SQLAlchemy models:

- `ScryfallSet` for stored Scryfall set metadata.
- `CardPrinting` for exact Scryfall card printings and finish/version metadata.
- `ScryfallSyncRun` for sync status, counts, timing, started-by user, metadata, and safe error summaries.

The tables are `scryfall_sets`, `card_printings`, and `scryfall_sync_runs` (enum `sync_run_status`), with Scryfall ID uniqueness, set-code uniqueness, card-to-set foreign keys, search/linking indexes, sync-run indexes, and non-negative count checks.

The backend-owned Scryfall sync service:

- `ScryfallClient.fetch_sets()` requests `/sets`.
- `ScryfallClient.fetch_default_cards_bulk()` reads the `default_cards` bulk descriptor (its `updated_at` and validated download link), and `ScryfallClient.iter_default_cards()` streams card records from that file.
- HTTP requests retry transient failures for up to three total attempts.
- `sync_scryfall_cards()` filters allowed paper/playable records, excludes non-beta set types including `alchemy`, `draft_innovation`, `duel_deck`, `funny`, `memorabilia`, `minigame`, `promo`, and `token`, maps Scryfall fields, upserts sets/cards by Scryfall ID, processes card records in bounded batches with progress commits, preserves existing records on partial failure, records safe status/count/error metadata, and holds a fixed-key PostgreSQL session-level advisory lock for the full sync.
- A stored set or card the filters now reject (Scryfall reclassified it, or PSL blocked its type) is kept but marked out of play (`is_allowed_for_beta = false`), never deleted; a rejected record that was never stored is still skipped. Out-of-play cards drop out of card search, imports, and new additions, while copies already held in Vaults, decks, and season pools stay and keep showing. A season's own base, additional, and legacy sets, and their included basic lands, stay usable; picking a new set and publishing refuse a set out of play. Moving a held set to a different role in a settings save (base to additional, or the reverse) counts as a new pick.
- `run_scryfall_sync_job()` acquires that lock on a dedicated connection before requesting provider data, so multiple workers cannot download or mutate the same bulk sync concurrently. Manual conflicts return HTTP 409; scheduled conflicts are logged as skipped. Lock acquisition failures return a safe HTTP 503 for manual requests and never start provider work.
- Each run records the bulk file it read (`card_bulk_updated_at`, `card_bulk_download_uri`) in the run's `metadata_json`. A run whose bulk `updated_at` matches the last successful run's stops before fetching sets or downloading the file and is recorded as succeeded with zero upserts. Otherwise only new sets and cards, and stored ones whose data changed, are written, and the upserted counts count only those. A failed run's file never counts as read.
- With `PSL_SCRYFALL_SYNC_MODE=worker`, app startup runs `run_scryfall_sync_loop()` as a background task: one sync right away, then one every 6 hours, until shutdown cancels it. A failed run is logged and the loop carries on; a run that finds the lock taken is logged as skipped. Each app process runs its own loop and the lock keeps their runs from overlapping. In `manual` mode, syncs run only from the Admin portal.

## Card Search API

Verified-user card and set search routes under the configured API prefix, currently `/api/v1`:

- `GET /api/v1/cards/search` - searches locally stored allowed Scryfall card printings with optional `q`, `set`, `sets`, `colors`, `rarity`, `mana_value`, `order`, `limit`, and `offset` filters. Blank search is valid and defaults to A-Z browsing.
- `GET /api/v1/cards/sets/search?q=<query>&limit=<limit>&offset=<offset>` - searches locally stored allowed Scryfall sets.

Both routes require a verified authenticated user and return safe DTOs only. They do not expose raw Scryfall IDs, provider payloads, sync metadata, credentials, or internal search fields.

Season-scoped selected-set browse keeps the same safe card DTO shape:

- `GET /api/v1/seasons/{season_id}/selected-set/cards?q=<optional-query>&limit=<limit>&offset=<offset>` - searches locally stored allowed Scryfall card printings restricted to the season's selected set.

This route requires a verified authenticated active season participant or global Admin. Non-participants receive the same not-found style response used for participant-only season data. It never calls Scryfall directly and does not expose raw Scryfall IDs, provider payloads, sync metadata, credentials, invite data, or unrelated account data.

## Admin Scryfall Sync API

Admin-only Scryfall sync status/control routes under the configured API prefix, currently `/api/v1`:

- `GET /api/v1/admin/scryfall-sync` - probes the shared PostgreSQL advisory lock and returns whether a distributed sync is running, plus the latest safe sync-run status/count/error summary when one exists.
- `POST /api/v1/admin/scryfall-sync` - starts the manual Scryfall sync in the background and answers `202 Accepted` with no body, because a full import outlasts proxy request timeouts. Poll the `GET` route for progress and the final summary.

These routes require a verified authenticated user with the protected `admin` role. The frontend gates the route and control with effective permissions (`scryfall_sync.read` and `scryfall_sync.write`) as UX support, but backend authorization remains authoritative. Non-Admin users receive `admin_required`; unauthenticated users receive `unauthenticated`. If a sync is already running, the manual trigger returns `scryfall_sync_already_running` with HTTP 409. If PostgreSQL cannot confirm lock ownership, it returns `scryfall_sync_lock_unavailable` with HTTP 503 and does not contact Scryfall. Scheduled overlap is an expected skipped outcome, not an unbounded wait.

The status response intentionally omits raw provider payloads, sync metadata JSON, Scryfall credentials, session data, and internal error details. The sync uses the backend-owned Scryfall client; the browser never receives Scryfall credentials.

The advisory lock key is fixed at `16001016` and is scoped to the shared PostgreSQL database. It is held on a dedicated connection through all sync commits and released on success, failure, or cancellation. A failed unlock invalidates that connection so a pooled connection cannot retain the lock.

## Season Persistence

PostgreSQL-backed SQLAlchemy models for the season-scoped competitive model:

- `Season` for season settings, selected Scryfall set, season/playoff dates, capacity, deck settings, week-start configuration, business timezone, regular-season finalization fields, catch-up state, and archive state.
- `SeasonParticipant` for season-scoped member and commissioner roles.
- `SeasonInvite` for commissioner-sent existing-user invites with hash-only invite token storage, expiration, lifecycle timestamps, and a pending-invite uniqueness index per season/invitee.
- `Notification` for per-user in-app notifications with safe JSON metadata and optional season, actor, and resource references.

Season history, weekly snapshot, and final snapshot tables sit alongside these. `uv run alembic history` lists the revisions that built this schema.

## Season APIs, Invites, and Notifications

Season routes under the configured API prefix, currently `/api/v1`:

- `POST /api/v1/seasons` - creates a draft season for a verified user with `season_settings.write` and makes the creator a commissioner.
- `GET /api/v1/seasons/defaults/create` - returns the next available default season start date for Create Season using reserved lifecycle windows.
- `GET /api/v1/seasons/drafts` - returns the current commissioner's unpublished drafts.
- `GET /api/v1/seasons/commissioner/upcoming` - returns the current commissioner's published scheduled seasons for the Upcoming Seasons page.
- `GET /api/v1/seasons/{season_id}` - returns participant/Admin season detail.
- `PUT /api/v1/seasons/{season_id}/settings` - updates season settings for commissioners/Admins with `season_settings.write`. The season detail (and every season list a settings form loads from) carries a `settings_version`, the season's `updated_at`; the save sends it back. When the season changed since, or no `settings_version` is sent, the save is refused with `409` `season_settings_stale`: nothing changes and no notice goes out. The answer carries the new `settings_version` for the next save. On a season that isn't a draft, a save that removes a set season start, regular season end, playoff start or playoff end date that could otherwise still change is refused with `422` `season_date_required` ("Playoff end date can't be removed once the season is published."), so the season still archives on time and holds its dates; a date it never had may stay unset (#911). The earlier refusals still answer first: a date's lock (`season_start_date_locked`, `regular_season_end_date_locked`, `playoff_settings_locked`, `season_dates_locked_by_schedule`, `playoff_dates_locked_by_bracket`, or `catch_up_start_date_not_past` in catch-up), and `409` `playoff_end_date_before_bracket` for a playoff end removed under a generated bracket.
- `PUT /api/v1/seasons/{season_id}/rules` - saves the season's rules text as a new rules version for commissioners/Admins with `season_settings.write`, and tells every other active participant "Season rules updated". The season detail and each rules save answer carry a `rules_version`, the latest rules version's id, or `""` before the season has any rules; the save sends it back. When the rules changed since, or no `rules_version` is sent, the save is refused with `409` `season_rules_stale`: no version is added and no notice goes out (#969). Text equal to the current rules saves nothing and sends nothing; an archived season refuses with `422` `season_archived`.
- `DELETE /api/v1/seasons/{season_id}/draft` - deletes an unpublished draft for its commissioner or an Admin.
- `POST /api/v1/seasons/{season_id}/publish` - publishes a draft season when required settings are complete and no draft/scheduled/active/completed lifecycle conflict exists.
- `POST /api/v1/seasons/{season_id}/archive` - archives a season after the playoff end date when archive hooks allow it. A season in catch-up is refused with `409 season_in_catch_up` until catch-up is finished, which finalizing its playoffs also does. Archiving a season whose playoffs were never finalized moves its cards into the players' own Vault copies; a completed season's cards already moved when its playoffs were finalized. An archived season is frozen: its results, regular season and playoffs, no longer change, and its playoff bracket can't be finalized afterwards. Its draft schedule (`PUT .../schedule/draft`, `POST .../schedule/draft/generate`, `.../shuffle`, `POST .../schedule/publish`), its matches' agreed times and main table (`PUT .../schedule/matches/{match_id}/agreed-time`, `.../main-table`) and its season decks (see Season-deck routes) are refused with `422 season_archived`; the playoff writes (generate, seeds, publish, reopen, finalize) with `422 season_already_archived`. Each changes nothing (#914).
- `GET /api/v1/seasons/{season_id}/catch-up` - lists what a season in catch-up still misses in the weeks that have ended, for its commissioner or an Admin: regular-season matches with no final result, and Weekly Adds that players could still save. A season not in catch-up is refused with `409 season_not_in_catch_up`, here and on the finish route.
- `POST /api/v1/seasons/{season_id}/catch-up/finish` - ends catch-up for good, for the season's commissioner or an Admin.
- `POST /api/v1/seasons/{season_id}/cancel` - cancels and deletes a published scheduled or active current season, or one in catch-up whatever its dates say, until its playoffs are finalized, for its commissioner or an Admin. In the same transaction it recalculates each member's profile Vault season floor, so copies only that season held leave the Vault; personal copies and other seasons' copies stay.
- `GET /api/v1/seasons/{season_id}/participants` - returns season participants to participants/Admins.
- `DELETE /api/v1/seasons/{season_id}/participants/{participant_user_id}` - removes a non-commissioner participant for commissioners/Admins with `season_invites.write`.
- `GET /api/v1/seasons/{season_id}/invites/search` - lets season commissioners/Admins search active users by username/display name while returning username-only invite candidate rows and current invite status.
- `POST /api/v1/seasons/{season_id}/invites` - sends an existing-user invite for commissioners/Admins with `season_invites.write`. Only active accounts can be invited: an invitee that isn't active (unverified, an unaccepted account invite, or disabled) gets `422 season_invitee_not_active`, ahead of the already-member and pending-invite conflicts.
- `POST /api/v1/seasons/{season_id}/invites/{invite_id}/cancel` - cancels a pending season invite for commissioners/Admins.
- `POST /api/v1/seasons/invites/lookup` - reads, without changing anything, the invite behind a request-body token for a signed-in, verified user: its status (`pending`, `accepted`, `declined`, `canceled`, or `expired`), expiry, inviter and canceller names, and its season's name, set, dates, players and limit, starting packs, and whether joining is open and the season full. Any other account gets `{"invite": null}` and nothing else; an unknown token gets `400 invalid_or_expired_invite`.
- `POST /api/v1/seasons/invites/accept` - accepts an authenticated invitee request-body token and marks that invite's notification read. A full season refuses with `409 season_capacity_full` and tells each active commissioner once per invite (`invite_capacity_failed`), as the invite-id accept does.
- `POST /api/v1/seasons/invites/decline` - declines an authenticated invitee request-body token and marks that invite's notification read.
- `POST /api/v1/seasons/invites/{invite_id}/accept` - accepts a pending invite for the authenticated invitee without a token body.
- `POST /api/v1/seasons/invites/{invite_id}/decline` - declines a pending invite for the authenticated invitee without a token body.
- `GET /api/v1/seasons/notifications` - returns the current user's notifications. Season invite notifications include `invite_actionable`, which is false once the invite has expired or closed, or once its season stops taking players. Each notification carries its own `type` (invite, invite declined, season full, match time, match result, result entered, dispute, result reset, match cancelled, playoffs, season finalized, result reminder, season settings, rules updated, or app-wide `system`), plus `season_name` and `actor_name` (the sender's display name, else username; null when no one sent it).
- `POST /api/v1/seasons/notifications/{notification_id}/read` - marks one current-user notification read.
- `POST /api/v1/seasons/notifications/{notification_id}/archive` - archives one current-user notification.

Full season detail and participant lists are restricted to active season participants and Admins. Settings, rules, and invite/participant-management writes require a season commissioner or global Admin. These routes, and season create, draft deletion, publish, archive, catch-up, and cancel, also require the appropriate RBAC permission before service-level ownership/Admin checks run: `season_settings.write` for create, draft deletion, settings (`PUT .../settings`) and rules (`PUT .../rules`); `season_invites.write` for invite search, sending and canceling invites (`POST .../invites`), and removing participants (`DELETE .../participants/{participant_user_id}`); `season_lifecycle.write` for publish, archive, catch-up, and cancel. The protected `admin` role satisfies these permission dependencies, as for other `require_permission` routes.

The season seat alone never makes a commissioner: one whose global Commissioner role was removed keeps the seat but is a plain player in every season (#585, #902). So each commissioner-only read also needs its area's write key next to the seat, and without it answers what a player of the season gets; Admins pass. `season_overview.write`: the commissioner focus, dashboard and upcoming list. `schedule.write`: the draft schedule view. `playoffs.write`: a draft bracket and the brackets' `result_activity_started`. `season_settings.write`: rules versions, rules copy-sources, a draft season (`GET /api/v1/seasons/{season_id}`, and its players' avatars) and another player's season decks. `season_invites.write`: the participant list's invite and removal capabilities. `matches.write`: the match result read's manager fields. The managers' notices follow the same rule: the season's commissioner hears of them only while their account holds the key of that business (an Admin's account holds every key): `matches.write` for result notices (a dispute to decide included) and `schedule.write` for agreed match times, which also go to every active Admin, and `season_invites.write` for a declined invite, which goes to the commissioners alone.

Draft seasons can be saved with incomplete setup fields. A start date may be in the past, with no limit on how far back; playoff start must be after regular season end, and completed lifecycle windows cannot overlap existing draft, scheduled, active, or completed seasons from season start through playoff end plus the one-week archive grace window. Saves that reserve season dates are checked one at a time, so two saves made at the same moment can't both take the same dates. The season start date must fall on its week start day (`season_start_not_on_week_start_day`), checked at create and on any settings save that changes either one, so round 1 and Week 1 end the day joining closes. Publishing the regular-season schedule also closes joining, in every season, and cancels pending invites; catch-up waives only the first-week cutoff. Publishing requires a selected Magic set, start date, regular season end date, week start day, and playoff settings. A season published with a start date before the current `America/New_York` business date opens in catch-up, so the weeks that have already passed can still be filled in (matches, results, and Weekly Adds). A settings save that gives a published season a start date before today opens it too, whether it moves the start date or fills in a missing one. Catch-up ends when a commissioner or an Admin finishes it (`POST /api/v1/seasons/{season_id}/catch-up/finish`), or when the season's playoffs are finalized: finalizing ends catch-up in the same transaction, and its `season.playoff_finalize` audit event then carries `catch_up_finished: true` (D-309). PSL rules are enforced in `America/New_York`: business dates, week and round boundaries, and deadlines follow New York time, and a season accepts no other `business_timezone`. Members can choose a display time zone in their profile. It changes how exact times, such as match times and deadlines, are shown to them and how the match times they enter are read, never a rule, a deadline, or a calendar date such as a season or round date. With none chosen, the browser shows exact times in its own zone, while emails and the times written inside notifications use New York time. Selected set and date mutability are restricted after publish or after the relevant dates pass. A published season's start date and week start day lock once the start date has passed or the regular-season schedule is published, except that a missing start date can still be filled in. Catch-up lifts only the locks that come from a passed start date or regular season end date, and the start date must stay before today; the sets stay locked, and playoff settings still lock on the playoff start date. In a draft season, a settings save that changes the sets so that pool cards with copies would fall outside them is refused with `422 season_set_change_hides_pool_cards`; the commissioner removes those cards first (existing pool-edit permissions still apply). Every active player makes the playoffs (2 to 17 players; an odd count adds a play-in between the two lowest seeds), and playoff end date is derived from playoff start date and the participant limit when needed. Generating the bracket moves a stored playoff end date later when the real bracket needs more weeks. Effective lifecycle state is date-driven without adding a background scheduler. From publish until it is archived, a season's `lifecycle_phase` follows its dates: `scheduled`, `regular_season`, `pre_playoffs`, `playoffs`, `archive_ready`, then `archive_overdue`. Its `status` follows them too (`scheduled`, `active`, then `completed` after the playoff end date), except that finalizing the playoffs makes it `completed` right away. While the start date or regular season end date is missing, the phase is `published_incomplete` and the status keeps its stored value. Both are `archived` once the season is. `in_catch_up` is a flag of its own that changes neither, but a season in catch-up can't be archived until catch-up is finished. Scheduled upcoming seasons and active current seasons can be canceled, and so can a season in catch-up whatever its dates say, but none once its playoffs are finalized; cancellation is final, releases members and pending invites by deleting the season-owned rows, detaches audit log season references, and deletes the season.

Match times (`schedule.read` permission):

- `PUT /api/v1/seasons/{season_id}/schedule/matches/{match_id}/agreed-time` - a match's players (or an Admin) save its agreed `agreed_match_date`, the league's New York date, with an optional `agreed_match_time_at` on that date (D-155). A time alone sets its date; a date and a time on another New York day is refused with `agreed_match_date_mismatch`; neither clears the agreement. The date must be one of the round's New York days, for an Admin too; any other is refused with `422 agreed_date_outside_round`, and a round with no dates takes any day (#813). When a round gets new dates or the bracket is generated again, an agreement its round no longer holds is cleared, unless its time is fixed. A Weekly Add week locks when the player's next match starts: at its agreed time, or at 12:00 AM New York on a date agreed without one. A current entry or a final result fixes the match's time, and a change is refused with `422 agreed_time_fixed` (#737); after a withdrawal or a reset it can change again until the next entry, unless the season is archived: then it never changes again (`422 season_archived`, #914).

Match results (`results.write` permission; the match's players, except where noted):

- `GET /api/v1/seasons/{season_id}/matches/{match_id}/result` (`results.read`) - the match's result with the submissions the viewer may see, how it became final (`resolution_source`: `player_confirm`, `deadline_confirm`, `submission_chosen`, `corrected`, `forfeit` or `cancelled`), who settled it (`resolved_by_user_id`, null when the players did) and when (`resolved_at`), plus `locked_reason`, why the match page treats the result as locked (null when it doesn't). That lock is conservative: before the bracket is finalized, a later playoff match that has started blocks only a change of winner, not a same-winner score correction, yet `locked_reason` still locks the whole result. `player_one` and `player_two` carry each player's profile time zone (null when they saved none), which only the match's two players and the managers see. The managers, the season's commissioner holding `matches.write` and Admins, also see a pending entry and its note on a match they don't play, and both decks in a dispute; a commissioner whose Commissioner role was removed sees what any player of the season sees, also on a match they play (#902). A match with no result row answers `200` with `result: null` (#740); a withdrawal or reset leaves a pending result with no entry instead. An unknown match, or one the viewer can't see, still answers 404.
- `POST /api/v1/seasons/{season_id}/matches/{match_id}/result` - one player enters the result: winner, score, optional note and optional season deck. The match stays open, and the other player is told (`match_result_entered`), except for a regular-season match in a catch-up season, whose result steps send no notifications (playoff matches still do). A match's first entered result (this entry, or a commissioner's resolution or forfeit with no entry before it) opens the players' Weekly Add weeks (#527): each player's notice names the weeks it opened, and the entering player gets one too when it opened theirs. A second entry is refused with `409 result_already_entered`.
- `PATCH` (the same fields plus `entry_version`) and `DELETE` (with `entry_version` as a query parameter) on the same path - the entering player edits or withdraws the entry until it is answered or its `auto_confirm_at` deadline passes. `entry_version` is required: the entry's `updated_at` as the player saw it. Both are refused with `409 result_entry_changed` when the entry was edited, or withdrawn and entered again, since that version (#811), and after the deadline, when the auto-confirm check confirms the entry on its next pass (#638).
- `POST .../result/confirm` with `entry_version` (the entry's `updated_at`) and an optional `season_deck_id` - the other player confirms the entry, which becomes the final result. `POST .../result/dispute` takes the same fields plus an optional `note`, and opens a dispute for the commissioner, who resolves it with the entry's score or their own. Both are refused with `409 result_entry_changed` when the entry was edited or withdrawn since that version. Once the entry's `auto_confirm_at` has passed, either one confirms the entry by its deadline instead (#638): the response shows the confirmed result, no answer or deck is kept, and the `match.result_auto_confirm` audit event is written.
- `POST .../result/resolve`, `.../result/reset`, `.../result/forfeit` and `.../result/cancel` - the season's commissioner or an Admin decides the result. These need `matches.write`, not `results.write`, which every member holds: a commissioner whose Commissioner role was removed keeps the seat but not the key, and gets `403 permission_required` (#545, #902).
- In an archived season every result step, the players' and the commissioner's (resolve, reset, forfeit, cancel), is refused with `422 season_archived`; a regular-season result after the playoff bracket is published, with `422 regular_season_result_locked`; a playoff result once the bracket is finalized, even with the same winner, with `422 playoff_bracket_finalized` (#593).
- A corrected playoff winner rewinds the bracket: it is refused with `422 playoff_result_locked` once a later match's result stands or an entry waits on that match's current attempt. A later match whose entries were withdrawn, reset or cancelled is cancelled and kept off the bracket with all its rows, and a new match pairs the corrected players (#540, D-158). Every result step on a kept match, the players' and the commissioner's, is refused with `422 playoff_result_locked` ("This playoff match was replaced in the bracket; its result can't change.").
- The schedule's `result_summary` shows a pending result with an entry as `entered` ("Awaiting confirmation"), and each playoff bracket match carries its linked match's `result_status` (`tbd`, `entered`, `dispute`, `confirmed`, `forfeit` or `cancelled`; null in a draft bracket or before the match is linked): the status only, never a pending score, note or deck. Each bracket match also says where its winner and loser go (`winner_to_match_id`/`winner_to_slot`, `loser_to_match_id`/`loser_to_slot`; the slot is `player_one` or `player_two`), so the match page names an empty slot "Winner of A vs B" (#739).
- An entry nobody answers confirms itself at midnight America/New_York at the end of its week (`auto_confirm_at` on the result), but never sooner than 48 hours after it was made or last edited, so the other player always has at least 48 hours to answer (#582). The app runs this check every 5 minutes in every process, whatever `PSL_SCRYFALL_SYNC_MODE` is; it writes a `match.result_auto_confirm` audit event. The deadline holds between checks: a Confirm or Dispute that comes first confirms the entry the same way, and an edit or withdrawal is refused (#638). An entry in an archived season never confirms itself. An entry that fails to confirm is skipped and logged (`Auto-confirm failed for match <id>: <error type>`); the others still confirm, and the next check tries it again. Each step writes its own audit event: `match.result_submit`, `match.result_edit`, `match.result_withdraw`, `match.result_confirm` and `dispute.create`.

Participants and pending invitations are returned with capability/action metadata. Participation is invite-only through commissioner-sent invites, and pending invites can be canceled before the invitee accepts or declines. Participant removal is limited to the pre-start window, which catch-up extends, and closes in every season once the regular-season schedule is published; other post-start removal is not implemented.

Account action and invite tokens are generated as high-entropy raw tokens and stored only as `sha256:` hashes. Raw account verification tokens are not returned in auth API responses, and raw invite tokens are not returned in API responses, notification metadata, or audit metadata. Email-link invite accept/decline still uses the token body route, while in-app notification accept/decline uses the notification's invite resource id plus the authenticated invitee. Local account-action and season-invite email preview logging redacts the `token=` query value before writing standard logs. The default local preview sender is allowed only in `local`, `development`, and `test` environments; production-like environments must configure a real sender before email delivery can proceed.

Low-entropy audit correlation values such as IP addresses and user agents are stored as purpose-separated `hmac-sha256:` values using the dedicated `PSL_AUDIT_CORRELATION_KEY`. Production-like replicas must share this key across workers and restarts; local, development, and test settings generate an ephemeral per-settings-instance key when persistence is unnecessary. Session/token signing and authentication rate-limit keys remain separate. Rotating the audit key starts a new correlation domain: existing hashes remain stored, but old and new audit entries cannot be correlated by recomputing hashes after rotation. The application does not dual-hash during rotation, and the key must never appear in logs, diagnostics, exceptions, or persisted audit metadata.

Invite send and invite acceptance paths lock the season row before capacity-sensitive counts. New invites are blocked when active participants plus pending invites reach the participant limit, and acceptance fails with commissioner notification if capacity fills before the invitee accepts.

## Season Vault and Card Pool API

Season card-pool routes under the configured API prefix, currently `/api/v1`:

- `PUT /api/v1/seasons/{season_id}/card-pool/entries` - lets the season's Commissioner or an Admin set another active participant's non-negative quantity (`owner_user_id`) for a card printing and finish from the season's selected set or additional sets. The route needs `season_settings.write`, not `season_vault.write`, which every player holds (#902): a caller without it who isn't an Admin gets `403` `permission_required` before the service runs, and nothing is recorded. A caller who gets past that and edits their own pool is refused with `403` `card_pool_player_edit_not_allowed` and a failed `card_pool.update_quantity` audit event; players change their pool only through the Weekly Add. The body carries `expected_quantity`, the owner's stored copies of that printing and finish as the page showed them (0 for none): the service compares it with the current count under the owner's intake lock, and a save from any other count, or without one, is refused with `409` `card_pool_entry_stale` before any write, Vault change or audit event, so a page opened before a Weekly Add, a pack change or another commissioner's edit can't undo it (#970). Once the season has ended (playoffs finalized or archived) the edit is refused with `422` `season_archived`, and lowering a card below the owner's picks in an open Weekly Add with `422` `card_pool_copies_in_open_weekly_add` (the player changes those in the Weekly Add). From the moment the Commissioner reopens a week that lists the card until they close it, also while its result is reset, the owner's picks of it in all their weeks count, locked ones too (AID-857, AID-858); the same code then says to close that week first. The commissioner's weekly adjustment, `POST /api/v1/seasons/{season_id}/card-pool/weekly-adjustments`, follows the same two rules and needs the same key.
- `GET`, `POST` and `DELETE /api/v1/seasons/{season_id}/card-pool/weekly-reopenings` - let the season's Commissioner or an Admin reopen one player's locked Weekly Add week and close it again (#871), with the weekly adjustment's key (`season_settings.write`; without it, `403 permission_required`, the read too) and permission rule: only an Admin does it for a commissioner, themselves included. `GET` lists every reopened week of the season with its player and since when (`reopenings`), and with `owner_user_id` also that player's `locked_weeks`, the ones that can be reopened. `POST` takes `owner_user_id` and `week_number`; `DELETE .../weekly-reopenings/{owner_user_id}/{week_number}` closes it. Both answer with the same lists. Refusals (`422`): `weekly_add_already_open`, `weekly_intake_not_open`, `weekly_add_not_reopened`, `season_archived` once the season has ended, and `weekly_add_picks_not_in_pool` when a correction or a finish change left the pool with fewer copies of one of that week's picks than all the player's weeks list (AID-856): removing the pick would take another week's copy. The message names each card with its missing copies; they go back first. Each writes a `card_pool.weekly_add_reopen` or `card_pool.weekly_add_close` audit event with the player and the week, and a `weekly_add_reopened` notification to the player; closing a week that stays open anyway, because the match that locked it was cancelled or moved, sends none.
- `POST /api/v1/seasons/{season_id}/card-pool/finish-changes` - moves `quantity` copies of one printing in the caller's own pool from `from_finish` to `to_finish`, a finish that printing has, and answers `200` with both resulting rows (`from_entry`, `to_entry`). The response, and so the card's pop-up, can still show the from-finish at 0 copies, but that stored row is deleted, so the next pool load omits it. The pool total, allowance, profile Vault floor and deck ownership do not change. Allowed until the season ends, when its playoffs are finalized or it is archived (`season_archived`), including after the Weekly Add locks; copies still in an open Weekly Add, or in any of the caller's weeks until the Commissioner closes a reopened one that lists the card (AID-857, AID-858), are refused with `card_pool_finish_in_open_weekly_add`, and more copies than the caller holds in that finish (including an included basic land, which is never stored) with `invalid_quantity_delta`. Writes a `card_pool.change_finish` audit event.
- `GET /api/v1/seasons/{season_id}/card-pools/{owner_user_id}` - lets permitted participants, Commissioners, and Admins read a season-vault view for an active season participant.

Season-card-pool entries remain keyed by season, owner user, card printing, and finish. Updates reject cards outside the season's selected and additional sets, inactive/non-participant owners, negative quantities, and adding copies in a finish the selected card printing doesn't list (`finish_not_available`). Copies held in a finish a later Scryfall sync dropped can still be lowered or removed, in the Weekly Add and by the Commissioner's corrections, or moved to a listed finish (#920). For a printing the Scryfall sync took out of play, pool writes may lower its copies or move them to another finish (also inside a Weekly Add, where the printing's total stays the same) but refuse adding copies with `card_printing_not_available`. Season-vault writes also synchronize protected season-floor quantities into shared `profile_vault_entries`, record elevated-edit and profile-sync audit metadata, and preserve selected- and additional-set enforcement plus explicit RBAC checks. Weekly intake writes (player adds, weekly submissions, and commissioner adjustments) for one season and owner are serialized by a transaction-level PostgreSQL advisory lock taken before the allowance is read, so overlapping intakes cannot both pass the same remaining allowance. Season deck card saves and deck copies take the same lock for their owner right after the season's row lock and before the deck's, so they wait for a pool write that is fitting that owner's season decks and then read its ownership; every one of these writes locks in the order season, owner intake, deck. Responses return safe card/set display fields and quantities only; they do not expose emails, passwords, raw Scryfall IDs, provider payloads, sync metadata, credentials, invite tokens, or unrelated account data.

Weekly Add weeks (#451, #527, D-154): Pre-Week 1 opens on the season start date and closes when round 1 ends, unless round 1 is the player's bye or a round with no match for them before their last one: then it locks with their next match, like the week after it. Week N opens as soon as the player's round N result is first entered: a pending or disputed result counts, with its entry's winner, as does a confirmed or forfeit one; a cancelled match gives none. It locks when the player's next match that isn't cancelled starts: at its agreed time, at 12:00 AM New York on a date agreed without a time (D-155), or when its result is first entered, whichever comes first. With neither, it stays open. The last regular-season week locks at the player's first playoff match by the same rule. A bye week opens and locks with the week before it, a season that ended locks every week, in catch-up too (#919), and catch-up keeps every week up to the current one open while the season runs. A commissioner can reopen a locked week for one player (#871, D-250): no match and no date locks it again until the commissioner closes it, and the player adds, changes and removes its cards within the same pack math. The reopening lifts only the lock: a week whose result was reset stays not open, and a season that ended locks its reopened weeks too. A save reads the reopening under the player's intake lock, which closing the week takes too, so a close and a save never cross. A correction or finish change can take a locked week's pick out of the pool, and the week can open again by itself, so a save never removes a pick whose copy is gone (#877): it is refused with `weekly_add_picks_not_in_pool` when it lowers a printing's picks while the pool holds fewer copies of it, over all finishes, than the player's saved picks of it in all weeks, or when it takes more copies out of a finish than the pool holds in that finish. Player adds, weekly submissions, and imports to a locked week are refused with `weekly_intake_window_closed`, and before the week opens with `weekly_intake_not_open`. The allowance and weekly submission responses list `open_weeks`, each with `closes_at` (when known) and `closes_with` (`commissioner` for a reopened week), and `locked_weeks`, which the Weekly Add shows read-only. The Weekly Add allowance, the Card Pool table's Packs, and the profile's Packs Remaining all count packs from the same entered results; standings stay on final results. Cards already added stay when a corrected winner lowers a week's allowance (D-146); the week then takes no more.

Pack rewards and physical-card verification are out of scope for the current backend surface.

## Configuration

Settings are read from environment variables with the `PSL_` prefix. In `local`, `development`, and `test` environments, the backend also loads the ignored local `backend/.env` file automatically. Process environment variables take precedence over `backend/.env`. Production-like environments must provide configuration through the process environment and do not load the local `.env` file.

- `PSL_DATABASE_URL` - required for database sessions and Alembic commands.
- `PSL_DATABASE_SCHEMA` - PostgreSQL schema for application tables and Alembic migrations; defaults to `psl`, must be a valid identifier, and is applied through runtime and migration `search_path` setup.
- `PSL_DEBUG` - enables FastAPI debug mode when set truthy; settings validation rejects it outside `local`, `development`, and `test`.
- `PSL_SQL_ECHO` - enables SQLAlchemy SQL echo when set truthy; rejected outside `local`, `development`, and `test` like `PSL_DEBUG`.
- `PSL_SANDBOX_ENABLED` - test-only season sandbox switch; defaults to `false`. When truthy, the app mounts the `/api/v1/sandbox` endpoints (signed-in verified users only) and the sandbox clock (see Season sandbox clock); with it off those paths return 404 and stay out of `openapi.json`. Settings validation rejects it outside `local`, `development`, and `test`, so a production container started with it on fails to start. Compose passes it through with a `false` default.
- `PSL_ENVIRONMENT` - controls environment-sensitive behavior such as Secure cookie handling; defaults to `local`. `local`, `development`, and `test` drop the Secure cookie flag and HSTS, so in those environments settings validation requires `PSL_FRONTEND_BASE_URL` to use a loopback host (`localhost`, any `*.localhost` name, `127.0.0.0/8`, or `[::1]`; any port or path is fine), and the app refuses to start otherwise. A real deployment sets `PSL_FRONTEND_BASE_URL` to its public hostname, so it must also set `PSL_ENVIRONMENT=production`.
- `PSL_API_V1_PREFIX` - overrides the default `/api/v1` API prefix.
- `PSL_FRONTEND_BASE_URL` - base URL used for local account action links such as email verification. In `local`, `development`, and `test` it must use a loopback host (see `PSL_ENVIRONMENT`). Outside `local`, `development`, and `test` it is the only trusted CSRF origin (the request's own `Host` is trusted only in those local environments), so it must be a valid `http(s)` origin such as `https://psl.example.com` (a trailing `/` is fine; no other path, query, or credentials), with an internationalised domain written in its `xn--` (punycode) form; settings validation rejects a blank or invalid value there and the app fails to start. The web app also refuses to start there with a loopback host, the `http://localhost:5173` default included, because every signed-in change from the real site would get `403 csrf_origin_forbidden`.
- `PSL_SESSION_COOKIE_NAME` - overrides the default `psl_session` session cookie name.
- `PSL_AUTH_RATE_LIMIT_MAX_ATTEMPTS` - maximum attempts per endpoint/client key in one fixed window; defaults to `10`.
- `PSL_AUTH_RATE_LIMIT_WINDOW_SECONDS` - PostgreSQL counter window length; defaults to `60` seconds.
- `PSL_AUTH_RATE_LIMIT_KEY` - stable secret-manager value used to HMAC client keys consistently across workers; required outside `local`, `development`, and `test`, where the web app refuses to start when it is missing or blank.
- `PSL_AUDIT_CORRELATION_KEY` - dedicated stable secret-manager value used to HMAC persisted audit IP/user-agent correlation values; required in production-like environments and kept separate from auth/session/token secrets.
- `PSL_PROFILE_AVATAR_STORAGE_DIR` - avatar storage directory; the Dockerfile defaults it to `/app/data/avatars`, matching the Compose volume target.
- `PSL_SCRYFALL_SYNC_MODE` - `manual` (default: syncs run only from the Admin Sync button) or `worker` (the app also syncs at startup and every 6 hours).
- `PSL_EMAIL_PROVIDER` - `local` preview (`local`, `development`, and `test` only) or `resend` delivery provider. Every password reset and Admin invite sends email, so outside those environments the web app refuses to start unless it is `resend` with a non-blank `PSL_RESEND_API_KEY` and `PSL_EMAIL_FROM`.
- `PSL_EMAIL_FROM` - sender address for production-like delivery; required outside local environments (see `PSL_EMAIL_PROVIDER`).
- `PSL_EMAIL_REPLY_TO` - optional reply-to address passed to Resend.
- `PSL_RESEND_API_KEY` - runtime-supplied Resend API key; never commit it. Required outside local environments (see `PSL_EMAIL_PROVIDER`).
- `PSL_BOOTSTRAP_ADMIN_EMAIL`, `PSL_BOOTSTRAP_ADMIN_USERNAME`, `PSL_BOOTSTRAP_ADMIN_PASSWORD`, `PSL_BOOTSTRAP_ADMIN_DISPLAY_NAME` - optional runtime values for the profiled Admin bootstrap command.
- `FORWARDED_ALLOW_IPS` - Uvicorn trusted proxy address/network; Compose requires it and it is not a Pydantic `PSL_` setting. Outside `local`, `development`, and `test` the web app refuses to start when it is unset, blank, or `*`: unset, Uvicorn trusts only `127.0.0.1`, so every player behind the proxy gets the proxy's address and one shared sign-in count; `*` trusts the client-written `X-Forwarded-For`, so each made-up address gets a fresh count.

These four start-up checks run in the web app's `create_app()` only and name the setting in the error; Alembic (the `migrate` service) and the admin CLI (`bootstrap-admin`) don't run them.

The beta template and Compose contract are checked against Pydantic settings. The only Pydantic settings intentionally absent from the beta template are default-only `PSL_APP_NAME` and Dockerfile-supplied `PSL_PROFILE_AVATAR_STORAGE_DIR`.

For local development, `backend/.env` may define `PSL_DATABASE_URL` and other local-only values. Keep real credential values local and out of docs. The seed users command prompts for its password at runtime and does not use a password environment variable. Backend app startup and Alembic commands load this file automatically when `PSL_ENVIRONMENT` is unset or set to `local`, `development`, or `test`.

## Security contract to preserve

- Email-or-username password auth, required email verification, password reset, disabled-account enforcement, and PostgreSQL-stored opaque session hashes.
- Email verification tokens expire after 1 hour, Admin account invite links after 7 days, and password reset tokens after 15 minutes.
- Session cookies use HttpOnly, SameSite=Lax, 14-day expiration, Secure outside `local`/`development`/`test`.
- Logout revokes the current session; password reset or password change revokes all sessions.
- Passwords are 8-128 characters, accept high-entropy passphrases without composition requirements, and are checked against common-password, context, and pattern rules. Hashes use Argon2id, login errors stay generic, auth endpoints are throttled by PostgreSQL-backed fixed windows, and limiter unavailability fails closed.
- Security-sensitive audit write failure fails the user action closed.
- RBAC roles and permissions are database-backed and backend-authoritative; frontend gates are user-experience only.
- Account action, invite, and session tokens are stored only as hashes; raw tokens never appear in API responses, notification or audit metadata, or logs.
