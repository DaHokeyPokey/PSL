import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { confirmStep, findStepDialog } from "../confirmStep";
import { MemoryDataRouter } from "../dataRouter";
import { AppRoutes } from "../../src/routes/AppRoutes";

// Manage season → Card pool corrections → Adjust a Weekly Add (#731), on the existing
// POST /seasons/{id}/card-pool/weekly-adjustments, and Reopen a Weekly Add (#871), on
// /seasons/{id}/card-pool/weekly-reopenings. Setup follows commissioner-portal-routes.test.tsx.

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

const players: Record<string, { id: string; username: string; display_name: string }> = {
  "user-1": { id: "user-1", username: "commish", display_name: "Commissioner" },
  "user-2": { id: "user-2", username: "member", display_name: "Member" },
  "user-3": { id: "user-3", username: "cocommish", display_name: "Co-Commissioner" }
};

interface Reopening {
  owner: string;
  since: string;
  week: number;
}

// A small server. The Member's pool holds `pool` ("card-1:foil" → count) plus what each adjustment adds;
// `adjust` answers an adjustment first, and `poolReload` answers the pool reads that follow one.
// `locked` is each player's locked weeks and `reopened` the season's reopened ones; `reopen` answers a request
// about them first. A week in `staysOpen` is open without its reopening too, so closing it locks nothing.
function fetchMock({
  adjust,
  locked = {},
  pool = {},
  poolReload,
  reopen,
  reopened = [],
  roles = ["member"],
  season = {},
  staysOpen = []
}: {
  adjust?: () => Response | undefined;
  locked?: Record<string, number[]>;
  pool?: Record<string, number>;
  poolReload?: () => Response | Promise<Response>;
  reopen?: (method: string, url: URL) => Response | Promise<Response> | undefined;
  reopened?: Reopening[];
  roles?: string[];
  season?: Record<string, unknown>;
  staysOpen?: number[];
} = {}) {
  const reopeningsResponse = (ownerUserId: string | null) =>
    jsonResponse({
      weekly_reopenings: {
        season_id: "season-1",
        reopenings: reopened.map(({ owner, since, week }) => ({
          owner: players[owner],
          week_number: week,
          reopened_at: since
        })),
        locked_weeks: ownerUserId === null ? [] : (locked[ownerUserId] ?? [])
      }
    });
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
          permissions: ["season_settings.write", "season_vault.write", "season_lifecycle.write"]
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
    if (path === "/api/v1/seasons/season-1/card-pool/entries" && method === "PUT") {
      const body = JSON.parse(String(init?.body)) as { card_printing_id: string; finish: string; quantity: number };
      pool[`${body.card_printing_id}:${body.finish}`] = body.quantity;
      return jsonResponse({ entry: poolEntry(body.card_printing_id, body.finish, body.quantity) });
    }
    const reopenings = "/api/v1/seasons/season-1/card-pool/weekly-reopenings";
    if (path.startsWith(reopenings)) {
      const url = new URL(path, "http://psl.test");
      const answer = await reopen?.(method, url);
      if (answer) {
        return answer;
      }
      if (method === "GET") {
        return reopeningsResponse(url.searchParams.get("owner_user_id"));
      }
      if (method === "POST") {
        const { owner_user_id: owner, week_number: week } = JSON.parse(String(init?.body)) as {
          owner_user_id: string;
          week_number: number;
        };
        locked[owner] = (locked[owner] ?? []).filter((other) => other !== week);
        reopened.push({ owner, since: "2026-06-20T16:00:00Z", week });
        return reopeningsResponse(owner);
      }
      if (method === "DELETE") {
        const [owner, week] = url.pathname.slice(reopenings.length + 1).split("/");
        reopened.splice(reopened.findIndex((row) => row.owner === owner && row.week === Number(week)), 1);
        if (!staysOpen.includes(Number(week))) {
          locked[owner] = [...(locked[owner] ?? []), Number(week)].sort((first, second) => first - second);
        }
        return reopeningsResponse(owner);
      }
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
}

// The weekly-reopenings requests, such as "GET ?owner_user_id=user-2".
function reopeningRequests(mock: ReturnType<typeof fetchMock>): string[] {
  return mock.mock.calls.flatMap(([path, init]) => {
    const rest = String(path).split("/card-pool/weekly-reopenings")[1];
    return rest === undefined ? [] : [`${init?.method ?? "GET"} ${rest}${init?.body ? String(init.body) : ""}`];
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

function modeButton(name: "Correct the pool" | "Adjust a Weekly Add" | "Reopen a Weekly Add"): HTMLElement {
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

// Reopen mode for an owner, once its lists loaded.
async function openReopenFor(user: ReturnType<typeof userEvent.setup>, ownerUserId = "user-2") {
  await user.selectOptions(await screen.findByLabelText("Season vault owner"), ownerUserId);
  await user.click(modeButton("Reopen a Weekly Add"));
  expect(await screen.findByRole("heading", { name: "Reopened weeks" })).toBeTruthy();
}

// The reopened weeks' rows as text, without the Close button.
function reopenedRows(): string[] {
  return within(screen.getByRole("table", { name: "Reopened weeks" }))
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      [...row.children]
        .slice(0, 3)
        .map((cell) => cell.textContent)
        .join(" | ")
    );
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

  // An adjusted Weekly Add is play, so the server refuses Cancel season from then on (#910).
  it("takes Cancel season off once a Weekly Add is adjusted, and keeps the unsaved settings", async () => {
    globalThis.fetch = fetchMock({ season: { can_cancel: true } }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    expect(await screen.findByRole("button", { name: "Cancel season" })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Deck minimum size"), "60");
    await openAdjustFor(user);
    await adjustHelpfulHunterFoilByTwo(user);

    expect(screen.queryByRole("button", { name: "Cancel season" })).toBeNull();
    expect(document.querySelector(".psl-commissioner-danger-zone")).toBeNull();
    expect((screen.getByLabelText("Deck minimum size") as HTMLSelectElement).value).toBe("60");
  });

  it("keeps Cancel season after a refused adjustment or a pool edit, which aren't play (#910)", async () => {
    globalThis.fetch = fetchMock({
      adjust: () => jsonResponse({ error: { code: "invalid_quantity", message: "No copies to take out." } }, { status: 422 }),
      season: { can_cancel: true }
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openAdjustFor(user);
    await user.type(screen.getByLabelText("Quantity change for Helpful Hunter"), "-1");
    await user.click(screen.getByRole("button", { name: "Adjust Helpful Hunter" }));
    await confirmStep(user, "Adjust");
    expect(await within(await findStepDialog("Adjust")).findByText("No copies to take out.")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Cancel season" })).toBeTruthy();

    const quantity = await correctionQuantityForFoil(user);
    await user.clear(quantity);
    await user.type(quantity, "3");
    await user.click(screen.getByRole("button", { name: "Save Helpful Hunter quantity" }));
    await confirmStep(user, "Save quantity");
    expect(await screen.findByText("Quantity saved.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel season" })).toBeTruthy();
  });

  // The mockup's rows have no labels to see, so each control's accessible name says what it is, and of which card (#722).
  it("shows each row's short words and keeps the card's name in every accessible name", async () => {
    globalThis.fetch = fetchMock() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await user.selectOptions(await screen.findByLabelText("Season vault owner"), "user-2");
    await user.click(screen.getByRole("button", { name: "Browse set" }));
    expect(await screen.findByRole("heading", { name: "Helpful Hunter" })).toBeTruthy();

    expect(screen.getByRole("button", { name: "Save Helpful Hunter quantity" }).textContent).toBe("Save");
    expect(screen.getByRole("combobox", { name: "Finish for Helpful Hunter" })).toBeTruthy();
    expect(screen.getByRole("spinbutton", { name: "Quantity for Helpful Hunter" })).toBeTruthy();

    await openAdjustFor(user);
    expect(screen.getByRole("button", { name: "Adjust Helpful Hunter" }).textContent).toBe("Adjust");
    const change = screen.getByRole("spinbutton", { name: "Quantity change for Helpful Hunter" }) as HTMLInputElement;
    expect(change.placeholder).toBe("Change");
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

describe("Commissioner Reopen a Weekly Add (#871)", () => {
  it("reopens a player's closed week through the confirm step, lists it, and closes it again", async () => {
    const mock = fetchMock({ locked: { "user-2": [1, 2] } });
    globalThis.fetch = mock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openReopenFor(user);

    expect(modeButton("Reopen a Weekly Add").getAttribute("aria-pressed")).toBe("true");
    expect(modeButton("Correct the pool").getAttribute("aria-pressed")).toBe("false");
    // Only weeks are picked here, no cards.
    expect(screen.queryByRole("button", { name: /^Browse sets?$/ })).toBeNull();
    expect(screen.queryByRole("searchbox", { name: /^Search/ })).toBeNull();
    expect(screen.getByText("No week is reopened in this season.")).toBeTruthy();
    // The player's closed weeks, the newest picked.
    const week = screen.getByLabelText("Closed week") as HTMLSelectElement;
    expect(Array.from(week.options).map((option) => option.textContent)).toEqual(["Pre-Week 1", "Week 1"]);
    expect(week.value).toBe("2");
    await user.click(screen.getByRole("button", { name: "Reopen week" }));

    const reopenStep = await findStepDialog("Reopen");
    expect(within(reopenStep).getByText("Reopen Member's Week 1 Weekly Add? It stays open until you close it.")).toBeTruthy();
    expect(reopeningRequests(mock)).toEqual(["GET ?owner_user_id=user-2"]);
    await confirmStep(user, "Reopen");

    expect(await screen.findByText("Week 1 reopened for Member.")).toBeTruthy();
    expect(reopenedRows()).toEqual(["Member | Week 1 | Jun 20, 2026, 12:00 PM EDT"]);
    expect(Array.from(week.options).map((option) => option.textContent)).toEqual(["Pre-Week 1"]);
    await user.click(screen.getByRole("button", { name: "Close Week 1 for Member" }));

    const closeStep = await findStepDialog("Close week");
    expect(within(closeStep).getByText("Close Member's Week 1 Weekly Add? The cards they saved stay.")).toBeTruthy();
    await confirmStep(user, "Close week");

    expect(await screen.findByText("Week 1 closed for Member.")).toBeTruthy();
    expect(screen.getByText("No week is reopened in this season.")).toBeTruthy();
    // The row and its button are gone, so the list's heading takes the focus.
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reopened weeks" }));
    expect(Array.from(week.options).map((option) => option.textContent)).toEqual(["Pre-Week 1", "Week 1"]);
    // The weeks load again after each change.
    expect(reopeningRequests(mock)).toEqual([
      "GET ?owner_user_id=user-2",
      'POST {"owner_user_id":"user-2","week_number":2}',
      "GET ?owner_user_id=user-2",
      "DELETE /user-2/2",
      "GET ?owner_user_id=user-2"
    ]);
  });

  it("says when closing a week leaves it on its normal rule", async () => {
    // The match that locked it was cancelled meanwhile, so the week is open without the reopening too.
    globalThis.fetch = fetchMock({
      reopened: [{ owner: "user-2", since: "2026-06-20T16:00:00Z", week: 2 }],
      staysOpen: [2]
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openReopenFor(user);
    expect(screen.getByText("Member has no closed week to reopen.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close Week 1 for Member" }));
    await confirmStep(user, "Close week");

    expect(
      await screen.findByText("Week 1 isn't locked for Member right now, so it follows its normal rule again.")
    ).toBeTruthy();
    expect(screen.getByText("Member has no closed week to reopen.")).toBeTruthy();
  });

  it("shows the refusal and the weeks as they are now when another commissioner was first", async () => {
    let isFirst = true;
    const reopened: Reopening[] = [];
    const locked = { "user-2": [2] };
    globalThis.fetch = fetchMock({
      locked,
      reopen: (method) => {
        if (method !== "POST" || !isFirst) {
          return undefined;
        }
        isFirst = false;
        locked["user-2"] = [];
        reopened.push({ owner: "user-2", since: "2026-06-20T15:59:00Z", week: 2 });
        return jsonResponse(
          {
            error: {
              code: "weekly_add_already_open",
              message: "This player's Weekly Add for that week is already open."
            }
          },
          { status: 422 }
        );
      },
      reopened
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openReopenFor(user);
    await user.click(await screen.findByRole("button", { name: "Reopen week" }));
    await confirmStep(user, "Reopen");

    const step = await findStepDialog("Reopen");
    expect(await within(step).findByText("This player's Weekly Add for that week is already open.")).toBeTruthy();
    await waitFor(() => expect(reopenedRows()).toEqual(["Member | Week 1 | Jun 20, 2026, 11:59 AM EDT"]));
  });

  it.each([
    { name: "their own", ownerUserId: "user-1" },
    { name: "another commissioner's", ownerUserId: "user-3" }
  ])("lets only an admin reopen or close a commissioner's week: a commissioner on $name", async ({ ownerUserId }) => {
    const mock = fetchMock({
      locked: { "user-1": [1, 2], "user-3": [1, 2] },
      reopened: [
        { owner: "user-3", since: "2026-06-19T16:00:00Z", week: 1 },
        { owner: "user-2", since: "2026-06-20T16:00:00Z", week: 2 }
      ]
    });
    globalThis.fetch = mock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openReopenFor(user, ownerUserId);

    expect(screen.getByText("Only an admin can reopen or close a commissioner's Weekly Add.")).toBeTruthy();
    expect(screen.queryByLabelText("Closed week")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reopen week" })).toBeNull();
    // The season's list still shows, with Close only on the Member's week.
    expect(reopenedRows()).toEqual([
      "Co-Commissioner | Pre-Week 1 | Jun 19, 2026, 12:00 PM EDT",
      "Member | Week 1 | Jun 20, 2026, 12:00 PM EDT"
    ]);
    expect(screen.queryByRole("button", { name: "Close Pre-Week 1 for Co-Commissioner" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close Week 1 for Member" })).toBeTruthy();
    // Never a question the server refuses.
    expect(reopeningRequests(mock)).not.toContain(`GET ?owner_user_id=${ownerUserId}`);
  });

  it("lets an admin reopen a commissioner's week, their own too", async () => {
    globalThis.fetch = fetchMock({
      locked: { "user-1": [2] },
      reopened: [{ owner: "user-3", since: "2026-06-19T16:00:00Z", week: 1 }],
      roles: ["admin", "member"]
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openReopenFor(user, "user-1");
    expect(screen.queryByText(/Your own pool changes only/)).toBeNull();
    expect(screen.getByRole("button", { name: "Close Pre-Week 1 for Co-Commissioner" })).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "Reopen week" }));
    await confirmStep(user, "Reopen");

    expect(await screen.findByText("Week 1 reopened for Commissioner.")).toBeTruthy();
  });

  it("closes a week of a player who isn't the one picked, and keeps the picked player's weeks", async () => {
    globalThis.fetch = fetchMock({
      locked: { "user-1": [1, 2, 3] },
      reopened: [{ owner: "user-2", since: "2026-06-20T16:00:00Z", week: 2 }],
      roles: ["admin", "member"]
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openReopenFor(user, "user-1");
    await user.click(await screen.findByRole("button", { name: "Close Week 1 for Member" }));
    await confirmStep(user, "Close week");

    expect(await screen.findByText("Week 1 closed for Member.")).toBeTruthy();
    const week = screen.getByLabelText("Closed week") as HTMLSelectElement;
    expect(Array.from(week.options).map((option) => option.value)).toEqual(["1", "2", "3"]);
  });

  // A list as the server had it when it was asked, held back until `answer`.
  function heldList(owners: string[], lockedWeeks: number[]) {
    let answer = () => {};
    const response = new Promise<Response>((resolve) => {
      answer = () =>
        resolve(
          jsonResponse({
            weekly_reopenings: {
              season_id: "season-1",
              reopenings: owners.map((owner) => ({
                owner: players[owner],
                week_number: 2,
                reopened_at: "2026-06-20T16:00:00Z"
              })),
              locked_weeks: lockedWeeks
            }
          })
        );
    });
    return { answer: () => act(async () => answer()), response };
  }

  it("keeps a closed week off the list when an older list answers after the Close", async () => {
    const older = heldList(["user-2"], [1]);
    let coCommissionerReads = 0;
    globalThis.fetch = fetchMock({
      locked: { "user-3": [1, 2] },
      reopen: (method, url) =>
        method === "GET" && url.searchParams.get("owner_user_id") === "user-3" && ++coCommissionerReads === 1
          ? older.response
          : undefined,
      reopened: [{ owner: "user-2", since: "2026-06-20T16:00:00Z", week: 2 }],
      roles: ["admin", "member"]
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openReopenFor(user);
    await screen.findByRole("button", { name: "Close Week 1 for Member" });
    await user.selectOptions(screen.getByLabelText("Season vault owner"), "user-3");
    await waitFor(() => expect(coCommissionerReads).toBe(1));
    await user.click(screen.getByRole("button", { name: "Close Week 1 for Member" }));
    await confirmStep(user, "Close week");
    expect(await screen.findByText("Week 1 closed for Member.")).toBeTruthy();
    await older.answer();

    expect(screen.queryByRole("button", { name: "Close Week 1 for Member" })).toBeNull();
    expect(screen.getByText("No week is reopened in this season.")).toBeTruthy();
    // The picked player's weeks as they are now, not as the older list had them.
    const week = (await screen.findByLabelText("Closed week")) as HTMLSelectElement;
    expect(Array.from(week.options).map((option) => option.value)).toEqual(["1", "2"]);
  });

  it("keeps a reopened week on the list when an older list answers after the Reopen", async () => {
    const older = heldList([], [2]);
    let posts = 0;
    let reads = 0;
    globalThis.fetch = fetchMock({
      locked: { "user-2": [2] },
      reopen: (method) => {
        if (method === "POST") {
          return ++posts === 1 ? jsonResponse({}, { status: 500 }) : undefined;
        }
        // The first Reopen fails, and the list it asks for again is still out when the second goes through.
        return ++reads === 2 ? older.response : undefined;
      }
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openReopenFor(user);
    await user.click(await screen.findByRole("button", { name: "Reopen week" }));
    await confirmStep(user, "Reopen");
    await within(await findStepDialog("Reopen")).findByRole("alert");
    await waitFor(() => expect(reads).toBe(2));
    await confirmStep(user, "Reopen");
    expect(await screen.findByText("Week 1 reopened for Member.")).toBeTruthy();
    await older.answer();

    expect(reopenedRows()).toEqual(["Member | Week 1 | Jun 20, 2026, 12:00 PM EDT"]);
    expect(screen.getByText("Member has no closed week to reopen.")).toBeTruthy();
  });

  it("keeps the changed list on screen while it loads again", async () => {
    // Nothing answers after the Close, so only what stays on screen meanwhile shows.
    let isClosed = false;
    globalThis.fetch = fetchMock({
      locked: { "user-2": [1] },
      reopen: (method) => {
        if (method === "DELETE") {
          isClosed = true;
        }
        return method === "GET" && isClosed ? new Promise<Response>(() => {}) : undefined;
      },
      reopened: [
        { owner: "user-3", since: "2026-06-19T16:00:00Z", week: 1 },
        { owner: "user-2", since: "2026-06-20T16:00:00Z", week: 2 }
      ]
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openReopenFor(user);
    await user.click(await screen.findByRole("button", { name: "Close Week 1 for Member" }));
    await confirmStep(user, "Close week");

    expect(await screen.findByText("Week 1 closed for Member.")).toBeTruthy();
    expect(reopenedRows()).toEqual(["Co-Commissioner | Pre-Week 1 | Jun 19, 2026, 12:00 PM EDT"]);
    const week = screen.getByLabelText("Closed week") as HTMLSelectElement;
    expect(Array.from(week.options).map((option) => option.value)).toEqual(["1", "2"]);
    expect(screen.queryByText("The closed and reopened weeks couldn't be loaded.")).toBeNull();
  });

  it.each(["completed", "archived"])("offers nothing to reopen once the season is %s", async (status) => {
    const mock = fetchMock({ locked: { "user-2": [1, 2] }, season: { status } });
    globalThis.fetch = mock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await user.selectOptions(await screen.findByLabelText("Season vault owner"), "user-2");
    await user.click(modeButton("Reopen a Weekly Add"));

    expect(screen.getByText("This season has ended; its pools can't change.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Reopened weeks" })).toBeNull();
    expect(reopeningRequests(mock)).toEqual([]);
  });

  it("offers to try again when the weeks can't load", async () => {
    let fails = true;
    globalThis.fetch = fetchMock({
      locked: { "user-2": [2] },
      reopen: () => (fails ? jsonResponse({}, { status: 500 }) : undefined)
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openReopenFor(user);
    expect(await screen.findByText("The closed and reopened weeks couldn't be loaded.")).toBeTruthy();
    expect(screen.queryByText("No week is reopened in this season.")).toBeNull();
    fails = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("button", { name: "Reopen week" })).toBeTruthy();
    expect(screen.queryByText("The closed and reopened weeks couldn't be loaded.")).toBeNull();
  });

  it("never offers one player's closed weeks while another's load", async () => {
    let answerCoCommissioner: (() => void) | undefined;
    globalThis.fetch = fetchMock({
      locked: { "user-2": [2], "user-3": [1] },
      reopen: (method, url) =>
        method === "GET" && url.searchParams.get("owner_user_id") === "user-3"
          ? new Promise((resolve) => {
              answerCoCommissioner = () =>
                resolve(
                  jsonResponse({ weekly_reopenings: { season_id: "season-1", reopenings: [], locked_weeks: [1] } })
                );
            })
          : undefined,
      roles: ["admin", "member"]
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderManagePage();
    await openReopenFor(user);
    expect(await screen.findByLabelText("Closed week")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Season vault owner"), "user-3");

    expect(screen.queryByLabelText("Closed week")).toBeNull();
    await waitFor(() => expect(answerCoCommissioner).toBeTruthy());
    answerCoCommissioner?.();
    const week = (await screen.findByLabelText("Closed week")) as HTMLSelectElement;
    expect(week.value).toBe("1");
  });
});
