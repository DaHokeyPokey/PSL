# Progressive Sealed League

Progressive Sealed League (PSL) is a planned Magic: The Gathering season web app for season-scoped card pools, deck building, schedules, match results, disputes, scoreboards, leaderboards, and season history.

## Current Status

- Foundation planning is approved.
- `.codex-agent/implementation-plan.md` and `.codex-agent/execution-plan.md` remain historical approved planning through Story 004A.
- `.codex-agent/implementation-plan-v2.md` and `.codex-agent/execution-plan-v2.md` are the active remaining-roadmap plans.
- Story 001 is complete: backend tasks 001-005, frontend tasks 006-007, and task 008 closeout validation/docs are complete.
- Story 002 is complete: Scryfall set/card/sync-run persistence, the backend Scryfall client/sync service foundation, authenticated card/set search APIs, Admin sync APIs, frontend card search, Admin sync UI, validation, and docs closeout are complete.
- Story 003 is complete as historical context superseded by Story 004A: the earlier competitive persistence, create/search/settings APIs, invite/notification APIs, frontend flows, validation, and docs closeout are complete.
- Story 003A is complete: token/email safety, API base contract, auth/request hardening, quality/docs hygiene, remediation validation, and docs closeout are complete.
- Story 004 is complete as historical context superseded by Story 004A: the earlier card-pool persistence, owner quantity update API, member/Admin pool view API, selected-set/finish validation, selected-set browse API/UI, frontend card-pool quantity controls, audit hooks, migration, validation, and docs closeout are complete.
- Story 004A is complete through task 009: active contracts are season-first, backend/frontend season foundations exist, card search is image-first, snapshot/history foundations exist, Scryfall `duel_deck` records are excluded from future syncs, and non-auth API route exposure is covered by focused regression tests.
- The live profile/nav and `/cards` review is complete.
- Story V2-001 is complete: DB-backed RBAC roles/permissions, backend permission helpers/dependencies, Admin role/permission APIs, frontend permission gates, docs closeout, and focused validation are complete.
- Story V2-002 is complete: local-only seed users and RBAC role assignments are implemented through a hidden-prompt backend command, with docs closeout and focused validation complete.
- Story V2-003 is complete: active league frontend/backend code paths and compatibility aliases were removed, runtime schema cleanup migration `20260530_0008` removed stale league-shaped schema names, docs were reconciled to season-first guidance, and focused closeout validation is complete.
- Story V2-004 is complete: season lifecycle/settings, invite/join/participant controls, Commissioner portal shell, Admin portal shell, member season overview/placeholders, docs closeout, and focused validation are complete.
- Backend auth, card-data, season, card-pool, RBAC, and local seed foundation exists: Python 3.14 FastAPI skeleton, `pyproject.toml`, `uv.lock`, settings, structured errors, SQLAlchemy async session/base foundation, Alembic environment, auth/audit models, Scryfall card models, season models, season card-pool models, snapshot/history models, RBAC role/permission models, migrations through `20260531_0009`, internal auth/audit services, bounded request ID handling, post-normalization username validation, lock-guarded local-process auth throttling, account-action email preview token redaction, local email preview environment guardrails, public auth APIs, local Admin bootstrap and local seed users commands, Scryfall HTTP client, Scryfall sync service, daily sync job helper, authenticated card/set search APIs, Admin sync APIs, Admin RBAC APIs, season lifecycle/member/invite/join-request/notification APIs, selected-set browse API, card-pool APIs, and tests.
- Frontend auth/app-shell/card-search/season/card-pool/portal foundation exists: npm/Vite/React/TypeScript tooling, package lockfile, typed auth/card/Admin/season/vault API clients using the same-origin `/api/v1` backend contract, local Vite `/api/v1` proxying, app shell, login/signup/verification-required pages, `/verify-email` token URL scrubbing, logout through the avatar menu, protected `/home` redirecting to `/profile`, protected `/profile`, protected `/cards`, protected `/admin`, protected `/commissioner`, protected `/seasons`, protected `/seasons/:seasonId` with selected-set browsing, card-pool quantity/view controls, member overview, and season placeholders, protected `/season-invites`, public/protected route guards, permission-based Admin/Commissioner gates, Bulma/app CSS, live walkthrough profile/nav/card polish, and frontend tests.
- `.codex-agent/schema/psl.dbml` is a reconciled DBML-first PostgreSQL planning artifact.
- No password reset UI, backend-backed profile/account dashboard UI, deck/match/standing/playoff UI, backend user-search endpoint, backend invite-list endpoint, safe Admin health/audit feed endpoints, scheduler startup wiring, production runtime config, or deployment config exists yet.
- Old Story 005-009 sessions are superseded by v2 planning and must not be used for implementation approval. V2-004 season structure and portal foundations are complete. The next gate is V2-005 scheduling, matches, results, standings, and playoffs planning, starting with the scheduling module question session before implementation.

## Project Layout

- `backend/` - FastAPI backend boundary with Story 001 auth persistence/API/session enforcement, local Admin bootstrap, Story 002 Scryfall persistence/sync/search/Admin APIs, Story 004A season/member/invite/join-request/notification APIs, V2-004 season lifecycle publish/archive APIs, season card-pool and selected-set browse APIs, snapshot/history foundations, and tests.
- `frontend/` - React/Vite frontend boundary with Story 001 app shell/auth pages/route guards, Story 002 card search/Admin sync routes, Story 004A season/invite/notification routes, profile route, selected-set browser, card-pool quantity/view UI, V2-004 Commissioner/Admin portal shells, member overview/placeholders, and live walkthrough profile/nav polish.
- `docs/software/README.md` - software architecture and runtime documentation.
- `docs/database/README.md` - database and schema documentation.
- `.codex-agent/design-doc.md` - approved product source of truth.
- `.codex-agent/architecture-plan.md` - approved foundation architecture.
- `.codex-agent/implementation-plan.md` - historical approved beta implementation order through Story 004A.
- `.codex-agent/execution-plan.md` - historical planned story/task execution order through Story 004A.
- `.codex-agent/implementation-plan-v2.md` - active remaining-roadmap plan.
- `.codex-agent/execution-plan-v2.md` - active v2 story/task routing.
- `.codex-agent/sessions/README.md` - story and task session index.
- `.codex-agent/repo_audit.md` - current repo audit and beta readiness findings.
- `.codex-agent/schema/psl.dbml` - reconciled DBML schema planning artifact.

## Quick Start

There is no complete product yet. Story 001 provides the auth/app-shell slice, Story 002 provides Scryfall persistence, sync service foundations, authenticated global card/set search, and Admin sync controls, Story 004A provides the active season, participant, invite, join-request, notification, selected-set, card-pool, and snapshot/history foundations, Story V2-001 provides the durable RBAC foundation, Story V2-002 provides local-only seed users for role testing, Story V2-003 completes season-only cleanup, and Story V2-004 provides season lifecycle/settings plus Commissioner/Admin/member portal foundations. Stories 003 and 004 remain implementation history only and are not the active product model. Story 003A has remediated token/email safety, frontend/backend API base contract, auth/request hardening, quality/docs hygiene, and closeout validation findings. Backend commands are documented in `backend/README.md`, and frontend commands are documented in `frontend/README.md`. Future dependency/package/lockfile changes, production credential checks, destructive actions, Git actions, production config, and additional implementation still require the relevant task approval.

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
- Cloudflare Email Service REST API for verification, password reset, and season invite email, with a local/development logged-email fallback that redacts token query values before logging.
- Season creation, limited public season search, season join requests, and participant-only season pages.
- Commissioner-sent invites to selected existing users through in-app notification and email.
- Season settings for selected set, `season_start_date`, `week_start_day` defaulting to Saturday, `season_end_date`, playoff dates, `playoff_slots`, participant limit, deck minimum size, and optional max-copies-per-card limit.
- First-class stored Scryfall sets and cards.
- Admin manual Scryfall sync plus once-daily scheduled sync with one-sync-at-a-time coordination, transient retry/backoff, safe status/errors, and successful-sync cache namespace invalidation if caching exists.
- Season-scoped player card pools where players manually enter quantities for cards in the season's selected set.
- Up to 5 non-archived saved decks per user per season, built from the season-scoped card pool.
- Commissioner manual scheduling and randomized round-robin generation into weekly round windows, with player-coordinated optional exact match times and commissioner edit-before-publish.
- Best-of-3 match results with no draws, two-stage player submissions, automatic confirmation for matching submissions, and commissioner disputes for mismatches.
- Standings based on total points, match wins, game wins, then head-to-head.
- Best-of-3 single-elimination playoffs after regular-season standings finalization, with commissioner draft bracket review/edit and Admin override after finalization.
- Season participant and user profile records showing regular-season W-L with playoff W-L in parentheses.
- In-app notifications for season invites, join-request outcomes, invite outcomes, disputes, and reminders.
- System-wide audit logging for auth, account, role, season, participant, invite, schedule, result, dispute, deck/card-pool, Scryfall sync, email-support, and Admin actions. Security-sensitive audit write failure fails the user action closed.
- React/Vite frontend with TypeScript where needed, Bulma for beta styling, and lucide-react icons.

Not beta scope:

- Profile-wide user card vault.
- Public unauthenticated request-to-join. Authenticated season join requests are now approved season-first scope.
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

- User approval of the next specific v2 story/task/session before additional implementation begins. The next gate is V2-005 scheduling, matches, results, standings, and playoffs planning, starting with the scheduling module question session.
- Production server/container topology for backend, frontend serving, PostgreSQL, Redis, and Cloudflare Email Service configuration.
