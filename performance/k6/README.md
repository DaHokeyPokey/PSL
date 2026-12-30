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

`k6-smoke` runs with the same isolated topology in the shared suite `.github/workflows/ci-validation.yml`, shown as `<caller job> / k6-smoke`: `validation / k6-smoke` in push and image runs, and `fork-validation`, `dependabot-validation` or `trusted-validation` in pull request runs. `.github/workflows/ci.yml` calls it on pushes to `feature/**`, `hotfix/**`, `nightly`, `beta` and `main` (a narrowly scoped feature push may skip it), `.github/workflows/ci-pr.yml` on every pull request except a same-repository `feature/**` branch into `nightly`, and `.github/workflows/image.yml` before it builds an image:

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

The harness reads `PSL_ENVIRONMENT` (must be `test`), `PSL_DATABASE_URL`, and `PSL_DATABASE_SCHEMA` from the environment and refuses to start any process unless all of these hold:

- the HTTP target host is loopback (`127.0.0.1`, `localhost`, or `::1`);
- the PostgreSQL host is loopback and the database is named `psl_ci` or `psl_integration` (a throwaway database; the harness creates and drops roles and disconnects sessions in it);
- the schema is `psl_ci` or `psl_integration` and already migrated (`uv run alembic upgrade head`);
- at least two workers are requested (default 4);
- the threshold (`--max-attempts`, default 5) is below the backend's fixed per-account sign-in cap of 10 (`auth.login_identifier`, #338). Every login phase reuses one probe identifier, so at 10 or more the login counts would measure that cap instead of the per-address limit.

The operator role in `PSL_DATABASE_URL` must be a superuser (true for the CI service container and for a `postgres:16` container started with `POSTGRES_USER`). A non-superuser operator must hold all of `CREATEROLE`, membership in `pg_signal_backend` (PostgreSQL 16 does not let a role created with `CREATEROLE` alone terminate the new role's backends), `CONNECT WITH GRANT OPTION` on the database, `USAGE WITH GRANT OPTION` on the schema, and ownership of every table and sequence in the schema (so it can grant them); the harness checks each one in a single query before touching anything and names what is missing. The harness creates a dedicated, run-scoped worker role (`psl_mw_<random>`) with a generated password, grants it the schema's tables and sequences, and runs the Uvicorn workers as that role. The storage-outage phase sets only that role `NOLOGIN` and terminates only that role's connections; `LOGIN` is restored on every exit path, including a failure partway through the transition, and the role is dropped when the run ends. Counter cleanup, window rollover, and row inspection touch only the probe's own HMAC client keys for `auth.login`, `auth.login_identifier`, and `auth.password_reset_request`; each rollover moves the probe's per-address and per-account login windows together.

Worker processes receive an allowlisted environment: `PATH` and OS essentials plus the `PSL_*` variables the scenario needs. No other inherited variable is forwarded, and the limiter key is generated per run (an inherited `PSL_AUTH_RATE_LIMIT_KEY` is ignored). Workers are also started with `PSL_IGNORE_LOCAL_ENV_FILE=1`, so `backend/.env` is never read for the settings the harness leaves unset; the only configuration a worker can see is the allowlisted environment above.

The HTTP client is created with `trust_env=False`, so `HTTP_PROXY`, `ALL_PROXY`, or a missing `NO_PROXY` exemption on the operator's machine cannot route the loopback traffic through an external proxy. Every 429 and 503 is verified against the error code on that same response (`response_codes` in the JSON records each status/code pair), not as two independent totals.

Diagnostics are redacted before they are recorded or raised: the generated limiter key, the probe password, the worker role's password, the operator database URL and its password, and any IPv4 or IPv6 literal are masked in exception messages (SQLAlchemy echoes the failing statement, which for `CREATE ROLE` would include the password), in the JSON and Markdown summaries, and in the worker log. While the run is live the workers log into a private temporary staging directory, never into `--output-dir`; after the run every artifact is built in memory, redacted, re-scanned, replaced with a `[withheld]` notice if it still fails, and only then written into the output directory with a temp-and-rename. The directory the CI job uploads with `if: always()` therefore never contains an unverified file, even when the run aborts or sanitation itself fails. The role drop and engine disposal run even if stopping the worker processes fails, and every cleanup failure is recorded as a verification failure.

```powershell
$env:PSL_ENVIRONMENT = "test"
$env:PSL_DATABASE_URL = "postgresql+asyncpg://<operator-role>:<local-password>@127.0.0.1:5432/psl_integration"
$env:PSL_DATABASE_SCHEMA = "psl_integration"
uv run python scripts/multiworker_rate_limit.py --output-dir "$env:TEMP/psl-multiworker" --workers 4 --max-attempts 5
```

Exit code 1 means a verification check failed or an artifact contained a raw IPv4 literal, the limiter key, the probe credential, or the worker role password. Verification requires, per phase, exactly `threshold` pre-limit responses, every `429` carrying `rate_limit_exceeded`, every `503` carrying `auth_rate_limiter_unavailable`, no other outcomes, and at least two distinct worker PIDs serving the protected `auth.login` and `auth.password_reset_request` bursts. Worker PIDs come from the access log of those protected requests only; health-check traffic is never counted as multi-worker evidence. Worker access logs carry PID, status, and request line, never the client address. Requests that receive no response are recorded as `transport_error:<type>` with status `0` and fail verification; artifacts are still written when a run aborts. On Windows the worker tree is stopped with `taskkill /T`, on POSIX with `SIGTERM`.

In CI the `backend-postgres-integration` job runs the integration test with `PSL_MULTIWORKER_OUTPUT_DIR` set, appends the Markdown summary to the job summary, and uploads `multiworker-rate-limit.json`, the summary, the worker log, and the log config as the `multiworker-rate-limit-results` artifact for 14 days.

Connection handling: a Uvicorn worker that wakes for a readable listening socket accepts every queued connection in one go (asyncio drains up to `backlog + 1` per wake-up), so connections opened concurrently all land on whichever worker wakes first, and throttled or failed-closed responses end their connection. The harness therefore keeps one single-connection client per burst slot and re-establishes them one at a time right before every burst, each with a health check, so every accept gets its own wake-up. A round is kept only when every connection was answered and at least two distinct workers answered; otherwise all connections are closed and reopened, up to five rounds, after which the run fails with the evidence. Per-phase warm-up PIDs, rounds, and unanswered connections are recorded under `topology.warmups` (health-check PIDs are never used as multi-worker proof). Windows is not a reliable host for this harness: Uvicorn's multi-process mode there intermittently leaves a request on an idle keep-alive connection unanswered (reproduced with health checks alone, four workers, no database, one worker never affected) and can strand fresh concurrent connections the same way. The harness records such requests as `transport_error` responses, fails the run, and a request processed late by the server can additionally skew the next phase's counts; treat the Linux CI artifact as the evidence of record and use Windows runs only as a smoke check. The manual k6 burst can show the same symptom as `rate_limit_unexpected` timeouts.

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

Then run one burst per fresh window. The burst defaults to `threshold x workers x 2` concurrent requests and must start with unused windows. A login burst spends two independent counters: the per-address `auth.login` window (`PSL_AUTH_RATE_LIMIT_WINDOW_SECONDS`) and, because the probe reuses one identifier, the per-account `auth.login_identifier` window (10 attempts per 15 minutes, fixed in code, #338). The login probe therefore refuses a `K6_RATE_LIMIT_MAX_ATTEMPTS` of 10 or more, and once the probe identifier has used 10 attempts (the third burst at the default threshold of 5) further login bursts within 15 minutes start already throttled. The counters live in PostgreSQL (`auth_rate_limit_counters`), so restarting Uvicorn does not reset them: either wait for both windows to pass (`PSL_AUTH_RATE_LIMIT_WINDOW_SECONDS` for the per-address rows, 15 minutes for the per-account row), or clear the auth scopes on the throwaway database before the next burst with `DELETE FROM psl_k6.auth_rate_limit_counters WHERE scope IN ('auth.login', 'auth.login_identifier', 'auth.password_reset_request')`. That statement removes every client's counter for those scopes, not only the probe's, so it is acceptable only on an exclusive throwaway database such as `psl_k6` that no other client uses:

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
