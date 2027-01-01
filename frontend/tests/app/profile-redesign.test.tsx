import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type NavigateFunction, useLocation, useNavigate } from "react-router-dom";

import { formatMatchMoment, formatMatchTime } from "../../src/app/formatTime";
import { loadProfileUnreadBadge } from "../../src/features/profile/profileUnreadBadge";
import { AppRoutes } from "../../src/routes/AppRoutes";
import { confirmStep, findLeaveDialog, findStepDialog } from "../confirmStep";
import { browserCascadedValue, cascadedValue, DESKTOP_VIEWPORT, inheritedValue, PHONE_VIEWPORT } from "../cssCascade";
import { MemoryDataRouter } from "../dataRouter";

// The Profile page redesign (#707, mockup v2): the header band and tabs, the Dashboard summary, the Season and Decks
// tabs, Notifications' Unread / All, and Settings' own Price currency.

// tests/setup.ts mocks the Notifications tab's count load; these tests set what it answers.
const originalFetch = globalThis.fetch;
const originalMatchMedia = window.matchMedia;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  window.matchMedia = originalMatchMedia;
  vi.useRealTimers();
});

// A start date within 11 months of today drops its year, so the tests that show Season 5's pin today (#985).
const TODAY = new Date("2026-12-15T17:00:00Z");

beforeEach(() => {
  vi.mocked(loadProfileUnreadBadge).mockReset().mockResolvedValue("");
});

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" }, ...init });
}

const STATS = (wins: number, losses: number, gameWins: number, gameLosses: number, lastPlayedAt: string | null = null) => ({
  matches_played: wins + losses,
  match_wins: wins,
  match_losses: losses,
  game_wins: gameWins,
  game_losses: gameLosses,
  match_win_rate: wins + losses === 0 ? null : `${Math.round((wins / (wins + losses)) * 100)}%`,
  game_win_rate: gameWins + gameLosses === 0 ? null : `${Math.round((gameWins / (gameWins + gameLosses)) * 100)}%`,
  last_played_at: lastPlayedAt
});

const seasonMatch = (week: number, opponent: string | null, result: "W" | "L" | null, games: [number, number] | null, deck: string | null) => ({
  match_id: `match-${week}`,
  round_label: `Round ${week}`,
  is_playoff: false,
  is_bye: opponent === null,
  opponent_display_name: opponent,
  result,
  is_forfeit: false,
  game_wins: games?.[0] ?? null,
  game_losses: games?.[1] ?? null,
  deck_name: deck,
  current_deck_name: deck
});

const CURRENT_SEASON = {
  state: "current",
  season_id: "season-4",
  season_name: "Season 4",
  allowed_set: { id: "set-trk", code: "trk", name: "Star Trek" },
  allowed_set_display: "Star Trek (TRK)",
  start_date: "2026-12-05",
  deck_size: 40,
  participant_limit: 9,
  current_record: "1-0",
  current_standing: "4th of 9",
  current_win_rate: "100%",
  packs_remaining: "7 packs (104 cards) left of 15",
  remaining_packs: 7,
  remaining_cards: 104,
  season_pack_count: 15,
  opponent: { user_id: "user-9", username: "wesley", display_name: "Wesley", match_id: "match-2" },
  has_bye: false,
  message: null,
  season_progress: {
    matches: [
      seasonMatch(1, "Guinan", "W", [2, 0], "Bridge Crew"),
      seasonMatch(2, "Wesley", null, null, null),
      seasonMatch(3, null, null, null, null)
    ],
    current_streak_result: "W",
    current_streak: 1,
    best_win_streak: 1,
    trend: [{ round_label: "Round 1", is_playoff: false, match_wins: 1, match_losses: 0, match_win_rate: "100%", game_wins: 2, game_losses: 0, is_forfeit: false }],
    record: STATS(1, 0, 2, 0),
    current_deck: { deck_id: "deck-bridge", name: "Bridge Crew", stats: STATS(1, 0, 2, 0) },
    pool_progress: { owned_card_names: 84, total_card_names: 677 }
  },
  running_season_name: null
};

const historyRow = (n: number, setName: string, setCode: string, finish: string, wins: number, losses: number, playoffs: string | null) => ({
  season_id: `season-${n}`,
  season_name: `Season ${n}`,
  set_name: setName,
  set_code: setCode,
  finish,
  match_wins: wins,
  match_losses: losses,
  game_wins: wins * 2,
  game_losses: losses * 2,
  match_win_rate: `${Math.round((wins / (wins + losses)) * 100)}%`,
  game_win_rate: "50%",
  playoff_result: playoffs
});

// Oldest first, as the server sends it.
const HISTORY = [
  historyRow(1, "Foundations", "fdn", "6th of 9", 4, 5, null),
  historyRow(2, "Bloomburrow", "blb", "4th of 9", 5, 4, "Quarterfinals"),
  historyRow(3, "Duskmourn", "dsk", "2nd of 9", 6, 3, "Runner-up")
];

function profileBody(overrides: Record<string, unknown> = {}) {
  return {
    id: "user-1",
    username: "worf",
    display_name: "Worf",
    avatar_url: null,
    timezone: null,
    price_currency: "usd",
    selected_title: { id: "title-1", name: "Klingon Champion" },
    available_titles: [
      { id: "title-1", name: "Klingon Champion" },
      { id: "title-2", name: "Draft Master" }
    ],
    current_season: CURRENT_SEASON,
    league_stats: {
      career_wins: 15,
      career_losses: 12,
      career_win_rate: "56%",
      most_wins_in_a_season: 6,
      best_regular_season_finish: "2nd",
      longest_win_streak: 5
    },
    playoff_stats: { appearances: 2, wins: 3, losses: 2, win_rate: "60%", championships: 0, best_playoff_finish: "Runner-up" },
    vault_summary: {
      cards_available: 1064,
      unique_printings: 802,
      cards_available_display: "1,064 (802)",
      decks_created: 7,
      total_vault_value_display: "$412.50"
    },
    streak: { recent_results: ["L", "W"], current_streak_result: "W", current_streak: 1, best_win_streak: 5, worst_losing_streak: 3 },
    recent_matches: [
      {
        match_id: "match-1",
        season_id: "season-4",
        season_name: "Season 4",
        round_label: "Round 1",
        is_playoff: false,
        opponent_display_name: "Guinan",
        won: true,
        is_forfeit: false,
        game_wins: 2,
        game_losses: 0,
        deck_name: "Bridge Crew",
        current_deck_name: "Bridge Crew"
      }
    ],
    season_history: HISTORY,
    league_insights: { most_played_color: "R", most_played_color_matches: 11, toughest_opponent: null, sweep_rate: null, sweeps: 0, sweep_matches: 0 },
    deck_spotlight: null,
    ...overrides
  };
}

const deckMatch = (id: string, week: number, opponent: string, won: boolean, games: [number, number], playedAt: string) => ({
  match_id: id,
  week_number: week,
  is_playoff: false,
  opponent_display_name: opponent,
  won,
  game_wins: games[0],
  game_losses: games[1],
  played_at: playedAt
});

const deckRecord = (
  id: string | null,
  seasonN: number,
  name: string,
  wins: number,
  losses: number,
  lastPlayedAt: string,
  matches: unknown[],
  playedAs: string | null = null
) => ({
  deck_id: id,
  season_id: `season-${seasonN}`,
  season_name: `Season ${seasonN}`,
  name,
  played_as: playedAs,
  representative_card: null,
  stats: STATS(wins, losses, wins * 2, losses, lastPlayedAt),
  matches
});

const DECKS = [
  deckRecord("deck-bridge", 4, "Bridge Crew", 1, 0, "2026-12-06T20:00:00Z", [
    deckMatch("match-1", 1, "Guinan", true, [2, 0], "2026-12-06T20:00:00Z")
  ]),
  deckRecord("deck-night", 3, "Night Shift", 7, 3, "2026-10-24T20:00:00Z", [
    deckMatch("match-31", 1, "Crusher", true, [2, 0], "2026-09-12T20:00:00Z")
  ]),
  deckRecord("deck-build", 3, "Night Shift (week 2 build)", 1, 1, "2026-09-19T20:00:00Z", [], "Selesnya go-wide"),
  deckRecord(null, 1, "Boros Aggro", 4, 5, "2026-04-02T20:00:00Z", [])
];

function seasonDetail(n: number) {
  return {
    season: {
      season_id: `season-${n}`,
      season_name: `Season ${n}`,
      allowed_set: { id: "set-dsk", code: "dsk", name: "Duskmourn" },
      allowed_set_display: "Duskmourn (DSK)",
      final_standing: "2nd of 9",
      playoff_result: "Runner-up",
      pool_cards: 224,
      season_pack_count: 15,
      season_progress: {
        matches: [
          { ...seasonMatch(1, "Crusher", "W", [2, 0], "Night Shift"), match_id: "match-31" },
          { ...seasonMatch(2, "Data", "L", [1, 2], "Night Shift"), match_id: "match-32", round_label: "Final", is_playoff: true }
        ],
        current_streak_result: "L",
        current_streak: 1,
        best_win_streak: 4,
        trend: [],
        record: STATS(6, 3, 14, 9),
        current_deck: null,
        pool_progress: null
      },
      decks_used: [DECKS[1]]
    }
  };
}

interface ServerOptions {
  permissions?: string[];
  profile?: Record<string, unknown>;
  decks?: unknown[];
  notifications?: unknown[];
}

function profileServer({ permissions = ["season_decks.read"], profile = profileBody(), decks = DECKS, notifications = [] }: ServerOptions = {}) {
  const heldReplies: Array<() => void> = [];
  const server = {
    profile,
    holdLists: false,
    holdReads: false,
    release: () => heldReplies.shift()?.(),
    fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/v1/auth/me" && method === "GET") {
        return jsonResponse({
          user: {
            id: "user-1",
            email: "worf@example.test",
            username: "worf",
            display_name: "Worf",
            email_verified: true,
            disabled: false,
            roles: ["member"],
            permissions,
            titles: [],
            timezone: null
          }
        });
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        return jsonResponse({ profile: server.profile });
      }
      if (url === "/api/v1/profile/me" && method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        server.profile = { ...server.profile, ...body };
        return jsonResponse({ profile: server.profile });
      }
      const season = /^\/api\/v1\/profile\/me\/seasons\/season-(\d+)$/.exec(url);
      if (season && method === "GET") {
        return ["1", "2", "3", "4"].includes(season[1])
          ? jsonResponse(seasonDetail(Number(season[1])))
          : jsonResponse({ error: { code: "profile_season_not_found", message: "Season not found." } }, { status: 404 });
      }
      if (url === "/api/v1/profile/me/season-decks" && method === "GET") {
        return permissions.includes("season_decks.read")
          ? jsonResponse({ decks })
          : jsonResponse({ error: { code: "permission_required", message: "Permission required." } }, { status: 403 });
      }
      const list = /^\/api\/v1\/seasons\/notifications\?status=(unread|all)&limit=25&offset=(\d+)$/.exec(url);
      if (list && method === "GET") {
        const items = (notifications as Array<{ status: string }>).filter((item) => list[1] === "all" || item.status === "unread");
        const reply = jsonResponse({ items, pagination: { limit: 25, offset: 0, has_more: false } });
        return server.holdLists ? new Promise<Response>((resolve) => heldReplies.push(() => resolve(reply))) : reply;
      }
      const read = /^\/api\/v1\/seasons\/notifications\/(notification-\d+)\/read$/.exec(url);
      if (read && method === "POST") {
        const item = (notifications as Array<{ id: string }>).find((candidate) => candidate.id === read[1]);
        const reply = jsonResponse({ notification: { ...item, status: "read", read_at: "2026-12-15T17:00:00Z" } });
        return server.holdReads ? new Promise<Response>((resolve) => heldReplies.push(() => resolve(reply))) : reply;
      }
      if (url === "/api/v1/auth/logout" && method === "POST") {
        return new Response(undefined, { status: 204 });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    })
  };
  return server;
}

const notice = (n: number, status: "unread" | "read") => ({
  id: `notification-${n}`,
  season_id: "season-4",
  actor_user_id: "user-2",
  type: "match_result",
  status,
  title: "Match result confirmed",
  body: `Data confirmed the Week ${n} result.`,
  resource_type: "season_match",
  resource_id: `match-${n}`,
  invite_actionable: null,
  season_name: "Season 4",
  actor_name: "Data",
  metadata: {},
  read_at: status === "read" ? "2026-12-14T12:00:00Z" : null,
  archived_at: null,
  created_at: "2026-12-14T12:00:00Z"
});

let currentPath = "";
let probeNavigate: NavigateFunction = () => undefined;
function PathProbe() {
  const location = useLocation();
  currentPath = `${location.pathname}${location.search}`;
  probeNavigate = useNavigate();
  return null;
}

function renderProfile(path = "/profile") {
  return render(
    <MemoryDataRouter initialEntries={[path]}>
      <AppRoutes />
      <PathProbe />
    </MemoryDataRouter>
  );
}

async function openedProfile(path = "/profile") {
  renderProfile(path);
  await screen.findByRole("heading", { name: "worf" });
  return screen.getByRole("tablist", { name: "Profile" });
}

function tabNames(list: HTMLElement): string[] {
  return within(list)
    .getAllByRole("tab")
    .map((tab) => tab.textContent ?? "");
}

describe("Profile header band and tabs (#707)", () => {
  it("shows the avatar's initials, name, title and season chips, Edit profile and the five tabs", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    const tabs = await openedProfile();

    // No picture: the initials stand in (#683).
    expect(screen.getByRole("img", { name: "worf profile picture" }).getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
    expect(screen.getByText("Klingon Champion").className).toBe("psl-profile-chip");
    expect(screen.getByText("Season 4 · 4th of 9").className).toBe("psl-season-stage");
    expect(screen.getByRole("button", { name: "Edit profile" }).className).toBe("button");
    expect(tabNames(tabs)).toEqual(["Dashboard", "Season", "Decks", "Notifications", "Settings"]);
    expect(screen.getByRole("tab", { name: "Dashboard", selected: true })).toBeTruthy();
    expect(screen.getByRole("tabpanel", { name: "Dashboard" })).toBeTruthy();
  });

  it("shrinks the band to the avatar, name and Edit profile off the Dashboard (frames 2 and 3)", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=season");

    expect(document.querySelector(".psl-profile-band")?.className).toBe("box psl-profile-band is-compact");
    expect(screen.queryByText("Klingon Champion")).toBeNull();
    expect(screen.queryByText("Season 4 · 4th of 9")).toBeNull();
    expect(screen.getByRole("button", { name: "Edit profile" })).toBeTruthy();
    // The tabs scroll inside a box that holds still, so the phone fade stays on the right edge.
    expect(screen.getByRole("tablist", { name: "Profile" }).parentElement?.className).toBe("psl-profile-tabs-wrap psl-scroll-fade");
  });

  it("counts the unread messages on the Notifications tab from one load when the profile opens", async () => {
    vi.mocked(loadProfileUnreadBadge).mockResolvedValue("3");
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile();

    expect(await screen.findByRole("tab", { name: "Notifications 3 unread notifications" })).toBeTruthy();
    expect(loadProfileUnreadBadge).toHaveBeenCalledTimes(1);
  });

  it("keeps the tab in the address, so Back returns to the previous tab and ?view= still opens one", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile();
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    expect(currentPath).toBe("/profile?tab=settings");
    expect(screen.getByRole("tabpanel", { name: "Settings" })).toBeTruthy();

    await act(async () => {
      await probeNavigate(-1);
    });
    expect(currentPath).toBe("/profile");
    expect(screen.getByRole("tab", { name: "Dashboard", selected: true })).toBeTruthy();
    cleanup();

    await openedProfile("/profile?view=settings");
    expect(screen.getByRole("tab", { name: "Settings", selected: true })).toBeTruthy();
    cleanup();

    await openedProfile("/profile?tab=nonsense");
    expect(screen.getByRole("tab", { name: "Dashboard", selected: true })).toBeTruthy();
  });

  it("edits the username and title in the band, and Cancel drops the edit", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile();
    await user.click(screen.getByRole("button", { name: "Edit profile" }));
    const username = screen.getByLabelText("Username");
    await user.clear(username);
    await user.type(username, "worf2");
    expect(screen.getByRole("option", { name: "No title" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByLabelText("Username")).toBeNull();
    expect(screen.getByRole("heading", { name: "worf" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Edit profile" }));
    expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("worf");
    await user.clear(screen.getByLabelText("Username"));
    await user.type(screen.getByLabelText("Username"), "worf2");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await findStepDialog("Save profile summary");
    expect(within(dialog).getByText("Save your profile summary? Username worf2, title Klingon Champion.")).toBeTruthy();
  });
});

describe("Profile Dashboard (#707)", () => {
  it("sums up the current season in one row that opens the Season tab", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile();
    const row = screen.getByRole("region", { name: "Season 4 · Star Trek" });
    expect(row.textContent).toBe("Season 4 · Star Trek·4th of 9·1-0·This week vs Wesley: No result yetSeason details ›");

    await user.click(within(row).getByRole("link", { name: "Season details" }));
    expect(currentPath).toBe("/profile?tab=season");
    expect(screen.getByRole("tab", { name: "Season", selected: true })).toBeTruthy();
  });

  it.each([
    [
      { state: "upcoming", season_id: "season-5", season_name: "Season 5", allowed_set: { id: "set-fdn", code: "fdn", name: "Foundations" }, start_date: "2027-02-27" },
      "Season 5 · Foundations·Starts Sat, Feb 27"
    ],
    [{ state: "none", season_id: null, season_name: null }, "Not in a season right now"]
  ])("keeps the summary row without a current season", async (season, text) => {
    vi.useFakeTimers({ now: TODAY, toFake: ["Date"] });
    globalThis.fetch = profileServer({ profile: profileBody({ current_season: season }) }).fetch as unknown as typeof fetch;

    await openedProfile();

    const row = document.querySelector(".psl-profile-summary-row")!;
    expect(row.textContent).toBe(`${text}Season details ›`);
  });

  it("shows League, with Best playoff finish, beside Recent form, then the Deck spotlight and the Vault", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile();

    const league = screen.getByRole("region", { name: "League" });
    expect(within(league).getByText("Finished seasons, playoffs included")).toBeTruthy();
    expect(within(league).getByText("Best playoff finish").nextElementSibling?.textContent).toBe("Runner-up");
    expect(screen.getByRole("region", { name: "Recent form" })).toBeTruthy();
    const vault = screen.getByRole("region", { name: "Vault" });
    expect(within(vault).getByText("Total value").nextElementSibling?.textContent).toBe("$412.50");
    expect(within(vault).getByRole("link", { name: "Open Vault" }).getAttribute("href")).toBe("/vault");
    // Win rate by season and the history are on the Season tab now.
    expect(screen.queryByRole("region", { name: "Win rate by season" })).toBeNull();
  });
});

describe("Profile Season tab (#707)", () => {
  it("picks the current season first, then past seasons newest first, and keeps the pick in the address", async () => {
    const server = profileServer();
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=season");
    const picker = screen.getByRole("combobox", { name: "Season" });
    expect(within(picker).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Season 4 · Star Trek (TRK) · current",
      "Season 3 · Duskmourn (DSK)",
      "Season 2 · Bloomburrow (BLB)",
      "Season 1 · Foundations (FDN)"
    ]);
    const current = screen.getByRole("region", { name: "Current season" });
    expect(within(current).getByText("Packs remaining").nextElementSibling?.textContent).toBe("7 of 15 · 104 cards");
    expect(within(current).getByText("Deck size · player limit").nextElementSibling?.textContent).toBe("40 · 9 players");
    expect(within(current).getByText("This week").nextElementSibling?.textContent).toBe("vs Wesley · No result yet");

    await user.selectOptions(picker, "season-3");
    expect(currentPath).toBe("/profile?tab=season&season=season-3");
    const finished = await screen.findByRole("region", { name: "Finished season" });
    // A player in the current season sees only the picked one, never an empty "Current season" panel.
    expect(screen.queryByRole("region", { name: "Current season" })).toBeNull();
    expect(within(finished).getByText("Final standing").nextElementSibling?.textContent).toBe("2nd of 9");
    expect(within(finished).getByText("Longest win streak").nextElementSibling?.textContent).toBe("4");
    expect(within(finished).getByText("Playoffs").nextElementSibling?.textContent).toBe("Runner-up");
    expect(within(finished).getByText("Pool size").nextElementSibling?.textContent).toBe("224 cards · 15 packs");
    expect(server.fetch).toHaveBeenCalledWith("/api/v1/profile/me/seasons/season-3", expect.anything());

    // Past seasons leaves out the current one and marks the one shown.
    const past = screen.getByRole("region", { name: "Past seasons" });
    const rows = within(past).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.querySelector("td")?.textContent)).toEqual(["Season 3", "Season 2", "Season 1"]);
    expect(within(rows[0]).getByText("Showing")).toBeTruthy();
    await user.click(within(rows[1]).getByRole("button", { name: "View Season 2" }));
    expect(currentPath).toBe("/profile?tab=season&season=season-2");
  });

  it("opens the Decks tab on that season from See in Decks", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=season&season=season-3");
    await user.click(await screen.findByRole("link", { name: "See in Decks" }));

    expect(currentPath).toBe("/profile?tab=decks&season=season-3");
    expect((await screen.findByRole("combobox", { name: "Season" }) as HTMLSelectElement).value).toBe("season-3");
  });

  it("shows the default season for a season the player wasn't in, without an error", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=season&season=season-99");

    expect((screen.getByRole("combobox", { name: "Season" }) as HTMLSelectElement).value).toBe("season-4");
    expect(screen.getByRole("region", { name: "Current season" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("hides the picker without seasons and says so", async () => {
    globalThis.fetch = profileServer({
      profile: profileBody({ current_season: { state: "none", season_id: null, season_name: null }, season_history: [] })
    }).fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=season");

    expect(screen.queryByRole("combobox", { name: "Season" })).toBeNull();
    expect(screen.getByText("No active season")).toBeTruthy();
    expect(screen.getByText("No current season details are available.")).toBeTruthy();
    expect(screen.getByText("No past seasons yet.")).toBeTruthy();
  });
});

describe("Profile Decks tab (#707)", () => {
  it("lists every season deck with matches, the current one marked and open, and sorts and filters them", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=decks");
    expect(await screen.findByText("4 season decks with matches")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Season decks" });
    const names = () =>
      within(table)
        .getAllByRole("row")
        .filter((row) => row.querySelector(".psl-profile-deck-name"))
        .map((row) => row.querySelector(".psl-profile-deck-name")?.textContent);
    expect(names()).toEqual(["Bridge Crew", "Night Shift", "Night Shift (week 2 build)", "Boros Aggro"]);
    const current = within(table).getByRole("button", { name: "Matches with Bridge Crew" });
    expect(current.getAttribute("aria-expanded")).toBe("true");
    expect(current.closest("tr")?.className).toBe("is-viewer");
    expect(within(table).getByRole("link", { name: "Match details: Week 1 vs Guinan" }).getAttribute("href")).toBe(
      "/seasons/season-4/matches/match-1"
    );
    expect(within(table).getByText('renamed from "Selesnya go-wide"')).toBeTruthy();

    await user.selectOptions(screen.getByRole("combobox", { name: "Sort" }), "matches");
    expect(names()).toEqual(["Night Shift", "Boros Aggro", "Night Shift (week 2 build)", "Bridge Crew"]);
    await user.click(screen.getByRole("button", { name: "Sort direction: descending" }));
    expect(names()).toEqual(["Bridge Crew", "Night Shift (week 2 build)", "Boros Aggro", "Night Shift"]);

    await user.selectOptions(screen.getByRole("combobox", { name: "Season" }), "season-3");
    expect(names()).toEqual(["Night Shift (week 2 build)", "Night Shift"]);
    expect(currentPath).toBe("/profile?tab=decks&season=season-3");
  });

  it("says when no season deck has a counted match", async () => {
    globalThis.fetch = profileServer({ decks: [] }).fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=decks");

    expect(await screen.findByText("No season deck has a counted match yet.")).toBeTruthy();
  });

  it("says the tab isn't available without the season deck read, and asks for no decks", async () => {
    const server = profileServer({ permissions: [] });
    globalThis.fetch = server.fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=decks");

    expect(screen.getByText("Season decks aren't available to your account.")).toBeTruthy();
    expect(server.fetch.mock.calls.map(([input]) => String(input))).not.toContain("/api/v1/profile/me/season-decks");
  });
});

describe("Profile Notifications tab (#707)", () => {
  it("lists messages as a list, and All shows read ones without the dot (#697)", async () => {
    const server = profileServer({ notifications: [notice(1, "unread"), notice(2, "read")] });
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    const panel = screen.getByRole("tabpanel", { name: "Notifications" });
    const list = await within(panel).findByRole("list", { name: "Messages" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);

    await user.click(within(panel).getByRole("button", { name: "All" }));
    const messages = () => within(within(panel).getByRole("list", { name: "Messages" })).getAllByRole("button");
    await waitFor(() => expect(messages()).toHaveLength(2));
    expect(server.fetch).toHaveBeenCalledWith("/api/v1/seasons/notifications?status=all&limit=25&offset=0", expect.anything());
    const [unread, read] = messages();
    expect(unread.querySelector(".psl-notification-dot.is-read")).toBeNull();
    expect(read.querySelector(".psl-notification-dot.is-read")).toBeTruthy();
  });

  it("opens the picked message under its row on a phone (#709)", async () => {
    window.matchMedia = vi.fn(() => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    })) as unknown as typeof window.matchMedia;
    globalThis.fetch = profileServer({ notifications: [notice(1, "unread"), notice(2, "unread")] }).fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    const panel = screen.getByRole("tabpanel", { name: "Notifications" });
    const [first] = await within(panel).findAllByRole("listitem");
    await user.click(within(first).getByRole("button"));

    expect(within(first).getByRole("link", { name: "Open match" })).toBeTruthy();
    expect(panel.querySelectorAll(".psl-profile-notification-detail")).toHaveLength(1);
  });

  it("loads no unread count after logout when a held read answers (D-222)", async () => {
    const server = profileServer({ notifications: [notice(1, "unread")] });
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    const [item] = await screen.findAllByRole("listitem");
    server.holdReads = true;
    await user.click(within(item).getByRole("button"));
    vi.mocked(loadProfileUnreadBadge).mockClear();
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await confirmStep(user, "Sign out");
    await screen.findByRole("button", { name: "Log in" });

    await act(async () => {
      server.release();
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
    expect(loadProfileUnreadBadge).not.toHaveBeenCalled();
  });

  it("refreshes the count once a message is read while the player is signed in", async () => {
    globalThis.fetch = profileServer({ notifications: [notice(1, "unread")] }).fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    const [item] = await screen.findAllByRole("listitem");
    vi.mocked(loadProfileUnreadBadge).mockClear();
    await user.click(within(item).getByRole("button"));

    await waitFor(() => expect(loadProfileUnreadBadge).toHaveBeenCalledTimes(1));
  });
});

describe("Profile Settings tab (#707)", () => {
  it("saves the price currency in its own section with a confirm", async () => {
    const server = profileServer();
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=settings");
    expect(screen.getByRole("heading", { name: "Prices" })).toBeTruthy();
    expect(screen.getByText("Used for card and Vault values.")).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save currency" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.selectOptions(screen.getByLabelText("Price currency"), "eur");
    await user.click(save);
    await confirmStep(user, "Save currency");

    await waitFor(() =>
      expect(server.fetch).toHaveBeenCalledWith(
        "/api/v1/profile/me",
        expect.objectContaining({ body: JSON.stringify({ price_currency: "eur" }), method: "PATCH" })
      )
    );
    expect(await screen.findByText("Price currency saved.")).toBeTruthy();
  });

  it("asks before another tab drops an unsaved currency", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=settings");
    await user.selectOptions(screen.getByLabelText("Price currency"), "eur");
    await user.click(screen.getByRole("tab", { name: "Dashboard" }));

    const dialog = await findLeaveDialog();
    expect(within(dialog).getByText("You have unsaved changes to your price currency. Leave without saving?")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Stay" }));
    expect(currentPath).toBe("/profile?tab=settings");
    expect((screen.getByLabelText("Price currency") as HTMLSelectElement).value).toBe("eur");
  });
});

// app.css at the mockup's sizes (#707, frames 1, 2, 4 and 6), worked out by the shared cascade helper.
describe("Profile layout (app.css, #707)", () => {
  const css = (element: Element | null, property: string, viewport = DESKTOP_VIEWPORT) =>
    cascadedValue(element!, property, [], viewport);

  it("draws the band, its tabs and the Dashboard as the mockup's frame 1, stacked on a phone (frame 6)", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    const tabs = await openedProfile();

    const hero = document.querySelector(".psl-profile-hero");
    expect(css(document.querySelector(".psl-profile-band"), "padding")).toBe("0");
    expect(css(hero, "display")).toBe("flex");
    expect(css(hero, "gap")).toBe("1.125rem");
    expect(css(hero, "padding")).toBe("1rem 1.25rem");
    const avatar = document.querySelector("img.psl-profile-avatar");
    expect(css(avatar, "width")).toBe("4.75rem");
    expect(css(avatar, "width", PHONE_VIEWPORT)).toBe("3.25rem");
    expect(css(screen.getByRole("heading", { name: "worf" }), "font-size")).toBe("1.625rem");
    expect(css(screen.getByText("Klingon Champion"), "border-radius")).toBe("13px");
    expect(css(screen.getByText("Season 4 · 4th of 9"), "color")).toBe("var(--psl-chip-green-text)");

    const open = within(tabs).getByRole("tab", { name: "Dashboard" });
    expect(css(open, "padding")).toBe("0.75rem 0.875rem 0.625rem");
    expect(css(open, "border-bottom-color")).toBe("var(--accent-gold)");
    expect(css(open, "color")).toBe("var(--accent-gold-hover)");
    expect(css(within(tabs).getByRole("tab", { name: "Season" }), "color")).toBe("var(--psl-text-muted)");
    expect(css(tabs, "overflow-x", PHONE_VIEWPORT)).toBe("auto");
    expect(css(tabs.parentElement, "position", PHONE_VIEWPORT)).toBe("relative");

    const summary = document.querySelector(".psl-profile-summary-row");
    expect(css(summary, "display")).toBe("flex");
    expect(css(summary, "padding")).toBe("0.75rem 1rem");
    expect(css(document.querySelector(".psl-profile-main"), "grid-template-columns", PHONE_VIEWPORT)).toBe(
      "minmax(0, 1fr)"
    );
    const ring = document.querySelector(".psl-profile-ring");
    expect(css(ring, "width")).toBe("4.875rem");
    expect(css(document.querySelector(".psl-profile-streak-chip"), "width")).toBe("1.5rem");
    expect(css(document.querySelector(".psl-profile-kv"), "grid-template-columns")).toBe("repeat(2, minmax(0, 1fr))");
  });

  it("shrinks the band off the Dashboard and leaves only the tabs on a phone (frames 2 and 6)", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=season");

    expect(css(document.querySelector("img.psl-profile-avatar"), "width")).toBe("3.25rem");
    expect(css(document.querySelector(".psl-profile-hero"), "display", PHONE_VIEWPORT)).toBe("none");
    const current = screen.getByRole("region", { name: "Current season" });
    const strips = current.querySelectorAll(".psl-profile-strip");
    expect(css(strips[0], "grid-template-columns")).toBe("repeat(5, minmax(0, 1fr))");
    expect(css(strips[0], "grid-template-columns", PHONE_VIEWPORT)).toBe("repeat(3, minmax(0, 1fr))");
    expect(css(strips[1], "grid-template-columns")).toBe("repeat(4, minmax(0, 1fr))");
    expect(css(strips[1], "grid-template-columns", PHONE_VIEWPORT)).toBe("repeat(2, minmax(0, 1fr))");
    expect(css(within(current).getByText("Standing").nextElementSibling, "font-size")).toBe("1.25rem");
    expect(css(within(current).getByText("This week").nextElementSibling, "font-size")).toBe("0.9375rem");
    const past = screen.getByRole("region", { name: "Past seasons" });
    expect(css(within(past).getByRole("columnheader", { name: "Set" }), "display", PHONE_VIEWPORT)).toBe("none");
  });

  it("puts the list beside the message on a desktop and stacks them on a phone (frame 4, #709)", async () => {
    globalThis.fetch = profileServer({ notifications: [notice(1, "unread")] }).fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=notifications");
    await screen.findByRole("list", { name: "Messages" });

    const layout = document.querySelector(".psl-profile-notifications-layout");
    expect(css(layout, "grid-template-columns")).toBe("minmax(0, 1fr) minmax(0, 1fr)");
    expect(css(layout, "grid-template-columns", PHONE_VIEWPORT)).toBe("minmax(0, 1fr)");
    const row = document.querySelector(".psl-profile-notification-item");
    expect(css(row, "grid-template-columns")).toBe("0.75rem minmax(0, 1fr) auto");
    expect(css(row?.querySelector(".psl-notification-dot") ?? null, "background")).toBe("var(--accent-gold)");
  });
});

// Round 1 of the D-215 side-by-side check (#707, AID-915): what the compare of mockup v2 with the page found.
describe("Profile after the mockup check (#707, round 1)", () => {
  function onPhone() {
    window.matchMedia = vi.fn(() => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    })) as unknown as typeof window.matchMedia;
  }

  const invite = {
    ...notice(3, "unread"),
    season_id: "season-5",
    season_name: "Season 5",
    actor_user_id: null,
    actor_name: null,
    type: "season_invite",
    title: "Season invite",
    body: "You're invited.",
    resource_type: "season_invite",
    resource_id: "invite-5"
  };
  const rules = {
    ...notice(4, "unread"),
    actor_user_id: null,
    actor_name: null,
    type: "season_rules_updated",
    title: "Season rules updated",
    body: "The rules changed.",
    resource_type: "season",
    resource_id: "season-4"
  };
  const upcoming = {
    state: "upcoming",
    season_id: "season-5",
    season_name: "Season 5",
    allowed_set: { id: "set-fdn", code: "fdn", name: "Foundations" },
    allowed_set_display: "Foundations (FDN)",
    start_date: "2027-02-27",
    deck_size: 40,
    participant_limit: 10
  };
  const lines = (row: Element) =>
    [...row.querySelectorAll(".psl-notification-item-title, .psl-notification-item-line")].map((line) => line.textContent);

  it("lists each message in two lines, the mockup's wording where the list has it", async () => {
    globalThis.fetch = profileServer({ notifications: [notice(1, "unread"), invite, rules] }).fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=notifications");
    const list = await screen.findByRole("list", { name: "Messages" });

    expect(within(list).getAllByRole("button").map(lines)).toEqual([
      ["Data confirmed a result", "Season 4"],
      ["You're invited to Season 5", "From PSL"],
      ["Season rules were updated", "Season 4"]
    ]);
  });

  it("keeps the picked message in the Unread list on a desktop, and heads it with its event and the house time", async () => {
    globalThis.fetch = profileServer({ notifications: [notice(1, "unread"), notice(2, "unread")] }).fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    const list = await screen.findByRole("list", { name: "Messages" });
    await user.click(within(list).getAllByRole("button")[0]);

    const message = await screen.findByRole("article", { name: "Message" });
    await waitFor(() => expect(within(list).getAllByRole("button")[0].querySelector(".psl-notification-dot.is-read")).toBeTruthy());
    expect(within(list).getAllByRole("button")).toHaveLength(2);
    expect(within(list).getAllByRole("button")[0].getAttribute("aria-current")).toBe("true");
    expect(within(message).getByRole("heading").textContent).toBe("Season 4 – Match result confirmed");
    expect(message.querySelector(".psl-profile-notification-from")?.textContent).toBe(
      `From Data · ${formatMatchTime("2026-12-14T12:00:00Z")}`
    );
  });

  it("dates a deck's last match, as the mockup's Dec 6, also within the last week", async () => {
    // Two days ago, when a relative time would read as a weekday.
    const lastPlayed = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    globalThis.fetch = profileServer({
      decks: [{ ...DECKS[0], stats: { ...DECKS[0].stats, last_played_at: lastPlayed } }]
    }).fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=decks");
    const table = await screen.findByRole("table", { name: "Season decks" });

    const row = within(table).getByRole("button", { name: "Matches with Bridge Crew" }).closest("tr")!;
    expect(within(row).getByText(formatMatchMoment(lastPlayed, "date"))).toBeTruthy();
    expect(formatMatchMoment("2026-12-06T20:00:00Z", "date")).toBe("Dec 6");
  });

  it("puts an upcoming season first in the picker and shows only its panel until a past season is picked", async () => {
    vi.useFakeTimers({ now: TODAY, toFake: ["Date"] });
    const server = profileServer({ profile: profileBody({ current_season: upcoming }) });
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=season");
    const picker = screen.getByRole("combobox", { name: "Season" });
    expect(within(picker).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Season 5 · Foundations (FDN) · upcoming",
      "Season 3 · Duskmourn (DSK)",
      "Season 2 · Bloomburrow (BLB)",
      "Season 1 · Foundations (FDN)"
    ]);
    const panel = screen.getByRole("region", { name: "Upcoming season" });
    expect(within(panel).getByText("Start date").nextElementSibling?.textContent).toBe("Sat, Feb 27");
    expect(screen.queryByRole("region", { name: "Finished season" })).toBeNull();
    expect(screen.getByRole("region", { name: "Past seasons" })).toBeTruthy();
    expect(server.fetch.mock.calls.map(([input]) => String(input))).not.toContain("/api/v1/profile/me/seasons/season-5");

    await user.selectOptions(picker, "season-3");
    expect(await screen.findByRole("region", { name: "Finished season" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Upcoming season" })).toBeNull();
  });

  it("draws no Win rate by season without any season", async () => {
    globalThis.fetch = profileServer({
      profile: profileBody({ current_season: { state: "none", season_id: null, season_name: null }, season_history: [] })
    }).fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=season");

    expect(screen.getByText("No active season")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Win rate by season" })).toBeNull();
  });

  it("shows a phone the mockup's League, Recent form and Season tab (frame 6)", async () => {
    onPhone();
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile();
    const league = screen.getByRole("region", { name: "League" });
    expect([...league.querySelectorAll("dt")].map((label) => label.textContent)).toEqual(["Career", "Best finish"]);
    expect(within(league).getByText("Career").nextElementSibling?.textContent).toBe("15W - 12L");
    expect(within(league).getByText("Best finish").nextElementSibling?.textContent).toBe("2nd");
    expect(within(league).queryByText("Finished seasons, playoffs included")).toBeNull();
    const form = screen.getByRole("region", { name: "Recent form" });
    expect(within(form).getByText("W1 current")).toBeTruthy();
    expect(within(form).getByRole("list", { name: "Last 10 results, oldest to newest" })).toBeTruthy();
    expect(within(form).queryByRole("table")).toBeNull();
    expect(within(form).queryByText("best win")).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Season" }));
    const current = screen.getByRole("region", { name: "Current season" });
    expect(within(current).getByRole("link", { name: "Season page" }).getAttribute("href")).toBe("/seasons/season-4");
    expect(screen.queryByRole("link", { name: "Open season page" })).toBeNull();
    const strips = [...current.querySelectorAll("dl.psl-profile-strip")].map((strip) =>
      [...strip.querySelectorAll("dt")].map((label) => label.querySelector(".psl-text-long")?.textContent ?? label.textContent)
    );
    expect(strips).toEqual([
      ["Standing", "Record", "Win rate"],
      ["Game record", "Season streak"],
      ["This week", "Packs remaining"],
      ["Pool progress", "Deck size · player limit"]
    ]);
    // Screen readers hear the full words; the screen shows the mockup's short ones.
    expect([...current.querySelectorAll(".psl-text-short")].map((short) => short.textContent)).toEqual([
      "4th",
      "vs Wesley",
      "7 of 15",
      "84 of 677",
      "Deck size · limit",
      "40 · 9"
    ]);
    expect(within(current).queryByText("Current deck")).toBeNull();
  });

  it("asks before a tab switch drops a typed password, as for the other Settings, and clears it on leaving", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=settings");
    expect(screen.getByLabelText("Time zone")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save time zone" })).toBeTruthy();
    await user.type(screen.getByLabelText("Current password"), "old-secret");
    await user.click(screen.getByRole("tab", { name: "Dashboard" }));
    let dialog = await findLeaveDialog();
    expect(within(dialog).getByText("You have unsaved changes to your password change. Leave without saving?")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Stay" }));
    expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("old-secret");

    await user.click(screen.getByRole("tab", { name: "Dashboard" }));
    dialog = await findLeaveDialog();
    await user.click(within(dialog).getByRole("button", { name: "Leave without saving" }));
    expect(screen.getByRole("tab", { name: "Dashboard", selected: true })).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("");

    await user.selectOptions(screen.getByLabelText("Time zone"), "America/Chicago");
    await user.click(screen.getByRole("tab", { name: "Decks" }));
    dialog = await findLeaveDialog();
    expect(within(dialog).getByText("You have unsaved changes to your time zone. Leave without saving?")).toBeTruthy();
  });

  it("keeps an open profile edit across tabs, where it stays on screen, and asks before leaving the page", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile();
    await user.click(screen.getByRole("button", { name: "Edit profile" }));
    await user.clear(screen.getByLabelText("Username"));
    await user.type(screen.getByLabelText("Username"), "worf2");
    await user.click(screen.getByRole("tab", { name: "Season" }));

    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Season", selected: true })).toBeTruthy();
    expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("worf2");
    await act(async () => {
      await probeNavigate("/home");
    });
    const dialog = await findLeaveDialog();
    expect(within(dialog).getByText("You have unsaved changes to your profile summary. Leave without saving?")).toBeTruthy();
  });
});

// app.css against the mockup's sizes after the side-by-side check (#707, round 1). Bulma's rules count, as in a browser.
describe("Profile layout after the mockup check (app.css, #707, round 1)", () => {
  const css = (element: Element | null, property: string | string[], viewport = DESKTOP_VIEWPORT) =>
    browserCascadedValue(element!, property, [], viewport);
  const inherited = (element: Element | null, property: string, viewport = DESKTOP_VIEWPORT) =>
    inheritedValue(element!, property, viewport);

  it("draws frame 1: the grid, the summary row, labels in Inter, values at 600 and one strip divider", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    const tabs = await openedProfile();

    // The page keeps the frame's cap (D-225); the two columns split as the mockup's .main.
    expect(css(document.querySelector(".psl-profile-main"), "grid-template-columns")).toBe("minmax(0, 1.08fr) minmax(0, 1fr)");
    expect(css(within(tabs).getByRole("tab", { name: "Season" }), "font-size")).toBe("0.875rem");
    expect(css(screen.getByRole("button", { name: "Edit profile" }), "box-shadow")).toBe("none");
    const summary = screen.getByRole("region", { name: "Season 4 · Star Trek" });
    expect(css(within(summary).getByText("4th"), "font-weight")).toBe("600");
    const field = summary.querySelector(".psl-profile-strip-unit");
    expect([css(field, "font-size"), css(field, "font-weight"), css(field, "color")]).toEqual([
      "0.90625rem",
      "400",
      "var(--text-primary)"
    ]);
    const separator = summary.querySelector(".psl-profile-sep");
    expect(css(separator, "color")).toBe("var(--psl-text-disabled)");
    expect(css(separator, "opacity")).toBeUndefined();
    // A phone starts the facts' line without a separator.
    expect(css(separator, "display", PHONE_VIEWPORT)).toBe("none");

    const league = screen.getByRole("region", { name: "League" });
    expect(css(league.querySelector(".psl-season-panel-head"), "gap")).toBe("0.625rem");
    expect(css(league.querySelector(".psl-season-panel-note"), "line-height")).toBe("normal");
    const label = within(league).getByText("Career record");
    expect(inherited(label, "font-family")).toBe("var(--psl-font-ui)");
    expect(css(label.nextElementSibling, "font-weight")).toBe("600");
    expect(css(label.closest(".psl-season-info-item"), "border-radius")).toBe("0");
    expect(css(label, "line-height")).toBe("normal");
    expect(css(league.querySelector(".psl-profile-ring small"), "display", PHONE_VIEWPORT)).toBe("none");

    const form = screen.getByRole("region", { name: "Recent form" });
    const win = form.querySelector(".psl-profile-streak-chip.is-win");
    expect(css(win, "background")).toBe("rgba(80, 125, 88, 0.5)");
    expect(css(win, "color")).toBe("#dff0e2");
    expect(css(form.querySelector(".psl-profile-streak-chip.is-loss"), "background")).toBe("rgba(135, 59, 44, 0.6)");
    const recent = within(form).getByRole("table", { name: "Recent matches" });
    expect(css(recent.querySelector("td.psl-profile-muted"), "color")).toBe("var(--psl-text-muted)");
    const go = recent.querySelector("td.psl-profile-go-cell");
    expect(css(go, "text-align")).toBe("right");
    expect(css(go, "width")).toBeUndefined();

    const vault = screen.getByRole("region", { name: "Vault" });
    const cells = vault.querySelectorAll(".psl-profile-strip > div");
    expect(css(cells[1], ["border-left", "border-left-width"])).toBe("0");
    expect(inherited(cells[1].querySelector("dt"), "font-family")).toBe("var(--psl-font-ui)");
    expect(css(cells[1].querySelector("dd"), "line-height")).toBe("normal");
    expect(css(cells[1].querySelector("dd"), "white-space")).toBe("nowrap");
  });

  it("draws frame 2: the picker field, the chart, meters, the tables' cells and the open row", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=season");
    const field = screen.getByRole("combobox", { name: "Season" }).closest("label");
    expect(field?.className).toBe("psl-profile-field psl-profile-season-picker");
    expect(css(field, ["border", "border-color"])).toBe("1px solid var(--border-color)");
    expect(css(field, ["background", "background-color"])).toBe("var(--field-bg)");
    expect(css(field, "border-radius")).toBe("var(--radius-control)");
    expect(css(field, "padding")).toBe("0 0.625rem");
    expect(inherited(field, "font-family")).toBe("var(--psl-font-ui)");
    expect(css(field, "height")).toBe("2.5rem");
    expect(css(field, "min-width")).toBe("min(23.75rem, 100%)");
    expect(css(field?.querySelector("b") ?? null, "font-weight")).toBe("600");
    expect(within(field!).getByText("· current").className).toBe("psl-profile-muted");
    // The native select lies over the field, so it opens the season list.
    expect(css(field?.querySelector("select") ?? null, "opacity")).toBe("0");

    const current = screen.getByRole("region", { name: "Current season" });
    const deckValue = within(current).getByText("Current deck").nextElementSibling;
    expect(css(deckValue, "font-weight")).toBe("400");
    expect(css(current.querySelector(".psl-profile-chart-grid"), "border-top")).toBe("1px dashed rgba(201, 163, 95, 0.15)");
    expect(css(current.querySelector(".psl-meter > i"), "border-radius")).toBe("0");
    const week = within(current).getByRole("table", { name: "Season matches" });
    expect(css(week.querySelector("th.psl-profile-go-cell"), "text-align")).toBe("right");
    expect(css(week.querySelector("td.psl-profile-recent-match-deck"), "color")).toBe("var(--psl-text-muted)");
    // The tables fit a phone, with no header row and their hidden words kept inside them.
    expect(css(week, "min-width", PHONE_VIEWPORT)).toBe("0");
    expect(css(week.querySelector("th"), "font-size", PHONE_VIEWPORT)).toBe("0");
    expect(css(week.querySelector("th"), "padding", PHONE_VIEWPORT)).toBe("0");
    expect(css(week.closest(".table-container"), "position")).toBe("relative");
    // Strip cells as the mockup's phone strips.
    expect(css(current.querySelector(".psl-profile-strip > div"), "padding", PHONE_VIEWPORT)).toBe("0.75rem 1rem");
    expect(css(current.querySelector(".psl-profile-strip > div"), ["border-bottom", "border-bottom-width"], PHONE_VIEWPORT)).toBe("0");

    const past = screen.getByRole("region", { name: "Past seasons" });
    const button = within(past).getByRole("button", { name: "View Season 3" });
    expect(css(button.closest("td"), "text-align")).toBe("right");
    expect(css(button, "box-shadow")).toBe("none");
  });

  it("draws a finished season's open row, its decks and the no-season block as frame 2", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=season&season=season-3");
    const past = screen.getByRole("region", { name: "Past seasons" });
    const open = within(past).getByText("Showing").closest("tr");
    expect(css(open?.querySelector("td") ?? null, "background")).toBe("var(--psl-chip-done-bg)");
    expect(css(open?.querySelector("td") ?? null, "box-shadow")).toBe("inset 3px 0 0 var(--accent-gold-hover)");
    expect(css(within(past).getByText("Showing").closest("td"), "text-align")).toBe("right");
    cleanup();

    globalThis.fetch = profileServer({
      profile: profileBody({ current_season: { state: "none", season_id: null, season_name: null }, season_history: [] })
    }).fetch as unknown as typeof fetch;
    await openedProfile("/profile?tab=season");
    const block = screen.getByText("No active season").parentElement;
    expect(css(block, "font-family")).toBe("var(--psl-font-ui)");
    expect(css(block, "font-size")).toBe("1rem");
    expect(css(block, "color")).toBe("var(--text-primary)");
    expect(css(block, "text-align")).toBe("left");
    expect(css(block, "padding")).toBe("0.75rem 1rem");
  });

  it("draws frame 3: the filter fields, the deck table's sizes, the current row and the open row", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=decks");
    const table = await screen.findByRole("table", { name: "Season decks" });
    for (const name of ["Season", "Sort"]) {
      const field = screen.getByRole("combobox", { name }).closest("label");
      expect(field?.classList.contains("psl-profile-field"), name).toBe(true);
      expect(css(field, "height"), name).toBe("2.25rem");
    }
    expect(css(screen.getByRole("button", { name: "Sort direction: descending" }), "box-shadow")).toBe("none");
    expect(css(table, "font-size")).toBe("0.875rem");
    expect(css(table, "min-width")).toBe("0");
    const header = within(table).getByRole("columnheader", { name: "Matches" });
    expect(css(header, "padding")).toBe("0.5625rem 0.75rem");
    expect(css(header, "font-size")).toBe("0.78125rem");
    expect(css(header, "text-align")).toBe("right");
    const toggle = within(table).getByRole("button", { name: "Matches with Bridge Crew" });
    const row = toggle.closest("tr")!;
    const cell = row.querySelector("td");
    expect(css(cell, "padding")).toBe("0 0.75rem");
    expect(css(cell, "height")).toBe("2.875rem");
    expect(css(cell, "background")).toBe("var(--psl-row-own-bg)");
    expect(css(cell, "box-shadow")).toBe("inset 3px 0 0 var(--accent-gold)");
    expect(css(row.querySelector("td.psl-deck-library-table-number"), "text-align")).toBe("right");
    expect(toggle.className).toBe("psl-profile-deck-toggle");
    expect(css(toggle, "color")).toBe("var(--accent-gold-hover)");
    expect(css(toggle.closest("td"), "width")).toBe("3.6875rem");
    expect(css(toggle.closest("td"), "text-align")).toBe("right");
    const expanded = table.querySelector(".psl-profile-deck-expand > td");
    expect(css(expanded, "padding")).toBe("0.5rem 0.75rem 0.625rem 4.75rem");
    expect(css(expanded, "background")).toBe("transparent");
    const result = within(table).getByText("W 2-0");
    expect(result.className).toBe("");
    expect(css(result, "color")).toBe("var(--text-primary)");
    expect(css(result, "font-weight")).toBe("600");
  });

  it("draws frame 4: message rows, the read dot, the detail, and the Settings card", async () => {
    globalThis.fetch = profileServer({ notifications: [notice(1, "unread"), notice(2, "read")] }).fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    await user.click(screen.getByRole("button", { name: "All" }));
    const list = await screen.findByRole("list", { name: "Messages" });
    await waitFor(() => expect(within(list).getAllByRole("button")).toHaveLength(2));
    const [first, read] = within(list).getAllByRole("button");
    expect(css(first, "border-bottom")).toBe("1px solid var(--psl-row-line)");
    expect(css(read.querySelector(".psl-notification-dot.is-read"), "visibility")).toBe("hidden");
    await user.click(first);
    const message = await screen.findByRole("article", { name: "Message" });
    expect(css(within(message).getByRole("heading"), "font-family")).toBe("var(--psl-font-ui)");
    const open = within(message).getByRole("link", { name: "Open match" });
    expect(css(open, "box-shadow")).toBe("none");
    // A phone shows the message under its row without a second heading, and Open match across it.
    expect(css(open, "flex", PHONE_VIEWPORT)).toBe("1");
    expect(css(within(message).getByRole("heading"), "display", PHONE_VIEWPORT)).toBe("none");
    cleanup();

    globalThis.fetch = profileServer({ profile: profileBody({ timezone: "America/Chicago" }) }).fetch as unknown as typeof fetch;
    await openedProfile("/profile?tab=settings");
    const card = document.querySelector(".psl-profile-settings");
    expect(css(card, "max-width")).toBe("42.9375rem");
    expect(css(screen.getByRole("heading", { name: "Password" }), "font-weight")).toBe("700");
    expect(css(screen.getByLabelText("Time zone").closest(".select"), "width")).toBe("100%");
    expect(css(screen.getByLabelText("Price currency").closest(".select"), "width")).toBe("13.75rem");
    expect(css(screen.getByLabelText("Time zone").closest(".select"), "height")).toBe("auto");
    expect(css(screen.getByText("Saved: Central (America/Chicago)"), "color")).toBe("#8fc79a");
    expect(css(screen.getByRole("button", { name: "Change password" }), "box-shadow")).toBe("none");
  });

  it("draws frame 5: the edit band centered, 200px fields and the picture's overlay inside its border", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile();
    await user.click(screen.getByRole("button", { name: "Edit profile" }));

    expect(css(document.querySelector(".psl-profile-hero.is-editing"), "align-items")).toBe("center");
    const field = screen.getByLabelText("Username").closest(".psl-profile-edit-field");
    expect(css(field, "flex")).toBe("0 0 12.5rem");
    expect(css(document.querySelector(".psl-profile-edit-field .select"), "height")).toBe("auto");
    const overlay = document.querySelector(".psl-profile-avatar-overlay");
    expect(css(overlay, "inset")).toBe("2px");
    expect(css(overlay, "padding")).toBe("0");
  });
});

// Round 2 of the D-215 side-by-side check (#707, D-272, AID-917): the match's week in the messages, and what the
// recheck of round 1 found.
describe("Profile after the second mockup check (#707, round 2)", () => {
  const titles = (list: HTMLElement) =>
    within(list)
      .getAllByRole("button")
      .map((row) => row.querySelector(".psl-notification-item-title")?.textContent);

  it("names the match in each match message, as the viewer's own or as another's (D-272)", async () => {
    const named = (n: number, label: string, viewerInMatch: boolean, overrides: Record<string, unknown> = {}) => ({
      ...notice(n, "unread"),
      match_label: label,
      viewer_in_match: viewerInMatch,
      ...overrides
    });
    globalThis.fetch = profileServer({
      notifications: [
        named(1, "Week 1", true),
        // A commissioner's notice of a match they don't play.
        named(2, "Semifinal", false),
        named(3, "Week 3", true, { type: "match_cancelled", title: "Match cancelled" }),
        named(4, "Week 4", true, { actor_user_id: null, actor_name: null }),
        named(5, "Week 5", false, {
          type: "match_time_updated",
          title: "Agreed match time updated",
          metadata: { agreed_match_date: "2026-12-16" }
        }),
        named(6, "Final", true, { title: "Match result resolved" }),
        named(7, "Week 2", true, { type: "match_result_entered", title: "Match result withdrawn" }),
        // From before the list named matches, or a match since deleted: today's words.
        notice(8, "unread")
      ]
    }).fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=notifications");
    const list = await screen.findByRole("list", { name: "Messages" });

    expect(titles(list)).toEqual([
      "Data confirmed your Week 1 result",
      "Data confirmed the Semifinal result",
      "Data cancelled your Week 3 match",
      "Your Week 4 result was confirmed automatically",
      "Data set the Week 5 match time",
      "Data resolved your disputed Final result",
      "Data withdrew your Week 2 result",
      "Data confirmed a result"
    ]);
  });

  it("puts Cancel and Save at the hero's end, outside the fields' form, where Save still sends it", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile();
    await user.click(screen.getByRole("button", { name: "Edit profile" }));

    const hero = document.querySelector(".psl-profile-hero.is-editing")!;
    const form = hero.querySelector("form")!;
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(hero.lastElementChild?.className).toBe("psl-profile-editbar");
    expect(form.contains(save)).toBe(false);
    expect(save.form).toBe(form);
  });

  it("draws a phone's Game record and Season streak at the strip's small size (frame 6)", async () => {
    window.matchMedia = vi.fn(() => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    })) as unknown as typeof window.matchMedia;
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=season");
    const panel = await screen.findByRole("region", { name: "Current season" });

    for (const label of ["Game record", "Season streak"]) {
      expect(within(panel).getByText(label).nextElementSibling?.className).toBe("is-small");
    }
    expect(within(panel).getByText("Record").nextElementSibling?.className).toBe("");
  });

  it("gives each week of Season form its own slot, and ends Win rate by season's line where the mockup does", async () => {
    const xs = (element: Element | null | undefined) =>
      (element?.getAttribute("points") ?? "").split(" ").map((point) => Number(point.split(",")[0]));
    const trendPoint = (week: number, wins: number, losses: number) => ({
      round_label: `Round ${week}`,
      is_playoff: false,
      match_wins: wins,
      match_losses: losses,
      match_win_rate: `${Math.round((wins / (wins + losses)) * 100)}%`,
      game_wins: 2,
      game_losses: 0,
      is_forfeit: false
    });
    const twoWeeks = {
      ...CURRENT_SEASON,
      season_progress: { ...CURRENT_SEASON.season_progress, trend: [trendPoint(1, 1, 0), trendPoint(2, 1, 1)] }
    };
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=season");
    const current = await screen.findByRole("region", { name: "Current season" });
    // One played week of the three: the point sits in the Week 1 slot, not the middle.
    expect(current.querySelector(".psl-profile-trend-point")?.getAttribute("cx")).toBe("10");
    const seasons = screen.getByRole("region", { name: "Win rate by season" });
    expect(xs(seasons.querySelector("polyline.psl-profile-trend-line"))).toEqual([20, 150, 280]);
    cleanup();

    globalThis.fetch = profileServer({ profile: profileBody({ current_season: twoWeeks }) }).fetch as unknown as typeof fetch;
    await openedProfile("/profile?tab=season");
    const later = await screen.findByRole("region", { name: "Current season" });
    expect(xs(later.querySelector("polyline.psl-profile-trend-line"))).toEqual([10, 150]);
  });

  it("draws the Decks tab's arrow at the mockup's glyph size", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=decks");
    const table = await screen.findByRole("table", { name: "Season decks" });

    for (const toggle of table.querySelectorAll(".psl-profile-deck-toggle svg")) {
      expect(toggle.getAttribute("width")).toBe("11");
    }
  });
});

// app.css against the mockup after the recheck of round 1 (#707, round 2). Bulma's rules count, as in a browser.
describe("Profile layout after the second mockup check (app.css, #707, round 2)", () => {
  const css = (element: Element | null, property: string | string[], viewport = DESKTOP_VIEWPORT, states: string[] = []) =>
    browserCascadedValue(element!, property, states, viewport);
  const inherited = (element: Element | null, property: string, viewport = DESKTOP_VIEWPORT) =>
    inheritedValue(element!, property, viewport);

  it("sets the Dashboard's words at their font's own line height, as the mockup's page does", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    const tabs = await openedProfile();

    expect(inherited(within(tabs).getByRole("tab", { name: "Season" }), "line-height")).toBe("normal");
    expect(inherited(screen.getByRole("heading", { name: "worf" }), "line-height")).toBe("normal");
    const summary = screen.getByRole("region", { name: "Season 4 · Star Trek" });
    expect(inherited(within(summary).getByText("4th"), "line-height")).toBe("normal");
    const league = screen.getByRole("region", { name: "League" });
    expect(inherited(within(league).getByRole("heading", { name: "League" }), "line-height")).toBe("normal");
    const form = screen.getByRole("region", { name: "Recent form" });
    for (const word of ["current", "best win", "worst losing"]) {
      const label = within(form).getByText(word);
      expect(inherited(label, "line-height")).toBe("normal");
      expect(inherited(label.nextElementSibling, "line-height")).toBe("normal");
    }
    const vault = screen.getByRole("region", { name: "Vault" });
    // A link in the head adds no 24px line of its own: the head stays the mockup's 46px.
    expect(css(vault.querySelector(".psl-season-panel-action"), "display")).toBe("inline-flex");
    // A phone keeps the hero's 18px gap.
    expect(css(document.querySelector(".psl-profile-hero"), "gap", PHONE_VIEWPORT)).toBe("1.125rem");
  });

  it("sets the Season tab's heads, tables, Decks used and empty rows as the mockup's", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=season");
    const current = await screen.findByRole("region", { name: "Current season" });
    expect(inherited(within(current).getByRole("columnheader", { name: "Week" }), "line-height")).toBe("normal");

    await user.selectOptions(screen.getByRole("combobox", { name: "Season" }), "season-3");
    const finished = await screen.findByRole("region", { name: "Finished season" });
    const decksUsed = within(finished).getByText("Decks used").nextElementSibling;
    // The mockup's strip cell: a column with a 3px gap, so its decks sit 49px apart.
    expect([css(decksUsed, "display"), css(decksUsed, "flex-direction"), css(decksUsed, "gap")]).toEqual([
      "flex",
      "column",
      "0.1875rem"
    ]);
  });

  it("lays out an empty row, the upcoming season and the Decks tab as the mockup's", async () => {
    globalThis.fetch = profileServer({
      profile: profileBody({
        current_season: {
          state: "upcoming",
          season_id: "season-5",
          season_name: "Season 5",
          allowed_set: null,
          allowed_set_display: "Foundations (FDN)",
          start_date: "2027-02-27",
          deck_size: 40,
          participant_limit: 10
        },
        season_history: []
      })
    }).fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=season");
    const upcoming = await screen.findByRole("region", { name: "Upcoming season" });
    // The mockup's upcoming head draws no line; its strip draws it on top.
    expect(css(upcoming.querySelector(".psl-season-panel-head"), ["border-bottom", "border-bottom-width"])).toBe("0");
    expect(css(upcoming.querySelector(".psl-profile-strip"), "border-top")).toBe("1px solid var(--border-color)");
    const empty = document.querySelector("p.psl-profile-empty");
    expect([css(empty, "padding"), css(empty, "line-height")]).toEqual(["0.75rem 1rem", "1.375rem"]);
  });

  it("sets the Decks tab's header, deck lines, matches and arrow as the mockup's", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=decks");
    const table = await screen.findByRole("table", { name: "Season decks" });
    expect(inherited(within(table).getByRole("columnheader", { name: "Deck" }), "line-height")).toBe("normal");
    expect(inherited(table.querySelector(".psl-profile-deck-mini small"), "line-height")).toBe("normal");
    const toggle = table.querySelector(".psl-profile-deck-toggle");
    // The glyph 12px in from the table's edge, its 24px target kept.
    expect([css(toggle, "justify-content"), css(toggle, "min-width")]).toEqual(["flex-end", "1.5rem"]);
    // The current deck opens with its matches.
    expect(inherited(table.querySelector(".psl-deck-matches-row span"), "line-height")).toBe("normal");
  });

  it("sets the messages' lines and a phone's open message as the mockup's", async () => {
    globalThis.fetch = profileServer({ notifications: [notice(1, "unread")] }).fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    const list = await screen.findByRole("list", { name: "Messages" });
    const row = within(list).getAllByRole("button")[0];
    expect(inherited(row.querySelector(".psl-notification-item-title"), "line-height")).toBe("normal");
    expect(inherited(row.querySelector(".psl-notification-item-line"), "line-height")).toBe("normal");
    await user.click(row);
    expect(inherited(await screen.findByText(/^From Data/), "line-height")).toBe("normal");
    // Under its row on a phone, without a line of its own.
    expect(
      css(document.querySelector(".psl-profile-notification-detail"), ["border-bottom", "border-bottom-width"], PHONE_VIEWPORT)
    ).toBeUndefined();
  });

  it("sets Settings' help and the edit fields as the mockup's, the selects' arrows where it draws them", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=settings");
    const help = await screen.findByText(/^Use 8 to 128 characters/);
    expect([css(help, "margin-top"), inherited(help, "line-height")]).toEqual(["0", "normal"]);
    const saved = screen.getByText(/^Saved: /);
    expect([css(saved, "margin-top"), inherited(saved, "line-height")]).toEqual(["0", "normal"]);
    const timeZone = screen.getByRole("combobox", { name: "Time zone" });
    // The mockup's arrow 10px in, the words clear of it (its 7px arrow and 6px gap).
    expect(css(timeZone, "padding-right")).toBe("1.4375rem");
    expect(css(timeZone.closest(".select"), "right", DESKTOP_VIEWPORT, ["::after"])).toBe("0.625rem");

    await user.click(screen.getByRole("button", { name: "Edit profile" }));
    const title = screen.getByRole("combobox", { name: "Title" });
    expect(css(title, "padding-right")).toBe("1.4375rem");
    expect(css(title.closest(".select"), "right", DESKTOP_VIEWPORT, ["::after"])).toBe("0.625rem");
    expect(inherited(screen.getByText("Username"), "line-height")).toBe("normal");
  });
});

// Round 3 of the D-215 side-by-side check (#707): what the recheck of round 2 still found.
describe("Profile after the third mockup check (#707, round 3)", () => {
  const css = (element: Element | null, property: string | string[], viewport = DESKTOP_VIEWPORT) =>
    browserCascadedValue(element!, property, [], viewport);
  const inherited = (element: Element | null, property: string, viewport = DESKTOP_VIEWPORT) =>
    inheritedValue(element!, property, viewport);

  it("sets each Settings help and Saved line in the form's 10px gap, under 17px labels, as the mockup builds them", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile("/profile?tab=settings");
    const help = await screen.findByText(/^Use 8 to 128 characters/);

    for (const line of [help, screen.getByText(/^Saved: /), screen.getByText("Used for card and Vault values.")]) {
      const form = line.closest("form");
      expect(line.parentElement).toBe(form);
      expect(css(form, "gap")).toBe("0.625rem");
    }
    expect(inherited(screen.getByText("Current password"), "line-height")).toBe("normal");
  });

  it("sets the Insights heading at its font's own line height", async () => {
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    await openedProfile();
    const league = screen.getByRole("region", { name: "League" });

    expect(inherited(within(league).getByText("Insights"), "line-height")).toBe("normal");
  });

  it("keeps the tabs 44px with the unread count, its look unchanged (D-272)", async () => {
    vi.mocked(loadProfileUnreadBadge).mockResolvedValue("3");
    globalThis.fetch = profileServer().fetch as unknown as typeof fetch;

    const tabs = await openedProfile();
    const badge = await waitFor(() => {
      const found = tabs.querySelector(".psl-home-badge");
      expect(found).toBeTruthy();
      return found;
    });

    // The 20px count overhangs the 18px line instead of stretching the row.
    expect(css(badge, "margin-block")).toBe("-0.0625rem");
  });

  it("goes from From straight to the message on a phone, and keeps its heading on a desktop", async () => {
    window.matchMedia = vi.fn(() => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    })) as unknown as typeof window.matchMedia;
    globalThis.fetch = profileServer({ notifications: [notice(1, "unread")] }).fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    const [first] = await screen.findAllByRole("listitem");
    await user.click(within(first).getByRole("button"));

    const heading = within(first).getByRole("article", { name: "Message" }).querySelector("h3");
    expect(css(heading, "display", PHONE_VIEWPORT)).toBe("none");
    expect(css(heading, "display")).toBeUndefined();
  });
});

// PR #891's first review (AID-919): answers that land late, and deleted decks that share a name.
describe("Profile after the first review (#707, PR #891)", () => {
  const messages = () => within(screen.getByRole("list", { name: "Messages" })).getAllByRole("button");
  const showing = (name: RegExp) =>
    within(screen.getByRole("group", { name: "Messages shown" })).getByRole("button", { name });

  it("keeps the message picked while an earlier one's read was out, and its rules link stays put", async () => {
    const rules = {
      ...notice(1, "unread"),
      type: "season_rules_updated",
      title: "Rules updated",
      resource_type: "season",
      resource_id: "season-4"
    };
    const invite = {
      ...notice(2, "unread"),
      type: "season_invite",
      title: "Season invite: Season 5",
      resource_type: "season_invite",
      resource_id: "invite-2",
      invite_actionable: true,
      season_name: "Season 5"
    };
    const server = profileServer({ notifications: [rules, invite] });
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    await waitFor(() => expect(messages()).toHaveLength(2));
    server.holdReads = true;
    await user.click(messages()[0]);
    await user.click(screen.getByRole("button", { name: /You're invited to Season 5/ }));
    await act(async () => server.release());
    // Shown right before the rules link would go, so the read has fully answered.
    await screen.findByText("Notification marked as read.");

    const picked = screen.getByRole("button", { name: /You're invited to Season 5/ });
    expect(picked.getAttribute("aria-current")).toBe("true");
    expect(within(screen.getByRole("article", { name: "Message" })).getByRole("button", { name: "Accept invite" })).toBeTruthy();
    expect(currentPath).toBe("/profile?tab=notifications");
  });

  const RULES = {
    ...notice(1, "unread"),
    type: "season_rules_updated",
    title: "Rules updated",
    resource_type: "season",
    resource_id: "season-4"
  };

  it("keeps the tab the player went to while a rules message's read was out, and the read still counts", async () => {
    const server = profileServer({ notifications: [RULES] });
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    await waitFor(() => expect(messages()).toHaveLength(1));
    server.holdReads = true;
    await user.click(messages()[0]);
    await user.click(screen.getByRole("tab", { name: "Dashboard" }));
    await act(async () => server.release());
    await screen.findByText("Notification marked as read.");

    // The tab's count reloaded after the read: once on open, once after it.
    expect(loadProfileUnreadBadge).toHaveBeenCalledTimes(2);
    expect(currentPath).toBe("/profile?tab=dashboard");
    expect(screen.getByRole("tab", { name: "Dashboard", selected: true })).toBeTruthy();
  });

  it("stays on Notifications when the player left and came back while a rules message's read was out", async () => {
    const server = profileServer({ notifications: [RULES] });
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    await waitFor(() => expect(messages()).toHaveLength(1));
    server.holdReads = true;
    await user.click(messages()[0]);
    await user.click(screen.getByRole("tab", { name: "Dashboard" }));
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await waitFor(() => expect(messages()).toHaveLength(1));
    // Coming back is a new visit, so the read held from the last one no longer opens the rules.
    await act(async () => server.release());
    await screen.findByText("Notification marked as read.");

    expect(loadProfileUnreadBadge).toHaveBeenCalledTimes(2);
    expect(currentPath).toBe("/profile?tab=notifications");
  });

  it("keeps the page the player went to while a rules message's read was out", async () => {
    const server = profileServer({ notifications: [RULES] });
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    await waitFor(() => expect(messages()).toHaveLength(1));
    server.holdReads = true;
    await user.click(messages()[0]);
    await act(async () => probeNavigate("/nowhere"));
    await screen.findByRole("heading", { name: "Page not found" });
    // The read answers on a page that is gone; act waits past the answer's promise chain.
    await act(async () => server.release());

    expect(currentPath).toBe("/nowhere");
  });

  it("drops a read message from Unread when the view changes while its read is out", async () => {
    const server = profileServer({ notifications: [notice(1, "unread"), notice(2, "unread")] });
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=notifications");
    await waitFor(() => expect(messages()).toHaveLength(2));
    await user.click(showing(/^All/));
    await waitFor(() => expect(showing(/^All/).getAttribute("aria-pressed")).toBe("true"));
    server.holdReads = true;
    await user.click(messages()[0]);
    await user.click(showing(/^Unread/));
    await waitFor(() => expect(messages()).toHaveLength(2));
    await act(async () => server.release());
    await screen.findByText("Notification marked as read.");
    server.holdReads = false;

    // Once the other message is picked, the read one is no longer drawn: Unread shows only the picked one.
    await user.click(messages()[1]);
    await waitFor(() => expect(messages()).toHaveLength(1));
    expect(messages()[0].getAttribute("aria-current")).toBe("true");
  });

  it("lists a message read while the All page was out as read, and picking it sends no second read", async () => {
    const server = profileServer({ notifications: [notice(1, "unread"), notice(2, "unread")] });
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();
    const reads = () =>
      server.fetch.mock.calls.filter(([input, init]) => init?.method === "POST" && String(input).endsWith("/read")).length;

    await openedProfile("/profile?tab=notifications");
    await waitFor(() => expect(messages()).toHaveLength(2));
    server.holdReads = true;
    await user.click(messages()[0]);
    server.holdLists = true;
    await user.click(showing(/^All/));
    // The read answers first, then the All page the server worked out before the read reached it.
    await act(async () => server.release());
    await screen.findByText("Notification marked as read.");
    await act(async () => server.release());
    // The rows show again once the All page is in.
    await waitFor(() => expect(messages()).toHaveLength(2));

    const [read] = messages();
    expect(read.querySelector(".psl-notification-dot.is-read")).toBeTruthy();
    expect(within(read).queryByText("Unread")).toBeNull();
    await user.click(read);
    expect(reads()).toBe(1);
  });

  it("keeps the count a read refreshed when an older count answers last", async () => {
    let answerFirstCount: (count: string) => void = () => undefined;
    let firstCount: Promise<string> = Promise.resolve("");
    vi.mocked(loadProfileUnreadBadge)
      .mockImplementationOnce(() => (firstCount = new Promise<string>((resolve) => (answerFirstCount = resolve))))
      .mockResolvedValue("");
    globalThis.fetch = profileServer({ notifications: [notice(1, "unread")] }).fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    const tabs = await openedProfile("/profile?tab=notifications");
    await waitFor(() => expect(tabs.querySelector(".psl-home-badge")?.textContent).toContain("1"));
    await user.click(messages()[0]);
    await waitFor(() => expect(loadProfileUnreadBadge).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(tabs.querySelector(".psl-home-badge")).toBeNull());

    // The page's own handler was attached first, so it has run once this await is past.
    await act(async () => {
      answerFirstCount("1");
      await firstCount;
    });
    expect(tabs.querySelector(".psl-home-badge")).toBeNull();
  });

  it("keeps the newer of two counts after reads when the older one answers last", async () => {
    const answers: Array<{ promise: Promise<string>; resolve: (count: string) => void }> = [];
    vi.mocked(loadProfileUnreadBadge)
      .mockResolvedValueOnce("3")
      .mockImplementation(() => {
        let resolve: (count: string) => void = () => undefined;
        const promise = new Promise<string>((done) => (resolve = done));
        answers.push({ promise, resolve });
        return promise;
      });
    globalThis.fetch = profileServer({ notifications: [notice(1, "unread"), notice(2, "unread"), notice(3, "unread")] })
      .fetch as unknown as typeof fetch;
    const user = userEvent.setup();
    const badge = () => screen.getByRole("tab", { name: /^Notifications/ }).textContent;

    await openedProfile("/profile?tab=notifications");
    await waitFor(() => expect(badge()).toBe("Notifications 33 unread notifications"));
    await user.click(messages()[0]);
    await waitFor(() => expect(answers).toHaveLength(1));
    await user.click(messages()[1]);
    await waitFor(() => expect(answers).toHaveLength(2));

    // The second read's count answers first, then the first read's.
    await act(async () => {
      answers[1].resolve("1");
      await answers[1].promise;
    });
    expect(badge()).toBe("Notifications 11 unread notification");
    await act(async () => {
      answers[0].resolve("2");
      await answers[0].promise;
    });
    expect(badge()).toBe("Notifications 11 unread notification");
  });

  it("starts no count after logout when the first page answers (D-222)", async () => {
    const server = profileServer({ notifications: [notice(1, "unread")] });
    server.holdLists = true;
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();
    const listRequests = () =>
      server.fetch.mock.calls.filter(([input]) => String(input).startsWith("/api/v1/seasons/notifications")).length;

    await openedProfile("/profile?tab=notifications");
    await waitFor(() => expect(listRequests()).toBe(1));
    vi.mocked(loadProfileUnreadBadge).mockClear();
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await confirmStep(user, "Sign out");
    await screen.findByRole("button", { name: "Log in" });

    // Nothing on screen follows the dropped page; act waits past the answer's promise chain.
    await act(async () => server.release());
    expect(loadProfileUnreadBadge).not.toHaveBeenCalled();
    expect(listRequests()).toBe(1);
  });

  // Two decks deleted after play, both called Burn: the server keeps their records apart (dashboard.py).
  const BURNS = [
    deckRecord(null, 3, "Burn", 2, 0, "2026-10-24T20:00:00Z", [
      deckMatch("match-31", 1, "Crusher", true, [2, 0], "2026-10-24T20:00:00Z")
    ]),
    deckRecord(null, 3, "Burn", 0, 1, "2026-09-12T20:00:00Z", [
      deckMatch("match-32", 2, "Data", false, [1, 2], "2026-09-12T20:00:00Z")
    ])
  ];

  it("opens each of two deleted decks with one name on its own, after a sort too", async () => {
    globalThis.fetch = profileServer({ decks: BURNS }).fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    await openedProfile("/profile?tab=decks");
    const table = await screen.findByRole("table", { name: "Season decks" });
    const toggles = () => within(table).getAllByRole("button", { name: "Matches with Burn" });
    await user.click(toggles()[0]);
    expect(toggles().map((toggle) => toggle.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
    expect(within(table).getByRole("link", { name: "Match details: Week 1 vs Crusher" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Sort direction: descending" }));
    expect(toggles().map((toggle) => toggle.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
    await user.click(toggles()[0]);
    expect(toggles().map((toggle) => toggle.getAttribute("aria-expanded"))).toEqual(["true", "true"]);
    expect(within(table).getByRole("link", { name: "Match details: Week 2 vs Data" })).toBeTruthy();
  });

  it("lists two deleted decks with one name as two decks used in their season", async () => {
    const server = profileServer();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "/api/v1/profile/me/seasons/season-3"
        ? jsonResponse({ season: { ...seasonDetail(3).season, decks_used: BURNS } })
        : server.fetch(input, init)
    ) as unknown as typeof fetch;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => consoleError.mockRestore());

    await openedProfile("/profile?tab=season&season=season-3");
    const used = (await screen.findByText("Decks used")).nextElementSibling;

    await waitFor(() => expect(used?.querySelectorAll(".psl-profile-deck-mini")).toHaveLength(2));
    expect(consoleError.mock.calls.some((call) => call.join(" ").includes("same key"))).toBe(false);
  });
});
