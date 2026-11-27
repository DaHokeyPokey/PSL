import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Locator, type Page, type Request } from "@playwright/test";

import { loginAs, users } from "./helpers";

// `three_sheets()` in backend/tests/fixtures/imports/xlsx/workbooks.py; a parser test keeps this copy in step.
const workbookPath = fileURLToPath(
  new URL("../../backend/tests/fixtures/imports/xlsx/three-sheets.xlsx", import.meta.url)
);
const workbookName = basename(workbookPath);
const workbookDir = dirname(workbookPath);
const sheetNames = ["Collection", "Decks", "Wishlist"];
const collectionCards = ["Lightning Bolt", "Counterspell", "Llanowar Elves"];
const deckNames = ["Mono-Red Burn", "Elf Tribal"];
const wishlistCards = ["Force of Will"];
const previewPath = "/api/v1/imports/preview/file";

// The member's Vault and Profile Decks, read through the app's own API with this page's session.
async function vaultAndDecks(page: Page): Promise<unknown[]> {
  return Promise.all(
    ["/api/v1/profile/me/vault", "/api/v1/profile/me/decks"].map(async (path) => {
      const response = await page.request.get(path);
      expect(response.ok(), path).toBe(true);
      return response.json();
    })
  );
}

// Card-name text only: #120 adds per-row controls to this table.
async function expectPreviewOf(dialog: Locator, shown: string[], hidden: string[]): Promise<void> {
  await expect(dialog.getByRole("heading", { name: "Review import preview" })).toBeVisible();
  const table = dialog.getByRole("table");
  for (const name of shown) {
    await expect(table.getByText(name, { exact: true })).toBeVisible();
  }
  for (const name of hidden) {
    await expect(table.getByText(name, { exact: true })).toHaveCount(0);
  }
}

// The suite's earlier logins can fill the backend's 10-per-60-second login window, so wait it out once.
async function signIn(page: Page): Promise<void> {
  try {
    await loginAs(page, users.member);
  } catch (error) {
    if (!(await page.getByRole("alert").filter({ hasText: "Too many requests" }).isVisible())) {
      throw error;
    }
    await page.waitForTimeout(61_000);
    await loginAs(page, users.member);
  }
}

test("previews only the chosen worksheet of a multi-sheet workbook and closes without importing", async ({ page }) => {
  test.setTimeout(150_000); // room for signIn's 61-second wait
  await signIn(page);
  const before = await vaultAndDecks(page);

  const importRequests: Request[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/v1/imports/")) {
      importRequests.push(request);
    }
  });

  await page.goto("/vault");
  const leftPane = page.getByRole("region", { name: "Left pane", exact: true });
  await leftPane.getByRole("button", { name: "Open left Vault", exact: true }).click();
  await leftPane
    .getByRole("region", { name: "Vault", exact: true })
    .getByRole("button", { name: "Import", exact: true })
    .click();

  const dialog = page.getByRole("dialog", { name: "Import cards" });
  await dialog.getByRole("radio", { name: "Upload a file" }).check();
  await dialog.getByLabel("Choose a file").setInputFiles(workbookPath);
  await dialog.getByRole("radio", { name: "My Vault" }).check();
  const inspected = page.waitForResponse((response) => new URL(response.url()).pathname === previewPath);
  await dialog.getByRole("button", { name: "Preview import" }).click();

  // The backend inspected the uploaded bytes and named the sheets; the browser never parses the workbook.
  const inspection = await inspected;
  expect(inspection.ok()).toBe(true);
  expect(new URL(inspection.request().url()).searchParams.get("worksheet")).toBeNull();
  await expect(dialog.getByRole("heading", { name: "Choose a worksheet" })).toBeVisible();
  const sheets = dialog.getByRole("radio");
  await expect(sheets).toHaveCount(sheetNames.length);
  for (const [index, name] of sheetNames.entries()) {
    await expect(sheets.nth(index)).toHaveAccessibleName(name);
    await expect(sheets.nth(index)).not.toBeChecked();
  }

  const continueButton = dialog.getByRole("button", { name: "Continue" });
  await expect(continueButton).toBeDisabled();
  await dialog.getByRole("radio", { name: "Collection", exact: true }).check();
  await expect(continueButton).toBeEnabled();
  await continueButton.click();
  await expectPreviewOf(dialog, collectionCards, [...deckNames, ...wishlistCards]);

  // Back keeps the chosen sheet (#119); another sheet previews on its own.
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(dialog.getByRole("heading", { name: "Choose a worksheet" })).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "Collection", exact: true })).toBeChecked();
  await dialog.getByRole("radio", { name: "Decks", exact: true }).check();
  await continueButton.click();
  await expectPreviewOf(dialog, deckNames, [...collectionCards, ...wishlistCards]);

  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const paths = importRequests.map((request) => new URL(request.url()).pathname);
  expect(paths.filter((path) => path.startsWith("/api/v1/imports/commit")), "no commit request").toEqual([]);
  const previews = importRequests.filter((request) => new URL(request.url()).pathname === previewPath);
  // The first request asks; only the chosen sheets are sent after it, and Back re-sends nothing.
  expect(previews.map((request) => new URL(request.url()).searchParams.get("worksheet"))).toEqual([null, "0", "1"]);
  for (const request of previews) {
    expect(new URL(request.url()).searchParams.get("filename")).toBe(workbookName);
    expect(decodeURIComponent(request.url())).not.toContain(workbookDir);
    // A boolean, so a failure never prints the headers (the session cookie) into CI logs.
    const headers = Object.values(await request.allHeaders());
    expect(headers.some((value) => value.includes(workbookDir)), "no request header carries the local directory").toBe(false);
  }

  await page.reload();
  await expect(page.getByRole("heading", { name: "Vault / Deck Builder" })).toBeVisible();
  expect(await vaultAndDecks(page)).toEqual(before);
});
