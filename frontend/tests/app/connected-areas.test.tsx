import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryDataRouter } from "../dataRouter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { weeklyAddWeekLabel } from "../../src/features/seasons/weeklyAddWeeks";
import { AppRoutes } from "../../src/routes/AppRoutes";
import { plannedBracketEnvelope } from "../playoffPlans";
import { openDeckFromHome, openSourceFromHome, renderVaultRoute, requestUrl, vaultRouteFetch } from "./vault-test-support";

// Cross-page checks from .lazytrails/maps/connected-areas-test-map.md (#461): one fixture, and every
// page that shows the value shows the same one.

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" }, ...init });
}

// Usernames differ from display names, so a page that shows the wrong one fails.
const walker = { id: "user-1", username: "walker", display_name: "Planeswalker", avatar_url: null };
const ember = { id: "user-2", username: "embermage", display_name: "Ember Mage", avatar_url: null };
const draftFan = { id: "user-3", username: "draftfan", display_name: "Draft Fan", avatar_url: null };

function season(phase: "regular_season" | "scheduled"): Record<string, unknown> {
  return {
    id: "season-1",
    name: "Friday Sealed",
    status: "scheduled",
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
    active_participant_count: 3,
    pending_invite_count: 0,
    current_user_role: "commissioner",
    user_is_participant: true,
    user_has_pending_invite: false,
    lifecycle_phase: phase,
    can_publish: false,
    publish_blockers: [],
    can_archive: false,
    auto_archive_due_at: null
  };
}

// Week 1: Planeswalker plays Ember Mage, and Draft Fan has the bye.
const schedule = {
  id: "schedule-1",
  season_id: "season-1",
  status: "published",
  version: 1,
  published_at: "2026-06-01T12:00:00Z",
  rounds: [{ id: "round-1", round_number: 1, label: "Week 1", round_start_date: "2026-06-06" }],
  matches: [
    {
      id: "match-1",
      round_number: 1,
      round_label: "Week 1",
      round_start_date: "2026-06-06",
      status: "scheduled",
      is_bye: false,
      is_main_table: true,
      player_one: walker,
      player_two: ember,
      bye_player: null,
      agreed_match_time_at: null,
      agreed_match_date: null,
      agreed_match_time_set_by_user_id: null,
      result_summary: null
    },
    {
      id: "match-bye",
      round_number: 1,
      round_label: "Week 1",
      round_start_date: "2026-06-06",
      status: "scheduled",
      is_bye: true,
      is_main_table: false,
      player_one: null,
      player_two: null,
      bye_player: draftFan,
      agreed_match_time_at: null,
      agreed_match_date: null,
      agreed_match_time_set_by_user_id: null,
      result_summary: null
    }
  ],
  participants: [walker, ember, draftFan],
  validation: { is_valid: true, blockers: [], expected_rounds: 1, expected_pairings: 1 },
  warnings: []
};

// Week 2 starts on Saturday 2026-06-13: Planeswalker plays Draft Fan, and Ember Mage has the bye.
const twoWeekSchedule = {
  ...schedule,
  rounds: [...schedule.rounds, { id: "round-2", round_number: 2, label: "Week 2", round_start_date: "2026-06-13" }],
  matches: [
    ...schedule.matches,
    ...[
      { ...schedule.matches[0], id: "match-2", player_two: draftFan },
      { ...schedule.matches[1], id: "match-bye-2", bye_player: ember }
    ].map((match) => ({ ...match, round_number: 2, round_label: "Week 2", round_start_date: "2026-06-13" }))
  ],
  validation: { ...schedule.validation, expected_rounds: 2 }
};

// Monday of Week 2, New York time.
const WEEK_TWO_NOW = "2026-06-15T16:00:00Z";

// The frozen regular season: Planeswalker beat Ember Mage 2-1, and Draft Fan had the bye.
const snapshotPlayers = [walker, ember, draftFan].map((user) => ({
  user_id: user.id,
  username: user.username,
  display_name: user.display_name
}));
const snapshotMatch = {
  round_number: 1,
  round_label: "Week 1",
  agreed_match_time_at: null,
  agreed_match_date: null,
  result_activity_started_at: null,
  resolution_source: null
};
const regularSeasonSnapshot = {
  captured_at: "2026-09-05T12:05:00Z",
  regular_season_snapshot: {
    season: {
      id: "season-1",
      name: "Friday Sealed",
      status: "active",
      week_start_day: "saturday",
      business_timezone: "America/New_York"
    },
    standings: snapshotPlayers.map((player, index) => ({
      ...player,
      rank: index + 1,
      match_record: "0-0",
      game_wins: 0,
      total_points: 0,
      power_ranking: "-"
    })),
    leaderboard: snapshotPlayers.map((player, index) => ({
      ...player,
      seed_number: index + 1,
      match_record: "0-0",
      total_points: 0,
      power_ranking: "-"
    })),
    matches: [
      {
        ...snapshotMatch,
        id: "match-1",
        status: "completed",
        is_bye: false,
        player_one_user_id: walker.id,
        player_one_username: walker.username,
        player_two_user_id: ember.id,
        player_two_username: ember.username,
        result_status: "confirmed",
        winner_user_id: walker.id,
        winner_username: walker.username,
        player_one_game_wins: 2,
        player_two_game_wins: 1
      },
      {
        ...snapshotMatch,
        id: "match-bye",
        status: "completed",
        is_bye: true,
        bye_user_id: draftFan.id,
        bye_username: draftFan.username
      }
    ],
    participants: snapshotPlayers
  }
};

// Every player's Season Pool: a creature, each kind of land (the Plains is the included copy), and a double-faced
// card whose back is a land. 6 copies count: the Hunter's 2 and one of each other card but the Plains (#469).
const landPoolCards: [name: string, typeLine: string][] = [
  ["Helpful Hunter", "Creature — Cat"],
  ["Forest", "Basic Land — Forest"],
  ["Plains", "Basic Land — Plains"],
  ["Evolving Wilds", "Land"],
  ["Dryad Arbor", "Land Creature — Forest Dryad"],
  ["Search for Azcanta", "Legendary Enchantment // Legendary Land"]
];

function landPool(ownerId: string) {
  const owner = [walker, ember, draftFan].find((user) => user.id === ownerId) ?? walker;
  return {
    pool: {
      season_id: "season-1",
      owner: { id: owner.id, username: owner.username, display_name: owner.display_name },
      items: landPoolCards.map(([name, typeLine], index) => ({
        id: `pool-entry-${index + 1}`,
        season_id: "season-1",
        owner_user_id: owner.id,
        card: {
          id: `pool-card-${index + 1}`,
          name,
          set: { id: "set-1", code: "fdn", name: "Foundations", released_at: "2024-11-15" },
          collector_number: String(index + 1),
          rarity: "common",
          mana_cost: null,
          cmc: "0",
          type_line: typeLine,
          oracle_text: null,
          image_uris: {}
        },
        finish: "nonfoil",
        quantity: name === "Helpful Hunter" ? 2 : 1,
        updated_at: "2026-05-25T12:00:00Z",
        included_basic_land: name === "Plains"
      })),
      pagination: { limit: 100, offset: 0, has_more: false }
    }
  };
}

function routeFetch(phase: "regular_season" | "scheduled", pool: (ownerId: string) => unknown = landPool) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/v1/auth/me") {
      return jsonResponse({
        user: {
          ...walker,
          email: "walker@example.test",
          email_verified: true,
          disabled: false,
          roles: ["member"],
          permissions: ["season_settings.write", "schedule.write"]
        }
      });
    }
    if (path === "/api/v1/seasons/commissioner/dashboard") {
      return jsonResponse({
        focus: "current",
        season: season(phase),
        current_week_label: "Week 1",
        members: [walker, ember, draftFan].map((user, index) => ({
          user,
          position: index + 1,
          match_record: "0-0",
          total_card_pool_count: 40
        }))
      });
    }
    if (path === "/api/v1/seasons/season-1") {
      return jsonResponse({ season: season(phase) });
    }
    if (path === "/api/v1/seasons/season-1/schedule") {
      return jsonResponse({ schedule });
    }
    if (path === "/api/v1/seasons/season-1/participants") {
      return jsonResponse({
        items: [walker, ember, draftFan].map((user, index) => ({
          id: `participant-${index + 1}`,
          user,
          role: index === 0 ? "commissioner" : "member",
          status: "active",
          joined_via: "commissioner_action",
          joined_at: "2026-05-25T12:00:00Z",
          removed_at: null,
          available_actions: []
        })),
        pending_invites: [],
        capabilities: { can_invite_users: false, can_remove_participants: false },
        pagination: { limit: 50, offset: 0, has_more: false }
      });
    }
    if (path === "/api/v1/seasons/season-1/standings") {
      return jsonResponse({ standings: [] });
    }
    const poolOwnerId = /^\/api\/v1\/seasons\/season-1\/card-pools\/(user-\d)$/.exec(path)?.[1];
    if (poolOwnerId) {
      return jsonResponse(pool(poolOwnerId));
    }
    if (path === "/api/v1/seasons/season-1/card-pool/breakdown") {
      return jsonResponse({ players: [] });
    }
    if (path === "/api/v1/seasons/season-1/playoffs/bracket-1") {
      return jsonResponse(
        plannedBracketEnvelope(3, { firstRoundStart: "2026-09-05", seedUserIds: { 1: walker.id, 2: ember.id, 3: draftFan.id } })
      );
    }
    if (path === "/api/v1/seasons/season-1/playoffs/bracket-1/regular-season") {
      return jsonResponse(regularSeasonSnapshot);
    }
    if (path === "/api/v1/seasons/season-1/playoffs") {
      return jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 });
    }
    return jsonResponse({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
}

function renderAt(path: string) {
  render(
    <MemoryDataRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
}

describe("Schedule and byes: the same players on every page", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("season page weekly matches", async () => {
    routeFetch("regular_season");
    renderAt("/seasons/season-1");

    const board = await screen.findByLabelText("Week 1 pairings");
    expect(within(board).getByRole("article", { name: "Match 1: Planeswalker vs Ember Mage" })).toBeTruthy();
    expect(within(board).getByRole("article", { name: "Bye: Draft Fan" })).toBeTruthy();
  });

  it("match page", async () => {
    routeFetch("regular_season");
    renderAt("/seasons/season-1/matches/match-1");
    expect(await screen.findByRole("heading", { name: "Planeswalker vs Ember Mage" })).toBeTruthy();
  });

  it("bye match page", async () => {
    routeFetch("regular_season");
    renderAt("/seasons/season-1/matches/match-bye");
    // Worded as the draft schedule and the dashboard word it (#733).
    expect(await screen.findByRole("heading", { name: "Draft Fan has a bye" })).toBeTruthy();
  });

  it("upcoming season draft schedule", async () => {
    routeFetch("scheduled");
    renderAt("/seasons/season-1");

    const schedule = await screen.findByRole("region", { name: "Draft schedule" });
    expect(await within(schedule).findByRole("article", { name: "Match 1: Planeswalker vs Ember Mage" })).toBeTruthy();
    expect(within(schedule).getByRole("article", { name: "Bye: Draft Fan" })).toBeTruthy();
  });

  it("commissioner dashboard schedule", async () => {
    routeFetch("regular_season");
    renderAt("/commissioner");

    const dashboardSchedule = await screen.findByLabelText("Current season schedule");
    expect(await within(dashboardSchedule).findByRole("rowheader", { name: "Planeswalker vs Ember Mage" })).toBeTruthy();
    expect(within(dashboardSchedule).getByRole("rowheader", { name: "Draft Fan has a bye" })).toBeTruthy();
  });
});

describe("Player names: the same names on every page", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("regular-season snapshot standings and match lines", async () => {
    routeFetch("regular_season");
    renderAt("/seasons/season-1/playoffs/bracket-1/regular-season");

    const standings = await screen.findByRole("region", { name: "Final standings" });
    for (const name of ["Planeswalker You", "Ember Mage", "Draft Fan"]) {
      expect(within(standings).getByRole("rowheader", { name })).toBeTruthy();
    }
    const results = screen.getByRole("region", { name: "Results by week" });
    expect(within(results).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "Planeswalker def. Ember Mage2–1",
      "Draft Fan had a bye"
    ]);
  });

  it("playoff bracket's seeds and matches", async () => {
    routeFetch("regular_season");
    renderAt("/seasons/season-1/playoffs/bracket-1");

    const seeds = await screen.findByRole("region", { name: "Seeds" });
    for (const name of ["Planeswalker", "Ember Mage", "Draft Fan"]) {
      expect(within(seeds).getByText(name)).toBeTruthy();
    }
    const playIn = screen.getByRole("article", { name: "Play-in" });
    expect(Array.from(playIn.querySelectorAll("b"), (name) => name.textContent)).toEqual(["Ember Mage", "Draft Fan"]);
    const championship = screen.getByRole("article", { name: "Championship" });
    expect(within(championship).getByText("Planeswalker")).toBeTruthy();
  });
});

describe("Season Pool Hide lands: the same lands hidden in every Season Pool list", () => {
  // One stored choice, as another list or an earlier visit left it (#469).
  beforeEach(() => {
    window.localStorage.setItem("psl.seasonPool.hideLands", "true");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  // Only the included Plains is hidden: the lands the player entered stay, a basic Forest too (#797).
  const shownCards = ["Helpful Hunter", "Forest", "Evolving Wilds", "Dryad Arbor", "Search for Azcanta"];

  it("Season Vault Season Pool", async () => {
    const user = userEvent.setup();
    routeFetch("regular_season");
    renderAt("/seasons/season-1/season-vault-deck-builder");

    await user.click(await screen.findByRole("button", { name: "Open left Season pool" }));
    const pool = screen.getByRole("region", { name: "Season pool" });
    await within(pool).findByRole("article", { name: "Helpful Hunter" });
    expect(within(pool).getByRole("checkbox", { name: "Hide lands" })).toHaveProperty("checked", true);
    expect(within(pool).getAllByRole("article").map((card) => card.getAttribute("aria-label"))).toEqual(shownCards);
    // The Season Vault's pool bar shows its range alone, with lands hidden (#788).
    expect(pool.querySelector(".psl-vault-results-count")?.textContent).toBe("1–5 of 5 · lands hidden");
  });

  it("season page pool pop-up", async () => {
    const user = userEvent.setup();
    routeFetch("regular_season");
    renderAt("/seasons/season-1");

    const board = await screen.findByLabelText("Week 1 pairings");
    await user.click(within(board).getByRole("button", { name: "View Ember Mage's card pool" }));
    const dialog = await screen.findByRole("dialog", { name: "Ember Mage's card pool, Week 1" });
    await within(dialog).findByRole("article", { name: "Helpful Hunter" });
    expect(within(dialog).getByRole("checkbox", { name: "Hide lands" })).toHaveProperty("checked", true);
    expect(within(dialog).getAllByRole("article").map((card) => card.getAttribute("aria-label"))).toEqual(shownCards);
    expect(within(dialog).getByText("6 cards")).toBeTruthy();
  });

});

describe("Weekly Add weeks: the same names on every page", () => {
  // The same table as the server's Weekly Add notifications (test_connected_areas.py): stored week 1
  // is Pre-Week 1 and stored week N + 1 is Week N (#451). The Weekly Add page and the commissioner
  // catch-up list both name weeks with weeklyAddWeekLabel.
  it.each([
    [1, "Pre-Week 1"],
    [2, "Week 1"],
    [3, "Week 2"]
  ])("stored week %i is %s", (storedWeek, name) => {
    expect(weeklyAddWeekLabel(storedWeek)).toBe(name);
  });
});

// Season Pool contents and totals (map row 1, #499): the Season page Card Pool table's Week N is round N,
// which the server counts through the Weekly Add's stored week N + 1, so its name is the Weekly Add's.
describe("Card Pool table weeks and packs: the Weekly Add's weeks, every League Table player", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("season page Card Pool table", async () => {
    vi.useFakeTimers({ now: new Date(WEEK_TWO_NOW), toFake: ["Date"] });
    routeFetch("regular_season");
    const routed = globalThis.fetch;
    const players = [walker, ember, draftFan];
    // During Week 2 the Weekly Add is still on stored week 2, Week 1's (#451).
    const weeklyAddCurrentWeek = 2;
    // Week 1's Total is Ember Mage's pool as of Week 1 (landPool, 6 copies besides the included land).
    const weekOneTotal = 6;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const path = url.pathname;
      if (path === "/api/v1/seasons/season-1") {
        return jsonResponse({
          season: { ...season("regular_season"), weekly_add_current_week: weeklyAddCurrentWeek }
        });
      }
      if (path === "/api/v1/seasons/season-1/schedule") {
        return jsonResponse({ schedule: twoWeekSchedule });
      }
      if (path === "/api/v1/seasons/season-1/standings") {
        return jsonResponse({
          standings: players.map((member, index) => ({
            rank: index + 1,
            member,
            match_record: "0-0",
            game_wins: 0,
            total_points: 0,
            power_ranking: "-"
          }))
        });
      }
      if (path === "/api/v1/seasons/season-1/card-pool/breakdown") {
        const total = url.searchParams.get("week") === "1" ? weekOneTotal : 84;
        return jsonResponse({
          players: players.map((user) => ({
            user_id: user.id,
            common: total,
            uncommon: 0,
            rare: 0,
            mythic: 0,
            total,
            packs_earned: 6,
            season_pack_count: 15
          }))
        });
      }
      return routed(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    renderAt("/seasons/season-1");

    const user = userEvent.setup();
    const poolRegion = await screen.findByRole("region", { name: "Players" });
    await user.click(within(poolRegion).getByRole("button", { name: "Card pools" }));
    // The page's one week picker (#693).
    const week = screen.getByRole("combobox", { name: "Week" }) as HTMLSelectElement;
    // It opens on the current week, Week 2, not the Weekly Add's (AID-420): by the Weekly Add's name for
    // that week, stored week 3, and it asks for round 2.
    expect(week.selectedOptions[0]?.textContent).toBe(weeklyAddWeekLabel(3));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/breakdown?week=2",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/card-pool/breakdown"))).toHaveLength(1);
    // Draft Fan's bye does not take them off the table.
    const table = within(poolRegion).getByRole("table", { name: "Pool rarity breakdown" });
    for (const name of ["Planeswalker", "Ember Mage", "Draft Fan"]) {
      expect(within(within(table).getByRole("row", { name: new RegExp(name) })).getByText("6 / 15")).toBeTruthy();
    }

    // A name opens that player's pool as of the table's week, and its count is the week's Total (#655).
    await user.selectOptions(week, "round-1");
    const emberTotal = () =>
      within(poolRegion).getByRole("row", { name: /Ember Mage/ }).lastElementChild?.textContent;
    await waitFor(() => expect(emberTotal()).toBe(String(weekOneTotal)));
    await user.click(within(poolRegion).getByRole("button", { name: "View Ember Mage's card pool" }));
    const dialog = await screen.findByRole("dialog", { name: "Ember Mage's card pool, Week 1" });
    expect(await within(dialog).findByText(`${weekOneTotal} cards`)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pools/user-2?limit=100&offset=0&week=1",
      expect.objectContaining({ credentials: "include" })
    );
  });
});

// Current week (map row 7, #514): on one pinned date, Monday of Week 2, every page is on Week 2. The server
// works out the profile's next opponent (`_current_round`) and the dashboard's week label
// (`_current_schedule_week_label`) for that date; the Season page works its week out from the schedule.
describe("Current week: the same week on every page", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(WEEK_TWO_NOW), toFake: ["Date"] });
    routeFetch("regular_season");
    const routed = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/api/v1/seasons/season-1/schedule") {
        return jsonResponse({ schedule: twoWeekSchedule });
      }
      if (path === "/api/v1/seasons/commissioner/dashboard") {
        const dashboard = (await (await routed(input, init)).json()) as Record<string, unknown>;
        return jsonResponse({ ...dashboard, current_week_label: "Week 2" });
      }
      if (path === "/api/v1/profile/me") {
        return jsonResponse({
          profile: {
            ...walker,
            timezone: null,
            selected_title: null,
            available_titles: [],
            current_season: {
              state: "current",
              season_id: "season-1",
              season_name: "Friday Sealed",
              opponent: {
                user_id: draftFan.id,
                username: draftFan.username,
                display_name: draftFan.display_name,
                match_id: "match-week-2"
              },
              has_bye: false
            },
            league_stats: {
              career_wins: 0,
              career_losses: 0,
              career_win_rate: "0%",
              most_wins_in_a_season: 0,
              best_regular_season_finish: null,
              longest_win_streak: 0
            },
            playoff_stats: {
              appearances: 0,
              wins: 0,
              losses: 0,
              win_rate: "0%",
              championships: 0,
              best_playoff_finish: null
            },
            vault_summary: {
              cards_available: 0,
              unique_printings: 0,
              cards_available_display: "0 (0)",
              decks_created: 0,
              total_vault_value_display: "Not available"
            }
          }
        });
      }
      return routed(input, init);
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("season page week picker, for the players, matches and card pools (#693)", async () => {
    renderAt("/seasons/season-1");

    const board = await screen.findByLabelText("Week 2 pairings");
    expect(within(board).getByRole("article", { name: "Match 1: Planeswalker vs Draft Fan" })).toBeTruthy();
    const week = screen.getByRole("combobox", { name: "Week" }) as HTMLSelectElement;
    expect(week.selectedOptions[0]?.textContent).toBe("Week 2");
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
  });

  it("commissioner dashboard week label and schedule", async () => {
    renderAt("/commissioner");
    expect(await screen.findByText(/ · Week 2 of \d+$/)).toBeTruthy();
    const schedule = screen.getByLabelText("Current season schedule");
    expect(await within(schedule).findByText("Week 2")).toBeTruthy();
  });

  // The Dashboard's season summary row names this week's opponent (#707).
  it("profile This week", async () => {
    renderAt("/profile");
    const summary = await screen.findByRole("region", { name: "Friday Sealed" });
    expect(await within(summary).findByText("This week vs Draft Fan")).toBeTruthy();
  });

  // Home's season band and Your match read the week from the schedule (#742).
  it("home season band and Your match", async () => {
    const routed = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/api/v1/profile/me") {
        const { profile } = (await (await routed(input, init)).json()) as { profile: Record<string, unknown> };
        // A player in the season has a record; Your week shows only for one.
        const currentSeason = { ...(profile.current_season as Record<string, unknown>), current_record: "1-0" };
        return jsonResponse({ profile: { ...profile, current_season: currentSeason } });
      }
      return routed(input, init);
    }) as unknown as typeof fetch;

    renderAt("/home");

    const season = await screen.findByRole("region", { name: "Friday Sealed" });
    expect(await within(season).findByText(/^Regular season · Week 2 of 2 · /)).toBeTruthy();
    const match = screen.getByRole("article", { name: "Your match" });
    expect(await within(match).findByText("vs Draft Fan")).toBeTruthy();
    expect(within(match).getByText("Week 2")).toBeTruthy();
  });
});

// Deck contents and ownership (map row 8, #495): the fixture of backend/tests/test_connected_areas.py.
// One season deck against a copy limit of 2. The server works out ownership and copy limits; the saved
// deck and the builder's check answer with these groups, and the builder shows them as they are.
const deckRows = [
  // Two of three copies owned, one over the limit.
  { id: "bolt", name: "Lightning Bolt", typeLine: "Instant", total: 3, uncovered: 1, allowed: 2 },
  // Owned only in a set outside the season, which the Season Pool does not show.
  { id: "elves", name: "Llanowar Elves", typeLine: "Creature — Elf Druid", total: 1, uncovered: 1, allowed: 2 },
  // Basic lands are always owned and have no copy limit (#333).
  { id: "plains", name: "Plains", typeLine: "Basic Land — Plains", total: 5, uncovered: 0, allowed: null },
  { id: "shock", name: "Shock", typeLine: "Instant", total: 1, uncovered: 0, allowed: 2 },
  // Snow basics are not exempt: one copy owned, three played.
  { id: "snow-plains", name: "Snow-Covered Plains", typeLine: "Basic Snow Land — Plains", total: 3, uncovered: 2, allowed: 2 }
];

function deckCard(row: (typeof deckRows)[number]): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    set: { id: "set-1", code: "fdn", name: "Foundations", released_at: null },
    collector_number: "1",
    rarity: "common",
    mana_cost: null,
    cmc: "1",
    type_line: row.typeLine,
    oracle_text: null,
    image_uris: {}
  };
}

const deckGroups = deckRows.map((row) => {
  const excess = row.allowed === null ? 0 : Math.max(0, row.total - row.allowed);
  return {
    name: row.name,
    representative_card: deckCard(row),
    total_quantity: row.total,
    owned_quantity: row.total - row.uncovered,
    uncovered_quantity: row.uncovered,
    has_ownership_warning: row.uncovered > 0,
    allowed_quantity: row.allowed,
    excess_quantity: excess,
    has_copy_limit_warning: excess > 0,
    selected_cards: Array.from({ length: row.total }, (_, index) => ({
      selected_card_id: `${row.id}-${index + 1}`,
      is_owned: index >= row.uncovered,
      has_ownership_warning: index < row.uncovered,
      card: deckCard(row)
    }))
  };
});

const fixtureDeck = {
  id: "season-deck-1",
  season_id: "season-1",
  owner_user_id: walker.id,
  name: "Fixture Deck",
  minimum_legal_card_count: 40,
  max_copies_per_card: 2,
  card_count: 13,
  position: 0,
  created_at: "2026-06-05T12:00:00Z",
  updated_at: "2026-06-05T12:00:00Z"
};

// Records the body of every ownership check the builder sends.
function deckFetch(checks: unknown[], groups: ReadonlyArray<{ total_quantity: number }> = deckGroups) {
  const deck = { ...fixtureDeck, card_count: groups.reduce((total, group) => total + group.total_quantity, 0) };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const path = url.pathname;
    if (path === "/api/v1/auth/me") {
      return jsonResponse({
        user: { ...walker, email: "walker@example.test", email_verified: true, disabled: false, roles: ["member"], permissions: [] }
      });
    }
    if (path === "/api/v1/seasons/season-1") {
      return jsonResponse({ season: { ...season("regular_season"), status: "active", max_copies_per_card: 2 } });
    }
    if (path === "/api/v1/seasons/season-1/card-pools/user-1") {
      return jsonResponse({
        pool: {
          season_id: "season-1",
          owner: walker,
          items: [],
          pagination: { limit: Number(url.searchParams.get("limit")), offset: 0, has_more: false }
        }
      });
    }
    if (path === "/api/v1/seasons/season-1/decks/ownership-check" && init?.method === "POST") {
      checks.push(JSON.parse(String(init.body)));
      return jsonResponse({ has_ownership_warnings: true, has_copy_limit_warnings: true, groups });
    }
    if (path === "/api/v1/seasons/season-1/decks/user-1") {
      return jsonResponse({ decks: [deck] });
    }
    if (path === "/api/v1/seasons/season-1/decks/user-1/season-deck-1") {
      return jsonResponse({
        deck: {
          ...deck,
          matches: [],
          has_minimum_size_warning: true,
          minimum_size_shortfall: 27,
          has_ownership_warnings: true,
          has_copy_limit_warnings: true,
          version: "season-version",
          groups
        }
      });
    }
    return jsonResponse({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
}

describe("Deck contents and ownership: the server's answer on every page", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("season deck builder tags", async () => {
    const checks: unknown[] = [];
    deckFetch(checks);
    const user = userEvent.setup();

    renderAt("/seasons/season-1/season-vault-deck-builder");
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Fixture Deck");
    await user.click(within(deckPanel).getByRole("button", { name: "List view" }));

    const status = within(deckPanel).getByRole("list", { name: "Deck status" });
    expect(await within(status).findByText("Ownership warning")).toBeTruthy();
    expect(within(status).getByText("Copy-limit warning")).toBeTruthy();
    for (const group of deckGroups) {
      const row = within(deckPanel)
        .getByRole("button", { name: `View details for ${group.name}` })
        .closest("li") as HTMLElement;
      expect([group.name, within(row).queryByTitle("Ownership warning") !== null]).toEqual([group.name, group.has_ownership_warning]);
      expect([group.name, within(row).queryByTitle("Copy limit warning") !== null]).toEqual([group.name, group.has_copy_limit_warning]);
    }
    // The builder asked about exactly the saved deck.
    expect(checks.at(-1)).toEqual({
      cards: deckRows.map((row) => ({ card_printing_id: row.id, quantity: row.total }))
    });
  });
});

// Card colors (map row 4, #835): every card window filters and counts a card by the colors the server
// saved for it, never by reading its mana cost.
const colorCards = [
  // Hybrid mana: black and green, not colorless.
  { name: "Daniels, Temporal Agent", manaCost: "{2}{B/G}{B/G}", colors: ["B", "G"], typeLine: "Legendary Creature — Human" },
  // Devoid: colorless, though its cost has {B}.
  { name: "Complete Disregard", manaCost: "{2}{B}", colors: [], typeLine: "Instant" },
  // No mana cost, and still blue.
  { name: "Ancestral Vision", manaCost: null, colors: ["U"], typeLine: "Sorcery" }
];
const cardsByColor = {
  B: ["Daniels, Temporal Agent"],
  G: ["Daniels, Temporal Agent"],
  U: ["Ancestral Vision"],
  C: ["Complete Disregard"]
};

function colorCard(index: number): Record<string, unknown> {
  const { colors, manaCost, name, typeLine } = colorCards[index] as (typeof colorCards)[number];
  return {
    id: `color-card-${index + 1}`,
    name,
    set: { id: "set-1", code: "fdn", name: "Foundations", released_at: "2024-11-15" },
    collector_number: String(index + 1),
    rarity: "rare",
    mana_cost: manaCost,
    cmc: "4",
    type_line: typeLine,
    oracle_text: null,
    image_uris: {},
    colors,
    finishes: ["nonfoil"]
  };
}

function colorPool(ownerId: string) {
  return {
    pool: {
      season_id: "season-1",
      owner: { id: ownerId, username: "embermage", display_name: "Ember Mage" },
      items: colorCards.map((_, index) => ({
        id: `color-entry-${index + 1}`,
        season_id: "season-1",
        owner_user_id: ownerId,
        card: colorCard(index),
        finish: "nonfoil",
        quantity: 1,
        updated_at: "2026-05-25T12:00:00Z",
        included_basic_land: false
      })),
      pagination: { limit: 100, offset: 0, has_more: false }
    }
  };
}

const colorDeckGroups = colorCards.map(({ name }, index) => ({
  name,
  representative_card: colorCard(index),
  total_quantity: 1,
  owned_quantity: 1,
  uncovered_quantity: 0,
  has_ownership_warning: false,
  allowed_quantity: 2,
  excess_quantity: 0,
  has_copy_limit_warning: false,
  selected_cards: [{ selected_card_id: `color-${index + 1}`, is_owned: true, has_ownership_warning: false, card: colorCard(index) }]
}));

function cardNames(container: HTMLElement): string[] {
  return within(container).queryAllByRole("article").map((card) => card.getAttribute("aria-label") ?? "");
}

// The cards a window lists under each color filter, one color at a time. A Season Pool or Vault
// filter applies on Search; a deck's applies at once.
async function cardsUnderEachColor(
  user: ReturnType<typeof userEvent.setup>,
  container: HTMLElement,
  filterButton: string,
  applyOnSearch: boolean
): Promise<Record<string, string[]>> {
  const shown: Record<string, string[]> = {};
  for (const color of Object.keys(cardsByColor)) {
    if (!within(container).queryByRole("checkbox", { name: color })) {
      await user.click(within(container).getByRole("button", { name: filterButton }));
    }
    await user.click(within(container).getByRole("checkbox", { name: color }));
    if (applyOnSearch) {
      await user.click(within(container).getByRole("button", { name: "Search" }));
    }
    shown[color] = cardNames(container);
    if (!within(container).queryByRole("checkbox", { name: color })) {
      await user.click(within(container).getByRole("button", { name: filterButton }));
    }
    await user.click(within(container).getByRole("checkbox", { name: color }));
  }
  return shown;
}

describe("Card colors: the colors the server saved, in every card window", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("Season Vault Season Pool", async () => {
    const user = userEvent.setup();
    routeFetch("regular_season", colorPool);
    renderAt("/seasons/season-1/season-vault-deck-builder");

    await user.click(await screen.findByRole("button", { name: "Open left Season pool" }));
    const pool = screen.getByRole("region", { name: "Season pool" });
    await within(pool).findByRole("article", { name: "Ancestral Vision" });
    expect(await cardsUnderEachColor(user, pool, "Colors", true)).toEqual(cardsByColor);
  });

  it("season page pool pop-up", async () => {
    const user = userEvent.setup();
    routeFetch("regular_season", colorPool);
    renderAt("/seasons/season-1");

    const board = await screen.findByLabelText("Week 1 pairings");
    await user.click(within(board).getByRole("button", { name: "View Ember Mage's card pool" }));
    const dialog = await screen.findByRole("dialog", { name: "Ember Mage's card pool, Week 1" });
    await within(dialog).findByRole("article", { name: "Ancestral Vision" });
    expect(await cardsUnderEachColor(user, dialog, "Mana", true)).toEqual(cardsByColor);
  });

  it("Vault", async () => {
    const user = userEvent.setup();
    const vaultFetch = vaultRouteFetch();
    const vault = {
      vault: {
        owner: { id: walker.id, username: walker.username, display_name: walker.display_name },
        items: colorCards.map((_, index) => ({
          id: `vault-entry-${index + 1}`,
          owner_user_id: walker.id,
          card: colorCard(index),
          finish: "nonfoil",
          personal_quantity: 1,
          season_floor_quantity: 0,
          total_quantity: 1,
          updated_at: "2026-05-25T12:00:00Z",
          season_holds: []
        })),
        vault_version: "vault-v1"
      }
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault") ? jsonResponse(vault) : vaultFetch(input, init)
    ) as unknown as typeof fetch;
    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    await within(vaultPanel).findByRole("article", { name: "Ancestral Vision" });
    expect(await cardsUnderEachColor(user, vaultPanel, "Colors", true)).toEqual(cardsByColor);
  });

  it("season deck builder: the colors it offers, its filter and Deck composition", async () => {
    deckFetch([], colorDeckGroups);
    const user = userEvent.setup();
    renderAt("/seasons/season-1/season-vault-deck-builder");

    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Fixture Deck");
    await within(deckPanel).findByRole("article", { name: "Ancestral Vision" });
    // A card counts under each of its colors.
    const colorRows = within(within(deckPanel).getByRole("list", { name: "Colors" })).getAllByRole("listitem");
    expect(colorRows.map((row) => row.textContent)).toEqual(["Blue: 1", "Black: 1", "Green: 1", "Colorless: 1"]);

    await user.click(within(deckPanel).getByRole("button", { name: "Deck colors" }));
    const offered = ["W", "U", "B", "R", "G", "C"].filter((color) => within(deckPanel).queryByRole("checkbox", { name: color }));
    expect(offered).toEqual(["U", "B", "G", "C"]);
    expect(await cardsUnderEachColor(user, deckPanel, "Deck colors", false)).toEqual(cardsByColor);
  });
});
