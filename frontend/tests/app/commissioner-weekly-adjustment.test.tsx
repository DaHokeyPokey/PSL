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

function card(id: string, name: string, set: { id: string; code: string; name: string }) {
  return {
    id,
    name,
    set: { ...set, released_at: "2024-11-15" },
    collector_number: "16",
    rarity: "common",
    mana_cost: "{1}{W}",
    cmc: "2",
    type_line: "Creature - Cat",
    oracle_text: `${name} enters.`,
    image_uris: { small: "https://cards.scryfall.io/small/front/test.jpg" }
  };
}

const foundations = { id: "set-1", code: "fdn", name: "Foundations" };
const duskmourn = { id: "set-2", code: "dsk", name: "Duskmourn" };
const helpfulHunter = card("card-1", "Helpful Hunter", foundations);
// Only in the season's additional set, so only the season-set search finds it.
const fearOfBeingHunted = card("card-3", "Fear of Being Hunted", duskmourn);
// In no season set.
const lightningBolt = card("card-9", "Lightning Bolt", { id: "set-9", code: "lea", name: "Limited Edition Alpha" });
const catalogue = [helpfulHunter, fearOfBeingHunted, lightningBolt];

function seasonResponse(overrides: Record<string, unknown>): Response {
  return jsonResponse({
    season: {
      id: "season-1",
      name: "Friday Sealed",
      status: "active",
      selected_set: foundations,
      selected_set_id: "set-1",
      additional_selected_sets: [duskmourn],
      additional_selected_set_ids: ["set-2"],
      // Four Saturdays from the start to the end: rounds 1-4, so Pre-Week 1 and Weeks 1-4.
      season_start_date: "2026-06-06",
      week_start_day: "saturday",
      business_timezone: "America/New_York",
      season_end_date: "2026-06-27",
      playoff_start_date: "2026-07-04",
      playoff_end_date: "2026-07-11",
      playoff_slots: 4,
      participant_limit: 8,
      deck_minimum_size: 40,
      initial_pack_count: 6,
      season_pack_count: 15,
      secondary_season_pack_count: 0,
      include_commissioner_as_member: true,
      max_copies_per_card: null,
      active_participant_count: 3,
      pending_invite_count: 0,
      current_user_role: "commissioner",
      user_is_participant: true,
      user_has_pending_invite: false,
      lifecycle_phase: "regular_season",
      can_publish: false,
      publish_blockers: [],
      can_archive: false,
      auto_archive_due_at: null,
      // Stored week 3 is Week 2 on the calendar.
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
      participant("user-2", "member", "Member", "member"),
      participant("user-3", "cocommish", "Co-Commissioner", "commissioner")
    ],
    pending_invites: [],
    capabilities: { can_invite_users: true, can_remove_participants: true },
    pagination: { limit: 50, offset: 0, has_more: false }
  });
}

function searchResponse(cards: Record<string, unknown>[]): Response {
  return jsonResponse({
    items: cards.map((item) => ({
      ...item,
      colors: ["W"],
      color_identity: ["W"],
      keywords: [],
      layout: "normal",
      finishes: ["nonfoil", "foil"]
    })),
    pagination: { limit: 25, offset: 0, has_more: false }
  });
}

function poolEntry(cardId: string, finish: string, quantity: number): Record<string, unknown> {
  return {
    id: `entry-${cardId}-${finish}`,
    season_id: "season-1",
    owner_user_id: "user-2",
    card: catalogue.find((item) => item.id === cardId),
    finish,
    quantity,
    updated_at: "2026-05-25T12:00:00Z",
    included_basic_land: false
  };
}

// A small server. The Member's pool holds `pool` ("card-1:foil" → count) plus what each adjustment adds;
// `adjust` answers an adjustment first, and `poolReload` answers the pool reads that follow one.
function fetchMock({
  adjust,
  pool = {},
  poolReload,
  roles = ["member"],
  season = {}
}: {
  adjust?: () => Response | undefined;
  pool?: Record<string, number>;
  poolReload?: () => Response | Promise<Response>;
  roles?: string[];
  season?: Record<string, unknown>;
} = {}) {
  let hasAdjusted = false;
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
      return searchResponse([helpfulHunter]);
    }
    if (path.startsWith("/api/v1/cards/search?")) {
      // The card catalogue: only a sets filter keeps it to the season's sets.
      const sets = new URL(path, "http://psl.test").searchParams.get("sets")?.split(",");
      return searchResponse(catalogue.filter((item) => !sets || sets.includes(item.set.code)));
    }
    if (path.startsWith("/api/v1/seasons/season-1/card-pools/") && method === "GET") {
      if (hasAdjusted && poolReload) {
        return poolReload();
      }
      return jsonResponse({
        pool: {
          season_id: "season-1",
          owner: { id: "user-2", username: "member", display_name: "Member" },
          items: Object.entries(pool).map(([key, quantity]) => {
            const [cardId, finish] = key.split(":");
            return poolEntry(cardId, finish, quantity);
          }),
          pagination: { limit: 100, offset: 0, has_more: false }
        }
      });
    }
    if (path === "/api/v1/seasons/season-1/card-pool/weekly-adjustments" && method === "POST") {
      const refusal = adjust?.();
      if (refusal) {
        return refusal;
      }
      const body = JSON.parse(String(init?.body)) as {
        card_printing_id: string;
        finish: string;
        quantity_delta: number;
      };
      const key = `${body.card_printing_id}:${body.finish}`;
      pool[key] = (pool[key] ?? 0) + body.quantity_delta;
      hasAdjusted = true;
      return jsonResponse({
        intake: { id: "intake-1" },
        entry: poolEntry(body.card_printing_id, body.finish, pool[key])
      });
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

function modeButton(name: "Correct the pool" | "Adjust a Weekly Add"): HTMLElement {
  return within(screen.getByRole("group", { name: "Card pool corrections view" })).getByRole("button", { name });
}

// Adjust mode for an owner, then a browse of the season's sets.
async function openAdjustFor(user: ReturnType<typeof userEvent.setup>, ownerUserId = "user-2") {
  await user.selectOptions(await screen.findByLabelText("Season vault owner"), ownerUserId);
  await user.click(modeButton("Adjust a Weekly Add"));
  // Either name, so each test fails on its own point; the season-set search test checks the name.
  await user.click(screen.getByRole("button", { name: /^Browse sets?$/ }));
  expect(await screen.findByRole("heading", { name: "Helpful Hunter" })).toBeTruthy();
}

async function adjustHelpfulHunterFoilByTwo(user: ReturnType<typeof userEvent.setup>) {
  await user.selectOptions(screen.getByLabelText("Finish for Helpful Hunter"), "foil");
  await user.type(screen.getByLabelText("Quantity change for Helpful Hunter"), "2");
  await user.click(screen.getByRole("button", { name: "Adjust Helpful Hunter" }));
  await confirmStep(user, "Adjust");
  expect(await screen.findByText("Weekly Add adjusted.")).toBeTruthy();
}

async function correctionQuantityForFoil(user: ReturnType<typeof userEvent.setup>): Promise<HTMLInputElement> {
  await user.click(modeButton("Correct the pool"));
  await user.click(screen.getByRole("button", { name: "Browse set" }));
  await user.selectOptions(await screen.findByLabelText("Finish for Helpful Hunter"), "foil");
  return screen.getByLabelText("Quantity for Helpful Hunter") as HTMLInputElement;
}

describe("Commissioner Adjust a Weekly Add (#731)", () => {
  it("adjusts a player's week through the confirm step, then shows the new total in Correct the pool", async () => {
    const mock = fetchMock();
    globalThis.fetch = mock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openAdjustFor(user);

    expect(modeButton("Adjust a Weekly Add").getAttribute("aria-pressed")).toBe("true");
    expect(modeButton("Correct the pool").getAttribute("aria-pressed")).toBe("false");
    // Adjust mode has no pool quantity box; the calendar's week is picked.
    expect(screen.queryByRole("button", { name: "Save Helpful Hunter quantity" })).toBeNull();
    const week = screen.getByLabelText("Week") as HTMLSelectElement;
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
    const quantity = await correctionQuantityForFoil(user);
    await waitFor(() => expect(quantity.value).toBe("2"));
  });

  // Review M1: a bye or an early result opens a later Weekly Add than the calendar's week.
  it("offers every regular-season week, with the calendar's week only as the default", async () => {
    const mock = fetchMock({ season: { weekly_add_current_week: 1 } });
    globalThis.fetch = mock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openAdjustFor(user);

    const week = screen.getByLabelText("Week") as HTMLSelectElement;
    expect(Array.from(week.options).map((option) => option.textContent)).toEqual([
      "Pre-Week 1",
      "Week 1",
      "Week 2",
      "Week 3",
      "Week 4"
    ]);
    expect(week.value).toBe("1");
    await user.selectOptions(week, "2");
    await user.type(screen.getByLabelText("Quantity change for Helpful Hunter"), "1");
    await user.click(screen.getByRole("button", { name: "Adjust Helpful Hunter" }));

    const dialog = await findStepDialog("Adjust");
    expect(within(dialog).getByText("Adjust Helpful Hunter (Nonfoil) by +1 in Member's Week 1?")).toBeTruthy();
    await confirmStep(user, "Adjust");
    expect(await screen.findByText("Weekly Add adjusted.")).toBeTruthy();
    expect(postedAdjustments(mock)).toEqual([
      { card_printing_id: "card-1", finish: "nonfoil", owner_user_id: "user-2", quantity_delta: 1, week_number: 2 }
    ]);
  });

  // Review round 2 guard: a week short of a full one adds no round.
  it("lists only the weeks whose rounds fit before the end date", async () => {
    globalThis.fetch = fetchMock({ season: { season_end_date: "2026-06-19" } }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openAdjustFor(user);

    const week = screen.getByLabelText("Week") as HTMLSelectElement;
    expect(Array.from(week.options).map((option) => option.textContent)).toEqual(["Pre-Week 1", "Week 1", "Week 2"]);
  });

  // Review round 2 guard: an adjustment to 0 drops that finish's row and leaves the other finish alone.
  it("drops a finish adjusted to 0 and keeps the other finish's count when the pool reload fails", async () => {
    globalThis.fetch = fetchMock({
      pool: { "card-1:foil": 2, "card-1:nonfoil": 3 },
      poolReload: () =>
        jsonResponse({ error: { code: "internal_error", message: "Something broke." } }, { status: 500 })
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openAdjustFor(user);
    await user.selectOptions(screen.getByLabelText("Finish for Helpful Hunter"), "foil");
    await user.type(screen.getByLabelText("Quantity change for Helpful Hunter"), "-2");
    await user.click(screen.getByRole("button", { name: "Adjust Helpful Hunter" }));
    await confirmStep(user, "Adjust");
    expect(await screen.findByText("Weekly Add adjusted.")).toBeTruthy();

    const foil = await correctionQuantityForFoil(user);
    expect(foil.value).toBe("0");
    await user.selectOptions(screen.getByLabelText("Finish for Helpful Hunter"), "nonfoil");
    expect((screen.getByLabelText("Quantity for Helpful Hunter") as HTMLInputElement).value).toBe("3");
  });

  // Review M2: Save sets an absolute count, so it must never start from the count before the adjustment.
  it.each([
    ["is slow", () => new Promise<Response>(() => undefined)],
    [
      "fails",
      () => jsonResponse({ error: { code: "internal_error", message: "Something broke." } }, { status: 500 })
    ]
  ])("shows the adjusted total in Correct the pool when the pool reload %s", async (_case, poolReload) => {
    globalThis.fetch = fetchMock({ pool: { "card-1:foil": 4 }, poolReload }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openAdjustFor(user);
    await adjustHelpfulHunterFoilByTwo(user);

    expect((await correctionQuantityForFoil(user)).value).toBe("6");
  });

  // Review M3: the Weekly Add takes every season set, so Adjust searches them all, and only them.
  it("searches the season's sets in Adjust mode and never shows the other mode's results", async () => {
    const mock = fetchMock();
    globalThis.fetch = mock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await user.selectOptions(await screen.findByLabelText("Season vault owner"), "user-2");
    await user.click(screen.getByRole("button", { name: "Browse set" }));
    expect(await screen.findByRole("heading", { name: "Helpful Hunter" })).toBeTruthy();

    // The selected set's results don't stand in for the season sets'.
    await user.click(modeButton("Adjust a Weekly Add"));
    expect(screen.queryByRole("heading", { name: "Helpful Hunter" })).toBeNull();
    expect(screen.getByRole("button", { name: "Browse sets" })).toBeTruthy();
    await user.type(screen.getByLabelText("Search season sets"), "hunt");
    await user.click(screen.getByRole("button", { name: "Search season sets" }));

    expect(await screen.findByRole("heading", { name: "Fear of Being Hunted" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Helpful Hunter" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Lightning Bolt" })).toBeNull();
    const searches = mock.mock.calls
      .map(([path]) => String(path))
      .filter((path) => path.startsWith("/api/v1/cards/search"));
    expect(searches.map((path) => new URL(path, "http://psl.test").searchParams.get("sets"))).toEqual(["fdn,dsk"]);

    await user.selectOptions(screen.getByLabelText("Finish for Fear of Being Hunted"), "foil");
    await user.type(screen.getByLabelText("Quantity change for Fear of Being Hunted"), "1");
    await user.click(screen.getByRole("button", { name: "Adjust Fear of Being Hunted" }));
    await confirmStep(user, "Adjust");
    expect(await screen.findByText("Weekly Add adjusted.")).toBeTruthy();
    expect(postedAdjustments(mock)).toEqual([
      { card_printing_id: "card-3", finish: "foil", owner_user_id: "user-2", quantity_delta: 1, week_number: 3 }
    ]);

    // And the season sets' results don't stand in for the selected set's.
    await user.click(modeButton("Correct the pool"));
    expect(screen.queryByRole("heading", { name: "Fear of Being Hunted" })).toBeNull();
  });

  // Review L2: the season-set search matches card names only; the selected-set search also takes collector numbers.
  it("hints at what each mode's search matches", async () => {
    globalThis.fetch = fetchMock() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    const correctSearch = (await screen.findByLabelText("Search selected set")) as HTMLInputElement;
    expect(correctSearch.placeholder).toBe("Card name or collector number");

    await user.click(modeButton("Adjust a Weekly Add"));
    expect((screen.getByLabelText("Search season sets") as HTMLInputElement).placeholder).toBe("Card name");

    await user.click(modeButton("Correct the pool"));
    expect((screen.getByLabelText("Search selected set") as HTMLInputElement).placeholder).toBe(
      "Card name or collector number"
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
    await openAdjustFor(user);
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
    await user.selectOptions(await screen.findByLabelText("Season vault owner"), "user-2");
    await user.click(screen.getByRole("button", { name: "Browse set" }));
    expect(await screen.findByRole("heading", { name: "Helpful Hunter" })).toBeTruthy();

    expect(visibleText(screen.getByRole("button", { name: "Save Helpful Hunter quantity" }))).toBe("Save");
    expect(visibleLabel("Finish for Helpful Hunter")).toBe("Finish");
    expect(visibleLabel("Quantity for Helpful Hunter")).toBe("Quantity");

    await openAdjustFor(user);
    expect(visibleText(screen.getByRole("button", { name: "Adjust Helpful Hunter" }))).toBe("Adjust");
    expect(visibleLabel("Finish for Helpful Hunter")).toBe("Finish");
    expect(visibleLabel("Quantity change for Helpful Hunter")).toBe("Quantity change");
  });

  it("gives no Adjust control for the manager's own pool", async () => {
    globalThis.fetch = fetchMock() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    // The signed-in commissioner's pool changes only through their own Weekly Add.
    await openAdjustFor(user, "user-1");

    expect(screen.queryByRole("button", { name: "Adjust Helpful Hunter" })).toBeNull();
  });

  // Review L1: the server lets only an admin adjust a commissioner's Weekly Add.
  it("tells a non-admin commissioner why another commissioner's Weekly Add has no Adjust", async () => {
    globalThis.fetch = fetchMock() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openAdjustFor(user, "user-3");

    expect(screen.getByText("Only an admin can adjust another commissioner's Weekly Add.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Adjust Helpful Hunter" })).toBeNull();
    // Correct the pool keeps its controls and the server's own answer.
    await user.click(modeButton("Correct the pool"));
    await user.click(screen.getByRole("button", { name: "Browse set" }));
    expect(await screen.findByRole("button", { name: "Save Helpful Hunter quantity" })).toBeTruthy();
    expect(screen.queryByText("Only an admin can adjust another commissioner's Weekly Add.")).toBeNull();
  });

  it("gives an admin Adjust for a commissioner's Weekly Add", async () => {
    globalThis.fetch = fetchMock({
      roles: ["member", "admin"],
      season: { current_user_role: "member" }
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openAdjustFor(user, "user-3");

    expect(screen.getByRole("button", { name: "Adjust Helpful Hunter" })).toBeTruthy();
    expect(screen.queryByText("Only an admin can adjust another commissioner's Weekly Add.")).toBeNull();
  });

  it("shows Adjust a Weekly Add only to users who can manage the season", async () => {
    globalThis.fetch = fetchMock({ season: { current_user_role: "member" } }) as unknown as typeof fetch;

    renderManagePage();

    expect(await screen.findByText("You do not have permission to manage this season.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Adjust a Weekly Add" })).toBeNull();
  });
});
