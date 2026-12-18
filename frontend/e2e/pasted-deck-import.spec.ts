import { expect, test, type Page } from "@playwright/test";

import { loginAs, users } from "./helpers";

// The catalog seeded by backend/scripts/seed_e2e.py (`E2E_CATALOG_CARDS`): Ember Scout is only in
// Set A, Twin Herald is in Set A (#2) and the newer Set B (#1), and Ward Keeper is only in Set B.
const emberScout = "PSL E2E Ember Scout";
const twinHerald = "PSL E2E Twin Herald";
const wardKeeper = "PSL E2E Ward Keeper";
const deckList = [`2 ${emberScout} (E2EA) 1`, `3 ${twinHerald}`, "Sideboard", `1 ${wardKeeper}`].join("\n");
const commitPath = "/api/v1/imports/commit/profile-deck";

type DeckList = { decks: { id: string }[] };
type DeckDetail = {
  deck: {
    name: string;
    minimum_legal_card_count: number;
    groups: {
      name: string;
      total_quantity: number;
      selected_cards: { card: { collector_number: string; set: { code: string } } }[];
    }[];
  };
};

// Read through the app's own API with this page's session.
async function readApi<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(path);
  expect(response.ok(), path).toBe(true);
  return (await response.json()) as T;
}

test("imports a pasted deck list into a new Profile Deck with a changed printing and the sideboard left out", async ({
  page
}) => {
  await loginAs(page, users.deckImporter);
  const decksBefore = await readApi<DeckList>(page, "/api/v1/profile/me/decks");
  const vaultBefore = await readApi<unknown>(page, "/api/v1/profile/me/vault");
  // A Playwright retry gets a new name, so it never meets the deck an earlier attempt created.
  const deckName = `Pasted Deck ${Date.now()}`;

  const appOrigin = new URL(page.url()).origin;
  const importPaths: string[] = [];
  const offOriginRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/v1/imports/")) {
      importPaths.push(url.pathname);
    }
    if (url.protocol.startsWith("http") && url.origin !== appOrigin) {
      offOriginRequests.push(url.origin);
    }
  });

  // This journey covers the import itself, so the browser blocks the Import window and the wizard opens in-page
  // (#475); e2e/viewer-windows.spec.ts covers the windows.
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await page.goto("/vault");
  // The pane is named for the module it shows (#682), so its id finds it whatever it shows.
  const leftPane = page.locator("#vault-workspace-pane");
  await leftPane.getByRole("button", { name: "Open left Vault", exact: true }).click();
  await page
    .getByRole("region", { name: "Vault", exact: true })
    .getByRole("button", { name: "Import", exact: true })
    .click();

  const dialog = page.getByRole("dialog", { name: "Import cards" });
  await expect(dialog.getByRole("radio", { name: "Paste text" })).toBeChecked();
  await dialog.getByRole("radio", { name: "New Profile Deck" }).check();
  await dialog.getByLabel("Card list").fill(deckList);

  // Pasting sends nothing and creates no deck.
  expect(importPaths).toEqual([]);
  expect(await readApi<DeckList>(page, "/api/v1/profile/me/decks")).toEqual(decksBefore);

  await dialog.getByRole("button", { name: "Preview import" }).click();
  await expect(dialog.getByRole("heading", { name: "Review import preview" })).toBeVisible();
  await expect(dialog.getByRole("group", { name: "Filter rows by status" }).getByRole("button")).toHaveText([
    "All (3)",
    "✓Exact (2)",
    "~Inferred (1)",
    "⚠Needs review (0)",
    "✕Not found (0)",
    "⊘Excluded (1)",
    "✕Unreadable (0)"
  ]);
  await expect(dialog.getByText("Ready: 2 rows to import.")).toBeVisible();

  // The preview creates no deck either.
  expect(importPaths).toEqual(["/api/v1/imports/preview"]);
  expect(await readApi<DeckList>(page, "/api/v1/profile/me/decks")).toEqual(decksBefore);

  const table = dialog.getByRole("table", { name: "Preview rows" });
  const rowOf = (name: string) => table.getByRole("row").filter({ hasText: name });
  await expect(rowOf(emberScout)).toContainText("Exact");
  await expect(rowOf(emberScout)).toContainText("PSL E2E Set A (E2EA) #1");

  // PSL suggests the newest printing of a name-only row; choose the other set's printing instead.
  await expect(rowOf(twinHerald)).toContainText("Inferred");
  const printing = rowOf(twinHerald).getByRole("combobox", { name: `Printing for ${twinHerald}, line 2` });
  await expect(printing.locator("option:checked")).toContainText("PSL E2E Set B (E2EB) #1");
  await expect(rowOf(twinHerald)).toContainText("Suggested by PSL");
  const setAPrinting = await printing.locator("option", { hasText: "(E2EA) #2" }).getAttribute("value");
  expect(setAPrinting).toBeTruthy();
  await printing.selectOption(String(setAPrinting));
  await expect(printing.locator("option:checked")).toContainText("PSL E2E Set A (E2EA) #2");
  await expect(rowOf(twinHerald)).toContainText("Changed by you");

  // The sideboard row stays listed, excluded and locked, with its reason.
  const sideboardRow = rowOf(wardKeeper);
  await expect(sideboardRow.getByRole("cell").nth(3), "Section column").toHaveText("sideboard");
  await expect(sideboardRow).toContainText("Rows in the sideboard section aren't added to a Profile Deck.");
  await expect(sideboardRow).toContainText("Excluded");
  const includeSideboard = sideboardRow.getByRole("checkbox", { name: `Include ${wardKeeper}, line 4` });
  await expect(includeSideboard).not.toBeChecked();
  await expect(includeSideboard).toBeDisabled();

  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("heading", { name: "Create a Profile Deck" })).toBeVisible();
  const summaryValue = (term: string) => dialog.locator(".psl-import-summary > div").filter({ hasText: term }).locator("dd");
  for (const [term, value] of [
    ["Destination", "New Profile Deck"],
    ["Source", "Pasted text"],
    ["Rows to import", "2"],
    ["Total quantity", "5"],
    ["Rows not imported", "1"],
    ["Unresolved", "0"],
    ["Unsupported", "1"]
  ]) {
    await expect(summaryValue(term), term).toHaveText(value);
  }
  await expect(dialog.getByText("Not imported by section: sideboard (1 row).")).toBeVisible();

  await dialog.getByLabel("Deck name").fill(deckName);
  await dialog.getByLabel("Deck size").selectOption("60");
  const committed = page.waitForResponse((response) => new URL(response.url()).pathname === commitPath);
  await dialog.getByRole("button", { name: "Create Profile Deck" }).click();
  const commit = await committed;
  expect(commit.ok()).toBe(true);
  await expect(dialog.getByRole("heading", { name: "Profile Deck created" })).toBeVisible();
  // The result stays in the dialog, and a success message shows beside it (#361, #794).
  const created = `Created ${deckName} with 5 cards.`;
  await expect(dialog.getByText(created)).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: created })).toBeVisible();
  // The id comes from the API, not the commit body: Chromium can evict a response body (AID-092).
  const beforeIds = new Set(decksBefore.decks.map((deck) => deck.id));
  const newIds = (await readApi<DeckList>(page, "/api/v1/profile/me/decks")).decks
    .map((deck) => deck.id)
    .filter((id) => !beforeIds.has(id));
  expect(newIds, "exactly one new deck").toHaveLength(1);
  const [createdId] = newIds;
  expect(importPaths).toEqual(["/api/v1/imports/preview", commitPath]);

  // Open Deck loads the deck the commit created, by its id.
  const opened = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === `/api/v1/profile/me/decks/${createdId}`
  );
  await dialog.getByRole("button", { name: "Open Deck" }).click();
  expect((await opened).ok()).toBe(true);
  await expect(dialog).toHaveCount(0);

  const deckPanel = page.getByRole("region", { name: deckName, exact: true });
  await expect(deckPanel).toBeVisible();
  await deckPanel.getByRole("group", { name: "Deck card view" }).getByRole("button", { name: "List view" }).click();
  const list = deckPanel.getByRole("region", { name: "Deck list" });
  for (const [name, quantity] of [
    [emberScout, "2"],
    [twinHerald, "3"]
  ]) {
    // `has` resolves inside each item, so it must start from the page, not from `list`.
    const row = list.locator("li").filter({ has: page.getByRole("button", { name: `View details for ${name}` }) });
    await expect(row.locator(".psl-active-deck-list-quantity"), name).toHaveText(quantity);
  }
  await expect(list.getByRole("button", { name: `View details for ${wardKeeper}` })).toHaveCount(0);

  // The saved deck keeps the printing chosen in the review.
  await list.getByRole("button", { name: `View details for ${twinHerald}` }).click();
  const inspector = page.getByRole("dialog", { name: `${twinHerald} details` });
  await expect(inspector.getByRole("group", { name: "Card printing" })).toContainText("PSL E2E Set A (E2EA) #2");
  await page.keyboard.press("Escape");
  await expect(inspector).toHaveCount(0);

  const decksAfter = await readApi<DeckList>(page, "/api/v1/profile/me/decks");
  expect(decksAfter.decks.map((deck) => deck.id).sort()).toEqual(
    [...decksBefore.decks.map((deck) => deck.id), createdId].sort()
  );
  const { deck } = await readApi<DeckDetail>(page, `/api/v1/profile/me/decks/${createdId}`);
  expect({ name: deck.name, size: deck.minimum_legal_card_count }).toEqual({ name: deckName, size: 60 });
  const cards = deck.groups
    .map((group) => ({
      name: group.name,
      quantity: group.total_quantity,
      printings: [...new Set(group.selected_cards.map(({ card }) => `${card.set.code} #${card.collector_number}`))]
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  expect(cards).toEqual([
    { name: emberScout, quantity: 2, printings: ["e2ea #1"] },
    { name: twinHerald, quantity: 3, printings: ["e2ea #2"] }
  ]);

  // A deck import never changes the Vault.
  expect(await readApi<unknown>(page, "/api/v1/profile/me/vault")).toEqual(vaultBefore);
  // The seeded local catalog is the only card source: the browser never reached a provider or Scryfall.
  expect(offOriginRequests).toEqual([]);
});
