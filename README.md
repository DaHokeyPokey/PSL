# Progressive Sealed League

Progressive Sealed League (PSL) is a planned Magic: The Gathering league web app for league-scoped card pools, deck building, league schedules, match results, disputes, scoreboards, leaderboards, and league history.

## Current Status

- Foundation planning is approved.
- `.codex-agent/implementation-plan.md` is approved.
- `.codex-agent/execution-plan.md` exists and maps work into 10 planned story sessions and 48 planned task sessions, including interstitial Story 003A repo audit remediation before Story 004.
- Story 001 is complete: backend tasks 001-005, frontend tasks 006-007, and task 008 closeout validation/docs are complete.
- Story 002 is complete: Scryfall set/card/sync-run persistence, the backend Scryfall client/sync service foundation, authenticated card/set search APIs, Admin sync APIs, frontend card search, Admin sync UI, validation, and docs closeout are complete.
- Story 003 is complete: league/membership/invite/notification persistence, league create/search/detail/settings APIs, member/invite/notification APIs, frontend league and invite flows, validation, and docs closeout are complete.
- Story 003A is in progress: tasks 001 token/email safety, 002 API base contract, 003 auth/request hardening, and 004 quality/docs hygiene are complete; remediation validation remains before Story 004.
- Backend auth, card-data, and league foundation exists: Python 3.14 FastAPI skeleton, `pyproject.toml`, `uv.lock`, settings, structured errors, SQLAlchemy async session/base foundation, Alembic environment, auth/audit models, Scryfall card models, league models, migrations `20260523_0001`, `20260524_0002`, and `20260525_0003`, internal auth/audit services, bounded request ID handling, post-normalization username validation, lock-guarded local-process auth throttling, account-action email preview token redaction, local email preview environment guardrails, public auth APIs, local Admin bootstrap command, Scryfall HTTP client, Scryfall sync service, daily sync job helper, authenticated card/set search APIs, Admin sync APIs, league/member/invite/notification APIs, and tests.
- Frontend auth/app-shell/card-search/league foundation exists: npm/Vite/React/TypeScript tooling, package lockfile, typed auth/card/Admin/league API clients using the same-origin `/api/v1` backend contract, local Vite `/api/v1` proxying, app shell, login/signup/verification-required pages, `/verify-email` token URL scrubbing, logout, protected `/home`, protected `/cards`, protected `/admin/scryfall-sync`, protected `/leagues`, protected `/leagues/new`, protected `/leagues/:leagueId`, protected `/league-invites`, public/protected route guards, Bulma/app CSS, and frontend tests.
- `.codex-agent/schema/psl.dbml` is a reconciled DBML-first PostgreSQL planning artifact.
- No password reset UI, profile/account UI, selected-set card-pool/deck/match/standing/playoff UI, backend user-search endpoint, backend invite-list endpoint, scheduler startup wiring, production runtime config, or deployment config exists yet.
- Further implementation must wait for user approval of a specific task session. The next recommended task is `.codex-agent/sessions/story-003a-repo-audit-remediation/tasks/task-005-audit-remediation-validation-docs/session.md`.

## Project Layout

- `backend/` - FastAPI backend boundary with Story 001 auth persistence/API/session enforcement, local Admin bootstrap, Story 002 Scryfall persistence/sync/search/Admin APIs, Story 003 league/member/invite/notification APIs, and tests.
- `frontend/` - React/Vite frontend boundary with Story 001 app shell/auth pages/route guards, Story 002 card search/Admin sync routes, and Story 003 league/invite/notification routes.
- `docs/software/README.md` - software architecture and runtime documentation.
- `docs/database/README.md` - database and schema documentation.
- `.codex-agent/design-doc.md` - approved product source of truth.
- `.codex-agent/architecture-plan.md` - approved foundation architecture.
- `.codex-agent/implementation-plan.md` - approved beta implementation order.
- `.codex-agent/execution-plan.md` - planned story/task execution order.
- `.codex-agent/sessions/README.md` - story and task session index.
- `.codex-agent/repo_audit.md` - current repo audit and beta readiness findings.
- `.codex-agent/schema/psl.dbml` - reconciled DBML schema planning artifact.

## Quick Start

There is no complete product yet. Story 001 provides the auth/app-shell slice, Story 002 provides Scryfall persistence, sync service foundations, authenticated global card/set search, and Admin sync controls, and Story 003 provides league creation/search/settings, member management, commissioner-sent invites, and current-user notifications. Story 003A tasks 001 through 004 have remediated token/email safety, frontend/backend API base contract, auth/request hardening, and quality/docs hygiene findings; remaining Story 003A validation continues the remediation checkpoint before Story 004 card pools. Backend commands are documented in `backend/README.md`, and frontend commands are documented in `frontend/README.md`. Future dependency changes, broader lint/typecheck/build validation, additional migrations, database writes beyond approved checks, and additional implementation still require the relevant task approval.

Expected future local development direction is:

- React/Vite frontend with `npm`; the Story 001 frontend foundation and auth UI/route guards now exist.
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
- Cloudflare Email Service REST API for verification, password reset, and league invite email, with a local/development logged-email fallback that redacts token query values before logging.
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
- Backend auth/app-shell slice notes: `backend/README.md`
- Frontend auth/app-shell slice notes: `frontend/README.md`

## Known Unknowns

- User approval of the next specific task session before additional implementation begins; the next recommended task is Story 003A task 005, audit remediation validation/docs.
- Production server/container topology for backend, frontend serving, PostgreSQL, Redis, and Cloudflare Email Service configuration.
