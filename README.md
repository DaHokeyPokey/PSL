# Progressive Sealed League

Progressive Sealed League (PSL) is a planned Magic: The Gathering league web app for league-scoped card pools, deck building, league schedules, match results, disputes, scoreboards, leaderboards, and league history.

## Current Status

- Foundation planning is approved.
- Implementation-planning question resolution is in progress.
- `backend/` is an approved no-code FastAPI scaffold.
- `frontend/` is an approved no-code React/Vite scaffold.
- `.codex-agent/schema/psl.dbml` is a DBML-first PostgreSQL planning artifact, but it is currently stale against the refined beta scope and must be reconciled before implementation-plan approval.
- No application implementation code, package/dependency files, migrations, test implementation, runtime config, or deployment config exists yet.
- Implementation work must wait for approved implementation planning, execution planning, and a specific task session.

## Project Layout

- `backend/` - planned FastAPI backend boundary and no-code module scaffold.
- `frontend/` - planned React/Vite frontend boundary and no-code feature scaffold.
- `docs/software/README.md` - software architecture and runtime documentation.
- `docs/database/README.md` - database and schema documentation.
- `.codex-agent/design-doc.md` - approved product source of truth.
- `.codex-agent/architecture-plan.md` - approved foundation architecture.
- `.codex-agent/schema/psl.dbml` - draft DBML schema planning artifact.

## Quick Start

There is no runnable app yet. No install, start, test, lint, typecheck, build, migration, or deployment command has been approved or verified.

Expected future local development direction is:

- React/Vite frontend with `npm`.
- FastAPI backend with a Python `.venv`.
- Local PostgreSQL development database.

## Beta Scope

The refined beta direction includes:

- Self-registration with email verification before app access.
- Email-or-username plus password login.
- Password reset links.
- PostgreSQL-backed opaque session hashes for beta with HttpOnly cookie sessions.
- Cloudflare Email Service REST API for verification, password reset, and league invite email, with a local/development logged-email fallback.
- League creation, limited public league search, and member-only league pages.
- Commissioner-sent invites to selected existing users through in-app notification and email.
- League settings for selected set, league dates, playoff dates, league size, deck minimum size, and optional max-copies-per-card limit.
- First-class stored Scryfall sets and cards.
- League-scoped player card pools where players manually enter quantities for cards in the league's selected set.
- Up to 5 saved decks per user per league, built from the league-scoped card pool.
- Commissioner manual scheduling and randomized round-robin generation with edit-before-publish.
- Best-of-3 match results with no draws, two-stage player submissions, automatic confirmation for matching submissions, and commissioner disputes for mismatches.
- Standings based on total points, match wins, game wins, then head-to-head.
- In-app notifications for league invites, invite outcomes, disputes, and reminders.
- System-wide audit logging for auth, account, role, league, invite, schedule, result, dispute, deck/card-pool, Scryfall sync, email-support, and Admin actions.

Not beta scope:

- Profile-wide user card vault.
- League request-to-join.
- Public/shareable invite links.
- Pack reward automation.
- Physical-card verification.

## Configuration

No runtime configuration files are approved or present. Future configuration is expected to include PostgreSQL connection settings, application secrets, Cloudflare Email Service settings, Scryfall integration settings, and production Redis settings, but exact names and formats are not approved yet.

Do not hardcode or commit secrets, credentials, tokens, database URLs, Scryfall runtime configuration, or production data.

## Documentation

- Software documentation: `docs/software/README.md`
- Database documentation: `docs/database/README.md`
- Backend scaffold notes: `backend/README.md`
- Frontend scaffold notes: `frontend/README.md`

## Known Unknowns

- Exact backend dependencies for auth, password hashing, sessions, email, scheduler/jobs, and database access.
- DBML reconciliation for first-class Scryfall sets, league-scoped card pools, league invites, notifications, result submissions, disputes, playoff dates, and removal of beta profile-vault scope.
- Scryfall sync scheduling, retries, monitoring, and cache invalidation.
- Round-robin defaults for match cadence, times, byes, odd member counts, and playoff handoff.
- Detailed playoff behavior after the beta regular season.
- Launch audit event taxonomy.
- Production server/container topology for backend, frontend serving, PostgreSQL, and Redis.
