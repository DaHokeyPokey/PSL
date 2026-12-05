import { expect, test, type Browser, type Page } from "@playwright/test";

import { expectFlexLayout, expectGridLayout, loginAs, users } from "./helpers";

const activeSeasonName = "PSL Local Active Test Season";

type SchedulePlayer = { id: string; username: string; display_name: string | null };
type ScheduleMatch = {
  id: string;
  round_number: number;
  is_bye: boolean;
  player_one: SchedulePlayer | null;
  player_two: SchedulePlayer | null;
  result_summary: { status: string } | null;
};
type PlayedMatch = ScheduleMatch & { player_one: SchedulePlayer; player_two: SchedulePlayer };
type MatchResult = {
  result: {
    status: string;
    submissions: { user_id: string; submitted_deck: { season_deck_name: string } | null }[];
  };
};

// The name the Season page and the match page show for a player.
function shownName(player: SchedulePlayer): string {
  return player.display_name ?? player.username;
}

async function readApi<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(path);
  expect(response.ok(), path).toBe(true);
  return (await response.json()) as T;
}

// The backend's CSRF check wants a write to carry the app's origin, as the browser's own requests do.
async function postApi<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(path, { data, headers: { Origin: new URL(page.url()).origin } });
  expect(response.ok(), `${path} ${response.status()}`).toBe(true);
  return (await response.json()) as T;
}

// Submits the player's result with a new, empty season deck, unless an earlier attempt already did.
async function submitWithDeck(
  browser: Browser,
  baseURL: string | undefined,
  seasonPath: string,
  match: PlayedMatch,
  player: SchedulePlayer
): Promise<void> {
  const context = await browser.newContext({ baseURL });
  try {
    const page = await context.newPage();
    // The login field takes a username too.
    await loginAs(page, { email: player.username, username: player.username });
    const matchPath = `${seasonPath}/matches/${match.id}`;
    // No result yet answers 404.
    const existing = await page.request.get(`${matchPath}/result`);
    const submissions = existing.ok() ? ((await existing.json()) as MatchResult).result.submissions : [];
    if (submissions.some((submission) => submission.user_id === player.id)) {
      return;
    }
    const { deck } = await postApi<{ deck: { id: string } }>(page, `${seasonPath}/decks`, {
      name: `Deck used ${player.username} ${Date.now()}`
    });
    await postApi(page, `${matchPath}/result-submissions`, {
      winner_user_id: match.player_one.id,
      player_one_game_wins: 2,
      player_two_game_wins: 1,
      season_deck_id: deck.id
    });
  } finally {
    await context.close();
  }
}

test.describe("season journeys", () => {
  test("member opens season detail from the authenticated home route", async ({ page }) => {
    await loginAs(page, users.member);
    await expectGridLayout(page, ".psl-home-hero");
    await expectFlexLayout(page, ".psl-home-card-row");

    const seasonLink = page.getByRole("link", {
      name: new RegExp(`Continue ${activeSeasonName}`, "i"),
    });
    await expect(seasonLink).toBeVisible();
    const seasonHref = await seasonLink.getAttribute("href");
    expect(seasonHref).toMatch(/^\/seasons\/[0-9a-f-]+$/i);

    await page.goto(`${seasonHref}/details`);
    await expect(page.locator("main").getByRole("heading", { name: activeSeasonName })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Current season overview" })).toBeVisible();
    await expectGridLayout(page, ".psl-season-overview");
    await expect(page.getByRole("heading", { name: "Schedule" })).toBeVisible();
  });

  test("Commissioner saves and deletes a draft from the portal", async ({ page }) => {
    const draftName = "Issue 11 E2E Draft";
    await loginAs(page, users.commissioner);
    await page.goto("/commissioner/create-season");

    await expect(page.getByLabel("Season name")).toBeVisible();
    await page.getByLabel("Season name").fill(draftName);
    await page.getByRole("button", { name: "Save draft" }).click();

    const savedDrafts = page.getByLabel("Saved drafts");
    await expect(savedDrafts).toContainText(draftName);
    await savedDrafts.selectOption({ label: draftName });
    await page.getByRole("button", { name: "Delete" }).click();

    const deleteDialog = page.getByRole("dialog", { name: `Delete ${draftName}` });
    await deleteDialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("Draft deleted.")).toBeVisible();
    await expect(savedDrafts).not.toContainText(draftName);
  });

  test("member opens another pair's confirmed match from the weekly board and sees both decks", async ({
    baseURL,
    browser,
    page
  }) => {
    await loginAs(page, users.member);
    const seasonHref =
      (await page.getByRole("link", { name: new RegExp(`Continue ${activeSeasonName}`, "i") }).getAttribute("href")) ??
      "";
    expect(seasonHref).toMatch(/^\/seasons\/[0-9a-f-]+$/i);
    const seasonPath = `/api/v1${seasonHref}`;
    const { schedule } = await readApi<{ schedule: { matches: ScheduleMatch[] } }>(page, `${seasonPath}/schedule`);

    // A pair outside the accounts other specs sign in as, so their decks and results stay untouched.
    const otherSpecUsers = new Set(Object.values(users).map((user) => user.username));
    const candidates = schedule.matches.filter(
      (match): match is PlayedMatch =>
        !match.is_bye &&
        [match.player_one, match.player_two].every((player) => player && !otherSpecUsers.has(player.username))
    );
    // A pending match, or the one an earlier attempt (a CI retry) already confirmed with both decks.
    let match: PlayedMatch | undefined;
    for (const candidate of candidates) {
      const status = candidate.result_summary?.status;
      if (status === "confirmed") {
        // The seed confirms some matches with no submissions at all.
        const { result } = await readApi<MatchResult>(page, `${seasonPath}/matches/${candidate.id}/result`);
        if (result.submissions.filter((submission) => submission.submitted_deck).length < 2) continue;
      } else if (status !== "tbd") {
        continue;
      }
      match = candidate;
      break;
    }
    if (!match) throw new Error("No pending match between two players free for this spec.");
    const players = [match.player_one, match.player_two];

    // The same score from both players confirms the result.
    for (const player of players) {
      await submitWithDeck(browser, baseURL, seasonPath, match, player);
    }
    const { result } = await readApi<MatchResult>(page, `${seasonPath}/matches/${match.id}/result`);
    expect(result.status).toBe("confirmed");

    await page.goto(seasonHref);
    const board = page.getByRole("region", { name: "Weekly Matches" });
    await board.getByRole("combobox", { name: "Weekly Matches week" }).selectOption(`round-${match.round_number}`);
    await board
      .getByRole("link", { name: `Match details for ${shownName(match.player_one)} vs ${shownName(match.player_two)}` })
      .click();
    await expect(page).toHaveURL(new RegExp(`/matches/${match.id}$`));

    const deckNames = new Map(
      result.submissions.map((submission) => [submission.user_id, submission.submitted_deck?.season_deck_name ?? ""])
    );
    const deckUsed = page.getByRole("region", { name: "Deck used" });
    for (const player of players) {
      const deckName = deckNames.get(player.id) ?? "";
      expect(deckName, `${player.username}'s deck`).not.toBe("");
      // The deck opens in its own window (#475), signed in with the same session.
      const deckWindowOpened = page.waitForEvent("popup");
      await deckUsed.getByRole("button", { name: deckName, exact: true }).click();
      const deckWindow = await deckWindowOpened;
      const title = `${shownName(player)}'s deck: ${deckName}`;
      await expect(deckWindow.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await expect(deckWindow).toHaveTitle(`${title} · PSL`);
      await deckWindow.close();
    }
  });
});
