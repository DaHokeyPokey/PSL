# Dependency security audit

PSL gates dependency findings in both application stacks. Audit inputs come from checked-in lockfiles:

- Frontend: `frontend/package-lock.json`
- Backend: `backend/uv.lock`

Frontend policy gates high and critical findings; low and moderate findings remain visible but do not block CI. Python policy is deliberately stricter because `pip-audit` does not provide a consistent severity field across its supported vulnerability services: every Python finding blocks unless it has a checked-in, time-limited exception with an owner, justification, and expiry date.

## Local checks

Run frontend checks from `frontend/`:

```powershell
npm.cmd ci
npm.cmd run security:audit
```

`security:audit` runs `npm audit --json`, then rejects every unapproved high or critical advisory. It accepts only matching npm entries in `security/dependency-audit-exceptions.json`; the one active exception is `picomatch` `GHSA-fc5q-39xc-vjpf` (see the inventory below).

npm marks a package vulnerable when it depends on one, so a high finding can name only another package as its source. The gate follows those chains (for example `vite > tinyglobby > fdir > picomatch`) and accepts a chain only when every path ends at an advisory it has evaluated; a cycle, or a source missing from the report, fails. A source that npm itself rates low or moderate stays informational, but a high package with no high or critical source fails.

Run backend checks from `backend/`:

```powershell
$requirements = Join-Path $env:TEMP "psl-backend-requirements.txt"
uv export --locked --group dev --no-emit-project --format requirements.txt --output-file $requirements
uv run --with pip-audit python scripts/check_dependency_audit.py --requirements-file $requirements
Remove-Item $requirements
```

The export is generated from `backend/uv.lock`; `pip-audit` is an ephemeral audit tool and is not added to runtime dependencies. The Python wrapper treats every reported finding as gated, validates Python entries in `security/dependency-audit-exceptions.json`, and fails closed on malformed or operational audit output. The current backend lockfile has no reported vulnerabilities.

## Current remediation inventory

The initial frontend audit reported 7 findings: 1 low, 1 moderate, 4 high, and 1 critical.

| Package | Advisory | Lockfile path | Exposure | Result |
| --- | --- | --- | --- | --- |
| `@babel/core` | `GHSA-4x5r-pxfx-6jf8` | `@vitejs/plugin-react > @babel/core` | Dev-only | Fixed at `7.29.7` |
| `form-data` | `GHSA-hmw2-7cc7-3qxx` | `jsdom > form-data` | Dev-only | Fixed at `4.0.6` |
| `postcss` | `GHSA-r28c-9q8g-f849`, `GHSA-fxqj-rqcc-2cmp` | `vite > postcss` | Dev-only | Fixed at `8.5.26` |
| `react-router` | `GHSA-wrjc-x8rr-h8h6`, `GHSA-h8fp-f39c-q6mh`, `GHSA-337j-9hxr-rhxg`, `GHSA-chx6-hx7r-mcp5`, `GHSA-qwww-vcr4-c8h2` | `react-router-dom > react-router` | Runtime | Fixed at `7.18.2`; current npm audit is clean |
| `vite` | `GHSA-v6wh-96g9-6wx3`, `GHSA-fx2h-pf6j-xcff` | `vite` and `vitest > vite` | Dev-only | Fixed at `6.4.3` |
| `vitest` | `GHSA-5xrq-8626-4rwp` | `vitest` | Dev-only | Fixed at `3.2.7` |
| `vite` | `GHSA-8g5g-mxqh-grgj` | `vite` and `vitest > vite` | Dev-only | Fixed at `6.4.6` |
| `picomatch` | `GHSA-fc5q-39xc-vjpf` | `vite`, `vitest` and `typescript-eslint` via `tinyglobby` / `fdir` | Dev-only; patterns come from repo config | No fixed release (advisory covers `<= 4.0.7`, the latest); exception expires 2026-12-17 |

The backend audit found `GHSA-4xgf-cpjx-pc3j` in direct runtime `pydantic-settings` and `PYSEC-2026-248` / `PYSEC-2026-249` in transitive runtime `fastapi > starlette`. `backend/uv.lock` now pins fixed versions `pydantic-settings==2.15.0` and `starlette==1.4.1`.

## CI policy

`.github/workflows/ci.yml` runs dependency checks before normal tests:

1. Backend exports the locked development dependency set and invokes `scripts/check_dependency_audit.py --requirements-file ...`. The wrapper runs `pip-audit --strict`, fails closed on unusable output, and gates every Python finding unless a valid matching Python exception exists.
2. Frontend installs with `npm ci` and runs `npm run security:audit`, which gates unapproved high and critical findings while keeping low and moderate findings informational.
3. An unapproved npm high or critical finding, or any unapproved Python finding, fails its job and prevents downstream image publication.

## Triage and exceptions

When a dependency audit fails:

1. Confirm the finding is present in the checked-in lockfile.
2. Identify whether affected code is runtime or development-only.
3. Upgrade or replace the dependency when a compatible fix exists.
4. For frontend high/critical findings or any Python finding that cannot be fixed immediately, add a narrowly scoped entry to `security/dependency-audit-exceptions.json` with `ecosystem`, advisory ID, package, owner, evidence-based justification, and expiry date. The frontend and Python wrappers validate only their matching ecosystem entries.
5. Add or update this inventory, then remove the exception when fixed.

Do not use an exception to hide a reachable runtime vulnerability without documenting reachability evidence and a short revisit window.
