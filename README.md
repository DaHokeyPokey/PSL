# Progressive Sealed League

Progressive Sealed League (PSL) is a planned Magic: The Gathering league web app for league-scoped card pools, deck building, league schedules, match results, disputes, scoreboards, leaderboards, and league history.

## Current Status

- Foundation planning is approved.
- `.codex-agent/implementation-plan.md` is approved.
- `.codex-agent/execution-plan.md` exists and maps work into 9 planned story sessions and 43 planned task sessions.
- Backend task 001 is complete: `backend/` has a Python 3.14 FastAPI skeleton, `pyproject.toml`, settings, structured errors, SQLAlchemy async session/base foundation, Alembic environment, and minimal skeleton tests.
- Backend task 002 is complete: auth/audit SQLAlchemy models, Alembic revision `20260523_0001`, focused schema tests, and `backend/uv.lock` exist; the local development database was migrated through that revision after approval.
- Backend task 003 is complete: internal password policy/hashing, account-action token, session, local email preview, and audit helper services exist with focused service tests.
- Backend task 004 is complete: registration, email verification, login, logout, `/auth/me`, HttpOnly cookie session handling, and current-session enforcement exist with focused auth API tests.
- Backend task 005 is complete: a backend-local Admin bootstrap command grants the global Admin role to an existing user by email or username, writes an audit event, and has focused service/CLI tests.
- Frontend task 006 is complete: npm/Vite/React/TypeScript tooling, package lockfile, typed `/auth/me` API client, app shell, route placeholders, Bulma/app CSS, focused frontend tests, and frontend docs exist.
- Frontend task 007 is complete: login, signup, verification-required, `/verify-email`, logout, protected `/home`, public/protected route guards, auth API mutations, and focused route/form tests exist.
- `.codex-agent/schema/psl.dbml` is a reconciled DBML-first PostgreSQL planning artifact.
- No password reset UI, profile/account UI, production runtime config, deployment config, or non-auth business API behavior exists yet.
- Further implementation must wait for user approval of a specific task session. The next recommended task is `.codex-agent/sessions/story-001-auth-foundation-app-shell/tasks/task-008-slice-one-validation-docs/session.md`.

## Project Layout

- `backend/` - FastAPI backend boundary with task-001 tooling/app skeleton, task-002 auth/audit persistence foundation, task-003 internal auth/audit services, task-004 auth API/session enforcement, and task-005 local Admin bootstrap.
- `frontend/` - React/Vite frontend boundary with task-006 tooling/app shell and task-007 auth pages, route guards, logout behavior, styles, and focused tests.
- `docs/software/README.md` - software architecture and runtime documentation.
- `docs/database/README.md` - database and schema documentation.
- `.codex-agent/design-doc.md` - approved product source of truth.
- `.codex-agent/architecture-plan.md` - approved foundation architecture.
- `.codex-agent/implementation-plan.md` - approved beta implementation order.
- `.codex-agent/execution-plan.md` - planned story/task execution order.
- `.codex-agent/sessions/README.md` - story and task session index.
- `.codex-agent/schema/psl.dbml` - reconciled DBML schema planning artifact.

## Quick Start

There is no complete runnable app yet. Backend commands are documented in `backend/README.md`; frontend commands are documented in `frontend/README.md`. Future dependency changes, broader validation, additional migrations, and database writes still require the relevant task approval.

Expected future local development direction is:

- React/Vite frontend with `npm`; the task-006 frontend foundation and task-007 auth UI/route guards now exist.
- FastAPI backend with Python 3.14 in a `.venv` managed by `uv`.
- Local PostgreSQL development database running in Docker.

## Beta Scope

The refined beta direction includes:

- Self-registration with email verification before app access.
- Email-or-username plus password login.
- Password reset links.
- Email verification tokens expire after 1 hour, and password reset tokens expire after 15 minutes.
- PostgreSQL-backed opaque session hashes for beta with HttpOnly cookie sessions, SameSite=Lax, 14-day normal session expiration, logout revocation, and all-session revocation after password reset or password change.
- Password policy of 12-128 characters, Argon2id hashes, generic login errors, and backend-enforced common-password/context/pattern checks.
- Cloudflare Email Service REST API for verification, password reset, and league invite email, with a local/development logged-email fallback.
- League creation, limited public league search, and member-only league pages.
- Commissioner-sent invites to selected existing users through in-app notification and email.
- League settings for selected set, `season_start_date`, `week_start_day` defaulting to Saturday, `season_end_date`, playoff dates, `playoff_slots`, league size, deck minimum size, and optional max-copies-per-card limit.
- First-class stored Scryfall sets and cards.
- Admin manual Scryfall sync plus once-daily scheduled sync with one-sync-at-a-time coordination, transient retry/backoff, safe status/errors, and successful-sync cache namespace invalidation if caching exists.
- League-scoped player card pools where players manually enter quantities for cards in the league's selected set.
- Up to 5 non-archived saved decks per user per league, built from the league-scoped card pool.
- Commissioner manual scheduling and randomized round-robin generation into weekly round windows, with player-coordinated optional exact match times and commissioner edit-before-publish.
- Best-of-3 match results with no draws, two-stage player submissions, automatic confirmation for matching submissions, and commissioner disputes for mismatches.
- Standings based on total points, match wins, game wins, then head-to-head.
- Best-of-3 single-elimination playoffs after regular-season standings finalization, with commissioner draft bracket review/edit and Admin override after finalization.
- League member and user profile records showing regular-season W-L with playoff W-L in parentheses.
- In-app notifications for league invites, invite outcomes, disputes, and reminders.
- System-wide audit logging for auth, account, role, league, invite, schedule, result, dispute, deck/card-pool, Scryfall sync, email-support, and Admin actions. Security-sensitive audit write failure fails the user action closed.
- React/Vite frontend with TypeScript where needed, Bulma for beta styling, and lucide-react icons.

Not beta scope:

- Profile-wide user card vault.
- League request-to-join.
- Public/shareable invite links.
- Pack reward automation.
- Physical-card verification.

## Configuration

No production runtime configuration files are approved or present. A local-only `backend/.env` may exist for development database access and must not be committed or documented with real values. Verified backend settings use the `PSL_` prefix and include `PSL_DATABASE_URL`, `PSL_DEBUG`, `PSL_SQL_ECHO`, `PSL_ENVIRONMENT`, `PSL_API_V1_PREFIX`, `PSL_FRONTEND_BASE_URL`, and `PSL_SESSION_COOKIE_NAME`. Future production configuration is expected to include additional application secrets, Cloudflare Email Service settings, Scryfall integration settings, and production Redis settings, but exact names and formats for those later settings are not approved yet.

Do not hardcode or commit secrets, credentials, tokens, database URLs, Scryfall runtime configuration, or production data.

## Documentation

- Software documentation: `docs/software/README.md`
- Database documentation: `docs/database/README.md`
- Backend scaffold notes: `backend/README.md`
- Frontend tooling and auth UI notes: `frontend/README.md`

## Known Unknowns

- User approval of the next specific task session before additional implementation begins; the next recommended task is task 008 slice-one validation and docs.
- Production server/container topology for backend, frontend serving, PostgreSQL, Redis, and Cloudflare Email Service configuration.
