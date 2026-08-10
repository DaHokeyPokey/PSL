import { expect, test } from "@playwright/test";

type LoadedResource = {
  status: number;
  type: string;
  url: string;
};

const requiredResourceTypes = ["script", "stylesheet", "font", "image"] as const;

function isExpectedUnauthorizedConsoleMessage(message: string): boolean {
  return message.includes("Failed to load resource: the server responded with a status of 401");
}

test("loads built SPA under FastAPI CSP without blocked resources", async ({ page }) => {
  test.skip(
    !process.env.PSL_E2E_BASE_URL,
    "Production browser test requires an externally started FastAPI server.",
  );

  const browserErrors: string[] = [];
  const failedRequests: string[] = [];
  const resources: LoadedResource[] = [];

  page.on("console", (message) => {
    if (
      message.type() === "error" ||
      /content security policy|refused to|blocked/i.test(message.text())
    ) {
      if (!isExpectedUnauthorizedConsoleMessage(message.text())) {
        browserErrors.push(message.text());
      }
    }
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("requestfailed", (request) => {
    failedRequests.push(`${request.resourceType()} ${request.url()} ${request.failure()?.errorText ?? "unknown"}`);
  });
  page.on("response", (response) => {
    const type = response.request().resourceType();
    if (requiredResourceTypes.includes(type as (typeof requiredResourceTypes)[number])) {
      resources.push({ status: response.status(), type, url: response.url() });
    }
  });

  const documentResponse = await page.goto("/", { waitUntil: "networkidle" });
  expect(documentResponse).not.toBeNull();
  expect(documentResponse?.status()).toBe(200);

  const contentSecurityPolicy = documentResponse?.headers()["content-security-policy"] ?? "";
  expect(contentSecurityPolicy).toContain("script-src 'self'");
  expect(contentSecurityPolicy).toContain("style-src 'self'");
  expect(contentSecurityPolicy).toContain("font-src 'self'");
  expect(contentSecurityPolicy).toContain("img-src 'self'");
  expect(contentSecurityPolicy).toContain("https://cards.scryfall.io");
  expect(contentSecurityPolicy).not.toContain("unsafe-eval");

  await expect(page.getByRole("form", { name: "Log in" })).toBeVisible();
  await page.evaluate(async () => document.fonts.ready);

  for (const type of requiredResourceTypes) {
    expect(
      resources.filter((resource) => resource.type === type && resource.status >= 200 && resource.status < 300),
      `${type} resource responses`,
    ).not.toHaveLength(0);
  }
  expect(resources.some((resource) => resource.type === "image" && resource.url.endsWith("/psl-symbol.png"))).toBe(
    true,
  );
  expect(failedRequests).toEqual([]);
  expect(browserErrors).toEqual([]);
});
