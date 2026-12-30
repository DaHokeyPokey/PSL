# Testing a season in the sandbox

The season sandbox is a set of test-only tools for playing a whole season in the real UI in an afternoon:

- a simulated "today" (the sandbox clock) that can move forward and back;
- a toolbar on every page (not in a viewer's own window) for any signed-in user: the sandbox date, time jumps, Complete this week, and Switch user;
- helpers that act through the real season services, as the real players would.

It exists only when the backend runs with `PSL_SANDBOX_ENABLED=true` and `PSL_ENVIRONMENT` is `local`, `development`, or `test`. With the flag off, the `/api/v1/sandbox` routes are not mounted and stay out of `openapi.json`, and the app runs on real time. Production behavior and the production schema do not change.

Warning: Switch user signs any signed-in tester in as any active, verified account, `psl_admin` included, with no password. Run the sandbox only against a throwaway test database or schema that holds test accounts, never one with real users.

API details: [Season sandbox clock](../../backend/README.md#season-sandbox-clock), [switch user](../../backend/README.md#season-sandbox-switch-user), and [complete this week](../../backend/README.md#season-sandbox-complete-this-week) in the backend guide.

## 1. Turn it on

You need two values: `PSL_SANDBOX_ENABLED=true`, and `PSL_ENVIRONMENT` set to `local`, `development`, or `test`. The frontend has no setting of its own. After sign-in it asks the backend for the sandbox status and shows the toolbar only when the backend answers, so the same build works with the Vite dev server and the Docker beta image.

The app refuses to start with the flag on in any other environment. Settings validation fails with:

```text
Value error, PSL_SANDBOX_ENABLED is allowed only in local environments.
```

Use an empty PostgreSQL database (or schema) for the sandbox. The database role must be able to create a table in that schema: the app creates its one-row `sandbox_clock` table on first use, outside Alembic.

### Local dev servers

Put these values in `backend/.env`, or set them in the process environment, which takes precedence:

```text
PSL_ENVIRONMENT=test
PSL_SANDBOX_ENABLED=true
PSL_DATABASE_URL=postgresql+asyncpg://<user>:<password>@localhost:5432/<test-database>
PSL_DATABASE_SCHEMA=<test-schema>
```

`local` works as well as `test`. From `backend/`, migrate the empty database and start the API:

```powershell
uv run alembic upgrade head
uv run uvicorn app.main:app --reload
```

From `frontend/`, start Vite and open `http://127.0.0.1:5173/login`:

```powershell
npm.cmd run dev -- --host 127.0.0.1 --port 5173
```

### Docker beta image

`compose.yaml` passes `PSL_SANDBOX_ENABLED` through with a `false` default, and defaults `PSL_ENVIRONMENT` to `production`. Set both, along with the values Compose requires, in the shell (or the Compose `.env` file) before you run it. Use `local` email previews: the seeded accounts use `example.test` addresses, and the Compose default `resend` provider fails without an API key when an invite is sent.

```powershell
$env:PSL_IMAGE='ghcr.io/dahokeypokey/psl:beta'
$env:PSL_ENVIRONMENT='test'
$env:PSL_SANDBOX_ENABLED='true'
$env:PSL_EMAIL_PROVIDER='local'
$env:PSL_DATABASE_URL='postgresql+asyncpg://<user>:<password>@<host>:5432/<test-database>'
$env:PSL_DATABASE_SCHEMA='<test-schema>'
$env:PSL_FRONTEND_BASE_URL='http://127.0.0.1:8000'
$env:FORWARDED_ALLOW_IPS='127.0.0.1'
$env:PSL_AUTH_RATE_LIMIT_KEY='<local-only value>'
$env:PSL_AUDIT_CORRELATION_KEY='<a different local-only value>'
```

`<host>` must be reachable from inside the container; `127.0.0.1` there is the container itself. Then pull, migrate, and start, one command at a time. If `migrate` fails, stop and read [Beta Compose](../database/README.md#beta-compose):

```text
docker compose --profile ops pull
docker compose --profile ops run --name psl-migrate migrate
docker rm psl-migrate
docker compose up -d PSL
```

Open `http://127.0.0.1:8000/login`. Run backend commands inside the container with `docker compose exec PSL uv run --no-sync python -m ...`, for example `docker compose exec PSL uv run --no-sync python -m app.cli.sandbox clock`.

## 2. Test data

### Accounts

From `backend/` (or through `docker compose exec PSL uv run --no-sync`):

```powershell
uv run python -m app.cli.admin seed-local-users --confirm-local-seed
```

It runs only in `local`, `development`, or `test`, and only with `--confirm-local-seed`. It then asks once, with hidden input, for one shared password for every seeded account (`Shared local seed password: `). The password must meet the normal password policy. It prints `Local seed users ready.` with the created, updated, and role counts. Details: [Local seed commands](../../backend/README.md#local-seed-commands).

| Username | Roles |
| --- | --- |
| `psl_admin` | Admin, member |
| `psl_commissioner` | Commissioner, member |
| `psl_member_01` to `psl_member_10` | Member |

All are active and email-verified, so they can sign in and appear in Switch user straight away.

### Card data

Seasons and weekly adds need synced card data. Sign in as `psl_admin`, open the Admin portal's **Scryfall sync** section (`/admin/scryfall-sync`), and select **Run sync**. The page checks progress every 5 seconds until the run finishes. A full sync downloads Scryfall's card data, so it takes a while.

## 3. Walk through a season

This walkthrough uses `psl_commissioner` and seven members: eight players, with the commissioner playing too. Eight players make a round robin of seven rounds, one round a week from the season start, so the regular season should be seven weeks long.

Pick the dates before you start. The example uses the default start date for a database with no other season, when today is 2026-11-25:

| Setting | Rule | Example |
| --- | --- | --- |
| Season start date | The form's default: the first Saturday on or after today | 2026-11-28 |
| Week starts on | Saturday (the default); the season must start on this day | |
| Regular season end date | Start + 48 days (seven weeks less a day) | 2027-01-15 |
| Playoff start date | Start + 56 days (a week after the end) | 2027-01-23 |
| Playoff end date | Playoff start + 20 days | 2027-02-12 |

Why these dates:

- A season needs as many weeks as the schedule has rounds: players − 1 for an even count, or the player count for an odd one (each round has a bye). In a week with no round, Complete this week stops with "Generate and publish the regular-season schedule, then complete this week." Rounds after the end date are never played.
- The gap before the playoffs gives the toolbar a **Regular season over** jump. With the form's default playoff start (the day after the regular season ends), the last regular week lands on Playoffs start instead. That still works: you generate and publish the bracket there.
- Every player makes the playoffs, so eight players make three weekly rounds: the quarterfinals on the playoff start date, the semifinals and 5th-place semifinals a week later, and the final and placement matches a week after that. An odd count adds a play-in week first. The finalists may play on any of the final round's seven days, so the backend's own playoff end date is the last of them (the last round's start + 6 days); enter that. An end date before it ends the playoffs while the final can still be played; generating the bracket moves a too-early end date later.

### Create and publish the season

1. In the toolbar, under **Switch user**, pick `psl_commissioner` and select **Switch**.
2. Open the Commissioner portal, then **Create a Season** (`/commissioner/create-season`).
3. Enter a **Season name**, pick a **Primary deck set** from the synced sets, and fill in the dates above. Keep **Participant limit** at 8 and **Include Commissioner as Member** on. If the default **Season start date** is today (today is a Saturday), change it to the following Saturday and work the other dates out from that. A season that starts today is current as soon as it is published, and Upcoming Seasons, where you invite the players, lists only seasons that have not started yet.
4. Select **Save and publish**.
5. Reload the page. The toolbar reads its season list when a page loads, and lists only published seasons that are not archived.

### Invite the players

1. Open **Upcoming Seasons** (`/commissioner/upcoming-seasons`) and open your season.
2. Open **Members**, type `psl_member` in **Search members**, and select **Search members**.
3. Tick `psl_member_01` to `psl_member_07` and select **Send selected invites**.
4. For each of the seven: switch to the member, open **Profile** (`/profile`), select **Notifications**, then **Accept invite**.
5. Switch back to `psl_commissioner`.

Accept every invite before you move the clock: an invite expires seven days after it was sent, measured on the sandbox clock.

### Generate and publish the schedule

Generate the schedule after every invite is accepted. A draft made earlier no longer matches the player list, and the Dashboard then offers **Regenerate schedule** instead of **Publish schedule**.

1. As `psl_commissioner`, on **Upcoming Seasons**, open your season, then open **Schedule**. It shows "No schedule available." and **Generate schedule**.
2. Select **Generate schedule**. The draft appears one week at a time, and **Shuffle schedule** now works if you want other pairings.

The draft stays a draft until you publish it with **Publish schedule** on the Commissioner portal **Dashboard**, which offers it while the season is current, from the season start date. You do that right after the **Season start** jump below. Opening the Dashboard never publishes anything. Publishing closes the roster: pending invites are canceled and new invites can no longer be accepted.

Upcoming Seasons lists a season only before its start date. Once the season is current, generate the schedule from the **Dashboard** instead: its **Schedule** card shows "This season has no schedule yet." and **Generate schedule**, which generates and publishes the schedule in one step.

### Play the regular season

1. In the toolbar, check that **Season** shows your season. Select **Season start** if the toolbar offers it: the page reloads, and the toolbar shows `regular season · week 1`. If the toolbar already shows `regular season · week 1`, the season starts today, so there is no jump to make.
2. Open the Commissioner portal **Dashboard** (`/commissioner`). The **Schedule** card shows "The draft schedule is ready to publish." Select **Publish schedule** and confirm, and the card shows the first week's matches. If the card shows **Generate schedule** instead, select it: it generates and publishes the schedule in one step.
3. Play your own week by hand as `psl_commissioner`. From your season page (the current-season card on Home), open **Season Vault / Decks**, add this week's cards with **Weekly Add** and **Save Weekly Add**, optionally build and save a season deck of at least 40 cards, then open your match, enter the result and select **Submit result**. **Deck played (optional)** can stay on `No deck`. Until your opponent answers, you can **Edit** or **Withdraw** your entry.
4. Close your match. While **Include me** is off, Complete this week leaves every match you play in open, even when your side is already in, and the playoffs cannot be generated while any regular-season match is open. Either switch to your opponent and select **Confirm** (or **Dispute**, which leaves the match for the commissioner), or tick **Include me**: your opponent confirms your entry, and Complete this week also fills the rest of your weekly adds and saves you a "Sandbox Deck". An entry nobody answers confirms itself at the end of its week, by the sandbox clock.
5. Select **Complete this week**. For every other player it adds the week's cards up to their allowance, keeps a "Sandbox Deck" at the season's minimum size, and reports their matches: one player enters a random best-of-three score and the other confirms it. A player with too few cards for the deck plays without one. Then it moves the clock to the next week's start.

   A week's Weekly Add opens when the player's result is first entered and locks when their next match starts: at its agreed time, at 12:00 AM New York on a date agreed without a time, or when its result is first entered (#527). A clock jump locks a week only by passing its next match's agreed date or time, and Complete this week adds each player's cards before it reports their next match. Pre-Week 1 still closes when round 1 ends, unless round 1 is the player's bye or a round with no match for them before their last one: then it locks with their next match, like the week after it.
6. Read the week summary, then select **Reload page**.
7. For weeks 2 to 7, tick **Include me** and repeat steps 5 and 6, or play your own week by hand first.

After week 7 the clock moves to the day after the regular season end date, and the toolbar shows `pre playoffs`.

If a summary says the sandbox clock stayed where it was, some work failed and the summary lists it per player. Select **Complete this week** again: it runs the same week and keeps what was already saved.

### Generate and publish the playoffs

1. As `psl_commissioner`, open the Commissioner portal **Dashboard** (`/commissioner`).
2. In **Closeout & playoff prep**, the checklist should say "Every visible regular-season match is closed." Select **Generate playoff bracket**.
3. Select **Open playoff page**, then **Approve Playoffs & Complete Regular Season**, and confirm in the dialog. This publishes the bracket. If a result changed the standings' order after the bracket was generated, or you saved your own seed order, the dialog says the seeds differ from the current standings: select **Regenerate bracket** to seed from the standings again, or **Publish with these seeds** to keep the bracket's order.

### Play the playoffs

1. Select **Playoffs start** in the toolbar.
2. Tick **Include me** (you are one of the eight seeds), select **Complete this week**, then **Reload page**. This plays the quarterfinals and moves the clock to the semifinals' week.
3. Repeat twice. The second week plays the semifinals and 5th-place semifinals; the third plays the final and the placement matches. The summary says "Playoffs finalized." and the clock moves to the day after the playoff end date, which is **Playoffs over**, so you do not need that jump.

### Archive

1. Open the season details page, `/seasons/<season-id>/details`.
2. Under **Lifecycle**, select **Archive**.

After a reload the toolbar no longer lists the season; with no other season it shows "No seasons to simulate." Select **Reset to real time** to put the clock back.

## 4. Toolbar reference

The toolbar appears at the top of every page while you are signed in and the sandbox is on. A viewer's own window, such as the season rules or Weekly Add, shows no toolbar, but it still uses the sandbox date.

| Control | What it does |
| --- | --- |
| **Sandbox** tag and date | The sandbox's business date (America/New_York). Hover it to see the real time. |
| **Hide sandbox tools** / **Show sandbox tools** | Collapses the toolbar. The browser remembers the choice. |
| **+1 day**, **+1 week** | Move the clock forward, then reload the page. |
| **Sandbox date** and **Go to date** | Move the clock to midday on that date (America/New_York), then reload. |
| **Reset to real time** | Remove the offset, then reload. |
| **Season** | The season the jumps and Complete this week act on: published seasons that are not archived. The browser remembers the choice. Next to it: the season's phase and week, such as `regular season · week 3`. |
| Jump buttons | Shown only for dates after the sandbox date: **Season start**, **Start of week N** (while the next week starts inside the regular season), **Last regular-season day**, **Regular season over** (only when the day after the regular season ends is before the playoff start), **Playoffs start**, **Playoffs over** (the day after the playoff end date). |
| **Include me** | Off by default, and off again after every reload. When on, Complete this week also plays for you. |
| **Complete this week** | Regular season: weekly adds, a "Sandbox Deck" per player, and the week's matches (one player enters the result, the other confirms it), then a jump to the next week. Playoffs: every ready match, then a jump to the next round, or to Playoffs over once the bracket is final. Shows a summary with **Reload page**. |
| **Switch user** and **Switch** | Sign in as another active, email-verified account, without a password, then reload. |

The summary lists, per player, the cards added, the deck size, and the matches reported, plus any errors. "Matches left open" counts the matches it did not report, by reason: `excluded player` (you, while Include me is off), `no Sandbox Deck` (saving a player's deck failed this run; a player with too few cards plays without a deck instead), `disputed`, and `error`.

When there is no week to complete, Complete this week does nothing and shows the next step:

| Message | When |
| --- | --- |
| Jump to Season start. | Before the season starts |
| Generate and publish the regular-season schedule, then complete this week. | Regular season, but no published schedule round for this week |
| Generate and publish the playoff bracket, then jump to Playoffs start. | Between the regular season and the playoffs, or in the playoffs, without a published bracket |
| Jump to Playoffs start. | Between the regular season and the playoffs, with the bracket published |
| Archive the season. | After the playoffs |

## 5. CLI clock commands

The clock CLI uses the same switch and environment check as the API. From `backend/`:

```powershell
uv run python -m app.cli.sandbox clock                      # show
uv run python -m app.cli.sandbox clock --advance-days 7     # negative moves back
uv run python -m app.cli.sandbox clock --date 2027-01-16    # midday America/New_York
uv run python -m app.cli.sandbox clock --reset
```

Each prints the clock:

```text
Sandbox now: 2027-01-16T16:59:59.659673+00:00
Real now: 2026-11-26T00:37:08.659673+00:00
Offset: 4465371 seconds
Business today: 2027-01-16
```

Use only one of `--advance-days`, `--date`, and `--reset` at a time. The clock can move at most 10 years from real time either way. With the sandbox off, the command prints "The sandbox clock needs PSL_SANDBOX_ENABLED in a local, development, or test environment." and exits with status 1.

An open page picks up a clock change made from the CLI only when it loads. Reload it.

## 6. Known limits

- **Database timestamps stay in real time.** Columns filled by the database, such as `created_at`, use the database's own clock. The Admin portal's **Website logs** show real times.
- **Recent errors and warnings in Database health.** The Admin portal's **Database health** section counts audit events from the 24 hours before the sandbox time, against those real timestamps. After a forward jump of more than a day it shows 0 errors and 0 warnings.
- **Invites expire after big jumps.** A season invite expires seven days after it was sent, on the sandbox clock. Accept invites before you jump. A player whose invite expired can be invited again.
- **The login rate limit.** Every sign-in attempt counts, by default 10 per minute from one address, timed by the database's real clock. Signing out and in for each player soon returns "Too many requests. Please try again later." Use **Switch user**. It has its own budget under the same settings.
- **Other work runs on real time.** CLI commands other than the clock, and jobs, do not see the sandbox clock.
- **The browser cookie runs on real time.** A forward jump extends every server-side session by the same amount, but the session cookie's 14-day lifetime counts real time. Extensions stay after a reset.
