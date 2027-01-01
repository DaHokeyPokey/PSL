import { expect, test, type Browser, type Page } from "@playwright/test";

import { expectFlexLayout, expectGridLayout, loginAs, users } from "./helpers";

const activeSeasonName = "PSL Local Active Test Season";

type SchedulePlayer = { id: string; username: string; display_name: string | null };
type ScheduleMatch = {
  id: string;
  round_number: number;
  round_start_date: string | null;
  is_bye: boolean;
  player_one: SchedulePlayer | null;
  player_two: SchedulePlayer | null;
  result_summary: { status: string } | null;
  agreed_match_time_at: string | null;
  agreed_match_date: string | null;
};
type PlayedMatch = ScheduleMatch & { player_one: SchedulePlayer; player_two: SchedulePlayer };
type MatchResult = {
  result: {
    status: string;
    submissions: { user_id: string; kind: string; submitted_deck: { season_deck_name: string } | null }[];
  };
};
// A match with no result yet answers a null result (#740).
type MaybeMatchResult = { result: MatchResult["result"] | null };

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

// Signs the player in, in a browser context of their own, and runs the step there.
async function asPlayer(
  browser: Browser,
  baseURL: string | undefined,
  player: SchedulePlayer,
  step: (page: Page) => Promise<void>
): Promise<void> {
  const context = await browser.newContext({ baseURL });
  try {
    const page = await context.newPage();
    // The login field takes a username too.
    await loginAs(page, { email: player.username, username: player.username });
    await step(page);
  } finally {
    await context.close();
  }
}

async function newSeasonDeck(page: Page, seasonPath: string, player: SchedulePlayer): Promise<string> {
  const { deck } = await postApi<{ deck: { id: string } }>(page, `${seasonPath}/decks`, {
    name: `Deck used ${player.username} ${Date.now()}`
  });
  return deck.id;
}

// New York's date; en-CA writes it as YYYY-MM-DD.
function newYorkToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
}

// The match page's own rule (hasMatchStarted in ScheduleViews.tsx): a match has started once its
// agreed time has passed, or New York has reached a date agreed without a time (D-155); one with
// neither never has. Until then the page offers no Confirm or Dispute.
function hasStarted(match: ScheduleMatch): boolean {
  if (match.agreed_match_time_at !== null) {
    return new Date(match.agreed_match_time_at).getTime() <= Date.now();
  }
  return match.agreed_match_date !== null && match.agreed_match_date <= newYorkToday();
}

// The seed agrees no match times, so player one agrees their week's first day, as players do on the
// match page, unless an earlier attempt already did. The server takes only a day of that week (#813).
async function startMatch(page: Page, seasonPath: string, match: PlayedMatch): Promise<void> {
  if (hasStarted(match)) {
    return;
  }
  const path = `${seasonPath}/schedule/matches/${match.id}/agreed-time`;
  const response = await page.request.put(path, {
    data: { agreed_match_date: match.round_start_date },
    headers: { Origin: new URL(page.url()).origin }
  });
  expect(response.ok(), `${path} ${response.status()}`).toBe(true);
}

// Player one starts the match and enters the result (player one won 2-1), unless an earlier attempt
// already did.
async function enterResult(page: Page, seasonPath: string, match: PlayedMatch, withDeck: boolean): Promise<void> {
  await startMatch(page, seasonPath, match);
  const matchPath = `${seasonPath}/matches/${match.id}`;
  const existing = await readApi<MaybeMatchResult>(page, `${matchPath}/result`);
  const submissions = existing.result?.submissions ?? [];
  if (submissions.some((submission) => submission.kind === "entry")) {
    return;
  }
  await postApi(page, `${matchPath}/result`, {
    winner_user_id: match.player_one.id,
    player_one_game_wins: 2,
    player_two_game_wins: 1,
    season_deck_id: withDeck ? await newSeasonDeck(page, seasonPath, match.player_one) : null
  });
}

// Pairs in a week that has started, so their match can start too. By default they are outside the
// accounts other specs sign in as, so those accounts' decks and results stay untouched.
async function freePairs(page: Page, seasonPath: string, taken = Object.values(users)): Promise<PlayedMatch[]> {
  const { schedule } = await readApi<{ schedule: { matches: ScheduleMatch[] } }>(page, `${seasonPath}/schedule`);
  const takenNames = new Set(taken.map((user) => user.username));
  const today = newYorkToday();
  return schedule.matches.filter(
    (match): match is PlayedMatch =>
      !match.is_bye &&
      match.round_start_date !== null &&
      match.round_start_date <= today &&
      [match.player_one, match.player_two].every((player) => player && !takenNames.has(player.username))
  );
}

async function activeSeasonHref(page: Page): Promise<string> {
  const seasonHref =
    (await page
      .getByRole("region", { name: activeSeasonName })
      .getByRole("link", { name: "Continue season" })
      .getAttribute("href")) ?? "";
  expect(seasonHref).toMatch(/^\/seasons\/[0-9a-f-]+$/i);
  return seasonHref;
}

test.describe("season journeys", () => {
  test("member opens the season from the authenticated home route, and an old details link lands there too", async ({
    page
  }) => {
    await loginAs(page, users.member);
    await expectFlexLayout(page, ".psl-home-hero");
    await expectGridLayout(page, ".psl-home-tiles");

    // The season band names the season once; its button is Continue season (#742).
    const seasonLink = page.getByRole("region", { name: activeSeasonName }).getByRole("link", { name: "Continue season" });
    await expect(seasonLink).toBeVisible();
    const seasonHref = await seasonLink.getAttribute("href");
    expect(seasonHref).toMatch(/^\/seasons\/[0-9a-f-]+$/i);

    // The retired /details page redirects to the season page (#521).
    await page.goto(`${seasonHref}/details`);
    await expect(page).toHaveURL(new RegExp(`${seasonHref}$`));
    // The season page's matches panel, named for the week the page shows (#704).
    await expect(page.getByRole("region", { name: /^(Week \d+ matches|Matches)$/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Current season overview" })).toHaveCount(0);
  });

  test("Commissioner saves and deletes a draft from the portal", async ({ page }) => {
    const draftName = "Issue 11 E2E Draft";
    await loginAs(page, users.commissioner);
    await page.goto("/commissioner/create-season");

    // Exact, by role: the Before you can publish list's "Go to Season name" button also holds the words (#688).
    const seasonName = page.getByRole("textbox", { name: "Season name", exact: true });
    await expect(seasonName).toBeVisible();
    await seasonName.fill(draftName);
    await page.getByRole("button", { name: "Save draft" }).click();
    // Saving and deleting a draft confirm first (#361).
    await page.getByRole("dialog", { name: "Save draft" }).getByRole("button", { name: "Save draft" }).click();

    const savedDrafts = page.getByLabel("Saved drafts");
    await expect(savedDrafts).toContainText(draftName);
    await savedDrafts.selectOption({ label: draftName });
    await page.getByRole("button", { name: "Delete" }).click();

    const deleteDialog = page.getByRole("dialog", { name: `Delete ${draftName}` });
    await deleteDialog.getByRole("button", { name: "Delete draft", exact: true }).click();
    await expect(page.getByText("Draft deleted.")).toBeVisible();
    await expect(savedDrafts).not.toContainText(draftName);
  });

  test("one player enters a result, the other confirms it, and the board shows the final score and both decks", async ({
    baseURL,
    browser,
    page
  }) => {
    await loginAs(page, users.readOnlyMember);
    const seasonHref = await activeSeasonHref(page);
    const seasonPath = `/api/v1${seasonHref}`;

    // A pending match, or the one an earlier attempt (a CI retry) entered or confirmed with both decks.
    let match: PlayedMatch | undefined;
    for (const candidate of await freePairs(page, seasonPath)) {
      const status = candidate.result_summary?.status;
      if (status === "confirmed") {
        // The seed confirms some matches with no submissions at all.
        const { result } = await readApi<MatchResult>(page, `${seasonPath}/matches/${candidate.id}/result`);
        if (result.submissions.filter((submission) => submission.submitted_deck).length < 2) continue;
      } else if (status !== "tbd" && status !== "entered") {
        continue;
      }
      match = candidate;
      break;
    }
    if (!match) throw new Error("No pending match between two players free for this spec.");
    const played = match;
    const [playerOne, playerTwo] = [played.player_one, played.player_two];

    if (played.result_summary?.status !== "confirmed") {
      await asPlayer(browser, baseURL, playerOne, (playerPage) => enterResult(playerPage, seasonPath, played, true));
      // The other player confirms the entry on the match page, with the deck they played.
      await asPlayer(browser, baseURL, playerTwo, async (playerPage) => {
        const deckId = await newSeasonDeck(playerPage, seasonPath, playerTwo);
        await playerPage.goto(`${seasonHref}/matches/${played.id}`);
        const answer = playerPage.getByRole("region", { name: `${shownName(playerOne)} entered the result` });
        // The Match page draws scores with an en dash, as its mockup does; the Season board keeps hyphens (#790).
        await expect(answer.getByText(`${shownName(playerOne)} won 2–1`, { exact: true })).toBeVisible();
        await answer.getByLabel("Deck you played (optional)").selectOption(deckId);
        await answer.getByRole("button", { name: "Confirm result", exact: true }).click();
        await playerPage.getByRole("dialog", { name: "Confirm result" }).getByRole("button", { name: "Confirm result" }).click();
        await expect(playerPage.getByText("Result confirmed.")).toBeVisible();
      });
    }
    const { result } = await readApi<MatchResult>(page, `${seasonPath}/matches/${played.id}/result`);
    expect(result.status).toBe("confirmed");

    await page.goto(seasonHref);
    // The header band's one week picker moves the page, its matches included, to the played week (#693).
    await page.getByRole("combobox", { name: "Week", exact: true }).selectOption(`round-${played.round_number}`);
    const board = page.getByRole("region", { name: `Week ${played.round_number} matches` });
    const detailsLinkName = `Match details for ${shownName(playerOne)} vs ${shownName(playerTwo)}`;
    // A has: locator is looked up inside each article, so it must not start from the board.
    const row = board.getByRole("article").filter({ has: page.getByRole("link", { name: detailsLinkName }) });
    // The row's status names the winner, with the winner's games first (#676, #704).
    await expect(row.getByText(`${shownName(playerOne)} won 2-1`, { exact: true })).toBeVisible();
    await board.getByRole("link", { name: detailsLinkName }).click();
    await expect(page).toHaveURL(new RegExp(`/matches/${played.id}$`));

    const deckNames = new Map(
      result.submissions.map((submission) => [submission.user_id, submission.submitted_deck?.season_deck_name ?? ""])
    );
    const deckUsed = page.getByRole("region", { name: "Decks" });
    for (const player of [playerOne, playerTwo]) {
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

  test("the other player disputes an entered result with a note, and the commissioner picks the entry", async ({
    baseURL,
    browser,
    page
  }) => {
    const note = "E2E dispute: game three went the other way.";
    await loginAs(page, users.commissioner);
    const seasonHref = await activeSeasonHref(page);
    const seasonPath = `/api/v1${seasonHref}`;

    // Taken from the last started week, away from the confirm journey's match: a pending match, or
    // the one an earlier attempt (a CI retry) entered or disputed. The import journeys' players may
    // be in it: it saves no deck, and those specs read no result. Without them, only Week 1 has a
    // pair until Week 3, which the seed starts on UTC's today, starts in New York.
    const match = (await freePairs(page, seasonPath, [users.commissioner, users.member]))
      .reverse()
      .find((candidate) => ["tbd", "entered", "dispute"].includes(candidate.result_summary?.status ?? ""));
    if (!match) throw new Error("No pending match between two players free for this spec.");
    const [playerOne, playerTwo] = [match.player_one, match.player_two];

    if (match.result_summary?.status !== "dispute") {
      await asPlayer(browser, baseURL, playerOne, (playerPage) => enterResult(playerPage, seasonPath, match, false));
      await asPlayer(browser, baseURL, playerTwo, async (playerPage) => {
        await playerPage.goto(`${seasonHref}/matches/${match.id}`);
        await playerPage.getByRole("button", { name: "Dispute", exact: true }).click();
        await playerPage.getByLabel("What happened? (optional)").fill(note);
        await playerPage.getByRole("button", { name: "Submit dispute" }).click();
        await playerPage.getByRole("dialog", { name: "Submit dispute" }).getByRole("button", { name: "Submit dispute" }).click();
        await expect(playerPage.getByText("Dispute submitted.")).toBeVisible();
      });
    }

    await page.goto(`${seasonHref}/matches/${match.id}?from=commissioner`);
    await expect(page.getByText("A commissioner will decide.")).toBeVisible();
    await expect(page.getByText(note)).toBeVisible();
    // The dispute has no score of its own, so only the entry is offered.
    await expect(page.getByRole("button", { name: `Resolve with ${shownName(playerTwo)}'s entry` })).toHaveCount(0);
    await page.getByRole("button", { name: `Resolve with ${shownName(playerOne)}'s entry` }).click();
    // Every result action confirms first (#361).
    await page.getByRole("dialog", { name: "Resolve result" }).getByRole("button", { name: "Resolve result" }).click();
    await expect(page.getByText("Result resolved.")).toBeVisible();

    const { result } = await readApi<MatchResult>(page, `${seasonPath}/matches/${match.id}/result`);
    expect(result.status).toBe("confirmed");
  });
});
