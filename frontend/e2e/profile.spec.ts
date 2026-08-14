import { expect, test } from "@playwright/test";

import { expectGridLayout, loginAs, users } from "./helpers";

const editableTitle = "Issue 11 Tester";

test("loads profile and persists a safe editable title update", async ({ page }) => {
  await loginAs(page, users.member);

  try {
    await page.goto("/profile");
    await expect(page.getByRole("heading", { name: users.member.username })).toBeVisible();
    await expectGridLayout(page, ".psl-profile-workspace");

    await page.getByRole("button", { name: "Edit profile summary" }).click();
    await page.getByLabel("Title").selectOption({ label: editableTitle });
    await page.getByRole("button", { name: "Save profile summary" }).click();
    await expect(page.getByText(editableTitle)).toBeVisible();

    await page.reload();
    await expect(page.getByText(editableTitle)).toBeVisible();
  } finally {
    await page.goto("/profile");
    await expect(page.getByRole("button", { name: "Edit profile summary" })).toBeVisible();
    await page.getByRole("button", { name: "Edit profile summary" }).click();
    await page.getByLabel("Title").selectOption({ label: "Title" });
    await page.getByRole("button", { name: "Save profile summary" }).click();
  }
});
