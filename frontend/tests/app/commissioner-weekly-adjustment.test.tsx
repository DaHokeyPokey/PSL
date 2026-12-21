import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { confirmStep, findStepDialog } from "../confirmStep";
import { MemoryDataRouter } from "../dataRouter";
import { AppRoutes } from "../../src/routes/AppRoutes";

// Manage season → Card pool corrections → Adjust a Weekly Add (#731), on the existing
// POST /seasons/{id}/card-pool/weekly-adjustments. Setup follows commissioner-portal-routes.test.tsx.

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" }, ...init });
}

const helpfulHunter = {
  id: "card-1",
  name: "Helpful Hunter",
  set: { id: "set-1", code: "fdn", name: "Foundations", released_at: "2024-11-15" },
  collector_number: "16",
  rarity: "common",
  mana_cost: "{1}{W}",
  cmc: "2",
  type_line: "Creature - Cat",
  oracle_text: "When Helpful Hunter enters, gain 1 life.",
  image_uris: { small: "https://cards.scryfall.io/small/front/test.jpg" }
};

function seasonResponse(overrides: Record<string, unknown>): Response {
  return jsonResponse({
    season: {
      id: "season-1",
      name: "Friday Sealed",
      status: "active",
      selected_set: { id: "set-1", code: "fdn", name: "Foundations" },
      selected_set_id: "set-1",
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
      active_participant_count: 2,
      pending_invite_count: 0,
      current_user_role: "commissioner",
      user_is_participant: true,
      user_has_pending_invite: false,
      lifecycle_phase: "regular_season",
      can_publish: false,
      publish_blockers: [],
      can_archive: false,
      auto_archive_due_at: null,
      // Stored week 3 is Week 2: Pre-Week 1, Week 1 and Week 2 have opened.
      weekly_add_current_week: 3,
      ...overrides
    }
  });
}

function participantsResponse(): Response {
  const participant = (id: string, username: string, displayName: string, role: string) => ({
    id: `participant-${id}`,
    user: { id, username, display_name: displayName },
    role,
    status: "active",
    joined_via: "invite_acceptance",
    joined_at: "2026-05-25T12:00:00Z",
    removed_at: null,
    available_actions: []
  });
  return jsonResponse({
    items: [
      participant("user-1", "commish", "Commissioner", "commissioner"),
      participant("user-2", "member", "Member", "member")
    ],
    pending_invites: [],
    capabilities: { can_invite_users: true, can_remove_participants: true },
    pagination: { limit: 50, offset: 0, has_more: false }
  });
}

function poolEntry(finish: string, quantity: number): Record<string, unknown> {
  return {
    id: `entry-card-1-${finish}`,
    season_id: "season-1",
    owner_user_id: "user-2",
    card: helpfulHunter,
    finish,
    quantity,
    updated_at: "2026-05-25T12:00:00Z",
    included_basic_land: false
  };
}

// A small server: the Member's pool holds what the adjustments added; `adjust` answers each adjustment first.
function fetchMock({
  adjust,
  roles = ["member"],
  season = {}
}: {
  adjust?: () => Response | undefined;
  roles?: string[];
  season?: Record<string, unknown>;
} = {}) {
  const pool: Record<string, number> = {};
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path === "/api/v1/auth/me") {
      return jsonResponse({
        user: {
          id: "user-1",
          email: "commissioner@example.test",
          username: "commish",
          display_name: "Commissioner",
          email_verified: true,
          disabled: false,
          roles,
          permissions: ["season_settings.write", "season_vault.write"]
        }
      });
    }
    if (path === "/api/v1/seasons/season-1" && method === "GET") {
      return seasonResponse(season);
    }
    if (path.startsWith("/api/v1/seasons/season-1/participants") && method === "GET") {
      return participantsResponse();
    }
    if (path.startsWith("/api/v1/seasons/season-1/selected-set/cards")) {
      return jsonResponse({
        items: [
          {
            ...helpfulHunter,
            colors: ["W"],
            color_identity: ["W"],
            keywords: [],
            layout: "normal",
            finishes: ["nonfoil", "foil"]
          }
        ],
        pagination: { limit: 25, offset: 0, has_more: false }
      });
    }
    if (path.startsWith("/api/v1/seasons/season-1/card-pools/") && method === "GET") {
      return jsonResponse({
        pool: {
          season_id: "season-1",
          owner: { id: "user-2", username: "member", display_name: "Member" },
          items: Object.entries(pool).map(([finish, quantity]) => poolEntry(finish, quantity)),
          pagination: { limit: 100, offset: 0, has_more: false }
        }
      });
    }
    if (path === "/api/v1/seasons/season-1/card-pool/weekly-adjustments" && method === "POST") {
      const refusal = adjust?.();
      if (refusal) {
        return refusal;
      }
      const { finish, quantity_delta } = JSON.parse(String(init?.body)) as { finish: string; quantity_delta: number };
      pool[finish] = (pool[finish] ?? 0) + quantity_delta;
      return jsonResponse({ intake: { id: "intake-1" }, entry: poolEntry(finish, pool[finish]) });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
}

function postedAdjustments(mock: ReturnType<typeof fetchMock>): unknown[] {
  return mock.mock.calls
    .filter(([path, init]) => init?.method === "POST" && String(path).endsWith("/card-pool/weekly-adjustments"))
    .map(([, init]) => JSON.parse(String(init?.body)) as unknown);
}

function renderManagePage() {
  render(
    <MemoryDataRouter initialEntries={["/commissioner/seasons/season-1/manage"]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
}

// What a sighted user reads: the text without the screen-reader-only parts.
function visibleText(element: HTMLElement | undefined): string {
  const copy = element?.cloneNode(true) as HTMLElement | undefined;
  copy?.querySelectorAll(".is-sr-only").forEach((hidden) => hidden.remove());
  return copy?.textContent?.trim() ?? "";
}

function visibleLabel(name: string): string {
  return visibleText((screen.getByLabelText(name) as HTMLInputElement | HTMLSelectElement).labels?.[0]);
}

async function openAdjustForMember(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Browse set" }));
  expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
  await user.selectOptions(screen.getByLabelText("Season vault owner"), "user-2");
  await user.click(screen.getByRole("button", { name: "Adjust a Weekly Add" }));
}

describe("Commissioner Adjust a Weekly Add (#731)", () => {
  it("adjusts a player's week through the confirm step, then shows the new total in Correct the pool", async () => {
    const mock = fetchMock();
    globalThis.fetch = mock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openAdjustForMember(user);

    const modes = screen.getByRole("group", { name: "Card pool corrections view" });
    const pressed = (name: string) => within(modes).getByRole("button", { name }).getAttribute("aria-pressed");
    expect(pressed("Adjust a Weekly Add")).toBe("true");
    expect(pressed("Correct the pool")).toBe("false");
    // Adjust mode has no pool quantity box; the opened weeks are offered, the current one first picked.
    expect(screen.queryByRole("button", { name: "Save Helpful Hunter quantity" })).toBeNull();
    const week = screen.getByLabelText("Week") as HTMLSelectElement;
    expect(Array.from(week.options).map((option) => option.textContent)).toEqual(["Pre-Week 1", "Week 1", "Week 2"]);
    expect(week.value).toBe("3");

    const adjust = screen.getByRole("button", { name: "Adjust Helpful Hunter" }) as HTMLButtonElement;
    // A change of 0 adjusts nothing.
    expect(adjust.disabled).toBe(true);
    await user.selectOptions(week, "2");
    await user.selectOptions(screen.getByLabelText("Finish for Helpful Hunter"), "foil");
    await user.type(screen.getByLabelText("Quantity change for Helpful Hunter"), "2");
    expect(adjust.disabled).toBe(false);
    await user.click(adjust);

    const dialog = await findStepDialog("Adjust");
    expect(within(dialog).getByText("Adjust Helpful Hunter (Foil) by +2 in Member's Week 1?")).toBeTruthy();
    expect(postedAdjustments(mock)).toHaveLength(0);
    await confirmStep(user, "Adjust");

    expect(await screen.findByText("Weekly Add adjusted.")).toBeTruthy();
    expect(postedAdjustments(mock)).toEqual([
      { card_printing_id: "card-1", finish: "foil", owner_user_id: "user-2", quantity_delta: 2, week_number: 2 }
    ]);

    // The owner's pool reloaded, so Correct the pool shows the new total.
    await user.click(within(modes).getByRole("button", { name: "Correct the pool" }));
    await user.selectOptions(screen.getByLabelText("Finish for Helpful Hunter"), "foil");
    await waitFor(() =>
      expect((screen.getByLabelText("Quantity for Helpful Hunter") as HTMLInputElement).value).toBe("2")
    );
  });

  it("signs a negative change and keeps the server's refusal in the confirm step", async () => {
    const refusal = "Week 1's Weekly Add has no copies of that card to take out.";
    const mock = fetchMock({
      adjust: () => jsonResponse({ error: { code: "invalid_quantity", message: refusal } }, { status: 422 })
    });
    globalThis.fetch = mock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openAdjustForMember(user);
    await user.type(screen.getByLabelText("Quantity change for Helpful Hunter"), "-1");
    await user.click(screen.getByRole("button", { name: "Adjust Helpful Hunter" }));

    const dialog = await findStepDialog("Adjust");
    expect(within(dialog).getByText("Adjust Helpful Hunter (Nonfoil) by -1 in Member's Week 2?")).toBeTruthy();
    await confirmStep(user, "Adjust");

    expect(await within(await findStepDialog("Adjust")).findByText(refusal)).toBeTruthy();
    expect(screen.queryByText("Weekly Add adjusted.")).toBeNull();
    expect(postedAdjustments(mock)).toEqual([
      { card_printing_id: "card-1", finish: "nonfoil", owner_user_id: "user-2", quantity_delta: -1, week_number: 3 }
    ]);
  });

  // A result card is narrow, so its rows show short words; the card's name stays in each accessible name (round 1).
  it("shows each row's short words and keeps the card's name in every accessible name", async () => {
    globalThis.fetch = fetchMock() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await user.click(await screen.findByRole("button", { name: "Browse set" }));
    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Season vault owner"), "user-2");

    expect(visibleText(screen.getByRole("button", { name: "Save Helpful Hunter quantity" }))).toBe("Save");
    expect(visibleLabel("Finish for Helpful Hunter")).toBe("Finish");
    expect(visibleLabel("Quantity for Helpful Hunter")).toBe("Quantity");

    await user.click(screen.getByRole("button", { name: "Adjust a Weekly Add" }));
    expect(visibleText(screen.getByRole("button", { name: "Adjust Helpful Hunter" }))).toBe("Adjust");
    expect(visibleLabel("Finish for Helpful Hunter")).toBe("Finish");
    expect(visibleLabel("Quantity change for Helpful Hunter")).toBe("Quantity change");
  });

  it("gives no Adjust control for the manager's own pool", async () => {
    globalThis.fetch = fetchMock() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await user.click(await screen.findByRole("button", { name: "Browse set" }));
    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
    // The owner starts as the signed-in commissioner, whose pool changes only through their own Weekly Add.
    await user.click(screen.getByRole("button", { name: "Adjust a Weekly Add" }));

    expect(screen.queryByRole("button", { name: "Adjust Helpful Hunter" })).toBeNull();
  });

  it("shows Adjust a Weekly Add only to users who can manage the season", async () => {
    globalThis.fetch = fetchMock({ season: { current_user_role: "member" } }) as unknown as typeof fetch;

    renderManagePage();

    expect(await screen.findByText("You do not have permission to manage this season.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Adjust a Weekly Add" })).toBeNull();
  });
});
