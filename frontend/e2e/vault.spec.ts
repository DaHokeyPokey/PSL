import { expect, test } from "@playwright/test";

import { expectComputedDisplay, expectGridLayout, loginAs, users } from "./helpers";

const deckName = "Issue 11 E2E Deck";

test("navigates into Vault and creates, reloads, and removes a persisted profile deck", async ({ page }) => {
  await loginAs(page, users.member);

  const mainNavigation = page.getByRole("navigation", { name: "main navigation" });
  await mainNavigation.getByRole("link", { name: "Go to Vault / Deck Builder" }).click();
  await expect(page).toHaveURL(/\/vault$/);
  await expectGridLayout(page, ".psl-vault-deck-workspace");
  await expectComputedDisplay(page, ".psl-vault-mobile-pane-switcher", "none");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/vault");
  await expectGridLayout(page, ".psl-vault-mobile-pane-switcher");
  await expectGridLayout(page, ".psl-vault-deck-workspace");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/vault");
  await expect(page.getByRole("region", { name: "Left pane" })).toBeVisible();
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
  await expect(page.getByRole("button", { name: new RegExp(`^${deckName}`) })).toBeVisible();

  await page.getByRole("button", { name: `Delete ${deckName}` }).click();
  const deleteDialog = page.getByRole("dialog", { name: `Delete ${deckName}` });
  await deleteDialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^${deckName}`) })).toHaveCount(0);
});
