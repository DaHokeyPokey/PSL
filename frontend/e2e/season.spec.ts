import { expect, test } from "@playwright/test";

import { expectFlexLayout, expectGridLayout, loginAs, users } from "./helpers";

const activeSeasonName = "PSL Local Active Test Season";

test.describe("season journeys", () => {
  test("member opens season detail from the authenticated home route", async ({ page }) => {
    await loginAs(page, users.member);
    await expectGridLayout(page, ".psl-home-hero");
    await expectFlexLayout(page, ".psl-home-card-row");

    const seasonLink = page.getByRole("link", {
      name: new RegExp(`Continue ${activeSeasonName}`, "i"),
    });
    await expect(seasonLink).toBeVisible();
    const seasonHref = await seasonLink.getAttribute("href");
    expect(seasonHref).toMatch(/^\/seasons\/[0-9a-f-]+$/i);

    await page.goto(`${seasonHref}/details`);
    await expect(page.locator("main").getByRole("heading", { name: activeSeasonName })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Current season overview" })).toBeVisible();
    await expectGridLayout(page, ".psl-season-overview");
    await expect(page.getByRole("heading", { name: "Schedule" })).toBeVisible();
  });

  test("Commissioner saves and deletes a draft from the portal", async ({ page }) => {
    const draftName = "Issue 11 E2E Draft";
    await loginAs(page, users.commissioner);
    await page.goto("/commissioner/create-season");

    await expect(page.getByLabel("Season name")).toBeVisible();
    await page.getByLabel("Season name").fill(draftName);
    await page.getByRole("button", { name: "Save draft" }).click();

    const savedDrafts = page.getByLabel("Saved drafts");
    await expect(savedDrafts).toContainText(draftName);
    await savedDrafts.selectOption({ label: draftName });
    await page.getByRole("button", { name: "Delete" }).click();

    const deleteDialog = page.getByRole("dialog", { name: `Delete ${draftName}` });
    await deleteDialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("Draft deleted.")).toBeVisible();
    await expect(savedDrafts).not.toContainText(draftName);
  });
});
