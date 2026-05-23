# PSL Frontend

This is the approved no-code scaffold for the Progressive Sealed League React/Vite frontend.

Current status:

- Architecture is approved in `.codex-agent/architecture-plan.md`.
- Implementation-planning question resolution is in progress.
- No frontend implementation code, components, routes, API clients, tests, package files, or styling implementation exist yet.
- React with Vite and TypeScript where needed is the approved frontend direction.
- No component library is approved yet.
- The refined beta scope now uses league-scoped card pools instead of a profile-wide card vault.

Planned frontend areas:

- `src/app/` - app shell and application-level wiring once approved.
- `src/routes/` - route definitions once approved.
- `src/api/` - typed backend API access once approved.
- `src/components/` - shared UI primitives once approved.
- `src/styles/` - styling once approved.
- `src/types/` - TypeScript types and DTOs once approved.
- `src/features/` - feature-oriented UI boundaries.
- `tests/` - frontend tests once implementation planning approves test setup.

Refined beta frontend scope:

- Auth screens for self-registration, email verification, login, password reset, password change, and current-user loading.
- Home dashboard with league invite notifications, upcoming match context, result reminders, and league shortcuts.
- League search showing limited public information only.
- Member-only league pages with selected set, schedule, leaderboard, history, visible disputes, member-visible card pools, and member-visible decks.
- Commissioner controls for settings, selected set, playoff dates, member invites, schedule generation/edit/publish, result overrides, and dispute resolution.
- Selected-set card browsing and league-scoped card-pool quantity entry.
- League deck list and deck builder with up to 5 decks per user per league, deck minimum validation, and optional max-copies-per-card validation.
- Match result draft/save/submit flow and dispute status display.
- Admin views for audit and Scryfall sync status.

Not approved yet:

- Frontend dependencies or package files.
- Routes, components, API clients, state management, styling implementation, or tests.
- A component library.
