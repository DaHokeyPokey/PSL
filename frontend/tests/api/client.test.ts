import { afterEach, describe, expect, it, vi } from "vitest";

import { apiDownload, apiFetch } from "../../src/api/client";
import { withNodeBlob } from "../nodeBlob";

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

    await expect(apiFetch<{ ok: boolean }>("/auth/me")).resolves.toEqual({ ok: true });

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
      kind: "authorization",
      userMessage: "You do not have access to that PSL area.",
      code: "permission_required",
      error: {
        code: "permission_required",
        message: "Permission required."
      }
    });
  });

  it("normalizes validation errors while preserving structured details", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            code: "validation_error",
            message: "Request validation failed.",
            details: [{ loc: ["body", "username"], msg: "Required.", type: "missing" }]
          }
        },
        { status: 422 }
      )
    ) as unknown as typeof fetch;

    await expect(apiFetch("/auth/register")).rejects.toMatchObject({
      status: 422,
      kind: "validation",
      userMessage: "Check the highlighted fields and try again.",
      error: {
        code: "validation_error",
        message: "Request validation failed.",
        details: [{ loc: ["body", "username"], msg: "Required.", type: "missing" }]
      }
    });
  });

  it("shows the server's own message for a rule refusal sent as a 422", async () => {
    const message = "Regular-season results can't change once the playoff bracket is published.";
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "regular_season_result_locked", message } }, { status: 422 })
    ) as unknown as typeof fetch;

    await expect(apiFetch("/seasons/season-1/matches/match-1/result/resolve")).rejects.toMatchObject({
      status: 422,
      kind: "structured",
      userMessage: message,
      code: "regular_season_result_locked"
    });
  });

  it("treats a 401 as a sign-in problem by its status, whatever its code", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        { error: { code: "unauthenticated", message: "Authentication required." } },
        { status: 401 }
      )
    ) as unknown as typeof fetch;

    await expect(apiFetch("/auth/me")).rejects.toMatchObject({
      status: 401,
      kind: "authentication",
      userMessage: "Please sign in to continue."
    });
  });

  it("preserves safe structured messages for non-server API errors", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        { error: { code: "season_not_found", message: "Season not found." } },
        { status: 404 }
      )
    ) as unknown as typeof fetch;

    await expect(apiFetch("/seasons/missing")).rejects.toMatchObject({
      status: 404,
      kind: "structured",
      userMessage: "Season not found.",
      code: "season_not_found",
      error: { code: "season_not_found", message: "Season not found." }
    });
  });

  it("uses neutral messaging for unexpected server failures", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        { error: { code: "internal_error", message: "Internal server error." } },
        { status: 500 }
      )
    ) as unknown as typeof fetch;

    await expect(apiFetch("/profile/me")).rejects.toMatchObject({
      status: 500,
      kind: "server",
      userMessage: "The request could not be completed. Please try again."
    });
  });

  it("normalizes unreachable network failures without session wording", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    await expect(apiFetch("/cards/search")).rejects.toMatchObject({
      status: null,
      kind: "network",
      userMessage: "The request could not be completed. Please try again."
    });
  });

  it("normalizes aborted requests as timeouts", async () => {
    const abortError = new Error("The operation was aborted.");
    abortError.name = "AbortError";
    globalThis.fetch = vi.fn(async () => {
      throw abortError;
    }) as unknown as typeof fetch;

    await expect(apiFetch("/cards/search")).rejects.toMatchObject({
      status: null,
      kind: "timeout",
      userMessage: "The request could not be completed. Please try again."
    });
  });

  it("normalizes network failures while reading a response body", async () => {
    const response = {
      headers: { get: () => "application/json" },
      json: vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
      ok: true,
      status: 200
    } as unknown as Response;
    globalThis.fetch = vi.fn(async () => response) as unknown as typeof fetch;

    await expect(apiFetch("/cards/search")).rejects.toMatchObject({
      status: 200,
      kind: "network",
      userMessage: "The request could not be completed. Please try again."
    });
  });

  it("normalizes aborts while reading a response body as timeouts", async () => {
    const abortError = new Error("The operation was aborted.");
    abortError.name = "AbortError";
    const response = {
      headers: { get: () => "application/json" },
      json: vi.fn(async () => {
        throw abortError;
      }),
      ok: true,
      status: 200
    } as unknown as Response;
    globalThis.fetch = vi.fn(async () => response) as unknown as typeof fetch;

    await expect(apiFetch("/cards/search")).rejects.toMatchObject({
      status: 200,
      kind: "timeout",
      userMessage: "The request could not be completed. Please try again."
    });
  });

  it("keeps malformed response failures neutral", async () => {
    const response = {
      headers: { get: () => "application/json" },
      json: vi.fn(async () => {
        throw new SyntaxError("Unexpected token");
      }),
      ok: true,
      status: 200
    } as unknown as Response;
    globalThis.fetch = vi.fn(async () => response) as unknown as typeof fetch;

    await expect(apiFetch("/cards/search")).rejects.toMatchObject({
      status: 200,
      kind: "unknown",
      userMessage: "The request could not be completed. Please try again."
    });
  });
});

// fetch's Blob depends on Node: Node 22 (CI's .nvmrc) returns Node's own, which has text() but
// jsdom's FileReader refuses; later Node returns jsdom's, which has no text() but FileReader reads.
function readBlob(blob: Blob): Promise<string> {
  if ("text" in blob) {
    return blob.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

describe("apiDownload (#274)", () => {
  it.each([
    ["this runtime's Blob", (response: Response) => response],
    ["Node's Blob", (response: Response) => withNodeBlob(response, "Quantity,Name\n")]
  ])("returns a file and its attachment name from a credentialed /api/v1 request (%s)", async (_, blobKind) => {
    const fetchMock = vi.fn(async () =>
      blobKind(
        new Response("Quantity,Name\n", {
          headers: {
            "Content-Disposition": 'attachment; filename="psl-vault.csv"',
            "Content-Type": "text/csv; charset=utf-8"
          }
        })
      )
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const file = await apiDownload("/profile/me/vault/download?format=csv");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/profile/me/vault/download?format=csv",
      expect.objectContaining({ credentials: "include" })
    );
    expect(file.filename).toBe("psl-vault.csv");
    expect(await readBlob(file.blob)).toBe("Quantity,Name\n");
  });

  it("throws the server's error envelope with its own message, as apiFetch does", async () => {
    const message = "Too many exports. Wait a minute and try again.";
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "export_rate_limit_exceeded", message } }, { status: 429 })
    ) as unknown as typeof fetch;

    await expect(apiDownload("/profile/me/vault/download?format=csv")).rejects.toMatchObject({
      code: "export_rate_limit_exceeded",
      kind: "structured",
      status: 429,
      userMessage: message
    });
  });

  it("normalizes unreachable network failures like apiFetch", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    await expect(apiDownload("/profile/me/vault/download?format=csv")).rejects.toMatchObject({
      kind: "network",
      status: null
    });
  });
});
