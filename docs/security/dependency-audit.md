# Dependency security audit

PSL gates high- and critical-severity dependency findings in both application stacks. Audit inputs come from checked-in lockfiles:

- Frontend: `frontend/package-lock.json`
- Backend: `backend/uv.lock`

Low and moderate findings remain visible in audit output but do not block CI. Any high or critical finding must be fixed or have a checked-in, time-limited exception with an owner, justification, and expiry date.

## Local checks

Run frontend checks from `frontend/`:

```powershell
npm.cmd ci
npm.cmd run security:audit
```

`security:audit` runs `npm audit --json`, then rejects every unapproved high or critical advisory. It accepts only entries in `security/dependency-audit-exceptions.json`. The raw audit currently reports the React Router RSC advisory through both `react-router` and `react-router-dom`; PSL does not use React Router RSC APIs, server rendering, or server actions, so this is an explicit temporary exception. The exception expires on `2026-12-31` and must be revisited before expiry or when a compatible fixed `react-router-dom` release is available.

Run backend checks from `backend/`:

```powershell
$requirements = Join-Path $env:TEMP "psl-backend-requirements.txt"
uv export --locked --group dev --no-emit-project --format requirements.txt --output-file $requirements
uv run --with pip-audit pip-audit --strict --requirement $requirements
Remove-Item $requirements
```

The export is generated from `backend/uv.lock`; `pip-audit` is an ephemeral audit tool and is not added to runtime dependencies. The current backend lockfile has no reported vulnerabilities.

## Current remediation inventory

The initial frontend audit reported 7 findings: 1 low, 1 moderate, 4 high, and 1 critical.

| Package | Advisory | Lockfile path | Exposure | Result |
| --- | --- | --- | --- | --- |
| `@babel/core` | `GHSA-4x5r-pxfx-6jf8` | `@vitejs/plugin-react > @babel/core` | Dev-only | Fixed at `7.29.7` |
| `form-data` | `GHSA-hmw2-7cc7-3qxx` | `jsdom > form-data` | Dev-only | Fixed at `4.0.6` |
| `postcss` | `GHSA-r28c-9q8g-f849`, `GHSA-fxqj-rqcc-2cmp` | `vite > postcss` | Dev-only | Fixed at `8.5.26` |
| `react-router` | `GHSA-wrjc-x8rr-h8h6`, `GHSA-h8fp-f39c-q6mh`, `GHSA-337j-9hxr-rhxg`, `GHSA-chx6-hx7r-mcp5` | `react-router-dom > react-router` | Runtime | Fixed at `7.18.2` |
| `react-router` | `GHSA-qwww-vcr4-c8h2` | `react-router-dom > react-router` | Runtime | Exception in `security/dependency-audit-exceptions.json`; PSL does not use RSC |
| `vite` | `GHSA-v6wh-96g9-6wx3`, `GHSA-fx2h-pf6j-xcff` | `vite` and `vitest > vite` | Dev-only | Fixed at `6.4.3` |
| `vitest` | `GHSA-5xrq-8626-4rwp` | `vitest` | Dev-only | Fixed at `3.2.7` |

The backend audit found `GHSA-4xgf-cpjx-pc3j` in direct runtime `pydantic-settings` and `PYSEC-2026-248` / `PYSEC-2026-249` in transitive runtime `fastapi > starlette`. `backend/uv.lock` now pins fixed versions `pydantic-settings==2.15.0` and `starlette==1.4.1`.

## CI policy

`.github/workflows/ci.yml` runs dependency checks before normal tests:

1. Backend exports the locked development dependency set and runs `pip-audit --strict`.
2. Frontend installs with `npm ci` and runs `npm run security:audit`.
3. An unapproved high or critical finding fails its job, preventing downstream image publication.

## Triage and exceptions

When a dependency audit fails:

1. Confirm the finding is present in the checked-in lockfile.
2. Identify whether affected code is runtime or development-only.
3. Upgrade or replace the dependency when a compatible fix exists.
4. If risk is not reachable or no compatible fix exists, add a narrowly scoped entry to `security/dependency-audit-exceptions.json` with advisory ID, package, owner, evidence-based justification, and expiry date.
5. Add or update this inventory, then remove the exception when fixed.

Do not use an exception to hide a reachable runtime vulnerability without documenting reachability evidence and a short revisit window.
