# Backend Core

- Root: `backend/`; entry app `app.main:app`; router composition `app/api/router.py`.
- Active domains under `app/modules/`; preserve route/service/schema/model boundaries.
- `app/cli/`: local operator commands. `app/db/`: async session, metadata, Alembic. `app/integrations/scryfall/`: external card ingress. `app/jobs/`: scheduler-friendly entrypoints. `tests/`: pytest coverage.
- High risk: auth/session/tokens; Admin/RBAC; profile/avatar; season lifecycle/invites/notifications/schedules/results/playoffs/decks; vault card pools; CLI grants/seeds; config; Scryfall and scheduler wiring.
- Permission dependency plus service-level ownership checks form one invariant; preserve both.
- Protected: `backend/.env`, `backend/uv.lock`, `backend/app/db/migrations/versions/**`, grant/seed behavior, scheduler/deploy behavior, network integrations.
- Commands and versions: `mem:suggested_commands`, `mem:tech_stack`.