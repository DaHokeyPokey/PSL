import { afterEach, describe, expect, it, vi } from "vitest";

import { apiFetch } from "../../src/api/client";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("apiFetch base URL contract", () => {
  it("defaults credentialed requests to the backend /api/v1 prefix", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await apiFetch("/auth/me");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/me",
      expect.objectContaining({
        credentials: "include",
        headers: expect.objectContaining({ Accept: "application/json" })
      })
    );
  });

  it("preserves query strings under the /api/v1 prefix", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ items: [], pagination: {} }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await apiFetch("/cards/search?q=Lightning+Bolt&limit=10&offset=0");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/search?q=Lightning+Bolt&limit=10&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("allows an explicit same-origin API base path", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "/custom-api");
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await apiFetch("/auth/me");

    expect(fetchMock).toHaveBeenCalledWith(
      "/custom-api/auth/me",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("rejects absolute API base URLs before sending credentialed requests", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://unexpected.example/api/v1");
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(apiFetch("/auth/login", { method: "POST" })).rejects.toThrow(
      "VITE_API_BASE_URL must be a same-origin path"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("exposes structured API error envelopes", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            code: "permission_required",
            message: "Permission required.",
            details: { permission: "season_overview.read" }
          }
        },
        { status: 403 }
      )
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(apiFetch("/seasons/season-1")).rejects.toMatchObject({
      status: 403,
      code: "permission_required",
      error: {
        code: "permission_required",
        message: "Permission required."
      }
    });
  });
});
