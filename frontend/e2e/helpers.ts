import { expect, test, type Page } from "@playwright/test";

export type E2EUser = {
  email: string;
  username: string;
};

export const users = {
  admin: { email: "psl_admin@example.test", username: "psl_admin" },
  commissioner: {
    email: "psl_commissioner@example.test",
    username: "psl_commissioner",
  },
  member: { email: "psl_member_01@example.test", username: "psl_member_01" },
  // Only the pasted-deck import journey signs in as this member, so no other spec sees its decks.
  deckImporter: { email: "psl_member_02@example.test", username: "psl_member_02" },
  // Only the CSV Vault import journey signs in as this member; seed_e2e.py resets its catalog Vault entries.
  vaultImporter: { email: "psl_member_03@example.test", username: "psl_member_03" },
  pending: { email: "psl_pending@example.test", username: "psl_pending" },
} satisfies Record<string, E2EUser>;

export function e2ePassword(): string {
  const password = process.env.PSL_E2E_PASSWORD?.trim();
  if (!password) throw new Error("PSL_E2E_PASSWORD is required for E2E auth tests.");
  return password;
}

async function submitLogin(page: Page, user: E2EUser): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(user.email);
  await page.getByLabel("Password").fill(e2ePassword());
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByRole("navigation", { name: "main navigation" })).toBeVisible();
}

// The suite's logins can fill the backend's 10-per-60-second login window, so wait it out once.
export async function loginAs(page: Page, user: E2EUser): Promise<void> {
  try {
    await submitLogin(page, user);
  } catch (error) {
    if (!(await page.getByRole("alert").filter({ hasText: "Too many requests" }).isVisible())) {
      throw error;
    }
    test.info().setTimeout(test.info().timeout + 65_000);
    await page.waitForTimeout(61_000);
    await submitLogin(page, user);
  }
}

export async function expectGridLayout(page: Page, selector: string): Promise<void> {
  const locator = page.locator(selector).first();
  await expect(locator, selector).toBeVisible();
  await expect(locator).toHaveCSS("display", "grid");
  const box = await locator.boundingBox();
  expect(box?.width ?? 0, `${selector} width`).toBeGreaterThan(0);
  expect(box?.height ?? 0, `${selector} height`).toBeGreaterThan(0);
}

export async function expectFlexLayout(page: Page, selector: string): Promise<void> {
  const locator = page.locator(selector).first();
  await expect(locator, selector).toBeVisible();
  await expect(locator).toHaveCSS("display", "flex");
  const box = await locator.boundingBox();
  expect(box?.width ?? 0, `${selector} width`).toBeGreaterThan(0);
  expect(box?.height ?? 0, `${selector} height`).toBeGreaterThan(0);
}

export async function expectComputedDisplay(page: Page, selector: string, display: string): Promise<void> {
  const locator = page.locator(selector).first();
  await expect(locator, selector).toHaveCount(1);
  await expect(locator).toHaveCSS("display", display);
}
