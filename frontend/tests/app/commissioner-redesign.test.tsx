import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { browserCascadedValue, DESKTOP_VIEWPORT, PHONE_VIEWPORT, shownText } from "../cssCascade";
import { MemoryDataRouter } from "../dataRouter";
import { AppRoutes } from "../../src/routes/AppRoutes";

// The Commissioner portal as its mockup draws it (#722), frame by frame. What each control does is tested in
// commissioner-portal-routes.test.tsx.

type Json = Record<string, unknown>;
type Answers = Record<string, () => Response | Promise<Response>>;

const originalFetch = globalThis.fetch;
const originalMatchMedia = window.matchMedia;

const DASHBOARD = "/api/v1/seasons/commissioner/dashboard";
const DRAFTS = "/api/v1/seasons/drafts";
const UPCOMING = "/api/v1/seasons/commissioner/upcoming";
const SCHEDULE = "/api/v1/seasons/season-4/schedule";
const STANDINGS = "/api/v1/seasons/season-4/standings";
const PLAYOFFS = "/api/v1/seasons/season-4/playoffs";

const SETS = {
  dft: { code: "dft", id: "set-dft", name: "Aetherdrift" },
  fdn: { code: "fdn", id: "set-fdn", name: "Foundations" },
  j25: { code: "j25", id: "set-j25", name: "Foundations Jumpstart" }
};
const NAMES = ["Riker", "Data", "Troi", "LaForge", "Worf", "Yar", "Crusher", "Wesley", "Guinan"];
const player = (name: string) => ({ display_name: name, id: name.toLowerCase(), username: name.toLowerCase() });

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" }, status });
}

const notFound = (code = "not_found") => json({ error: { code, message: "Not found." } }, 404);
const serverError = () => json({ error: { code: "internal_error", message: "Internal error." } }, 500);

function season(overrides: Json = {}): Json {
  return {
    active_participant_count: 9,
    additional_selected_sets: [],
    auto_archive_due_at: null,
    business_timezone: "America/New_York",
    can_archive: false,
    // Cancel season would go through: no results and no Weekly Adds yet (#910).
    can_cancel: true,
    can_publish: true,
    current_user_role: "commissioner",
    deck_minimum_size: 40,
    id: "season-4",
    include_commissioner_as_member: true,
    initial_pack_count: 6,
    lifecycle_phase: "regular_season",
    max_copies_per_card: null,
    name: "Season 4 · Star Trek",
    participant_limit: 9,
    pending_invite_count: 0,
    playoff_end_date: "2027-02-26",
    playoff_slots: 4,
    playoff_start_date: "2027-01-30",
    publish_blockers: [],
    season_end_date: "2027-01-29",
    season_pack_count: 15,
    season_start_date: "2026-11-29",
    secondary_season_pack_count: 0,
    secondary_selected_set: null,
    secondary_selected_set_id: null,
    selected_set: { code: "trk", id: "set-trk", name: "Star Trek" },
    selected_set_id: "set-trk",
    status: "active",
    user_has_pending_invite: false,
    user_is_participant: true,
    week_start_day: "saturday",
    ...overrides
  };
}

function match(round: number, players: [string, string] | [string], overrides: Json = {}): Json {
  const start = new Date(Date.UTC(2026, 10, 28 + (round - 1) * 7)).toISOString().slice(0, 10);
  return {
    agreed_match_date: null,
    agreed_match_time_at: null,
    agreed_match_time_set_by_user_id: null,
    bye_player: players.length === 1 ? player(players[0]) : null,
    id: `match-${round}-${players[0].toLowerCase()}`,
    is_bye: players.length === 1,
    is_main_table: false,
    player_one: players.length === 2 ? player(players[0]) : null,
    player_two: players.length === 2 ? player(players[1]) : null,
    result_summary: null,
    round_label: `Round ${round}`,
    round_number: round,
    round_start_date: start,
    status: "scheduled",
    ...overrides
  };
}

const result = (winner: string, one: number, two: number) => ({
  result_summary: {
    display_text: "",
    player_one_game_wins: one,
    player_two_game_wins: two,
    status: "confirmed",
    winner_user_id: winner.toLowerCase()
  },
  status: "completed"
});
const disputed = {
  result_summary: {
    display_text: "",
    player_one_game_wins: null,
    player_two_game_wins: null,
    status: "dispute",
    winner_user_id: null
  }
};

// Week 2 as the mockup draws it, with nine weeks from Sat, Nov 28; every other week is empty.
const WEEK_TWO = [
  match(2, ["Riker", "Data"], { agreed_match_date: "2026-12-05", is_main_table: true, ...result("Riker", 2, 1) }),
  match(2, ["Troi", "LaForge"], { agreed_match_date: "2026-12-06", ...result("LaForge", 0, 2) }),
  match(2, ["Worf", "Yar"], { agreed_match_date: "2026-12-08", ...disputed }),
  match(2, ["Crusher", "Wesley"]),
  match(2, ["Guinan"])
];

function schedule(matches: Json[] = WEEK_TWO): Response {
  return json({
    schedule: {
      id: "schedule-1",
      matches,
      participants: NAMES.map(player),
      published_at: "2026-11-20T12:00:00Z",
      rounds: Array.from({ length: 9 }, (_, index) => ({
        id: `round-${index + 1}`,
        label: `Round ${index + 1}`,
        round_number: index + 1,
        round_start_date: new Date(Date.UTC(2026, 10, 28 + index * 7)).toISOString().slice(0, 10)
      })),
      season_id: "season-4",
      status: "published",
      validation: { blockers: [], expected_pairings: 5, expected_rounds: 9, is_valid: true },
      version: 1,
      warnings: []
    }
  });
}

function standings(): Response {
  return json({
    standings: NAMES.map((name, index) => ({
      game_wins: index === 0 ? 4 : index === 1 ? 3 : 0,
      match_record: index === 0 ? "2-0" : "1-1",
      member: player(name),
      power_ranking: "-",
      rank: index + 1,
      total_points: 9 - index
    }))
  });
}

function dashboard(overrides: Json = {}, poolless: string[] = ["Wesley"]): Response {
  return json({
    current_week_label: "Round 2",
    focus: "current",
    members: NAMES.map((name, index) => ({
      match_record: "1-1",
      position: index + 1,
      total_card_pool_count: poolless.includes(name) ? 0 : 84,
      user: player(name)
    })),
    season: season(),
    seasons_needing_action: [],
    ...overrides
  });
}

function disputeResult(): Response {
  const submission = (userId: string, kind: string) => ({
    has_deck: false,
    id: `${kind}-1`,
    kind,
    note: null,
    player_one_game_wins: null,
    player_two_game_wins: null,
    season_deck_id: null,
    season_deck_name: null,
    submitted_at: "2026-12-08T18:00:00Z",
    submitted_deck: null,
    updated_at: "2026-12-08T18:00:00Z",
    user_id: userId,
    winner_user_id: null
  });
  return json({
    locked_reason: null,
    player_one: null,
    player_two: null,
    result: {
      attempt_number: 1,
      auto_confirm_at: null,
      id: "result-1",
      match_id: "match-2-worf",
      player_one_game_wins: null,
      player_two_game_wins: null,
      resolution_source: null,
      resolved_at: null,
      resolved_by_user_id: null,
      status: "disputed",
      submissions: [submission("worf", "entry"), submission("yar", "dispute")],
      winner_user_id: null
    }
  });
}

const bracket = (status: string) =>
  json({
    playoff_bracket: {
      champion_user_id: null,
      finalized_at: null,
      finalized_by_user_id: null,
      generated_at: "2026-11-20T12:00:00Z",
      generated_by_user_id: "riker",
      id: "bracket-4",
      matches: [],
      published_at: "2026-11-21T12:00:00Z",
      published_by_user_id: "riker",
      reopened_at: null,
      reopened_by_user_id: null,
      schedule: {
        id: "playoff-schedule-4",
        kind: "playoff",
        published_at: "2026-11-21T12:00:00Z",
        season_id: "season-4",
        status: "published",
        version: 1
      },
      season_id: "season-4",
      seeds: [],
      size: 8,
      status
    }
  });

const listOf = (items: Json[]) => json({ items, pagination: { has_more: false, limit: 100, offset: 0 } });

function PathRecorder({ onPathChange }: { onPathChange: (path: string) => void }) {
  const { pathname, search } = useLocation();
  useEffect(() => {
    onPathChange(`${pathname}${search}`);
  }, [onPathChange, pathname, search]);
  return null;
}

// Riker, signed in with these grants.
const signedIn = (permissions: string[], roles = ["member"]) => () =>
  json({
    user: {
      disabled: false,
      display_name: "Riker",
      email: "riker@example.test",
      email_verified: true,
      id: "riker",
      permissions,
      roles,
      username: "riker"
    }
  });

// An answer that waits until the test gives it, for every request made meanwhile.
function lateAnswer() {
  const waiting: ((response: Response) => void)[] = [];
  return {
    answer: (response: () => Response) => waiting.splice(0).forEach((resolve) => resolve(response())),
    isAsked: () => waiting.length > 0,
    request: () => new Promise<Response>((resolve) => waiting.push(resolve))
  };
}

// Wednesday, December 9, 2026 in Week 2. Each path's answer is read at every request, so a test can change it.
function renderPortal(path = "/commissioner", answers: Answers = {}, now = "2026-12-09T17:00:00Z") {
  vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
  const routes: Answers = {
    "/api/v1/auth/me": signedIn(["season_settings.write", "season_lifecycle.write", "schedule.write", "playoffs.write"]),
    "/api/v1/cards/sets/search": () => listOf(Object.values(SETS).map((set) => ({ ...set, set_type: "expansion" }))),
    "/api/v1/seasons/defaults/create": () => json({ season_start_date: "2026-12-12", week_start_day: "saturday" }),
    [DASHBOARD]: () => dashboard(),
    [DRAFTS]: () => listOf([season({ id: "draft-1", status: "draft" }), season({ id: "draft-2", status: "draft" })]),
    [PLAYOFFS]: () => notFound("playoff_not_found"),
    [SCHEDULE]: () => schedule(),
    [STANDINGS]: () => standings(),
    [UPCOMING]: () => listOf([season({ id: "season-5" }), season({ id: "season-6" })]),
    "/api/v1/seasons/season-4": () => json({ season: season() }),
    "/api/v1/seasons/season-4/matches/match-2-worf/result": () => disputeResult(),
    ...answers
  };
  const requests: string[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const { pathname, search } = new URL(String(input), "http://localhost");
    requests.push(pathname);
    return (routes[`${pathname}${search}`] ?? routes[pathname])?.() ?? notFound();
  }) as unknown as typeof fetch;
  let currentPath = path;
  render(
    <MemoryDataRouter initialEntries={[path]}>
      <PathRecorder onPathChange={(next) => (currentPath = next)} />
      <AppRoutes />
    </MemoryDataRouter>
  );
  return {
    answers: routes,
    countOf: (requested: string) => requests.filter((request) => request === requested).length,
    path: () => currentPath,
    user: userEvent.setup()
  };
}

function usePhone() {
  window.matchMedia = ((query: string) => ({
    addEventListener: () => undefined,
    matches: query.includes("max-width"),
    media: query,
    removeEventListener: () => undefined
  })) as unknown as typeof window.matchMedia;
}

const style = (element: Element, property: string | string[]) => browserCascadedValue(element, property);
// A small laptop or a tablet on its side, where the rail stays beside the page.
const smallStyle = (element: Element, property: string | string[]) =>
  browserCascadedValue(element, property, [], { ...DESKTOP_VIEWPORT, width: 1024 });
const phoneStyle = (element: Element, property: string | string[]) =>
  browserCascadedValue(element, property, [], PHONE_VIEWPORT);
// What a field names as its help or its error.
const reasonOf = (field: Element) => document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent;
const sidebar = () => screen.findByRole("navigation", { name: "Commissioner portal sections" });
const band = () => screen.findByRole("region", { name: "Season 4 · Star Trek" });

afterEach(() => {
  delete document.documentElement.dataset.pslTheme;
  globalThis.fetch = originalFetch;
  window.matchMedia = originalMatchMedia;
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// The mockup's .field.locked, on every settings field that is off.
const LOCKED = ["var(--psl-field-locked-bg)", "var(--border-color)", "var(--psl-text-muted)", "1"];
const lockedLook = (field: Element) => [
  style(field, ["background", "background-color"]),
  style(field, ["border", "border-color"]),
  style(field, "color"),
  style(field, "opacity")
];

// The mockup's .dlg.danger, a stronger red than a danger button's edge.
const RED_EDGE = "color-mix(in srgb, var(--psl-dot-bad) 75%, transparent)";

// Cancel season needs Season lifecycle write, as the season's commissioner, or the Admin role (AID-883).
const CANCEL_VIEWERS: [string, () => Response, string | null, boolean][] = [
  ["the commissioner with Season lifecycle write", signedIn(["season_settings.write", "season_lifecycle.write"]), "commissioner", true],
  ["the commissioner without it", signedIn(["season_overview.read", "season_settings.write"]), "commissioner", false],
  ["an Admin", signedIn([], ["admin"]), null, true]
];

describe("Commissioner portal redesign (#722): the rail", () => {
  it("counts the saved drafts and the upcoming seasons, and draws its items as the mockup's .rail", async () => {
    renderPortal();

    const rail = await sidebar();
    const drafts = await within(rail).findByRole("button", { name: "Create a Season 2 drafts" });
    const upcoming = await within(rail).findByRole("button", { name: "Upcoming Seasons 2" });
    expect(style(within(drafts).getByText("2 drafts"), "margin-left")).toBe("auto");
    expect(style(within(upcoming).getByText("2"), "font-size")).toBe("0.71875rem");
    expect(style(rail, "border-radius")).toBe("var(--radius-panel)");
    expect(style(drafts, "font-size")).toBe("0.90625rem");
    expect(style(drafts, "font-weight")).toBe("400");
    // The page, its workspace and the rail's items are the portals' shared pieces, with Admin's (AID-899).
    expect(drafts.classList.contains("psl-rail-item")).toBe(true);
    expect(rail.closest(".psl-commissioner-page")?.classList.contains("psl-portal-page")).toBe(true);
    expect(rail.parentElement?.className).toBe("psl-portal-workspace");
    expect(style(rail.parentElement!, "grid-template-columns")).toBe("220px minmax(0, 1fr)");
    const active = within(rail).getByRole("button", { name: "Dashboard" });
    expect(style(active, "box-shadow")).toBe("inset 3px 0 0 var(--psl-gold)");
    expect(style(active, "color")).toBe("var(--accent-gold-hover)");
    const sub = await within(rail).findByRole("button", { name: "Manage season" });
    expect(style(sub, ["padding", "padding-left"])).toBe("2.125rem");
    expect(style(sub, "font-size")).toBe("0.84375rem");
  });

  it("says one draft, and shows no number for none or for a list that can't be loaded", async () => {
    const { countOf } = renderPortal("/commissioner", {
      [DRAFTS]: () => listOf([season({ id: "draft-1", status: "draft" })]),
      [UPCOMING]: serverError
    });

    const rail = await sidebar();
    expect(await within(rail).findByRole("button", { name: "Create a Season 1 draft" })).toBeTruthy();
    await waitFor(() => expect(countOf(UPCOMING)).toBe(1));
    expect(within(rail).getByRole("button", { name: "Upcoming Seasons" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("becomes a row of short chips on phones", async () => {
    renderPortal();

    const rail = await sidebar();
    await within(rail).findByRole("button", { name: "Manage season" });
    await within(rail).findByRole("button", { name: "Create a Season 2 drafts" });
    expect(phoneStyle(rail, "overflow-x")).toBe("auto");
    expect(phoneStyle(rail, "position")).toBe("static");
    const shown = within(rail)
      .getAllByRole("button")
      .filter((item) => phoneStyle(item, "display") !== "none")
      .map((item) => shownText(item, PHONE_VIEWPORT));
    expect(shown).toEqual(["Dashboard", "Manage", "Rules", "Create", "Upcoming"]);
    const chip = within(rail).getByRole("button", { name: "Dashboard" });
    expect(phoneStyle(chip, "border-radius")).toBe("999px");
    // The old rail's phone rules come later in the file, so one that is left wins.
    expect(phoneStyle(chip, "min-height")).toBe("0");
    expect(phoneStyle(within(rail).getByRole("button", { name: "Manage season" }), ["padding", "padding-left"])).toBe(
      "0.375rem 0.625rem"
    );
    expect(phoneStyle(rail.closest(".psl-portal-workspace")!, "grid-template-columns")).toBe("minmax(0, 1fr)");
    expect(phoneStyle(chip, "font-size")).toBe("0.78125rem");
    for (const heading of within(rail).getAllByText(/^(Season 4 · Star Trek|Seasons)$/)) {
      expect(phoneStyle(heading, "display")).toBe("none");
    }
  });
});

describe("Commissioner portal redesign (#722): the Dashboard", () => {
  it("draws the season in one band with its three actions, and no Cancel season (#678)", async () => {
    renderPortal();

    const region = await band();
    expect(within(region).getByRole("heading", { level: 2, name: "Season 4 · Star Trek" })).toBeTruthy();
    expect(await within(region).findByText("Regular season · Week 2 of 9")).toBeTruthy();
    expect(within(region).getByText("Active").className).toBe("psl-season-stage");
    expect(within(region).getByText("TRK")).toBeTruthy();
    expect(within(region).getByText("Sun, Nov 29 – Fri, Jan 29")).toBeTruthy();
    expect(within(region).getByText("Sat, Jan 30 – Fri, Feb 26")).toBeTruthy();
    for (const name of ["Open season", "Edit rules", "Manage season"]) {
      expect(within(region).getByRole("button", { name }).className).toContain("is-small");
    }
    expect(screen.queryByRole("button", { name: "Cancel season" })).toBeNull();
  });

  it("says at a glance what needs the commissioner", async () => {
    const { path, user } = renderPortal();

    const overdue = await screen.findByRole("article", { name: "Overdue matches" });
    expect(await within(overdue).findByText("0")).toBeTruthy();
    expect(within(overdue).getByText("Every match from a closed week has a result. Weeks still to come don't count.")).toBeTruthy();
    expect(overdue.className).toContain("is-ok");

    const disputes = screen.getByRole("article", { name: "Disputes" });
    expect(within(disputes).getByText("1")).toBeTruthy();
    expect(await within(disputes).findByText("Week 2: Yar disputed the result Worf entered")).toBeTruthy();
    expect(disputes.className).toContain("is-hot");

    const pools = screen.getByRole("article", { name: "Card pools" });
    expect(within(pools).getByText("8 of 9")).toBeTruthy();
    expect(within(pools).getByText("Wesley hasn't submitted a card pool")).toBeTruthy();
    expect(pools.className).toContain("is-wait");
    await user.click(within(pools).getByRole("button", { name: "See standings" }));
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Current season standings" }));

    const playoffs = screen.getByRole("article", { name: "Playoffs" });
    expect(within(playoffs).getByText("Week 9")).toBeTruthy();
    expect(
      within(playoffs).getByText("Prep opens Sat, Jan 23. 9 players: play-in 8 vs 9, then an 8-player bracket.")
    ).toBeTruthy();

    const row = overdue.parentElement!;
    expect(style(row, "grid-template-columns")).toBe("repeat(4, minmax(0, 1fr))");
    expect(phoneStyle(row, "grid-template-columns")).toBe("repeat(2, minmax(0, 1fr))");
    expect(shownText(disputes, PHONE_VIEWPORT)).toBe("Disputes1Open ›");
    const link = within(disputes).getByRole("button", { name: "Open match Worf vs Yar" });
    expect(style(link, "color")).toBe("var(--psl-text-muted)");
    // The mockup sets no line height, so its text and the panels around it are lower than Bulma's 1.5.
    expect(style(row.closest(".psl-commissioner-page")!, "line-height")).toBe("normal");

    await user.click(within(disputes).getByRole("button", { name: "Open match Worf vs Yar" }));
    await waitFor(() => expect(path()).toBe("/seasons/season-4/matches/match-2-worf?from=commissioner"));
  });

  it("keeps a disputed match on its card when who disputed it can't be loaded (AID-870)", async () => {
    const { countOf } = renderPortal("/commissioner", {
      "/api/v1/seasons/season-4/matches/match-2-worf/result": serverError
    });

    const disputes = await screen.findByRole("article", { name: "Disputes" });
    expect(await within(disputes).findByText("Week 2: Worf vs Yar is disputed")).toBeTruthy();
    await waitFor(() => expect(countOf("/api/v1/seasons/season-4/matches/match-2-worf/result")).toBe(1));
    expect(within(disputes).getByRole("button", { name: "Open match Worf vs Yar" })).toBeTruthy();
  });

  it("names the first overdue match and how many more, and gives no number while the schedule is unknown", async () => {
    const { answers, user } = renderPortal("/commissioner", {
      [SCHEDULE]: serverError
    });
    const overdue = await screen.findByRole("article", { name: "Overdue matches" });
    const schedulePanel = screen.getByRole("region", { name: "Current season schedule" });
    const retry = await within(schedulePanel).findByRole("button", { name: "Try again" });
    expect(within(overdue).queryByText("0")).toBeNull();
    expect(within(screen.getByRole("article", { name: "Disputes" })).queryByText("0")).toBeNull();

    answers[SCHEDULE] = () => schedule([match(1, ["Riker", "Data"]), match(1, ["Troi", "Yar"]), ...WEEK_TWO]);
    await user.click(retry);
    expect(await within(overdue).findByText("2")).toBeTruthy();
    expect(within(overdue).getByText("Week 1: Riker vs Data and 1 more")).toBeTruthy();
    expect(overdue.className).toContain("is-hot");
    expect(within(overdue).getByRole("button", { name: "Open match Riker vs Data" })).toBeTruthy();
  });

  it("lists the current week's matches with a main table switch, the winner, the score and the week's checks", async () => {
    renderPortal();

    const panel = await screen.findByRole("region", { name: "Current season schedule" });
    const table = await within(panel).findByRole("table");
    expect(within(panel).getByText("Published · 9 weeks")).toBeTruthy();
    expect(panel.querySelector(".psl-season-week-picker-field")!.textContent).toBe("Week 2 of 9 · Dec 5 – Dec 11");
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Main table",
      "Match",
      "Date",
      "Closeout",
      "Actions"
    ]);
    const rows = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => Array.from(row.children, (cell) => cell.textContent));
    expect(rows).toEqual([
      ["", "Riker vs Data", "Sat, Dec 5", "Final · 2–1", "Open match ›"],
      ["", "Troi vs LaForge", "Sun, Dec 6", "Final · 2–0", "Open match ›"],
      ["", "Worf vs Yar", "Tue, Dec 8", "Disputed", "Open match ›"],
      ["", "Crusher vs Wesley", "Not set", "Needs closeout", "Open match ›"],
      ["—", "Guinan has a bye", "—", "Bye", ""]
    ]);
    // The winner's name is bold.
    expect(Array.from(table.querySelectorAll("tbody b"), (name) => name.textContent)).toEqual(["Riker", "LaForge"]);
    const mainTable = within(table).getByRole("switch", { name: "Main table Riker vs Data" }) as HTMLInputElement;
    expect(mainTable.checked).toBe(true);
    expect((within(table).getByRole("switch", { name: "Main table Worf vs Yar" }) as HTMLInputElement).checked).toBe(false);
    expect(style(mainTable, "width")).toBe("2rem");
    expect(within(panel).getByText("Missing this week: none · No one double-booked")).toBeTruthy();
    expect(within(panel).getByText("Edit match shows on weeks that haven't started")).toBeTruthy();
  });

  it("draws the week's matches as cards on phones, with the main table on its tile", async () => {
    usePhone();
    const { user } = renderPortal();

    const panel = await screen.findByRole("region", { name: "Current season schedule" });
    const list = await within(panel).findByRole("list");
    expect(within(panel).queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem").map((row) => shownText(row, PHONE_VIEWPORT))).toEqual([
      "MAINRiker vs DataSat, Dec 5Final · 2–1Open ›",
      "2Troi vs LaForgeSun, Dec 6Final · 2–0Open ›",
      "3Worf vs YarTue, Dec 8DisputedOpen ›",
      "4Crusher vs WesleyNot setNeeds closeoutOpen ›",
      "—Guinan has a bye"
    ]);
    // The mockup draws the cards' chips at 12.5px and the tables' at 12px.
    const chip = within(list).getByText("Final · 2–1");
    expect(phoneStyle(chip, "font-size")).toBe("0.78125rem");
    expect(style(chip, "font-size")).toBe("0.75rem");
    await user.click(within(list).getByRole("switch", { name: "Main table Worf vs Yar" }));
    expect(await screen.findByRole("dialog", { name: "Set main table" })).toBeTruthy();
  });

  it("draws the standings with games won and lost and one card pool column", async () => {
    const { path, user } = renderPortal();

    const panel = await screen.findByRole("region", { name: "Current season standings" });
    const table = await within(panel).findByRole("table");
    expect(within(panel).getByText("After Week 2")).toBeTruthy();
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "#",
      "Player",
      "Record",
      "Points",
      "Games",
      "Card pool"
    ]);
    const cells = (name: string) =>
      Array.from(within(table).getByRole("rowheader", { name }).closest("tr")!.children, (cell) => cell.textContent);
    await waitFor(() => expect(cells("Riker")).toEqual(["1", "Riker", "2–0", "9", "4–1", "84 ✓"]));
    expect(cells("Data")).toEqual(["2", "Data", "1–1", "8", "3–2", "84 ✓"]);
    expect(cells("Wesley").at(-1)).toBe("Needs card pool");
    const flagged = within(table).getByRole("rowheader", { name: "Wesley" }).closest("tr")!;
    expect(flagged.className).toBe("is-flagged");
    expect(flagged.title).toBe("Card pool compliance needs follow-up");
    expect(style(flagged.cells[2], "height")).toBe("2.375rem");

    await user.click(within(panel).getByRole("link", { name: "Season page" }));
    await waitFor(() => expect(path()).toBe("/seasons/season-4"));
  });

  it("keeps playoff prep to one line before the last week, with the seeds a click away", async () => {
    const { user } = renderPortal();

    const prep = await screen.findByRole("region", { name: "Playoff closeout and prep" });
    expect(await within(prep).findByText("Opens in Week 9 (Sat, Jan 23). Nothing to do yet.")).toBeTruthy();
    const toggle = within(prep).getByRole("button", { name: "Preview seeds" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(toggle);
    const seeds = within(prep).getByRole("table", { name: "Seed preview" });
    const plays = within(seeds)
      .getAllByRole("row")
      .slice(1)
      .map((row) => `${row.children[0].textContent} ${row.children[4].textContent}`);
    expect(plays).toEqual([
      "1 Seed 8 or 9",
      "2 Seed 7",
      "3 Seed 6",
      "4 Seed 5",
      "5 Seed 4",
      "6 Seed 3",
      "7 Seed 2",
      "8 Play-in vs seed 9",
      "9 Play-in vs seed 8"
    ]);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("puts the schedule and playoff prep beside the standings and the Message center, one column on phones", async () => {
    renderPortal();

    const main = (await screen.findByRole("region", { name: "Current season schedule" })).parentElement!.parentElement!;
    const order = Array.from(main.children, (column) =>
      Array.from(column.children, (panel) => panel.getAttribute("aria-label") ?? panel.querySelector("h3")?.textContent)
    );
    expect(order).toEqual([
      ["Current season schedule", "Playoff closeout and prep"],
      ["Current season standings", "Message center"]
    ]);
    expect(style(main, "grid-template-columns")).toBe("minmax(0, 1.3fr) minmax(0, 1fr)");
    expect(phoneStyle(main, "grid-template-columns")).toBe("minmax(0, 1fr)");
  });

  it("keeps two buttons and a menu with Edit rules in the band on phones", async () => {
    usePhone();
    const { path, user } = renderPortal();

    const region = await band();
    expect(await within(region).findByText("Week 2 of 9 · Active")).toBeTruthy();
    expect(region.querySelector("details")!.open).toBe(false);
    expect(within(region).getByRole("button", { name: "Open season" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Manage season" }).textContent).toBe("Manage");
    await user.click(within(region).getByLabelText("More season actions"));
    await user.click(within(region).getByRole("button", { name: "Edit rules" }));
    await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-4/rules"));
  });
});

describe("Commissioner portal redesign (#722): other Dashboard states", () => {
  it("offers Create, Upcoming and the seasons that need you when no season is current", async () => {
    renderPortal("/commissioner", {
      [DASHBOARD]: () =>
        dashboard({
          focus: "none",
          members: [],
          season: null,
          seasons_needing_action: [
            { action: "archive", id: "season-3", name: "Season 3 · Kamigawa" },
            { action: "finish_catch_up", id: "season-2", name: "Season 2 · Ixalan" }
          ]
        })
    });

    const page = await screen.findByRole("region", { name: "Commissioner Dashboard" });
    expect(await within(page).findByRole("heading", { level: 2, name: "Dashboard" })).toBeTruthy();
    expect(within(page).getByText("No active season")).toBeTruthy();
    expect(await within(page).findByRole("button", { name: "Upcoming Seasons · 2" })).toBeTruthy();
    expect(within(page).getByRole("button", { name: "Create a Season" })).toBeTruthy();
    const others = within(page).getByRole("region", { name: "Other seasons that need you" });
    expect(within(others).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "Season 3 · KamigawaReady to archiveManage season ›Archive",
      "Season 2 · IxalanIn catch-upManage season ›Finish catch-up"
    ]);
    expect(within(others).getByRole("button", { name: "Archive Season 3 · Kamigawa" }).className).toBe("button is-small");
  });

  it("draws a finished season as a smaller band without the current season's panels", async () => {
    renderPortal("/commissioner", {
      [DASHBOARD]: () =>
        dashboard({
          focus: "latest_completed",
          season: season({ lifecycle_phase: "completed", playoff_end_date: "2026-12-04", status: "completed" })
        }),
      [PLAYOFFS]: () => bracket("published")
    });

    const region = await band();
    expect(within(region).getByText("Completed · Playoffs ended Fri, Dec 4")).toBeTruthy();
    await within(region).findByRole("button", { name: "Open playoff page" });
    expect(within(region).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Open season",
      "Open playoff page",
      "Manage season"
    ]);
    expect(style(within(region).getByRole("img", { name: / season symbol$/ }), "width")).toBe("44px");
    expect(screen.queryByRole("article", { name: "Overdue matches" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Current season schedule" })).toBeNull();
  });

  it("names the matches that block the bracket once the last week starts, and why Generate is off", async () => {
    const bracketCheck = lateAnswer();
    const { path, user } = renderPortal(
      "/commissioner",
      {
        [PLAYOFFS]: bracketCheck.request,
        [SCHEDULE]: () =>
          schedule([
            match(1, ["Riker", "Data"], result("Riker", 2, 1)),
            match(8, ["Data", "Wesley"]),
            match(8, ["Troi", "Yar"], disputed)
          ])
      },
      "2027-01-25T17:00:00Z"
    );

    const prep = await screen.findByRole("region", { name: "Playoff closeout and prep" });
    expect(await within(prep).findByText("Week 9 · Jan 23 – Jan 29")).toBeTruthy();
    const readiness = within(prep).getByText("2 matches need a result");
    expect(style(readiness, "color")).toBe("var(--psl-warning-text)");
    expect(within(prep).getByText("1 final / 3 total")).toBeTruthy();
    expect(within(prep).getByText("8 of 9 submitted")).toBeTruthy();
    const checks = within(within(prep).getByRole("list", { name: "Checklist" })).getAllByRole("listitem");
    expect(checks.map((check) => check.textContent)).toEqual([
      "✓Published regular-season schedule loaded.",
      "!Week 8: Data vs Wesley has no result.Open match ›",
      "!Week 8: Troi vs Yar is disputed.Open match ›",
      "iCard pools are for information. They don't block the bracket."
    ]);
    const generate = within(prep).getByRole("button", { name: "Generate playoff bracket" }) as HTMLButtonElement;
    expect(generate.disabled).toBe(true);
    await waitFor(() => expect(bracketCheck.isAsked()).toBe(true));
    bracketCheck.answer(() => notFound("playoff_not_found"));
    // "Checking bracket…" is the reason until the bracket's answer comes (AID-905).
    await waitFor(() =>
      expect([generate.disabled, reasonOf(generate)]).toEqual([true, "Generate needs a result for the 2 matches above."])
    );
    expect(await within(prep).findByRole("table", { name: "Seed preview" })).toBeTruthy();

    await user.click(within(prep).getByRole("button", { name: "Open match Data vs Wesley" }));
    await waitFor(() => expect(path()).toBe("/seasons/season-4/matches/match-8-data?from=commissioner"));
  });

  it("says which part couldn't be loaded in the mockup's words, each with Try again", async () => {
    renderPortal("/commissioner", { [SCHEDULE]: serverError, [STANDINGS]: serverError });

    await waitFor(() =>
      expect(new Set(screen.getAllByRole("alert").map((alert) => alert.textContent))).toEqual(
        new Set(["The schedule couldn't be loaded.Try again", "The standings couldn't be loaded.Try again"])
      )
    );
  });

  it("says when the dashboard couldn't be loaded, with Try again", async () => {
    renderPortal("/commissioner", { [DASHBOARD]: serverError });

    expect((await screen.findByRole("alert")).textContent).toBe("The Commissioner dashboard couldn't be loaded.Try again");
  });

  it("says there are no players yet instead of counting 0 of 0 card pools", async () => {
    renderPortal("/commissioner", { [DASHBOARD]: () => dashboard({ members: [] }) });

    const pools = await screen.findByRole("article", { name: "Card pools" });
    expect(within(pools).getByText("No players yet")).toBeTruthy();
    expect(within(pools).queryByText("0 of 0")).toBeNull();
    expect(pools.className).toBe("psl-commissioner-need");
  });
});

describe("Commissioner portal redesign (#722): confirmations", () => {
  const CATCH_UP = "/api/v1/seasons/season-4/catch-up";
  const catchUpDashboard = () => dashboard({ season: season({ in_catch_up: true }) });
  const looks = (dialog: HTMLElement) =>
    within(dialog)
      .getAllByRole("button")
      .map((button) => `${button.textContent}: ${button.className.replace("button", "").trim()}`);

  it("draws a routine confirmation as the mockup's .dlg, its way out a quiet button", async () => {
    const { user } = renderPortal();
    await user.click(await screen.findByRole("switch", { name: "Main table Worf vs Yar" }));

    const dialog = screen.getByRole("dialog", { name: "Set main table" });
    expect(looks(dialog)).toEqual(["Cancel: is-ghost", "Set main table: is-primary"]);
    expect(style(dialog, "width")).toBe("min(400px, 100%)");
    expect(style(dialog, "border-radius")).toBe("var(--radius-panel)");
    expect(style(dialog, "padding")).toBe("1rem 1.125rem");
    expect(style(dialog, ["border", "border-color"])).toBe("var(--border-color-strong)");
    expect(style(within(dialog).getByRole("heading"), "font-size")).toBe("1rem");
    expect(style(within(dialog).getByText(/main table match/), "color")).toBe("var(--psl-text-muted)");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists what catch-up is missing before it can be finished", async () => {
    const { user } = renderPortal("/commissioner", {
      [CATCH_UP]: () =>
        json({
          missing_results: [{ match_id: "m1", player_one_name: "Data", player_two_name: "Wesley", round_number: 1 }],
          missing_weekly_adds: [{ display_name: "Yar", user_id: "yar", week_numbers: [0] }]
        }),
      [DASHBOARD]: catchUpDashboard
    });
    await user.click(await screen.findByRole("button", { name: "Finish catch-up" }));

    const dialog = screen.getByRole("dialog", { name: "Finish catch-up" });
    expect(await within(dialog).findByText("Week 1: Data vs Wesley")).toBeTruthy();
    expect(within(dialog).getByText("Yar: Pre-Week 1")).toBeTruthy();
    expect(looks(dialog)).toEqual(["Keep catch-up: is-ghost", "Finish catch-up: is-danger"]);
    expect(style(dialog, ["border", "border-color"])).toBe(RED_EDGE);
    // The lists' names stand out from the sentence above them.
    expect(style(within(dialog).getByText("Past matches with no result:"), "color")).toBe("var(--psl-text)");
  });

  it("keeps Finish catch-up off when its check can't be loaded, with Try again beside the reason", async () => {
    const { answers, user } = renderPortal("/commissioner", { [CATCH_UP]: serverError, [DASHBOARD]: catchUpDashboard });
    await user.click(await screen.findByRole("button", { name: "Finish catch-up" }));

    const dialog = screen.getByRole("dialog", { name: "Finish catch-up" });
    const problem = await within(dialog).findByRole("alert");
    expect(problem.className).toBe("psl-match-inline is-error");
    expect(problem.textContent).toBe("What catch-up is missing couldn't be loaded.Try again");
    expect((within(dialog).getByRole("button", { name: "Finish catch-up" }) as HTMLButtonElement).disabled).toBe(true);
    expect(style(dialog, ["border", "border-color"])).toBe("var(--border-color-strong)");

    answers[CATCH_UP] = () => json({ missing_results: [], missing_weekly_adds: [] });
    await user.click(within(problem).getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect((within(dialog).getByRole("button", { name: "Finish catch-up" }) as HTMLButtonElement).disabled).toBe(false)
    );
  });
});

describe("Commissioner portal redesign (#722): Create a Season", () => {
  const CREATE = "/commissioner/create-season";
  const draft = () =>
    season({
      active_participant_count: 1,
      additional_selected_set_ids: ["set-j25", "set-dft"],
      additional_selected_sets: [SETS.j25, SETS.dft],
      id: "draft-5",
      name: "Season 5 · Foundations",
      participant_limit: 8,
      playoff_end_date: null,
      playoff_start_date: null,
      rules_text: "# Matches\n- Best of three games",
      season_end_date: null,
      season_start_date: "2027-03-06",
      secondary_season_pack_count: 2,
      selected_set: SETS.fdn,
      selected_set_id: "set-fdn",
      status: "draft"
    });

  async function openDraft() {
    const portal = renderPortal(CREATE, { [DRAFTS]: () => listOf([draft()]) });
    await waitFor(() => expect((screen.getByLabelText("Saved drafts") as HTMLSelectElement).disabled).toBe(false));
    await portal.user.selectOptions(screen.getByLabelText("Saved drafts"), "draft-5");
    await portal.user.click(screen.getByRole("button", { name: "Load" }));
    await portal.user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Load draft" }));
    await screen.findByRole("heading", { level: 2, name: "Season 5 · Foundations" });
    return portal;
  }

  it("draws a band with the draft's name and its three actions", async () => {
    await openDraft();

    const region = screen.getByRole("region", { name: "Season 5 · Foundations" });
    const kicker = within(region).getByText("Season draft");
    expect(kicker.className).toBe("psl-season-kicker");
    expect(style(kicker, "font-size")).toBe("0.84375rem");
    expect(within(region).getByText("Saved draft")).toBeTruthy();
    expect(within(region).getAllByRole("button").map((button) => [button.textContent, button.className])).toEqual([
      ["Clear draft", "button is-ghost"],
      ["Save draft", "button"],
      ["Save and publish", "button is-primary"]
    ]);
    expect(style(within(region).getByRole("heading"), "font-size")).toBe("1.25rem");
  });

  it("numbers its sections, with each field where the mockup draws it", async () => {
    await openDraft();

    const headings = ["01 · Season", "02 · Sets", "03 · Calendar", "04 · Decks and packs", "05 · Playoffs", "06 · Rules"];
    const sections = screen.getAllByRole("group", { name: /^0\d · / });
    expect(sections.map((section) => section.getAttribute("aria-label"))).toEqual(headings);
    const fieldNames = (section: Element) =>
      [...section.querySelectorAll(".psl-commissioner-field-label")].map((label) => label.textContent);
    expect(sections.slice(0, 5).map(fieldNames)).toEqual([
      ["Season name *", "Participant limit"],
      ["Primary deck set *", "Additional sets"],
      ["Season start date *", "Regular season end date *", "Week starts on *", "Timezone"],
      ["Deck minimum size", "Max copies per card", "Initial pack count", "Season packs", "Additional set packs"],
      ["Playoff start date *", "Playoff end date *", "Playoff format"]
    ]);
    const grid = (section: Element) => section.querySelector(".psl-commissioner-fields")!;
    expect(style(grid(sections[0]), "grid-template-columns")).toBe("repeat(3, minmax(0, 1fr))");
    expect(style(grid(sections[2]), "grid-template-columns")).toBe("repeat(4, minmax(0, 1fr))");
    expect(phoneStyle(grid(sections[2]), "grid-template-columns")).toBe("minmax(0, 1fr)");
    expect(within(sections[0]).getByText("4 to 12")).toBeTruthy();
    expect(within(sections[0]).getByLabelText("Include me, the commissioner, as a member")).toBeTruthy();
    expect(within(sections[1]).getByText("Pick one")).toBeTruthy();
    expect(within(sections[1]).getByText("Pick any")).toBeTruthy();
    expect(within(sections[2]).getByText("The season starts on this day")).toBeTruthy();
    expect(within(sections[3]).getByText("From the additional sets")).toBeTruthy();
    expect(within(sections[4]).getByText("Fills in the day after the regular season ends")).toBeTruthy();
    expect(within(sections[4]).getByText("On or after the playoff start")).toBeTruthy();
    // The mockup's .secth: a gold display-font cap.
    const heading = within(sections[0]).getByRole("heading", { level: 3 });
    expect(style(heading, "font-size")).toBe("var(--psl-section-cap-size)");
    expect(style(heading, "color")).toBe("var(--psl-gold)");
  });

  it("offers the league's timezone in a dropdown (#694)", async () => {
    renderPortal(CREATE);

    const timezone = (await screen.findByLabelText("Timezone")) as HTMLSelectElement;
    expect([...timezone.options].map((option) => option.text)).toEqual(["America/New_York"]);
    expect(timezone.value).toBe("America/New_York");
  });

  it("shows each additional set as a chip that removes it", async () => {
    const { user } = await openDraft();

    const sets = screen.getByRole("group", { name: "02 · Sets" });
    expect(within(sets).getByText("Foundations Jumpstart (J25)")).toBeTruthy();
    expect(within(sets).getByRole("button", { name: "Additional sets" }).textContent).toBe("Add sets");
    await user.click(within(sets).getByRole("button", { name: "Remove Foundations Jumpstart (J25)" }));
    expect(within(sets).queryByText("Foundations Jumpstart (J25)")).toBeNull();
    const packs = screen.getByLabelText("Additional set packs") as HTMLSelectElement;
    expect(packs.disabled).toBe(false);
    await user.click(within(sets).getByRole("button", { name: "Remove Aetherdrift (DFT)" }));
    expect(packs.disabled).toBe(true);
    expect(packs.value).toBe("0");
    expect(lockedLook(packs)).toEqual(LOCKED);
  });

  it("opens one set list at a time", async () => {
    const { user } = renderPortal(CREATE);

    await user.click(await screen.findByRole("button", { name: "Primary deck set" }));
    expect(await screen.findByLabelText("Filter primary deck set sets")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Additional sets" }));
    expect(await screen.findByLabelText("Filter additional sets sets")).toBeTruthy();
    expect(screen.queryByLabelText("Filter primary deck set sets")).toBeNull();
  });

  it("marks what an open draft still needs on its fields, and nothing on a new one", async () => {
    await openDraft();

    const end = screen.getByLabelText("Regular season end date");
    expect(document.getElementById(end.getAttribute("aria-describedby")!)?.textContent).toBe("Needed to publish");
    expect(style(end, ["border", "border-color"])).toBe("var(--danger-border)");
    // A blank date still saves as a draft, so it isn't an invalid one.
    expect(end.hasAttribute("aria-invalid")).toBe(false);
    expect(style(screen.getByLabelText("Playoff start date"), ["border", "border-color"])).toBe("var(--danger-border)");
    expect(style(screen.getByLabelText("Season start date"), ["border", "border-color"])).not.toBe("var(--danger-border)");
  });

  it("marks no field of a new draft", async () => {
    renderPortal(CREATE);

    const end = await screen.findByLabelText("Regular season end date");
    expect(screen.queryByText("Needed to publish")).toBeNull();
    expect(style(end, ["border", "border-color"])).not.toBe("var(--danger-border)");
  });

  it("sets the rules beside their preview, with Copy rules from in the heading", async () => {
    await openDraft();

    const rules = screen.getByRole("group", { name: "06 · Rules" });
    const copy = within(rules).getByRole("button", { name: "Copy rules from" });
    expect(copy.closest(".psl-commissioner-subhead")).toBeTruthy();
    const preview = within(rules).getByRole("region", { name: "Rules preview" });
    expect(within(preview).getByRole("heading", { name: "Matches" })).toBeTruthy();
    expect(style(within(preview).getByText("Preview"), "color")).toBe("var(--psl-gold)");
    expect(style(preview.parentElement!, "grid-template-columns")).toBe("repeat(2, minmax(0, 1fr))");
    expect(phoneStyle(preview.parentElement!, "grid-template-columns")).toBe("minmax(0, 1fr)");
  });

  it("lists the drafts, what is missing and the draft's status at the side", async () => {
    await openDraft();

    const drafts = screen.getByLabelText("Saved drafts").closest<HTMLElement>(".psl-season-panel")!;
    expect(within(drafts).getByText("1")).toBeTruthy();
    expect(within(drafts).getByText("Load and Delete stay off until you pick a draft.")).toBeTruthy();
    expect(within(drafts).getByRole("button", { name: "Delete" }).className).toBe("button is-danger is-outlined");
    const missing = screen.getByRole("region", { name: "Before you can publish" });
    expect(within(missing).getByText("3 left")).toBeTruthy();
    const rows = within(missing).getAllByRole("listitem");
    expect(rows.map((row) => [row.className, row.lastElementChild?.tagName === "BUTTON"])).toEqual([
      ["is-done", false],
      ["is-done", false],
      ["is-done", false],
      ["is-done", false],
      ["is-needed", true],
      ["is-needed", true],
      ["is-needed", true],
      ["is-info", false]
    ]);
    expect(
      within(missing).getByText("Playoffs start after the regular season ends, and end on or after they start.")
    ).toBeTruthy();
    const status = screen.getByRole("region", { name: "Draft status" });
    expect(within(status).getByText("Editing a saved draft. Save draft keeps it open.")).toBeTruthy();
    const layout = drafts.parentElement!.parentElement!;
    expect(style(layout, "grid-template-columns")).toBe("minmax(0, 1fr) 300px");
    // Beside the rail there is no room for the fields and the side panels: a date would be cut off.
    expect(smallStyle(layout, "grid-template-columns")).toBe("minmax(0, 1fr)");
    expect(phoneStyle(layout, "grid-template-columns")).toBe("minmax(0, 1fr)");
  });
});

describe("Commissioner portal redesign (#722): Season rules", () => {
  const RULES = "/commissioner/seasons/season-4/rules";
  const VERSIONS = "/api/v1/seasons/season-4/rules/versions";
  const rulesSeason = (overrides: Json = {}) =>
    season({
      rules_text: "# Deck building\n- 40 cards minimum",
      rules_updated_at: "2026-12-03T02:14:00Z",
      rules_updated_by: player("Riker"),
      rules_updated_by_name: "Riker",
      ...overrides
    });
  const answers = (overrides: Json = {}): Answers => ({
    "/api/v1/seasons/season-4": () => json({ season: rulesSeason(overrides) }),
    [VERSIONS]: () =>
      json({
        items: [
          { created_at: "2026-12-03T02:14:00Z", created_by_name: "Riker", id: "version-2" },
          { created_at: "2026-11-29T00:02:00Z", created_by_name: "Picard", id: "version-1" }
        ]
      }),
    [`${VERSIONS}/version-1`]: () => json({ rules_text: "# Old rules" })
  });

  it("sets the text, its preview and the versions side by side under one head", async () => {
    renderPortal(RULES, answers());

    const heading = await screen.findByRole("heading", { level: 2, name: "Season 4 · Star Trek rules" });
    const panel = heading.closest(".psl-season-panel")!;
    const head = heading.closest(".psl-season-panel-head")! as HTMLElement;
    expect(within(head).getByText("Last updated Dec 2, 2026 by Riker")).toBeTruthy();
    expect(within(head).getAllByRole("button").map((button) => [button.textContent, button.className])).toEqual([
      ["Copy rules from", "button is-small"],
      ["Save rules", "button is-primary"]
    ]);
    const text = within(panel as HTMLElement).getByRole("textbox", { name: "Rules text" });
    const preview = screen.getByRole("region", { name: "Rules preview" });
    const history = await screen.findByRole("region", { name: "Version history" });
    const grid = preview.parentElement!;
    expect([...grid.children]).toEqual([text.parentElement, preview, history]);
    expect(style(grid, "grid-template-columns")).toBe("minmax(0, 1fr) minmax(0, 1fr) 260px");
    expect(phoneStyle(grid, "grid-template-columns")).toBe("minmax(0, 1fr)");
    expect(style(text, "font-size")).toBe("0.78125rem");
    expect(style(screen.getByText("Rules text"), "color")).toBe("var(--psl-gold)");
    expect(style(within(preview).getByText("Preview"), "color")).toBe("var(--psl-gold)");
    expect(await within(history).findByText("2")).toBeTruthy();
    const rows = within(history).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Dec 2, 2026, 9:14 PM ESTby RikerView",
      "Nov 28, 2026, 7:02 PM ESTby PicardView"
    ]);
    expect(within(rows[0]).getByText("by Riker").tagName).toBe("SMALL");
  });

  it("reads as one panel without the versions for someone who can't edit them", async () => {
    renderPortal(RULES, answers({ current_user_role: "member" }));

    expect(await screen.findByText("Only this season's commissioners or an admin can edit its rules.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Deck building" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save rules" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Version history" })).toBeNull();
  });

  it("closes a version's pop-up on Escape", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const { user } = renderPortal(RULES, answers());

    const history = await screen.findByRole("region", { name: "Version history" });
    await user.click((await within(history).findAllByRole("button", { name: "View" }))[1]);
    const dialog = await screen.findByRole("dialog", { name: "Version from Nov 28, 2026, 7:02 PM EST" });
    expect(within(dialog).getByRole("heading", { name: "Old rules" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

const participant = (name: string, overrides: Json = {}): Json => ({
  available_actions: [],
  id: `participant-${name}`,
  joined_at: "2026-11-01T12:00:00Z",
  joined_via: "invite_acceptance",
  removed_at: null,
  role: "member",
  status: "active",
  user: { ...player(name), avatar_url: null },
  ...overrides
});
const roster = (items: Json[] = [participant("Riker", { role: "commissioner" }), participant("Data")], invites: Json[] = []) =>
  json({
    capabilities: { can_invite_users: true, can_remove_participants: true },
    items,
    pagination: { has_more: false, limit: 50, offset: 0 },
    pending_invites: invites
  });

describe("Commissioner portal redesign (#722): Manage season", () => {
  const MANAGE = "/commissioner/seasons/season-4/manage";
  const PARTICIPANTS = "/api/v1/seasons/season-4/participants";
  const CANCEL = "/api/v1/seasons/season-4/cancel";
  const jumpstart = {
    additional_selected_set_ids: ["set-j25"],
    additional_selected_sets: [SETS.j25],
    initial_pack_count_locked: true,
    min_season_pack_count: 10
  };
  const open = (seasonOverrides: Json = {}, answers: Answers = {}) =>
    renderPortal(MANAGE, {
      "/api/v1/seasons/season-4": () => json({ season: season(seasonOverrides) }),
      [CANCEL]: () => new Response(null, { status: 204 }),
      [PARTICIPANTS]: () => roster(),
      ...answers
    });
  const panel = (name: string) => screen.findByRole("region", { name });

  it("heads the page with the season, where it stands and Open season", async () => {
    const { path, user } = open();

    const region = await band();
    const kicker = within(region).getByText("Manage season");
    expect(kicker.className).toBe("psl-season-kicker");
    expect(style(kicker, "font-size")).toBe("0.84375rem");
    expect(within(region).getByRole("heading", { level: 2 }).textContent).toBe("Season 4 · Star Trek");
    expect(within(region).getByText("Active · Regular season").className).toBe("psl-season-stage");
    expect(style(within(region).getByRole("heading"), "font-size")).toBe("1.25rem");
    await user.click(within(region).getByRole("button", { name: "Open season" }));
    await waitFor(() => expect(path()).toBe("/seasons/season-4"));
  });

  it("has Create's settings fields, with set names and what is locked (#694)", async () => {
    open(jumpstart);

    const form = (await panel("Settings")) as HTMLElement;
    const sections = [...form.querySelectorAll(".psl-commissioner-settings-section")];
    expect(sections.map((section) => section.getAttribute("aria-label"))).toEqual([
      "Sets",
      "Calendar",
      "Members, decks and packs",
      "Playoffs"
    ]);
    expect(
      sections.map((section) =>
        [...section.querySelectorAll(".psl-commissioner-field-label")].map((label) => label.textContent)
      )
    ).toEqual([
      ["Primary deck set", "Additional sets"],
      // A published season's dates can't be removed, so they are marked required (#911).
      ["Season start date *", "Regular season end date *", "Week starts on", "Timezone"],
      [
        "Participant limit",
        "Include me as a member",
        "Deck minimum size",
        "Max copies per card",
        "Initial pack count",
        "Season packs",
        "Additional set packs"
      ],
      ["Playoff start date *", "Playoff end date *", "Playoff format"]
    ]);
    const grids = sections.map((section) => section.querySelector(".psl-commissioner-fields")!);
    expect(grids.map((grid) => style(grid, "grid-template-columns"))).toEqual([
      "repeat(3, minmax(0, 1fr))",
      "repeat(3, minmax(0, 1fr))",
      "repeat(4, minmax(0, 1fr))",
      "repeat(3, minmax(0, 1fr))"
    ]);
    expect((within(form).getByLabelText("Additional set packs") as HTMLSelectElement).disabled).toBe(false);
    const initial = within(form).getByLabelText("Initial pack count") as HTMLSelectElement;
    expect(initial.disabled).toBe(true);
    expect(reasonOf(initial)).toBe("Pre-Week 1 has closed.");
    expect(lockedLook(initial)).toEqual(LOCKED);
    expect(within(form).getByText("Include 1 pack per bye week. Lowest allowed now: 10.")).toBeTruthy();
    const save = within(form).getByRole("button", { name: "Save settings" });
    expect(save.closest(".psl-season-panel-head")).toBeTruthy();
    expect(save.classList.contains("is-primary")).toBe(true);
    expect(style(save, "margin-left")).toBe("auto");
    expect(screen.queryByText(/Selected set:/)).toBeNull();
    const layout = form.parentElement!;
    expect(style(layout, "grid-template-columns")).toBe("minmax(0, 1.3fr) minmax(0, 1fr)");
    expect(smallStyle(layout, "grid-template-columns")).toBe("minmax(0, 1fr)");
    expect(phoneStyle(layout, "grid-template-columns")).toBe("minmax(0, 1fr)");
  });

  it("turns the set pickers off once the season is published, with the sets still readable and the reason", async () => {
    open(jumpstart);

    const form = await panel("Settings");
    const primary = within(form).getByLabelText("Primary deck set") as HTMLSelectElement;
    expect(primary.disabled).toBe(true);
    expect(primary.selectedOptions[0].text).toBe("Star Trek (TRK)");
    const additional = within(form).getByRole("group", { name: "Additional sets" });
    expect(additional.textContent).toBe("Foundations Jumpstart (J25)");
    expect(within(additional).queryByRole("button")).toBeNull();
    for (const field of [primary, additional]) {
      expect(reasonOf(field)).toBe("Sets can't be changed after publish.");
      expect(lockedLook(field)).toEqual(LOCKED);
    }
    expect((within(form).getByLabelText("Additional set packs") as HTMLSelectElement).disabled).toBe(false);
  });

  it("says None for a published season without additional sets", async () => {
    open({ additional_selected_set_ids: [] });

    const form = await panel("Settings");
    expect(within(form).getByRole("group", { name: "Additional sets" }).textContent).toBe("None");
    expect(lockedLook(within(form).getByLabelText("Additional set packs"))).toEqual(LOCKED);
  });

  const NOT_AFTER_SCHEDULE = "Can't change once a schedule is published.";
  const STARTED = {
    "Include me as a member": "Can't be changed after the season start date has passed.",
    "Season start date": "Season start date can't be changed after it has passed.",
    "Week starts on": "Week start day can't be changed after the season start date has passed."
  };
  it.each<[string, Json, Answers, string, Record<string, string>]>([
    ["the season has started", {}, { [SCHEDULE]: () => notFound("schedule_not_found") }, "2026-12-09", STARTED],
    ["it starts today", {}, { [SCHEDULE]: () => notFound("schedule_not_found") }, "2026-11-29", {}],
    ["the season is in catch-up", { in_catch_up: true }, { [SCHEDULE]: () => notFound("schedule_not_found") }, "2026-12-09", {}],
    [
      "a schedule is published in catch-up",
      { in_catch_up: true },
      {},
      "2026-12-09",
      {
        "Include me as a member": NOT_AFTER_SCHEDULE,
        "Season start date": NOT_AFTER_SCHEDULE,
        "Week starts on": NOT_AFTER_SCHEDULE
      }
    ],
    [
      "the regular season is over and the playoffs have started",
      {},
      { [SCHEDULE]: () => notFound("schedule_not_found") },
      "2027-01-30",
      {
        ...STARTED,
        "Playoff end date": "Playoff settings can't be changed after playoffs start.",
        "Playoff start date": "Playoff settings can't be changed after playoffs start.",
        "Regular season end date": "Regular season end date can't be changed after it has passed."
      }
    ]
  ])("locks what the server refuses when %s, each with its reason", async (_when, overrides, answers, day, locked) => {
    renderPortal(
      MANAGE,
      {
        "/api/v1/seasons/season-4": () => json({ season: season(overrides) }),
        [PARTICIPANTS]: () => roster(),
        ...answers
      },
      `${day}T17:00:00Z`
    );

    const form = await panel("Settings");
    const names = [
      "Include me as a member",
      "Playoff end date",
      "Playoff start date",
      "Regular season end date",
      "Season start date",
      "Week starts on"
    ];
    await waitFor(() => {
      const fields = names.map((name) => within(form).getByLabelText(name) as HTMLInputElement);
      const off = fields.filter((field) => field.disabled);
      expect(Object.fromEntries(off.map((field) => [field.getAttribute("aria-label"), reasonOf(field)]))).toEqual(locked);
      expect(off.map(lockedLook)).toEqual(off.map(() => LOCKED));
    });
  });

  it("turns every setting of an archived season off, with the reason beside Save settings", async () => {
    open({ lifecycle_phase: "archived", status: "archived" });

    const form = await panel("Settings");
    const save = within(form).getByRole("button", { name: "Save settings" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(reasonOf(save)).toBe("Archived season settings can't be changed.");
    const packs = within(form).getByLabelText("Season packs");
    expect(packs.closest("fieldset")?.disabled).toBe(true);
    expect(lockedLook(packs)).toEqual(LOCKED);
  });

  it("saves the packs of the additional sets and whether the commissioner plays, with the sets as they are (#694)", async () => {
    const { user } = open({ ...jumpstart, in_catch_up: true, secondary_selected_set_id: "set-j25" }, {
      [SCHEDULE]: () => notFound("schedule_not_found"),
      "/api/v1/seasons/season-4/settings": () => json({ season: season(jumpstart) })
    });

    const form = await panel("Settings");
    const include = within(form).getByLabelText("Include me as a member") as HTMLSelectElement;
    expect(include.value).toBe("included");
    // On once the schedule's answer says none is published (AID-882).
    await waitFor(() => expect(include.disabled).toBe(false));
    await user.selectOptions(include, "excluded");
    await user.selectOptions(within(form).getByLabelText("Additional set packs"), "3");
    await user.click(within(form).getByRole("button", { name: "Save settings" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save settings" }));

    expect(await screen.findByText("Season settings saved.")).toBeTruthy();
    const save = vi.mocked(globalThis.fetch).mock.calls.find(([url]) => String(url).endsWith("/season-4/settings"))!;
    expect(JSON.parse(String(save[1]?.body))).toMatchObject({
      additional_selected_set_ids: ["set-j25"],
      include_commissioner_as_member: false,
      secondary_season_pack_count: 3,
      secondary_selected_set_id: "set-j25",
      selected_set_id: "set-trk"
    });
  });

  it("says why Include me as a member can't change once a schedule is published", async () => {
    const published = lateAnswer();
    open({}, { [SCHEDULE]: published.request });

    const include = (await screen.findByLabelText("Include me as a member")) as HTMLSelectElement;
    await waitFor(() => expect(published.isAsked()).toBe(true));
    published.answer(() => schedule());
    // The season-started reason turns the field off first; the schedule's answer replaces it (AID-905).
    await waitFor(() => expect([include.disabled, reasonOf(include)]).toEqual([true, NOT_AFTER_SCHEDULE]));
  });

  it("keeps the fields a published schedule fixes off until its answer comes, and on when it can't be read (AID-882)", async () => {
    const published = lateAnswer();
    open({ in_catch_up: true }, { [SCHEDULE]: published.request });

    const form = await panel("Settings");
    const fields = ["Include me as a member", "Season start date", "Week starts on"].map(
      (name) => within(form).getByLabelText(name) as HTMLInputElement
    );
    expect(fields.map((field) => [field.disabled, reasonOf(field)])).toEqual(
      fields.map(() => [true, "Checking for a published schedule…"])
    );
    await waitFor(() => expect(published.isAsked()).toBe(true));
    published.answer(serverError);
    await waitFor(() => expect(fields.map((field) => field.disabled)).toEqual([false, false, false]));
  });

  it.each<[string, () => Response, string]>([
    ["no published schedule", () => notFound("schedule_not_found"), "excluded"],
    ["a published schedule", () => schedule(), "included"]
  ])("keeps an edit while the published schedule is checked, with Save off, and after %s locks only what it fixes (AID-885)", async (_answer, answer, included) => {
    const published = lateAnswer();
    const { user } = open({ in_catch_up: true }, {
      [SCHEDULE]: published.request,
      "/api/v1/seasons/season-4/settings": () => json({ season: season({ in_catch_up: true, season_pack_count: 16 }) })
    });

    const form = await panel("Settings");
    const include = within(form).getByLabelText("Include me as a member") as HTMLSelectElement;
    const packs = within(form).getByLabelText("Season packs") as HTMLSelectElement;
    const save = within(form).getByRole("button", { name: "Save settings" }) as HTMLButtonElement;
    // The field is off while the check is out, so the page can't hold an edit there; a change event stands in for one.
    fireEvent.change(include, { target: { value: "excluded" } });
    await user.selectOptions(packs, "16");
    expect([include.value, packs.value, save.disabled]).toEqual(["excluded", "16", true]);
    await waitFor(() => expect(published.isAsked()).toBe(true));
    published.answer(answer);

    await waitFor(() => expect(save.disabled).toBe(false));
    expect([include.value, packs.value]).toEqual([included, "16"]);
    await user.click(save);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Season settings saved.")).toBeTruthy();
    const request = vi.mocked(globalThis.fetch).mock.calls.find(([url]) => String(url).endsWith("/season-4/settings"))!;
    expect(JSON.parse(String(request[1]?.body))).toMatchObject({
      include_commissioner_as_member: included === "included",
      season_pack_count: 16
    });
  });

  it("lists the participants with their pictures, and a Remove column only when one can be removed (#694)", async () => {
    open();

    const participants = await panel("Participants");
    expect(within(participants).getByText("2 active")).toBeTruthy();
    expect(within(participants).getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Player",
      "Role",
      "Status"
    ]);
    const row = within(participants).getAllByRole("row")[1];
    expect(row.textContent).toContain("Commissioner");
    expect(style(row.querySelector(".psl-season-player-avatar")!, "width")).toBe("24px");
    const state = within(row).getByText("Active");
    expect(state.className).toBe("psl-season-status is-row is-flat is-done");
    // On the light theme the mockup's stronger green leaves its text at 4.03:1.
    document.documentElement.dataset.pslTheme = "light";
    expect(style(state, "background")).toBe("var(--psl-chip-green-bg)");
    document.documentElement.dataset.pslTheme = "dark";
    expect(style(state, "background")).toBe("color-mix(in srgb, var(--accent-green) 35%, transparent)");
    expect(style(within(row).getByRole("rowheader"), "position")).toBe("sticky");
  });

  it("gives a player who can be removed a Remove button", async () => {
    open({}, { [PARTICIPANTS]: () => roster([participant("Data", { available_actions: ["remove"] }), participant("Troi")]) });

    const participants = await panel("Participants");
    expect(within(participants).getByRole("columnheader", { name: "Actions" })).toBeTruthy();
    const remove = within(participants).getByRole("button", { name: "Remove Data" });
    expect(remove.textContent).toBe("Remove");
    expect(remove.className).toBe("button is-small is-danger is-outlined");
    expect(within(participants).queryByRole("button", { name: "Remove Troi" })).toBeNull();
  });

  it("corrects a card pool in rows: the card, its finish, its count and Save", async () => {
    const { user } = open({}, {
      "/api/v1/seasons/season-4/card-pools/data": () =>
        json({ pool: { items: [], owner: player("Data"), pagination: { has_more: false, limit: 100, offset: 0 }, season_id: "season-4" } }),
      "/api/v1/seasons/season-4/selected-set/cards": () =>
        listOf([
          {
            cmc: "2",
            collector_number: "014",
            color_identity: [],
            colors: [],
            finishes: ["nonfoil", "foil"],
            id: "card-1",
            image_uris: {},
            keywords: [],
            layout: "normal",
            mana_cost: "{1}{W}",
            name: "Away Team Ensign",
            oracle_text: null,
            rarity: "common",
            set: { code: "trk", id: "set-trk", name: "Star Trek", released_at: "2026-11-01" },
            type_line: "Creature"
          }
        ])
    });

    const corrections = await panel("Card pool corrections");
    expect(within(corrections).getByText("Star Trek (TRK)")).toBeTruthy();
    expect(within(corrections).getByRole("button", { name: "Browse set" }).classList.contains("is-small")).toBe(true);
    expect(within(corrections).getByRole("button", { name: "Search selected set" }).className).toBe(
      "button is-small is-primary"
    );
    expect(style(within(corrections).getByRole("group", { name: "Card pool corrections view" }), "align-self")).toBe(
      "flex-start"
    );
    await user.selectOptions(within(corrections).getByLabelText("Season vault owner"), "data");
    await user.click(within(corrections).getByRole("button", { name: "Browse set" }));

    const card = await within(corrections).findByRole("heading", { name: "Away Team Ensign" });
    // Drawn as the row's bold name; it opens the card's details.
    const name = within(card).getByRole("button", { name: "Away Team Ensign" });
    expect(style(name, "font")).toBe("inherit");
    expect(style(name, "color")).toBe("inherit");
    expect(style(name, "background")).toBe("transparent");
    expect(style(name, "border")).toBe("0");
    expect(style(name, "padding")).toBe("0");
    expect(style(name, "text-align")).toBe("left");
    // As high as its text, so the row keeps the drawn height.
    expect(style(name, "min-height")).toBe("0");
    const row = card.closest<HTMLElement>("article")!;
    expect(within(row).getByText("Star Trek (TRK) #014 · Creature · Common")).toBeTruthy();
    expect(row.querySelector("img, .psl-card-thumb")).toBeNull();
    expect(style(row, "grid-template-columns")).toBe("minmax(0, 1fr) 120px 86px auto");
    expect(phoneStyle(row, "grid-template-columns")).toBe("minmax(0, 1fr) 86px auto");
    expect(within(row).getByRole("button", { name: "Save Away Team Ensign quantity" }).className).toBe("button is-small");
  });

  it("sets Archive's state and Cancel season's danger zone in Lifecycle (#678)", async () => {
    open({ auto_archive_due_at: "2027-03-05" });

    const lifecycle = await panel("Lifecycle");
    expect(within(lifecycle).getByText("Regular season")).toBeTruthy();
    expect(within(lifecycle).getByText("Archive due Fri, Mar 5, 2027.")).toBeTruthy();
    expect(within(lifecycle).getByText("Opens after the playoffs end on Fri, Feb 26, 2027.")).toBeTruthy();
    const archive = within(lifecycle).getByRole("button", { name: "Archive" });
    const cancel = within(lifecycle).getByRole("button", { name: "Cancel season" });
    const zone = cancel.closest<HTMLElement>(".psl-commissioner-danger-zone")!;
    expect(zone.contains(archive)).toBe(false);
    expect(cancel.className).toBe("button is-danger is-outlined");
    expect(style(zone, ["border", "border-color"])).toContain("var(--danger-border)");
    expect(shownText(zone, DESKTOP_VIEWPORT)).toBe(
      "Cancel season Deletes Season 4 · Star Trek with its members, matches, season decks, records and the season's cards in players' Vaults. This can't be undone in the app. Cancel season"
    );
    expect(shownText(zone, PHONE_VIEWPORT)).toBe("Cancel season This can't be undone in the app. Cancel season");
    expect(phoneStyle(cancel, "width")).toBe("100%");
  });

  it("cancels the season from its danger zone after two steps, then says so on the Dashboard", async () => {
    const { answers, countOf, path, user } = open();

    await user.click(within(await panel("Lifecycle")).getByRole("button", { name: "Cancel season" }));
    const first = screen.getByRole("dialog", { name: "Cancel Current Season" });
    await user.keyboard("{Escape}");
    expect(first.isConnected).toBe(false);
    await user.click(screen.getByRole("button", { name: "Cancel season" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    const final = screen.getByRole("dialog", { name: "Cancel Current Season Permanently" });
    expect(
      within(final).getByText(
        "Canceling will delete Season 4 · Star Trek, release all members, and remove its schedule, its season decks and the season's cards in players' Vaults."
      )
    ).toBeTruthy();
    expect(within(final).getAllByRole("button").map((button) => [button.textContent, button.className])).toEqual([
      ["Back", "button is-ghost"],
      ["Keep season", "button"],
      ["Cancel and delete season", "button is-danger"]
    ]);
    // The mockup's .dlg.danger: what can't be taken back has a red edge.
    expect(style(final, ["border", "border-color"])).toBe(RED_EDGE);
    expect(countOf(CANCEL)).toBe(0);
    answers[DASHBOARD] = () => dashboard({ focus: "none", season: null });
    await user.click(within(final).getByRole("button", { name: "Cancel and delete season" }));

    await waitFor(() => expect(path()).toBe("/commissioner"));
    expect(await screen.findByText("Current season canceled.")).toBeTruthy();
    expect(await screen.findByText("No active season")).toBeTruthy();
    expect(countOf(CANCEL)).toBe(1);
  });

  it("leaves the page for a canceled season without asking about unsaved settings", async () => {
    const { path, user } = open();

    await user.selectOptions(await screen.findByLabelText("Season packs"), "16");
    await user.click(screen.getByRole("button", { name: "Cancel season" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByRole("button", { name: "Cancel and delete season" }));

    await waitFor(() => expect(path()).toBe("/commissioner"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers no Cancel season once the season is over", async () => {
    open({ lifecycle_phase: "archived", status: "archived" });

    expect(await panel("Lifecycle")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel season" })).toBeNull();
  });

  it.each(CANCEL_VIEWERS)("shows Cancel season to %s as the server allows it (AID-883)", async (_viewer, me, role, isOffered) => {
    open({ current_user_role: role }, { "/api/v1/auth/me": me });

    expect(await panel("Lifecycle")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel season" }) !== null).toBe(isOffered);
  });

  it("is one column on phones, with a short Save and the participants as rows (#730)", async () => {
    usePhone();
    open({}, { [PARTICIPANTS]: () => roster([participant("Riker", { role: "commissioner" }), participant("Data", { available_actions: ["remove"] })]) });

    const save = await screen.findByRole("button", { name: "Save settings" });
    expect(shownText(save, PHONE_VIEWPORT)).toBe("Save");
    expect(save.classList.contains("is-small")).toBe(true);
    const participants = await panel("Participants");
    expect(within(participants).queryByRole("table")).toBeNull();
    expect(within(participants).getByText("2").className).toBe("psl-season-panel-note");
    const rows = within(participants).getAllByRole("listitem");
    expect(within(rows[0]).getByText("Commissioner").tagName).toBe("SMALL");
    expect(within(rows[1]).getByRole("button", { name: "Remove Data" })).toBeTruthy();
  });
});

describe("Commissioner portal redesign (#722): Upcoming Seasons", () => {
  const PAGE = "/commissioner/upcoming-seasons";
  const INVITES = "/api/v1/seasons/season-5/invites/search";
  const MEMBERS = "/api/v1/seasons/season-5/participants";
  const SETTINGS = "/api/v1/seasons/season-5/settings";
  const DRAFT = "/api/v1/seasons/season-5/schedule?view=draft";
  const PUBLISHED = "/api/v1/seasons/season-5/schedule?view=published";

  const fifth = (overrides: Json = {}) =>
    season({
      active_participant_count: 5,
      additional_selected_set_ids: [SETS.dft.id, SETS.j25.id],
      additional_selected_sets: [SETS.dft, SETS.j25],
      id: "season-5",
      lifecycle_phase: "scheduled",
      name: "Season 5 · Foundations",
      participant_limit: 8,
      pending_invite_count: 2,
      playoff_end_date: "2027-05-29",
      playoff_start_date: "2027-05-02",
      season_end_date: "2027-05-01",
      season_start_date: "2027-03-06",
      secondary_season_pack_count: 2,
      selected_set: SETS.fdn,
      selected_set_id: SETS.fdn.id,
      status: "scheduled",
      ...overrides
    });
  const sixth = () =>
    season({
      active_participant_count: 1,
      id: "season-6",
      lifecycle_phase: "scheduled",
      name: "Season 6 · Bloomburrow",
      participant_limit: 8,
      playoff_end_date: null,
      playoff_start_date: null,
      publish_blockers: [
        "season_already_published",
        "season_start_date_required",
        "regular_season_end_date_required",
        "playoff_start_date_required",
        "playoff_end_date_required"
      ],
      season_end_date: null,
      season_start_date: null,
      selected_set: { code: "blb", id: "set-blb", name: "Bloomburrow" },
      selected_set_id: "set-blb",
      status: "scheduled"
    });
  const candidate = (name: string, status = "inviteable", canInvite = status === "inviteable") => ({
    can_invite: canInvite,
    invite_id: status === "inviteable" ? null : `invite-${name.toLowerCase()}`,
    invite_status: status,
    user_id: name.toLowerCase(),
    username: name
  });
  const invite = (name: string, expiresAt: string) => ({
    available_actions: ["cancel"],
    expires_at: expiresAt,
    id: `invite-${name.toLowerCase()}`,
    invited_by: player("Riker"),
    invitee: player(name),
    season_id: "season-5",
    status: "pending"
  });
  // Week 1 starts on March firstDay, 2027.
  const weeks = (status: string, rounds = [1, 2], firstDay = 6) =>
    json({
      schedule: {
        id: "schedule-5",
        matches: rounds.length === 0
          ? []
          : [
              match(1, ["Riker", "Data"]),
              match(1, ["Troi", "Worf"]),
              match(1, ["Yar"]),
              match(2, ["Riker", "Troi"])
            ],
        participants: NAMES.map(player),
        published_at: null,
        rounds: rounds.map((round) => ({
          id: `round-${round}`,
          label: `Round ${round}`,
          round_number: round,
          round_start_date: `2027-03-${String(firstDay + (round - 1) * 7).padStart(2, "0")}`
        })),
        season_id: "season-5",
        status,
        validation: { blockers: [], expected_pairings: 3, expected_rounds: 2, is_valid: true },
        version: 1,
        warnings: []
      }
    });
  const openList = (answers: Answers = {}) =>
    renderPortal(PAGE, {
      [UPCOMING]: () => listOf([fifth(), sixth()]),
      [INVITES]: () =>
        listOf([
          candidate("Riker", "accepted"),
          candidate("Data", "accepted"),
          candidate("Troi", "pending"),
          candidate("Worf", "declined", true),
          candidate("LaForge"),
          candidate("Crusher")
        ]),
      [MEMBERS]: () =>
        roster([participant("Riker", { role: "commissioner" }), participant("Data")], [invite("Troi", "2026-12-19T02:00:00Z")]),
      [DRAFT]: () => notFound("schedule_not_found"),
      [PUBLISHED]: () => notFound("schedule_not_found"),
      ...answers
    });
  const seventh = () =>
    season({
      active_participant_count: 3,
      id: "season-7",
      lifecycle_phase: "scheduled",
      name: "Season 7 · Duskmourn",
      participant_limit: 8,
      playoff_end_date: null,
      playoff_start_date: null,
      season_end_date: "2027-05-29",
      season_start_date: "2027-04-03",
      selected_set: { code: "dsk", id: "set-dsk", name: "Duskmourn" },
      selected_set_id: "set-dsk",
      status: "scheduled"
    });
  async function openSeason(user: ReturnType<typeof userEvent.setup>) {
    await user.click((await screen.findAllByRole("button", { name: "Expand upcoming season" }))[0]);
  }
  // Opens the first season's settings once its schedule is known, sets its start date and saves.
  async function saveStartDate(user: ReturnType<typeof userEvent.setup>, date: string, beforeSave: () => void = () => undefined) {
    await openSeason(user);
    const settings = await part("Settings");
    const pairings = await part("Pairings");
    await waitFor(() => expect(within(pairings).queryByText("Loading schedule…")).toBeNull());
    await user.click(within(settings).getByRole("button", { name: "Edit settings" }));
    const start = within(settings).getByLabelText("Season start date");
    await user.clear(start);
    await user.type(start, date);
    await user.click(within(settings).getByRole("button", { name: "Save changes" }));
    beforeSave();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Upcoming season settings saved.")).toBeTruthy();
  }
  const rowNames = () =>
    [...document.querySelectorAll(".psl-commissioner-rows > li h3")].map((name) => name.textContent);
  const part = (name: string) => screen.findByRole("region", { name });
  const facts = (list: HTMLElement) =>
    [...list.querySelectorAll("dt")].map((term) => [term.textContent, term.nextElementSibling?.textContent]);

  it("draws the finder, the next season to start and one row for each season", async () => {
    const { path, user } = openList();

    const page = await part("Upcoming Seasons");
    const title = within(page).getByRole("heading", { level: 2, name: "Upcoming Seasons" });
    expect(title.className).toBe("psl-season-panel-title");
    expect(await within(page).findByText("2 seasons")).toBeTruthy();
    expect(within(page).getByRole("searchbox", { name: "Find season" }).getAttribute("placeholder")).toBe(
      "Find season: name, date, phase or set"
    );
    // The portals' shared stat strip (AID-899): here a long name may break anywhere.
    const strip = page.querySelector<HTMLElement>(".psl-stat-strip")!;
    expect(style(strip.querySelector("dd")!, "overflow-wrap")).toBe("anywhere");
    expect(facts(strip)).toEqual([
      ["Next to start", "Season 5 · Foundations"],
      ["Starts", "Sat, Mar 6, 2027"],
      ["Seats filled", "5 of 8 · 2 pending invites"]
    ]);

    const rows = within(page).getAllByRole("listitem");
    const words = (row: HTMLElement) =>
      [...row.querySelectorAll("h3, b, small, .psl-commissioner-queue-actions button")].map((part) => part.textContent);
    expect(words(rows[0])).toEqual([
      "Season 5 · Foundations",
      "Foundations (FDN) + 2 sets",
      "Starts Sat, Mar 6",
      "Mar 6 – May 1, 2027",
      "5 / 8",
      "2 pending invites",
      "Published",
      "Manage season",
      "Edit rules"
    ]);
    expect(words(rows[1])).toEqual([
      "Season 6 · Bloomburrow",
      "Bloomburrow (BLB)",
      "No start date",
      "Dates not set",
      "1 / 8",
      "0 pending invites",
      "Published, setup incomplete",
      "Needs: start date, end date, playoff dates",
      "Manage season",
      "Edit rules"
    ]);
    const head = rows[0].querySelector<HTMLElement>(".psl-commissioner-queue-row")!;
    expect(style(head, "grid-template-columns")).toBe(
      "26px minmax(0, 1.5fr) minmax(0, 1.1fr) minmax(0, 0.9fr) minmax(0, 1.3fr) 270px"
    );
    expect(within(page).getByText("2 of 2 seasons")).toBeTruthy();
    for (const name of ["Previous seasons", "Next seasons"]) {
      expect(within(page).getByRole("button", { name }).getAttribute("aria-disabled")).toBe("true");
    }

    await user.type(within(page).getByRole("searchbox", { name: "Find season" }), "bloom");
    expect(within(page).getByText("1 of 2 seasons")).toBeTruthy();
    // Both pages are one press away, without opening the season (#722: Manage was reachable only by its URL).
    await user.click(within(page).getByRole("button", { name: "Manage season for Season 6 · Bloomburrow" }));
    await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-6/manage"));
  });

  it("opens a season into its settings, members and pairings, with Cancel season apart (#678)", async () => {
    const { user } = openList();

    await openSeason(user);
    const settings = await part("Settings");
    expect(facts(settings)).toEqual([
      ["Primary deck set", "Foundations (FDN)"],
      ["Week starts on", "Saturday"],
      ["Regular season", "Mar 6 – May 1"],
      ["Playoffs", "May 2 – May 29"],
      ["Participant limit", "8 members"],
      ["Commissioner plays", "Included"],
      ["Deck minimum size", "40 cards"],
      ["Max copies per card", "Unlimited"],
      ["Packs", "6 to start · 15 in season"],
      ["Additional set packs", "2 packs"]
    ]);
    expect(
      within(settings).getByText("Playoffs: all players make the playoffs. With 8 players: an 8-player bracket.")
    ).toBeTruthy();
    const body = settings.parentElement!;
    expect(style(body, "grid-template-columns")).toBe("minmax(0, 1fr) minmax(0, 1.15fr) minmax(0, 1fr)");
    expect(phoneStyle(body, "grid-template-columns")).toBe("minmax(0, 1fr)");
    expect(within(settings).getByRole("button", { name: "Edit settings" }).textContent).toBe("Edit");

    const pairings = await part("Pairings");
    expect(await within(pairings).findByText("No schedule yet.")).toBeTruthy();
    expect(within(pairings).getByText("Generate a draft round robin from the members who joined.")).toBeTruthy();
    expect(within(pairings).getByRole("button", { name: "Generate schedule" }).className).toBe("button is-small is-primary");
    // Known once the season is open.
    expect(screen.getByText("Schedule not generated yet")).toBeTruthy();

    const cancel = within(body).getByRole("button", { name: "Cancel season" });
    const zone = cancel.closest<HTMLElement>(".psl-commissioner-danger-zone")!;
    expect(zone.parentElement).toBe(body);
    expect(style(zone, "grid-column")).toBe("1 / -1");
    expect(cancel.className).toBe("button is-danger is-outlined");
    for (const row of screen.getAllByRole("listitem")) {
      expect(row.querySelector(".psl-commissioner-queue-row")?.textContent ?? "").not.toContain("Cancel season");
    }
  });

  it("shows each member's invite with its expiry and a visible Cancel invite (#730)", async () => {
    const { user } = openList();

    await openSeason(user);
    const members = await part("Members");
    expect(within(members).getByText("5 of 8").className).toBe("psl-season-panel-note");
    const rowOf = (name: string) => within(members).getByRole("checkbox", { name: `Select ${name}` }).closest("li")!;
    expect(await within(members).findByText("Expires Fri, Dec 18, 9:00 PM EST")).toBeTruthy();
    const words = (row: Element) => [...row.querySelectorAll("b, small, .psl-season-status, button")].map((part) => part.textContent);
    expect([...members.querySelectorAll("li")].map(words)).toEqual([
      ["Riker", "You · commissioner and member", "Joined"],
      ["Data", "Invite accepted"],
      ["Troi", "Expires Fri, Dec 18, 9:00 PM EST", "Invite sent", "Cancel invite"],
      ["Worf", "Invite declined", "Invite again"],
      ["LaForge", "Invite"],
      ["Crusher", "Invite"]
    ]);
    expect(within(rowOf("Riker")).getByText("Joined").className).toBe("psl-season-status is-done");
    expect(within(rowOf("Troi")).getByText("Invite sent").className).toBe("psl-season-status is-wait");
    expect(within(rowOf("Worf")).getByText("Invite declined").className).toBe("psl-season-status");
    const cancel = within(rowOf("Troi")).getByRole("button", { name: "Cancel invite Troi" });
    expect(cancel.className).toBe("button is-small is-danger is-outlined");
    expect(shownText(cancel, PHONE_VIEWPORT)).toBe("Cancel invite");

    const send = () => within(members).getByRole("button", { name: /^Send/ }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    await user.click(within(members).getByRole("checkbox", { name: "Select LaForge" }));
    expect(send().textContent).toBe("Send 1 invite");
    await user.click(within(members).getByRole("checkbox", { name: "Select Crusher" }));
    expect(send().textContent).toBe("Send 2 invites");
    expect(send().classList.contains("is-primary")).toBe(true);
  });

  it("keeps a failed member or schedule load in its panel with Try again", async () => {
    const { answers, user } = openList({ [DRAFT]: serverError, [INVITES]: serverError });
    const works = answers[PUBLISHED];

    await openSeason(user);
    const members = await part("Members");
    const pairings = await part("Pairings");
    expect((await within(members).findByRole("alert")).textContent).toContain("The members couldn't be loaded.");
    expect((await within(pairings).findByRole("alert")).textContent).toContain("The schedule couldn't be loaded.");
    expect(within(members).queryByText("No member results.")).toBeNull();
    expect(within(pairings).queryByText("No schedule yet.")).toBeNull();
    expect(within(pairings).queryByRole("button", { name: "Generate schedule" })).toBeNull();

    answers[DRAFT] = works;
    answers[INVITES] = () => listOf([]);
    await user.click(within(members).getByRole("button", { name: "Try again" }));
    await user.click(within(pairings).getByRole("button", { name: "Try again" }));
    expect(await within(members).findByText("No member results.")).toBeTruthy();
    expect(await within(pairings).findByText("No schedule yet.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("pages a draft's weeks and marks Shuffle schedule as risky", async () => {
    const { user } = openList({ [DRAFT]: () => weeks("draft") });

    await openSeason(user);
    const pairings = await part("Pairings");
    const table = await within(pairings).findByRole("table", { name: "Week 1 pairings" });
    expect(shownText(pairings.querySelector(".psl-season-week-picker")!, DESKTOP_VIEWPORT)).toBe("Week 1 of 2");
    expect(within(table).getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
      "Riker vs Data",
      "Troi vs Worf",
      "Yar has a bye"
    ]);
    expect(style(within(table).getByText("Yar has a bye"), "color")).toBe("var(--psl-text-muted)");
    // One column fits a phone; the shared table's phone width would scroll the page sideways.
    expect(phoneStyle(table, "min-width")).toBe("0");
    expect(within(pairings).getByRole("button", { name: "Shuffle schedule" }).className).toBe(
      "button is-small is-danger is-outlined"
    );
    await user.click(within(pairings).getByRole("button", { name: "Next week" }));
    expect(within(pairings).getByRole("table", { name: "Week 2 pairings" })).toBeTruthy();
  });

  it("says when a schedule has no weeks (#686)", async () => {
    const { user } = openList({ [DRAFT]: () => weeks("draft", []) });

    await openSeason(user);
    const pairings = await part("Pairings");
    expect(await within(pairings).findByText("No weeks scheduled.")).toBeTruthy();
    expect(within(pairings).queryByRole("table")).toBeNull();
  });

  it("shows a published schedule read-only, and then says why the commissioner's seat is fixed", async () => {
    const { user } = openList({ [PUBLISHED]: () => weeks("published") });

    await openSeason(user);
    const pairings = await part("Pairings");
    expect(await within(pairings).findByText("Published · 2 weeks")).toBeTruthy();
    expect(within(pairings).getByText("Shown read-only here.")).toBeTruthy();
    expect(within(pairings).getByRole("table", { name: "Week 1 pairings" })).toBeTruthy();
    expect(within(pairings).queryByRole("button", { name: /schedule$/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Edit settings" }));
    // The schedule was made from these.
    for (const name of ["Include me as a member", "Season start date", "Week starts on"]) {
      const field = screen.getByLabelText(name) as HTMLInputElement;
      expect(field.disabled).toBe(true);
      expect(reasonOf(field)).toBe("Can't change once a schedule is published.");
    }
  });

  it("locks what a published schedule fixes when a draft is beside it, while Pairings shows the draft (AID-888)", async () => {
    const { user } = openList({ [DRAFT]: () => weeks("draft"), [PUBLISHED]: () => weeks("published") });

    await openSeason(user);
    const pairings = await part("Pairings");
    expect(await within(pairings).findByRole("button", { name: "Shuffle schedule" })).toBeTruthy();
    const settings = await part("Settings");
    await user.click(within(settings).getByRole("button", { name: "Edit settings" }));
    const fields = ["Include me as a member", "Season start date", "Week starts on"].map(
      (name) => within(settings).getByLabelText(name) as HTMLInputElement
    );
    await waitFor(() =>
      expect(fields.map((field) => [field.disabled, reasonOf(field)])).toEqual(
        fields.map(() => [true, "Can't change once a schedule is published."])
      )
    );
  });

  it("keeps the fields a published schedule fixes off until its answer comes, and on when it can't be read (AID-882)", async () => {
    const published = lateAnswer();
    const { user } = openList({ [PUBLISHED]: published.request });

    await openSeason(user);
    const settings = await part("Settings");
    await user.click(within(settings).getByRole("button", { name: "Edit settings" }));
    const fields = ["Include me as a member", "Season start date", "Week starts on"].map(
      (name) => within(settings).getByLabelText(name) as HTMLInputElement
    );
    expect(fields.map((field) => [field.disabled, reasonOf(field)])).toEqual(
      fields.map(() => [true, "Checking for a published schedule…"])
    );
    await waitFor(() => expect(published.isAsked()).toBe(true));
    published.answer(serverError);
    await waitFor(() => expect(fields.map((field) => field.disabled)).toEqual([false, false, false]));
  });

  it("keeps an edit while Try again checks the schedule, with Save off, then puts back only what a published one locks (AID-885)", async () => {
    const published = lateAnswer();
    const { user } = openList({
      [PUBLISHED]: published.request,
      [SETTINGS]: () => json({ season: fifth({ season_pack_count: 16 }) })
    });

    await openSeason(user);
    const settings = await part("Settings");
    await user.click(within(settings).getByRole("button", { name: "Edit settings" }));
    const include = within(settings).getByLabelText("Include me as a member") as HTMLSelectElement;
    const packs = within(settings).getByLabelText("Season packs") as HTMLSelectElement;
    await waitFor(() => expect(published.isAsked()).toBe(true));
    published.answer(serverError);
    // A failed check leaves the field on.
    await waitFor(() => expect(include.disabled).toBe(false));
    await user.selectOptions(include, "excluded");
    await user.selectOptions(packs, "16");
    await user.click(within(await part("Pairings")).getByRole("button", { name: "Try again" }));

    // The check is out again: the field is off but keeps its edit, and no Save sends it before the answer.
    const save = within(settings).getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
    expect([include.disabled, include.value, packs.value, save.disabled]).toEqual([true, "excluded", "16", true]);
    await user.click(screen.getByRole("button", { name: "Collapse upcoming season" }));
    const dialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
    expect((within(dialog).getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(published.isAsked()).toBe(true));
    published.answer(() => weeks("published"));

    await waitFor(() => expect(reasonOf(include)).toBe("Can't change once a schedule is published."));
    expect([include.value, packs.value, save.disabled]).toEqual(["included", "16", false]);
    await user.click(save);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Upcoming season settings saved.")).toBeTruthy();
    const request = vi.mocked(globalThis.fetch).mock.calls.find(([url]) => String(url).endsWith("/season-5/settings"))!;
    expect(JSON.parse(String(request[1]?.body))).toMatchObject({ include_commissioner_as_member: true, season_pack_count: 16 });
  });

  const SAVED_BUT_INCLUSION =
    "Upcoming season settings saved. Not saved: Include me as a member. Can't change once a schedule is published.";
  it.each<[string, () => Response, string, boolean[]]>([
    ["no published schedule", () => notFound("schedule_not_found"), "Upcoming season settings saved.", [false]],
    // The notice names the edit the schedule locked, since the hidden row can't show it (AID-888).
    ["a published schedule", () => weeks("published"), SAVED_BUT_INCLUSION, [true]],
    ["a failed read", serverError, "Upcoming season settings could not be saved.", []]
  ])(
    "reads the schedule before saving an edit whose row was hidden mid-check, and after %s sends only what it allows (AID-886)",
    async (_answer, answer, message, includes) => {
      const published = lateAnswer();
      const { user } = openList({
        [PUBLISHED]: published.request,
        [SETTINGS]: () => json({ season: fifth({ season_pack_count: 16 }) })
      });
      const saves = () =>
        vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).endsWith("/season-5/settings"));

      await openSeason(user);
      const settings = await part("Settings");
      await user.click(within(settings).getByRole("button", { name: "Edit settings" }));
      const include = within(settings).getByLabelText("Include me as a member") as HTMLSelectElement;
      await waitFor(() => expect(published.isAsked()).toBe(true));
      published.answer(serverError);
      await waitFor(() => expect(include.disabled).toBe(false));
      await user.selectOptions(include, "excluded");
      await user.selectOptions(within(settings).getByLabelText("Season packs"), "16");
      await user.click(within(await part("Pairings")).getByRole("button", { name: "Try again" }));

      // Find season hides the row while its check is out, and opening the other row asks to save the hidden edit.
      await user.type(screen.getByRole("searchbox", { name: "Find season" }), "Bloomburrow");
      await user.click(screen.getByRole("button", { name: "Expand upcoming season" }));
      const dialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
      await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
      expect(saves()).toEqual([]);
      published.answer(answer);

      expect(await screen.findByText(message)).toBeTruthy();
      expect(saves().map(([, init]) => JSON.parse(String(init?.body)))).toEqual(
        includes.map((included) =>
          expect.objectContaining({ include_commissioner_as_member: included, season_pack_count: 16 })
        )
      );
    }
  );

  it.each([
    {
      answer: () => weeks("published"),
      case: "a draft beside a published schedule",
      draft: () => weeks("draft"),
      includes: [true],
      message: SAVED_BUT_INCLUSION,
      packs: "16"
    },
    {
      answer: serverError,
      case: "a draft and a published view that can't be read",
      draft: () => weeks("draft"),
      includes: [],
      message: "Upcoming season settings could not be saved.",
      packs: "16"
    },
    // Nothing is left to send, so the dialog says what the schedule locked instead of a saved notice.
    {
      answer: () => weeks("published"),
      case: "only the inclusion edited and a published schedule",
      draft: () => notFound("schedule_not_found"),
      includes: [],
      message: "Not saved: Include me as a member. Can't change once a schedule is published.",
      packs: null
    }
  ])(
    "asks the published view before saving a hidden row's edit, with $case (AID-888)",
    async ({ answer, draft, includes, message, packs }) => {
      const published = lateAnswer();
      let isHidden = false;
      const { user } = openList({
        [DRAFT]: draft,
        [PUBLISHED]: () => (isHidden ? published.request() : notFound("schedule_not_found")),
        [SETTINGS]: () => json({ season: fifth({ season_pack_count: 16 }) })
      });
      const saves = () =>
        vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).endsWith("/season-5/settings"));

      await openSeason(user);
      const settings = await part("Settings");
      await user.click(within(settings).getByRole("button", { name: "Edit settings" }));
      const include = within(settings).getByLabelText("Include me as a member") as HTMLSelectElement;
      await waitFor(() => expect(include.disabled).toBe(false));
      await user.selectOptions(include, "excluded");
      if (packs) {
        await user.selectOptions(within(settings).getByLabelText("Season packs"), packs);
      }
      isHidden = true;
      await user.type(screen.getByRole("searchbox", { name: "Find season" }), "Bloomburrow");
      await user.click(screen.getByRole("button", { name: "Expand upcoming season" }));
      const dialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
      await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
      expect([published.isAsked(), saves()]).toEqual([true, []]);
      published.answer(answer);

      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.queryByText("Upcoming season settings saved.")).toBeNull();
      expect(saves().map(([, init]) => JSON.parse(String(init?.body)))).toEqual(
        includes.map((included) =>
          expect.objectContaining({ include_commissioner_as_member: included, season_pack_count: 16 })
        )
      );
      if (packs === null) {
        // Only the inclusion was edited, so nothing is left to save: Save stays off under the explanation (AID-889).
        const save = within(dialog).getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
        expect([save.disabled, within(dialog).getByRole("alert").textContent]).toEqual([true, message]);
        await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
        expect(screen.queryByRole("dialog", { name: "Save Upcoming Season changes" })).toBeNull();
      }
    }
  );

  it("drops a season whose saved start date starts it, and the rail's season follows", async () => {
    const started = fifth({ lifecycle_phase: "regular_season", season_start_date: "2026-12-09", status: "active" });
    const { answers, user } = openList({
      [UPCOMING]: () => listOf([fifth(), seventh()]),
      [SETTINGS]: () => json({ season: started })
    });

    expect(await within(await sidebar()).findByText("Season 4 · Star Trek")).toBeTruthy();
    await saveStartDate(user, "2026-12-09", () => {
      answers[UPCOMING] = () => listOf([seventh()]);
      answers[DASHBOARD] = () => dashboard({ season: started });
    });

    expect(rowNames()).toEqual(["Season 7 · Duskmourn"]);
    const page = await part("Upcoming Seasons");
    expect(within(page).getByText("1 season")).toBeTruthy();
    expect(facts(page.querySelector<HTMLElement>(".psl-stat-strip")!)[0]).toEqual([
      "Next to start",
      "Season 7 · Duskmourn"
    ]);
    // The Dashboard's focus moves to the season that started.
    expect(await within(await sidebar()).findByText("Season 5 · Foundations")).toBeTruthy();
  });

  it("keeps the seasons in start date order when a saved start date moves one past another", async () => {
    const { user } = openList({
      [UPCOMING]: () => listOf([fifth(), seventh()]),
      [SETTINGS]: () => json({ season: fifth({ season_start_date: "2027-04-10" }) })
    });

    await saveStartDate(user, "2027-04-10");

    expect(rowNames()).toEqual(["Season 7 · Duskmourn", "Season 5 · Foundations"]);
  });

  it("moves an open draft schedule's weeks with a saved start date, and keeps the season open", async () => {
    const { answers, user } = openList({
      [DRAFT]: () => weeks("draft"),
      [SETTINGS]: () => json({ season: fifth({ season_start_date: "2027-03-13" }) })
    });
    const week = () => document.querySelector(".psl-season-week-picker-field")?.textContent;

    await saveStartDate(user, "2027-03-13", () => {
      expect(week()).toBe("Week 1 of 2 · Mar 6 – Mar 12");
      answers[DRAFT] = () => weeks("draft", [1, 2], 13);
    });

    await waitFor(() => expect(week()).toBe("Week 1 of 2 · Mar 13 – Mar 19"));
    expect(screen.getByRole("button", { name: "Collapse upcoming season" }).getAttribute("aria-expanded")).toBe("true");
  });

  it.each(CANCEL_VIEWERS)("shows Cancel season to %s as the server allows it (AID-883)", async (_viewer, me, role, isOffered) => {
    const { user } = openList({
      "/api/v1/auth/me": me,
      [UPCOMING]: () => listOf([fifth({ current_user_role: role }), sixth()])
    });

    await openSeason(user);
    expect(await part("Pairings")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel season" }) !== null).toBe(isOffered);
  });

  it("edits every setting with the shared fields, and saves or discards with words (#694)", async () => {
    const { answers, countOf, user } = openList({
      [SETTINGS]: () => json({ season: fifth({ season_pack_count: 16 }) })
    });

    await openSeason(user);
    const settings = await part("Settings");
    await user.click(within(settings).getByRole("button", { name: "Edit settings" }));
    expect(within(settings).queryByRole("button", { name: "Edit settings" })).toBeNull();
    for (const label of [
      "Primary deck set",
      "Additional sets",
      "Season start date",
      "Regular season end date",
      "Week starts on",
      "Timezone",
      "Participant limit",
      "Include me as a member",
      "Deck minimum size",
      "Max copies per card",
      "Initial pack count",
      "Season packs",
      "Additional set packs",
      "Playoff start date",
      "Playoff end date"
    ]) {
      expect(within(settings).getByLabelText(label)).toBeTruthy();
    }
    const save = within(settings).getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.selectOptions(within(settings).getByLabelText("Season packs"), "16");
    await user.click(within(settings).getByRole("button", { name: "Discard" }));
    expect(facts(settings)).toContainEqual(["Packs", "6 to start · 15 in season"]);

    await user.click(within(settings).getByRole("button", { name: "Edit settings" }));
    await user.selectOptions(within(settings).getByLabelText("Season packs"), "16");
    // Collapsing the season asks first.
    await user.click(screen.getByRole("button", { name: "Collapse upcoming season" }));
    const dialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
    expect(within(dialog).getAllByRole("button").map((button) => [button.textContent, button.className])).toEqual([
      ["Cancel", "button is-ghost"],
      ["Discard changes", "button"],
      ["Save changes", "button is-primary"]
    ]);
    await user.keyboard("{Escape}");
    expect(dialog.isConnected).toBe(false);
    await user.click(within(settings).getByRole("button", { name: "Save changes" }));
    answers[UPCOMING] = serverError;
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Upcoming season settings saved.")).toBeTruthy();
    expect(countOf(SETTINGS)).toBe(1);
    expect(facts(await part("Settings"))).toContainEqual(["Packs", "6 to start · 16 in season"]);
  });

  it("shows a published season's sets as text with the reason, and saves only what changed", async () => {
    const { user } = openList({ [SETTINGS]: () => json({ season: fifth({ secondary_season_pack_count: 3 }) }) });

    await openSeason(user);
    const settings = await part("Settings");
    await user.click(within(settings).getByRole("button", { name: "Edit settings" }));
    const primary = within(settings).getByLabelText("Primary deck set") as HTMLSelectElement;
    expect([primary.disabled, primary.selectedOptions[0].text]).toEqual([true, "Foundations (FDN)"]);
    const additional = within(settings).getByRole("group", { name: "Additional sets" });
    expect([...additional.children].slice(0, 2).map((set) => set.textContent)).toEqual([
      "Aetherdrift (DFT)",
      "Foundations Jumpstart (J25)"
    ]);
    expect(within(additional).queryByRole("button")).toBeNull();
    for (const field of [primary, additional]) {
      expect(reasonOf(field)).toBe("Sets can't be changed after publish.");
    }
    // It starts in March: its dates can still change, once the schedule's answer says none is published (AID-882).
    await waitFor(() =>
      expect((within(settings).getByLabelText("Season start date") as HTMLInputElement).disabled).toBe(false)
    );

    await user.selectOptions(within(settings).getByLabelText("Additional set packs"), "3");
    await user.click(within(settings).getByRole("button", { name: "Save changes" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Upcoming season settings saved.")).toBeTruthy();
    const save = vi.mocked(globalThis.fetch).mock.calls.find(([url]) => String(url).endsWith("/season-5/settings"))!;
    expect(JSON.parse(String(save[1]?.body))).toMatchObject({
      additional_selected_set_ids: ["set-dft", "set-j25"],
      secondary_season_pack_count: 3,
      secondary_selected_set_id: "set-dft",
      selected_set_id: "set-fdn"
    });
  });

  it("goes to a wrong date instead of asking to save it", async () => {
    const { user } = openList();

    await openSeason(user);
    const settings = await part("Settings");
    await user.click(within(settings).getByRole("button", { name: "Edit settings" }));
    const end = within(settings).getByLabelText("Regular season end date");
    await user.clear(end);
    await user.type(end, "2027-02-01");
    await user.click(within(settings).getByRole("button", { name: "Save changes" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(end);
  });

  it("stacks each season's row on phones, with the words its columns lose (#730)", async () => {
    openList();

    const page = await part("Upcoming Seasons");
    const row = (await within(page).findAllByRole("listitem"))[0].querySelector<HTMLElement>(".psl-commissioner-queue-row")!;
    expect(phoneStyle(row, "grid-template-columns")).toBe("26px minmax(0, 1fr) minmax(0, 1fr)");
    expect(phoneStyle(page.querySelector(".psl-commissioner-queue-head")!, "display")).toBe("none");
    const label = within(row).getByText("Regular season");
    expect(style(label, "position")).toBe("absolute");
    expect(phoneStyle(label, "position")).toBe("static");
  });
});
