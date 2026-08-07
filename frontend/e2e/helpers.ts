import { expect, type Page } from "@playwright/test";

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
  pending: { email: "psl_pending@example.test", username: "psl_pending" },
} satisfies Record<string, E2EUser>;

export function e2ePassword(): string {
  const password = process.env.PSL_E2E_PASSWORD?.trim();
  if (!password) throw new Error("PSL_E2E_PASSWORD is required for E2E auth tests.");
  return password;
}

export async function loginAs(page: Page, user: E2EUser): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(user.email);
  await page.getByLabel("Password").fill(e2ePassword());
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByRole("navigation", { name: "main navigation" })).toBeVisible();
}
