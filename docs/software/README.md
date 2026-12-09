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
- `backend/app/modules/sandbox/` and `backend/app/cli/sandbox.py` are the test-only season sandbox: a simulated clock, Switch user, and Complete this week, on only with `PSL_SANDBOX_ENABLED` in a local environment. How to turn it on and play a season: [Testing a season in the sandbox](season-sandbox.md).
- `backend/app/modules/imports/providers/` is the provider-URL import framework (#126). No provider is listed and no route calls it yet. Why Moxfield and Archidekt links are not supported: [Provider URL imports](import-provider-urls.md).

### Backend commands

Local backend and frontend commands are listed once, in the [root README](../../README.md#local-commands). Use focused pytest files for scoped changes, choosing tests that match the affected backend area.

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
- Pull request CI cancels superseded validation runs. For trusted same-repository `feature/**` pull requests, the feature-branch `push` is authoritative: backend, PostgreSQL integration, frontend, Playwright E2E, k6, and Docker migration validation run there once. The pull-request workflow runs the full suite only for fork pull requests and same-repository `dependabot/` branches, so it does not create duplicate full-suite check names. Fork pull requests invoke the full validation suite through `pull_request` without GHCR login or publishing. Each branch's push workflow has its own concurrency group, so a newer push cancels only that branch's older run, never another branch's. The `docker-image` job also has a channel group (`ghcr-latest` for `main`, `ghcr-beta` for `feature/**`) that never cancels the running publish. At most one more publish waits; a newer arrival replaces the waiting one, and that run ends as cancelled. With two branches the publishes run one after the other, and the channel tag holds the image published last. Label synchronization and release publishing remain separate.
- Coverage is a regression signal, not a pass/fail threshold. Review changed line/branch coverage against the CI coverage summaries before introducing any threshold; coverage does not replace PostgreSQL, Playwright, or k6 validation.

### GHCR publication channels

- Successful `feature/**` pushes publish only `ghcr.io/dahokeypokey/psl:beta`.
- Successful `main` pushes publish only `ghcr.io/dahokeypokey/psl:latest`.
- Trusted manual dispatch is opt-in through `publish_image` and follows the same branch mapping.
- Fork pull request validation builds/tests without persistent GHCR publication, registry login, or package-write permission.
- `beta` and `latest` are moving deployment selectors, not immutable rollback references. CI exposes the image digest in output and `$GITHUB_STEP_SUMMARY`; operators should deploy `ghcr.io/dahokeypokey/psl@sha256:<image-digest>` for a pinned rollout or rollback.
- No persistent `edge`, branch-name, SHA, `main`, cross-channel, or semver GHCR aliases are created. GitHub release publication is separate from container image channel publication, and the channel policy itself never deletes or expires images.

### GHCR history retention and cleanup

This is the authoritative cleanup runbook.

`.github/workflows/cleanup-container-images.yml` checks GHCR every Sunday at 03:17 UTC. Scheduled runs are non-destructive dry runs unless scheduled deletion is explicitly enabled (below). Manual dispatch from **Actions → GHCR container image cleanup** exposes `retention_count` (default `5`), `dry_run` (default `true`), `confirm_deletion`, optional `protected_digests`, and optional `deployed_digest`. Manual deletion requires `dry_run=false` and typing `DELETE_GHCR_HISTORY`.

Durable protection lives in the committed file `.github/ghcr-protection.json` on `main`:

```json
{
  "deployed_digests": ["sha256:<currently-deployed-digest>"],
  "protected_digests": ["sha256:<rollback-or-incident-digest>"]
}
```

- `deployed_digests`: extra digests to treat as deployed. Production pulls `:latest` or `:beta`, so scheduled runs already treat the images those tags point at as deployed; list a digest here only when the server runs a different image. The cleanup checks that each value is a valid digest, not that it is still deployed, so update or remove stale entries. Each run prints the deployed and protected digests it used so drift is visible.
- `protected_digests`: rollback or incident digests to keep.

The cleanup reads the file from `main` through the GitHub contents API (using the job's `contents: read` token) at the start of every run and again immediately before each deletion group, so a protection change merged to `main` mid-run stops later deletions. Digests in the file are combined with any manual dispatch inputs. A missing, unreadable, or malformed file (unknown keys, non-list values, invalid digests) fails safe: at start the run stops with `SKIP` before scanning the registry, and during deletion the affected group is skipped. The `beta` and `latest` digests a scheduled run starts with stay deployed for the whole run, through every refresh; if a refresh leaves no deployed digest at all, scheduled deletion stops.

Scheduled deletion is switched on by the GitHub Actions repository variable `GHCR_SCHEDULED_DELETION_ENABLED` (Settings → Secrets and variables → Actions → Variables). Set it to exactly `true` to let the weekly run delete; any other value, or no variable, keeps the schedule report-only. If it is enabled but there is no deployed digest (no `beta` or `latest` tag and none in the protection file), the run stays report-only and prints why. To disable automatic deletion, delete the variable or set it to anything other than `true`; no code change is needed.

Enable scheduled deletion only after a verified rollout: publish enough `beta`/`latest` images to create eligible history, review a dry-run's `KEEP`/`DELETE`/`SKIP` output, protect a deliberately old digest and confirm it is kept, run one confirmed manual deletion, confirm both channels and a retained digest still pull, then set the variable (record a deployed digest in the protection file only if the server runs neither `:latest` nor `:beta`), and monitor the first scheduled destructive runs.

The cleanup retains the newest 5 eligible untagged historical image roots by default, not counting the current `beta` and `latest`. Change `retention_count` in the manual workflow dispatch input; `N` counts roots, not OCI child/referrer records. Each retained root keeps its complete OCI closure. Cleanup does not parse or depend on old `edge`, `main`, branch-name, or SHA tags.

Cleanup always keeps current `beta`, `latest`, every other tagged version, rollback or incident digests from the protection file or the manual input, and deployed digests from the protection file or the manual input. Older untagged history outside the retention window is eligible for deletion. OCI index children, manifests, referrers, provenance, attestations, SBOM-related objects, configs, and layers reachable from protected or retained roots are retained. A version is deleted only when it is untagged, outside the retention window, not operationally protected, and every OCI/API safety check succeeds.

Destructive cleanup deletes in groups: each old historical root together with the unretained OCI records only it uses (index children, referrers, attestations). Before each group, cleanup re-reads the protection file, refreshes the complete paginated version list, re-resolves moving tags, rechecks metadata and the retention window, and rescans OCI relationships. Every member must still be deletable and the group must be unchanged, otherwise the whole group is skipped. Members are then deleted parent first, so a remaining parent never references a deleted child and orphaned children are never re-counted as retention roots. Immediately before each member's deletion, cleanup re-reads the protection file, re-resolves `beta` and `latest`, and refreshes the full paginated package-version list so every currently tagged version, not only the moving channels, protects its OCI closure. It checks those closures against the group's freshly scanned OCI relationships instead of rescanning a partly deleted group. If the member became protected, tagged, a moving-channel digest, or required by a protected or tagged object, if any package metadata became ambiguous, if any package version (tagged or not) appeared after the group scan, which can happen during a concurrent image publication, if a protected or tagged digest was not covered by the group scan, or if anything else changed since the group scan apart from that group's own deletions (for example a newer retained root gaining a tag or protection, or disappearing, which can move the member back inside the retention window), the rest of that group is kept and cleanup moves on to the next group, which gets its own full revalidation. If a delete fails partway through a group, the run stops and exits non-zero; the leftover records are picked up by a later run. Pagination, metadata, tag resolution, protection-file, or OCI relationship failures produce `SKIP` and never deletion. A tag change during revalidation also produces `SKIP`. Output reports `KEEP`, `DELETE`, and `SKIP` decisions plus auditable counts without credentials, including execution mode, whether scheduled deletion is enabled, resolved moving-tag roots, and the number of operationally protected roots. The job uses `contents: read` and `packages: write` only; no application or repository write permission is granted.

For rollback, record the immutable digest printed by image publication and set `PSL_IMAGE=ghcr.io/dahokeypokey/psl@sha256:<image-digest>`. Protect that digest by adding it to `protected_digests` in `.github/ghcr-protection.json` on `main` (durable across scheduled runs, and honored by a run already in progress) or through the cleanup dispatch input for a single manual run. `beta` and `latest` remain convenience selectors, not immutable history.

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
- `frontend/src/features/home/`, `profile/`, `vault/`, `decks/`, `seasons/`, `schedule/`, `matches/`, `results/`, `standings/`, and `playoffs/` contain member-facing app surfaces.
- `frontend/src/features/commissioner/` contains Commissioner portal pages and workflows.
- `frontend/src/features/admin/` contains Admin portal pages and workflows.
- `frontend/src/styles/app.css` contains PSL app styling.

### Frontend commands

Frontend commands are in the [root README](../../README.md#local-commands); `npm.cmd run api:generate` regenerates the typed API after a backend contract change. `npm.cmd run build` writes `frontend/dist/`, which is generated output and should not be edited directly.

## Container runtime

The beta Docker runtime is one app container:

- `Dockerfile` uses a Node 22 build stage for `frontend/`, then a Python 3.14/`uv` runtime stage for `backend/`.
- The frontend build output is copied to `/frontend/dist` in the backend image.
- `backend/app/main.py` keeps `/healthz` as lightweight liveness and exposes `/readyz` as bounded PostgreSQL readiness. It mounts `/api/v1/*` API routes first, serves built static files from `/frontend/dist` when present, and falls back non-API paths to `index.html` for the SPA. This includes root-level frontend files such as `/psl-symbol.png` and `/favicon-psl.png`.
- `backend/app/main.py` also adds baseline response security headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a locked-down `Permissions-Policy` for geolocation, microphone, and camera. Outside local environments it also sets `Strict-Transport-Security`, which takes effect only when the reverse proxy serves HTTPS and keeps the header.
- Cookie-authenticated `POST`, `PUT`, `PATCH`, and `DELETE` requests require a trusted `Origin`; when `Origin` is absent, a trusted `Referer` origin is accepted. Missing, malformed, privacy-fully-stripped, or untrusted browser signals are rejected. Trust uses `PSL_FRONTEND_BASE_URL` and the request origin, with case-insensitive hosts and default-port normalization. Requests without the session cookie remain outside this browser-CSRF check.
- The enforced Content Security Policy defaults resources to same-origin, permits only same-origin scripts and connections, blocks objects and framing, restricts form actions, allows local fonts/styles, and permits card/set images from `cards.scryfall.io` and `svgs.scryfall.io` plus generated `data:` avatars. `style-src-attr 'unsafe-inline'` is limited to existing React inline style attributes; scripts never allow `unsafe-inline` or `unsafe-eval`.
- `compose.yaml` defines service/container `PSL`, the configured `PSL_IMAGE`, loopback-only port `127.0.0.1:8000:8000`, and named volume `psl_avatars:/app/data/avatars` for avatar persistence.
- The runtime process uses fixed UID/GID `10001:10001`. The image owns `/app/data/avatars`; bind-mounted host paths must be pre-created writable by that identity. Compose drops all capabilities and enables `no-new-privileges`; the root filesystem remains writable pending target-specific validation.
- Dockerfile `HEALTHCHECK` calls `/readyz` through Python's standard library. Compose inherits that image healthcheck; no curl/wget dependency is required.
- `beta` and `latest` are moving GHCR channel tags selected by branch; production-like deployments must set `PSL_IMAGE` to an immutable digest from the successful publication summary. Dockerfile base images use explicit runtime version/suite tags, while uv remains pinned to the project-required version; review base images monthly and after critical CVEs.
- Runtime configuration is supplied through explicit Compose `environment:` entries. The beta template is audited against Compose and Pydantic settings. Default-only backend settings are `PSL_APP_NAME` and Dockerfile-supplied `PSL_PROFILE_AVATAR_STORAGE_DIR=/app/data/avatars`.

Required operator-supplied values are `FORWARDED_ALLOW_IPS` (the reverse proxy's exact Docker-visible address or network; never `*` while the API is directly reachable; behind Cloudflare also see [Client address behind Cloudflare](#client-address-behind-cloudflare)), `PSL_FRONTEND_BASE_URL`, `PSL_DATABASE_URL`, `PSL_AUTH_RATE_LIMIT_KEY`, `PSL_AUDIT_CORRELATION_KEY`, `PSL_EMAIL_FROM`, and `PSL_RESEND_API_KEY`; `PSL_EMAIL_REPLY_TO` is optional and reaches Resend when configured. Optional bootstrap admin values are supplied only when using `python -m app.cli.admin bootstrap-admin-from-env`. Every production-like web worker must use the same non-empty `PSL_AUTH_RATE_LIMIT_KEY` and `PSL_AUDIT_CORRELATION_KEY`; these must be separate secrets. Local/development/test environments may use local ephemeral fallbacks. `PSL_EMAIL_PROVIDER=resend` requires Resend-side API key, verified sender/domain, and recipient/account authorization; Resend `403` responses surface as backend email-send failures.

The web image starts Uvicorn only. Run the profiled `migrate` service before starting `PSL`, then run `bootstrap-admin` only when an initial Admin is needed; ordinary `docker compose up` does not run these one-shot services. Bootstrap syncs the RBAC catalog and creates/updates the configured env Admin only when no active Admin user already exists; if an active Admin exists, it skips user creation/update.

The image build copies only required frontend build inputs and backend runtime files. `.dockerignore` excludes `.env*`, dependency folders, generated output, tests, local workflow artifacts, and the README files from the build context. Secrets remain process/Compose inputs and are not baked into the image.

### Client address behind Cloudflare

Sign-in rate limits and the audit log's `ip_hash` use the client address Uvicorn reports. Uvicorn runs with `--proxy-headers` and takes that address from `X-Forwarded-For`, only when the request comes from `FORWARDED_ALLOW_IPS` (the reverse proxy). When Cloudflare is in front of the reverse proxy, the proxy sees Cloudflare's edge address, so every player at one Cloudflare location shares one rate-limit bucket and one `ip_hash`. Cloudflare sends the player's address in `CF-Connecting-IP`.

The reverse proxy must take the client address from `CF-Connecting-IP`, trust that header only from Cloudflare's published IP ranges, and pass the result on as `X-Forwarded-For`. The app does not read `CF-Connecting-IP` itself: anyone who can reach the app or the proxy can set that header, so only the proxy, which knows whether the request came from Cloudflare, can decide to trust it. `FORWARDED_ALLOW_IPS` stays the reverse proxy's address; never add Cloudflare ranges to it.

In Nginx Proxy Manager, edit the proxy host and paste this into the Advanced tab (Custom Nginx Configuration), with one `set_real_ip_from` line for every range in Cloudflare's published list at <https://www.cloudflare.com/ips/> (IPv4 and IPv6):

```nginx
real_ip_header CF-Connecting-IP;
# Examples only: add one line per range from https://www.cloudflare.com/ips/
set_real_ip_from 173.245.48.0/20;
set_real_ip_from 2400:cb00::/32;
```

The two ranges above are examples, not the full list. Cloudflare changes its ranges; keep the lines current. A request from a Cloudflare range that is missing keeps Cloudflare's address. Nginx Proxy Manager's proxy hosts already send the resulting address on as `X-Forwarded-For`; a hand-written nginx config also needs `proxy_set_header X-Forwarded-For $remote_addr;` in the proxied location.

After changing the proxy, check both:

- Sign-ins from two different networks (for example home broadband and a phone on mobile data) give different `ip_hash` values in the audit log.
- 10 failed sign-ins from one network do not block a sign-in to a different account from another network. Use a different account because each account also has its own failed sign-in limit.

### Safe effective configuration check

`docker compose config` and `docker inspect` can print interpolated secret values. After `PSL` is running, inspect only `set/unset` status:

```bash
docker compose exec PSL python -c 'import os; names=("PSL_ENVIRONMENT","PSL_FRONTEND_BASE_URL","PSL_DATABASE_URL","PSL_AUTH_RATE_LIMIT_KEY","PSL_AUDIT_CORRELATION_KEY","PSL_EMAIL_PROVIDER","PSL_EMAIL_FROM","PSL_EMAIL_REPLY_TO","PSL_RESEND_API_KEY","FORWARDED_ALLOW_IPS"); print("\\n".join(name + ("=set" if os.getenv(name) else "=unset") for name in names))'
```

This verifies effective runtime wiring without printing secret values.

## Routes

Implemented frontend routes include:

- Public/auth: `/login`, invite-token `/signup`, `/verification-required`, `/verify-email`, and `/reset-password` request/confirm flow.
- Authenticated app: `/home`, `/profile`, `/vault`.
- Seasons: `/seasons/:seasonId`, `/seasons/:seasonId/season-vault-deck-builder`, `/seasons/:seasonId/matches/:matchId`, `/season-invites`.
- Commissioner: `/commissioner`, `/commissioner/create-season`, `/commissioner/upcoming-seasons`, `/commissioner/seasons/:seasonId/rules` (Season Rules), `/commissioner/seasons/:seasonId/manage` (Manage Season), `/commissioner/seasons/:seasonId`, `/commissioner/seasons/:seasonId/:section`.
- Admin: `/admin`, `/admin/:section`.

The legacy `/seasons` route redirects to `/home`. `/seasons/:seasonId/playoff` and the retired `/seasons/:seasonId/details` redirect to the parent season route.

## API surface summary

Live backend API areas under `/api/v1` include:

- `/auth/*` for auth/session/account actions, including invite-token registration, password reset, password change, login, logout, and current-user session reads.
- `/cards/*` for local card and set search.
- `/profile/me`, `/profile/me/avatar`, `/profile/me/vault`, and `/profile/me/decks*` for current-user profile/vault/deck surfaces.
- `/admin/*` for Admin RBAC, members, audit logs, health, and Scryfall sync controls.
- `/seasons/*` for seasons, invites, notifications, schedules, results, standings, playoffs, season decks, and selected-set browsing.
- `/seasons/{season_id}/card-pool/*` and `/seasons/{season_id}/card-pools/{owner_user_id}` for season card-pool reads/writes.

## Match results

One player enters a match result on the match page: winner, score, an optional note and the deck they played. The other player confirms it, which makes it the final result, or disputes it, with an optional note, which leaves it to the commissioner. Until it is answered, the entering player can edit or withdraw the entry, and the weekly board and the playoff cards show "Awaiting confirmation". An entry nobody answers confirms itself at the end of its week (midnight America/New_York), but never sooner than 48 hours after it was made or last edited, so the other player always has at least 48 hours to answer. See `backend/README.md` for the endpoints.

## Auth and permissions

PSL uses cookie-backed authenticated sessions. The default cookie name is `psl_session`; it is HttpOnly, SameSite=Lax, and Secure outside local/development/test environments.

Signup is invite-only: `/signup` without a token is an invite-only landing page, while tokenized signup creates the account and completes the beta invite. Password reset uses generic request responses and one-time reset tokens; authenticated users can change passwords from Profile settings. Password reset and password change revoke active sessions so old cookies do not survive credential rotation.

Auth endpoints use PostgreSQL-backed atomic fixed-window counters for login, registration, email verification, password reset, and password change scopes. Shared PostgreSQL and identical `PSL_AUTH_RATE_LIMIT_KEY` values enforce limits across workers and preserve counters across worker restarts. Missing limiter configuration or backend failure fails closed with a safe `503`; requests immediately before and after fixed-window expiry can receive separate budgets by design. Import previews (30 a minute) and import commits (10 a minute) use the same counters per signed-in user (#115) and fail closed with `503 import_rate_limiter_unavailable`. Exports (#274, 10 a minute across the Vault, deck and Season Pool downloads) do too, failing closed with `503 export_rate_limiter_unavailable`.

Persisted audit IP and user-agent correlation uses purpose-separated HMAC-SHA256 values under dedicated `PSL_AUDIT_CORRELATION_KEY`. Keeping this key identical across replicas and restarts preserves correlation; rotating it intentionally breaks continuity between pre-rotation and post-rotation audit entries because the application does not dual-hash. Local/development/test settings use an ephemeral fallback when no persistent audit history is needed. Secret values remain redacted from configuration diagnostics and are never persisted as audit metadata.

RBAC is backend-authoritative. The frontend uses effective permissions to show/hide navigation and controls, but protected actions must still be enforced by backend dependencies and services. The protected Admin role satisfies backend permission dependencies even without flat effective-permission entries, and the Admin wildcard permission `admin.*` acts as every permission. Admins remain non-participants but can access active/upcoming season surfaces through current-season profile summaries. Commissioner portal routes accept season-management permissions or the Admin role; narrow Admin portal permissions alone do not grant Commissioner route access.

## Profile uploads and response hardening

Profile avatar uploads accept png, jpg/jpeg, and webp only. The route streams the request body and stops after the 5 MB avatar cap before passing bytes to avatar validation/storage. Avatar files live on disk, not in PostgreSQL, in named volume `psl_avatars`. The volume is writable by runtime UID/GID `10001:10001`.

Every request body is capped in the app (`backend/app/main.py`): 16 KiB for paths under `/api/v1/auth/`, 6 MiB for paths under `/api/v1/imports/` and for `PUT /api/v1/profile/me/avatar` and `PUT /api/v1/profile/me/vault` (the Vault save sends the whole Vault), and 1 MiB for every other route. A new large-upload route adds its path next to these limits. A declared `Content-Length` over the cap gets `413 request_body_too_large` before routing. Any other body is counted as the app reads it: once the count passes the cap, the app's answer is replaced with that 413, or, if the response has already started, the connection is dropped instead. Tighter route limits apply when they are reached first: the 5 MB avatar and import caps answer with their own codes.

Backup, restore, and migrating an existing avatar bind mount into the volume: [Avatar volume backup and restore](../database/README.md#avatar-volume-backup-and-restore).

The app sets baseline browser hardening headers, including HSTS outside local environments, on all responses. TLS termination, request-size limits at the edge, access logs, backups, and live proxy settings remain operator/deployment concerns outside this app-only Compose file.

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

## Known gaps

Product and operational gaps without an open issue are listed once, in the [root README](../../README.md#known-gaps).

## Validation guidance

Use the smallest safe validation for the changed area. Examples:

- Backend season work: focused pytest files such as `tests/test_season_access_api.py`, `tests/test_season_settings_api.py`, `tests/test_season_commissioner_api.py`, `tests/test_season_participant_api.py`, `tests/test_season_cancellation_api.py`, `tests/test_season_deck_api.py`, `tests/test_schedule_api.py`, `tests/test_results_api.py`, or `tests/test_playoff_api.py` as appropriate.
- Backend Admin/RBAC work: `tests/test_admin_rbac_api.py`, `tests/test_rbac_services.py`, and related auth tests as needed.
- Frontend route/API work: matching `frontend/tests/api/*` and `frontend/tests/app/*` files plus `npm.cmd run typecheck` when TypeScript contracts or route assembly change.
- Docker/static-serving/security-header work: `cd backend; PYTHONPATH=. uv run pytest tests/test_app.py` for the FastAPI SPA fallback, route protection, and security headers, plus Docker build/run only when explicitly approved.
- Auth/profile security work: `cd backend; PYTHONPATH=. uv run pytest tests/test_auth_api.py tests/test_auth_services.py tests/test_profile_api.py -q` for cookies, account-action flows, session revocation, rate limits, and avatar upload handling.
