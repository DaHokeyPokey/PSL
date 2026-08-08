# PSL API performance scenarios

Local-only k6 coverage for Issue #12. Do not point this suite at production, shared staging, public Scryfall, email providers, or other external services.

## Coverage

`api.js` discovers runtime IDs during `setup()` and uses deterministic fixture IDs when CI passes the seed manifest. It covers:

- Login for member and Commissioner accounts.
- HttpOnly `psl_session` cookie, `SameSite=Lax`, and authenticated `GET /auth/me` lookup.
- Commissioner season list/dashboard and member season detail.
- Standings and completed match-result reads.
- Global card search, selected-set card search, and season card-pool reads.
- Profile deck load/save.
- One idempotent Commissioner main-table operation in smoke mode only.

All fixture card data is local. No Scryfall request is made. Email provider must be `local`.

## Topology

Run against a throwaway PostgreSQL database and local backend only:

- FastAPI under one Uvicorn worker (`Dockerfile`: `--workers 1`).
- SQLAlchemy async sessions with `pool_pre_ping=True`.
- No explicit SQLAlchemy pool size or overflow override; record any operator overrides with results.
- k6 runs from the host against `http://127.0.0.1:8000`.

This baseline is not representative of multi-worker production deployment.

## Pull-request smoke gate

`.github/workflows/ci.yml` runs `k6-smoke` for pull requests with the same isolated topology:

- PostgreSQL 16 service using database/schema `psl_k6`.
- Alembic migration followed by guarded `seed_k6.py` fixture setup.
- One local Uvicorn worker with `PSL_EMAIL_PROVIDER=local`.
- k6 pinned to `2.1.0`; smoke thresholds fail the job.
- `k6-results/fixture.json`, `smoke.json`, and Uvicorn logs uploaded as `k6-smoke-results` for 14 days.
- Key request count, throughput, error rate, p95, and p99 values written to the GitHub Actions job summary.

Load and stress profiles remain manual and never run in pull-request CI.

## Fixture setup

Create isolated database `psl_k6` and schema `psl_k6`. Never reuse production or shared staging credentials/data.

From `backend/`, configure local test settings without committing them:

```powershell
$env:PSL_ENVIRONMENT = "test"
$env:PSL_DATABASE_URL = "postgresql+asyncpg://<local-role>:<local-password>@127.0.0.1:5432/psl_k6"
$env:PSL_DATABASE_SCHEMA = "psl_k6"
$env:PSL_EMAIL_PROVIDER = "local"
$env:PSL_FRONTEND_BASE_URL = "http://127.0.0.1:5173"
$env:PSL_K6_PASSWORD = Read-Host "K6 fixture password"
uv run alembic upgrade head
$env:PYTHONPATH = "."
uv run python scripts/seed_k6.py
```

`seed_k6.py` refuses other environments, schemas, and database names. It creates deterministic `example.test` accounts, local K6 cards, an active season with schedule/results, and one profile deck. Password input stays in the environment and output manifest contains IDs only.

Default accounts:

- Member: `psl_member_01`
- Commissioner: `psl_commissioner`
- Password: `$env:PSL_K6_PASSWORD`

## Run profiles

Start backend separately on `127.0.0.1:8000`, then set k6 credentials in the shell. Do not put passwords in committed files or command history.

```powershell
$env:K6_BASE_URL = "http://127.0.0.1:8000"
$env:K6_USERNAME = "psl_member_01"
$env:K6_COMMISSIONER_USERNAME = "psl_commissioner"
$env:K6_PASSWORD = $env:PSL_K6_PASSWORD
```

Smoke is one VU and one iteration. It runs every workflow and one controlled, idempotent Commissioner operation:

```powershell
k6 run -e K6_PROFILE=smoke performance/k6/api.js `
  --summary-export "$env:TEMP/psl-k6-smoke.json"
```

Read-heavy and write-heavy load runs are separate. `load` ramps 1 to 5 VUs, holds 30 seconds, then ramps down:

```powershell
k6 run -e K6_PROFILE=load -e K6_WORKFLOW=read performance/k6/api.js `
  --summary-export "$env:TEMP/psl-k6-load-read.json"

k6 run -e K6_PROFILE=load -e K6_WORKFLOW=write performance/k6/api.js `
  --summary-export "$env:TEMP/psl-k6-load-write.json"
```

Stress is manual only. It ramps 1 to 20 VUs, holds 45 seconds, then ramps down. Mixed mode performs reads plus deck save; it never runs the Commissioner write:

```powershell
k6 run -e K6_PROFILE=stress -e K6_WORKFLOW=mixed performance/k6/api.js `
  --summary-export "$env:TEMP/psl-k6-stress-mixed.json"
```

No scenario uses arbitrary sleeps. k6 stages control workload shape only.

## Initial thresholds

These are explicit starting guardrails, not production SLOs. Keep each JSON summary with topology, fixture revision, profile, and commit for comparison; recalibrate after local baseline runs.

| Profile | Error rate | p95 latency | p99 latency | Checks |
| --- | ---: | ---: | ---: | ---: |
| smoke | `< 1%` | `< 1000 ms` | `< 2000 ms` | `> 99%` |
| load | `< 2%` | `< 1500 ms` | `< 3000 ms` | `> 98%` |
| stress | `< 5%` | `< 3000 ms` | `< 5000 ms` | `> 95%` |

`http_req_failed`, `http_req_duration`, and `checks` thresholds fail the run. Compare throughput from k6's `http_reqs` and `iterations` summary values.

## Safety

`api.js` rejects non-loopback targets unless `K6_ALLOW_NONLOCAL_TARGET=true`. That override is an explicit operator gate, not permission to target production or shared staging. Do not set it for this project without fresh approval and a documented isolated target.

Pull-request CI provisions the isolated database, schema, fixtures, local email mode, and one-worker backend automatically. No Compose service is required for the smoke lane.
