# PSL API performance scenarios

Local-only k6 coverage for Issue #12. Do not point this suite at production, shared staging, public Scryfall, email providers, or other external services.

## Coverage

`api.js` discovers runtime IDs during `setup()` and uses deterministic fixture IDs when CI passes the seed manifest, including a confirmed result match ID. It covers:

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

The multi-worker authentication rate-limit scenario below is the only coverage that runs several Uvicorn worker processes; see "Multi-worker auth rate-limit scenario".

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

`seed_k6.py` refuses other environments, schemas, database hosts, and database names. It creates deterministic `example.test` accounts, local K6 cards, an active season with schedule/results, and one profile deck. Password input stays in the environment and output manifest contains IDs only, including a confirmed result match ID.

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

## Multi-worker auth rate-limit scenario

Issue #70 verifies that the PostgreSQL-backed authentication rate limiter (#15 / PR #43) enforces one shared fixed-window allowance across several Uvicorn worker processes. Two pieces cover it:

- `backend/scripts/multiworker_rate_limit.py` is a loopback-only Python harness. It starts the API with multiple workers (default 4) against an isolated PostgreSQL schema, fires concurrent bursts from one logical client, and writes `multiworker-rate-limit.json`, `multiworker-rate-limit-summary.md`, `uvicorn-workers.log`, and `uvicorn-log-config.json` to `--output-dir`. It proves shared allowance (threshold x 1, not x workers), scope isolation (`auth.login` vs `auth.password_reset_request`), deterministic window rollover (the counter row's `expires_at` is moved into the past in SQL, no sleeps), fail-closed `503 auth_rate_limiter_unavailable` while the application role is set `NOLOGIN` and its connections are terminated, HMAC-only counter keys, and request/throttle/error/throughput/p50/p95/p99 evidence per phase.
- `rate-limit.js` is a focused k6 burst for repeatable performance evidence against a backend you start yourself.

`backend/tests/integration/test_multiworker_rate_limit.py` drives the harness in the existing `backend-postgres-integration` CI job, so the deterministic correctness slice runs on every pull request. The k6 scenario stays manual, like load and stress.

### Harness

The harness reads `PSL_ENVIRONMENT` (must be `test`), `PSL_DATABASE_URL` (loopback host only), and `PSL_DATABASE_SCHEMA` (`psl_ci` or `psl_integration`) from the environment. It generates a run-scoped test-only `PSL_AUTH_RATE_LIMIT_KEY` unless one is set, picks a free loopback port, and refuses any other target before starting a process. The schema must already be migrated (`uv run alembic upgrade head`). The application role must be allowed to run `ALTER ROLE` on itself for the storage-outage phase (PostgreSQL superuser, as in the CI service container).

```powershell
$env:PSL_ENVIRONMENT = "test"
$env:PSL_DATABASE_URL = "postgresql+asyncpg://<local-role>:<local-password>@127.0.0.1:5432/psl_integration"
$env:PSL_DATABASE_SCHEMA = "psl_integration"
uv run python scripts/multiworker_rate_limit.py --output-dir "$env:TEMP/psl-multiworker" --workers 4 --max-attempts 5
```

Exit code 1 means a verification check failed or an artifact contained a raw IPv4 literal, the limiter key, or the probe credential. Worker access logs carry the worker PID, status, and request line only, never the client address; the harness asserts that at least two distinct worker PIDs served traffic. On Windows the worker tree is stopped with `taskkill /T`, on POSIX with `SIGTERM`.

### k6 burst

Start the backend yourself with several workers, a shared key, and a small deterministic threshold, against the throwaway `psl_k6` or `psl_integration` database (fixtures are not required: the probes never authenticate):

```powershell
$env:PSL_ENVIRONMENT = "test"
$env:PSL_DATABASE_URL = "postgresql+asyncpg://<local-role>:<local-password>@127.0.0.1:5432/psl_k6"
$env:PSL_DATABASE_SCHEMA = "psl_k6"
$env:PSL_EMAIL_PROVIDER = "local"
$env:PSL_AUTH_RATE_LIMIT_KEY = "<test-only-key-never-committed>"
$env:PSL_AUTH_RATE_LIMIT_MAX_ATTEMPTS = "5"
$env:PSL_AUTH_RATE_LIMIT_WINDOW_SECONDS = "60"
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 4
```

Then run one burst per fresh window. The burst defaults to `threshold x workers x 2` concurrent requests and must start with an unused window (restart the backend or wait `PSL_AUTH_RATE_LIMIT_WINDOW_SECONDS`), because the counter persists in PostgreSQL:

```powershell
$env:K6_BASE_URL = "http://127.0.0.1:8000"
k6 run -e K6_RATE_LIMIT_MAX_ATTEMPTS=5 -e K6_RATE_LIMIT_WORKERS=4 performance/k6/rate-limit.js `
  --summary-export "$env:TEMP/psl-k6-rate-limit-login.json"
k6 run -e K6_RATE_LIMIT_SCOPE=password-reset -e K6_RATE_LIMIT_MAX_ATTEMPTS=5 -e K6_RATE_LIMIT_WORKERS=4 `
  performance/k6/rate-limit.js --summary-export "$env:TEMP/psl-k6-rate-limit-reset.json"
```

Thresholds fail the run unless exactly `K6_RATE_LIMIT_MAX_ATTEMPTS` requests reach the auth handler (`401` for login, `202` for password reset), every other request receives `429 rate_limit_exceeded`, and no request returns `503` or another status. Expected `401`/`202`/`429` responses are excluded from `http_req_failed`. Record topology (worker count, PostgreSQL version, commit) alongside the exported summary; these are starting guardrails, not production SLOs.

## Safety

`api.js`, `rate-limit.js`, and `backend/scripts/multiworker_rate_limit.py` reject all non-loopback targets. Never point this harness at production, shared staging, public Scryfall, or external email.

Pull-request CI provisions the isolated database, schema, fixtures, local email mode, and one-worker backend automatically. No Compose service is required for the smoke lane.
