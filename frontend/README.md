# PSL Frontend

This is the Progressive Sealed League React/Vite frontend.

Current status:

- Current architecture and app-surface documentation is reconciled in `docs/software/README.md`.
- Task 006 created the frontend package/tooling foundation, app shell, typed API client, router foundation, Bulma/app CSS, and focused tests.
- Task 007 created login, signup, verification-required and `/verify-email` routes, protected/public route guards, logout behavior, auth API mutation methods, protected `/home`, and focused route/form tests.
- Task 008 closeout reran the focused Story 001 frontend auth/app route tests.
- Story 002 task 004 added authenticated global card/set search UI, Admin-only Scryfall sync status/control UI, typed card/Admin API clients, route wiring, and focused API/route tests.
- Story 002 task 005 closeout reran full frontend Vitest.
- Story 003 task 004 added the earlier competitive search/create/detail/settings pages, commissioner participant/invite controls, authenticated invite-token accept/decline, Home notification surfaces, typed API methods, route wiring, and focused tests; this is historical context superseded by Story 004A.
- Story 003 task 005 closeout reran focused historical frontend tests and full frontend Vitest.
- Story 003A task 001 added `/verify-email` query-token scrubbing after token capture.
- Story 003A task 002 made the shared API client default to the same-origin `/api/v1` backend contract, added a local Vite dev proxy for `/api/v1`, and rejected absolute `VITE_API_BASE_URL` values before credentialed requests are sent.
- Story 003A task 005 closeout reran full frontend Vitest and frontend typecheck.
- Story 004 task 002 added an earlier member/Admin selected-set browser on the previous detail pages, backed by the previous selected-set API; this is historical context superseded by Story 004A.
- Story 004 task 003 added frontend card-pool quantity controls and member-visible pool views on the previous detail pages, backed by the previous card-pool APIs; this is historical context superseded by Story 004A.
- Story 004 task 004 closeout reran focused Story 004 frontend card/competitive/vault validation.
- Story 004A task 006 replaced the active frontend competitive flows with `/profile`, `/seasons`, `/seasons/:seasonId`, and `/season-invites`, with `/home` kept as the authenticated app entry point.
- Story 004A task 007 made the former standalone `/cards` experience image-first with set/color/rarity/mana-value filters and a card-detail modal.
- Story 004A task 009 reconciled frontend documentation with the active season-first routes.
- The live walkthrough UI pass applied the requested dark palette, simplified the login-only landing page, made the unauthenticated PSL brand inert, routes the authenticated PSL brand to `/home`, replaced the logout nav button with an avatar menu, added frontend-only profile header/sidebar placeholders, and removed navbar click-focus boxes.
- Story V2-001 added frontend RBAC gates: auth/session normalization preserves assigned `roles` and effective `permissions`, Scryfall sync navigation and route access require `scryfall_sync.read`, manual sync is disabled without `scryfall_sync.write`, and Admin notification grouping uses Admin-facing read permissions instead of the `admin` role name.
- Story V2-003 removed dead league frontend API/page files and active league-shaped aliases. Active frontend routes and API clients are season-first.
- Story V2-004 added permission-gated Commissioner and Admin portal shells, member-facing season overview content, lifecycle/publish/archive actions, capability-driven participant controls, and honest Schedule/Disputes/Decks placeholders for future modules.
- Story V2-006 task 005 wired `/vault` to the real current-user profile-vault APIs, added permitted season-vault owner targeting in season details, and routed the playoffs `Season Vault / Decks` entry into the season details workspace.
- Story V2-007 task 005 wired `/vault` to the real profile-deck APIs, added `/seasons/:seasonId/season-vault-deck-builder`, and connected season detail/playoff entry points to real season-deck save/copy/delete/reorder/export flows.
- Story V2-008 subtask 006 removed the deprecated standalone `/cards` route/page while preserving the shared cards API contract for vault and season-selected-set search.
- Story V2-008 subtask 023 removed active season visibility, description, join policy, season search, and join-request workflows so seasons are invite-only through commissioner-sent invites.
- Story V2-008 subtask 029 added `/commissioner/upcoming-seasons` for published future-start seasons, username-only member invite search, optional setting edits with confirmation, and partial-success multi-invite sends. Subtask 032 added pending-invite cancellation and follow-up layout/button polish. Subtasks 033-034 made upcoming rows and the Members section collapsed by default and render all returned upcoming seasons in start-date order. Subtask 035 added open-editor season cancellation with two confirmation windows. Subtasks 041-042 made `/commissioner` the focused season Dashboard, removed the Current Season sidebar item, added current-season summary/member cards, added current-season schedule editing for future scheduled matches, and added current-season cancel/delete through the same two-confirmation flow.
- Story V2-008 subtask 036 added a profile Notifications sidebar action for unread season invite messages, in-app invite accept/decline by invite id, and a Home Profile-card unread badge.
- Story V2-008 subtask 037 added backend-backed Create Season date defaults and regular-season-end-driven playoff start defaults.
- The current authenticated shell uses `/home` as a real landing page, adds an honest `/history` placeholder route, derives `Season / Playoffs` links from current-season profile data, shows unread notification counts on the Profile card, and keeps home/profile/vault/history navigation in the avatar-menu flow.
- The current profile dashboard exposes editable username/title/avatar controls, current-season summary cards, separate league/playoff stat panels, a Notifications view for unread invite messages, sidebar placeholders, and a placeholder `League Insights` section.
- Current landing page exposes login only. Account creation is invite-only through `/signup` invite links, and the landing page does not link to `/signup`.
- React with Vite and TypeScript where needed is the approved frontend direction.
- Bulma plus app-specific CSS/CSS Modules is the approved beta styling direction.
- lucide-react is the approved beta icon direction.
- No React component library is approved for beta.
- The refined beta scope now uses a shared saved-vault contract: `/vault` is the long-lived profile vault, season vaults remain season-scoped, and profile/season deck persistence is live even though the `/profile` deck-count summary still depends on the placeholder backend aggregate.
- Frontend tooling uses `npm`.
- `npm.cmd run security:audit` runs the checked-in-lockfile dependency audit and fails on unapproved high or critical findings. See `docs/security/dependency-audit.md` for the exception policy.

## Verified local commands

Run from `frontend/`. On this Windows/PowerShell setup, use `npm.cmd` because `npm.ps1` may be blocked by execution policy.

CI and the Docker build use the Node major version in `frontend/.nvmrc`. With nvm-sh, `nvm use` reads it; with NVM for Windows, run `nvm use <installed 22.x version>`. Vitest also runs on newer Node because `tests/setup.ts` restores jsdom's `localStorage`, which Node 25+ hides behind its own global.

```powershell
npm.cmd install
npm.cmd run lint
npm.cmd run dev -- --host 127.0.0.1 --port 5173
npm.cmd test -- tests/api/auth.test.ts tests/app/app-shell.test.tsx tests/app/auth-routes.test.tsx
npm.cmd test -- tests/api/auth.test.ts tests/api/cards.test.ts tests/api/admin.test.ts tests/app/app-shell.test.tsx tests/app/auth-routes.test.tsx tests/app/admin-card-routes.test.tsx
npm.cmd test -- tests/api/seasons.test.ts tests/app/season-routes.test.tsx
npm.cmd test -- tests/api/cards.test.ts tests/api/seasons.test.ts tests/app/season-routes.test.tsx
npm.cmd test -- tests/api/cards.test.ts tests/api/seasons.test.ts tests/api/vault.test.ts tests/app/season-routes.test.tsx
npm.cmd test -- tests/api/decks.test.ts tests/app/vault-navigation.test.tsx tests/app/vault-search.test.tsx tests/app/vault-selection.test.tsx tests/app/vault-drag-drop.test.tsx tests/app/vault-persistence.test.tsx tests/app/vault-deck-filters.test.tsx tests/app/season-routes.test.tsx
npm.cmd test -- tests/api/auth.test.ts tests/app/app-shell.test.tsx tests/app/admin-card-routes.test.tsx
npm.cmd test -- tests/api/seasons.test.ts tests/api/admin.test.ts tests/app/commissioner-portal-routes.test.tsx tests/app/admin-portal-routes.test.tsx tests/app/season-routes.test.tsx tests/app/app-shell.test.tsx
npm.cmd test
npm.cmd run test:coverage
npm.cmd run typecheck
npm.cmd run build
npm.cmd run security:audit
```

The user has approved Codex to run `npm.cmd test`, `npm.cmd run test:coverage`, typecheck, build, and repo-relevant network validation when relevant for PSL. Coverage writes `frontend/coverage/` reports locally; CI publishes text summaries and uploads HTML, LCOV, JSON, and summary artifacts. Branch coverage is enabled without an enforced threshold until the baseline is reviewed. The build writes a local `dist/` artifact. Keep generated dependency/build artifacts out of commits. Task 008 reran the focused frontend Story 001 test command. Story 002 task 004 reran the focused frontend auth/card/Admin route test command. Story 002 task 005 reran full frontend Vitest with 6 files and 23 tests passing. Story 003 and Story 004 frontend validation is historical and was later superseded by Story 004A season-first frontend coverage plus V2-003 cleanup. Story 003A task 001 reran focused auth API/route tests with 14 tests passing. Story 003A task 002 reran full frontend Vitest with 9 files and 38 tests passing, and `npm.cmd run typecheck` passed. Story 003A task 005 reran full frontend Vitest with 9 files and 38 tests passing, and `npm.cmd run typecheck` passed. Story 004A task 006 reran focused season/auth/API tests with 25 tests passing, full frontend Vitest with 42 tests passing, frontend typecheck, and frontend build. Story 004A task 007 reran focused card API/route tests with 8 tests passing, full frontend Vitest with 43 tests passing, frontend typecheck, and frontend build. The live walkthrough UI pass reran focused app-shell/auth/season route tests with 17 tests passing, full frontend Vitest with 45 tests passing, and frontend build. The profile/nav live-review follow-up reran focused app-shell tests and frontend typecheck, then verified the navbar click-focus fix in the in-app Browser in dark and light mode. Story V2-001 RBAC closeout reran focused frontend RBAC gate tests with 31 tests passing. Story V2-003 cleanup validation reran the current season/card/vault/auth/Admin route regression with 47 tests passing across 7 files, and frontend typecheck/build passed. Story V2-004 closeout reran focused season/Admin/Commissioner/app-shell route tests with 33 tests passing across 6 files, full frontend Vitest with 75 tests passing across 12 files, frontend typecheck, and frontend build. Story V2-007 task 005 reran focused deck/vault/season tests with 32 tests passing, and the Task 006 closeout reran full frontend Vitest with `117 passed, 1 failed` because `tests/app/app-shell.test.tsx > AppShell > logs out from the demo top navbar` could not find the accessible `Log in` button after logout; frontend typecheck and build still passed, with the existing Vite chunk-size warning during build.

## Playwright E2E

Playwright covers Chromium-first auth, route guards/RBAC, season detail and Commissioner draft actions, profile title persistence, vault/deck persistence, and unauthenticated deep links against real frontend/backend/PostgreSQL services.

From a throwaway local PostgreSQL database, run from `backend/`:

```powershell
$env:PSL_ENVIRONMENT='test'
$env:PSL_DATABASE_URL='postgresql+asyncpg://psl_e2e:psl_e2e_password@localhost:5432/psl_e2e'
$env:PSL_DATABASE_SCHEMA='psl_e2e'
$env:PSL_E2E_PASSWORD='use-a-local-only-password-with-12-or-more-characters'
uv run alembic upgrade head
$env:PYTHONPATH='.'; uv run python scripts/seed_e2e.py
```

From `frontend/`:

```powershell
npm.cmd install
npm.cmd run e2e:install
$env:PSL_E2E_PASSWORD='use-the-same-local-only-password'
npm.cmd run e2e
npm.cmd run e2e:ui
npm.cmd run e2e:debug
```

`playwright.config.ts` starts FastAPI on `127.0.0.1:8000` and Vite on `127.0.0.1:5173`. The E2E seeder fails closed before opening a database connection unless `PSL_ENVIRONMENT=test`, `PSL_DATABASE_SCHEMA=psl_e2e`, and the PostgreSQL database name is `psl_e2e`. Use only a throwaway E2E database; re-running the seed resets the Issue #11 profile/deck fixtures. Failure traces, screenshots, and videos are written to `frontend/test-results` only when a test fails.

## API Base Contract

The frontend shared API client defaults all credentialed backend requests to the same-origin `/api/v1` path. The Vite dev server proxies `/api/v1` to the local FastAPI backend at `http://127.0.0.1:8000`, so the frontend can run on `http://127.0.0.1:5173` without adding backend CORS middleware.

`VITE_API_BASE_URL` is optional and must be a same-origin path such as `/api/v1` or another reviewed relative path. Absolute URLs and protocol-relative URLs are rejected before fetch is called, because auth, registration, verification, invite, and session requests use cookie credentials and can contain sensitive request bodies. Hosted split-origin deployment and production CORS policy remain deferred deployment-planning decisions.

## API contract types

FastAPI and Pydantic schemas are the API source of truth. The backend exports deterministic `../backend/openapi.json`; `openapi-typescript@7.13.0` generates `src/api/generated/openapi.ts` from that artifact.

From `frontend/`:

```powershell
npm.cmd run api:generate
npm.cmd run api:check
```

`src/api/generated/openapi.ts` is generated output with a tool-owned header. Do not edit it manually. Hand-written API modules keep request/auth/error wrappers and may expose ergonomic camelCase domain types; wire payloads must use generated contract types.

## Docker runtime notes

The root `Dockerfile` builds the frontend with Node 22 and copies `frontend/dist` into the backend image. In the beta Compose runtime, FastAPI serves the built SPA and `/api/v1` from the same origin on container port `8000`, so browser API calls keep the same-origin `/api/v1` contract. `frontend/dist/` remains generated output and is not committed or edited directly.

The Docker build copies only frontend build inputs (`package*.json`, `index.html`, `vite.config.ts`, `tsconfig*.json`, `public/`, and `src/`). Tests, docs, dependency folders, local env files, and existing generated `dist/` are excluded from the Docker build context.

## Routes

Implemented frontend routes currently include:

- `/login` - `Username/Email` plus password login form.
- `/reset-password` - password reset: requests a reset email, or, when opened from a reset link, captures the token, removes it from the visible browser location with route replacement, and submits the new password.
- `/signup` - invite-only registration: without an invite token it shows an invite-only notice; with one it captures the token, removes it from the visible browser location with route replacement, and creates the account. Not linked from the landing page.
- `/verification-required` - safe pending-verification state.
- `/verify-email` - email action-link target that captures a verification token when present, immediately removes the token from the visible browser location with route replacement, and submits the token from component state.
- `/home` - protected landing page with cards for `Profile`, `Season / Playoffs`, `Vault / Deck Builder`, `History`, and permission-gated Commissioner/Admin entry points; the Profile card shows a red unread-notification badge when the current user has unread messages.
- `/history` - protected placeholder route for future season-history/archive work.
- `/profile` - protected current-user profile/dashboard page with editable avatar/title/username controls, current-season summary, league/playoff stats, a sidebar Notifications action for unread invite messages, sidebar placeholders, and a placeholder `League Insights` section.
- `/vault` - protected Vault / Deck Builder surface that loads the current-user saved profile vault, loads real profile decks, and requires explicit Save for both vault and deck changes.
- `/commissioner` - protected Commissioner portal landing with a focused Dashboard for current, upcoming, or recently completed seasons, sidebar actions for Create Season, Upcoming Seasons, and Completed Seasons, current-season summary/member cards, current-season future-match schedule editing, and current-season cancel/delete confirmation.
- `/commissioner/create-season` - protected Create Season form for draft save/reload/delete and save-and-publish, with backend-backed default season start dates and playoff start defaulting to the day after regular season end.
- `/commissioner/upcoming-seasons` - protected Upcoming Seasons page for all returned published scheduled seasons in start-date order, collapsed summary rows, read-only required fields, optional setting edits, a collapsible Members section, username-only member invite search/send/cancel controls, and two-step upcoming-season cancellation from edit mode.
- `/commissioner/seasons/:seasonId` and `/commissioner/seasons/:seasonId/:section` - protected Commissioner portal shell routes that currently fall back to the Dashboard until dedicated season subsections are rebuilt.
- `/admin` and `/admin/:section` - protected Admin portal shell with Users, Roles & Permissions, Scryfall Sync, Health, Audit, and a Commissioner portal link when permitted.
- `/admin/scryfall-sync` - legacy-compatible protected Admin sync status/control page behavior now reused inside the Admin portal Scryfall Sync section.
- `/seasons` - protected compatibility redirect to `/home`.
- `/seasons/:seasonId` - protected season/playoff surface for the active season module.
- `/seasons/:seasonId/season-vault-deck-builder` - protected season-scoped Vault / Deck Builder workspace backed by the real season-vault and season-deck APIs.
- `/seasons/:seasonId/details` - protected participant/Admin season detail page with selected-set browser, owner card-pool quantity controls, member-visible pool views, permitted season-vault owner targeting, live season deck entry points, and commissioner/Admin settings, participant, and invite controls where permitted.
- `/season-invites` - protected invite-token accept/decline page.

Session state is kept in React memory and backend auth calls use cookie credentials for the HttpOnly session cookie. The frontend does not store auth tokens in browser storage. The only browser storage is the non-sensitive Deck Library density preference (`psl.deckLibrary.density`).

Authenticated shell behavior:

- The PSL navbar brand routes authenticated users to `/home`.
- The avatar menu swaps between `Home`, `Profile`, `Season / Playoffs`, `Vault / Deck Builder`, and `History`, omitting the current section and disabling `Season / Playoffs` when no current/upcoming season link exists.
- The `Season / Playoffs` card on `/home` is derived from `profile.currentSeason`, pointing at the current or upcoming season route when one is available.

## Card Search

Story 002 task 004 introduced shared authenticated card/set search flows.
Story 004A task 007 made the former standalone `/cards` experience image-first with set, color, rarity, mana-value, ordering, blank A-Z browse, and card-detail modal behavior.
Story V2-008 subtask 006 later removed the standalone `/cards` route/page, so live card search now appears through `/vault` and season selected-set browsing instead.

The frontend calls only PSL backend APIs:

- `GET /api/v1/cards/search`
- `GET /api/v1/cards/sets/search`
- `GET /api/v1/seasons/{season_id}/selected-set/cards`

The browser does not call Scryfall directly and does not receive Scryfall credentials. Search errors are displayed with safe user-facing messages from the typed API client.

## Admin Scryfall Sync

Story 002 task 004 added an Admin-only Scryfall sync page at `/admin/scryfall-sync`, Story V2-001 moved visible gates to effective permissions, and Story V2-004 reused the same sync panel inside `/admin/scryfall-sync` as part of the Admin portal shell.

The frontend calls only PSL backend Admin APIs:

- `GET /api/v1/admin/scryfall-sync`
- `POST /api/v1/admin/scryfall-sync` - answers `202 Accepted` and runs the sync in the background, because a full import outlasts Cloudflare's request timeout. While the status reports a running sync, the page checks status every 5 seconds until the run finishes.

The app shell shows the Scryfall sync navigation item for users whose current session permissions include `scryfall_sync.read`. The route is protected with the same permission. The page loads status for users with `scryfall_sync.read` and disables `Run sync` unless the user also has `scryfall_sync.write`. Backend authorization remains authoritative; frontend permission checks are user-experience gates only.

## Vault and Season Vaults

Card Search, Vault, and Season Pool source panels reuse the shared library heading, toolbar, and accessible density controls. The builder starts with Large density; switching Small/Large changes card presentation without changing API page size, submitted search, filters, ordering, or pagination. Season Pool remains read-only, including its ownership quantities and deck-copy-limit feedback.

Vault and Season Pool (not Card Search) also have a grid/table view. The table shows Art, Name, Mana cost, Mana value, Type, Set, Rarity, and Quantity (owned copies), a Selected column with the grid's +/- selected-copy count for checked rows (up to the owned quantity; dragging moves that many copies), and a Delete action in the profile Vault only. Switching views uses the already-loaded results: no new request, and page, filters, order, and selection stay as they were. Rows keep card details on the name button and can be dragged into a deck. Density is disabled in table view. The view is held in React memory and starts in grid on every load.

The Deck Library has deck name search, sort (library order, deck name, card count, last updated), an exact color-identity filter (W, U, B, R, G, or colorless), a grid/table view, and Small/Large deck-box density. Density is disabled in table view. Sorting and filtering never change saved deck order. Only density persists, in `localStorage` key `psl.deckLibrary.density`. If storage is blocked or holds an invalid value, density falls back to Large, and a choice made while storage is blocked still lasts for the visit.

Card details from every source and from the deck open one shared card inspector dialog (card image with a face toggle, rules, printing). Focus moves into it on open and back to the opener on close. The open deck's header shows its name, its card count against the minimum, and Unsaved changes, copy-limit and ownership chips, next to Save, Discard and (season decks only) Export to Profile. The deck switches between Grid and a List grouped by card type (Creatures through Other); both show the same filtered page, and the view starts in grid on every load. A collapsible Deck composition panel charts the whole draft by color, mana value (0–7+) and card type, counting quantities and unsaved changes; lands are left out of the color and curve charts. None of these change the deck or its unsaved state.

Focused regression coverage lives in `tests/app/vault-library-primitives.test.tsx`, `tests/app/vault-search.test.tsx`, `tests/app/vault-persistence.test.tsx`, `tests/app/vault-card-table.test.tsx`, `tests/app/vault-card-inspector.test.tsx`, `tests/app/vault-active-deck-workspace.test.tsx`, `tests/features/vault/deckCardGrouping.test.ts`, `tests/features/vault/deckAnalytics.test.ts`, `tests/app/deck-library-controls.test.tsx`, and `tests/app/deck-library-table.test.tsx`. `e2e/vault.spec.ts` checks density and pagination in a half-width pane inside the existing signed-in Vault journey, avoiding an extra login against the auth rate limit. The same journey checks the Vault card table switch without a new request or page change, the Deck Library grid and table layouts, and checks that a five-color deck's identity pips fit the deck box in both densities at 1440px and 390px. It also opens the card inspector from a table row in a short viewport (focus moves in and returns), and checks the deck List view's rows in two columns and in one. See the [shared workspace architecture](../docs/software/README.md#vault-and-season-pool-library).

Story V2-006 task 005 wired the live saved-vault frontend:

- `/vault` loads current-user saved vault data through `GET /api/v1/profile/me/vault`, keeps vault edits draft-local until explicit `Save Vault`, and persists through `PUT /api/v1/profile/me/vault`.
- Season detail supports permitted owner-targeted season-vault reads and writes through `GET /api/v1/seasons/{season_id}/card-pools/{owner_user_id}` and `PUT /api/v1/seasons/{season_id}/card-pool/entries`.
- The season playoffs surface routes `Season Vault / Decks` into the season details workspace rather than introducing a separate season-vault route.

Story V2-007 task 005 wired the live deck frontend:

- `/vault` loads profile decks through `GET /api/v1/profile/me/decks`, persists explicit profile-deck saves through `PUT /api/v1/profile/me/decks/{deck_id}/cards`, and supports create/copy/delete/reorder flows against the real backend contract.
- `/seasons/:seasonId/season-vault-deck-builder` loads season decks through the `/api/v1/seasons/{season_id}/decks...` routes, persists explicit season-deck saves, and supports copy/delete/reorder/export flows against the real backend contract.
- Season-deck export is one-way only: the frontend creates a new profile-deck snapshot through `POST /api/v1/seasons/{season_id}/decks/{deck_id}/export`.

## Seasons, Portals, and Invites

Story 004A task 006 moved the active competitive frontend to season-first routes backed by the PSL backend only:

- The legacy `/seasons` browser route redirects to `/home`; season discovery/search does not currently live on a standalone frontend route.
- The main season page at `/seasons/:seasonId` loads real season detail, standings, published schedule, participants, playoff bracket, and selected match-week card-pool data.
- Season detail at `/seasons/:seasonId/details` calls participant/Admin season detail and participant endpoints, then shows settings, participant removal, invite, and publish/archive controls only when permitted by the current user role/capability data.
- Season detail at `/seasons/:seasonId/details` shows a member current-season overview with regular-season dates, playoff timing, deck rules, `America/New_York` rules timezone, an honest Schedule placeholder, and a live `Open Season Vault / Deck Builder` CTA for season deck work.
- Season detail lets participants/Admins browse and search the selected set through `GET /api/v1/seasons/{season_id}/selected-set/cards`; blank queries are omitted from the request.
- Season detail lets active participants save their own selected-set card quantities through `PUT /api/v1/seasons/{season_id}/card-pool/entries`, with finish and non-negative integer controls.
- Season detail lets active participants view member-visible pool data through `GET /api/v1/seasons/{season_id}/card-pools/{owner_user_id}` without rendering owner email or unrelated PII.
- The Commissioner portal at `/commissioner`, `/commissioner/create-season`, and `/commissioner/upcoming-seasons` is permission-gated by season-management permissions or the Admin role and appears in primary navigation for permitted users. `/commissioner` selects the active current season first, otherwise the next upcoming season, otherwise the recently completed season during the one-week buffer; current-season Dashboard content shows league/week/end/playoff timing, member cards, editable future scheduled matches, and current-season cancel/delete with two confirmations. `/commissioner/create-season` loads backend-backed default season start dates, defaults playoff start to the day after regular season end until manually overridden, and blocks publish readiness when playoff start is not after regular season end. `/commissioner/upcoming-seasons` loads all returned published scheduled seasons as start-date-ordered collapsed rows, shows accepted members as `active/limit`, keeps publish-required fields read-only, lets Commissioners edit optional settings with a confirmation modal, keeps the Members section collapsed until opened, and searches invite candidates by username/display name while rendering username only. Commissioners can send individual or selected invites, cancel pending invites, and cancel/delete an upcoming season from edit mode after two confirmation windows. `/commissioner/seasons/:seasonId` and `/commissioner/seasons/:seasonId/:section` still mount the portal shell but currently fall back to Dashboard.
- The Admin portal at `/admin` and `/admin/:section` is permission-gated by Admin permissions or the Admin role and provides Users, Roles & Permissions, Scryfall Sync, Health, and Audit sections. Roles & Permissions reads the existing RBAC catalog APIs. Users, Health, and Audit use the backend member-list, database-health, and audit-feed endpoints. Member role assignment/removal refreshes the backend member list so displayed roles and effective permissions remain server-authoritative.
- Invite accept/decline at `/season-invites` reads the initial email-link token from the browser URL, immediately removes it from visible browser location with route replacement, and sends the token only in authenticated request bodies to the backend accept/decline endpoints.
- Profile notifications use `GET /api/v1/seasons/notifications`, mark selected unread messages read, and accept or decline invite notifications through invite-id endpoints without exposing raw invite tokens.

Backend authorization remains authoritative. Frontend permission checks are user-experience gates only.

Known limitation: full invite-list endpoints are not implemented yet. Season detail invite UI outside `/commissioner/upcoming-seasons` may still ask for the invitee user ID where needed. Completed Seasons remains a placeholder sidebar action; dedicated Current Season sidebar content was replaced by the focused Dashboard.

## Frontend areas

- `src/app/` - app shell and application-level wiring.
- `src/routes/` - route definitions.
- `src/api/` - typed backend API access.
- `src/components/` - shared UI primitives.
- `src/styles/` - styling.
- `src/types/` - TypeScript types and DTOs.
- `src/features/` - feature-oriented UI boundaries.
- `tests/` - frontend tests.

## Frontend dependency baseline

- React
- React DOM
- Vite
- TypeScript
- @vitejs/plugin-react
- React Router
- Vitest
- Testing Library
- user-event
- jsdom
- Bulma
- lucide-react

Refined beta frontend scope:

- Auth screens for self-registration, email verification, login, password reset, password change, and current-user loading.
- Profile dashboard with upcoming match context, result reminders, card-pool summaries, and deck shortcuts.
- Profile-owned season discovery/search and season history surfaces.
- Participant-only season pages with selected set, schedule, leaderboard, history, visible disputes, member-visible card pools, and member-visible decks.
- Commissioner controls for settings, selected set, `season_start_date`, `week_start_day`, `season_end_date`, playoff settings, participant invites, schedule generation/edit/publish, result overrides, and dispute resolution.
- Selected-set card browsing, shared profile-vault load/save, and season-scoped card-pool quantity entry.
- Season deck list and deck builder with up to 5 decks per user per season, deck minimum validation, and optional max-copies-per-card validation.
- Match result draft/save/submit flow and dispute status display.
- Regular-season standings finalization, playoff draft bracket review/edit, bracket finalization, and Admin override states.
- Season participant and user profile record views showing regular-season W-L with playoff W-L in parentheses.
- Admin views for role/permission management and Scryfall sync status, with placeholders for user list, health, and audit until safe backend endpoints exist.

Planned frontend validation focus:

- Route guards and current-user loading.
- Auth forms and account forms.
- API error states.
- Permission UI.
- Deck validation display.
- Match result submission flow.
- Commissioner controls.

Not implemented yet:

- Password reset API support and the final password reset/password change UI flow.
- `/history`, non-notification profile sidebar actions, and the `League Insights` dashboard section beyond their current placeholder states.
- Broader profile/account settings beyond username, title, and avatar edits.
- Deck rename, submitted/active deck state, playoff-specific deck locks, and `/profile` deck-count summary reconciliation for persisted decks.
- Full invite-list management UI.
- Backend-owned notification summary and explicit notification audience/category workflow.
- A component library.
