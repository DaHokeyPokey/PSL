<p align="center">
  <img src="frontend/public/psl-symbol.png" alt="PSL symbol" width="140">
</p>

<h1 align="center">Progressive Sealed League</h1>

<p align="center">
  <strong>A season-first Magic: The Gathering league app for local leagues.</strong><br>
  Grow a sealed card pool week by week, build decks from it, play your matches, and fight through the playoff bracket.
</p>

<p align="center">
  <a href="https://github.com/DaHokeyPokey/PSL/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/DaHokeyPokey/PSL/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <img alt="Python 3.14" src="https://img.shields.io/badge/Python-3.14-3776AB?logo=python&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black">
  <img alt="TypeScript 5" src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white">
  <img alt="Vite 6" src="https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white">
  <img alt="Docker image on GHCR" src="https://img.shields.io/badge/image-ghcr.io-2496ED?logo=docker&logoColor=white">
  <img alt="Card data from Scryfall" src="https://img.shields.io/badge/cards-Scryfall-8B5CF6">
</p>

<p align="center">
  <a href="#how-a-season-works">How a season works</a> ·
  <a href="#what-you-can-do">What you can do</a> ·
  <a href="#for-developers">For developers</a> ·
  <a href="#image-channels-and-deployment">Deploying</a> ·
  <a href="#documentation">Documentation</a>
</p>

---

## How a season works

PSL runs invite-only leagues. A commissioner sets a season up, players accept their invites, and everyone builds from the cards they add to their own season pool as the weeks go by.

```mermaid
flowchart LR
    create["Commissioner creates<br/>and publishes a season"]:::commish
    invite["Players accept<br/>their invites"]:::player
    schedule["Schedule published:<br/>round robin, one round a week"]:::commish
    pool["Pre-Week 1:<br/>add your opening cards"]:::player
    deck["Build your season deck<br/>from your Season Pool"]:::player

    subgraph week["Every regular-season week"]
        direction TB
        play["Play your match<br/>and enter the result"]:::player
        confirm["Opponent confirms<br/>or disputes"]:::player
        add["Weekly Add:<br/>new cards join your pool"]:::player
        play --> confirm
        play --> add
    end

    playoffs["Playoff bracket seeded<br/>from the standings"]:::playoff
    archive["Final played,<br/>season archived"]:::playoff

    create --> invite --> schedule --> pool --> deck --> week --> playoffs --> archive

    classDef commish fill:#8250df,stroke:#6639ba,color:#ffffff
    classDef player fill:#1f883d,stroke:#116329,color:#ffffff
    classDef playoff fill:#bf8700,stroke:#9a6700,color:#ffffff
    style week fill:#ddf4ff,stroke:#0969da,color:#0a3069
```

- **Season rules** on the season page show the set, dates, pack counts, deck minimum, copy limit and the commissioner's written rules.
- **Weekly Add** opens as soon as a result is entered, without waiting for confirmation. Check the deadline in Weekly Add. If you agreed on a date but no time for your next match, add your cards before that date begins in New York. A bye week usually opens and locks with the week before it. If your previous match was cancelled or you had no match that round, check Weekly Add for your bye pack and its deadline.
- **Season decks** use only cards from your Season Pool. **Export to Profile** copies a season deck into your profile Decks.

## What you can do

| Who | Where | What |
| --- | --- | --- |
| **Players** | Home, Profile | Current-season card, avatar, title, league and playoff stats, and notifications with Accept/Decline for season invites. |
| | Vault / Deck Builder | Your personal card collection, image-first card search, and profile decks. Import into your Vault or a new deck from text, CSV, TSV or XLSX (MTG Arena exports included), and export your Vault, a deck or a Season Pool as a file. |
| | Season page | Standings, the published schedule, the playoff bracket, season rules, and other players' card pools. |
| | Season Pool / Decks | Weekly Add, your Season Pool, and season decks with a composition chart for color, mana value and card type. |
| **Commissioners** | Commissioner portal | Create and publish seasons, invite players, generate, shuffle and publish the schedule, edit future matches, manage settings, participants and card-pool corrections, generate and publish the playoff bracket, and archive the season. |
| **Admins** | Admin portal | Users, role assignment, Roles & Permissions, Scryfall card sync, database health, and the Website Logs audit feed. |

## Known gaps

None of these has an open issue yet.

- Completed Seasons: the Commissioner portal shows it as not available yet.
- Card-pool compliance: the Commissioner portal shows count-based cues; the backend stores a `card_compliance` formula slot but does not evaluate compliance rules.

---

## For developers

### Project layout

```text
backend/      FastAPI app, SQLAlchemy async models, Alembic migrations, pytest suites
frontend/     React 19 + Vite 6 app, Vitest and Playwright tests, PSL UI surfaces
docs/         Deep-dive documentation
.serena/      Local Serena tool state; gitignored, not part of the repository
```

### Runtime stack

| Layer | Stack |
| --- | --- |
| Backend | Python 3.14, FastAPI, SQLAlchemy async, Alembic, PostgreSQL, `uv`. Python 3.14 is the intentional baseline for now. |
| Frontend | React 19, React Router 7, Vite 6, TypeScript 5, Vitest, Playwright, npm. CI and the image build use Node 22 (`frontend/.nvmrc`). |
| Data | PostgreSQL schema `psl` by default, Scryfall set/card sync, audit logging. |

```mermaid
flowchart LR
    browser["Browser<br/>React 19 + Vite"]:::web
    api["FastAPI<br/>one Uvicorn worker"]:::api
    db[("PostgreSQL<br/>schema psl")]:::data
    avatars[("psl_avatars<br/>Docker volume")]:::data
    scryfall["Scryfall<br/>card data"]:::ext
    email["Resend<br/>email"]:::ext

    browser -- "cookie session, /api/v1" --> api
    api --> db
    api --> avatars
    api -- "set/card sync" --> scryfall
    api -- "invites, verification, resets" --> email

    classDef web fill:#0969da,stroke:#0550ae,color:#ffffff
    classDef api fill:#1a7f37,stroke:#116329,color:#ffffff
    classDef data fill:#8250df,stroke:#6639ba,color:#ffffff
    classDef ext fill:#57606a,stroke:#424a53,color:#ffffff
```

### Core application areas

- Auth/session/RBAC: cookie-backed sessions, invite-token signup, password reset/change, password-change session revocation, backend-authoritative role and permission checks, and protected Admin superuser permission behavior.
- Profile/home/vault: current-user profile, avatars, titles, vault entries, decks, current-season summaries, and invite notifications.
- Seasons: invite-only season lifecycle, selected-set browsing, schedules, match results, standings, playoffs, season vaults, and season decks.
- Commissioner portal: current-season operational dashboard, create season, upcoming seasons management, schedule tools, standings, and card-pool status cues; routes accept season-management permissions or the Admin role.
- Admin portal: live member summaries, role assignment/removal with refreshed backend state, effective-permission display, database health summary, Website Logs/audit feed, and Scryfall sync controls.
- Scryfall integration: backend-owned sync of allowed set/card data with safe Admin status/control endpoints.

### Local commands

Quick start, backend from `backend/` and frontend from `frontend/`:

```text
uv sync --group dev
uv run alembic upgrade head
uv run uvicorn app.main:app --reload
```

```text
npm.cmd install
npm.cmd run dev -- --host 127.0.0.1 --port 5173
```

Database-backed commands need `PSL_DATABASE_URL` in a user-managed `backend/.env` or the process environment. **Never commit local credentials, `.env*`, generated artifacts, or database dumps.** The real-PostgreSQL integration suite (`-m integration`) needs a throwaway database: see [Local PostgreSQL integration tests](docs/database/README.md#local-postgresql-integration-tests).

<details>
<summary><strong>More backend commands</strong> (run from <code>backend/</code>)</summary>

```text
uv run pytest -m "not integration"
uv run pytest -m "not integration" --cov=app --cov-branch --cov-report=term-missing
uv run ruff check .
uv run mypy app tests
uv run python scripts/export_openapi.py --check
```

</details>

<details>
<summary><strong>More frontend commands</strong> (run from <code>frontend/</code>)</summary>

```text
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:coverage
npm.cmd run api:check
npm.cmd run build
npm.cmd run e2e
```

</details>

Backend (`pip-audit` through `scripts/check_dependency_audit.py`) and frontend (`npm.cmd run security:audit`) dependency audits, and how to record an exception, are in the [dependency security audit](docs/security/dependency-audit.md).

To play a whole season in an afternoon against a throwaway database, see [Testing a season in the sandbox](docs/software/season-sandbox.md).

### CI and quality gates

Target feature pull requests at `nightly`, the default branch. Promote reviewed batches from `nightly` straight to `main`; each promotion requires owner approval. Start `hotfix/**` branches from `main` and merge approved fixes from `main` back into `nightly`.

`ci.yml` validates pushes to those two permanent branches, `feature/**` and `hotfix/**`, plus manual runs. No push or pull request builds, starts or publishes an image.

<details>
<summary><strong>What CI checks</strong></summary>

- Always: backend and frontend tests, lint, type checks, dependency audits, API contract checks and the frontend build.
- Full validation adds PostgreSQL integration, Playwright E2E and k6 smoke. Only narrowly scoped feature pushes can skip selected checks.
- `ci.yml` calls the shared suite in `ci-validation.yml`, so its checks show as `validation / backend`, `validation / frontend` and so on.

Pull requests never publish. For a same-repository `feature/**` pull request into `nightly`, verify the push run for the exact head commit. All other pull requests get [full read-only validation](docs/software/README.md#ci-reproducibility-and-maintenance).

</details>

## Image channels and deployment

```mermaid
flowchart LR
    n["image.yml --ref nightly"]:::branch --> nightly["ghcr.io/dahokeypokey/psl:nightly<br/>integration"]:::image
    m["image.yml --ref main"]:::branch --> latest["ghcr.io/dahokeypokey/psl:latest<br/>stable release"]:::image
    nightly -.->|pin the digest| deploy["Deploy the pinned<br/>PSL_IMAGE=...@sha256:digest"]:::deploy
    latest -.->|pin the digest| deploy

    classDef branch fill:#57606a,stroke:#424a53,color:#ffffff
    classDef ci fill:#0969da,stroke:#0550ae,color:#ffffff
    classDef image fill:#8250df,stroke:#6639ba,color:#ffffff
    classDef deploy fill:#1a7f37,stroke:#116329,color:#ffffff
```

- Only the manual image run (`image.yml`) builds and publishes an image, from `nightly` or `main` in the canonical repository. Start it on request with `gh workflow run image.yml --ref nightly` (or `main`); it refuses any other branch. Pushes never publish.
- The run checks that commit with the full validation suite, builds the image once, checks that image (the Compose sequence with `migrate` and a ready `/readyz`, migrations inside the image, a PostgreSQL outage, the avatar volume and the production CSP), then pushes that same image. **Publishing does not deploy.** See the [controlled rollout checklist](docs/software/README.md#controlled-rollout).
- Tags move: `nightly` and `latest` are moving selectors, not rollback identifiers. Pin `PSL_IMAGE=ghcr.io/dahokeypokey/psl@sha256:<image-digest>` to the immutable digest in the publication summary for both migration and web startup.
- Before rollback, confirm schema compatibility and [protect the known-good digest](docs/software/README.md#ghcr-history-retention-and-cleanup) in `.github/ghcr-protection.json` on `main`.

### Deployment sequence

The web image starts Uvicorn only. `migrate` and `bootstrap-admin` are explicit one-shot services under Compose's `ops` profile, and ordinary `docker compose up` does not run them:

1. Pull the pinned image (`docker compose --profile ops pull`), with the target environment's own settings loaded.
2. Check the migration target with the [non-secret target check](docs/database/README.md#beta-compose) and stop unless it shows the intended database. Development and acceptance environments must never use the production database.
3. Stop the running web service (`docker compose stop PSL`), so no image serves while the schema changes.
4. Run `migrate` and confirm it succeeded. **If it fails, do not start the web service.**
5. Run `bootstrap-admin` only when an initial Admin is needed. It skips user changes when an active Admin already exists.
6. Start the web service (`docker compose up -d PSL`).
7. Check that `/readyz` says ready. It answers 503 `not_ready` while the database is at any revision other than the image's migration head.

Exact commands and recovery steps: [Deployment sequence and recovery](docs/database/README.md#deployment-sequence-and-recovery) and [Migration failure recovery](docs/database/README.md#migration-failure-recovery). PSL's Unraid server (container `PSL_App`, no Compose) follows the same order: [Unraid](docs/database/README.md#unraid).

### Container runtime

The included Compose file is an app-only beta runtime. PostgreSQL, the HTTPS reverse proxy, email authorization, backups, and secrets management are external.

**Remote access needs a same-host HTTPS reverse proxy. Set `FORWARDED_ALLOW_IPS` to that proxy's exact Docker-visible address or network; never use `*` while the API is directly reachable.** Behind Cloudflare, the proxy must also pass the player's address on: see the Cloudflare item below.

<details>
<summary><strong>Image, proxy, throttling and sync details</strong></summary>

- `Dockerfile` builds the React frontend and the FastAPI backend into one image that runs one Uvicorn worker on container port `8000` as non-root UID/GID `10001:10001`.
- `compose.yaml` defines service/container `PSL` from `PSL_IMAGE` (default `ghcr.io/dahokeypokey/psl:latest`) on loopback-only host port `127.0.0.1:8000`, with restart policy `unless-stopped`, all capabilities dropped, and `no-new-privileges`.
- `/healthz` is liveness only. `/readyz` checks that PostgreSQL answers and is at the image's migration head, and is what the image healthcheck probes.
- The app sends HSTS outside local environments; it only takes effect when the proxy serves HTTPS and keeps the header.
- Behind Cloudflare, the proxy sees Cloudflare's address, not the player's. The proxy must take the client address from `CF-Connecting-IP`, trusting that header only from Cloudflare's published IP ranges, and pass it on as `X-Forwarded-For`; otherwise every player at one Cloudflare location shares one sign-in rate limit and one audit `ip_hash`. The app does not read `CF-Connecting-IP` itself. Nginx Proxy Manager snippet and the checks to run afterwards: [Client address behind Cloudflare](docs/software/README.md#client-address-behind-cloudflare).
- Auth throttling uses PostgreSQL-backed counters. Every web worker must share the same database and stable `PSL_AUTH_RATE_LIMIT_KEY`; missing limiter configuration fails closed.
- Audit IP/user-agent correlation uses a separate stable `PSL_AUDIT_CORRELATION_KEY` shared by every worker across restarts.
- Set `PSL_SCRYFALL_SYNC_MODE=worker` to sync at startup and every 6 hours; the default `manual` syncs only from the Admin portal's Run sync button.

</details>

<details>
<summary><strong>Compose environment values</strong> (fill these before running the container)</summary>

```text
PSL_FRONTEND_BASE_URL=
FORWARDED_ALLOW_IPS=
PSL_DATABASE_URL=
PSL_AUTH_RATE_LIMIT_KEY=
PSL_AUDIT_CORRELATION_KEY=
PSL_EMAIL_PROVIDER=resend
PSL_EMAIL_FROM=
PSL_EMAIL_REPLY_TO=
PSL_RESEND_API_KEY=
PSL_BOOTSTRAP_ADMIN_EMAIL=
PSL_BOOTSTRAP_ADMIN_USERNAME=
PSL_BOOTSTRAP_ADMIN_PASSWORD=
PSL_BOOTSTRAP_ADMIN_DISPLAY_NAME=
```

</details>

The `PSL_BOOTSTRAP_ADMIN_*` values are needed only for `bootstrap-admin`; keep them out of the web service otherwise. Which values are required, and how to check them without printing secrets: [Container runtime](docs/software/README.md#container-runtime). **Do not commit real database URLs, Resend keys, bootstrap passwords, `.env*`, or production secrets, and rotate any credential that was ever stored in a tracked file or shared log.**

### Where data lives

| Data | Location | Notes |
| --- | --- | --- |
| All application data | External PostgreSQL, schema `psl` by default | |
| Avatar uploads | Named Docker volume `psl_avatars`, mounted at `/app/data/avatars` | Survives container recreation; `docker compose down --volumes` deletes it. Backup and restore: [Avatar volume backup and restore](docs/database/README.md#avatar-volume-backup-and-restore). |

## Documentation

| Guide | What's in it |
| --- | --- |
| [Backend developer guide](backend/README.md) | Configuration contract, local startup, API and security behavior to preserve. |
| [Frontend developer guide](frontend/README.md) | Commands, routes, API contract, and feature notes. |
| [Software documentation](docs/software/README.md) | Architecture, CI, GHCR channels and cleanup, container runtime, auth and permissions. |
| [Testing a season in the sandbox](docs/software/season-sandbox.md) | Turn on the test-only season sandbox and play a whole season in the real UI. |
| [Database documentation](docs/database/README.md) | Schema, deployment sequence, migration recovery, avatar backup and restore. |
| [Dependency security audit](docs/security/dependency-audit.md) | Audit policy, commands, and the exception process. |
| [Project history](docs/history/README.md) | Where completed implementation history lives. |

## Credits

PSL's Vault and Deck Builder design takes its inspiration from [Rhystic Tracker](https://github.com/Balthazzahr/Rhystic-Tracker) by Balthazzahr, an MIT-licensed match tracker and deck analysis tool for MTG Arena, and parts of that interface are adapted from its source. Thank you. The full notice and license text are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

PSL is **not open source**. The repository is public so the code can be read, but all rights are reserved: you may not use, copy, modify, deploy or distribute it without written permission. See [LICENSE](LICENSE). Third-party code and fonts keep their own licenses, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
