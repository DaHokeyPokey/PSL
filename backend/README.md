# PSL Backend

This is the approved no-code scaffold for the Progressive Sealed League FastAPI backend.

Current status:

- Architecture is approved in `.codex-agent/architecture-plan.md`.
- No backend implementation code, routes, services, models, migrations, tests, package files, or runtime config exist yet.
- PostgreSQL is the durable persistence target.
- Redis is planned for production cache/session infrastructure, but is not required for beta.

Planned backend areas:

- `app/api/` - API boundary.
- `app/core/` - backend configuration and shared core concerns once approved.
- `app/db/` - PostgreSQL database access and migration integration once approved.
- `app/modules/` - module-oriented domain boundaries.
- `app/integrations/scryfall/` - backend-owned Scryfall integration.
- `app/jobs/` - approved backend jobs such as Scryfall sync.
- `tests/` - backend tests once implementation planning approves test setup.
