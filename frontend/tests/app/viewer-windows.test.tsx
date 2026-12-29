/// <reference types="node" />

import { readFileSync } from "node:fs";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep } from "../confirmStep";
import { headingProblems } from "../headings";

import { loadCurrentUser, loginUser } from "../../src/api/auth";
import { ApiClientError } from "../../src/api/client";
import {
  listSeasonRulesVersions,
  loadMatchResult,
  loadSeason,
  loadSeasonRulesVersionText,
  loadSeasonStandings,
  type MatchResult,
  type SeasonDetail,
  type StandingRow
} from "../../src/api/seasons";
import { loadSandboxStatus } from "../../src/api/sandbox";
import { loadCompleteCardPool, type CardPoolCard } from "../../src/api/vault";
import {
  announce,
  askOpener,
  openViewerWindow,
  OPENER_REPLY_TIMEOUT_MS,
  useAnnouncements,
  viewerWindowTitle,
  type PslAnnouncement
} from "../../src/app/viewerWindows";
import { AppRoutes } from "../../src/routes/AppRoutes";
import type { CurrentUser } from "../../src/types/auth";
import { jsonResponse, originalFetch, profileDeckEnvelope } from "./vault-test-support";

vi.mock("../../src/api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/api/auth")>()),
  loadCurrentUser: vi.fn(),
  loginUser: vi.fn()
}));

vi.mock("../../src/api/seasons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/api/seasons")>()),
  listSeasonRulesVersions: vi.fn(),
  loadMatchResult: vi.fn(),
  loadSeason: vi.fn(),
  loadSeasonRulesVersionText: vi.fn(),
  loadSeasonStandings: vi.fn()
}));

vi.mock("../../src/api/vault", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/api/vault")>()),
  loadCompleteCardPool: vi.fn()
}));

const PLAYER: CurrentUser = {
  disabled: false,
  displayName: "Planeswalker",
  email: "player@example.test",
  emailVerified: true,
  id: "user-1",
  permissions: [],
  roles: ["user"],
  timezone: null,
  titles: [],
  username: "planeswalker"
};

const SEASON = {
  activeParticipantCount: 8,
  additionalSelectedSets: [] as SeasonDetail["additionalSelectedSets"],
  businessTimezone: "America/New_York",
  deckMinimumSize: 40,
  id: "season-1",
  includedBasicLandFallbackSet: null,
  initialPackCount: 6,
  lifecyclePhase: "regular_season",
  maxCopiesPerCard: null,
  name: "Friday Sealed",
  participantLimit: 8,
  playoffEndDate: "2026-09-12",
  playoffStartDate: "2026-09-05",
  rulesText: "Play **nice**.",
  rulesUpdatedAt: null,
  rulesUpdatedByName: null,
  seasonEndDate: "2026-08-29",
  seasonPackCount: 15,
  seasonStartDate: "2026-06-06",
  secondarySeasonPackCount: 0,
  selectedSet: { code: "fdn", id: "set-1", name: "Foundations" },
  status: "active",
  weekStartDay: "saturday"
} as SeasonDetail;

const BOLT: CardPoolCard = {
  cmc: "1",
  collectorNumber: "141",
  colors: ["R"],
  finishes: ["nonfoil"],
  id: "printing-bolt",
  imageUris: {},
  manaCost: "{R}",
  name: "Lightning Bolt",
  oracleText: "Lightning Bolt deals 3 damage to any target.",
  rarity: "uncommon",
  set: {
    code: "fdn",
    groupCode: null,
    groupName: null,
    iconSvgUri: null,
    id: "set-1",
    name: "Foundations",
    releasedAt: null
  },
  typeLine: "Instant"
};

const MEMBER_STANDING: StandingRow = {
  gameWins: 2,
  matchRecord: "1-0",
  member: { avatarUrl: null, displayName: "Member", id: "user-2", username: "member" },
  powerRanking: "-",
  rank: 1,
  totalPoints: 3
};

const poolEntry = (quantity: number) => ({
  card: BOLT,
  finish: "nonfoil" as const,
  id: "entry-1",
  includedBasicLand: false,
  ownerUserId: "user-2",
  quantity,
  seasonId: "season-1",
  updatedAt: "2026-06-07T20:30:00Z"
});

function matchResult(status: MatchResult["status"]): MatchResult {
  return {
    attemptNumber: 1,
    autoConfirmAt: null,
    id: "result-1",
    matchId: "match-1",
    playerOneGameWins: 2,
    playerTwoGameWins: 1,
    resolutionSource: null,
    resolvedAt: null,
    resolvedByUserId: null,
    status,
    submissions: [
      {
        hasDeck: true,
        id: "submission-2",
        kind: "entry",
        note: null,
        playerOneGameWins: 2,
        playerTwoGameWins: 1,
        seasonDeckId: "deck-2",
        seasonDeckName: "Red Deck",
        submittedAt: "2026-06-07T20:30:00Z",
        submittedDeck: {
          cards: [
            {
              card: { ...BOLT, colorIdentity: ["R"], colors: ["R"], keywords: [], layout: "normal", power: null, toughness: null },
              cardName: "Lightning Bolt",
              cardPrintingId: "printing-bolt",
              collectorNumber: "141",
              setCode: "fdn"
            }
          ],
          currentDeckName: "Red Deck",
          seasonDeckId: "deck-2",
          seasonDeckName: "Red Deck"
        },
        updatedAt: "2026-06-07T20:30:00Z",
        userId: "user-2",
        winnerUserId: "user-2"
      }
    ],
    winnerUserId: "user-2"
  };
}

// No BroadcastChannel, and storage refuses PSL's messages, as a full or denied localStorage does: nothing goes out.
function refuseAnnouncements() {
  vi.stubGlobal("BroadcastChannel", undefined);
  const setItem = Storage.prototype.setItem;
  const refuse = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === "psl") {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      setItem.call(this, key, value);
    });
  onTestFinished(() => refuse.mockRestore());
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

// The page that opened a window (#755): hears every message, and answers the commands and questions sent to it
// ("opener-page") as that page would, or not at all when reply gives null.
function answerAsOpener(reply: (message: Record<string, unknown>) => Record<string, unknown> | null = () => ({})) {
  const channel = new BroadcastChannel("psl");
  const heard = vi.fn();
  channel.onmessage = (event: MessageEvent) => {
    const message = event.data as Record<string, unknown>;
    heard(message);
    const answer = message.pageId === "opener-page" && typeof message.requestId === "string" ? reply(message) : null;
    if (answer) {
      channel.postMessage({ ...answer, from: "opener-page", requestId: message.requestId, type: "opener-reply" });
    }
  };
  onTestFinished(() => channel.close());
  return { channel, heard };
}

// Long enough for a window to give up on a page that never answers.
const NO_ANSWER_WAIT = { timeout: OPENER_REPLY_TIMEOUT_MS + 2000 };

beforeEach(() => {
  vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: PLAYER });
  vi.mocked(loadSeason).mockResolvedValue(SEASON);
  vi.mocked(loadSeasonStandings).mockResolvedValue([MEMBER_STANDING]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("viewer window styles", () => {
  it("lays out a viewer window as a slim PSL header over the viewer", () => {
    const styles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");

    expect(styles).toContain(".psl-viewer-window {\n  display: grid;\n  gap: 1rem;\n}");
    expect(styles).toContain(".psl-viewer-window-header {\n  display: flex;\n  align-items: center;\n  gap: 0.75rem;\n}");
    expect(styles).toContain(".psl-viewer-window-header .title {\n  flex: 1;\n  margin-bottom: 0;\n}");
  });
});

// Only a real viewer address has a viewer's title; the router matches in any case, with or without a trailing slash.
describe("viewerWindowTitle", () => {
  it.each([
    ["/window/seasons/season-1/rules", "Season rules"],
    ["/window/seasons/season-1/rules/versions/version-1", "Rules version"],
    ["/window/seasons/season-1/pools/user-1", "Card pool"],
    ["/window/seasons/season-1/matches/match-1/decks/submission-1", "Deck"],
    ["/window/seasons/season-1/weekly-add/", "Weekly Add"],
    ["/WINDOW/IMPORT", "Import cards"]
  ])("titles %s %s", (path, title) => {
    expect(viewerWindowTitle(path)).toBe(title);
  });

  it.each([
    "/window/nope",
    "/window/import-old",
    "/window/import/extra",
    "/window/old/rules",
    "/window/seasons/season-1/rules/versions",
    "/window/old/pools/user-1",
    "/window/old/decks/submission-1",
    "/window/old/weekly-add"
  ])("titles %s PSL alone", (path) => {
    expect(viewerWindowTitle(path)).toBe("PSL");
  });
});

describe("openViewerWindow", () => {
  it("opens one named window per kind at its size, brings it to the front, and reuses it", () => {
    const opened = { focus: vi.fn() } as unknown as Window;
    vi.mocked(window.open).mockReturnValue(opened);

    expect(openViewerWindow("pool", "/window/seasons/season-1/pools/user-2")).toBe("window");
    expect(openViewerWindow("pool", "/window/seasons/season-1/pools/user-3")).toBe("window");
    expect(openViewerWindow("weekly-add", "/window/seasons/season-1/weekly-add?week=3")).toBe("window");

    expect(vi.mocked(window.open).mock.calls).toEqual([
      ["/window/seasons/season-1/pools/user-2", "psl-pool", "popup,width=1200,height=850"],
      ["/window/seasons/season-1/pools/user-3", "psl-pool", "popup,width=1200,height=850"],
      ["/window/seasons/season-1/weekly-add?week=3", "psl-weekly-add", "popup,width=1440,height=900"]
    ]);
    expect(opened.focus).toHaveBeenCalledTimes(3);
  });

  it("names and sizes the pool, deck, import and rules windows", () => {
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);

    openViewerWindow("pool", "/pool");
    openViewerWindow("deck", "/deck");
    openViewerWindow("import", "/import");
    openViewerWindow("rules", "/rules");

    expect(vi.mocked(window.open).mock.calls.map(([, name, features]) => [name, features])).toEqual([
      ["psl-pool", "popup,width=1200,height=850"],
      ["psl-deck", "popup,width=1200,height=850"],
      ["psl-import", "popup,width=1100,height=850"],
      ["psl-rules", "popup,width=760,height=850"]
    ]);
  });

  it("reports a window the browser blocked", () => {
    vi.mocked(window.open).mockReturnValue(null);

    expect(openViewerWindow("pool", "/window/seasons/season-1/pools/user-2")).toBe("blocked");
  });

  it("keeps the in-page pop-up under 768 px wide, without opening a window", () => {
    vi.stubGlobal("innerWidth", 767);

    expect(openViewerWindow("pool", "/window/seasons/season-1/pools/user-2")).toBe("narrow");
    expect(window.open).not.toHaveBeenCalled();
  });
});

function Listener({ onAnnouncement }: { onAnnouncement: (message: PslAnnouncement) => void }) {
  useAnnouncements(onAnnouncement);
  return null;
}

describe("announcements", () => {
  it("reach every other PSL page on the psl BroadcastChannel, but not the page that sent them", async () => {
    const received = vi.fn();
    render(<Listener onAnnouncement={received} />);
    const otherPage = new BroadcastChannel("psl");

    announce({ type: "vault-changed" });
    otherPage.postMessage({ deckIds: ["deck-1"], from: "other-page", seasonId: "season-1", type: "season-pool-changed" });

    await waitFor(() => {
      expect(received).toHaveBeenCalledWith(
        expect.objectContaining({ deckIds: ["deck-1"], seasonId: "season-1", type: "season-pool-changed" })
      );
    });
    expect(received).toHaveBeenCalledTimes(1);
    otherPage.close();
  });

  it("reach the page that sent them too when asked, for a newer view there of what changed (#881)", async () => {
    const received = vi.fn();
    render(<Listener onAnnouncement={received} />);

    announce({ matchId: "match-1", seasonId: "season-1", type: "match-result-changed" }, { alsoThisPage: true });

    await waitFor(() => {
      expect(received).toHaveBeenCalledWith(
        expect.objectContaining({ matchId: "match-1", seasonId: "season-1", type: "match-result-changed" })
      );
    });
  });

  it("go through the storage event without BroadcastChannel, leaving nothing stored", () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const received = vi.fn();
    render(<Listener onAnnouncement={received} />);

    announce({ type: "vault-changed" });
    expect(setItem).toHaveBeenCalledWith("psl", expect.stringContaining('"type":"vault-changed"'));
    expect(localStorage.getItem("psl")).toBeNull();

    window.dispatchEvent(
      new StorageEvent("storage", { key: "psl", newValue: JSON.stringify({ from: "other-page", type: "vault-changed" }) })
    );
    expect(received).toHaveBeenCalledWith(expect.objectContaining({ type: "vault-changed" }));
    setItem.mockRestore();
  });

  it("reach the page that sent them once without BroadcastChannel when asked, and still not otherwise (#881)", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const received = vi.fn();
    render(<Listener onAnnouncement={received} />);

    announce({ matchId: "match-1", seasonId: "season-1", type: "match-result-changed" }, { alsoThisPage: true });
    announce({ type: "vault-changed" });
    // Anything still on its way lands before this timer runs.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    expect(received.mock.calls).toEqual([
      [expect.objectContaining({ matchId: "match-1", seasonId: "season-1", type: "match-result-changed" })]
    ]);
    expect(localStorage.getItem("psl")).toBeNull();
  });

  it("still reach the page that sent them when asked while storage refuses them, and say the others missed it (#881)", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    onTestFinished(() => setItem.mockRestore());
    const received = vi.fn();
    render(<Listener onAnnouncement={received} />);

    expect(
      announce({ matchId: "match-1", seasonId: "season-1", type: "match-result-changed" }, { alsoThisPage: true })
    ).toBe(false);
    expect(announce({ type: "vault-changed" })).toBe(false);
    // Anything still on its way lands before this timer runs.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    expect(received.mock.calls).toEqual([
      [expect.objectContaining({ matchId: "match-1", seasonId: "season-1", type: "match-result-changed" })]
    ]);
  });

  it("say whether they went out, and never throw when storage refuses them", () => {
    expect(announce({ type: "vault-changed" })).toBe(true);

    vi.stubGlobal("BroadcastChannel", undefined);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    onTestFinished(() => setItem.mockRestore());

    expect(announce({ type: "vault-changed" })).toBe(false);
  });
});

describe("viewer window routes", () => {
  // The windows are lazy route chunks: importing them first keeps a busy run's cold imports out of each test's waits.
  beforeAll(async () => {
    await Promise.all([
      import("../../src/features/commissioner/SeasonRulesSection"),
      import("../../src/features/results/SubmittedDeckModal"),
      import("../../src/features/seasons/SeasonPage"),
      import("../../src/features/seasons/SeasonPlayerPoolModal")
    ]);
  });

  function listenAsAnotherPage() {
    const channel = new BroadcastChannel("psl");
    const heard = vi.fn();
    channel.onmessage = (event: MessageEvent) => heard(event.data);
    onTestFinished(() => channel.close());
    return { channel, heard };
  }

  // Cards open in-page everywhere (#523): an old card window's address is no page now.
  it("have no card window", async () => {
    renderAt("/window/cards/printing-bolt");

    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();
  });

  // Back would send the window to Home with the site's navigation.
  it.each(["/window/nope", "/window/import-old"])(
    "say an unknown address is no page inside the window's frame, with Close instead of Back, at %s (#753)",
    async (path) => {
      const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
      onTestFinished(() => close.mockRestore());
      const user = userEvent.setup();

      renderAt(path);

      expect(await screen.findByRole("heading", { level: 2, name: "Page not found" })).toBeTruthy();
      expect(screen.getByText("That page doesn't exist or has moved.")).toBeTruthy();
      expect(screen.getByRole("heading", { level: 1, name: "PSL" })).toBeTruthy();
      await waitFor(() => expect(document.title).toBe("PSL"));
      expect(headingProblems()).toEqual([]);
      expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(close).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    ["a viewer", "/window/seasons/season-1/rules", "Season rules", "Season rules · Friday Sealed"],
    ["an unknown address", "/window/nope", "PSL", "Page not found"]
  ])("keep a failed session's Try again inside the frame at %s (#753)", async (_place, path, title, recovered) => {
    vi.mocked(loadCurrentUser).mockResolvedValueOnce({ message: "We could not load your session.", status: "error" });
    const user = userEvent.setup();

    renderAt(path);

    expect(await screen.findByRole("heading", { level: 2, name: "Couldn't load your session" })).toBeTruthy();
    expect(screen.getByText("We could not load your session.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: title })).toBeTruthy();
    expect(headingProblems()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: recovered })).toBeTruthy();
  });

  it.each([
    ["a viewer", "/window/seasons/season-1/rules", "Season rules"],
    ["an unknown address", "/window/nope", "PSL"]
  ])("tell a disabled account so inside the frame, with no Log in to open there, at %s (#753)", async (_place, path, title) => {
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "disabled" });

    renderAt(path);

    expect(await screen.findByText("This account cannot access PSL.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Can't sign in" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: title })).toBeTruthy();
    expect(headingProblems()).toEqual([]);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("check the session inside the frame at an unknown address too (#753)", async () => {
    vi.mocked(loadCurrentUser).mockReturnValue(new Promise(() => undefined));

    renderAt("/window/nope");

    expect(await screen.findByText("Checking your PSL session...")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "PSL" })).toBeTruthy();
  });

  // The router matches "/window/" in any case, and so does the shell's navbar check (#684).
  it("show a window without the navbar at an upper-case /WINDOW/ path", async () => {
    renderAt("/WINDOW/seasons/season-1/rules");

    expect(await screen.findByRole("heading", { level: 1, name: "Season rules · Friday Sealed" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();
    expect(headingProblems()).toEqual([]);
  });

  it("show the season rules alone, with the window's title and no navbar or Open PSL link (#524)", async () => {
    renderAt("/window/seasons/season-1/rules");

    expect(await screen.findByRole("heading", { level: 1, name: "Season rules · Friday Sealed" })).toBeTruthy();
    // The player closes the window to get back to PSL (#524).
    expect(screen.queryByRole("link", { name: "Open PSL" })).toBeNull();
    await waitFor(() => expect(document.title).toBe("Season rules · Friday Sealed · PSL"));
    expect(screen.getByText("nice")).toBeTruthy();
    // League information first, then the written rules (#521).
    const text = document.body.textContent ?? "";
    expect(text.indexOf(screen.getByRole("region", { name: "League information" }).textContent ?? "")).toBeLessThan(
      text.indexOf("nice")
    );
    expect(screen.queryByText("Configured season settings:")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(loadSeason).toHaveBeenCalledWith("season-1");
  });

  // The pop-up's rules headings start at h3 under its h2 title; the window keeps them under an h2 too (#684).
  it.each([
    ["saved rules with headings", "# League Rules\n\n## Decks\n\nPlay **nice**.", "League Rules", 4],
    ['saved rules that start at "##"', "## Decks\n\nPlay **nice**.", "Decks", 3],
    ["the Season 4 rules", null, "Overview", null]
  ])("keep the rules window's headings in order for %s", async (_name, rulesText, firstHeading, decksLevel) => {
    vi.mocked(loadSeason).mockResolvedValue({ ...SEASON, rulesText });

    renderAt("/window/seasons/season-1/rules");

    expect(await screen.findByRole("heading", { level: 3, name: firstHeading })).toBeTruthy();
    if (decksLevel !== null) {
      // "##" is an h3 until a "#" heading has come, then an h4; as an h3 it keeps the h4 look.
      expect(screen.getByRole("heading", { level: decksLevel, name: "Decks" }).className).toBe(
        decksLevel === 3 ? "psl-rules-subheading" : ""
      );
    }
    expect(headingProblems()).toEqual([]);
  });

  it("leave the sandbox toolbar out of a window, while a normal page keeps it (#524)", async () => {
    // The sandbox is on. No clock offset, so the sign-in check stores nothing and reloads nothing.
    vi.mocked(loadSandboxStatus).mockResolvedValue({
      clock: null,
      currentUserId: "user-1",
      enabled: true,
      seasons: [],
      users: []
    });
    onTestFinished(() => {
      vi.mocked(loadSandboxStatus).mockReset();
    });

    const viewerWindow = renderAt("/window/seasons/season-1/rules");
    expect(await screen.findByRole("heading", { level: 1, name: "Season rules · Friday Sealed" })).toBeTruthy();
    // The window still checks the sandbox clock, so it follows the sandbox date; it only shows no toolbar.
    await waitFor(() => expect(loadSandboxStatus).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("region", { name: "Sandbox tools" })).toBeNull();
    viewerWindow.unmount();

    renderAt("/seasons/season-1");
    const toolbar = await screen.findByRole("region", { name: "Sandbox tools" });
    expect(screen.getByRole("navigation", { name: "main navigation" }).nextElementSibling).toBe(toolbar);
  });

  it("show another player's card pool alone, with details-only card pop-ups inside the window (#328, #523)", async () => {
    vi.mocked(loadCompleteCardPool).mockResolvedValue([
      {
        card: BOLT,
        finish: "nonfoil",
        id: "entry-1",
        includedBasicLand: false,
        ownerUserId: "user-2",
        quantity: 3,
        seasonId: "season-1",
        updatedAt: "2026-06-07T20:30:00Z"
      }
    ]);
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/pools/user-2");

    expect(await screen.findByRole("heading", { level: 1, name: "Member's card pool" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Member's card pool · PSL"));
    expect(await screen.findByText("3 cards")).toBeTruthy();
    // Without ?week=, today's pool.
    expect(loadCompleteCardPool).toHaveBeenCalledWith("season-1", "user-2", null);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();

    // The browser would open a window; the card still opens in this one.
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);
    await user.click(screen.getByRole("button", { name: "View details for Lightning Bolt" }));
    expect(window.open).not.toHaveBeenCalled();
    const card = await screen.findByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(card).queryByRole("group", { name: "Card use" })).toBeNull();
    expect(within(card).queryByText(/You own/)).toBeNull();
    expect(within(card).queryByText(/blocked the window/)).toBeNull();
  });

  it.each([
    ["?week=2", 2, "Member's card pool, Week 2"],
    ["?week=1000", 1000, "Member's card pool, Week 1000"],
    // Not a week: today's pool, and the title names none.
    ["?week=next", null, "Member's card pool"],
    ["?week=0", null, "Member's card pool"],
    ["?week=1001", null, "Member's card pool"],
    [`?week=${"9".repeat(400)}`, null, "Member's card pool"]
  ])("show another player's card pool as of the week in the address (%s) (#655)", async (search, week, title) => {
    vi.mocked(loadCompleteCardPool).mockResolvedValue([]);

    renderAt(`/window/seasons/season-1/pools/user-2${search}`);

    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe(`${title} · PSL`));
    expect(loadCompleteCardPool).toHaveBeenCalledWith("season-1", "user-2", week);
  });

  it("load the card pool again when this season's pool changes elsewhere, not another season's", async () => {
    vi.mocked(loadCompleteCardPool).mockResolvedValue([poolEntry(3)]);
    const otherPage = listenAsAnotherPage();

    renderAt("/window/seasons/season-1/pools/user-2");
    expect(await screen.findByText("3 cards")).toBeTruthy();

    vi.mocked(loadCompleteCardPool).mockResolvedValue([poolEntry(4)]);
    otherPage.channel.postMessage({ deckIds: [], from: "other-page", seasonId: "season-2", type: "season-pool-changed" });
    otherPage.channel.postMessage({ deckIds: [], from: "other-page", seasonId: "season-1", type: "season-pool-changed" });

    expect(await screen.findByText("4 cards")).toBeTruthy();
    expect(loadCompleteCardPool).toHaveBeenCalledTimes(2);
  });

  it("show a match's played deck alone, titled with the player and the deck, with details-only card pop-ups inside the window (#328, #523)", async () => {
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");

    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Member's deck: Red Deck · PSL"));
    expect(screen.getByText("1 card")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(loadMatchResult).toHaveBeenCalledWith("season-1", "match-1");
    // With no pop-up title, the deck's chart names sit right under the window's h1 (#684).
    expect(headingProblems()).toEqual([]);

    // The browser would open a window; the card still opens in this one.
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);
    await user.click(screen.getByRole("button", { name: "View details for Lightning Bolt" }));
    expect(window.open).not.toHaveBeenCalled();
    const card = await screen.findByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(card).queryByRole("group", { name: "Card use" })).toBeNull();
    expect(within(card).queryByText(/blocked the window/)).toBeNull();
  });

  it("title a renamed deck with the name it was played under, then its name now (#466)", async () => {
    const renamed = matchResult("confirmed");
    renamed.submissions = renamed.submissions.map((submission) => ({
      ...submission,
      submittedDeck: submission.submittedDeck && { ...submission.submittedDeck, currentDeckName: "Red Aggro" }
    }));
    vi.mocked(loadMatchResult).mockResolvedValue(renamed);

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");

    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck (Red Aggro)" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Member's deck: Red Deck (Red Aggro) · PSL"));
  });

  it("say a played deck under the season's minimum was entered short, with its snapshot as it was (#756)", async () => {
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");

    expect(await screen.findByText("Entered with 1 of 40 cards.")).toBeTruthy();
    expect(screen.getByText("1 card")).toBeTruthy();
    expect(loadSeason).toHaveBeenCalledWith("season-1");
  });

  it("show no deck for a match with no result (#740)", async () => {
    vi.mocked(loadMatchResult).mockResolvedValue(null);

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "This deck is not available.");
  });

  it("show no deck for a forfeit, as Deck used does", async () => {
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("forfeit"));

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "This deck is not available.");
    expect(screen.queryByRole("button", { name: "View details for Lightning Bolt" })).toBeNull();
  });

  it("show a saved rules version to a commissioner, whose Restore goes to the page that opened it", async () => {
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: { ...PLAYER, roles: ["admin"] } });
    vi.mocked(listSeasonRulesVersions).mockResolvedValue([
      { createdAt: "2026-11-20T15:30:00Z", createdByName: "Admin Helper", id: "version-1" }
    ]);
    vi.mocked(loadSeasonRulesVersionText).mockResolvedValue("# First rules");
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    // An editor with no unsaved changes, which takes the restore it was asked about (#755).
    const { heard: restored } = answerAsOpener((message) =>
      message.type === "rules-editor-query" ? { dirty: false, draftId: "draft-1" } : {}
    );
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");

    const title = await screen.findByRole("heading", { level: 1, name: /^Version from Nov 20, 2026, 10:30\sAM EST$/ });
    await waitFor(() => expect(document.title).toBe(`${title.textContent} · PSL`));
    expect(screen.getByRole("heading", { name: "First rules" })).toBeTruthy();
    // The rules' "#" heading is an h3, under the window's h2 as in the pop-up (#684).
    expect(headingProblems()).toEqual([]);
    expect(loadSeasonRulesVersionText).toHaveBeenCalledWith("season-1", "version-1");

    await user.click(screen.getByRole("button", { name: "Restore" }));
    // Restore asks first, and tells the opener nothing until it's confirmed (#361).
    const restoreStep = await screen.findByRole("dialog", { name: "Restore rules version" });
    expect(
      within(restoreStep).getByText(
        "Replace the rules text in the editor that opened this window with this version? Save rules there to keep it."
      )
    ).toBeTruthy();
    // It asked the opener about unsaved edits; an editor without them gets the plain confirm.
    expect(restored).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: "opener-page", seasonId: "season-1", type: "rules-editor-query" })
    );
    expect(restored).not.toHaveBeenCalledWith(expect.objectContaining({ type: "rules-version-restore" }));
    expect(within(restoreStep).getByRole("button", { name: "Restore" }).className).not.toContain("is-danger");
    expect(close).not.toHaveBeenCalled();
    await confirmStep(user, "Restore");
    await waitFor(() => {
      expect(restored).toHaveBeenCalledWith(
        expect.objectContaining({
          draftId: "draft-1",
          pageId: "opener-page",
          rulesText: "# First rules",
          seasonId: "season-1",
          type: "rules-version-restore"
        })
      );
    });
    await waitFor(() => expect(close).toHaveBeenCalled());
    close.mockRestore();
  });

  // The confirm is bound to the editor the window asked about (#755): when the commissioner typed there meanwhile, the
  // page refuses the restore, keeps the draft, and the window asks again and confirms over the unsaved edits.
  it("ask again, in red, when the opener's editor changed after the confirm opened, and close only on a restore it took", async () => {
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: { ...PLAYER, roles: ["admin"] } });
    vi.mocked(listSeasonRulesVersions).mockResolvedValue([
      { createdAt: "2026-11-20T15:30:00Z", createdByName: "Admin Helper", id: "version-1" }
    ]);
    vi.mocked(loadSeasonRulesVersionText).mockResolvedValue("# First rules");
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    let queries = 0;
    const { heard } = answerAsOpener((message) => {
      if (message.type === "rules-editor-query") {
        queries += 1;
        // Clean when first asked; the commissioner typed before the confirm was pressed.
        return queries === 1 ? { dirty: false, draftId: "draft-1" } : { dirty: true, draftId: "draft-2" };
      }
      return message.draftId === "draft-2" ? {} : { refused: true };
    });
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");
    await user.click(await screen.findByRole("button", { name: "Restore" }));
    const plainStep = await screen.findByRole("dialog", { name: "Restore rules version" });
    expect(within(plainStep).getByRole("button", { name: "Restore" }).className).not.toContain("is-danger");
    await confirmStep(user, "Restore");

    const freshStep = await screen.findByText(
      "The editor that opened this window changed. Replace the rules text in the editor that opened this window with this version? Its unsaved changes are lost. Save rules there to keep this version."
    );
    const restoreStep = freshStep.closest("[role='dialog']") as HTMLElement;
    expect(within(restoreStep).getByRole("button", { name: "Restore" }).className).toContain("is-danger");
    expect(close).not.toHaveBeenCalled();

    await confirmStep(user, "Restore");
    await waitFor(() => expect(close).toHaveBeenCalled());
    const restores = heard.mock.calls.map(([message]) => message).filter((message) => message.type === "rules-version-restore");
    expect(restores.map((message) => message.draftId)).toEqual(["draft-1", "draft-2"]);
  });

  // A page that opened the window but has no editor ready (its rules still loading, failed or read-only) takes no
  // restore: the window says so and stays open, and a later try goes through (#755).
  it("say the opener's editor isn't ready, stay open, and restore on a later try", async () => {
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: { ...PLAYER, roles: ["admin"] } });
    vi.mocked(listSeasonRulesVersions).mockResolvedValue([
      { createdAt: "2026-11-20T15:30:00Z", createdByName: "Admin Helper", id: "version-1" }
    ]);
    vi.mocked(loadSeasonRulesVersionText).mockResolvedValue("# First rules");
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    let isReady = false;
    answerAsOpener((message) => {
      if (message.type === "rules-editor-query") {
        return isReady ? { dirty: false, draftId: "draft-1" } : {};
      }
      return message.draftId === "draft-1" ? {} : { refused: true };
    });
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");
    await user.click(await screen.findByRole("button", { name: "Restore" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "The editor that opened this window isn't ready for a version. Try again once it shows the season's rules."
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(close).not.toHaveBeenCalled();

    isReady = true;
    await user.click(screen.getByRole("button", { name: "Restore" }));
    await confirmStep(user, "Restore");
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });

  it("keep a rules version window open and say so when Restore cannot reach the page that opened it", async () => {
    refuseAnnouncements();
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: { ...PLAYER, roles: ["admin"] } });
    vi.mocked(listSeasonRulesVersions).mockResolvedValue([
      { createdAt: "2026-11-20T15:30:00Z", createdByName: "Admin Helper", id: "version-1" }
    ]);
    vi.mocked(loadSeasonRulesVersionText).mockResolvedValue("# First rules");
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");
    await user.click(await screen.findByRole("button", { name: "Restore" }));

    // Nothing can ask the editor about unsaved edits, so the window says so and stays open (#755).
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't reach the PSL page that opened this window. Restore this version from there."
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "First rules" })).toBeTruthy();
  });

  // The server gives a season's past rules only to its commissioners and admins (#728).
  it("say a saved rules version can't be opened, with no text, to a portal user who doesn't run the season", async () => {
    vi.mocked(loadCurrentUser).mockResolvedValue({
      status: "authenticated",
      user: { ...PLAYER, permissions: ["season_settings.write"] }
    });
    vi.mocked(loadSeason).mockResolvedValue({ ...SEASON, currentUserRole: "member" });
    const denied = new ApiClientError(403, { error: { code: "forbidden", message: "Not yours." } });
    vi.mocked(listSeasonRulesVersions).mockRejectedValue(denied);
    vi.mocked(loadSeasonRulesVersionText).mockRejectedValue(denied);

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");

    expect((await screen.findByRole("alert")).textContent).toBe(denied.userMessage);
    expect(screen.queryByRole("heading", { name: "Season rules" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  });

  // Restore fills an editor only a commissioner with Season settings write or an admin has (#728).
  it.each([
    { canRestore: false, permission: "season_invites.write" },
    { canRestore: true, permission: "season_settings.write" }
  ])("show a commissioner with $permission a saved rules version, with Restore: $canRestore", async ({ canRestore, permission }) => {
    vi.mocked(loadCurrentUser).mockResolvedValue({
      status: "authenticated",
      user: { ...PLAYER, permissions: [permission] }
    });
    vi.mocked(loadSeason).mockResolvedValue({ ...SEASON, currentUserRole: "commissioner" });
    vi.mocked(listSeasonRulesVersions).mockResolvedValue([
      { createdAt: "2026-11-20T15:30:00Z", createdByName: "Admin Helper", id: "version-1" }
    ]);
    vi.mocked(loadSeasonRulesVersionText).mockResolvedValue("# First rules");

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");

    expect(await screen.findByRole("heading", { name: "First rules" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: "Restore" })).toHaveLength(canRestore ? 1 : 0);
  });

  // A version whose rules start at "##" keeps that heading an h3, under the window's h2 (#684).
  it('keep a rules version that starts at "##" in heading order', async () => {
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: { ...PLAYER, roles: ["admin"] } });
    vi.mocked(listSeasonRulesVersions).mockResolvedValue([
      { createdAt: "2026-11-20T15:30:00Z", createdByName: "Admin Helper", id: "version-1" }
    ]);
    vi.mocked(loadSeasonRulesVersionText).mockResolvedValue("## Decks\n\n- Forty cards");

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");

    expect((await screen.findByRole("heading", { level: 3, name: "Decks" })).className).toBe("psl-rules-subheading");
    expect(headingProblems()).toEqual([]);
  });

  it("keep a saved rules version from a player without the commissioner portal, inside the window's frame (#755)", async () => {
    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");

    expect(await screen.findByText("You do not have permission to view this page.")).toBeTruthy();
    expect(loadSeasonRulesVersionText).not.toHaveBeenCalled();
    // The window's header and title, not a bare message under the site's title.
    expect(screen.getByRole("heading", { level: 1, name: "Rules version" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Rules version · PSL"));
    expect(headingProblems()).toEqual([]);
  });

  it("check the session inside the window's frame (#755)", async () => {
    vi.mocked(loadCurrentUser).mockReturnValue(new Promise(() => undefined));

    renderAt("/window/seasons/season-1/pools/user-2");

    expect(await screen.findByText("Checking your PSL session...")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Card pool" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Card pool · PSL"));
  });

  it("ask a signed-out visitor to sign in and come back to the window afterwards", async () => {
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "unauthenticated" });
    vi.mocked(loginUser).mockResolvedValue({ status: "authenticated", user: PLAYER });
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/rules");

    await user.type(await screen.findByLabelText("Username or email"), "planeswalker");
    await user.type(screen.getByLabelText("Password"), "secret-password");
    await user.click(screen.getByRole("button", { name: "Log in" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Season rules · Friday Sealed" })).toBeTruthy();
  });
  it("tell the page that opened it about each restore, and keep the window open when no page answers (#755)", async () => {
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: { ...PLAYER, roles: ["admin"] } });
    vi.mocked(listSeasonRulesVersions).mockResolvedValue([
      { createdAt: "2026-11-20T15:30:00Z", createdByName: "Admin Helper", id: "version-1" }
    ]);
    vi.mocked(loadSeasonRulesVersionText).mockResolvedValue("# First rules");
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    // The page that opened the window was reloaded or closed: the message goes out, but no page answers.
    const otherPage = answerAsOpener(() => null);
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");
    await user.click(await screen.findByRole("button", { name: "Restore" }));

    expect((await screen.findByRole("alert", {}, NO_ANSWER_WAIT)).textContent).toBe(
      "Couldn't reach the PSL page that opened this window. Restore this version from there."
    );
    expect(otherPage.heard).toHaveBeenCalledWith(expect.objectContaining({ type: "rules-editor-query" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });

  it("confirm a restore over the opener's unsaved rules edits in red, saying they are lost (#755)", async () => {
    vi.mocked(loadCurrentUser).mockResolvedValue({ status: "authenticated", user: { ...PLAYER, roles: ["admin"] } });
    vi.mocked(listSeasonRulesVersions).mockResolvedValue([
      { createdAt: "2026-11-20T15:30:00Z", createdByName: "Admin Helper", id: "version-1" }
    ]);
    vi.mocked(loadSeasonRulesVersionText).mockResolvedValue("# First rules");
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    // The editor has unsaved changes, then takes nothing: it was closed after answering.
    let restores = 0;
    answerAsOpener((message) => {
      if (message.type === "rules-editor-query") {
        return { dirty: true, draftId: "draft-1" };
      }
      restores += 1;
      return null;
    });
    const user = userEvent.setup();

    renderAt("/window/seasons/season-1/rules/versions/version-1?opener=opener-page");
    await user.click(await screen.findByRole("button", { name: "Restore" }));

    const restoreStep = await screen.findByRole("dialog", { name: "Restore rules version" });
    expect(
      within(restoreStep).getByText(
        "Replace the rules text in the editor that opened this window with this version? Its unsaved changes are lost. Save rules there to keep this version."
      )
    ).toBeTruthy();
    expect(within(restoreStep).getByRole("button", { name: "Restore" }).className).toContain("is-danger");
    await confirmStep(user, "Restore");

    // The restore went out, but no page took it: the step stays open and says so.
    expect((await within(restoreStep).findByRole("alert", {}, NO_ANSWER_WAIT)).textContent).toBe(
      "Couldn't reach the PSL page that opened this window. Restore this version from there."
    );
    expect(restores).toBe(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("open a rules version in its own named window, apart from the season rules (#755)", () => {
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);

    openViewerWindow("rules", "/window/seasons/season-1/rules");
    openViewerWindow("rules-version", "/window/seasons/season-1/rules/versions/version-1?opener=page");

    expect(vi.mocked(window.open).mock.calls).toEqual([
      ["/window/seasons/season-1/rules", "psl-rules", "popup,width=760,height=850"],
      ["/window/seasons/season-1/rules/versions/version-1?opener=page", "psl-rules-version", "popup,width=760,height=850"]
    ]);
  });

  it("answer a window's question only once, with what the page that opened it said (#755)", async () => {
    answerAsOpener((message) => (message.type === "rules-editor-query" ? { dirty: true } : null));

    await expect(askOpener({ pageId: "opener-page", seasonId: "season-1", type: "rules-editor-query" })).resolves.toEqual(
      expect.objectContaining({ dirty: true })
    );
    await expect(askOpener({ pageId: "another-page", seasonId: "season-1", type: "rules-editor-query" })).resolves.toBeNull();
  });

  // The Import window (#475) opened by page "opener-page", at the confirmation step of a one-card preview.
  async function importInWindow(
    user: ReturnType<typeof userEvent.setup>,
    destination: "profile_deck" | "profile_vault",
    commit: () => Response | Promise<Response>
  ) {
    const row = {
      candidate_count: 0,
      candidate_set: null,
      card_name: "Lightning Bolt",
      collector_number: null,
      finish_hint: null,
      issue: null,
      line_number: 1,
      printing: {
        collector_number: "141",
        finishes: ["nonfoil"],
        id: "printing-bolt",
        name: "Lightning Bolt",
        rarity: "uncommon",
        set: { code: "fdn", id: "set-1", name: "Foundations", released_at: null }
      },
      quantity: 4,
      scryfall_id: null,
      section: "mainboard",
      set_code: null,
      source_metadata: {},
      source_text: "4 Lightning Bolt",
      status: "exact"
    };
    const preview = {
      preview: {
        candidate_sets: [],
        counts: { ambiguous: 0, exact: 1, inferred: 0, parse_error: 0, unresolved: 0, unsupported: 0 },
        destination,
        filename: null,
        provider_hint: null,
        rows: [row],
        selected_worksheet: null,
        source_format: "text",
        status: "ready",
        total_rows: 1,
        worksheets: []
      }
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return url.includes("/imports/preview") ? jsonResponse(preview) : commit();
    }) as unknown as typeof fetch;
    onTestFinished(() => {
      globalThis.fetch = originalFetch;
    });
    renderAt("/window/import?opener=opener-page");
    const panel = await screen.findByRole("region", { name: "Import cards" });
    await user.type(within(panel).getByRole("textbox", { name: "Card list" }), "4 Lightning Bolt");
    await user.click(within(panel).getByRole("radio", { name: destination === "profile_vault" ? "My Vault" : "New Profile Deck" }));
    await user.click(within(panel).getByRole("button", { name: "Preview import" }));
    await within(panel).findByRole("heading", { name: "Review import preview" });
    await user.click(within(panel).getByRole("button", { name: "Continue" }));
    return panel;
  }

  // The page answers Open Deck only once it has read the deck, so the window waits longer for it than for other
  // commands, busy meanwhile (#755).
  async function deckImportedInWindow(user: ReturnType<typeof userEvent.setup>) {
    const panel = await importInWindow(user, "profile_deck", () =>
      jsonResponse(profileDeckEnvelope({ cardCount: 4, deckId: "deck-9", name: "Burn" }), { status: 201 })
    );
    await user.type(within(panel).getByRole("textbox", { name: "Deck name" }), "Burn");
    await user.click(within(panel).getByRole("button", { name: "Create Profile Deck" }));
    await within(panel).findByRole("button", { name: "Open Deck" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    return panel;
  }

  async function waitPast(ms: number) {
    await act(() => vi.advanceTimersByTimeAsync(ms));
  }

  it("wait, busy, for a page whose Open Deck answer takes longer than other replies, and close on it (#755)", async () => {
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    // The page reads the deck before it answers.
    let answerOpenDeck: () => void = () => undefined;
    const opener = answerAsOpener(() => null);
    opener.channel.onmessage = (event: MessageEvent) => {
      const message = event.data as Record<string, unknown>;
      opener.heard(message);
      if (message.type === "open-deck") {
        answerOpenDeck = () =>
          opener.channel.postMessage({ from: "opener-page", requestId: message.requestId, type: "opener-reply" });
      }
    };
    const user = userEvent.setup();
    const panel = await deckImportedInWindow(user);

    await user.click(within(panel).getByRole("button", { name: "Open Deck" }));
    const busy = within(panel).getByRole("button", { name: "Opening the deck…" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    await waitPast(OPENER_REPLY_TIMEOUT_MS + 1000);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(panel).getByRole("button", { name: "Opening the deck…" })).toBeTruthy();
    await user.click(busy);
    expect(opener.heard.mock.calls.filter(([message]) => message.type === "open-deck")).toHaveLength(1);

    answerOpenDeck();
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // Pinned at 15 s here, not read from the code, so a changed wait fails this test (#755).
  it("say the page can't be reached only once the longer Open Deck wait is over (#755)", async () => {
    const opener = answerAsOpener(() => null);
    const user = userEvent.setup();
    const panel = await deckImportedInWindow(user);

    await user.click(within(panel).getByRole("button", { name: "Open Deck" }));
    await waitPast(14_000);
    expect(screen.queryByRole("alert")).toBeNull();
    await waitPast(1500);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't reach the PSL page that opened this window. Open the deck from there."
    );
    expect(within(panel).getByRole("button", { name: "Open Deck" })).toBeTruthy();
    expect(opener.heard).toHaveBeenCalledWith(expect.objectContaining({ deckId: "deck-9", type: "open-deck" }));
  });

  it("keep the short wait for the other commands to the page that opened a window (#755)", async () => {
    answerAsOpener(() => null);
    const user = userEvent.setup();
    const panel = await importInWindow(user, "profile_vault", () => Promise.reject(new TypeError("Failed to fetch")));
    await user.click(within(panel).getByRole("button", { name: "Add to My Vault" }));
    await within(panel).findByRole("button", { name: "Reload page" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });

    await user.click(within(panel).getByRole("button", { name: "Reload page" }));
    await waitPast(OPENER_REPLY_TIMEOUT_MS + 100);
    expect((await screen.findByText(/^Couldn't reach the PSL page that opened this window./)).textContent).toBe(
      "Couldn't reach the PSL page that opened this window. Reload it to see what was imported before importing again."
    );
  });

  it("keep the Import window open when no page answers Open Deck, and close it once the page opens the deck (#755)", async () => {
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    let opens = 0;
    const opener = answerAsOpener((message) => {
      if (message.type !== "open-deck") {
        return null;
      }
      opens += 1;
      // The first time the page is gone; the second time it opens the deck.
      return opens === 1 ? null : {};
    });
    const user = userEvent.setup();
    const panel = await deckImportedInWindow(user);
    await user.click(within(panel).getByRole("button", { name: "Open Deck" }));
    await waitPast(15_500);

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't reach the PSL page that opened this window. Open the deck from there."
    );
    expect(opener.heard).toHaveBeenCalledWith(
      expect.objectContaining({ deckId: "deck-9", pageId: "opener-page", type: "open-deck" })
    );
    expect(close).not.toHaveBeenCalled();

    await user.click(within(panel).getByRole("button", { name: "Open Deck" }));
    await waitFor(() => expect(close).toHaveBeenCalled());
  });

  it("reload the page that opened the Import window after an unknown outcome, keeping the window frozen (#755)", async () => {
    const reload = vi.fn();
    const user = userEvent.setup();
    let reloads = 0;
    const opener = answerAsOpener((message) => {
      if (message.type !== "reload-page") {
        return null;
      }
      reloads += 1;
      // The first time no page answers; the second time the page reloads.
      return reloads === 1 ? null : {};
    });
    const panel = await importInWindow(user, "profile_vault", () => Promise.reject(new TypeError("Failed to fetch")));
    await user.click(within(panel).getByRole("button", { name: "Add to My Vault" }));
    await within(panel).findByRole("button", { name: "Reload page" });
    vi.stubGlobal("location", { ...window.location, reload });

    await user.click(within(panel).getByRole("button", { name: "Reload page" }));
    expect(
      (await screen.findByText(/^Couldn't reach the PSL page that opened this window\./, {}, NO_ANSWER_WAIT)).textContent
    ).toBe("Couldn't reach the PSL page that opened this window. Reload it to see what was imported before importing again.");

    await user.click(within(panel).getByRole("button", { name: "Reload page" }));
    await waitFor(() => expect(reloads).toBe(2));
    expect(opener.heard).toHaveBeenCalledWith(expect.objectContaining({ pageId: "opener-page", type: "reload-page" }));
    // The window never reloads itself, so the import can't be sent again from it.
    expect(reload).not.toHaveBeenCalled();
    expect(within(panel).queryByRole("button", { name: "Add to My Vault" })).toBeNull();
    expect((panel.querySelector("fieldset.psl-import-wizard") as HTMLFieldSetElement).disabled).toBe(true);
  });

  it("keep focus inside the Import window while it is busy (#755)", async () => {
    let answerPreview: (response: Response) => void = () => undefined;
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answerPreview = resolve;
        })
    ) as unknown as typeof fetch;
    onTestFinished(() => {
      globalThis.fetch = originalFetch;
    });
    const user = userEvent.setup();

    renderAt("/window/import?opener=opener-page");
    const panel = await screen.findByRole("region", { name: "Import cards" });
    await user.type(within(panel).getByRole("textbox", { name: "Card list" }), "4 Lightning Bolt");
    await user.click(within(panel).getByRole("radio", { name: "My Vault" }));
    await user.click(within(panel).getByRole("button", { name: "Preview import" }));

    // Every control is disabled while the preview loads; focus waits on the window's panel, not the page body.
    expect(document.activeElement).toBe(panel);
    answerPreview(new Response(null, { status: 500 }));
    expect(await within(panel).findByRole("alert")).toBeTruthy();
  });

  it("clear the Import window's unsaved-Vault warning when the opener announces it's clean (#755)", async () => {
    const user = userEvent.setup();
    const opener = answerAsOpener(() => null);
    const panel = await importInWindow(user, "profile_vault", () => jsonResponse({}));

    opener.channel.postMessage({ dirty: true, from: "opener-page", pageId: "opener-page", type: "vault-draft" });
    expect(await within(panel).findByText("Save your Vault changes before importing into My Vault.")).toBeTruthy();
    // The page discarded its changes or closed.
    opener.channel.postMessage({ dirty: false, from: "opener-page", pageId: "opener-page", type: "vault-draft" });
    await waitFor(() => expect(within(panel).queryByText("Save your Vault changes before importing into My Vault.")).toBeNull());
    expect((within(panel).getByRole("button", { name: "Add to My Vault" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("clear the card pool window's error after a good load, and say when a reload fails (#755)", async () => {
    const poolChanged = { deckIds: [], from: "other-page", seasonId: "season-1", type: "season-pool-changed" };
    vi.mocked(loadCompleteCardPool).mockRejectedValue(new TypeError("Failed to fetch"));
    const otherPage = answerAsOpener(() => null);

    renderAt("/window/seasons/season-1/pools/user-2");
    expect(await screen.findByText("We could not load this card pool.")).toBeTruthy();

    vi.mocked(loadCompleteCardPool).mockResolvedValue([]);
    otherPage.channel.postMessage(poolChanged);
    expect(await screen.findByText("No cards in this pool yet.")).toBeTruthy();
    expect(screen.queryByText("We could not load this card pool.")).toBeNull();

    vi.mocked(loadCompleteCardPool).mockResolvedValue([poolEntry(3)]);
    otherPage.channel.postMessage(poolChanged);
    expect(await screen.findByText("3 cards")).toBeTruthy();

    // A reload that fails keeps the cards it had, and says they may be out of date.
    vi.mocked(loadCompleteCardPool).mockRejectedValue(new TypeError("Failed to fetch"));
    otherPage.channel.postMessage(poolChanged);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "We could not reload this card pool, so it may be out of date."
    );
    expect(screen.getByText("3 cards")).toBeTruthy();
    expect(loadCompleteCardPool).toHaveBeenCalledTimes(4);

    // The next good load clears it.
    vi.mocked(loadCompleteCardPool).mockResolvedValue([poolEntry(4)]);
    otherPage.channel.postMessage(poolChanged);
    expect(await screen.findByText("4 cards")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // The browser can refuse window.close(), so the window also stops showing a deck it may no longer show (#755).
  it.each([
    [
      "a reset",
      () => Promise.reject(new ApiClientError(404, { error: { code: "result_not_found", message: "No result." } })),
      "This deck is not available."
    ],
    ["a forfeit", () => Promise.resolve(matchResult("forfeit")), "This deck is not available."],
    ["a cancel", () => Promise.resolve(matchResult("cancelled")), "This deck is not available."],
    [
      "a denial",
      () => Promise.reject(new ApiClientError(403, { error: { code: "forbidden", message: "Not yours." } })),
      "You do not have access to that PSL area."
    ]
  ])("follow a rename of the played deck, and close the deck window on %s, as the in-page viewer does (#755)", async (_name, next, message) => {
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const otherPage = answerAsOpener(() => null);

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");
    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck" })).toBeTruthy();

    const renamed = { from: "other-page", name: "Red Aggro", type: "deck-renamed" };
    otherPage.channel.postMessage({ ...renamed, deckId: "deck-9", seasonId: "season-1" });
    otherPage.channel.postMessage({ ...renamed, deckId: "deck-2", seasonId: "season-2" });
    otherPage.channel.postMessage({ ...renamed, deckId: "deck-2", seasonId: "season-1" });
    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck (Red Aggro)" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Member's deck: Red Deck (Red Aggro) · PSL"));

    vi.mocked(loadMatchResult).mockImplementation(next);
    const changed = { from: "other-page", type: "match-result-changed" };
    otherPage.channel.postMessage({ ...changed, matchId: "match-2", seasonId: "season-1" });
    otherPage.channel.postMessage({ ...changed, matchId: "match-1", seasonId: "season-1" });
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(vi.mocked(loadMatchResult).mock.calls).toEqual([
      ["season-1", "match-1"],
      ["season-1", "match-1"]
    ]);
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(screen.queryByRole("button", { name: "View details for Lightning Bolt" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Deck");
    await waitFor(() => expect(document.title).toBe("Deck · PSL"));
  });

  // The deck window shows, still loading its deck, and hears other pages (its listener starts after it shows).
  async function windowListening() {
    onTestFinished(() => {
      vi.mocked(loadMatchResult).mockReset();
    });
    expect(await screen.findByRole("heading", { level: 1, name: "Deck" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  // A first read overtaken by a failed reload leaves no deck to keep, so the window says why, then recovers (#755).
  it("say the deck window couldn't load when its first read is overtaken by a failed reload, and recover on a later one (#755)", async () => {
    let answerFirstRead: (result: MatchResult) => void = () => undefined;
    vi.mocked(loadMatchResult).mockImplementationOnce(
      () =>
        new Promise<MatchResult>((resolve) => {
          answerFirstRead = resolve;
        })
    );
    const otherPage = answerAsOpener(() => null);
    const changed = { from: "other-page", matchId: "match-1", seasonId: "season-1", type: "match-result-changed" };

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");
    await windowListening();
    vi.mocked(loadMatchResult).mockRejectedValueOnce(new ApiClientError(503, { error: { code: "unavailable", message: "Down." } }));
    otherPage.channel.postMessage(changed);
    await waitFor(() => expect(loadMatchResult).toHaveBeenCalledTimes(2));
    answerFirstRead(matchResult("confirmed"));

    expect((await screen.findByRole("alert")).textContent).toBe("We could not load this deck.");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: "View details for Lightning Bolt" })).toBeNull();

    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));
    otherPage.channel.postMessage(changed);
    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // A rename heard while a read is on its way wins over that read's older name (#755); another deck's rename does not.
  it("keep a rename heard during the first read, and ignore other decks' renames (#755)", async () => {
    let answerFirstRead: (result: MatchResult) => void = () => undefined;
    vi.mocked(loadMatchResult).mockImplementationOnce(
      () =>
        new Promise<MatchResult>((resolve) => {
          answerFirstRead = resolve;
        })
    );
    const otherPage = answerAsOpener(() => null);

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");
    await windowListening();
    const renamed = { from: "other-page", type: "deck-renamed" };
    otherPage.channel.postMessage({ ...renamed, deckId: "deck-2", name: "Red Aggro", seasonId: "season-1" });
    otherPage.channel.postMessage({ ...renamed, deckId: "deck-9", name: "Not this deck", seasonId: "season-1" });
    otherPage.channel.postMessage({ ...renamed, deckId: "deck-2", name: "Not this season", seasonId: "season-2" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    answerFirstRead(matchResult("confirmed"));

    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck (Red Aggro)" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Member's deck: Red Deck (Red Aggro) · PSL"));
  });

  it("keep a rename heard during a reload over the reload's older name, while a removal still takes the deck away (#755)", async () => {
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const otherPage = answerAsOpener(() => null);
    const changed = { from: "other-page", matchId: "match-1", seasonId: "season-1", type: "match-result-changed" };
    onTestFinished(() => {
      vi.mocked(loadMatchResult).mockReset();
    });

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");
    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck" })).toBeTruthy();
    let answerReload: (result: MatchResult) => void = () => undefined;
    vi.mocked(loadMatchResult).mockImplementationOnce(
      () =>
        new Promise<MatchResult>((resolve) => {
          answerReload = resolve;
        })
    );
    otherPage.channel.postMessage(changed);
    await waitFor(() => expect(loadMatchResult).toHaveBeenCalledTimes(2));
    otherPage.channel.postMessage({ deckId: "deck-2", from: "other-page", name: "Red Aggro", seasonId: "season-1", type: "deck-renamed" });
    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck (Red Aggro)" })).toBeTruthy();
    answerReload(matchResult("confirmed"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole("heading", { level: 1, name: "Member's deck: Red Deck (Red Aggro)" })).toBeTruthy();
    expect(document.title).toBe("Member's deck: Red Deck (Red Aggro) · PSL");

    // Renamed to Bravo, then Charlie, whose announcement arrives first: the window shows the last one heard at once,
    // but a read sent after both has the server's name, and that wins.
    otherPage.channel.postMessage({ deckId: "deck-2", from: "other-page", name: "Charlie", seasonId: "season-1", type: "deck-renamed" });
    otherPage.channel.postMessage({ deckId: "deck-2", from: "other-page", name: "Bravo", seasonId: "season-1", type: "deck-renamed" });
    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck (Bravo)" })).toBeTruthy();
    const serverNamed = matchResult("confirmed");
    vi.mocked(loadMatchResult).mockResolvedValueOnce({
      ...serverNamed,
      submissions: serverNamed.submissions.map((item) =>
        item.submittedDeck ? { ...item, submittedDeck: { ...item.submittedDeck, currentDeckName: "Charlie" } } : item
      )
    });
    otherPage.channel.postMessage(changed);
    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck (Charlie)" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Member's deck: Red Deck (Charlie) · PSL"));

    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("forfeit"));
    otherPage.channel.postMessage(changed);
    expect((await screen.findByRole("alert")).textContent).toBe("This deck is not available.");
    expect(close).toHaveBeenCalled();
  });

  it("keep the deck window open when the match's result changes but the deck is still played (#755)", async () => {
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("pending"));
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const otherPage = answerAsOpener(() => null);

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2");
    expect(await screen.findByRole("heading", { level: 1, name: "Member's deck: Red Deck" })).toBeTruthy();
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));
    otherPage.channel.postMessage({ from: "other-page", matchId: "match-1", seasonId: "season-1", type: "match-result-changed" });

    await waitFor(() => expect(loadMatchResult).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1, name: "Member's deck: Red Deck" })).toBeTruthy();
  });

  // The address's ?player= is only a first name to show: the League Table names the owner, so a link that names
  // someone else ends with the owner's name (#797).
  it.each([
    ["pool", "/window/seasons/season-1/pools/user-2?player=Mira+Vance&week=2", "Member's card pool, Week 2"],
    ["deck", "/window/seasons/season-1/matches/match-1/decks/submission-2?player=Mira%20Vance", "Member's deck: Red Deck"]
  ])("name the %s window's owner from the League Table when the address names someone else", async (_window, path, title) => {
    vi.mocked(loadCompleteCardPool).mockResolvedValue([]);
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));

    renderAt(path);

    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeTruthy();
    expect(loadSeasonStandings).toHaveBeenCalledWith("season-1");
  });

  it("keep the name the page that opened the window gave for an owner the League Table doesn't list (#755, #797)", async () => {
    vi.mocked(loadCompleteCardPool).mockResolvedValue([]);
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));
    // The League Table has no row for them, as for a player who left.
    vi.mocked(loadSeasonStandings).mockResolvedValue([]);

    // The League Table is still asked, and its missing row leaves the opener's name.
    const keepsName = async (title: string) => {
      expect(await screen.findByRole("heading", { level: 1, name: title })).toBeTruthy();
      await waitFor(() => expect(loadSeasonStandings).toHaveBeenCalledWith("season-1"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.getByRole("heading", { level: 1, name: title })).toBeTruthy();
    };

    const pool = renderAt("/window/seasons/season-1/pools/user-2?player=Mira+Vance&week=2");
    await keepsName("Mira Vance's card pool, Week 2");
    pool.unmount();
    vi.mocked(loadSeasonStandings).mockClear();

    renderAt("/window/seasons/season-1/matches/match-1/decks/submission-2?player=Mira%20Vance");
    await keepsName("Mira Vance's deck: Red Deck");
  });

  // A blank ?player= names no one, so an owner the League Table doesn't list is "Player", never "'s deck" (#797).
  it.each([
    ["pool", "empty", "/window/seasons/season-1/pools/user-2?player=&week=2", "Card pool"],
    ["pool", "only spaces", "/window/seasons/season-1/pools/user-2?player=%20%20&week=2", "Card pool"],
    ["deck", "empty", "/window/seasons/season-1/matches/match-1/decks/submission-2?player=", "Player's deck: Red Deck"],
    ["deck", "only spaces", "/window/seasons/season-1/matches/match-1/decks/submission-2?player=%20", "Player's deck: Red Deck"]
  ])("call an unlisted owner Player in the %s window when the address's name is %s", async (viewer, _blank, path, title) => {
    vi.mocked(loadCompleteCardPool).mockResolvedValue([poolEntry(3)]);
    vi.mocked(loadMatchResult).mockResolvedValue(matchResult("confirmed"));
    vi.mocked(loadSeasonStandings).mockResolvedValue([]);

    renderAt(path);

    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeTruthy();
    await waitFor(() => expect(loadSeasonStandings).toHaveBeenCalledWith("season-1"));
    expect(document.body.innerHTML).not.toMatch(/[>"]\s*['’]s (card pool|cards|deck)/);
    if (viewer === "pool") {
      await userEvent.click(await screen.findByRole("button", { name: "Table view" }));
      expect(screen.getByRole("table", { name: "Player's cards" })).toBeTruthy();
    }
  });

  it.each([
    ["deck", "/window/seasons/not%20a%20season/matches/match-1/decks/submission-2", "This deck is not available."],
    ["season rules", "/window/seasons/not%20a%20season/rules", "We could not find this season."]
  ])("show the %s window's not-found message for a malformed id in its address (#755)", async (_name, path, message) => {
    const malformed = new ApiClientError(422, { error: { code: "validation_error", message: "Invalid id." } });
    vi.mocked(loadMatchResult).mockRejectedValue(malformed);
    vi.mocked(loadSeason).mockRejectedValue(malformed);

    renderAt(path);

    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });
});
