import { expect, test, type Page } from "@playwright/test";

import { loginAs, users } from "./helpers";

// The catalog seeded by backend/scripts/seed_e2e.py (`E2E_CATALOG_CARDS`): Ember Scout is Set A #1, Twin Herald is
// Set A #2 and the newer Set B #1, and Ward Keeper is Set B #2. The seed resets this member's catalog entries on
// every run to Ember Scout with 1 personal copy and a season floor of 2 (`E2E_STARTING_VAULT`).
const emberScout = "PSL E2E Ember Scout";
const twinHerald = "PSL E2E Twin Herald";
const wardKeeper = "PSL E2E Ward Keeper";
// The seed's `_catalog_id("ward-keeper.scryfall")`: uuid5(NAMESPACE_DNS, "psl.e2e.catalog.ward-keeper.scryfall").
const wardKeeperScryfallId = "51b1eafd-602a-51ca-8e55-c37a9290ad2d";
const csvName = "vault-import.csv";
// Ember Scout by set and collector number, Twin Herald by name only, Ward Keeper by Scryfall ID on two rows.
const csv = [
  "Quantity,Name,Set,Collector Number,Scryfall ID",
  `2,${emberScout},E2EA,1,`,
  `1,${twinHerald},,,`,
  `1,${wardKeeper},,,${wardKeeperScryfallId}`,
  `2,${wardKeeper},,,${wardKeeperScryfallId}`
].join("\n");
// What the import adds to each printing; Ward Keeper's two rows merge into one entry. `setCell` is the Vault table's
// Set cell for the printing: its set code and collector number (#788).
const added = [
  { name: emberScout, printing: "e2ea #1", setCell: "E2EA 1", quantity: 2 },
  { name: twinHerald, printing: "e2eb #1", setCell: "E2EB 1", quantity: 1 },
  { name: wardKeeper, printing: "e2eb #2", setCell: "E2EB 2", quantity: 3 }
];
const vaultPath = "/api/v1/profile/me/vault";
const decksPath = "/api/v1/profile/me/decks";
const previewPath = "/api/v1/imports/preview/file";
const commitPath = "/api/v1/imports/commit/profile-vault";

// The raw snake_case fields of backend `ProfileVaultEntryResponse`, not the frontend's camelCased types.
type VaultEntry = {
  card: { collector_number: string; set: { code: string } };
  personal_quantity: number;
  season_floor_quantity: number;
  total_quantity: number;
};
type Vault = { items: VaultEntry[] };

function printingOf({ card }: VaultEntry): string {
  return `${card.set.code} #${card.collector_number}`;
}

// A printing the Vault has no entry for holds nothing.
function quantitiesOf(vault: Vault, printing: string): { personal: number; floor: number; total: number } {
  const entry = vault.items.find((item) => printingOf(item) === printing);
  return {
    personal: entry?.personal_quantity ?? 0,
    floor: entry?.season_floor_quantity ?? 0,
    total: entry?.total_quantity ?? 0
  };
}

// Read through the app's own API with this page's session.
async function readApi<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(path);
  expect(response.ok(), path).toBe(true);
  return (await response.json()) as T;
}

// `GET /profile/me/vault` wraps the Vault in an envelope (backend `ProfileVaultEnvelope`).
async function readVault(page: Page): Promise<Vault> {
  return (await readApi<{ vault: Vault }>(page, vaultPath)).vault;
}

test("adds an uploaded CSV to My Vault after a required printing choice, merging duplicate rows", async ({ page }) => {
  await loginAs(page, users.vaultImporter);
  // Expectations are this read plus the import, so a Playwright retry that sees an earlier attempt's import still passes.
  const vaultBefore = await readVault(page);
  const decksBefore = await readApi<unknown>(page, decksPath);
  expect(quantitiesOf(vaultBefore, "e2ea #1").floor, "seeded Ember Scout season floor").toBe(2);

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
  const vaultPanel = page.getByRole("region", { name: "Vault", exact: true });
  await leftPane.getByRole("button", { name: "Open left Vault", exact: true }).click();
  await vaultPanel.getByRole("button", { name: "Import", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "Import cards" });
  await dialog.getByRole("radio", { name: "Upload a file" }).check();
  // The labelled file input, the keyboard path; drag and drop is not used.
  await dialog
    .getByLabel("Choose a file")
    .setInputFiles({ name: csvName, mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(dialog.getByText(`Selected file: ${csvName}`)).toBeVisible();
  await dialog.getByRole("radio", { name: "My Vault" }).check();
  await dialog.getByRole("button", { name: "Preview import" }).click();

  await expect(dialog.getByRole("heading", { name: "Review import preview" })).toBeVisible();
  await expect(dialog.getByRole("group", { name: "Filter rows by status" }).getByRole("button")).toHaveText([
    "All (4)",
    "✓Exact (3)",
    "~Inferred (0)",
    "⚠Needs review (1)",
    "✕Not found (0)",
    "⊘Excluded (0)",
    "✕Unreadable (0)"
  ]);

  // The preview alone changes nothing.
  expect(importPaths).toEqual([previewPath]);
  expect(await readVault(page)).toEqual(vaultBefore);

  const table = dialog.getByRole("table", { name: "Preview rows" });
  const rowOf = (name: string) => table.getByRole("row").filter({ hasText: name });
  await expect(rowOf(emberScout)).toContainText("Exact");
  await expect(rowOf(emberScout)).toContainText("PSL E2E Set A (E2EA) #1");
  await expect(rowOf(wardKeeper)).toHaveCount(2);
  await expect(rowOf(wardKeeper).filter({ hasText: "Exact" }).filter({ hasText: "PSL E2E Set B (E2EB) #2" })).toHaveCount(2);

  // The Vault takes no printing on trust: the name-only row waits for the user's choice, and so does Continue.
  const continueButton = dialog.getByRole("button", { name: "Continue" });
  await expect(rowOf(twinHerald)).toContainText("Needs review");
  await expect(rowOf(twinHerald)).toContainText("2 printings match");
  const printing = rowOf(twinHerald).getByRole("combobox", { name: `Printing for ${twinHerald}, line 3` });
  await expect(printing.locator("option:checked")).toHaveText("Choose a printing");
  await expect(dialog.getByText("Not ready: 1 row to resolve. Choose a printing or exclude each one.")).toBeVisible();
  await expect(continueButton).toBeDisabled();

  const setBPrinting = await printing.locator("option", { hasText: "(E2EB) #1" }).getAttribute("value");
  expect(setBPrinting).toBeTruthy();
  await printing.selectOption(String(setBPrinting));
  await expect(printing.locator("option:checked")).toContainText("PSL E2E Set B (E2EB) #1");
  await expect(rowOf(twinHerald)).toContainText("Chosen by you");
  await expect(dialog.getByText("Ready: 4 rows to import.")).toBeVisible();
  await continueButton.click();

  await expect(dialog.getByRole("heading", { name: "Add these quantities to My Vault" })).toBeVisible();
  await expect(dialog.getByText("These quantities are added to the cards already in My Vault.")).toBeVisible();
  const summaryValue = (term: string) => dialog.locator(".psl-import-summary > div").filter({ hasText: term }).locator("dd");
  for (const [term, value] of [
    ["Destination", "My Vault"],
    ["Source", csvName],
    ["Rows to import", "4"],
    ["Total quantity", "6"],
    ["Rows not imported", "0"],
    ["Unresolved", "0"],
    ["Unsupported", "0"]
  ]) {
    await expect(summaryValue(term), term).toHaveText(value);
  }
  // Nothing is committed before the user confirms.
  expect(importPaths).toEqual([previewPath]);

  const committed = page.waitForResponse((response) => new URL(response.url()).pathname === commitPath);
  await dialog.getByRole("button", { name: "Add to My Vault" }).click();
  // `ok()` only: Chromium can evict a response body (AID-092), so the Vault is read through the API below.
  expect((await committed).ok()).toBe(true);
  await expect(dialog.getByRole("heading", { name: "Added to My Vault" })).toBeVisible();
  // The result stays in the dialog, and a success message shows beside it (#361, #794).
  const added4 = "Added 4 rows, 6 cards in total, to My Vault.";
  await expect(dialog.getByText(added4)).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: added4 })).toBeVisible();
  expect(importPaths).toEqual([previewPath, commitPath]);

  await dialog.getByRole("button", { name: "Open Vault" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(vaultPanel).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Vault / Deck Builder" })).toBeVisible();
  const vaultAfter = await readVault(page);
  for (const { printing: key, quantity } of added) {
    const before = quantitiesOf(vaultBefore, key);
    expect(before.total, `${key} baseline total includes the floor`).toBe(before.personal + before.floor);
    expect(quantitiesOf(vaultAfter, key), key).toEqual({
      personal: before.personal + quantity,
      floor: before.floor,
      total: before.total + quantity
    });
  }
  // The import adds personal copies only; Ember Scout's season floor is still the seeded 2.
  expect(quantitiesOf(vaultAfter, "e2ea #1").floor, "Ember Scout season floor").toBe(2);
  // Every other entry, such as Twin Herald's Set A printing, is untouched.
  const untouched = (vault: Vault) =>
    vault.items.filter((item) => !added.some(({ printing: key }) => key === printingOf(item)));
  expect(untouched(vaultAfter)).toEqual(untouched(vaultBefore));

  // After the reload the Vault shows each printing's total: personal copies plus any season floor.
  await leftPane.getByRole("button", { name: "Open left Vault", exact: true }).click();
  await leftPane.getByRole("button", { name: "Search", exact: true }).click();
  await vaultPanel.getByRole("group", { name: "Vault card view" }).getByRole("button", { name: "Table view" }).click();
  const vaultTable = vaultPanel.getByRole("table", { name: "Vault cards" });
  // Columns can be hidden or reordered (#259), so the Qty cell is found by its header, not a fixed position.
  await expect(vaultTable.getByRole("columnheader", { name: "Qty", exact: true })).toBeVisible();
  const quantityColumn = (await vaultTable.getByRole("columnheader").allTextContents())
    .map((header) => header.trim())
    .indexOf("Qty");
  expect(quantityColumn, "the Qty column").toBeGreaterThan(0);
  for (const { name, printing: key, setCell, quantity } of added) {
    // `has` resolves inside each row, so it must start from the page, not from `vaultTable`.
    // The Set cell shows the printing's set code and collector number, "E2EB 1" (#788); its title is the set's name.
    const row = vaultTable
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name: `View details for ${name}` }) })
      .filter({ has: page.getByRole("cell", { name: setCell, exact: true }) });
    await expect(row.getByRole("cell").nth(quantityColumn), `${name} (${setCell}) Qty column`).toHaveText(
      String(quantitiesOf(vaultBefore, key).total + quantity)
    );
  }

  // A Vault import creates no deck, and the seeded local catalog is the only card source.
  expect(await readApi<unknown>(page, decksPath)).toEqual(decksBefore);
  expect(importPaths).toEqual([previewPath, commitPath]);
  expect(offOriginRequests).toEqual([]);
});
