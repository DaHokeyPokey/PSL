import { readFileSync } from "node:fs";

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;
const appStyles = readFileSync("src/styles/app.css", "utf-8");
const normalizedAppStyles = appStyles.replace(/\r\n/g, "\n");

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
    status: "draft",
    selected_set: { id: "set-1", code: "fdn", name: "Foundations" },
    selected_set_id: "set-1",
    secondary_selected_set: null,
    secondary_selected_set_id: null,
    season_start_date: "2026-06-06",
    week_start_day: "saturday",
    business_timezone: "America/New_York",
    season_end_date: "2026-08-29",
    playoff_start_date: "2026-09-05",
    playoff_end_date: "2026-09-12",
    playoff_slots: 4,
    participant_limit: 8,
    deck_minimum_size: 40,
    initial_pack_count: 6,
    season_pack_count: 15,
    secondary_season_pack_count: 0,
    include_commissioner_as_member: true,
    max_copies_per_card: null,
    active_participant_count: 1,
    pending_invite_count: 0,
    current_user_role: "commissioner",
    user_is_participant: true,
    user_has_pending_invite: false,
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
    const includeCommissioner = screen.getByLabelText("Include Commissioner as Member") as HTMLInputElement;
    expect(includeCommissioner.checked).toBe(true);
    fireEvent.click(includeCommissioner);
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
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/seasons",
      expect.objectContaining({
        body: expect.stringContaining("\"include_commissioner_as_member\":false"),
        method: "POST"
      })
    );
    expect(screen.getByText("Draft saved.")).toBeTruthy();
  });

  it("reloads and updates a saved season draft from the Create a Season form", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]))
      .mockResolvedValueOnce(seasonEnvelope({ name: "Saturday Sealed", season_pack_count: 14 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.value).toBe("");
    });
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    const seasonName = screen.getByLabelText("Season name") as HTMLInputElement;
    const initialPackCount = screen.getByLabelText("Initial pack count") as HTMLInputElement;
    const seasonPackCount = screen.getByLabelText("Season packs") as HTMLInputElement;

    expect(seasonName.value).toBe("Friday Sealed");
    expect(initialPackCount.value).toBe("6");
    expect(seasonPackCount.value).toBe("15");

    fireEvent.change(seasonName, { target: { value: "Saturday Sealed" } });
    fireEvent.change(seasonPackCount, { target: { value: "14" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        "/api/v1/seasons/season-1/settings",
        expect.objectContaining({
          body: expect.stringContaining("\"season_pack_count\":14"),
          method: "PUT"
        })
      );
    });
    expect(screen.getByText("Draft saved.")).toBeTruthy();
  });

  it("marks publish-required fields and saves before publishing complete season drafts", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]))
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]))
      .mockResolvedValueOnce(seasonEnvelope({ name: "Friday Sealed" }))
      .mockResolvedValueOnce(seasonEnvelope({
        lifecycle_phase: "scheduled",
        status: "scheduled"
      }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { container } = renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.value).toBe("");
    });

    const saveAndPublish = screen.getByRole("button", { name: "Save and publish" }) as HTMLButtonElement;
    expect(saveAndPublish.disabled).toBe(true);
    expect(container.querySelectorAll(".psl-create-season-required-marker").length).toBe(7);

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(saveAndPublish.disabled).toBe(false);

    fireEvent.click(saveAndPublish);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        "/api/v1/seasons/season-1/settings",
        expect.objectContaining({ method: "PUT" })
      );
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/v1/seasons/season-1/publish",
      expect.objectContaining({ method: "POST" })
    );
    expect(screen.getByText("Season published.")).toBeTruthy();
    expect(screen.getByLabelText("Saved drafts")).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Friday Sealed" })).toBeNull();
  });

  it("clears unsaved Create a Season form edits after site confirmation without deleting drafts", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.value).toBe("");
    });

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    const seasonName = screen.getByLabelText("Season name") as HTMLInputElement;
    fireEvent.change(seasonName, { target: { value: "Changed Draft Name" } });

    fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
    const firstDialog = screen.getByRole("dialog", { name: "Clear draft form" });
    expect(within(firstDialog).getByText("Discard unsaved changes to this draft form?")).toBeTruthy();
    fireEvent.click(within(firstDialog).getByRole("button", { name: "Cancel" }));
    expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe("Changed Draft Name");

    fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
    const confirmedDialog = screen.getByRole("dialog", { name: "Clear draft form" });
    fireEvent.click(within(confirmedDialog).getByRole("button", { name: "Clear draft" }));

    expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe("");
    expect(screen.queryByText("Editing draft: Friday Sealed")).toBeNull();
    expect(screen.getByLabelText("Saved drafts")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("loads and deletes saved drafts from a dropdown with site confirmation", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.value).toBe("");
    });
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));

    const seasonName = screen.getByLabelText("Season name") as HTMLInputElement;
    expect(seasonName.value).toBe("Friday Sealed");
    expect(screen.queryByLabelText("Visibility")).toBeNull();
    expect(screen.queryByLabelText("Description")).toBeNull();
    expect(screen.queryByLabelText("Join policy")).toBeNull();

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Friday Sealed" });
    expect(within(dialog).getByText("Are you sure you want to delete this season draft?")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Delete Friday Sealed" })).toBeNull();

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const confirmedDialog = screen.getByRole("dialog", { name: "Delete Friday Sealed" });
    fireEvent.click(within(confirmedDialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        "/api/v1/seasons/season-1/draft",
        expect.objectContaining({ method: "DELETE" })
      );
    });
    expect(screen.getByText("Draft deleted.")).toBeTruthy();
    expect(screen.getByLabelText("Saved drafts")).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Friday Sealed" })).toBeNull();
  });

  it("cleans the Create a Season form controls and clears after saving drafts", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]))
      .mockResolvedValueOnce(seasonEnvelope({ name: "Saturday Sealed" }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.value).toBe("");
    });

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));

    expect(savedDrafts.value).toBe("");
    expect(screen.getByText("Editing draft: Friday Sealed")).toBeTruthy();
    expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe("Friday Sealed");
    expect(screen.queryByLabelText("Business timezone")).toBeNull();

    const participantLimit = screen.getByLabelText("Participant limit") as HTMLSelectElement;
    expect(participantLimit.tagName).toBe("SELECT");
    expect(Array.from(participantLimit.options).map((option) => option.value)).toEqual([
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
      "11",
      "12"
    ]);
    expect(Array.from((screen.getByLabelText("Deck minimum size") as HTMLSelectElement).options).map(
      (option) => option.value
    )).toEqual(["40", "60", "100"]);
    expect(Array.from((screen.getByLabelText("Max copies per card") as HTMLSelectElement).options).map(
      (option) => option.value
    )).toEqual(["", "1", "2", "3", "4"]);
    expect(Array.from((screen.getByLabelText("Initial pack count") as HTMLSelectElement).options).map(
      (option) => option.value
    )).toEqual(["6", "7", "8", "9", "10"]);
    expect(Array.from((screen.getByLabelText("Season packs") as HTMLSelectElement).options).map(
      (option) => option.value
    )).toEqual(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15"]);

    expect(screen.getByLabelText("Primary deck set")).toBeTruthy();
    expect(screen.getByLabelText("Secondary deck set")).toBeTruthy();
    expect((screen.getByLabelText("Secondary season packs") as HTMLSelectElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        "/api/v1/seasons/season-1/settings",
        expect.objectContaining({ method: "PUT" })
      );
    });
    expect(screen.getByText("Draft saved.")).toBeTruthy();
    expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe("");
    expect(screen.queryByText("Editing draft: Saturday Sealed")).toBeNull();
  });

  it("uses site-style Create a Season draft actions, set dropdowns, and shared row-grid alignment", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.value).toBe("");
    });

    expect(screen.getByRole("button", { name: "Load" }).className).toContain(
      "psl-create-season-draft-action-button"
    );
    expect(screen.getByRole("button", { name: "Load" }).className).toContain(
      "psl-vault-action-button"
    );
    expect(screen.getByRole("button", { name: "Delete" }).className).toContain(
      "psl-create-season-draft-action-button"
    );
    expect(screen.getByRole("button", { name: "Delete" }).className).toContain(
      "psl-vault-action-button"
    );

    const primarySetPicker = screen.getByLabelText("Primary deck set");
    const secondarySetPicker = screen.getByLabelText("Secondary deck set");
    expect(primarySetPicker.tagName).toBe("BUTTON");
    expect(secondarySetPicker.tagName).toBe("BUTTON");
    expect(primarySetPicker.textContent).toContain("Select set");
    expect(secondarySetPicker.textContent).toContain("Select set");
    expect(screen.queryByRole("button", { name: /search sets/i })).toBeNull();

    const seasonName = screen.getByLabelText("Season name");
    const participantLimit = screen.getByLabelText("Participant limit");
    const includeCommissioner = screen.getByLabelText("Include Commissioner as Member");
    const seasonStartDate = screen.getByLabelText("Season start date");
    const weekStartsOn = screen.getByLabelText("Week starts on");
    const deckMinimumSize = screen.getByLabelText("Deck minimum size");
    const seasonPacks = screen.getByLabelText("Season packs");
    const secondarySeasonPacks = screen.getByLabelText("Secondary season packs");
    const playoffStartDate = screen.getByLabelText("Playoff start date");
    const playoffSlots = screen.getByLabelText("Playoff slots");

    expect(seasonName.closest(".psl-create-season-row-grid")).not.toBeNull();
    expect(seasonName.closest(".psl-create-season-span-6")).not.toBeNull();
    expect(participantLimit.closest(".psl-create-season-span-3")).not.toBeNull();
    expect(includeCommissioner.closest(".psl-create-season-span-3")).not.toBeNull();
    expect(primarySetPicker.closest(".psl-create-season-row-grid")).not.toBeNull();
    expect(primarySetPicker.closest(".psl-create-season-set-grid")).not.toBeNull();
    expect(primarySetPicker.closest(".psl-create-season-span-6")).not.toBeNull();
    expect(secondarySetPicker.closest(".psl-create-season-span-6")).not.toBeNull();
    expect(seasonStartDate.closest(".psl-create-season-span-4")).not.toBeNull();
    expect(weekStartsOn.closest(".psl-create-season-three-column-grid")).not.toBeNull();
    expect(weekStartsOn.closest(".psl-create-season-span-4")).not.toBeNull();
    expect(deckMinimumSize.closest(".psl-create-season-span-3")).not.toBeNull();
    expect(seasonPacks.closest(".psl-create-season-span-3")).not.toBeNull();
    expect(secondarySeasonPacks.closest(".psl-create-season-span-3")).not.toBeNull();
    expect(playoffStartDate.closest(".psl-create-season-span-4")).not.toBeNull();
    expect(playoffSlots.closest(".psl-create-season-three-column-grid")).not.toBeNull();
    expect(playoffSlots.closest(".psl-create-season-span-4")).not.toBeNull();
    expect(normalizedAppStyles).toContain(".psl-create-season-row-grid {\n  display: grid;\n  grid-template-columns: repeat(12, minmax(0, 1fr));");
    expect(normalizedAppStyles).toContain(".psl-create-season-span-3 {");
    expect(normalizedAppStyles).toContain(".psl-create-season-span-4 {");
    expect(normalizedAppStyles).toContain(".psl-create-season-span-6 {");
    expect(normalizedAppStyles).toContain(".psl-create-season-toggle-control {");
    expect(normalizedAppStyles).toContain(".button.psl-create-season-draft-action-button {");
  });
});
