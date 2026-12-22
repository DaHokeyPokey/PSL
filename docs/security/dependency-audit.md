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

`security:audit` runs `npm audit --json`, then rejects every unapproved high or critical advisory. It accepts only matching npm entries in `security/dependency-audit-exceptions.json`; current entries are listed under [Active exceptions](#active-exceptions).

npm marks a package vulnerable when it depends on one, so a high finding can name only another package as its source. The gate follows those chains (for example `vite > tinyglobby > fdir > picomatch`) and accepts a chain only when every path ends at an advisory it has evaluated; a cycle, or a source missing from the report, fails. A source that npm itself rates low or moderate stays informational, but a high package with no high or critical source fails.

Run backend checks from `backend/`:

```powershell
$requirements = Join-Path $env:TEMP "psl-backend-requirements.txt"
uv export --locked --group dev --no-emit-project --format requirements.txt --output-file $requirements
uv run --with pip-audit python scripts/check_dependency_audit.py --requirements-file $requirements
Remove-Item $requirements
```

The export is generated from `backend/uv.lock`; `pip-audit` is an ephemeral audit tool and is not added to runtime dependencies. The Python wrapper treats every reported finding as gated, validates Python entries in `security/dependency-audit-exceptions.json`, and fails closed on malformed or operational audit output.

## Active exceptions

`security/dependency-audit-exceptions.json` is the source of truth; keep this table in step with it.

| Package | Advisory | Lockfile path | Exposure | Status |
| --- | --- | --- | --- | --- |
| `picomatch` | `GHSA-fc5q-39xc-vjpf` | `vite`, `vitest` and `typescript-eslint` via `tinyglobby` / `fdir` | Dev-only; patterns come from repo config | No fixed release (advisory covers `<= 4.0.7`, the latest); exception expires 2026-12-17 |
| `parse5` | `GHSA-wp8c-jm64-5g84` | `jsdom` | Dev-only; parses the tests' own markup | Fixed in 8.1.1, which needs a jsdom major upgrade (#845); exception expires 2027-01-20 |
| `pillow` | `CVE-2026-137940` | direct (backend) | Production, but not reachable: only `ImageMath` is affected, and avatar uploads never use it | No fixed release (advisory covers `<= 13.0.0`); upgrade tracked in #851; exception expires 2027-01-21 |

Findings already fixed by upgrades are recorded in [project history](../history/README.md#dependency-audit-remediation).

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
5. Add or update the [Active exceptions](#active-exceptions) table, then remove the exception when fixed.

Do not use an exception to hide a reachable runtime vulnerability without documenting reachability evidence and a short revisit window.
