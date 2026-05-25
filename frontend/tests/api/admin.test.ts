import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScryfallSyncStatus, triggerScryfallSync } from "../../src/api/admin";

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
});

describe("Admin sync API", () => {
  it("loads safe Scryfall sync status from the Admin endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        is_running: false,
        latest_run: {
          id: "run-1",
          status: "succeeded",
          started_at: "2026-05-25T12:00:00Z",
          finished_at: "2026-05-25T12:02:00Z",
          sets_seen_count: 2,
          sets_upserted_count: 2,
          sets_failed_count: 0,
          cards_seen_count: 5,
          cards_upserted_count: 5,
          cards_failed_count: 0,
          safe_error_summary: null
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const status = await loadScryfallSyncStatus();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/scryfall-sync",
      expect.objectContaining({ credentials: "include" })
    );
    expect(status.latestRun?.status).toBe("succeeded");
    expect(status.latestRun?.cardsSeenCount).toBe(5);
  });

  it("triggers the manual Scryfall sync through the Admin endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        run: {
          id: "run-2",
          status: "failed",
          started_at: "2026-05-25T13:00:00Z",
          finished_at: "2026-05-25T13:03:00Z",
          sets_seen_count: 2,
          sets_upserted_count: 1,
          sets_failed_count: 1,
          cards_seen_count: 5,
          cards_upserted_count: 4,
          cards_failed_count: 1,
          safe_error_summary: "Some Scryfall records could not be imported."
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await triggerScryfallSync();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/scryfall-sync",
      expect.objectContaining({
        credentials: "include",
        method: "POST"
      })
    );
    expect(result.run.status).toBe("failed");
    expect(result.run.safeErrorSummary).toBe("Some Scryfall records could not be imported.");
  });
});
