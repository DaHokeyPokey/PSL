# Progressive Sealed League

Progressive Sealed League (PSL) is a planned Magic: The Gathering league web app for card vaults, deck building, league schedules, scoreboards, leaderboards, and league history.

## Current Status

- Foundation planning is approved.
- `backend/` is an approved no-code FastAPI scaffold.
- `frontend/` is an approved no-code React/Vite scaffold.
- `.codex-agent/schema/psl.dbml` is a DBML-first PostgreSQL planning artifact.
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

## Configuration

No runtime configuration files are approved or present. Future configuration is expected to include PostgreSQL connection settings, application secrets, Scryfall integration settings, and production Redis settings, but exact names and formats are not approved yet.

Do not hardcode or commit secrets, credentials, tokens, database URLs, Scryfall runtime configuration, or production data.

## Documentation

- Software documentation: `docs/software/README.md`
- Database documentation: `docs/database/README.md`
- Backend scaffold notes: `backend/README.md`
- Frontend scaffold notes: `frontend/README.md`

## Known Unknowns

- Auth/session libraries and persistence implementation.
- Scryfall sync scheduling, retries, monitoring, and cache invalidation.
- First beta league scheduling rules.
- Launch audit event taxonomy.
- Production server/container topology for backend, frontend serving, PostgreSQL, and Redis.
