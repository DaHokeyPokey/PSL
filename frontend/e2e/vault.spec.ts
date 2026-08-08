import { expect, test } from "@playwright/test";

import { loginAs, users } from "./helpers";

const deckName = "Issue 11 E2E Deck";

test("navigates from authenticated home into the lazy Vault route", async ({ page }) => {
  await loginAs(page, users.member);
  await page.goto("/home");

  const destinations = page.getByRole("navigation", { name: "League destinations" });
  await destinations.getByRole("link", { name: "Vault / Deck Builder", exact: true }).click();
  await expect(page).toHaveURL(/\/vault$/);
  await expect(page.getByRole("group", { name: "Workspace panes" })).toBeVisible();
});

test("creates, reloads, and removes a persisted profile deck", async ({ page }) => {
  await loginAs(page, users.member);
  await page.goto("/vault");
  await expect(page.getByRole("heading", { name: "Vault / Deck Builder" })).toBeVisible();

  await page.getByRole("button", { name: "Open right decks" }).click();
  await page.getByRole("button", { name: "Create deck" }).click();

  const createDialog = page.getByRole("dialog", { name: "Create Deck" });
  await expect(createDialog).toBeVisible();
  await createDialog.getByLabel("Deck name").fill(deckName);
  await createDialog.getByLabel("Deck size").selectOption("40");
  await createDialog.getByRole("button", { name: "Save", exact: true }).click();

  const deck = page.getByRole("region", { name: deckName });
  await expect(deck).toBeVisible();
  await expect(deck.getByText("Empty deck")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save Deck" })).toBeDisabled();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Vault / Deck Builder" })).toBeVisible();
  await page.getByRole("button", { name: "Open right decks" }).click();
  await expect(page.getByRole("button", { name: `Open ${deckName}` })).toBeVisible();

  await page.getByRole("button", { name: `Delete ${deckName}` }).click();
  const deleteDialog = page.getByRole("dialog", { name: `Delete ${deckName}` });
  await deleteDialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("button", { name: `Open ${deckName}` })).toHaveCount(0);
});
