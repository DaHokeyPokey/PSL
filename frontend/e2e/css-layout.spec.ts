import { expect, test, type Page } from "@playwright/test";

import { loginAs, users } from "./helpers";

type LayoutSnapshot = {
  display: string;
  flexDirection: string;
  gridTemplateColumns: string;
  width: number;
  height: number;
};

async function layout(page: Page, selector: string): Promise<LayoutSnapshot> {
  const locator = page.locator(selector).first();
  await expect(locator, selector).toBeVisible();
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return {
      display: style.display,
      flexDirection: style.flexDirection,
      gridTemplateColumns: style.gridTemplateColumns,
      width: box.width,
      height: box.height
    };
  });
}

async function expectLayout(page: Page, selector: string, display: string): Promise<LayoutSnapshot> {
  const snapshot = await layout(page, selector);
  expect(snapshot.display, `${selector} display`).toBe(display);
  expect(snapshot.width, `${selector} width`).toBeGreaterThan(0);
  expect(snapshot.height, `${selector} height`).toBeGreaterThan(0);
  return snapshot;
}

async function expectDisplay(page: Page, selector: string, display: string): Promise<void> {
  const locator = page.locator(selector).first();
  await expect(locator, selector).toHaveCount(1);
  await expect
    .poll(() => locator.evaluate((element) => getComputedStyle(element).display), { message: `${selector} display` })
    .toBe(display);
}

test.describe("CSS layout smoke checks", () => {
  test("keeps login layout visible", async ({ page }) => {
    await page.goto("/login");
    const loginButton = page.getByRole("button", { name: "Log in" });
    await expect(loginButton).toBeVisible();
    await expect
      .poll(() => loginButton.evaluate((element) => getComputedStyle(element).display), { message: "login button display" })
      .toBe("inline-flex");
  });

  test("keeps authenticated home layout visible", async ({ page }) => {
    test.skip(!process.env.PSL_E2E_PASSWORD, "PSL_E2E_PASSWORD is required for authenticated layout checks.");
    await loginAs(page, users.member);
    await expectLayout(page, ".psl-home-hero", "grid");
    await expectLayout(page, ".psl-home-card-row", "flex");
  });

  test("keeps member profile and season layouts structured", async ({ page }) => {
    test.skip(!process.env.PSL_E2E_PASSWORD, "PSL_E2E_PASSWORD is required for authenticated layout checks.");
    await loginAs(page, users.member);

    const seasonLink = page.getByRole("link", { name: /Continue PSL Local Active Test Season/i });
    await expect(seasonLink).toBeVisible();
    const seasonHref = await seasonLink.getAttribute("href");
    expect(seasonHref).toMatch(/^\/seasons\/[0-9a-f-]+$/i);

    await page.goto("/profile");
    await expect(page.getByRole("heading", { name: users.member.username })).toBeVisible();
    await expectLayout(page, ".psl-profile-workspace", "grid");

    await page.goto(`${seasonHref}/details`);
    await expect(page.getByRole("heading", { name: "Current season overview" })).toBeVisible();
    await expectLayout(page, ".psl-season-overview", "grid");
  });

  test("keeps Vault desktop and mobile layouts responsive", async ({ page }) => {
    test.skip(!process.env.PSL_E2E_PASSWORD, "PSL_E2E_PASSWORD is required for authenticated layout checks.");
    await loginAs(page, users.member);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/vault");
    await expectLayout(page, ".psl-vault-deck-workspace", "grid");
    await expectDisplay(page, ".psl-vault-mobile-pane-switcher", "none");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/vault");
    await expectLayout(page, ".psl-vault-mobile-pane-switcher", "grid");
    await expectLayout(page, ".psl-vault-deck-workspace", "grid");
  });

  test("keeps Commissioner desktop and mobile workspaces structured", async ({ page }) => {
    test.skip(!process.env.PSL_E2E_PASSWORD, "PSL_E2E_PASSWORD is required for authenticated layout checks.");
    await loginAs(page, users.commissioner);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/commissioner");
    await expect(page.getByRole("heading", { name: "Commissioner portal" })).toBeVisible();
    await expectLayout(page, ".psl-commissioner-workspace", "grid");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/commissioner");
    await expectLayout(page, ".psl-commissioner-workspace", "grid");
  });

  test("keeps Admin desktop and mobile workspaces structured", async ({ page }) => {
    test.skip(!process.env.PSL_E2E_PASSWORD, "PSL_E2E_PASSWORD is required for authenticated layout checks.");
    await loginAs(page, users.admin);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Admin portal" })).toBeVisible();
    await expectLayout(page, ".psl-admin-workspace", "grid");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/admin");
    await expectLayout(page, ".psl-admin-workspace", "grid");
  });
});
