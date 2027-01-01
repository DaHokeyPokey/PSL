import { expect, test } from "@playwright/test";

import { deleteDecks, loginAs, users } from "./helpers";
import { knownFailure } from "./knownFailure";

// #936: a deck made after the deck list failed to load counts the list as loaded with only that deck. Once fixed, the
// next Decks asks for the list again and every deck shows.
const deckPrefixes = ["Issue 952 Old Deck ", "Issue 952 New Deck "];

// A failed run, the mark's own "fixed" included, still removes both decks.
test.afterEach(async ({ page }) => {
  await deleteDecks(page, deckPrefixes);
});

test("creating a deck after the deck list failed to load still shows the player's other decks", async ({ page }) => {
  // Their own names each run, so decks an earlier, failed run left can't be mistaken for these.
  const runId = Date.now();
  const oldDeckName = `${deckPrefixes[0]}${runId}`;
  const newDeckName = `${deckPrefixes[1]}${runId}`;
  await loginAs(page, users.secondPlayer);
  // The backend's CSRF check wants a write to carry the app's origin, as the browser's own requests do.
  const created = await page.request.post("/api/v1/profile/me/decks", {
    data: { minimum_legal_card_count: 40, name: oldDeckName },
    headers: { Origin: new URL(page.url()).origin }
  });
  expect(created.ok(), "the player's earlier deck").toBe(true);

  // Every list request fails until the new deck is made; the ones after it reach the server.
  let listFails = true;
  let listRequestsAfterCreate = 0;
  await page.route("**/api/v1/profile/me/decks", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
    } else if (listFails) {
      await route.fulfill({ status: 503, body: "" });
    } else {
      listRequestsAfterCreate += 1;
      await route.continue();
    }
  });

  await page.goto("/vault");
  // The pane is named for the module it shows (#682), so its id finds it whatever it shows.
  const right = page.locator("#deck-builder-workspace-pane");
  await right.getByRole("button", { name: "Open right decks" }).click();
  await expect(right.getByText("The request could not be completed. Please try again.")).toBeVisible();

  await right.getByRole("button", { name: "New deck", exact: true }).click();
  const createDialog = page.getByRole("dialog", { name: "Create Deck" });
  await createDialog.getByLabel("Deck name").fill(newDeckName);
  await createDialog.getByRole("button", { name: "Save", exact: true }).click();
  // Creating the deck confirms first (#361).
  const deckCreated = page.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/profile/me/decks"
  );
  await page.getByRole("dialog", { name: "Create deck", exact: true }).getByRole("button", { name: "Create deck" }).click();
  expect((await deckCreated).ok(), "the new deck").toBe(true);
  listFails = false;
  await expect(right.getByRole("region", { name: newDeckName })).toBeVisible();

  await right.getByRole("button", { name: /^Back to decks$/i }).click();
  await right.getByRole("tab", { name: "Vault", exact: true }).click();
  await right.getByRole("tab", { name: "Decks", exact: true }).click();
  // The new deck shows today too, so an empty or broken library fails here, outside the mark.
  await expect(right.getByRole("button", { name: new RegExp(`^${newDeckName}`) }), "the new deck shows").toBeVisible();
  await knownFailure(
    "#936",
    /^#936: the earlier deck shows/,
    async () => {
      await expect(
        right.getByRole("button", { name: new RegExp(`^${oldDeckName}`) }),
        "#936: the earlier deck shows after reopening Decks"
      ).toBeVisible();
    },
    // Today's cause: reopening Decks asks for no deck list, so the one that failed stays.
    async () => {
      expect(listRequestsAfterCreate, "deck list requests since the new deck").toBe(0);
    }
  );
});
