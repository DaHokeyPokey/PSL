import { expect, test, type Page } from "@playwright/test";

import { leaveTab, loginAs, returnToTab, users } from "./helpers";
import { knownFailure } from "./knownFailure";

// A page left open while the league moves on shows the news when the player comes back (#942, #943). While the tab is
// away, the server's real answers are patched in the page only, in the fields each issue names (AID-990): nothing is
// written, so no other spec sees it.
const activeSeasonName = "PSL Local Active Test Season";

async function activeSeasonPath(page: Page): Promise<string> {
  const href = await page
    .getByRole("region", { name: activeSeasonName })
    .getByRole("link", { name: "Continue season" })
    .getAttribute("href");
  expect(href, "the season's link on Home").toMatch(/^\/seasons\/[0-9a-f-]+$/i);
  return href ?? "";
}

// Comes back to the tab and waits for a request it sets off, so the return reached the page.
async function returnAndSee(page: Page, sent: (url: URL) => boolean): Promise<void> {
  const request = page.waitForRequest((request) => sent(new URL(request.url())));
  await returnToTab(page);
  await request;
}

// A patch still fetching when a test ends finds its answer gone; that is no failure of the test.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

// The shell asks who is signed in on each return to the tab (#941).
const sessionCheck = (url: URL) => url.pathname === "/api/v1/auth/me";

test("the Season page shows the playoffs once the season moved on while the tab was away (#942)", async ({ page }) => {
  await loginAs(page, users.seasonReader);
  const seasonPath = await activeSeasonPath(page);
  const seasonApi = `/api/v1${seasonPath}`;
  await page.goto(seasonPath);
  // The seeded season is in its regular season; the chip names the week, which moves with the date.
  const stage = page.getByRole("region", { name: activeSeasonName }).locator(".psl-season-stage");
  await expect(stage).toHaveText(/^Regular season/);
  const regularSeason = (await stage.textContent()) ?? "";

  await leaveTab(page);
  await page.route(
    (url) => url.pathname === seasonApi,
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { season: Record<string, unknown> };
      await route.fulfill({ response, json: { ...body, season: { ...body.season, lifecycle_phase: "playoffs" } } });
    }
  );
  // The page's own return refresh (#514) reloads the standings.
  await returnAndSee(page, (url) => url.pathname === `${seasonApi}/standings`);
  await knownFailure(
    "#942",
    /^#942: the Season page shows the playoffs after the return/,
    async () => {
      await expect(stage, "#942: the Season page shows the playoffs after the return").toHaveText("Playoffs");
    },
    // Today the stage stays as it was; a missing, hidden or any other stage fails (toHaveText alone takes a hidden one).
    async () => {
      await expect(stage, "the Season page still shows its stage from before the return").toBeVisible();
      await expect(stage, "the Season page still shows its stage from before the return").toHaveText(regularSeason);
    }
  );

  // Control: a fresh load shows the patched stage, so the answer above is one the page reads.
  await page.reload();
  await expect(stage, "a fresh load shows the playoffs").toHaveText("Playoffs");
});

test("Home shows the new unread notifications after the return (#943)", async ({ page }) => {
  // A player in no season, whose unread count is 0 and stays so.
  await loginAs(page, users.sessionPlayer);
  const profileTile = page.getByRole("navigation", { name: "League destinations" }).getByRole("link", { name: /^Profile/ });
  await expect(profileTile).toBeVisible();
  await expect(profileTile).not.toContainText("unread");

  await leaveTab(page);
  const unread = (index: number) => ({
    id: `issue-952-notice-${index}`,
    season_id: null,
    actor_user_id: null,
    type: "system",
    status: "unread",
    title: `Issue 952 notice ${index}`,
    body: null,
    resource_type: null,
    resource_id: null,
    invite_actionable: null,
    season_name: null,
    actor_name: null,
    match_label: null,
    viewer_in_match: false,
    metadata: {},
    read_at: null,
    archived_at: null,
    created_at: "2026-12-31T12:00:00Z"
  });
  await page.route(
    (url) => url.pathname === "/api/v1/seasons/notifications" && url.searchParams.get("status") === "unread",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { pagination: Record<string, unknown> };
      await route.fulfill({
        response,
        json: { ...body, items: [unread(1), unread(2)], pagination: { ...body.pagination, has_more: false, total_count: 2 } }
      });
    }
  );
  await returnAndSee(page, sessionCheck);
  await knownFailure(
    "#943",
    /^#943: Home's Profile tile shows the new unread count/,
    async () => {
      await expect(profileTile, "#943: Home's Profile tile shows the new unread count after the return").toContainText(
        "2 unread"
      );
    },
    // Today the tile stays as it was, with no unread count; a missing tile or any other count fails.
    async () => {
      await expect(profileTile, "Home's Profile tile still shows").toBeVisible();
      await expect(profileTile, "Home's Profile tile still shows no unread count").not.toContainText("unread");
    }
  );

  // Control: a fresh load shows the patched count, so the answer above is one Home reads.
  await page.reload();
  await expect(profileTile, "a fresh load shows the unread count").toContainText("2 unread");
});

test("the season workspace asks for its Weekly Add again after the return (#943)", async ({ page }) => {
  await loginAs(page, users.seasonReader);
  const seasonPath = await activeSeasonPath(page);
  let weeklyAddRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).pathname === `/api/v1${seasonPath}/card-pool/weekly-submission`) {
      weeklyAddRequests += 1;
    }
  });
  await page.goto(`${seasonPath}/season-vault-deck-builder`);
  await expect(page.getByRole("heading", { name: "Season Pool / Decks", level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const loadedRequests = weeklyAddRequests;
  expect(loadedRequests, "the workspace's own Weekly Add load").toBeGreaterThan(0);
  const weeklyAdd = page.locator(".psl-season-vault-weekly-add");
  await expect(weeklyAdd, "the workspace's Weekly Add").toBeVisible();
  const weeklyAddState = (await weeklyAdd.textContent()) ?? "";

  await leaveTab(page);
  await returnAndSee(page, sessionCheck);
  await knownFailure(
    "#943",
    /^#943: the season workspace asks for its Weekly Add again/,
    async () => {
      await expect
        .poll(() => weeklyAddRequests, { message: "#943: the season workspace asks for its Weekly Add again after the return" })
        .toBeGreaterThan(loadedRequests);
    },
    // Today the workspace keeps the Weekly Add it loaded; a missing, hidden or any other one fails.
    async () => {
      await expect(weeklyAdd, "the workspace still shows its Weekly Add from before the return").toBeVisible();
      await expect(weeklyAdd, "the workspace still shows its Weekly Add from before the return").toHaveText(weeklyAddState);
    }
  );
});

test("the Commissioner dashboard lists a dispute made while the tab was away (#943)", async ({ page }) => {
  // By username: the commissioner's email spends its budget elsewhere (#980).
  await loginAs(page, { email: users.commissioner.username, username: users.commissioner.username });
  const scheduleApi = `/api/v1${await activeSeasonPath(page)}/schedule`;
  type ScheduleBody = { schedule: { matches: { id: string; result_summary: Record<string, unknown> | null }[] } };
  const schedule = await page.request.get(`${scheduleApi}?view=published`);
  expect(schedule.ok(), "the published schedule").toBe(true);
  // A match with no result yet answers a "tbd" summary.
  const disputedId = ((await schedule.json()) as ScheduleBody).schedule.matches.find(
    (match) => match.result_summary?.status === "tbd"
  )?.id;
  expect(disputedId, "a match with no result yet").toBeTruthy();
  await page.goto("/commissioner");
  const disputes = page.getByRole("button", { name: /^Disputes/ });
  // The seeded season has no dispute left open: season.spec.ts settles the one it makes.
  await expect(disputes).toHaveText("Disputes · 0");

  await leaveTab(page);
  // The other player disputes that match's result: the published schedule now carries it.
  await page.route(
    (url) => url.pathname === scheduleApi && url.searchParams.get("view") === "published",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as ScheduleBody;
      await route.fulfill({
        response,
        json: {
          ...body,
          schedule: {
            ...body.schedule,
            matches: body.schedule.matches.map((match) =>
              match.id === disputedId
                ? {
                    ...match,
                    result_summary: { ...match.result_summary, display_text: "Disputed", status: "dispute" }
                  }
                : match
            )
          }
        }
      });
    }
  );
  await returnAndSee(page, sessionCheck);
  await knownFailure(
    "#943",
    /^#943: the Commissioner dashboard lists the dispute/,
    async () => {
      await expect(disputes, "#943: the Commissioner dashboard lists the dispute after the return").toHaveText("Disputes · 1");
    },
    // Today the count stays as it was; a missing button or any other count fails.
    () => expect(disputes, "the Commissioner dashboard still shows no dispute").toHaveText("Disputes · 0")
  );

  // Control: a fresh load shows the patched dispute, so the answer above is one the dashboard reads.
  await page.reload();
  await expect(disputes, "a fresh load lists the dispute").toHaveText("Disputes · 1");
});
