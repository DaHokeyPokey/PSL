# Task Completion

1. Record LazyTrails TDD evidence: focused test/case, RED reason/result, GREEN change.
2. Run smallest mapped focused test only when approved. Route/API mapping lives in `.lazytrails/maps/route-test-map.md`.
3. Backend when scope warrants and approval exists: `uv run pytest <focused>`, then `uv run ruff check .`, then `uv run mypy app tests`.
4. Frontend when scope warrants and approval exists: `npm.cmd test -- <focused>`, then `npm.cmd run typecheck`; `npm.cmd run build` only when explicitly approved.
5. Do not run installs, full suites, builds, network checks, DB writes, or Git write commands without approval.
6. Update docs when public behavior, setup, commands, API/data contracts, security behavior, or workflow changes.
7. Closeout headings: Result; Changed; TDD evidence; Validation; Blocked / Needs approval; Next step. Include assumptions and residual risks.