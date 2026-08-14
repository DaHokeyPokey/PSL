import { expect, test } from "@playwright/test";

test("unauthenticated shell and deep links land on login without console errors", async ({
  page
}) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().includes("Failed to load resource: the server responded with a status of 401")
    ) {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("form", { name: "Log in" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Log in" })).toHaveCSS("display", "inline-flex");

  await page.goto("/vault");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("form", { name: "Log in" })).toBeVisible();

  expect(errors).toEqual([]);
});
