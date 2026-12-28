# PSL Project History

The other documents describe PSL as it works today. This page records where completed implementation history lives, so current docs don't have to carry it.

## Where exact history lives

GitHub and git are the authoritative record. Nothing on this page replaces them.

- [Merged pull requests](https://github.com/DaHokeyPokey/PSL/pulls?q=is%3Apr+is%3Amerged): each PR's description and review hold its validation evidence.
- [Closed issues](https://github.com/DaHokeyPokey/PSL/issues?q=is%3Aissue+is%3Aclosed): requirements and acceptance criteria for completed work.
- `git log`: for example, `git log -p -- backend/README.md` shows the task-by-task notes and validation logs that earlier versions of the READMEs carried.
- Database schema: `uv run alembic history` from `backend/`, and the revisions in `backend/app/db/migrations/versions/`.

## Contracts set by earlier work

These merged changes established operating contracts the current docs still describe. The current docs are authoritative for the details.

| Issue / PR | Contract |
| --- | --- |
| #9 | Deployment initialization separated from web startup: `migrate` and `bootstrap-admin` became one-shot Compose services. |
| #21 / PR #51 | `backend/openapi.json` artifact and the generated TypeScript contract check. |
| #23 / PR #52 | Backend and frontend coverage reporting. The first review baseline was backend 77.96% lines and 56.26% branches; frontend 86.57% lines, 80.44% branches, and 81.91% functions. These were never pass/fail thresholds. |
| #26 / PR #53 | `beta` / `latest` GHCR image channels and rollback by immutable digest. |
| #27 / PR #54 | Deployment and repository documentation reconciliation. |
| #29 / PR #60 | Audit-correlation key operations (`PSL_AUDIT_CORRELATION_KEY`). |
| #32 / PR #57 | Portable avatar storage in the `psl_avatars` named volume and runtime environment wiring. |
| #41 / PR #63 | GHCR history retention and cleanup model. |
| #71 | This documentation reorganization: current-state docs first, history here. |

## Early planning labels

Older commit messages and earlier README versions refer to internal planning labels rather than GitHub issues: "Task 001" to "Task 008" (backend and frontend foundations and auth), "Story 002" (Scryfall persistence, sync, and card search), "Story 003" and "Story 004" (an earlier league-shaped competitive model, later replaced), "Story 004A" (the season-first model), and "V2-001" to "V2-008" (RBAC, local seed users, league-code removal, season lifecycle, saved vaults, decks, and the Commissioner portal, invites, and cancellation work). Use `git log` to find the work behind a label.

## Dependency audit remediation

The first frontend dependency audit reported 7 findings: 1 low, 1 moderate, 4 high, and 1 critical. Later upgrades fixed further advisories. Current exceptions are in the [dependency security audit](../security/dependency-audit.md#active-exceptions).

| Package | Advisory | Lockfile path | Exposure | Result |
| --- | --- | --- | --- | --- |
| `@babel/core` | `GHSA-4x5r-pxfx-6jf8` | `@vitejs/plugin-react > @babel/core` | Dev-only | Fixed at `7.29.7` |
| `form-data` | `GHSA-hmw2-7cc7-3qxx` | `jsdom > form-data` | Dev-only | Fixed at `4.0.6` |
| `postcss` | `GHSA-r28c-9q8g-f849`, `GHSA-fxqj-rqcc-2cmp` | `vite > postcss` | Dev-only | Fixed at `8.5.26` |
| `react-router` | `GHSA-wrjc-x8rr-h8h6`, `GHSA-h8fp-f39c-q6mh`, `GHSA-337j-9hxr-rhxg`, `GHSA-chx6-hx7r-mcp5`, `GHSA-qwww-vcr4-c8h2` | `react-router-dom > react-router` | Runtime | Fixed at `7.18.2` |
| `vite` | `GHSA-v6wh-96g9-6wx3`, `GHSA-fx2h-pf6j-xcff` | `vite` and `vitest > vite` | Dev-only | Fixed at `6.4.3` |
| `vitest` | `GHSA-5xrq-8626-4rwp` | `vitest` | Dev-only | Fixed at `3.2.7` |
| `vite` | `GHSA-8g5g-mxqh-grgj` | `vite` and `vitest > vite` | Dev-only | Fixed at `6.4.6` |
| `parse5` | `GHSA-wp8c-jm64-5g84` | `jsdom > parse5` | Dev-only | Fixed at `8.1.1` |

The first backend audit found `GHSA-4xgf-cpjx-pc3j` in direct runtime `pydantic-settings` and `PYSEC-2026-248` / `PYSEC-2026-249` in transitive runtime `fastapi > starlette`; `backend/uv.lock` was moved to the fixed `pydantic-settings==2.15.0` and `starlette==1.4.1`.
