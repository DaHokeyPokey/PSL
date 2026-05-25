# PSL Frontend

This is the Progressive Sealed League React/Vite frontend.

Current status:

- Architecture is approved in `.codex-agent/architecture-plan.md`.
- `.codex-agent/implementation-plan.md` is approved.
- `.codex-agent/execution-plan.md` exists and includes planned frontend task sessions.
- Task 006 created the frontend package/tooling foundation, app shell, typed API client, router foundation, Bulma/app CSS, and focused tests.
- Task 007 created login, signup, verification-required and `/verify-email` routes, protected/public route guards, logout behavior, auth API mutation methods, protected `/home`, and focused route/form tests.
- Task 008 closeout reran the focused Story 001 frontend auth/app route tests.
- Story 002 task 004 added authenticated global card/set search UI, Admin-only Scryfall sync status/control UI, typed card/Admin API clients, route wiring, and focused API/route tests.
- Story 002 task 005 closeout reran full frontend Vitest.
- Story 003 task 004 added league search/create/detail/settings pages, commissioner member/invite controls, authenticated invite-token accept/decline, Home notification surfaces, typed league API methods, route wiring, and focused tests.
- Story 003 task 005 closeout reran focused league frontend tests and full frontend Vitest.
- Story 003A task 001 added `/verify-email` query-token scrubbing after token capture.
- Story 003A task 002 made the shared API client default to the same-origin `/api/v1` backend contract, added a local Vite dev proxy for `/api/v1`, and rejected absolute `VITE_API_BASE_URL` values before credentialed requests are sent.
- Story 003A task 005 closeout reran full frontend Vitest and frontend typecheck.
- Story 004 task 002 added a member/Admin selected-set browser on league detail pages, backed by the league selected-set API.
- Story 004 task 003 added frontend card-pool quantity controls and member-visible pool views on league detail pages, backed by the league card-pool APIs.
- Story 004 task 004 closeout reran focused Story 004 frontend card/league/vault validation.
- React with Vite and TypeScript where needed is the approved frontend direction.
- Bulma plus app-specific CSS/CSS Modules is the approved beta styling direction.
- lucide-react is the approved beta icon direction.
- No React component library is approved for beta.
- The refined beta scope now uses league-scoped card pools instead of a profile-wide card vault.
- Frontend tooling uses `npm`.

## Verified local commands

Run from `frontend/`. On this Windows/PowerShell setup, use `npm.cmd` because `npm.ps1` may be blocked by execution policy.

```powershell
npm.cmd install
npm.cmd run dev -- --host 127.0.0.1 --port 5173
npm.cmd test -- tests/api/auth.test.ts tests/app/app-shell.test.tsx tests/app/auth-routes.test.tsx
npm.cmd test -- tests/api/auth.test.ts tests/api/cards.test.ts tests/api/admin.test.ts tests/app/app-shell.test.tsx tests/app/auth-routes.test.tsx tests/app/admin-card-routes.test.tsx
npm.cmd test -- tests/api/leagues.test.ts tests/app/league-routes.test.tsx
npm.cmd test -- tests/api/cards.test.ts tests/api/leagues.test.ts tests/app/league-routes.test.tsx
npm.cmd test -- tests/api/cards.test.ts tests/api/leagues.test.ts tests/api/vault.test.ts tests/app/league-routes.test.tsx
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
```

The user has approved Codex to run `npm.cmd test`, typecheck, build, and repo-relevant network validation when relevant for PSL. The build writes a local `dist/` artifact. Keep generated dependency/build artifacts out of commits. Task 008 reran the focused frontend Story 001 test command. Story 002 task 004 reran the focused frontend auth/card/Admin route test command. Story 002 task 005 reran full frontend Vitest with 6 files and 23 tests passing. Story 003 task 005 reran focused league frontend tests with 10 tests passing and full frontend Vitest with 8 files and 33 tests passing. Story 003A task 001 reran focused auth API/route tests with 14 tests passing. Story 003A task 002 reran full frontend Vitest with 9 files and 38 tests passing, and `npm.cmd run typecheck` passed. Story 003A task 005 reran full frontend Vitest with 9 files and 38 tests passing, and `npm.cmd run typecheck` passed. Story 004 task 001 did not change frontend code, so frontend checks were not run. Story 004 task 002 reran focused card/league route tests with 15 tests passing, full frontend Vitest with 9 files and 41 tests passing, frontend typecheck, and frontend build. Story 004 task 003 reran focused vault/league tests with 9 tests passing, focused card/league/vault regression with 18 tests passing, full frontend Vitest with 10 files and 44 tests passing, frontend typecheck, frontend build, and browser smoke. Story 004 task 004 closeout reran the focused card/league/vault regression with 18 tests passing.

## API Base Contract

The frontend shared API client defaults all credentialed backend requests to the same-origin `/api/v1` path. The Vite dev server proxies `/api/v1` to the local FastAPI backend at `http://127.0.0.1:8000`, so the frontend can run on `http://127.0.0.1:5173` without adding backend CORS middleware.

`VITE_API_BASE_URL` is optional and must be a same-origin path such as `/api/v1` or another reviewed relative path. Absolute URLs and protocol-relative URLs are rejected before fetch is called, because auth, registration, verification, invite, and session requests use cookie credentials and can contain sensitive request bodies. Hosted split-origin deployment and production CORS policy remain deferred deployment-planning decisions.

## Routes

Implemented frontend routes currently include:

- `/login` - email-or-username plus password login form.
- `/signup` - self-registration form.
- `/verification-required` - safe pending-verification state.
- `/verify-email` - email action-link target that captures a verification token when present, immediately removes the token from the visible browser location with route replacement, and submits the token from component state.
- `/home` - protected authenticated home page.
- `/cards` - protected global card/set search over locally stored backend data.
- `/admin/scryfall-sync` - protected Admin sync status/control page.
- `/leagues` - protected limited public league search page.
- `/leagues/new` - protected league creation page with stored-set selection.
- `/leagues/:leagueId` - protected member/Admin league detail page with selected-set browser, owner card-pool quantity controls, member-visible pool views, and commissioner/Admin settings, member, and invite controls where permitted.
- `/league-invites` - protected invite-token accept/decline page.

Session state is kept in React memory and backend auth calls use cookie credentials for the HttpOnly session cookie. The frontend does not store auth tokens in browser storage.

## Card Search

Story 002 task 004 added a global authenticated card/set search page at `/cards`.

The frontend calls only PSL backend APIs:

- `GET /api/v1/cards/search`
- `GET /api/v1/cards/sets/search`
- `GET /api/v1/leagues/{league_id}/selected-set/cards`

The browser does not call Scryfall directly and does not receive Scryfall credentials. Search errors are displayed with safe user-facing messages from the typed API client.

## Admin Scryfall Sync

Story 002 task 004 added an Admin-only Scryfall sync page at `/admin/scryfall-sync`.

The frontend calls only PSL backend Admin APIs:

- `GET /api/v1/admin/scryfall-sync`
- `POST /api/v1/admin/scryfall-sync`

The app shell shows the Scryfall sync navigation item only for users whose current session includes the global `admin` role. The page also hides sync controls from non-Admin users, but backend authorization remains authoritative.

## Leagues, Invites, and Notifications

Story 003 task 004 added league and invite UI backed by the PSL backend only:

- League search at `/leagues` calls `GET /api/v1/leagues/search` and shows limited public fields.
- League creation at `/leagues/new` uses stored set search plus `POST /api/v1/leagues`.
- League detail at `/leagues/:leagueId` calls member/Admin league detail and member endpoints, then shows settings, member removal, and invite controls only when the current user is a commissioner or Admin.
- League detail also lets members/Admins browse and search the selected set through `GET /api/v1/leagues/{league_id}/selected-set/cards`; blank queries are omitted from the request.
- League detail lets active members save their own selected-set card quantities through `PUT /api/v1/leagues/{league_id}/card-pool/entries`, with finish and non-negative integer controls.
- League detail lets active members view member-visible pool data through `GET /api/v1/leagues/{league_id}/card-pools/{owner_user_id}` without rendering owner email or unrelated PII.
- Invite accept/decline at `/league-invites` reads the initial email-link token from the browser URL, immediately removes it from visible browser location with route replacement, and sends the token only in authenticated request bodies to the backend accept/decline endpoints.
- Home loads unread current-user notifications and supports mark-read/archive actions.

Backend authorization remains authoritative. Frontend permission checks are user-experience gates only.

Known limitation: backend user-search and invite-list endpoints are not implemented yet. The commissioner invite UI currently asks for the invitee user ID and can only resend/cancel invites returned by the current send interaction.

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
- Home dashboard with league invite notifications, upcoming match context, result reminders, and league shortcuts.
- League search showing limited public information only.
- Member-only league pages with selected set, schedule, leaderboard, history, visible disputes, member-visible card pools, and member-visible decks.
- Commissioner controls for settings, selected set, `season_start_date`, `week_start_day`, `season_end_date`, playoff settings, member invites, schedule generation/edit/publish, result overrides, and dispute resolution.
- Selected-set card browsing and league-scoped card-pool quantity entry.
- League deck list and deck builder with up to 5 decks per user per league, deck minimum validation, and optional max-copies-per-card validation.
- Match result draft/save/submit flow and dispute status display.
- Regular-season standings finalization, playoff draft bracket review/edit, bracket finalization, and Admin override states.
- League member and user profile record views showing regular-season W-L with playoff W-L in parentheses.
- Admin views for audit and Scryfall sync status.

Planned frontend validation focus:

- Route guards and current-user loading.
- Auth forms and account forms.
- API error states.
- Permission UI.
- Deck validation display.
- Match result submission flow.
- Commissioner controls.

Not implemented yet:

- Password reset and password change UI.
- Profile/account settings UI.
- Deck, match, standings, playoff, and audit UI.
- Backend-backed user search and full invite-list management UI.
- A component library.
