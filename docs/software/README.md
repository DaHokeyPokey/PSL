# PSL Software Documentation

## Purpose

Progressive Sealed League (PSL) is a season-first Magic: The Gathering web app for members, commissioners, and admins. It supports authenticated local league play, invite-only seasons, selected-set card browsing, card pools, decks, schedules, match results, standings, playoffs, Commissioner operations, Admin operations, and Scryfall-backed card data.

## Applications and boundaries

```text
backend/   FastAPI API, SQLAlchemy async services/models, Alembic, Scryfall integration
frontend/  React/Vite app, typed API clients, protected routes, PSL UI
```

The frontend talks to the backend through same-origin `/api/v1` requests. In local Vite development, `/api/v1` is proxied to `http://127.0.0.1:8000`.

## Backend

Primary backend areas:

- `backend/app/api/router.py` mounts live API routers.
- `backend/app/modules/auth/` handles users, sessions, account-action tokens, roles, permissions, and RBAC helpers.
- `backend/app/modules/admin/` handles Admin RBAC/catalog/member operations, audit log reads, health summaries, and Scryfall sync status/control.
- `backend/app/modules/cards/` handles local card and set search from synced Scryfall data.
- `backend/app/modules/profile/` handles current-user profile, avatar/title data, saved vault, and current-season summaries.
- `backend/app/modules/decks/` handles profile and season deck APIs.
- `backend/app/modules/seasons/` handles season creation/settings/lifecycle, invites, notifications, schedules, results, standings, playoffs, dashboard/focus data, and selected-set browsing.
- `backend/app/modules/vault/` handles season card-pool and profile-vault persistence.
- `backend/app/integrations/scryfall/` and `backend/app/jobs/scryfall_sync.py` handle Scryfall sync integration and scheduler boundaries. Sync coordination uses PostgreSQL rather than process-local state.
- `backend/app/cli/admin.py` contains local operator commands such as Admin grant and local seed commands.

### Backend commands

Run from `backend/`:

```text
uv sync --group dev
uv run uvicorn app.main:app --reload
uv run pytest
uv run pytest -m "not integration" --cov=app --cov-branch --cov-report=term-missing
uv run ruff check .
uv run mypy app tests
```

Use focused pytest files for scoped changes, choosing tests that match the affected backend area.

Coverage runs with `--cov-branch` for backend unit tests and writes reports under `backend/coverage/`. Frontend coverage uses Vitest's V8 provider and writes reports under `frontend/coverage/`. CI prints line and branch summaries for both suites, includes frontend function coverage, and uploads HTML, XML/LCOV, and JSON artifacts. PostgreSQL integration, Playwright, and k6 jobs remain separate runtime gates.

### API contract artifact

FastAPI and Pydantic schemas are the API source of truth. From `backend/`, export deterministic `openapi.json` without database access or live services:

```text
uv run python scripts/export_openapi.py
uv run python scripts/export_openapi.py --check
```

`backend/openapi.json` and `frontend/src/api/generated/openapi.ts` are checked-in generated artifacts. Never edit them manually. CI checks both artifacts for drift; hand-written frontend wrappers remain responsible for auth, errors, request serialization, and ergonomic domain types.

### CI reproducibility and maintenance

- CI and production image use the exact uv version declared in `backend/pyproject.toml` under `[tool.uv].required-version`; CI reports the installed version before dependency sync.
- Every GitHub Action is pinned to a full commit SHA with a trailing release-version comment. Dependabot opens weekly GitHub Actions update pull requests.
- Maintainers review the uv pin monthly or after a uv security/reproducibility release, then run focused CI contract tests before updating it.
- Pull request CI cancels superseded validation runs. For trusted same-repository `feature/**` pull requests, the feature-branch `push` is authoritative: backend, PostgreSQL integration, frontend, Playwright E2E, k6, and Docker migration validation run there once. The pull-request workflow runs the full suite only for fork pull requests and same-repository `dependabot/` branches, so it does not create duplicate full-suite check names. Fork pull requests invoke the full validation suite through `pull_request` without GHCR login or publishing. Main/latest and feature/beta workflows share channel concurrency groups from workflow start, so superseded validation and publication runs are cancelled before a stale publisher can become eligible. Label synchronization and release publishing remain separate.
- Issue #23 baseline: backend unit tests measured 77.96% lines and 56.26% branches; frontend tests measured 86.57% lines, 80.44% branches, and 81.91% functions. These are review baselines, not pass/fail thresholds.
- Coverage is a regression signal. Review changed line/branch coverage against the baseline before introducing any threshold; coverage does not replace PostgreSQL, Playwright, or k6 validation.

### GHCR publication channels

- Successful `feature/*` pushes publish only `ghcr.io/dahokeypokey/psl:beta`.
- Successful `main` pushes publish only `ghcr.io/dahokeypokey/psl:latest`.
- Trusted manual dispatch is opt-in through `publish_image` and follows the same branch mapping.
- Fork pull request validation builds/tests without persistent GHCR publication, registry login, or package-write permission.
- `beta` and `latest` are moving deployment selectors, not immutable rollback references. CI exposes the image digest in output and `$GITHUB_STEP_SUMMARY`; operators should deploy `ghcr.io/dahokeypokey/psl@sha256:<image-digest>` for a pinned rollout or rollback.
- No persistent `edge`, branch-name, SHA, `main`, cross-channel, or semver GHCR aliases are created. [Issue #41](https://github.com/DaHokeyPokey/PSL/issues/41) owns GHCR retention and cleanup.

### GHCR retention workflow

`.github/workflows/cleanup-container-images.yml` runs a documented weekly Sunday 03:17 UTC schedule. Schedule runs are dry-run unless the repository variable `GHCR_SCHEDULED_DELETION_ENABLED` is exactly `true` and `.github/ghcr-protection.json` on `main` lists a deployed digest. Update that list on every deployment: cleanup accepts any valid digest, so a stale entry leaves the image actually deployed unprotected once it is untagged and outside retention. See the [GHCR retention runbook](../../README.md#ghcr-history-retention-and-cleanup). Manual dispatch exposes `retention_count` (default `20`), `dry_run` (default `true`), `confirm_deletion`, optional `protected_digests`, and optional `deployed_digest`. Manual deletion requires `dry_run=false` plus exact confirmation `DELETE_GHCR_HISTORY`.

The cleanup engine classifies every package version as `KEEP`, `DELETE`, or `SKIP`. It keeps current `beta`/`latest`, every tagged version, explicit rollback/incident digests, deployed digests, and OCI child/related manifests, indexes, referrers, attestations, provenance, SBOM artifacts, configs, and layers. Only untagged history is eligible for retention. It identifies historical OCI roots, sorts roots by `created_at`, retains newest `N` roots, and keeps each retained root's full OCI closure; child/referrer records do not consume separate retention slots.

Each deletion candidate is revalidated using a fresh complete paginated API snapshot immediately before deletion: metadata must remain usable, moving tags must resolve safely, tag metadata must not change, the candidate must remain outside the retention window, and OCI relationship scanning must complete. API, pagination, metadata, deployment, tag, or OCI ambiguity produces `SKIP` and preserves the version. Cleanup logs auditable counts without credentials and uses only `contents: read` plus `packages: write` on its cleanup job.

Use the immutable digest printed by publication for rollout and rollback. Pass that digest through `deployed_digest` or `protected_digests` during an operational event; `beta` and `latest` are not immutable rollback references.

## Frontend

### Vault and Season Pool library

`frontend/src/features/vault/VaultDeckBuilderPage.tsx` owns the shared builder's Small/Large library density state, initially Large. `VaultWorkspacePanels.tsx` renders Card Search, Vault, and Season Pool source panels using `LibraryHeadingRow`, `LibraryToolbar`, and `LibraryDensityToggle` from `LibraryPrimitives.tsx`; density styling lives in `frontend/src/styles/app.css`.

Density changes presentation only: API page size, submitted search, filters, ordering, pagination, quantities, selection, drag/drop, inspect/transform, and explicit save/delete behavior remain separate. The season entry point uses the same builder, with Season Pool read-only boundaries preserved.

Vault and Season Pool panels also switch between grid and table views with `LibraryViewToggle`; Card Search stays grid-only. `VaultDeckBuilderPage.tsx` holds the view in React memory (grid on every load). `VaultCardTable.tsx` renders the table through `VaultCardResultSurface`'s `renderResults`, so empty and loading states stay shared. Like density, the view changes presentation only: it reuses the loaded results without a new request, and rows keep selection, the grid's selected-copy count and +/- controls (bounded by owned quantity, used by drags), inspect, drag to a deck, and the profile-only Delete action. Density is disabled in table view.

Card details from every context (Card Search, Vault, Season Pool, decks) open one shared `VaultCardInspector.tsx` dialog, rendered by `VaultDeckBuilderPage.tsx` from the card data already loaded, so opening it sends no request. It groups the card into Card image (with the transform face toggle), Card rules, and Card printing regions, stacked on narrow screens; Escape, the close button, or the background closes it, focus stays inside while open and returns to the opener on close.

The open deck switches between Grid and List views (in React memory, grid on every load). `ActiveDeckList.tsx` groups the same filtered page of deck stacks by the front face's type, in the order Creatures, Planeswalkers, Battles, Instants, Sorceries, Artifacts, Enchantments, Lands, Other (`deckCardGrouping.ts`; the first matching type wins, so an Artifact Land lists under Artifacts). Rows show quantity, name (opens the inspector), mana cost, copy-limit and ownership warnings, selection, Delete, and a drag handle; whole groups flow into 1, 2 or 3 columns by deck pane width. Switching views never changes the deck or its unsaved state.

Above the deck's cards, a collapsible Deck composition panel (`DeckAnalyticsPanel.tsx`, calculations in `deckAnalytics.ts`) charts the whole draft, not the filtered page, by Colors, Mana value curve (0–7+) and Card types (the same groups as the list). Counts are draft quantities, update as cards are added or removed, and include unsaved changes without changing the deck or its unsaved state. Colors follow the Deck mana filter: a card counts toward every color it has, and a card with none counts as Colorless. These are card counts, not mana sources or casting odds. Lands are left out of Colors and the curve, so basics don't swamp them, but count under Card types; a card with no numeric mana value stays off the curve. Every bar has its count as text. The panel is hidden for an empty deck.

The Deck Library is the builder's deck home. `DeckLibraryPanel.tsx` renders it, `DeckLibraryTable.tsx` provides the table view, and `useDeckLibraryView.ts` holds the view logic. Members can search decks by name, sort by library order, deck name, card count, or last updated, filter by exact color identity, switch between grid and table views, and set Small/Large deck-box density. Density is disabled in table view. Sorting and filtering change only what is displayed; persisted deck positions and reorder APIs are unchanged. Search, sort, and color filters stay in React memory. `VaultDeckBuilderPage.tsx` owns the grid/table view and density, so both survive opening a deck. Density is the only persisted UI preference: `localStorage` key `psl.deckLibrary.density` (`small` or `large`). Reads and writes are guarded, and blocked or invalid storage falls back to Large.

See the [frontend workspace and regression notes](../../frontend/README.md#vault-and-season-vaults). These presentation changes add no routes, API contracts, or database schema.

### Frontend areas

Primary frontend areas:

- `frontend/src/routes/AppRoutes.tsx` is the central route map.
- `frontend/src/api/` contains typed backend API clients.
- `frontend/src/auth/` contains session and permission helpers. Frontend gates are UX support only; backend authorization remains authoritative.
- `frontend/src/features/auth/` contains auth pages and account-action flows.
- `frontend/src/features/home/`, `profile/`, `vault/`, `season/`, and `schedule/` contain member-facing app surfaces.
- `frontend/src/features/commissioner/` contains Commissioner portal pages and workflows.
- `frontend/src/features/admin/` contains Admin portal pages and workflows.
- `frontend/src/styles/app.css` contains PSL app styling.

### Frontend commands

Run from `frontend/` on Windows/PowerShell:

```text
npm.cmd install
npm.cmd run api:generate
npm.cmd run api:check
npm.cmd run lint
npm.cmd run dev -- --host 127.0.0.1 --port 5173
npm.cmd test
npm.cmd run test:coverage
npm.cmd run typecheck
npm.cmd run build
```

`npm.cmd run build` writes `frontend/dist/`, which is generated output and should not be edited directly.

## Container runtime

The beta Docker runtime is one app container:

- `Dockerfile` uses a Node 22 build stage for `frontend/`, then a Python 3.14/`uv` runtime stage for `backend/`.
- The frontend build output is copied to `/app/frontend/dist` in the backend image.
- `backend/app/main.py` keeps `/healthz` as lightweight liveness and exposes `/readyz` as bounded PostgreSQL readiness. It mounts `/api/v1/*` API routes first, serves built static files from `/frontend/dist` when present, and falls back non-API paths to `index.html` for the SPA. This includes root-level frontend files such as `/psl-symbol.png` and `/favicon-psl.png`.
- `backend/app/main.py` also adds baseline response security headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a locked-down `Permissions-Policy` for geolocation, microphone, and camera.
- Cookie-authenticated `POST`, `PUT`, `PATCH`, and `DELETE` requests require a trusted `Origin`; when `Origin` is absent, a trusted `Referer` origin is accepted. Missing, malformed, privacy-fully-stripped, or untrusted browser signals are rejected. Trust uses `PSL_FRONTEND_BASE_URL` and the request origin, with case-insensitive hosts and default-port normalization. Requests without the session cookie remain outside this browser-CSRF check.
- The enforced Content Security Policy defaults resources to same-origin, permits only same-origin scripts and connections, blocks objects and framing, restricts form actions, allows local fonts/styles, and permits card/set images from `cards.scryfall.io` and `svgs.scryfall.io` plus generated `data:` avatars. `style-src-attr 'unsafe-inline'` is limited to existing React inline style attributes; scripts never allow `unsafe-inline` or `unsafe-eval`.
- `compose.yaml` defines service/container `PSL`, the configured `PSL_IMAGE`, loopback-only port `127.0.0.1:8000:8000`, and named volume `psl_avatars:/app/data/avatars` for avatar persistence.
- The runtime process uses fixed UID/GID `10001:10001`. The image owns `/app/data/avatars`; bind-mounted host paths must be pre-created writable by that identity. Compose drops all capabilities and enables `no-new-privileges`; the root filesystem remains writable pending target-specific validation.
- Dockerfile `HEALTHCHECK` calls `/readyz` through Python's standard library. Compose inherits that image healthcheck; no curl/wget dependency is required.
- `beta` and `latest` are moving GHCR channel tags selected by branch; production-like deployments must set `PSL_IMAGE` to an immutable digest from the successful publication summary. Dockerfile base images use explicit runtime version/suite tags, while uv remains pinned to the project-required version; review base images monthly and after critical CVEs.
- Runtime configuration is supplied through explicit Compose `environment:` entries. The beta template is audited against Compose and Pydantic settings. Default-only backend settings are `PSL_APP_NAME` and Dockerfile-supplied `PSL_PROFILE_AVATAR_STORAGE_DIR=/app/data/avatars`.

Required operator-supplied values are `PSL_FRONTEND_BASE_URL`, `PSL_DATABASE_URL`, `PSL_AUTH_RATE_LIMIT_KEY`, `PSL_AUDIT_CORRELATION_KEY`, `PSL_EMAIL_FROM`, and `PSL_RESEND_API_KEY`; `PSL_EMAIL_REPLY_TO` is optional and reaches Resend when configured. Optional bootstrap admin values are supplied only when using `python -m app.cli.admin bootstrap-admin-from-env`. Every production-like web worker must use the same non-empty `PSL_AUTH_RATE_LIMIT_KEY` and `PSL_AUDIT_CORRELATION_KEY`; these must be separate secrets. Local/development/test environments may use local ephemeral fallbacks. `PSL_EMAIL_PROVIDER=resend` requires Resend-side API key, verified sender/domain, and recipient/account authorization; Resend `403` responses surface as backend email-send failures.

The web image starts Uvicorn only. Run the profiled `migrate` service before starting `PSL`, then run `bootstrap-admin` only when an initial Admin is needed; ordinary `docker compose up` does not run these one-shot services. Bootstrap syncs the RBAC catalog and creates/updates the configured env Admin only when no active Admin user already exists; if an active Admin exists, it skips user creation/update.

The image build copies only required frontend build inputs and backend runtime files. `.dockerignore` excludes `.env*`, dependency folders, generated output, tests, local workflow artifacts, and docs from the build context. Secrets remain process/Compose inputs and are not baked into the image.

### Safe effective configuration check

`docker compose config` and `docker inspect` can print interpolated secret values. After `PSL` is running, inspect only `set/unset` status:

```bash
docker compose exec PSL python -c 'import os; names=("PSL_ENVIRONMENT","PSL_FRONTEND_BASE_URL","PSL_DATABASE_URL","PSL_AUTH_RATE_LIMIT_KEY","PSL_AUDIT_CORRELATION_KEY","PSL_EMAIL_PROVIDER","PSL_EMAIL_FROM","PSL_EMAIL_REPLY_TO","PSL_RESEND_API_KEY","FORWARDED_ALLOW_IPS"); print("\\n".join(name + ("=set" if os.getenv(name) else "=unset") for name in names))'
```

This verifies effective runtime wiring without printing secret values.

## Routes

Implemented frontend routes include:

- Public/auth: `/login`, invite-token `/signup`, `/verification-required`, `/verify-email`, and `/reset-password` request/confirm flow.
- Authenticated app: `/home`, `/profile`, `/vault`, `/history` placeholder.
- Seasons: `/seasons/:seasonId`, `/seasons/:seasonId/details`, `/seasons/:seasonId/season-vault-deck-builder`, `/seasons/:seasonId/matches/:matchId`, `/season-invites`.
- Commissioner: `/commissioner`, `/commissioner/create-season`, `/commissioner/upcoming-seasons`, `/commissioner/seasons/:seasonId`, `/commissioner/seasons/:seasonId/:section`.
- Admin: `/admin`, `/admin/:section`.

The legacy `/seasons` route redirects to `/home`. `/seasons/:seasonId/playoff` redirects to the parent season route.

## API surface summary

Live backend API areas under `/api/v1` include:

- `/auth/*` for auth/session/account actions, including invite-token registration, password reset, password change, login, logout, and current-user session reads.
- `/cards/*` for local card and set search.
- `/profile/me`, `/profile/me/avatar`, `/profile/me/vault`, and `/profile/me/decks*` for current-user profile/vault/deck surfaces.
- `/admin/*` for Admin RBAC, members, audit logs, health, and Scryfall sync controls.
- `/seasons/*` for seasons, invites, notifications, schedules, results, standings, playoffs, season decks, and selected-set browsing.
- `/seasons/{season_id}/card-pool/*` and `/seasons/{season_id}/card-pools/{owner_user_id}` for season card-pool reads/writes.

## Auth and permissions

PSL uses cookie-backed authenticated sessions. The default cookie name is `psl_session`; it is HttpOnly, SameSite=Lax, and Secure outside local/development/test environments.

Signup is invite-only: `/signup` without a token is an invite-only landing page, while tokenized signup creates the account and completes the beta invite. Password reset uses generic request responses and one-time reset tokens; authenticated users can change passwords from Profile settings. Password reset and password change revoke active sessions so old cookies do not survive credential rotation.

Auth endpoints use PostgreSQL-backed atomic fixed-window counters for login, registration, email verification, password reset, and password change scopes. Shared PostgreSQL and identical `PSL_AUTH_RATE_LIMIT_KEY` values enforce limits across workers and preserve counters across worker restarts. Missing limiter configuration or backend failure fails closed with a safe `503`; requests immediately before and after fixed-window expiry can receive separate budgets by design.

Persisted audit IP and user-agent correlation uses purpose-separated HMAC-SHA256 values under dedicated `PSL_AUDIT_CORRELATION_KEY`. Keeping this key identical across replicas and restarts preserves correlation; rotating it intentionally breaks continuity between pre-rotation and post-rotation audit entries because the application does not dual-hash. Local/development/test settings use an ephemeral fallback when no persistent audit history is needed. Secret values remain redacted from configuration diagnostics and are never persisted as audit metadata.

RBAC is backend-authoritative. The frontend uses effective permissions to show/hide navigation and controls, but protected actions must still be enforced by backend dependencies and services. The protected Admin role satisfies backend permission dependencies even without flat effective-permission entries, and the Admin wildcard permission `admin.*` acts as every permission. Admins remain non-participants but can access active/upcoming season surfaces through current-season profile summaries. Commissioner portal routes accept season-management permissions or the Admin role; narrow Admin portal permissions alone do not grant Commissioner route access.

## Profile uploads and response hardening

Profile avatar uploads accept png, jpg/jpeg, and webp only. The route streams the request body and stops after the 5 MB avatar cap before passing bytes to avatar validation/storage. Avatar files live on disk, not in PostgreSQL, in named volume `psl_avatars`. The volume is writable by runtime UID/GID `10001:10001`.

### Existing avatar bind migration

Before switching an existing avatar bind-mount deployment to the named volume, stop the web service and copy existing avatar files into `psl_avatars`:

```bash
export PSL_LEGACY_AVATAR_HOST_PATH=/path/to/old/avatar-directory

docker compose stop PSL
docker run --rm \
  --mount type=bind,src="$PSL_LEGACY_AVATAR_HOST_PATH",target=/source,readonly \
  --mount source=psl_avatars,target=/target \
  busybox:1.36 \
  sh -c 'cp -a /source/. /target/ && chown -R 10001:10001 /target'
docker compose up -d PSL
```

Do not start the new web container before migration completes. Hosts without POSIX ownership must apply an equivalent ACL/ownership change before rollout.

The app sets baseline browser hardening headers on all responses. TLS termination, HSTS, request-size limits at the edge, access logs, backups, and live proxy settings remain operator/deployment concerns outside this app-only Compose file.

## Commissioner portal

The Commissioner portal uses existing PSL styling and is organized as an operational control panel:

- `/commissioner` focuses current, upcoming, or recently completed season data.
- The current-season panel summarizes season identity, status, current week, schedule/compliance/standings signals, metrics, attention items, and actions.
- Standings and schedule views are integrated with existing season data.
- Create Season uses grouped set selectors. Primary deck set is single-select. Additional sets are multi-select and persist through `additional_selected_set_ids`; the first one is also sent as `secondary_selected_set_id`.
- Upcoming Seasons supports scanning lined-up seasons, editing optional settings, managing invites, schedule actions, toast-based schedule-load errors, and explicit schedule generation/shuffle actions. Expanding a season does not auto-generate a draft schedule.

## Admin portal

The Admin portal currently includes:

- Members table with 10-per-page pagination.
- Role assignment/removal with confirmation-gated assignment and refreshed backend member state after mutations.
- Role/status chips and a display-only effective-permission tree using the backend-provided effective permission summary.
- Database health summary.
- Website Logs audit feed.
- Scryfall sync status/control surfaces where permitted.

Failed login audit events remain visible in Website Logs but are excluded from Database health recent-error/degraded counts.

## Scryfall integration

The backend owns Scryfall integration. It stores allowed Scryfall sets and card printings locally, records sync-run status/count/error summaries, and uses fixed-key PostgreSQL session-level advisory lock `16001016` to block concurrent syncs across workers sharing one database. A dedicated connection holds the lock through all batch commits. Manual overlap returns Admin HTTP 409; scheduled overlap is logged and skipped. Lock acquisition failure returns a safe Admin HTTP 503 and starts no provider download. The lock is released on success, provider/database failure, and cancellation; failed unlock invalidates the dedicated connection. Bulk downloads accept only HTTPS `data.scryfall.io` default-card URLs without credentials, query strings, fragments, or non-default ports; redirects are not followed, and rejected targets produce safe generic sync errors. The browser never receives Scryfall credentials or raw provider payloads.

## Known pending product/API work

- Seasons page and season closeout workflow: needs fresh intake for target routes, roles, closeout rules, status transitions, standings/playoff handling, history behavior, notifications, permissions, reversibility, and validation.
- Completed Seasons/history: placeholder behavior still needs product definition.
- Card-pool compliance: backend-defined explicit compliance rules/data are not yet implemented beyond count-based frontend cues.
- Deployment initialization was decoupled from web startup in [Issue #9](https://github.com/DaHokeyPokey/PSL/issues/9). Full production deployment topology and scheduler startup wiring remain deferred; the current Docker/Compose files provide a beta web runtime plus explicit one-shot migration/Admin bootstrap services and expect external PostgreSQL, email authorization, proxy/TLS, Scryfall sync, backups, and secret handling.

## Validation guidance

Use the smallest safe validation for the changed area. Examples:

- Backend season work: focused pytest files such as `tests/test_season_access_api.py`, `tests/test_season_settings_api.py`, `tests/test_season_commissioner_api.py`, `tests/test_season_participant_api.py`, `tests/test_season_cancellation_api.py`, `tests/test_season_deck_api.py`, `tests/test_schedule_api.py`, `tests/test_results_api.py`, or `tests/test_playoff_api.py` as appropriate.
- Backend Admin/RBAC work: `tests/test_admin_rbac_api.py`, `tests/test_rbac_services.py`, and related auth tests as needed.
- Frontend route/API work: matching `frontend/tests/api/*` and `frontend/tests/app/*` files plus `npm.cmd run typecheck` when TypeScript contracts or route assembly change.
- Docker/static-serving/security-header work: `cd backend; PYTHONPATH=. uv run pytest tests/test_app.py` for the FastAPI SPA fallback, route protection, and security headers, plus Docker build/run only when explicitly approved.
- Auth/profile security work: `cd backend; PYTHONPATH=. uv run pytest tests/test_auth_api.py tests/test_auth_services.py tests/test_profile_api.py -q` for cookies, account-action flows, session revocation, rate limits, and avatar upload handling.

Do not run dependency installs, networked validation, DB-writing commands, Docker commands, broad builds, or Git commands without explicit approval.
