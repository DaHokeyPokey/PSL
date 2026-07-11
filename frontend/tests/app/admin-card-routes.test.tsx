import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(
  roles: string[] = ["member"],
  permissions: string[] = []
): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: "Planeswalker",
      email_verified: true,
      disabled: false,
      roles,
      permissions
    }
  });
}

function syncStatusResponse(status = "succeeded"): Response {
  return jsonResponse({
    is_running: false,
    sync_mode: "manual",
    latest_run: {
      id: "run-1",
      status,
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
  });
}

function syncRunResponse(): Response {
  return jsonResponse({
    run: {
      id: "run-2",
      status: "succeeded",
      started_at: "2026-05-25T13:00:00Z",
      finished_at: "2026-05-25T13:03:00Z",
      sets_seen_count: 3,
      sets_upserted_count: 3,
      sets_failed_count: 0,
      cards_seen_count: 8,
      cards_upserted_count: 8,
      cards_failed_count: 0,
      safe_error_summary: null
    }
  });
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("Admin sync routes", () => {
  it("announces loading without presenting a false empty sync history", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["member"], ["scryfall_sync.read"]))
      .mockImplementationOnce(() => new Promise<Response>(() => undefined));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    expect(await screen.findByRole("status", { name: "Loading Scryfall sync status" })).toBeTruthy();
    expect(screen.queryByText("No recorded sync runs")).toBeNull();
  });

  it("shows Admin sync status and triggers manual sync for users with Scryfall write permission", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["member"], ["scryfall_sync.write"]))
      .mockResolvedValueOnce(syncStatusResponse())
      .mockResolvedValueOnce(syncRunResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/admin/scryfall-sync");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Scryfall sync" })).toBeTruthy();
    });
    expect(await screen.findAllByText("Succeeded")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Run sync" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/admin/scryfall-sync",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(screen.getByText("8 cards seen")).toBeTruthy();
  });

  it("loads Scryfall status but disables manual sync for users with read-only permission", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["member"], ["scryfall_sync.read"]))
      .mockResolvedValueOnce(syncStatusResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Scryfall sync" })).toBeTruthy();
    });
    expect(await screen.findAllByText("Succeeded")).toHaveLength(2);
    expect((screen.getByRole("button", { name: "Run sync" }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not load Admin sync data for users without Scryfall sync permission", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(verifiedUserResponse(["member"]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    await waitFor(() => {
      expect(screen.getByText("You do not have permission to view this page.")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Run sync" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
