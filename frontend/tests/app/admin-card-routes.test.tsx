import { MemoryDataRouter } from "../dataRouter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep, findStepDialog } from "../confirmStep";
import { headingProblems } from "../headings";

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
  return jsonResponse(syncStatusBody(status));
}

function syncStatusBody(status = "succeeded") {
  return {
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
  };
}

function runningSyncStatusResponse(): Response {
  return jsonResponse({ ...syncStatusBody(), is_running: true });
}

function finishedSyncStatusResponse(): Response {
  return jsonResponse({
    is_running: false,
    sync_mode: "manual",
    latest_run: {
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
    <MemoryDataRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  vi.useRealTimers();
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
    expect(document.querySelector(".psl-admin-sync-mode")).toBeNull();
  });

  it("says the status is unavailable and blocks a sync when the first load fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["member"], ["scryfall_sync.write"]))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    expect((await screen.findByRole("alert")).textContent).toBe(
      "We could not load Scryfall sync status."
    );
    expect(screen.getByText("Status unavailable")).toBeTruthy();
    expect(screen.queryByText("Ready")).toBeNull();
    expect((screen.getByRole("button", { name: "Run sync" }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(screen.queryByText("No recorded sync runs")).toBeNull();
    expect(document.querySelector(".psl-admin-sync-mode")).toBeNull();
    expect(screen.queryByText(/already running/)).toBeNull();
  });

  it("shows no disabled reason when a sync can be started", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["member"], ["scryfall_sync.write"]))
      .mockResolvedValueOnce(syncStatusResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    expect(await screen.findByText("Ready")).toBeTruthy();
    // The mode in its own label, in plain words (#712).
    expect(document.querySelector(".psl-admin-sync-mode")?.textContent).toBe("Manual: runs only from this button");
    expect(screen.queryByText(/already running/)).toBeNull();
    expect(screen.queryByText(/You can view sync status/)).toBeNull();
    const button = screen.getByRole("button", { name: "Run sync" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.hasAttribute("aria-describedby")).toBe(false);
  });

  it("explains the disabled button while a sync is running", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["member"], ["scryfall_sync.write"]))
      .mockResolvedValueOnce(runningSyncStatusResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    expect(await screen.findByText("Sync running")).toBeTruthy();
    const button = screen.getByRole("button", {
      description: "A sync is already running.",
      name: "Run sync"
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("starts a background sync and checks status until the run finishes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const statusResponses = [
      syncStatusResponse(),
      runningSyncStatusResponse(),
      finishedSyncStatusResponse()
    ];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["member"], ["scryfall_sync.write"]));
      }
      if (init?.method === "POST") {
        return Promise.resolve(new Response(null, { status: 202 }));
      }
      return Promise.resolve(statusResponses.shift() ?? finishedSyncStatusResponse());
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    renderAt("/admin/scryfall-sync");

    expect(await screen.findAllByText("Succeeded")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Run sync" }));
    // Starting a sync confirms first (#361).
    const dialog = await findStepDialog("Run sync");
    expect(dialog.textContent).toContain("Start a Scryfall card sync now? It runs in the background.");
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/admin/scryfall-sync", expect.objectContaining({ method: "POST" }));
    await confirmStep(user, "Run sync");
    expect(await screen.findByText("Card sync started.")).toBeTruthy();

    expect(await screen.findByText("Sync running")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/scryfall-sync",
      expect.objectContaining({ method: "POST" })
    );
    expect((screen.getByRole("button", { name: "Run sync" }) as HTMLButtonElement).disabled).toBe(
      true
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByText("Sync running")).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    // Cards seen · updated · failed (#712).
    expect(await screen.findByText("8 · 8 · 0")).toBeTruthy();
    expect(screen.getByText("Ready")).toBeTruthy();
  });

  it("keeps checking sync status after a failed check and clears the error", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const statusResults: Array<() => Promise<Response>> = [
      () => Promise.resolve(syncStatusResponse()),
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => Promise.resolve(finishedSyncStatusResponse())
    ];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["member"], ["scryfall_sync.write"]));
      }
      if (init?.method === "POST") {
        return Promise.resolve(new Response(null, { status: 202 }));
      }
      return (statusResults.shift() ?? (() => Promise.resolve(finishedSyncStatusResponse())))();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    renderAt("/admin/scryfall-sync");

    expect(await screen.findAllByText("Succeeded")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Run sync" }));
    await confirmStep(user, "Run sync");
    expect(await screen.findByText("Sync running")).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByText("We could not load Scryfall sync status.")).toBeTruthy();
    expect(screen.getByText("Sync running")).toBeTruthy();
    expect(screen.getByText("5 · 5 · 0")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Run sync" }) as HTMLButtonElement).disabled).toBe(
      true
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(await screen.findByText("8 · 8 · 0")).toBeTruthy();
    expect(screen.getByText("Ready")).toBeTruthy();
    expect(screen.queryByText("We could not load Scryfall sync status.")).toBeNull();
  });

  it.each([
    // Idle: only the missing permission can disable the button.
    { statusResponse: syncStatusResponse, title: "Ready" },
    // Running: the permission reason wins over the "already running" one.
    { statusResponse: runningSyncStatusResponse, title: "Sync running" }
  ])("disables manual sync for read-only users when the title is $title", async ({ statusResponse, title }) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["member"], ["scryfall_sync.read"]))
      .mockResolvedValueOnce(statusResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Scryfall sync" })).toBeTruthy();
    });
    expect(await screen.findAllByText("Succeeded")).toHaveLength(1);
    expect(screen.getByText("May 25, 2026, 8:00 AM EDT · finished 8:02 AM")).toBeTruthy();
    expect(screen.getByText(title)).toBeTruthy();
    const button = screen.getByRole("button", {
      description: "You can view sync status but not start a sync.",
      name: "Run sync"
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.queryByText(/already running/)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    { text: "Succeeded", latestRun: syncStatusBody().latest_run },
    { text: "No recorded sync runs", latestRun: null }
  ])("puts the 'Latest run' heading under the section's, with '$text' (#719)", async ({ text, latestRun }) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["admin"]))
      .mockResolvedValueOnce(jsonResponse({ ...syncStatusBody(), latest_run: latestRun }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    // The section's heading, the panel's state, then the run (#712).
    const heading = await screen.findByRole("heading", { level: 4, name: "Latest run" });
    expect(heading.parentElement?.textContent).toContain(text);
    expect(screen.getAllByRole("heading", { level: 2 }).map((item) => item.textContent)).toEqual(["Scryfall sync"]);
    expect(screen.getAllByRole("heading", { level: 3 }).map((item) => item.textContent)).toEqual(["Ready"]);
    expect(headingProblems()).toEqual([]);
  });

  it.each([
    ["succeeded", "Succeeded", "is-done"],
    ["failed", "Failed", "is-bad"]
  ])("shows the status of a %s run once, on its badge (#718)", async (status, label, tone) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["admin"]))
      .mockResolvedValueOnce(syncStatusResponse(status));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    const heading = await screen.findByRole("heading", { level: 4, name: "Latest run" });
    const labels = screen.getAllByText(label);
    expect(labels).toHaveLength(1);
    expect(labels[0].className).toBe(`psl-season-status is-flat ${tone}`);
    expect(heading.nextElementSibling?.firstElementChild).toBe(labels[0]);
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
