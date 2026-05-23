# PSL Frontend

This is the approved no-code scaffold for the Progressive Sealed League React/Vite frontend.

Current status:

- Architecture is approved in `.codex-agent/architecture-plan.md`.
- `.codex-agent/implementation-plan.md` is approved.
- `.codex-agent/execution-plan.md` exists and includes planned frontend task sessions.
- No frontend implementation code, components, routes, API clients, tests, package files, or styling implementation exist yet.
- React with Vite and TypeScript where needed is the approved frontend direction.
- Bulma plus app-specific CSS/CSS Modules is the approved beta styling direction.
- lucide-react is the approved beta icon direction.
- No React component library is approved for beta.
- The refined beta scope now uses league-scoped card pools instead of a profile-wide card vault.
- Frontend tooling direction is `npm`; package/dependency files must wait for an approved task session.

Planned frontend areas:

- `src/app/` - app shell and application-level wiring once approved.
- `src/routes/` - route definitions once approved.
- `src/api/` - typed backend API access once approved.
- `src/components/` - shared UI primitives once approved.
- `src/styles/` - styling once approved.
- `src/types/` - TypeScript types and DTOs once approved.
- `src/features/` - feature-oriented UI boundaries.
- `tests/` - frontend tests once approved execution tasks create test setup.

Planned frontend dependency baseline:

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

This baseline is planning context only. It is not approval to create package files or install dependencies.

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
- Auth and account forms.
- API error states.
- Permission UI.
- Deck validation display.
- Match result submission flow.
- Commissioner controls.

Not approved yet:

- Frontend implementation before approval of a specific task session.
- Frontend dependencies or package files outside an approved task session.
- Routes, components, API clients, state management, styling implementation, or tests.
- A component library.
