import { expect, test } from "@playwright/test";

import { expectGridLayout, loginAs, users } from "./helpers";

const deniedMessage = "You do not have permission to view this page.";

test.describe("authorization", () => {
  test("member cannot open Commissioner or Admin routes", async ({ page }) => {
    await loginAs(page, users.member);

    await page.goto("/commissioner");
    await expect(page.getByText(deniedMessage)).toBeVisible();

    await page.goto("/admin");
    await expect(page.getByText(deniedMessage)).toBeVisible();
  });

  test("Commissioner can open Commissioner route but not Admin route", async ({ page }) => {
    await loginAs(page, users.commissioner);

    await page.goto("/commissioner");
    await expect(page.getByRole("heading", { name: "Commissioner portal" })).toBeVisible();
    await expectGridLayout(page, ".psl-commissioner-workspace");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/commissioner");
    await expectGridLayout(page, ".psl-commissioner-workspace");

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/admin");
    await expect(page.getByText(deniedMessage)).toBeVisible();
  });

  test("Admin can open Admin and Commissioner routes", async ({ page }) => {
    await loginAs(page, users.admin);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Admin portal" })).toBeVisible();
    await expectGridLayout(page, ".psl-admin-workspace");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/admin");
    await expectGridLayout(page, ".psl-admin-workspace");

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/commissioner");
    await expect(page.getByRole("heading", { name: "Commissioner portal" })).toBeVisible();
  });
});
