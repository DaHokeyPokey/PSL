# PSL Backend

This is the approved no-code scaffold for the Progressive Sealed League FastAPI backend.

Current status:

- Architecture is approved in `.codex-agent/architecture-plan.md`.
- `.codex-agent/implementation-plan.md` is approved.
- `.codex-agent/execution-plan.md` exists and includes planned backend task sessions.
- No backend implementation code, routes, services, models, migrations, tests, package files, or runtime config exist yet.
- PostgreSQL is the durable persistence target.
- Redis is planned for production cache/session infrastructure, but is not required for beta.
- Cloudflare Email Service REST API is planned for beta outbound email, with local/development logged-email fallback.
- The DBML planning artifact exists at `.codex-agent/schema/psl.dbml` and is reconciled with the refined beta scope through implementation-planning question 100.
- Backend tooling direction is Python `.venv` managed by `uv`; package/dependency files must wait for an approved task session.

Planned backend areas:

- `app/api/` - API boundary.
- `app/core/` - backend configuration and shared core concerns once approved.
- `app/db/` - PostgreSQL database access and migration integration once approved.
- `app/modules/` - module-oriented domain boundaries.
- `app/integrations/scryfall/` - backend-owned Scryfall integration.
- `app/jobs/` - approved backend jobs such as Scryfall sync.
- `tests/` - backend tests once approved execution tasks create test setup.

Planned backend dependency baseline:

- FastAPI
- Uvicorn
- SQLAlchemy 2.x
- Alembic
- asyncpg
- pydantic-settings
- argon2-cffi
- httpx
- APScheduler
- pytest
- ruff
- mypy

This baseline is planning context only. It is not approval to create package files or install dependencies.

Refined beta backend scope:

- Email-or-username password auth, required email verification, password reset, disabled-account enforcement, and PostgreSQL-stored opaque session hashes.
- Verification tokens expire after 1 hour; password reset tokens expire after 15 minutes.
- Session cookies use HttpOnly, SameSite=Lax, 14-day normal expiration, Secure in production HTTPS, and a localhost non-Secure development exception.
- Logout revokes the current session; password reset or password change revokes all sessions.
- Password policy is 12-128 characters with Argon2id hashes, generic login errors, basic throttling/rate limiting where practical, and common-password/context/pattern checks.
- Admin support for marking email verified and resending verification emails.
- League creation, limited public league search, member-only league pages, commissioner settings, and commissioner-sent invites.
- In-app notifications for invites, invite outcomes, disputes, and reminders.
- First-class Scryfall set/card storage with Admin manual sync and once-daily scheduled sync, one-sync-at-a-time coordination, transient retry/backoff up to 3 attempts, safe status/errors, partial-failure preservation of existing data, and successful-sync cache namespace invalidation if caching exists.
- League-scoped player card pools instead of a beta profile-wide card vault.
- League-scoped decks, up to 5 non-archived decks per user per league, with deck minimum and optional max-copies-per-card validation by card identity/oracle ID.
- Commissioner manual scheduling and randomized round-robin generation into weekly round windows after `season_start_date`, with `week_start_day` defaulting to Saturday and optional agreed `scheduled_at`.
- Two-stage player match result submissions, auto-confirmation when submissions match, and commissioner dispute resolution.
- Best-of-3 single-elimination playoffs with `playoff_slots`, seeding from finalized regular-season standings, draft bracket review/edit, finalization lock, and Admin override after finalization.
- Standings derived from confirmed or commissioner-resolved best-of-3 match results.
- League member and user profile W-L records or derived views for regular-season and playoff records.
- System-wide audit logging for auth, account, role, league, invite, schedule, result, dispute, deck/card-pool, Scryfall sync, email-support, and Admin actions. Security-sensitive audit write failure fails the user action closed.

Not approved yet:

- Backend implementation before approval of a specific task session.
- Backend dependencies or package files outside an approved task session.
- Runtime configuration files.
- SQL DDL, ORM models, or Alembic migrations.
- Concrete API routes, services, jobs, or tests.
