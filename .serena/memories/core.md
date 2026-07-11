# PSL Core

- Season-first Progressive Sealed League app for members, commissioners, admins.
- Full stack split: `backend/` FastAPI service; `frontend/` React/Vite app; PostgreSQL persistence via Alembic.
- Backend architecture and protected domains: `mem:backend/core`.
- Frontend architecture and client/auth invariants: `mem:frontend/core`.
- Versions and tooling: `mem:tech_stack`.
- Runnable developer commands: `mem:suggested_commands`.
- Code/workflow rules: `mem:conventions`.
- Completion gates: `mem:task_completion`.
- LazyTrails controls all coding work. Read `.lazytrails/load-map.yml`, then mandatory `.lazytrails/state/workflow-state.md`; load linked artifacts only as needed.
- Current handoff: Story 010 Task 010H planning; implementation approval pending.
- Root `README.md` is source-package oriented; verify PSL behavior against app code and module READMEs.
- Never modify without explicit scope: env/secrets, lockfiles, migrations, generated/build output, dependencies, CI/deploy, database/external systems.