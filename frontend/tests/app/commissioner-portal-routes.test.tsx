import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(permissions: string[] = [], roles: string[] = ["member"]): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "commissioner@example.test",
      username: "commish",
      display_name: "Commissioner",
      email_verified: true,
      disabled: false,
      roles,
      permissions
    }
  });
}

function seasonDetail(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "season-1",
    name: "Friday Sealed",
    description: "Weekly sealed season",
    status: "draft",
    visibility: "private",
    selected_set: { id: "set-1", code: "fdn", name: "Foundations" },
    selected_set_id: "set-1",
    season_start_date: "2026-06-06",
    week_start_day: "saturday",
    business_timezone: "America/New_York",
    join_policy: "request_to_join",
    season_end_date: "2026-08-29",
    playoff_start_date: "2026-09-05",
    playoff_end_date: "2026-09-12",
    playoff_slots: 4,
    participant_limit: 8,
    deck_minimum_size: 40,
    initial_pack_count: 6,
    season_pack_count: 15,
    max_copies_per_card: null,
    active_participant_count: 1,
    pending_invite_count: 0,
    pending_join_request_count: 0,
    current_user_role: "commissioner",
    user_is_participant: true,
    user_has_pending_invite: false,
    user_has_pending_join_request: false,
    lifecycle_phase: "draft",
    can_publish: true,
    publish_blockers: [],
    can_archive: false,
    auto_archive_due_at: null,
    ...overrides
  };
}

function seasonEnvelope(overrides: Record<string, unknown> = {}): Response {
  return jsonResponse({ season: seasonDetail(overrides) });
}

function draftListResponse(items: Record<string, unknown>[] = []): Response {
  return jsonResponse({
    items,
    pagination: { limit: 25, offset: 0, has_more: false }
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
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("Commissioner portal routes", () => {
  it("blocks users without Commissioner permissions before loading portal content", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(verifiedUserResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1");

    expect(await screen.findByText("You do not have permission to view this page.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("renders Dashboard as the Commissioner landing action above Create a Season", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const mainNavigation = await screen.findByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("heading", { name: "Commissioner portal" })).toBeTruthy();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const portalSections = screen.getByLabelText("Commissioner portal sections");
    const sidebarActions = within(portalSections).getAllByRole("button");

    expect(sidebarActions.map((action) => action.textContent?.trim())).toEqual([
      "Dashboard",
      "Create a Season",
      "Upcoming Seasons",
      "Current Season",
      "Completed Seasons"
    ]);
    expect(
      within(portalSections).getByRole("button", { name: "Dashboard" }).getAttribute("aria-pressed")
    ).toBe("true");
    for (const actionName of ["Create a Season", "Upcoming Seasons", "Current Season", "Completed Seasons"]) {
      expect(within(portalSections).getByRole("button", { name: actionName }).getAttribute("aria-pressed")).toBe(
        "false"
      );
    }
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeTruthy();
    expect(screen.queryByText("Season setup pending")).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Commissioner sections" })).toBeNull();
    expect(screen.queryByText("Loading Commissioner portal...")).toBeNull();
    expect(screen.queryByText("No current season")).toBeNull();
    expect(screen.queryByText("Friday Sealed")).toBeNull();
  });

  it("opens Create a Season as its own Commissioner page", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(draftListResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    await screen.findByLabelText("Commissioner portal sections");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: "Create a Season" }));

    const createSeasonHeading = await screen.findByRole("heading", { name: "Create a Season" });
    expect(createSeasonHeading).toBeTruthy();

    const portalSections = screen.getByLabelText("Commissioner portal sections");
    expect(
      within(portalSections).getByRole("button", { name: "Dashboard" }).getAttribute("aria-pressed")
    ).toBe("false");
    expect(
      within(portalSections).getByRole("button", { name: "Create a Season" }).getAttribute("aria-pressed")
    ).toBe("true");
    expect(screen.queryByRole("heading", { name: "Dashboard" })).toBeNull();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("routes directly to the Create a Season Commissioner page", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(draftListResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    expect(await screen.findByRole("heading", { name: "Create a Season" })).toBeTruthy();

    const portalSections = screen.getByLabelText("Commissioner portal sections");
    expect(
      within(portalSections).getByRole("button", { name: "Create a Season" }).getAttribute("aria-pressed")
    ).toBe("true");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("saves a new season draft from the Create a Season form", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(draftListResponse())
      .mockResolvedValueOnce(seasonEnvelope({ selected_set: null, selected_set_id: null }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const seasonName = (await screen.findByLabelText("Season name")) as HTMLInputElement;
    fireEvent.change(seasonName, { target: { value: "Friday Sealed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        "/api/v1/seasons",
        expect.objectContaining({
          body: expect.stringContaining("\"initial_pack_count\":6"),
          method: "POST"
        })
      );
    });
    expect(screen.getByText("Draft saved.")).toBeTruthy();
  });

  it("reloads and updates a saved season draft from the Create a Season form", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]))
      .mockResolvedValueOnce(seasonEnvelope({ name: "Saturday Sealed", season_pack_count: 16 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    fireEvent.click(await screen.findByRole("button", { name: "Reload Friday Sealed" }));
    const seasonName = screen.getByLabelText("Season name") as HTMLInputElement;
    const initialPackCount = screen.getByLabelText("Initial pack count") as HTMLInputElement;
    const seasonPackCount = screen.getByLabelText("Season packs") as HTMLInputElement;

    expect(seasonName.value).toBe("Friday Sealed");
    expect(initialPackCount.value).toBe("6");
    expect(seasonPackCount.value).toBe("15");

    fireEvent.change(seasonName, { target: { value: "Saturday Sealed" } });
    fireEvent.change(seasonPackCount, { target: { value: "16" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        "/api/v1/seasons/season-1/settings",
        expect.objectContaining({
          body: expect.stringContaining("\"season_pack_count\":16"),
          method: "PUT"
        })
      );
    });
    expect(screen.getByText("Draft saved.")).toBeTruthy();
  });
});
