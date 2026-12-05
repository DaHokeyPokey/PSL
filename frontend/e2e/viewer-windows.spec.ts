import { expect, test, type Page, type Route } from "@playwright/test";

import { loginAs, users } from "./helpers";

const activeSeasonName = "PSL Local Active Test Season";

// The seeded season's dates decide which weeks are open, so every page and window gets the asked-for week open
// with cards left, and a save answers as the server does without writing anything.
async function serveOpenWeek(route: Route): Promise<void> {
  const request = route.request();
  const weekNumber =
    request.method() === "PUT"
      ? (request.postDataJSON() as { week_number: number }).week_number
      : Number(new URL(request.url()).searchParams.get("week_number"));
  const allowance = {
    week_number: weekNumber,
    allowance_cards: 15,
    submitted_cards: 0,
    remaining_cards: 15,
    season_card_cap: 225,
    season_submitted_cards: 0,
    season_remaining_cards: 225,
    eligible: true,
    bye_cards: 0,
    open_weeks: [{ week_number: weekNumber, closes_at: "2099-01-01T05:00:00Z", eligible: true, submitted_cards: 0 }]
  };
  await route.fulfill({ json: { submission: { week_number: weekNumber, items: [], allowance }, deck_changes: [] } });
}

// Counts the page's own GET requests to paths matching the pattern; a window's requests are its own page's.
function countLoads(page: Page, pattern: RegExp): () => number {
  let count = 0;
  page.on("request", (request) => {
    if (request.method() === "GET" && pattern.test(new URL(request.url()).pathname)) {
      count += 1;
    }
  });
  return () => count;
}

// Viewers open in their own browser windows (#475). The card window waits on a card endpoint, so it is not here.
test.describe("viewer windows", () => {
  test("member saves a Weekly Add in its own window and the season workspace beside it reloads", async ({
    context,
    page
  }) => {
    await context.route("**/api/v1/seasons/*/card-pool/weekly-submission**", serveOpenWeek);
    await loginAs(page, users.member);
    const seasonHref =
      (await page.getByRole("link", { name: new RegExp(`Continue ${activeSeasonName}`, "i") }).getAttribute("href")) ??
      "";
    expect(seasonHref).toMatch(/^\/seasons\/[0-9a-f-]+$/i);
    const allowanceLoads = countLoads(page, /\/card-pool\/weekly-submission$/);
    const poolLoads = countLoads(page, /\/card-pools\/[^/]+$/);

    await page.goto(`${seasonHref}/season-vault-deck-builder`);
    await page.getByRole("button", { name: "Open left Season Pool" }).click();
    await expect.poll(poolLoads).toBeGreaterThan(0);
    const weeklyAddButton = page.getByRole("button", { name: "Weekly Add" });
    await expect(weeklyAddButton).toHaveAttribute("aria-disabled", "false");
    const windowOpened = page.waitForEvent("popup");
    await weeklyAddButton.click();
    const weeklyAdd = await windowOpened;

    // Its own window on the same session: the PSL header with Open PSL, no navbar, and no pop-up on the page.
    await expect(weeklyAdd).toHaveURL(new RegExp(`/window${seasonHref}/weekly-add\\?week=\\d+$`));
    await expect(weeklyAdd.getByRole("heading", { level: 1, name: /^Weekly Add · / })).toBeVisible();
    await expect(weeklyAdd).toHaveTitle(/^Weekly Add · .+ · PSL$/);
    await expect(weeklyAdd.getByRole("link", { name: "Open PSL" })).toHaveAttribute("href", "/home");
    await expect(weeklyAdd.getByRole("navigation", { name: "main navigation" })).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Weekly Add" })).toHaveCount(0);

    // The save reaches the season workspace, which loads its Weekly Add allowance and Season Pool again.
    const allowanceBefore = allowanceLoads();
    const poolBefore = poolLoads();
    await weeklyAdd.getByRole("button", { name: "Save Weekly Add" }).click();
    await expect(weeklyAdd.getByText(/^Weekly Add saved: /)).toBeVisible();
    await expect.poll(allowanceLoads).toBeGreaterThan(allowanceBefore);
    await expect.poll(poolLoads).toBeGreaterThan(poolBefore);
  });
});
