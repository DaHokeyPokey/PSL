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
    const fetchMock = vi.fn().mockResolvedValue(verifiedUserResponse(["season_settings.write"]));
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
  });

  it("routes directly to the Create a Season Commissioner page", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    expect(await screen.findByRole("heading", { name: "Create a Season" })).toBeTruthy();

    const portalSections = screen.getByLabelText("Commissioner portal sections");
    expect(
      within(portalSections).getByRole("button", { name: "Create a Season" }).getAttribute("aria-pressed")
    ).toBe("true");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
