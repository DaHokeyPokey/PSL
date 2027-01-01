import { devices, expect, test, type Page } from "@playwright/test";

import { deleteDecks, loginAs, users } from "./helpers";
import { knownFailure } from "./knownFailure";

// #935: adding a card to a deck needs a mouse drag. Once fixed, the selection bar has Add to <deck name>, which works by
// keyboard and touch.

// The panes are named for the module they show (#682), so their ids find them whatever they show.
function panes(page: Page) {
  return { left: page.locator("#vault-workspace-pane"), right: page.locator("#deck-builder-workspace-pane") };
}

test("builds a deck with only the keyboard", async ({ page }) => {
  // Its own name each run, so a deck an earlier, failed run left can't be mistaken for this one.
  const deckPrefix = "Issue 952 Keyboard Deck ";
  const deckName = `${deckPrefix}${Date.now()}`;
  await loginAs(page, users.sessionPlayer);
  await page.goto("/vault");
  const { left, right } = panes(page);

  await right.getByRole("button", { name: "Open right decks" }).press("Enter");
  await right.getByRole("button", { name: "New deck", exact: true }).press("Enter");
  const createDialog = page.getByRole("dialog", { name: "Create Deck" });
  await createDialog.getByLabel("Deck name").fill(deckName);
  await createDialog.getByRole("button", { name: "Save", exact: true }).press("Enter");
  // Creating the deck confirms first (#361).
  await page.getByRole("dialog", { name: "Create deck", exact: true }).getByRole("button", { name: "Create deck" }).press("Enter");
  const deck = right.getByRole("region", { name: deckName });
  await expect(deck).toBeVisible();

  await left.getByRole("button", { name: "Open left Card search", exact: true }).press("Enter");
  await left.getByRole("button", { name: "Search", exact: true }).press("Enter");
  const checkbox = left.getByRole("checkbox", { name: /^Select / }).first();
  const cardName = ((await checkbox.getAttribute("aria-label")) ?? "").replace(/^Select /, "");
  await checkbox.press("Space");
  const selection = left.getByRole("group", { name: "Selection" });
  await expect(selection).toBeVisible();

  // The selection bar sits above the cards, so Shift+Tab walks back from the card into it.
  const addButton = selection.getByRole("button", { name: `Add to ${deckName}` });
  for (let presses = 0; presses < 10; presses += 1) {
    if ((await addButton.count()) > 0 && (await addButton.evaluate((element) => element === document.activeElement))) {
      break;
    }
    await page.keyboard.press("Shift+Tab");
  }
  await knownFailure("#935", /^#935: Shift\+Tab from the selected card reaches Add to /, async () => {
    await expect(addButton, `#935: Shift+Tab from the selected card reaches Add to ${deckName}`).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(deck.getByRole("article", { name: cardName }), "the deck lists the card").toBeVisible();
    await expect(page.getByRole("button", { name: "Save Deck" }), "Save Deck turns on").toBeEnabled();
  });

  await deleteDecks(page, [deckPrefix]);
});

test("builds a deck with touch on a phone", async ({ baseURL, browser }) => {
  const deckPrefix = "Issue 952 Touch Deck ";
  const deckName = `${deckPrefix}${Date.now()}`;
  // A Chromium phone (D-276: no WebKit): under 1050px the page shows one pane at a time.
  const context = await browser.newContext({ ...devices["Pixel 7"], baseURL });
  try {
    const page = await context.newPage();
    await loginAs(page, users.secondPlayer);
    await page.goto("/vault");
    const { left, right } = panes(page);

    // The phone switcher names an empty pane for its home and an open one for its module (#682).
    await page.getByRole("button", { name: "Right home workspace" }).tap();
    await right.getByRole("button", { name: "Open right decks" }).tap();
    await right.getByRole("button", { name: "New deck", exact: true }).tap();
    const createDialog = page.getByRole("dialog", { name: "Create Deck" });
    await createDialog.getByLabel("Deck name").fill(deckName);
    await createDialog.getByRole("button", { name: "Save", exact: true }).tap();
    await page.getByRole("dialog", { name: "Create deck", exact: true }).getByRole("button", { name: "Create deck" }).tap();
    const deck = right.getByRole("region", { name: deckName });
    await expect(deck).toBeVisible();

    await page.getByRole("button", { name: "Left home workspace" }).tap();
    await left.getByRole("button", { name: "Open left Card search", exact: true }).tap();
    await left.getByRole("button", { name: "Search", exact: true }).tap();
    const checkbox = left.getByRole("checkbox", { name: /^Select / }).first();
    const cardName = ((await checkbox.getAttribute("aria-label")) ?? "").replace(/^Select /, "");
    await checkbox.tap();
    const selection = left.getByRole("group", { name: "Selection" });
    await expect(selection).toBeVisible();

    const addButton = selection.getByRole("button", { name: `Add to ${deckName}` });
    await knownFailure("#935", /^#935: the selection bar has Add to /, async () => {
      await expect(addButton, `#935: the selection bar has Add to ${deckName}`).toBeVisible();
      await addButton.tap();
      await page.getByRole("button", { name: "Decks workspace" }).tap();
      await expect(deck.getByRole("article", { name: cardName }), "the deck lists the card").toBeVisible();
      await expect(page.getByRole("button", { name: "Save Deck" }), "Save Deck turns on").toBeEnabled();
    });

    await deleteDecks(page, [deckPrefix]);
  } finally {
    await context.close();
  }
});
