# PSL Frontend

This is the Progressive Sealed League React/Vite frontend.

Current status:

- Architecture is approved in `.codex-agent/architecture-plan.md`.
- `.codex-agent/implementation-plan.md` is approved.
- `.codex-agent/execution-plan.md` exists and includes planned frontend task sessions.
- Task 006 created the frontend package/tooling foundation, app shell, typed API client, router foundation, Bulma/app CSS, and focused tests.
- Task 007 created login, signup, verification-required and `/verify-email` routes, protected/public route guards, logout behavior, auth API mutation methods, protected `/home`, and focused route/form tests.
- Task 008 closeout reran the focused Story 001 frontend auth/app route tests.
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
npm.cmd run typecheck
npm.cmd run build
```

The build writes a local `dist/` artifact. Keep generated dependency/build artifacts out of commits. Task 008 reran the focused frontend Story 001 test command. Broad typecheck/build were verified in task 006 but were not rerun during task 008.

## Auth Routes

Story 001 frontend routes currently include:

- `/login` - email-or-username plus password login form.
- `/signup` - self-registration form.
- `/verification-required` - safe pending-verification state.
- `/verify-email` - email action-link target that submits a verification token when present.
- `/home` - protected authenticated home page.

Session state is kept in React memory and backend auth calls use cookie credentials for the HttpOnly session cookie. The frontend does not store auth tokens in browser storage.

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
- League, card, deck, match, standings, playoff, Admin, and notification UI.
- A component library.
