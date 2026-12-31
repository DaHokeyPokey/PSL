import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Link, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppRoutes } from "../../../src/routes/AppRoutes";
import { browserCascadedValue, PHONE_VIEWPORT, shownText } from "../../cssCascade";
import { MemoryDataRouter } from "../../dataRouter";
import {
  plannedBracketEnvelope,
  plannedParticipantsResponse,
  plannedSnapshotEnvelope,
  type PlannedBracketOptions
} from "../../playoffPlans";

// The playoff page as its mockup draws it (#746): nine players, Planeswalker (the viewer) seeded 2nd, in the week of
// round 2. Round 1 starts on 2026-09-05, and each round a week after the last.
const originalFetch = globalThis.fetch;
const ROUND_TWO_NOW = "2026-09-15T16:00:00Z";
const BRACKET_PATH = "/seasons/season-1/playoffs/bracket-1";
const SEEDS: PlannedBracketOptions = { firstRoundStart: "2026-09-05", seedUserIds: { 2: "user-1" } };
const ROUND_TWO: PlannedBracketOptions = {
  ...SEEDS,
  results: [
    ["Play-in", 1, [2, 1]],
    ["Quarterfinal 3", 1, [2, 0]]
  ]
};
const ALL_RESULTS: PlannedBracketOptions["results"] = [
  ["Play-in", 1, [2, 1]],
  ["Quarterfinal 1", 1, [2, 0]],
  ["Quarterfinal 2", 2, [1, 2]],
  ["Quarterfinal 3", 1, [2, 0]],
  ["Quarterfinal 4", 1, [2, 0]],
  ["Semifinal 1", 1, [2, 0]],
  ["Semifinal 2", 1, [2, 1]],
  ["5th Place Semifinal 1", 2, [0, 2]],
  ["5th Place Semifinal 2", 1, [2, 0]],
  ["Championship", 1, [2, 1]],
  ["3rd Place", 1, [2, 0]],
  ["5th Place", 1, [2, 0]],
  ["7th Place", 1, [2, 0]]
];

type Envelope = ReturnType<typeof plannedBracketEnvelope>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" }, status });
}

function refusal(status: number, code: string, message: string): Response {
  return jsonResponse({ error: { code, message } }, status);
}

// An answer the test gives when it chooses. release waits until its body is read, and act then runs all that follows, so
// a check that nothing changed comes after the moment it would have.
function held() {
  let give: (answer: Response) => void = () => undefined;
  const answer = new Promise<Response>((resolve) => {
    give = resolve;
  });
  const release = (response: Response) =>
    act(
      () =>
        new Promise<void>((isRead) => {
          const readBody = response.json.bind(response);
          response.json = async () => {
            const body: unknown = await readBody();
            isRead();
            return body;
          };
          give(response);
        })
    );
  return { answer: () => answer, release };
}

function seasonEnvelope(role: "commissioner" | "member" | null, phase: string, status: string) {
  return {
    season: {
      id: "season-1",
      name: "Friday Sealed",
      status,
      selected_set: { id: "set-1", code: "fdn", name: "Foundations" },
      selected_set_id: "set-1",
      secondary_selected_set: null,
      secondary_selected_set_id: null,
      season_start_date: "2026-06-06",
      week_start_day: "saturday",
      business_timezone: "America/New_York",
      season_end_date: "2026-08-29",
      playoff_start_date: "2026-09-05",
      playoff_end_date: "2026-10-02",
      playoff_slots: 9,
      participant_limit: 9,
      deck_minimum_size: 40,
      initial_pack_count: 6,
      season_pack_count: 15,
      secondary_season_pack_count: 0,
      include_commissioner_as_member: true,
      max_copies_per_card: null,
      active_participant_count: 9,
      pending_invite_count: 0,
      current_user_role: role,
      user_is_participant: role !== null,
      user_has_pending_invite: false,
      lifecycle_phase: phase,
      can_publish: false,
      publish_blockers: [],
      can_archive: false,
      auto_archive_due_at: null
    }
  };
}

function signedInUser() {
  return {
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: "Planeswalker",
      email_verified: true,
      disabled: false,
      global_roles: ["user"],
      permissions: [],
      timezone: null
    }
  };
}

function standingsEnvelope(size: number, options: PlannedBracketOptions) {
  const { standings } = plannedSnapshotEnvelope(size, options).regular_season_snapshot;
  return {
    standings: standings.map(({ display_name, user_id, username, ...row }) => ({
      ...row,
      member: { id: user_id, username, display_name, avatar_url: null }
    }))
  };
}

function entryResult(matchId: string, entrantId: string, winnerId: string, games: [number, number]) {
  return {
    locked_reason: null,
    player_one: null,
    player_two: null,
    result: {
      id: `result-${matchId}`,
      match_id: matchId,
      status: "pending",
      winner_user_id: null,
      player_one_game_wins: null,
      player_two_game_wins: null,
      attempt_number: 1,
      auto_confirm_at: null,
      resolved_by_user_id: null,
      resolved_at: null,
      resolution_source: null,
      submissions: [
        {
          id: `submission-${matchId}`,
          user_id: entrantId,
          kind: "entry",
          winner_user_id: winnerId,
          player_one_game_wins: games[0],
          player_two_game_wins: games[1],
          note: null,
          season_deck_id: null,
          season_deck_name: null,
          has_deck: false,
          submitted_deck: null,
          submitted_at: "2026-09-14T12:00:00Z",
          updated_at: "2026-09-14T12:00:00Z"
        }
      ]
    }
  };
}

interface PageOptions {
  bracket?: Envelope | (() => Promise<Response> | Response);
  options?: PlannedBracketOptions;
  path?: string;
  phase?: string;
  results?: Record<string, unknown>;
  role?: "commissioner" | "member" | null;
  season?: () => Response;
  size?: number;
  snapshot?: () => Promise<Response> | Response;
  status?: string;
}

// Every answer by its address, so a page that reads one thing more or in another order changes no test.
function renderPage({
  bracket,
  options = ROUND_TWO,
  path = BRACKET_PATH,
  phase = "playoffs_active",
  results = {},
  role = "member",
  season,
  size = 9,
  snapshot,
  status = "active"
}: PageOptions = {}) {
  const envelope = bracket ?? plannedBracketEnvelope(size, options);
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost").pathname.replace("/api/v1", "");
    if (url === "/auth/me") {
      return jsonResponse(signedInUser());
    }
    if (url === "/seasons/season-1") {
      return season ? season() : jsonResponse(seasonEnvelope(role, phase, status));
    }
    if (url === "/seasons/season-1/participants") {
      return jsonResponse(plannedParticipantsResponse(size, options));
    }
    if (url === "/seasons/season-1/playoffs/bracket-1/regular-season") {
      return snapshot ? snapshot() : jsonResponse(plannedSnapshotEnvelope(size, options));
    }
    if (url === "/seasons/season-1/playoffs/bracket-1" || url === "/seasons/season-1/playoffs") {
      return typeof envelope === "function" ? envelope() : jsonResponse(envelope);
    }
    if (url === "/seasons/season-1/standings") {
      return jsonResponse(standingsEnvelope(size, options));
    }
    const matchId = /^\/seasons\/season-1\/matches\/([^/]+)\/result$/.exec(url)?.[1];
    if (matchId && results[matchId]) {
      return jsonResponse(results[matchId]);
    }
    return refusal(404, "not_found", "Not found.");
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const view = render(
    <MemoryDataRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
  const reads = () => fetchMock.mock.calls.map(([input]) => new URL(String(input), "http://localhost").pathname);
  return { ...view, reads };
}

function onPhone(): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    addEventListener: () => undefined,
    matches: query === "(max-width: 768px)",
    media: query,
    removeEventListener: () => undefined
  }));
}

// A narrow no-break space comes before AM and PM.
function text(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}

function matchOf(envelope: Envelope, label: string) {
  return envelope.playoff_bracket.matches.find((match) => match.label === label) as Record<string, unknown>;
}

async function box(name: string): Promise<HTMLElement> {
  return screen.findByRole("article", { name });
}

function panel(name: string): HTMLElement {
  return screen.getByRole("region", { name });
}

function rowTexts(list: HTMLElement): string[] {
  return within(list)
    .getAllByRole("listitem")
    .map((item) => Array.from(item.children, text).join(" | "));
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(ROUND_TWO_NOW), toFake: ["Date"] });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("playoff page band and tabs (#746)", () => {
  it("names the round, its dates and the players in the season's band, with the way back", async () => {
    renderPage();
    const band = await screen.findByRole("region", { name: "Friday Sealed" });
    expect(shownText(band.querySelector(".psl-season-band-facts") as Element, { height: 900, width: 1440 })).toBe(
      "Playoffs · Round 2 of 4, Quarterfinals · Sep 12 – Sep 18 · 9 players"
    );
    expect(shownText(band.querySelector(".psl-season-band-facts") as Element, PHONE_VIEWPORT)).toBe(
      "Playoffs · Round 2 of 4"
    );
    expect(text(band.querySelector(".psl-season-stage") as Element)).toBe("Playoffs");
    const back = within(band).getByRole("link", { name: "Season overview" });
    expect(back.getAttribute("href")).toBe("/seasons/season-1");
    expect(back.className).toBe("button");
  });

  it("switches between Bracket and Regular season without loading the season again", async () => {
    const { reads } = renderPage();
    const tabs = await screen.findByRole("navigation", { name: "Playoffs" });
    const tab = (name: string) => within(tabs).getByRole("link", { name });
    await screen.findByRole("heading", { name: "Playoff bracket" });
    expect(tab("Bracket").getAttribute("aria-current")).toBe("page");
    expect(tab("Regular season").getAttribute("aria-current")).toBeNull();

    fireEvent.click(tab("Regular season"));
    expect(await screen.findByRole("heading", { name: "Final standings" })).toBeTruthy();
    expect(tab("Regular season").getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("heading", { name: "Playoff bracket" })).toBeNull();

    fireEvent.click(tab("Bracket"));
    expect(await screen.findByRole("heading", { name: "Playoff bracket" })).toBeTruthy();
    for (const read of ["", "/participants", "/playoffs/bracket-1"]) {
      expect(reads().filter((path) => path === `/api/v1/seasons/season-1${read}`)).toHaveLength(1);
    }
  });

  it("keeps the band and the tabs while the page loads and when it can't load", async () => {
    const failed = held();
    let bracket = failed.answer;
    renderPage({ bracket: () => bracket() });
    expect(await screen.findByText("Loading the playoffs…")).toBeTruthy();
    expect(document.querySelectorAll(".psl-playoff-loading > .psl-skeleton")).toHaveLength(4);
    // As tall as the loaded band, so nothing below it moves.
    const placeholder = document.querySelector(".psl-season-band") as Element;
    expect(browserCascadedValue(placeholder, "min-height")).toBe("83px");
    expect(browserCascadedValue(placeholder, "min-height", [], PHONE_VIEWPORT)).toBe("72px");
    expect(screen.getByRole("link", { name: "Bracket" })).toBeTruthy();

    await failed.release(refusal(503, "unavailable", ""));
    const alert = await screen.findByRole("alert");
    expect(text(alert)).toContain("We couldn't load the playoffs.");
    expect(screen.getByRole("region", { name: "Friday Sealed" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Bracket" })).toBeTruthy();
    expect(within(alert).getByRole("link", { name: "Back to season" }).className).toBe("button is-small");

    bracket = async () => jsonResponse(plannedBracketEnvelope(9, ROUND_TWO));
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Playoff bracket" })).toBeTruthy();
  });

  it.each([
    ["the season's own refusal", () => refusal(404, "season_not_found", "Season not found."), undefined],
    ["the bracket's refusal", undefined, () => refusal(403, "playoff_permission_denied", "Season membership is required.")]
  ])("tells someone outside the season who can see its playoffs, on %s", async (_, season, bracket) => {
    renderPage({ bracket, role: null, season });
    const notice = await screen.findByText("Only this season's players can see its playoffs.");
    const strip = notice.parentElement as HTMLElement;
    expect(within(strip).getByRole("link", { name: "Home" }).getAttribute("href")).toBe("/home");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByText("Season not found.")).toBeNull();
    expect(screen.queryByText("Friday Sealed", { selector: ".psl-season-band-name" })).toBeNull();
  });

  it("tells a player the bracket isn't out yet, with its format", async () => {
    renderPage({
      bracket: () => refusal(403, "playoff_not_published", "The playoff bracket is not published yet."),
      phase: "ready_for_playoffs"
    });
    const notice = await screen.findByRole("region", { name: "The bracket isn't out yet" });
    expect(text(notice)).toBe(
      "PlayoffsThe bracket isn't out yetAll players make the playoffs. With 9 players: play-in 8 vs 9, then an 8-player bracket. You'll get a notification when it's published."
    );
    expect(screen.queryByRole("link", { name: "Regular season" })).toBeNull();
    expect(screen.getByRole("link", { name: "Bracket" })).toBeTruthy();
  });
});

describe("your next match (#746)", () => {
  it("says what a win and a loss lead to while the opponent is open", async () => {
    renderPage();
    const card = await screen.findByRole("region", { name: "Your next match" });
    expect(text(card.querySelector(".psl-playoff-next-title") as Element)).toBe("Semifinal 2");
    const lines = card.querySelector(".psl-playoff-next-text") as HTMLElement;
    expect(lines.innerHTML.split("<br>")).toEqual([
      "Round 3 · Sep 19 – Sep 25",
      "vs the winner of Player 3 and Player 6 (Quarterfinal 4)"
    ]);
    expect(Array.from(card.querySelectorAll("dt, dd"), text)).toEqual([
      "Win",
      "Championship, Round 4",
      "Lose",
      "3rd Place, Round 4"
    ]);
    // A match has its page once both players are known.
    expect(within(card).queryByRole("link")).toBeNull();
  });

  it("names a known opponent and opens the match", async () => {
    renderPage({
      options: { ...ROUND_TWO, results: [...(ROUND_TWO.results ?? []), ["Quarterfinal 4", 1, [2, 0]]] }
    });
    const card = await screen.findByRole("region", { name: "Your next match" });
    expect(text(card.querySelector(".psl-playoff-next-text") as Element)).toContain("vs Player 3");
    expect(within(card).getByRole("link", { name: "Open match" }).getAttribute("href")).toBe(
      "/seasons/season-1/matches/match-7"
    );
  });

  it("tells a player out of the title race what they still play for, in one line", async () => {
    renderPage({ options: { ...ROUND_TWO, seedUserIds: { 7: "user-1" } } });
    const card = await screen.findByRole("region", { name: "Your next match" });
    expect(text(card.querySelector(".psl-playoff-next-title") as Element)).toBe("5th Place Semifinal 2");
    expect(text(card.querySelector(".psl-playoff-next-text") as Element)).toBe(
      "Round 3 · Sep 19 – Sep 25 · Planeswalker vs the loser of Quarterfinal 4"
    );
    expect(Array.from(card.querySelectorAll("dd"), text)).toEqual(["5th Place, Round 4", "7th Place, Round 4"]);
  });

  const openRound: PlannedBracketOptions = { ...SEEDS, results: [["Play-in", 1, [2, 1]]] };

  function thisRound(change: Record<string, unknown>): Envelope {
    const envelope = plannedBracketEnvelope(9, openRound);
    Object.assign(matchOf(envelope, "Quarterfinal 3"), change);
    return envelope;
  }

  it.each([
    ["no agreed time", {}, "Time not set", "Agree a time", true],
    [
      "a time to come",
      { agreed_match_date: "2026-09-16", agreed_match_time_at: "2026-09-17T00:00:00Z" },
      "Wed, Sep 16, 8:00 PM EDT",
      "Open match",
      false
    ],
    [
      "a time that passed",
      { agreed_match_date: "2026-09-14", agreed_match_time_at: "2026-09-15T00:00:00Z" },
      "Mon, Sep 14, 8:00 PM EDT",
      "Enter the result",
      true
    ],
    ["a dispute", { result_status: "dispute" }, "Disputed", "Open match", false]
  ])("gives this round's match its next step with %s", async (_, change, status, step, isDue) => {
    renderPage({ bracket: thisRound(change), options: openRound });
    const card = await screen.findByRole("region", { name: "Your match this round" });
    expect(text(card.querySelector(".psl-playoff-next-title") as Element)).toBe("Quarterfinal 3 · vs Player 7");
    expect(text(card.querySelector(".psl-season-status") as Element)).toBe(status);
    const link = within(card).getByRole("link", { name: step });
    expect(link.getAttribute("href")).toBe("/seasons/season-1/matches/match-4");
    expect(link.classList.contains("is-primary")).toBe(isDue);
  });

  it("asks for an answer to the opponent's entry, with its score", async () => {
    renderPage({
      bracket: thisRound({ result_status: "entered" }),
      options: openRound,
      results: { "match-4": entryResult("match-4", "player-7", "user-1", [2, 0]) }
    });
    const chip = await screen.findByText("Player 7 entered 2–0 for you");
    const card = screen.getByRole("region", { name: "Your match this round" });
    expect(card.contains(chip)).toBe(true);
    expect(text(card.querySelector(".psl-playoff-next-text") as Element)).toBe(
      "Player 7 entered 2–0 for you · Confirm or dispute it on the match page"
    );
    expect(within(card).getByRole("link", { name: "Confirm or dispute" }).classList.contains("is-primary")).toBe(true);
    expect(within(await box("Quarterfinal 3")).getByText("Your answer")).toBeTruthy();
  });

  it("waits for the opponent after the viewer's own entry", async () => {
    renderPage({
      bracket: thisRound({ result_status: "entered" }),
      options: openRound,
      results: { "match-4": entryResult("match-4", "user-1", "user-1", [2, 0]) }
    });
    expect(await screen.findAllByText("Waiting for Player 7")).toHaveLength(2);
    expect(within(panel("Your match this round")).getByRole("link", { name: "Open match" })).toBeTruthy();
  });

  it("shows the final score of the last match a player had, and no card once its round is over", async () => {
    const lost: PlannedBracketOptions = { ...SEEDS, results: [["Play-in", 1, [2, 1]]], seedUserIds: { 9: "user-1" } };
    vi.setSystemTime(new Date("2026-09-08T16:00:00Z"));
    const { unmount } = renderPage({ options: lost });
    const card = await screen.findByRole("region", { name: "Your match this round" });
    expect(text(card)).toContain("Player 8 won 2–1");
    unmount();

    vi.setSystemTime(new Date(ROUND_TWO_NOW));
    renderPage({ options: lost });
    await screen.findByRole("heading", { name: "Playoff bracket" });
    expect(document.querySelector(".psl-playoff-next")).toBeNull();
    expect(document.querySelector(".psl-playoff-top")?.classList.contains("is-two")).toBe(true);
  });
});

describe("placements and seeds (#746)", () => {
  it("lists every place, filled as it's decided", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Final placements" });
    expect(rowTexts(panel("Final placements"))).toEqual([
      "Champion | Championship winner | Round 4",
      "Runner-up | Championship loser | Round 4",
      "3rd | 3rd Place winner | Round 4",
      "4th – 8th | 3rd, 5th and 7th Place | Round 4",
      "9th | Player 9 | Decided"
    ]);
  });

  it("names the play-in's loser's place before the play-in", async () => {
    renderPage({ options: SEEDS });
    await screen.findByRole("heading", { name: "Final placements" });
    expect(rowTexts(panel("Final placements")).at(-1)).toBe("9th | Play-in loser | Round 1");
  });

  it("puts each seed's regular-season record beside it", async () => {
    renderPage();
    await screen.findByText("8–0");
    const seeds = panel("Seeds");
    expect(rowTexts(seeds).slice(0, 3)).toEqual(["1 | Player 1 | 8–0", "2 | Planeswalker | 7–1", "3 | Player 3 | 6–2"]);
    expect(rowTexts(seeds)).toHaveLength(9);
    expect(text(seeds)).toContain("Regular-season record");
  });

  it("still lists the seeds when the records can't load", async () => {
    const records = held();
    renderPage({ snapshot: records.answer });
    await screen.findByRole("heading", { name: "Seeds" });
    await records.release(refusal(503, "unavailable", ""));
    expect(rowTexts(panel("Seeds"))[0]).toBe("1 | Player 1 | ");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the bracket (#746)", () => {
  it("opens from the Championship to both sides, with the round names in one row", async () => {
    renderPage();
    await box("Championship");
    const heads = Array.from(document.querySelectorAll(".psl-playoff-tier-heads"), (row) =>
      Array.from(row.children, (head) => Array.from(head.children, text).join(" | "))
    );
    expect(heads).toEqual([
      [
        "Quarterfinals | Sep 12 – Sep 18 · now",
        "Semifinals | Sep 19 – Sep 25",
        "Championship | Sep 26 – Oct 2",
        "Semifinals | Sep 19 – Sep 25",
        "Quarterfinals | Sep 12 – Sep 18 · now"
      ],
      ["", "Play-in | Sep 5 – Sep 11", "3rd Place | Sep 26 – Oct 2", "9th Place | Decided", ""],
      [
        "",
        "5th Place Semifinals | Sep 19 – Sep 25",
        "5th and 7th Place | Sep 26 – Oct 2",
        "5th Place Semifinals | Sep 19 – Sep 25",
        ""
      ]
    ]);
    expect(Array.from(document.querySelectorAll(".psl-playoff-tier-heads .is-now b"), text)).toEqual([
      "Quarterfinals",
      "Quarterfinals"
    ]);
    const place = document.querySelector(".psl-playoff-place") as HTMLElement;
    expect(Array.from(place.children, text)).toEqual(["9th Place", "Player 9", "Lost the play-in"]);
  });

  it("shows both players with their seeds and games won, the winner marked, and names each open slot", async () => {
    renderPage();
    const played = await box("Quarterfinal 3");
    const rows = (match: HTMLElement) => Array.from(match.querySelectorAll(".psl-playoff-box-row"));
    expect(rows(played).map((row) => shownText(row, { height: 900, width: 1440 }))).toEqual(["2Planeswalker2", "7Player 70"]);
    expect(rows(played).map((row) => row.className)).toEqual([
      "psl-playoff-box-row is-winner",
      "psl-playoff-box-row is-loser"
    ]);
    expect(text(rows(played)[0])).toContain("Planeswalker won");
    expect(played.classList.contains("is-mine")).toBe(true);
    // The gold edge marks your match; its words are for screen readers only, as the mockup draws no tag.
    expect(within(played).getByText("Your match").className).toBe("is-sr-only");
    expect(within(played).getByText("Final").className).toBe("psl-season-status is-done");

    expect(rows(await box("Semifinal 1")).map(text)).toEqual(["Winner of Quarterfinal 1", "Winner of Quarterfinal 2"]);
    expect(rows(await box("3rd Place")).map(text)).toEqual(["Loser of Semifinal 1", "Loser of Semifinal 2"]);
    expect(text((await box("3rd Place")).querySelector(".psl-playoff-box-foot") as Element)).toBe(
      "Winner: 3rd · Loser: 4th"
    );
    expect(within(await box("Championship")).getByText("Winner: Champion · Loser: Runner-up")).toBeTruthy();
    const crown = document.querySelector(".psl-playoff-crown") as Element;
    expect([crown.querySelector("svg")?.getAttribute("width"), browserCascadedValue(crown, "text-align")]).toEqual(["16", "center"]);
    expect(within(await box("Play-in")).getByText("Player 8 to Quarterfinal 1")).toBeTruthy();
    expect((await box("Semifinal 1")).querySelector(".psl-playoff-box-foot")).toBeNull();
  });

  it("says where every match stands, without who a result waits for in someone else's match", async () => {
    const envelope = plannedBracketEnvelope(9, ROUND_TWO);
    Object.assign(matchOf(envelope, "Quarterfinal 1"), {
      agreed_match_date: "2026-09-16",
      agreed_match_time_at: "2026-09-17T00:00:00Z"
    });
    Object.assign(matchOf(envelope, "Quarterfinal 2"), { result_status: "entered" });
    const { reads } = renderPage({ bracket: envelope });
    expect(text((await box("Quarterfinal 1")).querySelector(".psl-season-status") as Element)).toBe("Sep 16 · 8:00 PM");
    expect(within(await box("Quarterfinal 2")).getByText("Awaiting confirmation")).toBeTruthy();
    expect(within(await box("Quarterfinal 4")).getByText("Time not set").className).toBe("psl-season-status");
    // The seeds' records are asked for along with the results, so by now a read of this one would show.
    await screen.findByText("8–0");
    expect(reads().some((path) => path.endsWith("/matches/match-3/result"))).toBe(false);
  });

  it("names who a result waits for to a commissioner", async () => {
    const envelope = plannedBracketEnvelope(9, ROUND_TWO);
    Object.assign(matchOf(envelope, "Quarterfinal 2"), { result_status: "entered" });
    renderPage({
      bracket: envelope,
      results: { "match-3": entryResult("match-3", "player-5", "player-5", [1, 2]) },
      role: "commissioner"
    });
    expect(await screen.findByText("Waiting for Player 4")).toBeTruthy();
    expect((await box("Quarterfinal 2")).contains(screen.getByText("Waiting for Player 4"))).toBe(true);
    // The entered score isn't final, so the box doesn't show it.
    expect(Array.from((await box("Quarterfinal 2")).querySelectorAll(".psl-playoff-box-games"), text)).toEqual(["", ""]);
  });

  it("opens a match's page from its whole box once both players are known", async () => {
    renderPage();
    const link = within(await box("Quarterfinal 1")).getByRole("link", { name: "Open playoff match Player 1 vs Player 8" });
    expect(link.getAttribute("href")).toBe("/seasons/season-1/matches/match-2");
    expect(browserCascadedValue(link, "position", ["::after"])).toBe("absolute");
    expect(browserCascadedValue(link, "inset", ["::after"])).toBe("0");
    expect(within(await box("Semifinal 1")).queryByRole("link")).toBeNull();
  });

  it("keeps the first-round bye line above the bracket", async () => {
    renderPage({ options: { firstRoundStart: "2026-09-05" }, size: 6 });
    expect(await screen.findByText("Seeds 1 and 2 have first-round byes.")).toBeTruthy();
  });

  it.each([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17])("draws every match of a %i-player bracket once", async (size) => {
    const envelope = plannedBracketEnvelope(size, { firstRoundStart: "2026-09-05" });
    renderPage({ bracket: envelope, options: { firstRoundStart: "2026-09-05" }, size });
    await box("Championship");
    const shown = within(panel("Playoff bracket"))
      .getAllByRole("article")
      .map((match) => text(match.querySelector("h3") as Element));
    expect([...shown].sort()).toEqual(envelope.playoff_bracket.matches.map((match) => match.label).sort());
  });
});

// The app's controls are at least 36px tall; the mockup draws these at their own heights.
describe("the mockup's control sizes (#746)", () => {
  it("draws the seed selects at 32px", async () => {
    renderPage({ options: { firstRoundStart: "2026-09-05", status: "draft" }, role: "commissioner" });
    const select = await screen.findByLabelText("Seed 1 player");
    expect(browserCascadedValue(select, "min-block-size")).toBe("2rem");
  });

  it("draws the phone's round switcher at 30px", async () => {
    onPhone();
    renderPage();
    const button = await screen.findByRole("button", { name: "Quarters" });
    expect(browserCascadedValue(button, "min-block-size", [], PHONE_VIEWPORT)).toBe("1.875rem");
  });

  it("fits the seed selects to a phone's table", async () => {
    renderPage({ options: { firstRoundStart: "2026-09-05", status: "draft" }, role: "commissioner" });
    const select = await screen.findByLabelText("Seed 1 player");
    expect(browserCascadedValue(select, "width")).toBe("230px");
    expect(browserCascadedValue(select, "width", [], PHONE_VIEWPORT)).toBe("100%");
  });

  it("wraps a long open slot in a 17-player bracket's narrow boxes instead of cutting its number", async () => {
    renderPage({ options: { firstRoundStart: "2026-09-05" }, size: 17 });
    const slot = within(await box("9th Place Semifinal 1")).getByText("Winner of 9th Place Quarterfinal 1");
    expect(browserCascadedValue(slot, "white-space")).toBe("normal");
    expect(browserCascadedValue(within(await box("First Round 1")).getByText("Player 1"), "white-space")).toBe("nowrap");
  });

  it.each([2, 3])("leaves room for the crown over a %i-player Championship", async (size) => {
    renderPage({ options: { firstRoundStart: "2026-09-05" }, size });
    const crown = (await box("Championship")).closest(".psl-playoff-tier-body") as Element;
    expect(browserCascadedValue(crown, "min-height")).toContain("190px");
  });
});

describe("a finished season's playoffs (#746)", () => {
  const finished: PlannedBracketOptions = { ...SEEDS, results: ALL_RESULTS, status: "finalized" };

  it("crowns the champion over every place", async () => {
    renderPage({ options: finished, phase: "completed", status: "completed" });
    const champion = await screen.findByRole("region", { name: "Player 1 is the Friday Sealed champion" });
    expect(shownText(champion, { height: 900, width: 1440 })).toBe(
      "Player 1 is the Friday Sealed championBeat Planeswalker 2–1 in the Championship · Season finalized Oct 3"
    );
    expect(rowTexts(panel("Final placements"))).toEqual([
      "Champion | Player 1 | Seed 1",
      "Runner-up | Planeswalker | Seed 2",
      "3rd | Player 5 | Seed 5",
      "4th – 9th | Player 3, Player 4, Player 7, Player 8, Player 6, Player 9 | "
    ]);
    expect(document.querySelector(".psl-playoff-next")).toBeNull();
    const band = screen.getByRole("region", { name: "Friday Sealed" });
    expect(shownText(band.querySelector(".psl-season-band-facts") as Element, { height: 900, width: 1440 })).toBe(
      "Complete · Finalized Oct 3 · 9 players"
    );
    expect(text(band.querySelector(".psl-season-stage") as Element)).toBe("Completed");
    // Archiving is the commissioners' and admins' step.
    expect(screen.queryByText("Next: archive the season in the Commissioner portal")).toBeNull();
  });

  it("puts the champion and each place first on a phone, over the rounds", async () => {
    onPhone();
    renderPage({ options: finished, phase: "completed", status: "completed" });
    const champion = await screen.findByRole("region", { name: /is the .*champion/ });
    expect(shownText(champion, PHONE_VIEWPORT)).toBe("Player 1 is the championBeat Planeswalker 2–1");
    const places = panel("Final placements");
    expect(rowTexts(places).slice(0, 4)).toEqual([
      "Champion | Player 1 | ",
      "Runner-up | Planeswalker | ",
      "3rd | Player 5 | ",
      "4th | Player 3 | "
    ]);
    expect(rowTexts(places)).toHaveLength(9);
    const rounds = screen.getByRole("group", { name: "Rounds" });
    expect(places.compareDocumentPosition(rounds) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("the playoff page on a phone (#746)", () => {
  it("shows the next match first, then this week's round, with a switcher over the rounds", async () => {
    onPhone();
    renderPage();
    const card = await screen.findByRole("region", { name: "Your next match" });
    expect(text(card.querySelector(".psl-playoff-next-text") as Element)).toBe(
      "Round 3 · Sep 19 – Sep 25 · vs the winner of Player 3 and Player 6"
    );
    expect(card.querySelector("dl")).toBeNull();
    const rounds = screen.getByRole("group", { name: "Rounds" });
    expect(card.compareDocumentPosition(rounds) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const pressed = () =>
      within(rounds)
        .getAllByRole("button")
        .map((button) => `${text(button)}${button.getAttribute("aria-pressed") === "true" ? "*" : ""}`);
    expect(pressed()).toEqual(["Play-in", "Quarters*", "Semis", "Final", "Places"]);
    const labels = () => screen.getAllByRole("article").map((match) => text(match.querySelector("h3") as Element));
    expect(labels()).toEqual(["Quarterfinal 1", "Quarterfinal 2", "Quarterfinal 3", "Quarterfinal 4"]);

    fireEvent.click(within(rounds).getByRole("button", { name: "Places" }));
    expect(pressed()).toEqual(["Play-in", "Quarters", "Semis", "Final", "Places*"]);
    expect(labels()).toEqual(["5th Place Semifinal 1", "5th Place Semifinal 2", "3rd Place", "5th Place", "7th Place"]);
  });

  it("writes a match's weekday and its Open link in the box", async () => {
    onPhone();
    const envelope = plannedBracketEnvelope(9, ROUND_TWO);
    Object.assign(matchOf(envelope, "Quarterfinal 1"), {
      agreed_match_date: "2026-09-16",
      agreed_match_time_at: "2026-09-17T00:00:00Z"
    });
    renderPage({ bracket: envelope });
    const match = await box("Quarterfinal 1");
    expect(text(match.querySelector(".psl-season-status") as Element)).toBe("Wed, Sep 16 · 8:00 PM");
    expect(shownText(within(match).getByRole("link"), PHONE_VIEWPORT)).toBe("Open ›");
    expect(shownText(within(match).getByRole("link"), { height: 900, width: 1440 })).toBe("");
  });

  it("fits its tables, its band and its panels in 390px", async () => {
    onPhone();
    renderPage({ path: `${BRACKET_PATH}/regular-season` });
    const table = (await screen.findByRole("heading", { name: "Final standings" }))
      .closest("section")
      ?.querySelector("table") as HTMLElement;
    expect(browserCascadedValue(table, "min-width", [], PHONE_VIEWPORT)).toBe("0");
    const header = within(table).getByRole("columnheader", { name: "Game wins" });
    expect(browserCascadedValue(header, "white-space", [], PHONE_VIEWPORT)).toBe("normal");
    const band = screen.getByRole("region", { name: "Friday Sealed" });
    expect(browserCascadedValue(band.querySelector(".psl-season-stage") as Element, "display", [], PHONE_VIEWPORT)).toBe("none");
    expect(browserCascadedValue(band.querySelector(".psl-season-band-actions") as Element, "display", [], PHONE_VIEWPORT)).toBe(
      "none"
    );
    expect(browserCascadedValue(band.querySelector(".psl-season-band-name") as Element, "font-size", [], PHONE_VIEWPORT)).toBe(
      "1.125rem"
    );
  });
});

describe("commissioners on a draft bracket (#746)", () => {
  const draft: PlannedBracketOptions = { ...SEEDS, status: "draft" };

  async function renderDraft() {
    vi.setSystemTime(new Date("2026-09-01T16:00:00Z"));
    const view = renderPage({ options: draft, phase: "ready_for_playoffs", role: "commissioner" });
    await screen.findByRole("heading", { name: "Seed order" });
    return view;
  }

  const seedSelect = (seed: number) => screen.getByRole<HTMLSelectElement>("combobox", { name: `Seed ${seed} player` });
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const reasonOf = (name: string) => text(document.getElementById(button(name).getAttribute("aria-describedby") ?? "") as Element);

  it("shows where the season is in five steps", async () => {
    await renderDraft();
    const steps = within(screen.getByRole("list", { name: "Steps" })).getAllByRole("listitem");
    expect(steps.map((step) => text(step.querySelector("small") as Element))).toEqual([
      "Commissioner portal",
      "Optional",
      "Ends the regular season",
      "Round 1 from Sep 5",
      "When every place is decided"
    ]);
    expect(steps.map((step) => shownText(step.querySelector("b") as Element, { height: 900, width: 1440 }))).toEqual([
      "Generate",
      "Review the seeds",
      "Approve and publish",
      "Play the rounds",
      "Finalize the season"
    ]);
    expect(steps.map((step) => step.className)).toEqual(["is-done", "is-now", "", "", ""]);
    expect(steps[1].getAttribute("aria-current")).toBe("step");
  });

  it("says in the band that players can't see the draft, and hides Regular season", async () => {
    await renderDraft();
    const band = screen.getByRole("region", { name: "Friday Sealed" });
    expect(text(band.querySelector(".psl-season-stage") as Element)).toBe("Draft · players can't see it yet");
    expect(shownText(band.querySelector(".psl-season-band-facts") as Element, { height: 900, width: 1440 })).toBe(
      "Ready for playoffs · Regular season ended Aug 29 · 9 players"
    );
    expect(shownText(band.querySelector(".psl-season-band-facts") as Element, PHONE_VIEWPORT)).toBe(
      "Draft · players can't see it yet"
    );
    expect(screen.queryByRole("link", { name: "Regular season" })).toBeNull();
  });

  // An archived season's draft is never published (#533), so it takes no new seed order or approval (#914).
  it.each([
    ["active", "ready_for_playoffs", true],
    ["archived", "archived", false]
  ] as const)("offers the seed order and approval on an %s season's draft: %s, %s (#914)", async (status, phase, canChange) => {
    vi.setSystemTime(new Date("2026-09-01T16:00:00Z"));
    renderPage({ options: draft, phase, role: "commissioner", status });

    await screen.findByRole("list", { name: "Steps" });
    expect([
      screen.queryByRole("heading", { name: "Seed order" }) !== null,
      screen.queryByRole("button", { name: "Save seed order" }) !== null,
      screen.queryByRole("heading", { name: "Approve and publish" }) !== null,
      screen.queryByRole("button", { name: "Approve playoffs & complete the regular season" }) !== null
    ]).toEqual([canChange, canChange, canChange, canChange]);
  });

  it("takes a regular-season link back to the bracket while it's a draft", async () => {
    renderPage({ options: draft, path: `${BRACKET_PATH}/regular-season`, role: "commissioner" });
    expect(await screen.findByRole("heading", { name: "Seed order" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Bracket" }).getAttribute("aria-current")).toBe("page");
  });

  it("puts each seed's finish from the standings beside its player", async () => {
    await renderDraft();
    await screen.findByText("1st · 8–0 · 24 points");
    const row = seedSelect(2).closest("tr") as HTMLElement;
    expect(Array.from(row.children, (cell) => text(cell)).at(-1)).toBe("2nd · 7–1 · 21 points");
    expect(seedSelect(2).value).toBe("user-1");
  });

  it("names a player picked twice on both rows, and who has no seed", async () => {
    await renderDraft();
    expect(button("Discard changes").disabled).toBe(true);
    fireEvent.change(seedSelect(5), { target: { value: "player-4" } });

    expect(text(document.getElementById(seedSelect(4).getAttribute("aria-describedby") ?? "") as Element)).toBe(
      "Player 4 is picked for seeds 4 and 5."
    );
    expect(text(document.getElementById(seedSelect(5).getAttribute("aria-describedby") ?? "") as Element)).toBe(
      "Pick another player. Player 5 has no seed."
    );
    expect(seedSelect(4).getAttribute("aria-invalid")).toBe("true");
    expect(button("Save seed order").disabled).toBe(true);
    expect(button("Approve playoffs & complete the regular season").disabled).toBe(true);
    expect(reasonOf("Approve playoffs & complete the regular season")).toBe("Save or discard your seed order first.");

    fireEvent.click(button("Discard changes"));
    expect(seedSelect(5).value).toBe("player-5");
    expect(button("Discard changes").disabled).toBe(true);
    expect(button("Save seed order").disabled).toBe(false);
    expect(button("Approve playoffs & complete the regular season").disabled).toBe(false);
  });

  it("names the seed order when leaving would drop it", async () => {
    await renderDraft();
    fireEvent.change(seedSelect(5), { target: { value: "player-4" } });
    fireEvent.click(screen.getByRole("link", { name: "Season overview" }));
    expect(
      await screen.findByText("You have unsaved changes to the seed order. Leave without saving?")
    ).toBeTruthy();
  });

  it("says why the steps after publishing are off, and what approving does", async () => {
    await renderDraft();
    expect(button("Reopen playoff approval").disabled).toBe(true);
    expect(reasonOf("Reopen playoff approval")).toBe("Opens once the bracket is published.");
    expect(button("Finalize season").disabled).toBe(true);
    expect(reasonOf("Finalize season")).toBe("Opens when every place is decided: 5 placement matches left.");
    expect(within(panel("Approve and publish")).getAllByRole("listitem").map(text)).toEqual([
      "Publishes the bracket; players get a notification",
      "Freezes the regular-season standings",
      "You can reopen approval until a playoff result is entered"
    ]);
  });

  it("draws the draft bracket under the seeds, without links to its matches", async () => {
    await renderDraft();
    expect(await box("Quarterfinal 2")).toBeTruthy();
    expect(within(panel("Playoff bracket")).queryByRole("link")).toBeNull();
    expect(document.querySelector(".psl-playoff-top")).toBeNull();
  });
});

describe("commissioners after publishing (#746)", () => {
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const reasonOf = (name: string) => text(document.getElementById(button(name).getAttribute("aria-describedby") ?? "") as Element);

  it("says why Reopen and Finalize are off", async () => {
    const envelope = plannedBracketEnvelope(9, ROUND_TWO);
    Object.assign(envelope.playoff_bracket, { result_activity_started: true });
    renderPage({ bracket: envelope, role: "commissioner" });
    await screen.findByRole("heading", { name: "After publishing" });
    expect(reasonOf("Reopen playoff approval")).toBe("A playoff result is recorded, so approval can't be reopened.");
    expect(reasonOf("Finalize season")).toBe("Opens when every place is decided: 4 placement matches left.");
    const steps = within(screen.getByRole("list", { name: "Steps" })).getAllByRole("listitem");
    expect(steps.map((step) => step.className)).toEqual(["is-done", "is-done", "is-done", "is-now", ""]);
    expect(text(steps[3].querySelector("small") as Element)).toBe("Round 2 of 4");
    expect(screen.queryByRole("heading", { name: "Seed order" })).toBeNull();
  });

  // An archived season is frozen (#533): the server refuses Reopen and Finalize on it (#914).
  it.each([
    ["active", "playoffs_active", true],
    ["archived", "archived", false]
  ] as const)("offers Reopen and Finalize on an %s season's published bracket: %s, %s (#914)", async (status, phase, canChange) => {
    renderPage({ phase, role: "commissioner", status });

    await screen.findByRole("list", { name: "Steps" });
    expect([
      screen.queryByRole("heading", { name: "After publishing" }) !== null,
      screen.queryByRole("button", { name: "Reopen playoff approval" }) !== null,
      screen.queryByRole("button", { name: "Finalize season" }) !== null
    ]).toEqual([canChange, canChange, canChange]);
  });

  it("points a commissioner to archiving once finalized", async () => {
    renderPage({
      options: { ...SEEDS, results: ALL_RESULTS, status: "finalized" },
      phase: "completed",
      role: "commissioner",
      status: "completed"
    });
    expect(await screen.findByText("Next: archive the season in the Commissioner portal")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Finalize season" })).toBeNull();
  });
});

describe("the Regular season tab (#746)", () => {
  function withMatches() {
    const envelope = plannedSnapshotEnvelope(9, SEEDS);
    const match = (id: string, round: number, change: Record<string, unknown>) => ({
      id,
      round_number: round,
      round_label: `Round ${round}`,
      status: "completed",
      is_bye: false,
      agreed_match_time_at: null,
      agreed_match_date: null,
      result_activity_started_at: null,
      resolution_source: null,
      ...change
    });
    envelope.regular_season_snapshot.matches = [
      match("m1", 1, {
        player_one_user_id: "player-1",
        player_one_username: "player1",
        player_two_user_id: "user-1",
        player_two_username: "player2",
        result_status: "confirmed",
        winner_user_id: "user-1",
        winner_username: "player2",
        player_one_game_wins: 1,
        player_two_game_wins: 2
      }),
      match("m2", 2, {
        player_one_user_id: "gone-1",
        player_one_username: "oldname",
        player_two_user_id: "player-3",
        player_two_username: "player3",
        result_status: "confirmed",
        winner_user_id: "gone-1",
        winner_username: "oldname",
        player_one_game_wins: 2,
        player_two_game_wins: 0
      }),
      match("m3", 2, {
        player_one_user_id: "player-4",
        player_one_username: "player4",
        player_two_user_id: "player-5",
        player_two_username: "player5",
        status: "scheduled"
      }),
      match("m4", 2, { bye_user_id: "player-6", bye_username: "player6", is_bye: true })
    ] as never[];
    return envelope;
  }

  it("shows one table with each player's seed, the frozen time and the season's facts under it", async () => {
    renderPage({ path: `${BRACKET_PATH}/regular-season`, snapshot: () => jsonResponse(withMatches()) });
    const heading = await screen.findByRole("heading", { name: "Final standings" });
    const section = heading.closest("section") as HTMLElement;
    expect(text(section.querySelector(".psl-season-panel-note") as Element)).toBe(
      "Frozen Sep 5, 12:03 AM, when the playoffs were approved"
    );
    expect(within(section).getAllByRole("columnheader").map(text)).toEqual([
      "Rank",
      "Player",
      "Record",
      "Points",
      "Game wins",
      "Seed"
    ]);
    const rows = within(section).getAllByRole("row").slice(1);
    expect(Array.from(rows[0].children, text)).toEqual(["1", "Player 1", "8–0", "24", "16", "1"]);
    expect(Array.from(rows[1].children, text)).toEqual(["2", "Planeswalker You", "7–1", "21", "14", "2"]);
    expect(Array.from(section.querySelectorAll("dt, dd"), text)).toEqual([
      "Regular season",
      "Jun 6 – Aug 29",
      "Weeks start",
      "Saturday",
      "Finalized",
      "Sep 5, 12:03 AM"
    ]);
    expect(screen.queryByText("Seed preview")).toBeNull();
  });

  it("keeps Not captured for a season with no finalized time", async () => {
    const envelope = withMatches();
    Object.assign(envelope.regular_season_snapshot.season, { regular_season_finalized_at: null });
    renderPage({ path: `${BRACKET_PATH}/regular-season`, snapshot: () => jsonResponse(envelope) });
    expect(await screen.findByText("Not captured")).toBeTruthy();
  });

  it("shows one week's results at a time, winner first, from the last week", async () => {
    renderPage({ path: `${BRACKET_PATH}/regular-season`, snapshot: () => jsonResponse(withMatches()) });
    await screen.findByRole("heading", { name: "Results by week" });
    const results = panel("Results by week");
    const week = within(results).getByRole<HTMLSelectElement>("combobox", { name: "Week" });
    expect(Array.from(week.options, (option) => option.text)).toEqual(["Week 1", "Week 2"]);
    expect(rowTexts(results)).toEqual([
      "oldname def. Player 3 | 2–0",
      "Player 4 vs Player 5 remained Scheduled",
      "Player 6 had a bye"
    ]);
    const next = within(results).getByRole<HTMLButtonElement>("button", { name: "Next week" });
    expect(next.disabled).toBe(true);
    // The mockup's picker is 36px, the shared control size; the Season page's is 34px.
    expect(browserCascadedValue(next, "min-block-size")).toBe("var(--control-size)");

    fireEvent.click(within(results).getByRole("button", { name: "Previous week" }));
    expect(rowTexts(results)).toEqual(["Planeswalker def. Player 1 | 2–1"]);
  });

  it("keeps the page and offers Try again when the standings can't load", async () => {
    let fail = true;
    renderPage({
      path: `${BRACKET_PATH}/regular-season`,
      snapshot: () => (fail ? refusal(503, "unavailable", "") : jsonResponse(withMatches()))
    });
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("link", { name: "Back to season" })).toBeTruthy();
    fail = false;
    await act(async () => {
      fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    });
    await waitFor(() => expect(screen.getByRole("heading", { name: "Final standings" })).toBeTruthy());
  });
});

function Elsewhere({ to }: { to: string }) {
  return (
    <>
      <Link to={to}>Other season</Link>
      <output aria-label="Address">{useLocation().pathname}</output>
    </>
  );
}

const OTHER_PATH = "/seasons/season-2/playoffs/bracket-2";

// Two brackets the viewer runs, in one app: Friday Sealed's (season-1, bracket-1), and behind a link the one at the
// given address, Monday Sealed's in another season.
function renderSeasons({
  answers = {},
  first,
  second = ROUND_TWO,
  secondLoads = Promise.resolve(),
  to = OTHER_PATH
}: {
  answers?: Record<string, () => Promise<Response> | Response>;
  first: PlannedBracketOptions;
  second?: PlannedBracketOptions;
  secondLoads?: Promise<void>;
  to?: string;
}) {
  const bodiesOf = (options: PlannedBracketOptions): Record<string, unknown> => ({
    "/seasons/season-1": seasonEnvelope("commissioner", "playoffs_active", "active"),
    "/seasons/season-1/participants": plannedParticipantsResponse(9, options),
    "/seasons/season-1/playoffs/bracket-1": plannedBracketEnvelope(9, options),
    "/seasons/season-1/playoffs/bracket-1/regular-season": plannedSnapshotEnvelope(9, options),
    "/seasons/season-1/standings": standingsEnvelope(9, options)
  });
  const [, , seasonId, , playoffId] = to.split("/");
  const firstBodies = bodiesOf(first);
  const secondBodies: Record<string, unknown> = JSON.parse(
    JSON.stringify(bodiesOf(second))
      .replaceAll("season-1", seasonId)
      .replaceAll("bracket-1", playoffId)
      .replaceAll("Friday", seasonId === "season-1" ? "Friday" : "Monday")
  );
  const bodies: Record<string, unknown> = { "/auth/me": signedInUser(), ...firstBodies, ...secondBodies };
  const writes: string[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname.replace("/api/v1", "");
    const isWrite = (init?.method ?? "GET") !== "GET";
    if (isWrite) {
      writes.push(path);
    } else if (path in secondBodies && !(path in firstBodies)) {
      await secondLoads;
    }
    if (answers[path]) {
      return answers[path]();
    }
    return !isWrite && bodies[path] ? jsonResponse(bodies[path]) : refusal(404, "not_found", "Not found.");
  }) as unknown as typeof fetch;
  render(
    <MemoryDataRouter initialEntries={[BRACKET_PATH]}>
      <AppRoutes />
      <Elsewhere to={to} />
    </MemoryDataRouter>
  );
  return { writes };
}

const address = () => screen.getByLabelText("Address").textContent;
const goToOtherSeason = () => fireEvent.click(screen.getByRole("link", { name: "Other season" }));
const enabledButton = async (name: string) => {
  const button = await screen.findByRole<HTMLButtonElement>("button", { name });
  expect(button.disabled).toBe(false);
  return button;
};
const inStep = (name: string) => within(screen.getByRole("dialog")).getByRole("button", { name });

describe("moving from one season's playoffs to another's (#746)", () => {
  const played: PlannedBracketOptions = { ...SEEDS, results: ALL_RESULTS };
  const draft: PlannedBracketOptions = { ...SEEDS, status: "draft" };

  const publishedSteps = ["Finalize season", "Reopen playoff approval"];
  const draftSteps = ["Approve playoffs & complete the regular season", "Save seed order"];

  it.each([
    ["published", "another season's bracket", OTHER_PATH, "Monday Sealed", played, publishedSteps],
    ["draft", "another season's bracket", OTHER_PATH, "Monday Sealed", draft, draftSteps],
    // Only one of the address's two ids changes.
    ["published", "the season's other bracket", "/seasons/season-1/playoffs/bracket-2", "Friday Sealed", played, publishedSteps],
    ["published", "the same id in another season", "/seasons/season-2/playoffs/bracket-1", "Monday Sealed", played, publishedSteps]
  ])("shows the loading page, not a %s bracket's controls, until %s loads", async (_, __, to, season, first, names) => {
    let load: () => void = () => undefined;
    const secondLoads = new Promise<void>((resolve) => {
      load = resolve;
    });
    const { writes } = renderSeasons({ first, secondLoads, to });
    // The open step belongs to the season it names.
    fireEvent.click(await enabledButton(names[0]));
    expect(screen.getByRole("dialog")).toBeTruthy();

    goToOtherSeason();
    await waitFor(() => expect(address()).toBe(to));
    expect(screen.getByText("Loading the playoffs…")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("region", { name: "Friday Sealed" })).toBeNull();
    for (const name of names) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }

    load();
    expect(await screen.findByRole("region", { name: season })).toBeTruthy();
    expect(await box("Quarterfinal 3")).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it("opens the other season's Regular season tab from a draft bracket", async () => {
    renderSeasons({ first: draft, to: `${OTHER_PATH}/regular-season` });
    await screen.findByRole("heading", { name: "Seed order" });
    goToOtherSeason();
    expect(await screen.findByRole("heading", { name: "Final standings" })).toBeTruthy();
    expect(address()).toBe(`${OTHER_PATH}/regular-season`);
  });

  it.each([
    ["succeeds", () => jsonResponse(plannedBracketEnvelope(9, { ...played, status: "finalized" }))],
    ["is refused", () => refusal(422, "playoff_not_complete", "The bracket isn't complete.")]
  ])("leaves the other season's page alone when an action from the last one %s late", async (_, answer) => {
    const finalize = held();
    const { writes } = renderSeasons({
      answers: { "/seasons/season-1/playoffs/finalize": finalize.answer },
      first: played
    });
    fireEvent.click(await enabledButton("Finalize season"));
    expect(screen.getByRole("dialog").textContent).toContain("Finalize Friday Sealed?");
    fireEvent.click(inStep("Finalize season"));
    await waitFor(() => expect(writes).toEqual(["/seasons/season-1/playoffs/finalize"]));

    goToOtherSeason();
    await screen.findByRole("region", { name: "Monday Sealed" });
    await finalize.release(answer());

    expect(address()).toBe(OTHER_PATH);
    expect(screen.getByRole("region", { name: "Monday Sealed" })).toBeTruthy();
    expect(document.querySelector(".psl-playoff-champion")).toBeNull();
    expect(screen.queryByText("Season finalized.")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("still says the bracket is generated after moving to the new one's address", async () => {
    const generated = plannedBracketEnvelope(9, draft);
    generated.playoff_bracket.id = "bracket-3";
    renderSeasons({
      answers: {
        "/seasons/season-1/playoffs/bracket-3": () => jsonResponse(generated),
        "/seasons/season-1/playoffs/generate": () => jsonResponse(generated),
        "/seasons/season-1/playoffs/publish": () =>
          refusal(422, "playoff_seed_order_differs", "The standings now order these players differently.")
      },
      first: draft
    });
    fireEvent.click(await enabledButton("Approve playoffs & complete the regular season"));
    fireEvent.click(inStep("Approve Playoffs & Complete Regular Season"));
    fireEvent.click(await screen.findByRole("button", { name: "Regenerate bracket" }));
    fireEvent.click(await screen.findByRole("button", { name: "Generate again" }));

    expect(await screen.findByText("Playoff bracket generated.")).toBeTruthy();
    // The router moves in a transition, which can render after the message.
    await waitFor(() => expect(address()).toBe("/seasons/season-1/playoffs/bracket-3"));
    expect(await screen.findByRole("heading", { name: "Seed order" })).toBeTruthy();
    expect(screen.getByText("Playoff bracket generated.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a result settled after the bracket was read (#746)", () => {
  const roundTwo: PlannedBracketOptions = { ...SEEDS, results: [["Play-in", 1, [2, 1]]] };
  const WAITING = "Awaiting confirmation";

  // Round 2 with the given result statuses, by match.
  function bracketWith(statuses: Record<string, string>, options = roundTwo): Envelope {
    const envelope = plannedBracketEnvelope(9, options);
    for (const [label, status] of Object.entries(statuses)) {
      matchOf(envelope, label).result_status = status;
    }
    return envelope;
  }

  // Each read of the bracket gets the next answer, and the last one from then on.
  function inTurn(...answers: Array<() => Promise<Response> | Response>) {
    return () => (answers.length > 1 ? (answers.shift() ?? answers[0]) : answers[0])();
  }

  function resultWith(matchId: string, change: Record<string, unknown>) {
    const answer = entryResult(matchId, "player-7", "user-1", [2, 0]);
    Object.assign(answer.result, change);
    return answer;
  }

  const confirmed = { player_one_game_wins: 2, player_two_game_wins: 0, status: "confirmed", winner_user_id: "user-1" };
  const bracketReads = (reads: () => string[]) =>
    reads().filter((path) => path === "/api/v1/seasons/season-1/playoffs/bracket-1").length;
  // Asking again would start with one of these as soon as the last answer is in.
  const seasonReads = (reads: () => string[]) =>
    reads().filter((path) => path.startsWith("/api/v1/seasons/season-1/"));
  const chipIn = (element: HTMLElement) => text(element.querySelector(".psl-season-status") as Element);

  it("reads the bracket again once a result is confirmed, so the card, the box and the next match agree", async () => {
    const again = held();
    const { reads } = renderPage({
      bracket: inTurn(() => jsonResponse(bracketWith({ "Quarterfinal 3": "entered" })), again.answer),
      results: { "match-4": resultWith("match-4", confirmed) }
    });
    await waitFor(() => expect(bracketReads(reads)).toBe(2));
    const asked = seasonReads(reads);
    await again.release(jsonResponse(plannedBracketEnvelope(9, ROUND_TWO)));
    const card = panel("Your next match");
    expect(text(card.querySelector(".psl-playoff-next-title") as Element)).toBe("Semifinal 2");
    expect(chipIn(await box("Quarterfinal 3"))).toBe("Final");
    expect(within(await box("Semifinal 2")).getByText("Planeswalker")).toBeTruthy();
    expect(seasonReads(reads)).toEqual(asked);
  });

  it.each([
    ["is disputed", resultWith("match-4", { status: "disputed" }), "dispute", "Disputed"],
    ["has no entry any more", resultWith("match-4", { submissions: [] }), "tbd", "Time not set"],
    ["is gone", { ...resultWith("match-4", {}), result: null }, "tbd", "Time not set"]
  ])("shows one state on the card and the box when the result %s", async (_, result, status, shown) => {
    const again = held();
    const { reads } = renderPage({
      bracket: inTurn(() => jsonResponse(bracketWith({ "Quarterfinal 3": "entered" })), again.answer),
      results: { "match-4": result }
    });
    await waitFor(() => expect(bracketReads(reads)).toBe(2));
    const asked = seasonReads(reads);
    await again.release(jsonResponse(bracketWith({ "Quarterfinal 3": status })));
    expect(chipIn(panel("Your match this round"))).toBe(shown);
    expect(chipIn(await box("Quarterfinal 3"))).toBe(shown);
    expect(seasonReads(reads)).toEqual(asked);
  });

  it("drops an entry it read before when the bracket read again has settled it", async () => {
    const again = held();
    renderPage({
      bracket: inTurn(
        () => jsonResponse(bracketWith({ "Quarterfinal 2": "entered", "Quarterfinal 3": "entered" })),
        again.answer
      ),
      results: {
        "match-3": resultWith("match-3", { status: "disputed" }),
        "match-4": entryResult("match-4", "player-7", "user-1", [2, 0])
      },
      role: "commissioner"
    });
    expect(await screen.findByText("Player 7 entered 2–0 for you")).toBeTruthy();
    await again.release(jsonResponse(bracketWith({ "Quarterfinal 2": "dispute", "Quarterfinal 3": "dispute" })));
    expect(chipIn(panel("Your match this round"))).toBe("Disputed");
    expect(chipIn(await box("Quarterfinal 3"))).toBe("Disputed");
  });

  it("drops an entry withdrawn since it was read, while the bracket loads again and when that fails", async () => {
    const [second, third] = [held(), held()];
    const results = {
      "match-3": resultWith("match-3", { status: "disputed" }),
      "match-4": entryResult("match-4", "player-7", "user-1", [2, 0])
    };
    const { reads } = renderPage({
      bracket: inTurn(
        () => jsonResponse(bracketWith({ "Quarterfinal 2": "entered", "Quarterfinal 3": "entered" })),
        second.answer,
        third.answer
      ),
      results,
      role: "commissioner"
    });
    expect(await screen.findByText("Player 7 entered 2–0 for you")).toBeTruthy();
    expect(chipIn(await box("Quarterfinal 3"))).toBe("Your answer");
    await waitFor(() => expect(bracketReads(reads)).toBe(2));

    // Quarterfinal 2 is settled, so Quarterfinal 3's result is read again, now without its entry.
    results["match-4"] = resultWith("match-4", { submissions: [] });
    await second.release(jsonResponse(bracketWith({ "Quarterfinal 2": "dispute", "Quarterfinal 3": "entered" })));
    await waitFor(() => expect(bracketReads(reads)).toBe(3));

    const expectNeutral = async () => {
      const card = panel("Your match this round");
      expect(chipIn(card)).toBe(WAITING);
      expect(text(card)).not.toContain("2–0");
      expect(within(card).queryByRole("link", { name: "Confirm or dispute" })).toBeNull();
      expect(chipIn(await box("Quarterfinal 3"))).toBe(WAITING);
      expect(screen.queryByText("Your answer")).toBeNull();
    };
    await expectNeutral();
    const asked = seasonReads(reads);
    await third.release(refusal(503, "unavailable", ""));
    await expectNeutral();
    expect(seasonReads(reads)).toEqual(asked);
  });

  it.each([
    ["still says the result waits", () => jsonResponse(bracketWith({ "Quarterfinal 3": "entered" }))],
    ["can't load", () => refusal(503, "unavailable", "")]
  ])("asks only once, and keeps the page as it was, when the bracket read again %s", async (_, answer) => {
    const again = held();
    const { reads } = renderPage({
      bracket: inTurn(() => jsonResponse(bracketWith({ "Quarterfinal 3": "entered" })), again.answer),
      results: { "match-4": resultWith("match-4", confirmed) }
    });
    await waitFor(() => expect(bracketReads(reads)).toBe(2));
    const asked = seasonReads(reads);
    await again.release(answer());
    expect(seasonReads(reads)).toEqual(asked);
    expect(chipIn(panel("Your match this round"))).toBe(WAITING);
    expect(chipIn(await box("Quarterfinal 3"))).toBe(WAITING);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("doesn't put a bracket read again late on another season's page", async () => {
    const again = held();
    let reads = 0;
    renderSeasons({
      answers: {
        "/seasons/season-1/matches/match-4/result": () => jsonResponse(resultWith("match-4", confirmed)),
        "/seasons/season-1/playoffs/bracket-1": () => {
          reads += 1;
          return reads === 1 ? jsonResponse(bracketWith({ "Quarterfinal 3": "entered" })) : again.answer();
        }
      },
      first: roundTwo,
      second: roundTwo
    });
    await waitFor(() => expect(reads).toBe(2));
    goToOtherSeason();
    await screen.findByRole("region", { name: "Monday Sealed" });
    await again.release(
      jsonResponse(plannedBracketEnvelope(9, { ...SEEDS, results: ALL_RESULTS, status: "finalized" }))
    );
    expect(address()).toBe(OTHER_PATH);
    expect(chipIn(panel("Your match this round"))).toBe("Time not set");
    expect(document.querySelector(".psl-playoff-champion")).toBeNull();
  });
});
