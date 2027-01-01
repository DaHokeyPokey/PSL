import { expect, test, type Page } from "@playwright/test";

export type E2EUser = {
  email: string;
  username: string;
};

// The backend allows 10 sign-in attempts per account name in 15 minutes, and CI runs a failing test up to 3 times, so
// each name signs in 3 times a run at most (#980). An account's email and username are two names with a count each
// (D-060): a spec past its account's email budget signs in by username, as `{ email: user.username, ... }`.
// psl_member_04 and _05 stay out: the season result journey needs a Week 1 pair no other spec signs in as.
export const users = {
  admin: { email: "psl_admin@example.test", username: "psl_admin" },
  commissioner: {
    email: "psl_commissioner@example.test",
    username: "psl_commissioner",
  },
  // seed_e2e.py gives this member the profile journey's title and removes the Vault journey's deck.
  member: { email: "psl_member_01@example.test", username: "psl_member_01" },
  // The sign-in and sign-out journeys.
  authMember: { email: "psl_member_06@example.test", username: "psl_member_06" },
  // Journeys that write nothing to their own account: the member route checks, the workbook preview, and the page
  // that watches the season result journey's players.
  readOnlyMember: { email: "psl_member_07@example.test", username: "psl_member_07" },
  // Only the pasted-deck import journey signs in as this member, so no other spec sees its decks.
  deckImporter: { email: "psl_member_02@example.test", username: "psl_member_02" },
  // Only the CSV Vault import journey signs in as this member; seed_e2e.py resets its catalog Vault entries.
  vaultImporter: { email: "psl_member_03@example.test", username: "psl_member_03" },
  pending: { email: "psl_pending@example.test", username: "psl_pending" },
  // Only the session, tab and deck journeys (#952) sign in as these two members, who play in no season, so a session
  // they end or a deck they make touches no other spec's account.
  sessionPlayer: { email: "psl_member_09@example.test", username: "psl_member_09" },
  secondPlayer: { email: "psl_member_10@example.test", username: "psl_member_10" },
  // The tab-return journeys (#952) and the viewer windows only read the season as this member.
  seasonReader: { email: "psl_member_08@example.test", username: "psl_member_08" },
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
async function retryRateLimited(page: Page, signIn: () => Promise<void>): Promise<void> {
  try {
    await signIn();
  } catch (error) {
    if (!(await page.getByRole("alert").filter({ hasText: "Too many requests" }).isVisible())) {
      throw error;
    }
    test.info().setTimeout(test.info().timeout + 65_000);
    await page.waitForTimeout(61_000);
    await signIn();
  }
}

export async function loginAs(page: Page, user: E2EUser): Promise<void> {
  await retryRateLimited(page, () => submitLogin(page, user));
}

// The Sign in again step a page with unsaved changes shows once its session ended (#939).
export async function signInAgain(page: Page, user: E2EUser): Promise<void> {
  const step = page.getByRole("dialog", { name: "Sign in again" });
  await retryRateLimited(page, async () => {
    await step.getByLabel("Username or email").fill(user.email);
    await step.getByLabel("Password").fill(e2ePassword());
    await step.getByRole("button", { name: "Log in" }).click();
    await expect(step).toHaveCount(0);
  });
}

// Deletes the signed-in player's decks whose names start with one of these through the API, an earlier failed run's
// too, so a journey leaves the account as it found it.
export async function deleteDecks(page: Page, namePrefixes: string[]): Promise<void> {
  const list = await page.request.get("/api/v1/profile/me/decks");
  expect(list.ok(), "deck list").toBe(true);
  const { decks } = (await list.json()) as { decks: { id: string; name: string }[] };
  for (const deck of decks.filter((item) => namePrefixes.some((prefix) => item.name.startsWith(prefix)))) {
    // The backend's CSRF check wants a write to carry the app's origin, as the browser's own requests do.
    const response = await page.request.delete(`/api/v1/profile/me/decks/${deck.id}`, {
      headers: { Origin: new URL(page.url()).origin }
    });
    expect(response.ok(), `delete ${deck.name}`).toBe(true);
  }
}

// Headless Chromium keeps every tab shown and focused, so a switch to another tab and back is told to the page as the
// browser would tell it: hidden and blurred, then shown and focused.
export async function leaveTab(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("blur"));
  });
}

export async function returnToTab(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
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
