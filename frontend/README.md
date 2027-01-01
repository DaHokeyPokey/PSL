# PSL Frontend

This is the Progressive Sealed League React/Vite frontend. Architecture and app surfaces are documented in [docs/software/README.md](../docs/software/README.md); completed implementation history is in [project history](../docs/history/README.md).

## Overview

- React with Vite and TypeScript, styled with Bulma plus app-specific CSS. Icons come from lucide-react; no React component library is used.
- Frontend tooling uses `npm`.
- The landing page exposes login only. Account creation is invite-only through `/signup` invite links, and the landing page does not link to `/signup`.
- `/vault` is the long-lived profile vault, season vaults stay season-scoped, and profile and season deck persistence is live.
- `npm.cmd run security:audit` runs the checked-in-lockfile dependency audit and fails on unapproved high or critical findings. See [the dependency security audit](../docs/security/dependency-audit.md) for the exception policy.

## Local commands

Run from `frontend/`. On Windows/PowerShell, use `npm.cmd` because `npm.ps1` may be blocked by execution policy.

CI and the Docker build use the Node major version in `frontend/.nvmrc`. With nvm-sh, `nvm use` reads it; with NVM for Windows, run `nvm use <installed 22.x version>`. The tests need 22.22.2 or a newer 22.x, because jsdom does. Vitest also runs on Node 24.15 or a newer 24.x, and on Node 26 or newer: `tests/setup.ts` restores jsdom's `localStorage`, which Node 25+ hides behind its own global.

```powershell
npm.cmd install
npm.cmd run dev -- --host 127.0.0.1 --port 5173
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd test -- tests/app/season-routes.test.tsx   # one focused file
npm.cmd run test:coverage
npm.cmd run api:check
npm.cmd run build
npm.cmd run security:audit
```

For a scoped change, run the focused test files for that area under `tests/api/` and `tests/app/`. Coverage writes `frontend/coverage/` reports locally; CI publishes text summaries and uploads HTML, LCOV, JSON, and summary artifacts. Branch coverage is enabled without an enforced threshold. The build writes a local `dist/` artifact. Keep generated dependency/build artifacts out of commits.

## Playwright E2E

Playwright covers Chromium-first auth, route guards/RBAC, season detail and Commissioner draft actions, profile title persistence, vault/deck persistence, card imports, and unauthenticated deep links against real frontend/backend/PostgreSQL services.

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

`playwright.config.ts` starts FastAPI on `127.0.0.1:8000` and Vite on `127.0.0.1:5173`. The E2E seeder fails closed before opening a database connection unless `PSL_ENVIRONMENT=test`, `PSL_DATABASE_SCHEMA=psl_e2e`, and the PostgreSQL database name is `psl_e2e`. Use only a throwaway E2E database; re-running the seed resets the profile/deck fixtures. For the import journeys it also adds a small fixed card catalog (`E2E_CATALOG_SETS` and `E2E_CATALOG_CARDS` in `backend/scripts/seed_e2e.py`; missing rows are inserted, none are deleted) and resets `psl_member_03`'s Vault entries for those cards. Failure traces, screenshots, and videos are written to `frontend/test-results` only when a test fails.

## API Base Contract

The frontend shared API client defaults all credentialed backend requests to the same-origin `/api/v1` path. The Vite dev server proxies `/api/v1` to the local FastAPI backend at `http://127.0.0.1:8000`, so the frontend can run on `http://127.0.0.1:5173` without adding backend CORS middleware.

`VITE_API_BASE_URL` is optional and must be a same-origin path such as `/api/v1` or another reviewed relative path. Absolute URLs and protocol-relative URLs are rejected before fetch is called, because auth, registration, verification, invite, and session requests use cookie credentials and can contain sensitive request bodies. Hosted split-origin deployment and production CORS policy remain deferred deployment-planning decisions.

## Season sandbox toolbar

Test-only. The frontend has no setting for it; the backend's `PSL_SANDBOX_ENABLED` decides. After sign-in, `AppShell.tsx` calls `GET /api/v1/sandbox/status` once and renders `SandboxToolbar.tsx` only when it answers, and never in a viewer's own window (`/window/` paths), which still uses the sandbox date. With the sandbox off, the route is not mounted, the backend answers `404`, and no toolbar appears, so the same build works with the Vite dev server and the Docker beta image. App code reads the time through `appNow()` or `appDate()` in `src/app/sandboxClock.ts`, which add the sandbox offset; an ESLint rule blocks direct `Date.now()` and `new Date()` calls elsewhere. Setup and a full walkthrough: [Testing a season in the sandbox](../docs/software/season-sandbox.md).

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

The Docker build copies only frontend build inputs (`package*.json`, `index.html`, `vite.config.ts`, `tsconfig*.json`, `public/`, and `src/`). `.dockerignore` keeps tests, the README files, dependency folders, local env files, and existing generated `dist/` out of the Docker build context.

## Routes

Implemented frontend routes currently include:

- `/login` - `Username/Email` plus password login form.
- `/reset-password` - password reset: requests a reset email, or, when opened from a reset link, captures the token, removes it from the visible browser location with route replacement, and submits the new password.
- `/signup` - invite-only registration: without an invite token it shows an invite-only notice; with one it captures the token, removes it from the visible browser location with route replacement, and creates the account. Not linked from the landing page.
- `/verification-required` - safe pending-verification state. Signed in, its way out is `Sign out`; signed out, `Back to log in`. `/verify-email` shows the same page.
- `/verify-email` - email action-link target that captures a verification token when present, immediately removes the token from the visible browser location with route replacement, and submits the token from component state.
- `/home` - protected start page for the week: a season band (the current season's stage and week with `Continue season`, an upcoming season's start and settings with `View season`, or why there is none), `Your week` cards for a player in the current season (`Your match` with its next step, `Standing`, `Weekly Add` with the packs left and the season workspace's Weekly Add button, and the latest unread `Notifications` with `All notifications`, which opens Profile's Notifications view), and one row of destination tiles (`Profile`, with a red unread-notification badge, `Vault / Deck Builder`, and the permission-gated Commissioner and Admin entry points). In the playoffs (a published bracket, which wins over the phase, or the pre-playoff and playoff phases) the band reads `Playoffs` and `Your match` is the player's bracket match, says what it waits for (`Waiting for the playoff bracket`, `Waiting for your opponent`), or reads `No playoff match` once the player has none left. After the playoff window with no published bracket (the `archive_ready`, `archive_overdue` and `archived` phases) the band reads `Season over`, without the `Active` chip, and `Your match` reads `No match to play`, with no link.
- `/profile?tab=season` (or `decks`, `notifications`, `settings`) - opens `/profile` on that tab; the older `?view=notifications` still opens Notifications, and plain `/profile` starts on the Dashboard.
- `/profile` - protected current-user profile page (#707): a header band with the avatar, username, title and season chip (the chip and title on the Dashboard only; off it the band keeps the avatar, name and `Edit profile`, and a phone shows only the tabs), where `Edit profile` changes the picture, username and title in place, then the tabs. `Dashboard`: one summary row for the current season (standing, record, this week's opponent or bye, `Season details`), League over finished seasons (a career win-rate ring with the career record and best finish, a playoff win-rate ring with the playoff record, appearances, championships and best playoff finish, then Insights; a phone shows only the career ring, record and best finish), Recent form (the last 10 results, streaks and recent matches), the Deck spotlight, and the Vault totals. `Season`: a picker over every season the player was in, current first; the picked season's stat strips and matches (a finished one's final standing, record and decks), the upcoming or no-season state, `Win rate by season`, and `Past seasons`, whose `View ›` picks that season. `Decks`: every season deck across seasons (needs `season_decks.read`), filtered by season and sorted, with a row that opens its matches and their `Match details`. `Notifications`: `Unread` / `All`, each message listed as one row: a dot while unread, who did what, naming the match's week where there is one, such as `Data confirmed your Week 1 result` or `You approved the playoffs` (an invite reads `You're invited to` its season, from its sender), then its season and when it came. Only the picked message shows its message in full: beside the list (under its row on a phone), from its sender or PSL with its time in the viewer's timezone, headed with its season and kind (not on a phone), then its message and an Accept/Decline, Open match, View bracket or View season action. `Settings`: Password, Time zone and Prices, each saved on its own.
- `/vault` - protected Vault / Deck Builder surface that loads the current-user saved profile vault, loads real profile decks, and requires explicit Save for both vault and deck changes. An empty pane shows a tile for each module (`Card search`, `Vault`, `Decks`); once a module is open, the pane shows every module as a tab instead, the one the other pane shows dimmed, and the pane's own Vault tab takes dropped cards as the Vault tile does (#674). Selected cards are added without a drag too, for phones and keyboards (#935): while the other pane shows an open deck, the selection bar of Card Search, the Vault or the Season Pool has `Add to <deck name>`, and Card Search's also has `Add to Vault` (the Vault the other pane shows, or else this pane's). Each adds, checks and refuses as a drop does, except that it refuses while the deck's cards load, where a drop waits (press it again once they have), and after a failed load shows the deck's error and loads the deck again. The page's toast says what it added ("Added 2 cards to Burn.", counting copies) or why it refused, with the selection kept. A deck named Vault gets `Add to deck: <name>`, so it stays apart from `Add to Vault`. With a current or upcoming season (the profile's `currentSeason`, the same season as the top-bar `Season` link) that confirms the viewer is one of its members (`userIsParticipant` from `GET /api/v1/seasons/{season_id}`, #680), the module tiles and tabs add `Season Pool` and `Season Decks`: a tile shows the season's name under its title, and a tab shows it as its tooltip (a dimmed tab's tooltip says the other pane shows it instead). While that check is out, after it fails, or for someone outside the season (such as an Admin), neither the tiles nor the tabs offer them, and nothing opens them; a new viewer or season asks again. They open in either pane, load when first opened, and are the season workspace's own modules (the same pool, filters, Hide lands, card pop-up, Weekly Add button and dialog, and season deck library and editor). Until either opens, the tiles and tabs follow the top bar's current season, changing to a new season's name once it confirms the viewer is a member, or hiding when there is none; once one opens, both keep that season until the page reloads. Season decks take cards only from the Season Pool and profile decks only from Card Search and the Vault: a card dragged from one onto any pane showing the other's modules (a deck, the Vault, the Season Pool or Card Search) is refused with a message and nothing changes (so is a selection's `Add to <deck name>` for the other world's deck), while a deck card dragged out to its own Vault or Season Pool still leaves the deck. A season deck exported to the profile joins the profile Decks at once.
- `/commissioner` - protected Commissioner portal landing with a focused Dashboard for the current, latest completed, or next upcoming season (a season band and a message center for disputed matches; for a current season also cards for what needs the commissioner, future-match schedule editing, member invites, playoff prep, and standings) and a sidebar with the season's Manage season and Season rules, Create a Season, Upcoming Seasons, and Completed Seasons (not built yet).
- `/commissioner/create-season` - protected Create Season form for draft save/reload/delete and save-and-publish, with backend-backed default season start dates and playoff start defaulting to the day after regular season end.
- `/commissioner/upcoming-seasons` - protected Upcoming Seasons page for all returned published scheduled seasons in start-date order, with `Find season`; each row opens to its settings (read-only until `Edit`), members with username-only invite search/send/cancel controls, schedule pairings (generate and shuffle until published), and `Cancel season` in a danger zone with two confirmations.
- `/commissioner/seasons/:seasonId/rules` - protected Season Rules section for writing the season's rules. A save sends the `rules_version` it loaded (or its last save answered). When the rules were saved elsewhere since (`409` `season_rules_stale`), the section loads them again, keeps the typed text in the editor, unsaved, says `These rules changed since you opened them. Check them and save again.` and offers `Use the saved rules` (also when the saved text is back to what it loaded). When the saved rules already match the typed text, it says `These rules were saved elsewhere, and yours match the saved copy.` with nothing left to save. A saved draft in Create a Season does the same, and never sends rules it didn't edit (#969).
- `/commissioner/seasons/:seasonId/manage` - protected Manage Season section, opened by `Manage season` in the sidebar, on the Dashboard, and on each Upcoming Seasons row, for the season's commissioners and Admins: the season's settings (including Season packs, with the server's locks), participants with Remove, card pool corrections for another participant's pool, Archive, and, for an upcoming, active or catch-up season, `Cancel season` in a danger zone with two confirmations.
- `/commissioner/seasons/:seasonId` and other `/commissioner/seasons/:seasonId/:section` paths - redirect to `/commissioner`.
- `/admin` and `/admin/:section` - protected Admin portal shell with Users, Roles & Permissions, Scryfall Sync, Health, Audit, and a Commissioner portal link when permitted.
- `/admin/scryfall-sync` - legacy-compatible protected Admin sync status/control page behavior now reused inside the Admin portal Scryfall Sync section.
- `/seasons` - protected compatibility redirect to `/home`.
- `/seasons/:seasonId` - protected season/playoff surface for the active season module.
- `/seasons/:seasonId/season-vault-deck-builder` - protected season-scoped Vault / Deck Builder workspace (top bar title `Season Pool / Decks`) backed by the real season-vault and season-deck APIs. `?open=pool` opens it with the Season Pool in the first pane and `?open=decks` with the Season Decks library; without `?open` the player picks a module.
- `/seasons/:seasonId/details` - retired; redirects to `/seasons/:seasonId`. Its commissioner tools are the Commissioner portal's Manage Season section.
- `/season-invites` - protected invite-token accept/decline page.

Session state is kept in React memory and backend auth calls use cookie credentials for the HttpOnly session cookie. The frontend does not store auth tokens in browser storage. The only browser storage is the non-sensitive Deck Library density preference (`psl.deckLibrary.density`), plus, while the season sandbox is on, the toolbar's clock offset, collapsed state, and selected season (`psl.sandbox.*` keys).

Session screens (`DisabledSessionCard` and `FailedSessionCard` in `features/auth/AuthResultCard.tsx`), the same on guarded pages and at an unknown address:

- A disabled account gets `Can't sign in`. `Log in as someone else` shows the `/login` form without a request, because the server has already ended the session; the next sign-in goes to `/home`. `/login` shows this card too.
- A session that failed to load gets `Couldn't load your session` with its message and `Try again`. `/login` shows its form instead.
- On a protected page with no unsaved changes, a session the server ended goes to `/login` with an information toast, and signing in returns to that page. At an unknown address it goes to `/login` with neither.
- On a page with unsaved changes, it opens `Sign in again` over the page instead (`AppShell.tsx`, the shared `components/SignInForm`), and the page stays, inert, with its edits (#939). Signing in as the same player closes it with the edits kept; nothing is saved for them, so they press Save again. Another account gets the page anew, without the edits. `Leave without saving` goes to `/login` with the information toast; it waits while a sign-in request is out. A Logout step the player hasn't confirmed yet closes when the dialog opens. A request that can end or replace the session and is still out goes first, with the page kept out of reach and no dialog: a confirmed Logout, a password change or reset, or a session check (the shell counts them through `setSessionRequestHandler` in `api/auth.ts`). When it ends the session (a Logout that signs out or finds the session already over, a password change that succeeds), it ends on `/login` as it does today; when it fails, a failed Logout's step closes, and the dialog opens for the session that ended.
- Each return to a signed-in tab (window `focus`, or the page becoming visible) asks `GET /api/v1/auth/me` again (#941), one check at a time, and not while `Sign in again` is open or a request that can end or replace the session is out. A return after a real leave (a blur or a hide) while a check is out asks again once that check answers; the focus and visibility of one return ask once. When another tab or window signed in as someone else, the page starts over for them as it does after `Sign in again` as another account, a Logout step the first player hasn't confirmed closes, the user menu shuts, the sandbox toolbar goes until its status loads for them, and a toast says `Signed in as <username> in another tab.`, adding `Changes that weren't saved were dropped.` when there were any. Nobody signed in is a session the server ended, as above. The same player changes nothing, and open edits stay.
- A write (any request but `GET` and `HEAD`, Logout included) goes out only for the player who made it, confirmed by the latest check (or the sign-in since), which must have started after the tab's latest leave (a blur or a hide) and return (the shell's gate, `setWriteGate` in `api/client.ts`). A check starting voids the last one's confirmation, and a failed one leaves none. Otherwise the write waits for the check that is out, or starts one itself, also while the tab is away, and goes out once that check finds the same player. When the player leaves and returns before that check answers, the write waits for the check the return starts and goes out once for the same player, with no new click. When it finds another player, the write isn't sent and the page starts over for them as above, unsaved edits dropped (on `Verify your email` when they haven't verified); when it finds nobody, the write isn't sent and the session ends as above. When the check fails, or answers while the tab is still away, the write fails with `Couldn't check who's signed in. Try again.` in the page's own error place, the edit kept, and the player presses Save again, which checks again first. A tab whose player hasn't verified yet checks and waits the same way, Sign out included; which pages a player may open still follows whether they verified. When its check finds nobody signed in (a 401), its open Sign out step closes unsent and `Verify your email` shows as for a signed-out browser, with `Back to log in`; a failed check leaves the page and its Sign out to retry. A Logout refused because another player is signed in closes its step; after a failed check its step stays open with `Sign out failed. Try again.` to retry. A signed-out tab's sign-in and the `Sign in again` step's sign-in don't wait.
- A pop-out window (`/window/` paths) shows these cards inside its own frame, a disabled account's without the button. An unknown window address shows `Page not found` there with `Close`.

Authenticated shell behavior:

- The PSL navbar brand routes authenticated users to `/home`.
- The top bar links `Home`, `Profile`, `Season`, and `Vault / Deck Builder`. `Season` goes to the player's current or upcoming season (its tooltip and accessible name read `Season: <season name>`), is marked current on any page of that season (on that season's workspace instead of `Vault / Deck Builder`), and is left out when there is none.
- The avatar menu lists `Home`, `Profile`, `Season`, and `Vault / Deck Builder`, omitting the current section. `Season` goes to the current or upcoming season's page and is left out when there is none; the season page's `My season pool` and `My season decks` buttons (in Your week, shown to the season's members only, #680) open the workspace's modules.
- A link to the season workspace with `?open=pool` / `?open=decks` while the workspace is open leaves that module where it is already open, or opens it in the free pane, expanding that pane if it is collapsed; the other pane stays as it is.
- The shell loads the profile's current season once per sign-in, again after the player accepts a season invite or removes themselves from a season, and on each avatar menu open; the top bar and the menu share it.
- The season band on `/home` is derived from `profile.currentSeason`, pointing at the current or upcoming season route when one is available; its week and `Your match` come from the season's published schedule, its phase and its published bracket.

## Card Search

Card search appears in the `/vault` Card Search panel and in the Manage Season section's selected-set browsing; there is no standalone `/cards` route. Search is image-first with set, color, rarity, mana-value, and ordering filters, and a blank search browses A-Z.

The frontend calls only PSL backend APIs:

- `GET /api/v1/cards/search`
- `GET /api/v1/cards/sets/search`
- `GET /api/v1/seasons/{season_id}/selected-set/cards`

The browser does not call Scryfall directly and does not receive Scryfall credentials. Search errors are displayed with safe user-facing messages from the typed API client.

## Admin Scryfall Sync

Scryfall sync status and control live in the Admin portal's Scryfall Sync section at `/admin/scryfall-sync`.

The frontend calls only PSL backend Admin APIs:

- `GET /api/v1/admin/scryfall-sync`
- `POST /api/v1/admin/scryfall-sync` - answers `202 Accepted` and runs the sync in the background, because a full import outlasts Cloudflare's request timeout. While the status reports a running sync, the page checks status every 5 seconds until the run finishes.

The app shell shows the Scryfall sync navigation item for users whose current session permissions include `scryfall_sync.read`. The route is protected with the same permission. The page loads status for users with `scryfall_sync.read` and disables `Run sync` unless the user also has `scryfall_sync.write`. Backend authorization remains authoritative; frontend permission checks are user-experience gates only.

## Vault and Season Vaults

Card Search, Vault, and Season Pool source panels reuse the shared library heading, toolbar, and accessible density controls. The builder starts with Large density; switching Small/Large changes card presentation without changing API page size, submitted search, filters, ordering, or pagination. Season Pool remains read-only, including its ownership quantities and deck-copy-limit feedback.

Vault and Season Pool (not Card Search) also have a grid/table view. The table shows Art, Name, Mana cost, Mana value, Type, Set, Rarity, and Quantity (owned copies), a Selected column with the grid's +/- selected-copy count for checked rows (up to the owned quantity; dragging moves that many copies), and a Delete action in the profile Vault only. Switching views uses the already-loaded results: no new request, and page, filters, order, and selection stay as they were. Rows keep card details on the name button and can be dragged into a deck. Density is disabled in table view. The view is held in React memory and starts in grid on every load.

The Deck Library has deck name search, sort (library order, deck name, card count, last updated), an exact color-identity filter (W, U, B, R, G, or colorless), a grid/table view, and Small/Large deck-box density. Density is disabled in table view. Sorting and filtering never change saved deck order. Only density persists, in `localStorage` key `psl.deckLibrary.density`. If storage is blocked or holds an invalid value, density falls back to Large, and a choice made while storage is blocked still lasts for the visit.

Card details from every source and from the deck open one shared card inspector dialog (card image with a face toggle, rules, printing). Focus moves into it on open and back to the opener on close. The open deck's header has `‹ Decks`, the deck's name (a list that switches decks), Rename, Discard and Save deck, and a ⋯ `More deck actions` menu with Change cover, Export, Export to Profile (season decks only), Copy deck and Delete deck; Escape closes the menu from any of its items. Its status row shows the card count against the minimum and the Unsaved changes, copy-limit and ownership chips. A Collection is read-only, since its cards follow the saved Vault: its header has no Discard, Save deck or Change cover, its status row shows only its card count, its cards can't be selected, dragged or deleted and no cards drop into it, and it lists its sets where a deck has the Deck composition panel. An archived season's deck is read-only too (#914): its header keeps Export and Export to Profile only, and its cards can't be selected, dragged or deleted. Checking cards shows a selection bar with the count, select all and none, and Delete selected (the profile Vault's entries, or an editable deck's whole stacks). A selected tile in Card Search, the Vault or an editable deck shows a − / + stepper for how many of its copies are selected (in the Vault or a deck, up to the copies there): that many move when dragged, and leave the deck when dragged out of it. The stepper never changes the deck's count, and a tile's ✕ still deletes the whole entry or stack. The deck switches between Grid and a List grouped by card type (Creatures through Other); both show the same filtered page, and the view starts in grid on every load. A collapsible Deck composition panel charts the whole draft by color, mana value (0–7+) and card type, counting quantities and unsaved changes; lands are left out of the color and curve charts. None of these change the deck or its unsaved state.

Focused regression coverage lives in `tests/app/vault-library-primitives.test.tsx`, `tests/app/vault-search.test.tsx`, `tests/app/vault-persistence.test.tsx`, `tests/app/vault-card-table.test.tsx`, `tests/app/vault-card-inspector.test.tsx`, `tests/app/vault-active-deck-workspace.test.tsx`, `tests/features/vault/deckCardGrouping.test.ts`, `tests/features/vault/deckAnalytics.test.ts`, `tests/app/deck-library-controls.test.tsx`, and `tests/app/deck-library-table.test.tsx`. `e2e/vault.spec.ts` checks density and pagination in a half-width pane inside the existing signed-in Vault journey, avoiding an extra login against the auth rate limit. The same journey checks the Vault card table switch without a new request or page change, the Deck Library grid and table layouts, and checks that a five-color deck's identity pips fit the deck box in both densities at 1440px and 390px. It also opens the card inspector from a table row in a short viewport (focus moves in and returns), and checks the deck List view's rows in two columns and in one. See the [shared workspace architecture](../docs/software/README.md#vault-and-season-pool-library).

Saved vaults:

- `/vault` loads current-user saved vault data through `GET /api/v1/profile/me/vault`, keeps vault edits draft-local until explicit `Save Vault`, and persists through `PUT /api/v1/profile/me/vault`. Delete removes only personal copies; when running seasons still hold copies, the Vault names them (for example "2 copies are held by Season Alpha and were not removed."). Each save sends the `vault_version` from the last load, save or import; if the Vault changed since (a season ended or was cancelled, intake, another tab's save), the server refuses the save (`409` `profile_vault_stale`) and the Vault reloads and asks the player to make the change again. Until the Vault has loaded (or after its load fails), the Vault pane takes no cards and Save Vault stays off (#627).
- Season detail supports permitted owner-targeted season-vault reads and writes through `GET /api/v1/seasons/{season_id}/card-pools/{owner_user_id}` and `PUT /api/v1/seasons/{season_id}/card-pool/entries`.
- The season page's `My season pool` and `My season decks` buttons (Your week, for the season's members) open the season workspace with that module open (`?open=pool` / `?open=decks`) rather than introducing a separate season-vault route.

Decks:

- `/vault` loads profile decks through `GET /api/v1/profile/me/decks`, persists explicit profile-deck saves through `PUT /api/v1/profile/me/decks/{deck_id}/cards`, and supports create/copy/delete/reorder flows against the real backend contract.
- `/seasons/:seasonId/season-vault-deck-builder` loads season decks through the `/api/v1/seasons/{season_id}/decks...` routes, persists explicit season-deck saves, and supports copy/delete/reorder/export flows against the real backend contract. `/vault`'s `Season Decks` module is the same code (`useVaultWorkspace` in `VaultDeckBuilderPage.tsx`), and both pages share one Weekly Add (`useWeeklyAdd.tsx`). Its Week list shows the open weeks and, marked "(locked)", the weeks that locked since they opened; a locked week opens read-only with the cards added that week. Each open week says when it locks: Pre-Week 1 when round 1 ends (with a round 1 bye, or no round 1 match before the player's last round, like the week after it), then at the next match's agreed time, at the end of the day before a date agreed without a time, when the next match starts, at the first playoff match for the last regular-season week, or when catch-up is finished (#527). A locked Pre-Week 1 says round 1 is over; any other locked week says the next match has started. The Weekly Add button opens whenever a week is open or locked; with none to see (before the start date, or in a season without one) it looks disabled and says why (#522).
- A deck save sends the `version` its saved cards loaded with. When the server refuses it (`409` `profile_deck_stale` / `season_deck_stale`), the draft stays and the deck shows the same notice and `Reload` button as a deck a Weekly Add changed.
- Season-deck export is one-way only: the frontend creates a new profile-deck snapshot through `POST /api/v1/seasons/{season_id}/decks/{deck_id}/export`.
- An archived season's decks only open and export (#914), on the season workspace and in `/vault`'s season modules: no New deck, Rename, Change cover, Copy, Delete, Discard or Save deck, no card drops, and a deck box offers Export only. The server refuses those writes (`422 season_archived`) and still allows the ownership check and Export to Profile. The season's own read decides: until it says the season isn't archived, or when it fails, the decks stay read-only. A newly locked Weekly Add week reads the season again, and while that read is out, or after it fails, the decks are read-only again but keep any unsaved cards, a new deck or a name being typed; a step confirmed meanwhile says why and changes nothing. A failed read is retried with the next Weekly Add answer. If the read says the season isn't archived, editing comes back with the unsaved cards. If it finds the season archived, any unsaved deck goes back to its saved cards, cards dropped on a deck still loading are let go, and a new deck or a name being typed closes, so nothing is left unsavable behind a leave warning. A save still out then becomes the deck when it answers, or the deck loads again when a Weekly Add changed it meanwhile. `/vault` keeps the season its modules opened with until the page reloads, so they follow that season's read too.

## Seasons, Portals, and Invites

Season-first routes, backed by the PSL backend only:

- The legacy `/seasons` browser route redirects to `/home`; season discovery/search does not currently live on a standalone frontend route.
- The main season page at `/seasons/:seasonId` loads real season detail, standings, published schedule, participants, playoff bracket, and selected match-week card-pool data.
- The season page's Season rules pop-up and window (current and upcoming seasons) show the league information first: the selected set with its code, any additional set, the basic lands' fallback set, the regular season dates and the day weeks begin, the playoff dates and format, the deck minimum and copy limit, the initial, season and additional season packs, the rules timezone with "Participation is invite only.", the participants (active of the limit) and the season's status. The written rules follow: the saved rules with their `Last updated ... by ...` line, or the Season 4 rules when none are saved.
- The season page's card pool pop-up shows member-visible pool data through `GET /api/v1/seasons/{season_id}/card-pools/{owner_user_id}` without rendering owner email or unrelated PII. Players change their own pool only through the Weekly Add.
- The Commissioner portal's Manage Season section (`/commissioner/seasons/:seasonId/manage`) loads the season and, for its commissioners and Admins, its participants. It saves settings through `PUT /api/v1/seasons/{season_id}/settings` with a confirm step (`Season settings saved.`), keeping the fields it has no inputs for at the season's values and sending the `settings_version` it loaded (or its last save answered). When the server refuses an old copy (`409` `season_settings_stale`), the page loads the season again and says `These settings changed since you opened them. Check them and save again.`; Upcoming Seasons `Edit` and a saved draft in Create a Season do the same (a draft keeps rules edited in its form, unsaved, and when the saved rules changed too, the message says so and offers `Use the saved rules`; a draft published elsewhere leaves Saved drafts, the form sends nothing more for it, and the message links to its Manage season); removes participants with a danger confirm step (`Participant removed.`); archives the season with a danger confirm step; browses and searches the selected set through `GET /api/v1/seasons/{season_id}/selected-set/cards` (blank queries are omitted); and saves another participant's card quantities through `PUT /api/v1/seasons/{season_id}/card-pool/entries`, with finish and non-negative integer controls. Those controls (Correct the pool) set an absolute total and send, as `expected_quantity`, the count the box's draft started from: the loaded count when its first edit began, or the count it last saved, which a reload for another card's save doesn't change. A draft and its count belong to the finish it was typed for: when a reload takes that finish away, the box shows the finish offered instead with that finish's count, and sends that count. The box and its Save stay off until the player's pool has loaded. When the server refuses a count that changed since (`409` `card_pool_entry_stale`, for example after the player's Weekly Add), the confirm step closes, the player's pool loads again, and the box shows the new count with `This card's quantity changed since you opened it. Check it and save again.` (#970). The Adjust a Weekly Add mode instead records a signed change to one regular-season week's Weekly Add through `POST /api/v1/seasons/{season_id}/card-pool/weekly-adjustments`, for a card from any season set (searched with `GET /api/v1/cards/search` and the season's set codes). Others see a no-permission notice; the server checks every change.
- The Commissioner portal at `/commissioner`, `/commissioner/create-season`, and `/commissioner/upcoming-seasons` is permission-gated by season-management permissions or the Admin role and appears in primary navigation for permitted users. `/commissioner` selects the current season first (a season in catch-up counts as current), otherwise the latest completed season, otherwise the next upcoming season; a completed season stays until it is archived, and an archived one leaves a week after the season ended; current-season Dashboard content shows league/week/end/playoff timing, member cards, editable future scheduled matches, a `Manage season` button for the Manage Season section, and a member invite panel that shows when each pending invite expires (as a time with its zone). `/commissioner/create-season` loads backend-backed default season start dates, defaults playoff start to the day after regular season end until manually overridden, and blocks publish readiness when playoff start is not after regular season end. `/commissioner/upcoming-seasons` loads all returned published scheduled seasons as start-date-ordered collapsed rows, shows accepted members as `active/limit`, shows each season's settings read-only until `Edit`, where the fields the server locks show their reason, saves them with a confirmation modal, and searches invite candidates by username/display name while rendering username only. Commissioners can send individual or selected invites and cancel pending invites. `Cancel season` is in the danger zone of Manage season and of an opened Upcoming Seasons row, with two confirmations, shown only to an Admin or the season's commissioner with Season lifecycle write. `/commissioner/seasons/:seasonId/rules` and `/commissioner/seasons/:seasonId/manage` open the Season Rules and Manage Season sections; other `/commissioner/seasons/:seasonId` and `/commissioner/seasons/:seasonId/:section` paths redirect to `/commissioner`.
- The Admin portal at `/admin` and `/admin/:section` is permission-gated by Admin permissions or the Admin role and provides Users, Roles & Permissions, Scryfall Sync, Health, and Audit sections. Roles & Permissions reads the existing RBAC catalog APIs. Users, Health, and Audit use the backend member-list, database-health, and audit-feed endpoints. Member role assignment/removal refreshes the backend member list so displayed roles and effective permissions remain server-authoritative.
- Invite accept/decline at `/season-invites` reads the initial email-link token from the browser URL, immediately removes it from visible browser location with route replacement, and sends the token only in authenticated request bodies to the backend lookup (`POST /api/v1/seasons/invites/lookup`), accept, and decline endpoints. The page looks the invite up first and offers Accept and Decline only for a pending invite in a season that is open and not full; otherwise it says why (already answered, expired, cancelled, another account's invite, joining closed, or season full), and each answer's outcome stays on the page. A refused answer looks the invite up again; a failed lookup offers Try again, which looks up only and never resends the answer.
- Profile notifications use `GET /api/v1/seasons/notifications`, mark selected unread messages read, and accept or decline invite notifications through invite-id endpoints without exposing raw invite tokens.

Backend authorization remains authoritative. Frontend permission checks are user-experience gates only.

Known limitation: full invite-list endpoints are not implemented yet. Completed Seasons remains a placeholder sidebar action; dedicated Current Season sidebar content was replaced by the focused Dashboard.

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

- React and React DOM
- React Router
- Vite and @vitejs/plugin-react
- TypeScript
- Vitest, Testing Library, user-event, and jsdom
- Playwright
- ESLint
- openapi-typescript
- Bulma
- lucide-react

## Not implemented yet

- The `/profile` deck-count summary: the backend aggregate still reports zero persisted decks.
- Full invite-list management UI and endpoints (see the known limitation above).
- Completed Seasons: the Commissioner portal sidebar action is disabled.

Project-wide gaps are listed in the [root README](../README.md#known-gaps).
