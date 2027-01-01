import { expect, test } from "@playwright/test";

import { e2ePassword, loginAs, users } from "./helpers";

test.describe("authentication", () => {
  test("logs in and logs out through the session UI", async ({ page }) => {
    await loginAs(page, users.authMember);

    await page.getByRole("button", { name: "Open user menu" }).click();
    await page.getByRole("menuitem", { name: "Logout" }).click();
    // Signing out confirms first and says so on the sign-in page (#361).
    await page.getByRole("dialog", { name: "Sign out" }).getByRole("button", { name: "Sign out" }).click();

    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("form", { name: "Log in" })).toBeVisible();
    await expect(page.getByText("Signed out.")).toBeVisible();
  });

  test("shows safe feedback for invalid credentials", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Username or email").fill(users.authMember.email);
    await page.getByLabel("Password").fill(`${e2ePassword()}-wrong`);
    await page.getByRole("button", { name: "Log in" }).click();

    await expect(page.getByRole("alert")).toHaveText("Invalid email/username or password.");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("routes unverified users to verification-required access", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Username or email").fill(users.pending.email);
    await page.getByLabel("Password").fill(e2ePassword());
    await page.getByRole("button", { name: "Log in" }).click();

    await expect(page).toHaveURL(/\/verification-required$/);
    await expect(page.getByRole("heading", { name: "Verify your email" })).toBeVisible();
    await expect(page.getByText(users.pending.email)).toBeVisible();
  });
});
