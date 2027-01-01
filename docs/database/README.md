# PSL Database Documentation

## Overview

PSL uses PostgreSQL with SQLAlchemy async ORM models and Alembic migrations. The active local development schema is `psl`, not `public`.

The database stores authentication/session/RBAC data, Scryfall card data, profile/vault/deck data, season lifecycle data, schedules, results, playoffs, notifications, audit logs, and local seed data.

## Schema and search path

Runtime and Alembic use the configured database schema setting:

- Setting: `PSL_DATABASE_SCHEMA`
- Default: `psl`
- Runtime DB sessions set PostgreSQL `search_path` to the configured schema.
- Pooled runtime connections reset `search_path` on checkout.
- Alembic creates/selects the configured schema before running migrations.

Local credentials and database URLs are managed in ignored `backend/.env` or process environment variables. Do not document or commit real credential values.

## Configuration

Relevant backend settings use the `PSL_` prefix:

- `PSL_DATABASE_URL` - PostgreSQL connection URL for runtime DB sessions and Alembic.
- `PSL_DATABASE_SCHEMA` - PostgreSQL schema name, defaulting to `psl`.
- `PSL_ENVIRONMENT` - environment mode; local/development/test may load `backend/.env` automatically.
- `PSL_SQL_ECHO` - optional SQLAlchemy SQL echo.
- `PSL_AUTH_RATE_LIMIT_MAX_ATTEMPTS` - maximum attempts per endpoint/client key; defaults to `10`.
- `PSL_AUTH_RATE_LIMIT_WINDOW_SECONDS` - fixed-window duration; defaults to `60` seconds.
- `PSL_AUTH_RATE_LIMIT_KEY` - stable secret-manager value for HMAC client-key generation. Use identical value for every app worker; required in production-like environments, where the web app refuses to start without it.

`backend/.env` is local-only and must not be read, printed, committed, or used as documentation content.

## Container database/runtime notes

`compose.yaml` does not start PostgreSQL. It defines the web service plus profiled one-shot operations; all services receive `PSL_DATABASE_URL` through explicit Compose `environment:` lists, and that URL must point at a user-managed PostgreSQL database. The default database schema remains `psl` unless `PSL_DATABASE_SCHEMA` is set outside the Compose template.

The Docker image sets production-mode defaults and does not copy `.env*` files. `compose.yaml` exposes database migration and Admin bootstrap as separate `ops` profile services; the web service runs only Uvicorn. Do not bake credentials, dumps, or seed data into the image. The Admin bootstrap command is not a migration runner: run migration first, then bootstrap only when an initial Admin is needed.

Authentication rate-limit counters live in PostgreSQL table `auth_rate_limit_counters`, created by migration `20260808_0028`. Every web worker must use the same PostgreSQL database and stable `PSL_AUTH_RATE_LIMIT_KEY`; do not use per-container values. PostgreSQL provides durable counters across app-worker restarts. Missing or unavailable limiter configuration/backend fails closed with a safe `503` response on throttled auth endpoints. The same table holds the per-user import scopes `import.preview` and `import.commit` (#115) and the export scope `export` (#274), keyed by an HMAC of the user ID. The limiter intentionally uses fixed windows; requests immediately before and after expiry can receive separate budgets. Use rolling-window storage if stricter boundary semantics become necessary.

`bootstrap-admin-from-env` syncs the RBAC catalog and checks for an active Admin role assignment. If an active Admin already exists, it skips user creation/update. If no active Admin exists, it creates or updates the configured env Admin and grants the Admin role.

## Deployment sequence and recovery

Stop the running web container, run the migration from the new image, then start the web container on the new image and check that `/readyz` says ready. So no image serves on a schema it wasn't built for: `/readyz` answers 503 `{"status": "not_ready"}` while the database is at any revision other than the image's migration head (behind, ahead, or never migrated), and turns ready by itself once `alembic upgrade head` finishes. A failed migration command must stop rollout; chain commands with `&&` and do not start the web service after a non-zero migration exit. On Unraid, follow [Unraid](#unraid).

### Local

From `backend/`:

```text
uv run alembic upgrade head
uv run python -m app.cli.admin bootstrap-admin-from-env  # initial Admin only
uv run uvicorn app.main:app --reload
```

Bootstrap is idempotent. Omit it after an active Admin exists. Keep database credentials in `backend/.env` or the process environment.

### Local PostgreSQL integration tests

Use a throwaway database and isolated schema. Set `PSL_ENVIRONMENT=test`; do not use production credentials or data. Run from `backend/`:

```powershell
$env:PSL_ENVIRONMENT='test'
$env:PSL_DATABASE_URL='postgresql+asyncpg://psl_test:psl_test_password@localhost:5432/psl_integration'
$env:PSL_DATABASE_SCHEMA='psl_integration'
uv run alembic upgrade head
$env:PYTHONPATH='.'; uv run pytest tests/integration -m integration
```

The integration suite uses SQLAlchemy's async engine with `asyncpg`, validates the configured `search_path`, checks the current Alembic head, exercises PostgreSQL constraints and row locks, and drops its isolated schema during teardown. CI runs the same suite against PostgreSQL 16 after migrating a fresh service database.

### Beta Compose

Pull or build one image, then run the profiled one-shot services before web startup. Keep the migration container so failed output remains available.

Before you start, load the target environment's own settings. `PSL_IMAGE` selects only the image: `compose.yaml` passes the same `PSL_DATABASE_URL` to the web, `migrate` and `bootstrap-admin` services, so the loaded settings, not the image tag, decide which database gets migrated. Outside the approved [production rollout](#production), `PSL_DATABASE_URL` must point to that environment's own isolated non-production database. Never keep production settings loaded for a development or acceptance rollout.

1. Pull the image:

   ```text
   docker compose --profile ops pull
   ```

2. Check the migration target without printing credentials. This prints only the host, port, database name and schema that the `migrate` service would use:

   ```text
   docker compose --profile ops run --rm migrate python -c "import os, urllib.parse; url = urllib.parse.urlsplit(os.environ['PSL_DATABASE_URL']); print(url.hostname, url.port, url.path.lstrip('/'), os.environ['PSL_DATABASE_SCHEMA'])"
   ```

   Stop unless all four match the intended database. Outside the approved production rollout, that is the environment's own isolated non-production database. A non-production database can share a host with production, so compare the port and database name too.

3. Stop the running web service, so no image serves while the schema changes (there is nothing to stop on a first deploy):

   ```text
   docker compose stop PSL
   ```

4. Run one migration chain. Each starts the web service only after the migration (and optional bootstrap) succeeds:

   ```text
   # Existing Admin:
   docker compose --profile ops run --name psl-migrate migrate \
     && docker rm psl-migrate \
     && docker compose up -d PSL

   # Initial Admin: run this chain instead:
   docker compose --profile ops run --name psl-migrate migrate \
     && docker compose --profile ops run --rm bootstrap-admin \
     && docker rm psl-migrate \
     && docker compose up -d PSL
   ```

5. Check that `/readyz` says ready. This prints `{"status":"ready"}`; a refused connection right after the start means the app is still starting, so retry:

   ```text
   docker compose exec PSL python -c "from urllib.request import urlopen; print(urlopen('http://127.0.0.1:8000/readyz', timeout=2).read().decode())"
   ```

   On `HTTP Error 503`, read the web service's log (`docker compose logs PSL`), earlier lines included: the warning `Database migration revision '…' is not this code's head '…'` is logged once per revision, not on every poll. That warning names both revisions: the database is behind or ahead of this image. A 503 without it can mean PostgreSQL isn't answering, the database has never been migrated (no `alembic_version` table), or the revision can't be read for another reason, such as a missing permission. Once step 2 has confirmed the target, check the revision with `docker compose --profile ops run --rm migrate uv run --no-sync alembic current`.

`docker rm psl-migrate` runs only after migration (and optional bootstrap) succeeds. A failed migration leaves `psl-migrate` available for `docker logs psl-migrate`; remove it after capturing output and before retrying. `migrate` and `bootstrap-admin` are not started by default `docker compose up`.

### Production

Publishing an image never runs a production migration or replaces the web service. Use the approved `main` (`:latest`) publication for a stable production rollout. `beta` (`:beta`) is the release candidate for acceptance testing and `nightly` (`:nightly`) is for integration. Development and acceptance environments must never use the production database; reserve the production connection for the approved production rollout.

All three tags move. Copy the immutable digest from the selected CI publication summary and pin `PSL_IMAGE` before pulling:

```text
export PSL_IMAGE=ghcr.io/dahokeypokey/psl@sha256:<image-digest>
```

With the production settings loaded, follow the [Beta Compose](#beta-compose) steps, so the migration comes from the same image as the web service. In Beta Compose step 2, the four values must be the production database you intend to migrate. On PSL's Unraid server, follow [Unraid](#unraid) instead; it has its own target check. Keep bootstrap credentials in the deployment secret store. Do not pass them to the web service when bootstrap is not needed.

Protect the running digest in `deployed_digests` before its tag moves, and the known-good rollback digest in `protected_digests`. Cleanup reads `.github/ghcr-protection.json` from `main`, not the default branch. See [GHCR publication channels](../software/README.md#ghcr-publication-channels) and [GHCR history retention and cleanup](../software/README.md#ghcr-history-retention-and-cleanup).

### Unraid

PSL's Unraid server runs the app as the single container `PSL_App`, with no Compose file. Run every step in one Unraid terminal (bash) session. Start by naming the new image's immutable digest, from the CI publication summary, and a helper for the one-off containers below:

```bash
PSL_NEW_IMAGE=ghcr.io/dahokeypokey/psl@sha256:<image-digest>
psl_one_off() {
  docker run \
    --network "$(docker inspect --format '{{.HostConfig.NetworkMode}}' PSL_App)" \
    --env-file <(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' PSL_App | grep -E '^PSL_(DATABASE_URL|DATABASE_SCHEMA|AUDIT_CORRELATION_KEY)=') \
    "$@"
}
```

`psl_one_off` runs a container on `PSL_App`'s own network with only the settings the `migrate` service needs (`PSL_DATABASE_URL`, `PSL_DATABASE_SCHEMA`, `PSL_AUDIT_CORRELATION_KEY`), taken straight from `PSL_App` without printing them. `docker inspect` reads them from a stopped container too.

1. Pull the new image:

   ```bash
   docker pull "$PSL_NEW_IMAGE"
   ```

2. Check the migration target. This runs plain Python, not Alembic, and prints only the host, port, database name and schema the migration would use:

   ```bash
   psl_one_off --rm "$PSL_NEW_IMAGE" python -c "import os, urllib.parse; url = urllib.parse.urlsplit(os.environ['PSL_DATABASE_URL']); print(url.hostname, url.port, url.path.lstrip('/'), os.environ.get('PSL_DATABASE_SCHEMA', 'psl'))"
   ```

   Stop here unless all four values are the production database: run nothing else, Alembic included, because every Alembic command that connects (even `alembic current`) first runs `CREATE SCHEMA IF NOT EXISTS` on its target. A non-production database can share a host with production, so compare the port and database name too.

3. Only once step 2 confirmed the target, record the database's current revision, then stop the app, so no image serves while the schema changes:

   ```bash
   psl_one_off --rm "$PSL_NEW_IMAGE" uv run --no-sync alembic current
   ```

   Write down the revision it prints: [Unraid migration failure](#unraid-migration-failure) compares with it. If it can't read the revision, stop here and leave `PSL_App` running. Otherwise:

   ```bash
   docker stop PSL_App
   ```

4. Run the migration from the new image as a named one-off container. It is removed only when the migration succeeds:

   ```bash
   psl_one_off --name psl-migrate "$PSL_NEW_IMAGE" uv run --no-sync alembic upgrade head \
     && docker rm psl-migrate
   ```

   If it fails, stop here and follow [Unraid migration failure](#unraid-migration-failure). `PSL_App` stays stopped and still has its old image.

5. Start `PSL_App` on exactly the image that migrated the database: in the Unraid Docker tab, **Edit** `PSL_App`, set **Repository** to `ghcr.io/dahokeypokey/psl@sha256:<image-digest>` (the digest from step 1), and **Apply**. Unraid recreates the container from that image and starts it. Don't use **Force update** unless the template already names that exact digest: it keeps whatever image the template names, and a moving tag can resolve to another image. Don't use `docker start PSL_App` either: that starts the old image again.

6. Check that `PSL_App` runs the migrated image and, only then, that `/readyz` says ready. This compares image IDs only; a failed `docker inspect` also takes the "repeat step 5" branch. The readiness check prints `{"status":"ready"}`; a refused connection right after the start means the app is still starting, so retry:

   ```bash
   if app_image="$(docker inspect --format '{{.Image}}' PSL_App)" \
     && new_image="$(docker image inspect --format '{{.Id}}' "$PSL_NEW_IMAGE")" \
     && [ "$app_image" = "$new_image" ]; then
     echo 'PSL_App runs the migrated image'
     docker exec PSL_App python -c "from urllib.request import urlopen; print(urlopen('http://127.0.0.1:8000/readyz', timeout=2).read().decode())"
   else
     echo 'PSL_App runs another image: repeat step 5 with the exact digest'
   fi
   ```

   On `HTTP Error 503`, read `docker logs PSL_App`, earlier lines included: the warning `Database migration revision '…' is not this code's head '…'` is logged once per revision, not on every poll. That warning names both revisions: the database is behind or ahead of this image. A 503 without it can mean PostgreSQL isn't answering, the database has never been migrated (no `alembic_version` table), or the revision can't be read for another reason, such as a missing permission. Check the revision with step 3's `alembic current`. Unraid's health status shows the same check, every 30 seconds.

**Quick path.** Run the target check in step 2 first. Then point `PSL_App` at the new digest (step 5) and run the migration inside it at once:

```bash
docker exec PSL_App uv run --no-sync alembic upgrade head
```

Until it finishes, the new image serves on the old schema: pages that read new tables or columns fail, and `/readyz` answers 503 `not_ready`, so Unraid shows `PSL_App` unhealthy (Docker doesn't restart it for that). It turns ready by itself once the migration finishes; then run the checks in step 6.

#### Unraid migration failure

1. Keep `PSL_App` stopped. Capture the failed output while the named container remains:

   ```bash
   docker logs psl-migrate
   ```

2. Check the revision, in the same one-off form as step 3 (the target was confirmed in step 2):

   ```bash
   psl_one_off --rm "$PSL_NEW_IMAGE" uv run --no-sync alembic current
   ```

3. If it shows the revision you recorded in step 3, the failed migration rolled back. Remove the failed container (`docker rm psl-migrate`). Then either start the old image again with `docker start PSL_App` (the container still has its old image), or fix the image and rerun from step 4.
4. If it shows anything else, or fails, keep `PSL_App` stopped: no image may serve until the revision and schema are known. Follow [Migration failure recovery](#migration-failure-recovery) from step 3 (a verified backup before repair, then forward repair or a backup restore with explicit operator approval), and remove `psl-migrate` once its output is captured.

### Migration failure recovery

1. Do not run `docker compose up -d PSL` after migration failure. Existing web revision stays untouched when migration runs before rollout: the stopped web container keeps its old image. Start it again (`docker compose start PSL`) only once `alembic current` shows the revision it had before, that is, the failed migration rolled back. On Unraid, follow [Unraid migration failure](#unraid-migration-failure).
2. Capture failed migration output while the named container remains (`docker logs psl-migrate`) and inspect database state (`uv run alembic current` and `uv run alembic history`).
3. Take or verify a database backup before repair. Remove the failed container with `docker rm -f psl-migrate`, fix migration or image, then rerun the one-shot migration service.
4. Do not blindly run `alembic downgrade` or restore production data. Use a migration-specific recovery plan and explicit operator approval; restore a verified backup when forward repair is unsafe.
5. After migration succeeds, start the pinned web image. Roll back by setting `PSL_IMAGE` to a known-good `ghcr.io/dahokeypokey/psl@sha256:<image-digest>` and rerunning this sequence only after confirming older code supports the current migrated schema.

### Migration 0029 cutover

Migration `20261125_0029` drops the midseason import schema: tables `season_imports` and `season_import_players`, and column `seasons.is_hidden_import`. Run it as a planned cutover in each environment (the remote dev database and the deployed app):

1. Stop the running app so no traffic or writers reach the database. The upgrade locks `seasons`, `season_imports`, and `season_import_players`, so it waits for any open transaction on them.
2. Take a restorable database backup. Taken after the stop, it covers every write up to the cutover.
3. Run `alembic upgrade head` from the new image as a one-off (the `migrate` service in [Beta Compose](#beta-compose)), before any web process starts.
4. Confirm before traffic: the maintainer checks that the migration process has finished, then checks the revision (`alembic current`) and the schema. No image takes traffic before this check.
   - Still `20260808_0028`, with `season_imports`, `season_import_players`, and `seasons.is_hidden_import` all present: the upgrade refused or rolled back, so start the old image again. The upgrade refuses before dropping anything while an unfinished import or a hidden season remains, and any other failure rolls back the whole migration transaction.
   - `20261125_0029`, with both tables and the column gone: `0029` committed, so start the new image. Restoring the backup instead needs the maintainer's explicit approval and loses every write made after the backup, for example once the new image has served traffic.
   - Outcome unknown, or the migration is still running or hung: keep traffic stopped and inspect. Do not start any image until the revision and schema are known.

After `0029`, rolling back only the image is unsafe: older code expects `seasons.is_hidden_import`. The general rules in [Migration failure recovery](#migration-failure-recovery) still apply, including explicit approval before any downgrade or restore. `alembic downgrade` to `20260808_0028` recreates both tables empty and the `is_hidden_import` column with its `false` default; it does not restore dropped rows or flag values. That applies only to a database already below `20261129_0032`. `20261129_0032` refuses to downgrade because it can't tell the Vault copies it moved from the players' own, so from head any downgrade below it is refused; restore a database backup taken before `20261129_0032` instead.


### Avatar volume backup and restore

Avatar image files are not stored in PostgreSQL. Compose stores them in named Docker volume `psl_avatars`, mounted at `/app/data/avatars`. The volume survives container recreation; `docker compose down --volumes` deletes it and must not be used for ordinary rollouts.

Inspect volume metadata without reading avatar contents:

```text
docker volume inspect psl_avatars
```

From a POSIX shell, back up the volume to `backups/psl-avatars.tar.gz`:

```text
mkdir -p backups
docker run --rm \
  --mount source=psl_avatars,target=/source,readonly \
  --mount type=bind,src="$PWD/backups",target=/backup \
  busybox:1.36 \
  tar czf /backup/psl-avatars.tar.gz -C /source .
```

Restore after stopping the web service. Restore writes files as the runtime UID/GID so uploads remain writable:

```text
docker compose stop PSL
docker run --rm \
  --mount source=psl_avatars,target=/target \
  --mount type=bind,src="$PWD/backups",target=/backup \
  busybox:1.36 \
  sh -c 'find /target -mindepth 1 -exec rm -rf {} + && tar xzf /backup/psl-avatars.tar.gz -C /target && chown -R 10001:10001 /target'
docker compose up -d PSL
```

#### Migrating an existing avatar bind mount

Before switching a deployment that kept avatars in an old host bind mount to the named volume, stop the web service and copy the existing avatar files into `psl_avatars`:

```bash
export PSL_LEGACY_AVATAR_HOST_PATH=/path/to/old/avatar-directory

docker compose stop PSL
docker run --rm \
  --mount type=bind,src="$PSL_LEGACY_AVATAR_HOST_PATH",target=/source,readonly \
  --mount source=psl_avatars,target=/target \
  busybox:1.36 \
  sh -c 'cp -a /source/. /target/ && chown -R 10001:10001 /target'
docker compose up -d PSL
```

Do not start the new web container before the copy completes. Hosts without POSIX ownership must apply an equivalent ACL/ownership change before rollout.

## Migrations

Alembic configuration:

- `backend/alembic.ini`
- Migration environment: `backend/app/db/migrations/env.py`
- Migration revisions: `backend/app/db/migrations/versions/`

Local deployments and validation target Alembic `head`; use `uv run alembic current` to inspect the database revision and `uv run alembic history` for the full revision list.

## Model/entity groups

Current SQLAlchemy model groups include:

- Audit: `AuditLog`
- Auth/RBAC/session/rate limiting: `User`, `Role`, `ModulePermission`, `RolePermission`, `UserRole`, `UserSession`, `AccountActionToken`, `AuthRateLimitCounter`
- Scryfall/card data: `ScryfallSet`, `CardPrinting`, `ScryfallSyncRun`
- Profile/title data: `Title`, `UserTitle`
- Profile decks: `ProfileDeck`, `ProfileDeckCard`, `ProfileDeckCollectionSet`
- Season decks: `SeasonDeck`, `SeasonDeckCard`
- Profile vault: `ProfileVaultEntry`
- Season card pools: `SeasonCardPoolEntry`, `SeasonCardPoolWeeklyIntakeEntry`, `SeasonWeeklyAddReopening`
- Seasons: `Season`, `SeasonParticipant`, `SeasonInvite`
- Schedules/results: `SeasonSchedule`, `SeasonScheduleParticipant`, `SeasonScheduleRound`, `SeasonMatch`, `SeasonResultSubmission`, `SeasonMatchResult`
- Playoffs: `SeasonPlayoffBracket`, `SeasonPlayoffSeed`, `SeasonPlayoffMatch`
- Notifications/history/snapshots: `Notification`, `SeasonHistoryEvent`, `SeasonWeeklySnapshot`, `SeasonFinalSnapshot`

## Seed and local data commands

Local seed commands are operator-only and write to the database. Run them only against a local database.

Known local seed commands:

```text
uv run python -m app.cli.admin seed-local-users --confirm-local-seed
uv run python -m app.cli.admin seed-local-active-season --confirm-local-seed
```

`seed-local-users` creates/reconciles deterministic local accounts such as `psl_admin`, `psl_commissioner`, and member users. It prompts for a shared local password at runtime; do not put seed passwords in command arguments, `.env*`, docs, logs, migrations, tests, or committed files.

## Scryfall persistence

Scryfall data is stored locally in PostgreSQL. The backend sync path stores set/card metadata and records sync-run status/count/error summaries. Admin-only sync APIs expose safe summaries only.

Scryfall persistence should not expose:

- raw provider payloads
- credentials
- internal error details
- unrelated account data
- invite tokens
- session data

### Migration 0034 set groups

Migration `20261201_0034` adds nullable `scryfall_sets.group_code` and `scryfall_sets.group_name` with no backfill. The card sync fills them from Scryfall's parent sets; until it runs, every set filter lists sets ungrouped. In each environment:

1. Run `alembic upgrade head`.
2. Run the card sync from the Admin portal (**Run sync**). The scheduled sync is not registered (see [Known gaps](../../README.md#known-gaps)), so nothing fills the columns on its own.
3. Open a set filter and check that a known related set family shows as one group, for example `DSK` (Duskmourn: House of Horror) with its Commander set `DSC`.

### Migration 0036 user timezone

Migration `20261202_0036` adds nullable `users.timezone` (`String(64)`) with no backfill. It holds the IANA zone name a player picks on the profile page; `PATCH /profile/me` accepts only names in the server's `zoneinfo.available_timezones()` and audits each change as `profile.timezone_update`. Null, every row after the migration, means times show in the browser's zone and emails show Eastern time. Only the player's own `/auth/me` and `/profile/me` responses carry it. The downgrade drops the column and the saved choices with it. In each environment:

1. Run `alembic upgrade head`.
2. On the profile page, under **Settings**, pick a timezone other than the browser's, save, and check that a season page's match times show that zone's name.

### Migration 0040 result entry

Migration `20261204_0040` moves match results to one entry per match (#498): one player enters the result, the other confirms or disputes it. The upgrade:

- Adds `season_result_submissions.kind` (new enum type `season_result_submission_kind`: `entry`, `confirm` or `dispute`; server default `entry`) and `updated_at` (server default `now()`; existing rows copy `submitted_at`). `updated_at` is the entry's version that Edit, Withdraw, Confirm and Dispute send back.
- Labels existing rows: on a confirmed result, the later of two rows with the same winner and score becomes `confirm`; every other row stays `entry`.
- Makes `winner_user_id`, `player_one_game_wins` and `player_two_game_wins` nullable. The new `season_result_submissions_score_ck` requires them on `entry` and `confirm` rows and requires them empty on `dispute` rows.
- Adds `match_result_entered` to `notification_type` with `ALTER TYPE ... ADD VALUE IF NOT EXISTS`. That step commits on its own, so the value stays even if the rest of the upgrade fails, and a rerun skips it. The upgrade then moves `system` notifications titled "Match result entered", "Match result edited" or "Match result withdrawn" (left by an earlier downgrade) onto it.

The auto-confirm check for unanswered entries starts with the web service, in every process, so there is no extra service to run.

The downgrade loses data, so like any downgrade it needs a verified backup and explicit operator approval ([Migration failure recovery](#migration-failure-recovery)). It deletes every `dispute` row, open or settled, with its deck snapshot rows; a result disputed since the upgrade keeps its status with only its entry row. It then makes the score columns required again, restores the old score check, drops `kind`, `updated_at` and the `season_result_submission_kind` type, and turns `match_result_entered` notifications into `system` ones. PostgreSQL can't drop an enum value, so `match_result_entered` stays in `notification_type`, unused.

Rolling back only the image: whether an older image works depends on what the database holds, not on whether the new image has served traffic. An older image works only while there are no `match_result_entered` notifications and no `dispute` rows. It doesn't read the new columns, and its inserts always carry a score and get `kind` and `updated_at` from the server defaults, but it fails to read `match_result_entered` notifications (the notification list of every player who has one fails to load) and dispute rows, which have no score (that match's result fails to load). A first upgrade leaves neither until the new image takes a result entry or a dispute. A re-upgrade after an earlier use of 0040 and a downgrade turns the kept "Match result entered", "Match result edited" and "Match result withdrawn" `system` notifications back into `match_result_entered` at once, so rolling back only the image is unsafe from the start. Roll forward, or downgrade as above.

Old clients: `POST .../result` replaces `POST .../result-submissions`, which now returns `404 not_found`. A browser tab opened before the deploy gets an error when it submits a result, until it reloads.

### Migration 0041 season deck delete

Migration `20261205_0041` lets a player delete a season deck that match results used (#511, D-144). Before it, both result tables linked to the live deck with no `ON DELETE` rule, so the delete failed with a server error. The upgrade:

- Makes `season_result_submission_deck_cards.season_deck_id` nullable.
- Recreates `season_result_submissions_season_deck_id_fkey` and `season_result_submission_deck_cards_season_deck_id_fkey` with `ON DELETE SET NULL`. Deleting a deck clears both links; each result keeps the deck name it stored (`season_deck_name`) and its snapshot cards.
- Adds nullable `season_result_submissions.recorded_season_deck_id`, with no foreign key, and fills it from `season_deck_id`. The app sets it whenever it sets a result's deck, and a deck delete never clears it, so a deleted deck's results still count as one deck in the profile's deck spotlight: a renamed deck stays one deck, and decks that reused a name stay apart (D-149).

That fill is the only row change on upgrade.

The downgrade loses no history (D-146: result snapshots are the league's history). Like any downgrade it needs a verified backup and explicit operator approval ([Migration failure recovery](#migration-failure-recovery)). While no deck that results used has been deleted, it recreates both links without an `ON DELETE` rule, makes the snapshot link required again and drops `recorded_season_deck_id`, which then only repeats each result's live link. Once a player has deleted a deck that results used, even an empty deck that left no snapshot cards, its results and snapshot cards have no deck to link (a snapshot card row with a null `season_deck_id`, or a result with a `recorded_season_deck_id` and a null `season_deck_id`), so the downgrade refuses and changes nothing; restore a database backup taken before `20261205_0041` instead. A result that names no deck never blocks it: a result's own link was optional before this migration.

Rolling back only the image is not safe after `20261205_0041`: roll the image back only to a version that contains #511, or restore a database backup taken before `20261205_0041`. An older image doesn't set `recorded_season_deck_id` on the results it takes (once such a result's deck is deleted, the deck spotlight can group it only by season and stored name), and when it edits a pending entry whose deck was deleted, it erases the deck that entry stored. For the same reason an older image must not serve while the new schema is live: stop the app, migrate from the new image, then start the new image ([Unraid](#unraid)). On the quick path (update the image first, then run `alembic upgrade head`), until the upgrade runs, the new image on the old schema fails wherever it reads or writes match results (match pages, profiles, deck stats), because it expects `recorded_season_deck_id`; run the upgrade right after the image update.

### Migration 0043 agreed match date

Migration `20261207_0043` lets players agree a match date without a time (#527, D-155). It adds nullable `season_matches.agreed_match_date`, the league's New York date. `agreed_match_time_at` stays, and is set only when a time is agreed, on that date. The upgrade fills `agreed_match_date` from every agreed time already saved, at its New York date; that fill is the only row change.

A Weekly Add week locks when the player's next match starts: at its agreed time, or at 12:00 AM New York on an agreed date without a time (D-154).

The downgrade loses no agreement (D-146). Like any downgrade it needs a verified backup and explicit operator approval ([Migration failure recovery](#migration-failure-recovery)). It locks `season_matches` until it commits, then drops the column only while every agreed date has its time. Once any match has a date agreed without a time, it refuses and changes nothing; restore a database backup taken before `20261207_0043` instead.

Rolling back only the image is not safe after `20261207_0043`: an older image ignores `agreed_match_date`, so a date agreed without a time shows as no agreement and locks no Weekly Add. Roll the image back only to a version that contains #527, or restore a database backup taken before `20261207_0043`.

### Migration 0044 card prices and price currency

Migration `20261208_0044` stores Scryfall's card prices and each player's price currency (#283, D-168). It changes no existing row values and has no backfill.

- `card_printings` gets six nullable `Numeric(10, 2)` columns: `price_usd`, `price_usd_foil`, `price_usd_etched`, `price_eur`, `price_eur_foil` and `price_eur_etched`. The card sync fills them from each card's Scryfall `prices` (`usd`, `usd_foil`, `usd_etched`, `eur`, `eur_foil`, `eur_etched`) and overwrites them on every sync, so a price is only as fresh as the last sync. Null means Scryfall has no price for that finish and currency. A price the sync can't read (not a number, negative, or 100,000,000 or more) is stored as null and doesn't fail the card. Each currency is Scryfall's own price; nothing is converted.
- `users` gets `price_currency` (`String(3)`, not null, server default `usd`), limited to `usd` or `eur` by the check `users_price_currency_ck`. Every existing and new account starts at `usd`. `PATCH /profile/me` accepts `price_currency` as `usd` or `eur` and refuses anything else with the standard `422 validation_error`; a change is audited in `user.profile_update`. Only the player's own `/profile/me` response carries it.

No API response carries a card price itself; from migration 0046, a Collection's detail carries its total value.

In each environment:

1. Run `alembic upgrade head`.
2. Run the card sync from the Admin portal (**Run sync**). Every price is null until a sync writes it. A sync that finds the bulk file the last successful run already read writes nothing, so the prices arrive with the first sync after Scryfall publishes a newer `default_cards` file (about once a day).
3. On the profile page, edit the profile summary, set **Price currency** to `EUR (€)`, save, reload, and check that it is still selected.

That first sync writes every stored printing once, so it takes longer than a usual sync; check its run time and the size of `card_printings` after it.

The downgrade drops the seven columns and the check, and nothing else. The prices come back with the next sync; a saved `eur` choice doesn't, so after a later upgrade every account shows `usd` again.

Rolling back only the image is safe: an older image doesn't read the new columns, and its inserts get `price_currency` from the server default.

### Migration 0045 Vault finishes

Migration `20261208_0045` stores a finish for every profile Vault card (#577, D-170, D-172). `profile_vault_entries` gets `finish` (the `card_finish` enum: `nonfoil`, `foil`, `etched`; not null, server default `nonfoil`), and the unique key `profile_vault_entries_user_card_finish_uq` on (user, printing, finish) replaces the key on (user, printing). It locks `seasons`, `season_card_pool_entries` and `profile_vault_entries` until it commits, so no season end, pool write or Vault save lands mid-split. Existing rows get their finish, and every player's total per printing stays the same (D-146):

- The player's own copies (`personal_quantity`) take the printing's only finish when it comes in exactly one; every other printing, including one with no finish list, gives `nonfoil` (D-173). Copies moved in from seasons that already ended count as the player's own; their old pool finish isn't rebuilt from history.
- Season-held copies (`season_floor_quantity`) are split by finish as the running seasons' Season Pool rows hold them (D-174), adding a row per other finish. A row those pools hold only in its own finish is already right and stays untouched.

Before any change, the upgrade refuses and changes nothing while any player's stored floor for a printing differs from the copies the running seasons' Season Pools hold of it (AID-499): a floor above or below those copies, a floor with no running pool copies, or running pool copies with no Vault row. Every later floor sync is per finish, so a floor no pool finish holds would stay locked for good. The error gives the number of such Vault cards; reconcile their season-held counts with the running seasons' Season Pools, then upgrade again.

The downgrade loses no finish (D-146). Like any downgrade it needs a verified backup and explicit operator approval ([Migration failure recovery](#migration-failure-recovery)). It locks `profile_vault_entries` until it commits. While every row is `nonfoil`, each printing has one row, so it restores the key per printing and drops the column. Once any row is foil or etched (so a printing may have two finish rows), it refuses and changes nothing; restore a database backup taken before `20261208_0045` instead.

Rolling back only the image is not safe after `20261208_0045`: an older image reads one Vault row per printing, so with a printing in two finishes it counts and syncs only one of them. Roll the image back only to a version that contains #577, or restore a database backup taken before `20261208_0045`. Until the upgrade runs, the new image on the old schema fails wherever it reads or writes the Vault, because it expects `finish`; run the upgrade right after the image update.

### Migration 0046 Collections

Migration `20261209_0046` adds Collections (#283, D-168): a profile deck whose cards are the owner's Vault cards from the sets picked when it was made. It changes no existing row and has no backfill.

- `profile_decks` gets `is_collection` (boolean, not null, server default false), so every existing deck stays a deck. `minimum_legal_card_count` turns nullable, and the check `profile_decks_minimum_legal_card_count_ck` now reads: a Collection has no size, and a deck has a size above 0.
- `profile_deck_collection_sets` links a Collection to its sets: `profile_deck_id` (foreign key to `profile_decks`, deleted with the deck) and `set_id` (foreign key to `scryfall_sets`), with both as the primary key. A Collection's sets are fixed when it is made; a copy keeps them.
- A Collection stores no `profile_deck_cards` rows. Every read works out its cards, its `N cards` (every Vault copy in its sets, personal and season-held, every finish), each set's `X out of Y` (different printings owned, out of the set's Scryfall `card_count`) and its value from the owner's Vault, so a Vault change shows at once. The value adds each copy's Scryfall price for its finish in the player's `price_currency`, with no conversion; copies with no price are counted, not valued. Saving cards to a Collection and choosing its cover are refused.

In each environment:

1. Run `alembic upgrade head`.
2. In the Vault, create a deck, pick **Collection** as its size, pick a set you own cards from, and save. Check that the Collection shows those cards, each set's `X out of Y`, and the value; then remove a card from the Vault and check that the Collection follows.

The downgrade deletes no Collection (D-146). Like any downgrade it needs a verified backup and explicit operator approval ([Migration failure recovery](#migration-failure-recovery)). It locks `profile_decks` until it commits. While no Collection exists, it drops the links table and `is_collection`, restores the old check, and makes `minimum_legal_card_count` not null again. Once any Collection exists, it refuses and changes nothing; restore a database backup taken before `20261209_0046` instead.

Rolling back only the image is not safe once any Collection exists: an older image reads a Collection's null size as an error when it lists the player's decks, and treats the Collection as an empty deck it can save cards to. Roll the image back only to a version that contains #283, or restore a database backup taken before `20261209_0046`. Until the upgrade runs, the new image on the old schema fails wherever it reads profile decks, because it expects `is_collection`; run the upgrade right after the image update.

### Migration 0047 reopened Weekly Add weeks

Migration `20261228_0047` adds `season_weekly_add_reopenings` (#871, D-250): one row per season, player and stored week a commissioner opened again, with who did it and when. Closing the week deletes the row; the audit log keeps both events. It also adds the `weekly_add_reopened` notification type. A first upgrade changes no existing row; upgrading again after the downgrade below turns the `system` notifications titled "Weekly Add reopened" or "Weekly Add closed" back into `weekly_add_reopened`.

In each environment:

1. Run `alembic upgrade head`.
2. In Manage season, Card pool corrections, open **Reopen a Weekly Add**, pick a player with a locked week and reopen it. Check that the player can save that week, then close it.

The downgrade deletes no reopened week (D-146). Like any downgrade it needs a verified backup and explicit operator approval ([Migration failure recovery](#migration-failure-recovery)). While any week is reopened, it refuses and changes nothing: close those weeks first, or restore a database backup taken before `20261228_0047`. A week still reopened when its season ends can't be closed any more, so then only the backup is left. Otherwise it drops the table and turns the new notifications into `system` ones; PostgreSQL keeps the enum value.

Rolling back only the image is not safe once a week was reopened: an older image can't read the new notification type, and closes the reopened weeks. Until the upgrade runs, the new image on the old schema fails wherever it reads a Weekly Add; run the upgrade right after the image update.

### Distributed Scryfall sync lock

Scryfall bulk sync uses PostgreSQL session-level advisory lock key `16001016`. Key is fixed in application code and is not derived from request data or runtime hashing. Lock scope is one PostgreSQL database, so every web worker and scheduled job must use the same database to coordinate.

The sync opens a dedicated PostgreSQL connection, calls non-blocking `pg_try_advisory_lock(bigint)`, and keeps that connection until all sync commits finish. A second manual request receives `scryfall_sync_already_running` / HTTP 409. A scheduled overlap is logged as skipped. The lock path never waits indefinitely and provider downloads begin only after acquisition succeeds.

Connection, query, or lock-confirmation failure stops before provider work and returns safe `scryfall_sync_lock_unavailable` / HTTP 503 for manual requests. Unlock runs in `finally`; on unlock failure the dedicated connection is invalidated so a pooled connection cannot retain the session lock. Sync failure summaries remain safe, and cancellation releases the lock while preserving failed-run state when persistence is available.

The scheduler's local `max_instances=1` setting is only an optimization. PostgreSQL advisory locking is the authority across processes, containers, and workers. PostgreSQL releases session-level advisory locks when a dedicated backend connection terminates.

## Audit and security-sensitive data

PSL stores audit events for security and operational flows. Audit behavior is security-sensitive. Failed login events remain visible in Website Logs but do not count toward Admin Database health recent-error/degraded status.

Account-action tokens and session cookies are stored as hashes in PostgreSQL. Password reset and password change revoke active sessions. Auth rate-limit client keys use a separate stable HMAC key and store only the resulting hash. Raw reset/invite/session tokens appear only in the one-time user-facing action URL or cookie value where applicable; raw rate-limit keys and secrets never appear in stored DB rows, audit metadata, docs, logs, or committed files.

Sensitive boundaries include:

- auth/session/token tables
- role and permission assignments
- season lifecycle writes
- card-pool/deck ownership writes
- Scryfall sync status/error recording
- local seed commands
- DB schema and migration changes

Do not weaken backend authorization, tenant/owner checks, validation, audit logging, or safe error shaping.

## Season data notes

Season persistence covers invite-only seasons, schedules, results, standings, playoffs, history events, weekly snapshots, final snapshots, season result deck snapshots, weekly card-pool intake, formula registry data, and match-of-week selection.

`season_additional_sets` stores each season's Additional sets in order, unique per season and set and per season and position. The API takes them as `additional_selected_set_ids`, and `secondary_selected_set_id` must match the first one.

Product gaps without an open issue, including completed seasons and card-pool compliance rules, are listed in the [root README](../../README.md#known-gaps).

## Validation guidance

Database-affecting work should use focused, explicitly approved validation. Possible checks include:

```text
uv run alembic current
uv run alembic check
uv run pytest tests/test_db_session.py
uv run pytest tests/test_local_seed_users.py
```

Seed commands, migrations, network syncs, and destructive lifecycle commands write data. Run them only against the database you intend to change.
