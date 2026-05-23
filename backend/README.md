# PSL Backend

This is the approved no-code scaffold for the Progressive Sealed League FastAPI backend.

Current status:

- Architecture is approved in `.codex-agent/architecture-plan.md`.
- Implementation-planning question resolution is in progress.
- No backend implementation code, routes, services, models, migrations, tests, package files, or runtime config exist yet.
- PostgreSQL is the durable persistence target.
- Redis is planned for production cache/session infrastructure, but is not required for beta.
- Cloudflare Email Service REST API is planned for beta outbound email, with local/development logged-email fallback.
- The DBML planning artifact exists at `.codex-agent/schema/psl.dbml`, but it must be reconciled with the refined beta scope before implementation-plan approval.

Planned backend areas:

- `app/api/` - API boundary.
- `app/core/` - backend configuration and shared core concerns once approved.
- `app/db/` - PostgreSQL database access and migration integration once approved.
- `app/modules/` - module-oriented domain boundaries.
- `app/integrations/scryfall/` - backend-owned Scryfall integration.
- `app/jobs/` - approved backend jobs such as Scryfall sync.
- `tests/` - backend tests once implementation planning approves test setup.

Refined beta backend scope:

- Email-or-username password auth, required email verification, password reset, disabled-account enforcement, and PostgreSQL-stored opaque session hashes.
- Admin support for marking email verified and resending verification emails.
- League creation, limited public league search, member-only league pages, commissioner settings, and commissioner-sent invites.
- In-app notifications for invites, invite outcomes, disputes, and reminders.
- First-class Scryfall set/card storage with Admin manual sync and once-daily scheduled sync.
- League-scoped player card pools instead of a beta profile-wide card vault.
- League-scoped decks, up to 5 per user per league, with deck minimum and optional max-copies-per-card validation.
- Commissioner manual scheduling and randomized round-robin generation.
- Two-stage player match result submissions, auto-confirmation when submissions match, and commissioner dispute resolution.
- Standings derived from confirmed or commissioner-resolved best-of-3 match results.
- System-wide audit logging for auth, account, role, league, invite, schedule, result, dispute, deck/card-pool, Scryfall sync, email-support, and Admin actions.

Not approved yet:

- Backend dependencies or package files.
- Runtime configuration files.
- SQL DDL, ORM models, or Alembic migrations.
- Concrete API routes, services, jobs, or tests.
