import { expect, test, type Page } from "@playwright/test";

import { loginAs, signInAgain, users } from "./helpers";

// A seeded catalog card (backend/scripts/seed_e2e.py) the session player's Vault doesn't hold.
const emberScout = "PSL E2E Ember Scout";

// The server ends the page's session, as an expiry would, and the page finds out only from its next request.
async function endSession(page: Page): Promise<void> {
  // The backend's CSRF check wants a write to carry the app's origin, as the browser's own requests do.
  const response = await page.request.post("/api/v1/auth/logout", { headers: { Origin: new URL(page.url()).origin } });
  expect(response.status(), "logout").toBe(204);
}

// A save into an ended session keeps the unsaved page under a Sign in again step, and signing in keeps the edits (#939).
test.describe("a session that ends with unsaved changes", () => {
  test("keeps a Vault card that wasn't saved through the sign-in step", async ({ page }) => {
    await loginAs(page, users.sessionPlayer);
    await page.goto("/vault");
    // The panes are named for the module they show (#682), so their ids find them whatever they show.
    const leftPane = page.locator("#vault-workspace-pane");
    const rightPane = page.locator("#deck-builder-workspace-pane");
    await leftPane.getByRole("button", { name: "Open left Card search", exact: true }).click();
    await leftPane.getByRole("button", { name: "Search", exact: true }).click();
    await rightPane.getByRole("button", { name: "Open right Vault", exact: true }).click();
    await rightPane.getByRole("button", { name: "Search", exact: true }).click();
    const vaultCard = rightPane.getByRole("article", { name: emberScout });
    await expect(vaultCard).toHaveCount(0);

    const searchTile = leftPane.getByRole("article", { name: emberScout });
    await searchTile.getByRole("checkbox", { name: `Select ${emberScout}` }).check();
    await searchTile.dragTo(rightPane.locator("#vault-source-panel-right-vault"));
    await expect(vaultCard).toBeVisible();

    await endSession(page);
    const saveVault = page.getByLabel("Vault actions").getByRole("button", { name: "Save Vault" });
    await saveVault.click();
    // Saving confirms first (#361).
    await page.getByRole("dialog", { name: "Save Vault" }).getByRole("button", { name: "Save Vault" }).click();
    await expect(page.getByRole("dialog", { name: "Sign in again" })).toContainText(
      "Your session ended. Sign in again to keep your unsaved changes"
    );
    await expect(page.getByRole("form", { name: "Log in" })).toHaveCount(0);

    await signInAgain(page, users.sessionPlayer);
    await expect(page.getByRole("status").filter({ hasText: `Signed in as ${users.sessionPlayer.username}.` })).toBeVisible();
    await expect(vaultCard).toBeVisible();
    // The save waits in its open confirm for the player to send it again.
    await expect(page.getByRole("dialog", { name: "Save Vault" })).toBeVisible();
    await expect(saveVault).toBeEnabled();
  });

  test("keeps a Create a Season form that wasn't saved through the sign-in step", async ({ page }) => {
    const draftName = "Issue 952 Unsaved Season";
    // By username: the commissioner's email spends its budget elsewhere (#980).
    await loginAs(page, { email: users.commissioner.username, username: users.commissioner.username });
    await page.goto("/commissioner/create-season");
    // Exact, by role: the Before you can publish list's "Go to Season name" button also holds the words (#688).
    const seasonName = page.getByRole("textbox", { name: "Season name", exact: true });
    await seasonName.fill(draftName);

    await endSession(page);
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.getByRole("dialog", { name: "Save draft" }).getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("dialog", { name: "Sign in again" })).toContainText(
      "Your session ended. Sign in again to keep your unsaved changes to this form, then save them."
    );
    await expect(page.getByRole("form", { name: "Log in" })).toHaveCount(0);

    await signInAgain(page, users.commissioner);
    await expect(page.getByRole("status").filter({ hasText: `Signed in as ${users.commissioner.username}.` })).toBeVisible();
    await expect(seasonName).toHaveValue(draftName);
  });
});
