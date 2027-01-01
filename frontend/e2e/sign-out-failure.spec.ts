import { expect, test } from "@playwright/test";

import { loginAs, users } from "./helpers";

// The page says Signed out only once the server ended the session (#940).
test("stays signed in when the server fails the sign-out, and signs out once it answers", async ({ page }) => {
  await loginAs(page, users.sessionPlayer);
  await page.route("**/api/v1/auth/logout", (route) =>
    route.fulfill({ status: 500, json: { error: { code: "internal_error", message: "Internal server error." } } })
  );

  await page.getByRole("button", { name: "Open user menu" }).click();
  await page.getByRole("menuitem", { name: "Logout" }).click();
  const signOut = page.getByRole("dialog", { name: "Sign out" });
  await signOut.getByRole("button", { name: "Sign out" }).click();

  await expect(signOut.getByText("Sign out failed. Try again.")).toBeVisible();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByText("Signed out.")).toHaveCount(0);
  await expect(page.getByRole("form", { name: "Log in" })).toHaveCount(0);

  // The same step tries again, and this time the server ends the session.
  await page.unroute("**/api/v1/auth/logout");
  await signOut.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText("Signed out.")).toBeVisible();
});
