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

function verifiedUserResponse(roles: string[] = ["user"]): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: "Planeswalker",
      email_verified: true,
      disabled: false,
      global_roles: roles
    }
  });
}

function cardSearchResponse(): Response {
  return jsonResponse({
    items: [
      {
        id: "card-1",
        name: "Lightning Bolt",
        set: {
          id: "set-1",
          code: "m11",
          name: "Magic 2011",
          released_at: "2010-07-16"
        },
        collector_number: "149",
        rarity: "common",
        mana_cost: "{R}",
        cmc: "1",
        type_line: "Instant",
        oracle_text: "Lightning Bolt deals 3 damage to any target.",
        power: null,
        toughness: null,
        colors: ["R"],
        color_identity: ["R"],
        keywords: [],
        layout: "normal",
        image_uris: { normal: "https://cards.scryfall.io/normal/front/test.jpg" },
        finishes: ["nonfoil"]
      }
    ],
    pagination: { limit: 25, offset: 0, has_more: false }
  });
}

function syncStatusResponse(status = "succeeded"): Response {
  return jsonResponse({
    is_running: false,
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

describe("Admin sync and card search routes", () => {
  it("lets authenticated users search global cards", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(cardSearchResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/cards");

    await user.type(await screen.findByLabelText("Card name"), "Lightning Bolt");
    await user.type(screen.getByLabelText("Set"), "m11");
    await user.click(screen.getByRole("checkbox", { name: "Red" }));
    await user.selectOptions(screen.getByLabelText("Rarity"), "common");
    await user.type(screen.getByLabelText("Total mana value"), "1");
    await user.click(screen.getByRole("button", { name: "Search cards" }));

    await waitFor(() => {
      expect(screen.getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    });
    expect(screen.queryByText("Lightning Bolt deals 3 damage to any target.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "View details for Lightning Bolt" }));
    expect(screen.getByRole("dialog", { name: "Lightning Bolt details" })).toBeTruthy();
    expect(screen.getByText("Lightning Bolt deals 3 damage to any target.")).toBeTruthy();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/cards/search?q=Lightning+Bolt&set=m11&colors=R&rarity=common&mana_value=1&limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("shows Admin sync status and triggers manual sync for Admin users", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["admin"]))
      .mockResolvedValueOnce(syncStatusResponse())
      .mockResolvedValueOnce(syncRunResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/admin/scryfall-sync");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Scryfall sync" })).toBeTruthy();
    });
    expect(await screen.findByText("succeeded")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Run sync" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/admin/scryfall-sync",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(screen.getByText("8 cards seen")).toBeTruthy();
  });

  it("does not expose Admin sync controls to non-Admin users", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(verifiedUserResponse(["user"]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    await waitFor(() => {
      expect(screen.getByText("Admin access required.")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Run sync" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
