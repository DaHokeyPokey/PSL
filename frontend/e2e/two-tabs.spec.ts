import { expect, test } from "@playwright/test";

import { leaveTab, loginAs, returnToTab, users } from "./helpers";

// A tab saves only for the player it shows: back from a tab that signed someone else in, its save waits for the check
// of who is signed in, which finds the other player and starts the page over for them, the save unsent (#941).
test("a deck made in a tab after another tab signed in someone else lands in neither account", async ({
  context,
  page
}) => {
  // Its own name each run, so a deck an earlier, failed run left can't be mistaken for this one.
  const deckName = `Issue 952 Two Tab Deck ${Date.now()}`;
  await loginAs(page, users.sessionPlayer);
  await page.goto("/vault");
  await page.getByRole("button", { name: "Open right decks" }).click();
  await page.getByRole("button", { name: "New deck", exact: true }).click();
  const createDialog = page.getByRole("dialog", { name: "Create Deck" });
  await createDialog.getByLabel("Deck name").fill(deckName);
  await createDialog.getByRole("button", { name: "Save", exact: true }).click();
  // Creating the deck confirms first (#361); the player leaves before confirming.
  const confirmCreate = page.getByRole("dialog", { name: "Create deck", exact: true });
  await expect(confirmCreate).toBeVisible();
  await leaveTab(page);

  const otherTab = await context.newPage();
  await otherTab.goto("/home");
  await otherTab.getByRole("button", { name: "Open user menu" }).click();
  await otherTab.getByRole("menuitem", { name: "Logout" }).click();
  await otherTab.getByRole("dialog", { name: "Sign out" }).getByRole("button", { name: "Sign out" }).click();
  await expect(otherTab).toHaveURL(/\/login$/);
  await loginAs(otherTab, users.secondPlayer);

  // The check the return starts is held until Create deck is clicked, so the save is the one waiting for it.
  let answerCheck = () => {};
  const checkAnswered = new Promise<void>((resolve) => {
    answerCheck = resolve;
  });
  await page.route("**/api/v1/auth/me", async (route) => {
    await checkAnswered;
    await route.continue();
  });
  const deckWrites: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && new URL(request.url()).pathname.startsWith("/api/v1/profile/me/decks")) {
      deckWrites.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  const checkSent = page.waitForRequest("**/api/v1/auth/me");
  await returnToTab(page);
  await checkSent;
  await confirmCreate.getByRole("button", { name: "Create deck" }).click();
  answerCheck();

  await expect(
    page.getByRole("status").filter({ hasText: `Signed in as ${users.secondPlayer.username} in another tab.` })
  ).toBeVisible();
  await expect(confirmCreate).toHaveCount(0);
  expect(deckWrites, "deck writes the first tab sent").toEqual([]);
  // The cookie is the other player's now, so this reads their decks.
  const response = await otherTab.request.get("/api/v1/profile/me/decks");
  expect(response.ok(), "the other player's decks").toBe(true);
  const { decks } = (await response.json()) as { decks: { name: string }[] };
  expect(decks.map((deck) => deck.name)).not.toContain(deckName);
});
