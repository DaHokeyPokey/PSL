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
- Push CI cancels a superseded run only on `feature/**` and `hotfix/**`, which never publish. Each `nightly` and `main` run, rerun or manual run has its own concurrency group, so nothing cancels it or replaces it while it waits. Pull request CI cancels superseded runs per pull request. Label synchronization and release publishing remain separate.
- Coverage is a regression signal, not a pass/fail threshold. Review changed line/branch coverage against the CI coverage summaries before introducing any threshold; coverage does not replace PostgreSQL, Playwright, or k6 validation.

[Push CI](../../.github/workflows/ci.yml) runs its `risk` job, then calls the shared [validation suite](../../.github/workflows/ci-validation.yml), so its checks show as `validation / backend`, `validation / frontend` and so on. It always runs backend and frontend unit tests with coverage, lint, type checks, dependency audits, API contract checks and the frontend build. Full validation adds PostgreSQL integration, Playwright E2E and k6 smoke. Pushes to `nightly`, `main` and `hotfix/**`, plus all manual runs, require full validation. Push CI builds, starts and publishes no image; only the [image run](#ghcr-publication-channels) does.

Only `feature/**` pushes can omit checks. [`scripts/select_ci_checks.py`](../../scripts/select_ci_checks.py) compares the entire branch with its single merge base on `nightly`, counting both paths of a rename. The change must fit one row:

| Entire change | Checks in addition to the baseline |
| --- | --- |
| Root README or Markdown under `docs/` | None |
| PostgreSQL integration test files only | PostgreSQL integration |
| `frontend/e2e/production-csp.spec.ts` only | None; that spec needs the built image, so only the image run runs it |
| Other Playwright spec files only | Playwright E2E |
| CSS or TSX in one feature listed in the selector | Playwright E2E |
| Mixed, shared, unrecognized or uncertain changes | Full validation |

Missing risk outputs never authorize a skip: an empty input runs the check. The run summary names the selected area, or the reason for full validation, and the checks it selected; job statuses show which checks ran and passed.

A frontend redesign also needs an operator check that CI cannot run. Compare the changed pages at desktop and mobile widths with the approved desktop and mobile references, including their documented amendments. Record the outcome, with any differences and the amendments that allow them, in the pull request against the exact head commit; repeat it after every new push. Do not commit or upload local mockups, screenshots or other comparison artifacts.

[Pull request CI](../../.github/workflows/ci-pr.yml) calls [read-only validation](../../.github/workflows/ci-validation.yml) for forks, Dependabot, promotions, hotfixes and other pull requests. The sole exception is a same-repository `feature/**` branch targeting `nightly`, matched exactly and case-sensitively like the push filter: its push run already validates that head commit. Any other name, or a failed routing job, gets full validation. All three pull request validation jobs are named `validation`, and only one runs for a pull request, so it reports the same `validation / <job>` checks as push CI. A pull request can merge into `nightly` or `main` only when all five `validation / <job>` checks pass on its head commit: `backend`, `backend-postgres-integration`, `frontend`, `e2e` and `k6-smoke`. A job CI skips counts as passed, and an admin can still bypass the rule. No pull request builds an image, logs in to GHCR, receives package-write permission or publishes an image.

### GHCR publication channels

Only `DaHokeyPokey/PSL` publishes, and only from the [image run](../../.github/workflows/image.yml). It builds `:nightly` every day at 05:00 UTC (midnight in New York in winter, 1 a.m. in summer) when `nightly` has new commits, and `:latest` on every push to `main`, merges included. The scheduled run first reads the commit the current `:nightly` image was built from, its `org.opencontainers.image.revision` label, from the public registry. If `nightly` is still at that commit, the run ends green with the notice "nightly is unchanged since the current :nightly image; nothing to build" and validates, builds and publishes nothing. With no `:nightly` image, or a label it cannot read, it builds. For a rebuild, start it with `gh workflow run image.yml --ref nightly` (or `main`); a manual run always builds, and so does a push to `main`. It refuses any other branch. It runs the full validation suite on that commit, then builds the image once and checks that image: the documented Compose sequence with `migrate` and a ready `/readyz`, `alembic upgrade head` inside the hardened image, a PostgreSQL outage and recovery, the named avatar volume and the production CSP browser check. Then it pushes that same image, with nothing rebuilt, to one moving tag:

| Branch | Only tag published | Publisher queue |
| --- | --- | --- |
| `nightly` | `ghcr.io/dahokeypokey/psl:nightly` | `ghcr-nightly` |
| `main` | `ghcr.io/dahokeypokey/psl:latest` | `ghcr-main` |

No push to another branch and no pull request publishes; a push to `main` also starts push CI, so that commit is validated twice. Only the image run's `docker-image` job has `packages: write`, and it checks out and runs no repository code: the read-only `image-checks` job builds and checks the image and hands it over as a one-day run artifact, and `docker-image` loads it, refuses it unless its image ID is the checked one, and pushes it. Each queue uses `cancel-in-progress: false`; a new arrival replaces a pending job. So the `channel-tip` job stops a stale run (the branch has moved past the run's commit, as in a rerun of an older run) before it joins the queue, where it would displace the newest tip's pending run. Inside the queue, the job checks the remote branch tip against the run's commit again before logging in. A stale run never moves the tag backward: it publishes nothing and ends green with the notice "A newer commit is on `<branch>`; nothing was published." A stale or failed run does not show where the tag is: it may have left the tag where it was, or a push may already have moved it before a later check failed. So check the remote digest with `docker buildx imagetools inspect ghcr.io/dahokeypokey/psl:<tag>` before you retry. Do not re-run only the failed jobs of a stale run: that skips `channel-tip`. If a newest-tip run ended as cancelled, re-run that run instead.

The image run records the image ID it checked and the immutable digest it pushed in its output and step summary. It does not publish extra SHA, branch or release aliases. Publishing an image does not deploy it, run production migrations, create a GitHub release or delete history.

### Controlled rollout

These are operator review steps, not branch protections enforced by CI.

1. **Prepare.** Record the current deployed and known-good rollback digests and check their protection on `main`. Confirm scheduled cleanup is report-only.
2. **Check validation without publishing.** Verify a feature push and its pull request to `nightly` use the same head commit. Check the selected jobs and confirm neither run changed any tag. Check full read-only validation on a promotion or hotfix pull request. A manual `ci.yml` run must also leave all tags unchanged.
3. **Promote one batch at a time.** Start on `nightly`, the default branch. After review, promote the complete batch from `nightly` straight to `main`. Obtain owner approval before each promotion. Verify full CI passed for the branch tip. The promotion merge starts the image run on `main`; verify the expected tag resolves to the reported digest and the other tag did not move. Stop on missing checks or unexpected tag changes.
4. **Verify retention separately.** Review a cleanup dry run against both tags and the protected digests. Leave deletion disabled until the [cleanup checks](#ghcr-history-retention-and-cleanup) pass. Deployment requires a separate operator decision and the [pinned migration sequence](../database/README.md#deployment-sequence-and-recovery).

If verification fails, pause promotions, leave the running service on its pinned digest and investigate before republishing. For an urgent fix, branch `hotfix/**` from `main`, require review and owner approval before merging into `main`, then merge `main` back into `nightly`.

### GHCR history retention and cleanup

This is the authoritative cleanup runbook.

`.github/workflows/cleanup-container-images.yml` checks GHCR every Sunday at 03:17 UTC. Scheduled runs are non-destructive dry runs unless scheduled deletion is explicitly enabled (below). Manual dispatch from **Actions → GHCR container image cleanup** exposes `retention_count` (default `0`), `dry_run` (default `true`), `confirm_deletion`, optional `protected_digests`, and optional `deployed_digest`. Manual deletion requires `dry_run=false` and typing `DELETE_GHCR_HISTORY`.

Durable protection lives in the committed file `.github/ghcr-protection.json` on `main`:

```json
{
  "deployed_digests": ["sha256:<currently-deployed-digest>"],
  "protected_digests": ["sha256:<rollback-or-incident-digest>"]
}
```

- `deployed_digests`: digests to treat as deployed in addition to the current `latest` image on scheduled runs. Record a pinned deployment here before its tag moves. Cleanup validates the digest format, not what is actually running; keep the list current.
- `protected_digests`: rollback or incident digests to keep.

Cleanup reads the file from `main` at startup, before each deletion group and before each deletion. It combines the file with any manual inputs. A missing, unreadable or malformed file stops the run with a nonzero exit status. Scheduled runs protect the starting `nightly` and `latest` digests and their OCI dependencies through every refresh, even if a tag moves or disappears. Only `latest` counts as deployed automatically. **Nightly alone never authorizes scheduled deletion.** If a refresh leaves no deployed digest, scheduled deletion stops.

Scheduled deletion is switched on by the GitHub Actions repository variable `GHCR_SCHEDULED_DELETION_ENABLED` (Settings → Secrets and variables → Actions → Variables). Set it to exactly `true` to let the weekly run delete; any other value, or no variable, keeps the schedule report-only. If it is enabled but there is no deployed digest (no `latest` tag and none in the protection file), the run stays report-only and prints why. To disable automatic deletion, delete the variable or set it to anything other than `true`; no code change is needed.

Before enabling scheduled deletion, review a dry run with eligible history. Confirm `KEEP` for both channels and a deliberately protected older digest, inspect every `DELETE` candidate and investigate unexpected `SKIP` results. Only after separate approval for a manual deletion, verify that both channel images and the retained digest still pull. Monitor the first scheduled deletions if enabled.

The default policy keeps production (`latest`) and `nightly` with **zero extra historical images**. There is no automatic rollback window. Protect the running and rollback digests before their tags move. A positive manual `retention_count` keeps that many additional newest eligible untagged image roots for that run only.

Two channels do not mean two GHCR version records. Cleanup keeps every tagged version, deployed and explicitly protected digests, and the OCI objects needed by each kept image, including child manifests, layers, referrers and attestations. Only untagged versions outside those protections and the requested history window are eligible for deletion.

Cleanup scans the paginated inventory and allows up to 1,000 additional distinct manifests beyond the known roots. Duplicate references do not consume the limit. Before each group, cleanup refreshes the inventory, protections and moving tags. It rechecks the current group and all retained and protected roots, including mutable referrers. It reuses the previous scan for unrelated history only when the inventory matches the expected remaining versions and the checks agree. Otherwise it rescans the full graph.

Each group must still be eligible and unchanged. Cleanup deletes parents before children, refreshing protections, moving tags and the full version list before each deletion. A change in eligibility skips the affected group or its remaining members. An incomplete safety scan, failed API check or failed deletion stops the run with a nonzero exit status. A five-hour work budget also stops further deletions before the hosted runner's six-hour cutoff. Already completed deletions are not rolled back.

Read the `KEEP`, `DELETE` and `SKIP` decisions and the final counts. A dry-run `DELETE` is a candidate, not a deletion. After any failure, investigate the reason and review a fresh dry run before authorizing another cleanup. The job uses `contents: read` and `packages: write` only.

For rollback, record the immutable digest printed by image publication and set `PSL_IMAGE=ghcr.io/dahokeypokey/psl@sha256:<image-digest>`. Protect that digest by adding it to `protected_digests` in `.github/ghcr-protection.json` on `main` (durable across scheduled runs, and honored by a run already in progress) or through the cleanup dispatch input for a single manual run. Both channel tags can move; none is a rollback identifier.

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
- `backend/app/main.py` keeps `/healthz` as lightweight liveness and exposes `/readyz` as bounded PostgreSQL readiness. `/readyz` also answers 503 `{"status": "not_ready"}` while the database's Alembic revision (`alembic_version`) is not the migration head the app read from its own migrations at start-up: behind, ahead, or never migrated. When it can read a revision that differs, it logs one warning naming both revisions, once per revision rather than on every poll. Any failure to read the revision (for example an unreachable database, a missing `alembic_version` table or a missing permission) answers the same 503 without that warning. It turns ready by itself once `alembic upgrade head` finishes; the app never migrates itself. It mounts `/api/v1/*` API routes first, serves built static files from `/frontend/dist` when present, and falls back non-API paths to `index.html` for the SPA. This includes root-level frontend files such as `/psl-symbol.png` and `/favicon-psl.png`.
- `backend/app/main.py` also adds baseline response security headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a locked-down `Permissions-Policy` for geolocation, microphone, and camera. Outside local environments it also sets `Strict-Transport-Security`, which takes effect only when the reverse proxy serves HTTPS and keeps the header.
- Cookie-authenticated `POST`, `PUT`, `PATCH`, and `DELETE` requests require a trusted `Origin`; when `Origin` is absent, a trusted `Referer` origin is accepted. Missing, malformed, privacy-fully-stripped, or untrusted browser signals are rejected. Trust uses `PSL_FRONTEND_BASE_URL` and the request origin, with case-insensitive hosts and default-port normalization. Requests without the session cookie remain outside this browser-CSRF check.
- The enforced Content Security Policy defaults resources to same-origin, permits only same-origin scripts and connections, blocks objects and framing, restricts form actions, allows local fonts/styles, and permits card/set images from `cards.scryfall.io` and `svgs.scryfall.io` plus generated `data:` avatars. `style-src-attr 'unsafe-inline'` is limited to existing React inline style attributes; scripts never allow `unsafe-inline` or `unsafe-eval`.
- `compose.yaml` defines service/container `PSL`, the configured `PSL_IMAGE`, loopback-only port `127.0.0.1:8000:8000`, and named volume `psl_avatars:/app/data/avatars` for avatar persistence.
- The runtime process uses fixed UID/GID `10001:10001`. The image owns `/app/data/avatars`; bind-mounted host paths must be pre-created writable by that identity. Compose drops all capabilities and enables `no-new-privileges`; the root filesystem remains writable pending target-specific validation.
- Dockerfile `HEALTHCHECK` calls `/readyz` through Python's standard library. Compose inherits that image healthcheck; no curl/wget dependency is required. A container on a database at another migration revision shows unhealthy until the revisions match (after a forgotten migration, until it runs); Docker doesn't restart it for that.
- `nightly` and `latest` are moving GHCR tags. Production-like deployments must set `PSL_IMAGE` to an immutable digest from the approved `main` publication summary. Dockerfile base images use explicit runtime version/suite tags, while uv remains pinned to the project-required version; review base images monthly and after critical CVEs.
- Runtime configuration is supplied through explicit Compose `environment:` entries. The beta template is audited against Compose and Pydantic settings. Default-only backend settings are `PSL_APP_NAME` and Dockerfile-supplied `PSL_PROFILE_AVATAR_STORAGE_DIR=/app/data/avatars`.

Required operator-supplied values are `FORWARDED_ALLOW_IPS` (the reverse proxy's exact Docker-visible address or network; never `*` while the API is directly reachable; behind Cloudflare also see [Client address behind Cloudflare](#client-address-behind-cloudflare)), `PSL_FRONTEND_BASE_URL`, `PSL_DATABASE_URL`, `PSL_AUTH_RATE_LIMIT_KEY`, `PSL_AUDIT_CORRELATION_KEY`, `PSL_EMAIL_FROM`, and `PSL_RESEND_API_KEY`; `PSL_EMAIL_REPLY_TO` is optional and reaches Resend when configured. Optional bootstrap admin values are supplied only when using `python -m app.cli.admin bootstrap-admin-from-env`. Every production-like web worker must use the same non-empty `PSL_AUTH_RATE_LIMIT_KEY` and `PSL_AUDIT_CORRELATION_KEY`; these must be separate secrets. Local/development/test environments may use local ephemeral fallbacks. `PSL_EMAIL_PROVIDER=resend` requires Resend-side API key, verified sender/domain, and recipient/account authorization; Resend `403` responses surface as backend email-send failures.

Outside `local`, `development`, and `test` the web app refuses to start, with an error that names the setting, when `PSL_AUTH_RATE_LIMIT_KEY` is missing or blank, `PSL_EMAIL_PROVIDER` is not `resend` or `PSL_RESEND_API_KEY` or `PSL_EMAIL_FROM` is missing or blank, `PSL_FRONTEND_BASE_URL` is a loopback host (the `http://localhost:5173` default included), or `FORWARDED_ALLOW_IPS` is unset, blank, or `*`. Each of these would otherwise start with `/readyz` green and then fail every player: sign-ins 503, resets and invites 500, signed-in changes 403, or sign-in limits counting the wrong address. The check runs only in the web app, so the `migrate` and `bootstrap-admin` services start without these values.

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
- Commissioner: `/commissioner`, `/commissioner/create-season`, `/commissioner/upcoming-seasons`, `/commissioner/seasons/:seasonId/rules` (Season Rules), `/commissioner/seasons/:seasonId/manage` (Manage Season); `/commissioner/seasons/:seasonId` and other sections redirect to `/commissioner`.
- Admin: `/admin`, `/admin/:section`.

Every guarded page, and any unknown address, shows the same card for a disabled account (`Log in as someone else`) and for a session that failed to load (`Try again`). A viewer's window (`/window/` paths) shows them, and `Page not found`, inside its own frame; its disabled-account card has no account switch (`Log in as someone else`).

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

Every request body is capped in the app (`backend/app/main.py`): 16 KiB for paths under `/api/v1/auth/`, 6 MiB for paths under `/api/v1/imports/` and for `PUT /api/v1/profile/me/avatar` and `PUT /api/v1/profile/me/vault` (the Vault save sends the whole Vault), 2 MiB for `PUT /api/v1/profile/me/decks/{deck_id}/cards` (the save sends every copy, and an imported deck may have 10,000 cards), and 1 MiB for every other route, the season deck cards save included. A new large-upload route adds its path next to these limits. A declared `Content-Length` over the cap gets `413 request_body_too_large` before routing. Any other body is counted as the app reads it: once the count passes the cap, the app's answer is replaced with that 413, or, if the response has already started, the connection is dropped instead. Tighter route limits apply when they are reached first: the 5 MB avatar and import caps answer with their own codes.

Backup, restore, and migrating an existing avatar bind mount into the volume: [Avatar volume backup and restore](../database/README.md#avatar-volume-backup-and-restore).

The app sets baseline browser hardening headers, including HSTS outside local environments, on all responses. TLS termination, request-size limits at the edge, access logs, backups, and live proxy settings remain operator/deployment concerns outside this app-only Compose file.

## Commissioner portal

The Commissioner portal uses existing PSL styling and is organized as an operational control panel:

- `/commissioner` focuses the current season, otherwise the latest completed one, otherwise the next upcoming one.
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
