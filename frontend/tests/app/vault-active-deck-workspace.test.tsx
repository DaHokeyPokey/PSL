import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep, findStepDialog } from "../confirmStep";
import { cascadedValue } from "../cssCascade";

import {
  BASE_LIGHTNING_BOLT_CARD,
  BASE_SEARCH_CARDS,
  COUNTERSPELL_CARD,
  PROFILE_VAULT_LIGHTNING_BOLT_CARD,
  PROFILE_VAULT_SERRA_ANGEL_CARD,
  PROMO_LIGHTNING_BOLT_CARD,
  SERRA_ANGEL_CARD,
  addSearchCardToDeck,
  addSearchCardToVault,
  addVaultCardToDeck,
  createDeckFromHome,
  dragEventInit,
  dragSelectedTileToTarget,
  findNamedCardTile,
  holdSave,
  jsonResponse,
  normalizedAppStyles,
  ownershipCheckBody,
  ownershipCheckDraft,
  ownershipCheckGroup,
  openDeckFromHome,
  openPaneModule,
  openSourceFromHome,
  profileDeckDetailEnvelope,
  profileDeckEnvelope,
  profileDeckListEnvelope,
  profileVaultEnvelope,
  renderSeasonVaultRoute,
  renderVaultRoute,
  requestUrl,
  searchPaneCards,
  vaultRouteFetch,
  verifiedUserResponse,
  workspacePane,
  deckCount,
  resultsCount,
} from "./vault-test-support";

type VaultResponse = "owned-bolt" | "empty" | "error";

// The server's ownership answer (#495) for a Vault that owns Lightning Bolt only.
function boltOwnedCheck(draft: Map<string, number>): Response {
  const groups = new Map<string, { cardId: string; total: number }>();
  for (const [cardId, quantity] of draft) {
    const name = BASE_SEARCH_CARDS.find((card) => card.id === cardId)?.name ?? cardId;
    const group = groups.get(name);
    groups.set(name, { cardId: group?.cardId ?? cardId, total: (group?.total ?? 0) + quantity });
  }
  return jsonResponse(
    ownershipCheckBody(
      [...groups].map(([name, { cardId, total }]) =>
        ownershipCheckGroup(cardId, name, { total, uncovered: name === "Lightning Bolt" ? 0 : total })
      )
    )
  );
}

function profileFetch(vault: VaultResponse) {
  const baseFetch = vaultRouteFetch();
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (requestUrl(input).pathname.endsWith("/profile/me/decks/ownership-check")) {
      return boltOwnedCheck(ownershipCheckDraft(init));
    }
    if (requestUrl(input).pathname.endsWith("/profile/me/vault")) {
      if (init?.method === "PUT") {
        return jsonResponse(profileVaultEnvelope());
      }
      if (vault === "error") {
        return jsonResponse({ error: { code: "server_error", message: "Vault unavailable." } }, { status: 500 });
      }
      if (vault === "owned-bolt") {
        return jsonResponse(profileVaultEnvelope());
      }
    }
    return baseFetch(input, init);
  });
}

const SEASON_BOLT = BASE_SEARCH_CARDS[0];
const SEASON_BOLT_SUMMARY = {
  id: SEASON_BOLT?.id ?? "lightning-bolt-m10-146",
  name: SEASON_BOLT?.name ?? "Lightning Bolt",
  set: { id: "set-m10", code: "m10", name: "Magic 2010", released_at: null },
  collector_number: SEASON_BOLT?.collector_number ?? "146",
  rarity: "common",
  mana_cost: "{R}",
  cmc: "1",
  colors: ["R"],
  type_line: "Instant",
  oracle_text: null,
  image_uris: {
    normal: "https://cards.example.test/lightning-bolt-m10-146.jpg",
    small: "https://cards.example.test/lightning-bolt-m10-146-small.jpg"
  }
};

const SEASON_DECK_SUMMARY = {
  id: "season-deck-1",
  season_id: "season-1",
  owner_user_id: "user-1",
  name: "Copy Limit Deck",
  minimum_legal_card_count: 40,
  max_copies_per_card: 2,
  card_count: 3,
  position: 0,
  created_at: "2026-06-05T12:00:00Z",
  updated_at: "2026-06-05T12:00:00Z"
};

function seasonDeckMatch(
  matchId: string,
  weekNumber: number,
  opponent: string,
  won: boolean,
  games: [number, number],
  isPlayoff = false
) {
  return {
    match_id: matchId,
    week_number: weekNumber,
    is_playoff: isPlayoff,
    opponent_display_name: opponent,
    won,
    game_wins: games[0],
    game_losses: games[1],
    played_at: "2026-06-13T20:00:00Z"
  };
}

function seasonFetch({
  matches = [],
  stats,
  status = "active"
}: { matches?: ReturnType<typeof seasonDeckMatch>[]; stats?: Record<string, unknown>; status?: string } = {}) {
  const deckSummary = stats ? { ...SEASON_DECK_SUMMARY, stats } : SEASON_DECK_SUMMARY;
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    // The server's answer for this pool: 3 Lightning Bolt owned, copy limit 2.
    if (url.pathname.endsWith("/seasons/season-1/decks/ownership-check")) {
      const copies = ownershipCheckDraft(init).get(SEASON_BOLT_SUMMARY.id) ?? 0;
      return jsonResponse(
        ownershipCheckBody(
          copies > 0
            ? [
                ownershipCheckGroup(SEASON_BOLT_SUMMARY.id, "Lightning Bolt", {
                  allowed: 2,
                  excess: Math.max(0, copies - 2),
                  total: copies,
                  uncovered: Math.max(0, copies - 3)
                })
              ]
            : []
        )
      );
    }
    if (url.pathname.endsWith("/seasons/season-1")) {
      return jsonResponse({
        season: {
          id: "season-1",
          name: "Copy Limit Season",
          status,
          selected_set: { id: "set-1", code: "m10", name: "Magic 2010" },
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
          max_copies_per_card: 2,
          active_participant_count: 2,
          pending_invite_count: 0,
          current_user_role: "member",
          user_is_participant: true,
          user_has_pending_invite: false,
          lifecycle_phase: "regular_season",
          can_publish: false,
          publish_blockers: [],
          can_archive: false,
          auto_archive_due_at: null
        }
      });
    }
    if (url.pathname.endsWith("/seasons/season-1/card-pools/user-1")) {
      return jsonResponse({
        pool: {
          season_id: "season-1",
          owner: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
          items: [
            {
              id: "season-entry-lightning-bolt",
              season_id: "season-1",
              owner_user_id: "user-1",
              card: SEASON_BOLT_SUMMARY,
              finish: "nonfoil",
              quantity: 3,
              updated_at: "2026-06-05T12:00:00Z"
            }
          ],
          pagination: { limit: Number(url.searchParams.get("limit")), offset: 0, has_more: false }
        }
      });
    }
    if (url.pathname.endsWith("/seasons/season-1/decks/user-1") && !init?.method) {
      return jsonResponse({ decks: [deckSummary] });
    }
    if (url.pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-1")) {
      return jsonResponse(seasonDeckDetail(3, deckSummary, matches));
    }
    return verifiedUserResponse();
  });
}

// The season deck playing this many Lightning Bolt against a copy limit of 2.
function seasonDeckDetail(
  copies: number,
  deckSummary: typeof SEASON_DECK_SUMMARY = SEASON_DECK_SUMMARY,
  matches: ReturnType<typeof seasonDeckMatch>[] = []
) {
  return {
    deck: {
      ...deckSummary,
      card_count: copies,
      matches,
      has_minimum_size_warning: true,
      minimum_size_shortfall: 40 - copies,
      has_ownership_warnings: false,
      has_copy_limit_warnings: true,
      version: `season-version-${copies}`,
      groups: [
        {
          name: "Lightning Bolt",
          representative_card: SEASON_BOLT_SUMMARY,
          total_quantity: copies,
          owned_quantity: copies,
          uncovered_quantity: 0,
          has_ownership_warning: false,
          allowed_quantity: 2,
          excess_quantity: copies - 2,
          has_copy_limit_warning: true,
          selected_cards: Array.from({ length: copies }, (_, index) => ({
            selected_card_id: `selected-bolt-${index + 1}`,
            is_owned: true,
            has_ownership_warning: false,
            card: SEASON_BOLT_SUMMARY
          }))
        }
      ]
    }
  };
}

function deckStatus(deckPanel: HTMLElement) {
  return within(deckPanel).getByRole("list", { name: "Deck status" });
}

// The server's copy of one Serra Angel: it names its selected card, which a draft card does not.
const SAVED_SERRA = {
  ...PROFILE_VAULT_SERRA_ANGEL_CARD,
  cardId: PROFILE_VAULT_SERRA_ANGEL_CARD.id,
  selectedCardId: "selected-serra-1"
};

// Lists Deck 1 with its one saved Serra Angel; each detail load of it answers with loadDeck().
function profileDeckOnServerFetch(loadDeck: () => Promise<Response>) {
  const listedDeck = (profileDeckEnvelope({ cardCount: 1 }) as { deck: unknown }).deck;
  const baseFetch = profileFetch("owned-bolt");
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = requestUrl(input);
    if (!init?.method && pathname.endsWith("/profile/me/decks")) {
      return jsonResponse(profileDeckListEnvelope([listedDeck]));
    }
    if (!init?.method && pathname.endsWith("/profile/me/decks/deck-1")) {
      return loadDeck();
    }
    return baseFetch(input, init);
  };
}

// Drops a Lightning Bolt from Card Search on Deck 1's Deck home tile.
async function dropBoltOnDeckTile(user: ReturnType<typeof userEvent.setup>, searchPanel: HTMLElement) {
  await user.click(screen.getByRole("button", { name: /open right decks/i }));
  const deckTile = await screen.findByRole("article", { name: "Deck 1 deck" });
  await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
  const boltTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
  await user.click(within(boltTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
  dragSelectedTileToTarget(boltTile, deckTile);
}

function fetchCalls(matches: (pathname: string, init?: RequestInit) => boolean) {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([input, init]) => matches(requestUrl(input as RequestInfo | URL).pathname, init));
}

// The cards a deck save sent, or undefined when none was sent.
function sentDeckCards(savePath: string): unknown {
  const [save] = fetchCalls((pathname, init) => init?.method === "PUT" && pathname.endsWith(savePath));
  return save ? (JSON.parse(String(save[1]?.body)) as { cards: unknown }).cards : undefined;
}

// The version each save of a deck sent, oldest first (#810).
function sentDeckVersions(savePath: string): unknown[] {
  return fetchCalls((pathname, init) => init?.method === "PUT" && pathname.endsWith(savePath)).map(
    ([, init]) => (JSON.parse(String(init?.body)) as { version: unknown }).version
  );
}

function cssAtRuleBlock(prelude: string): string {
  const start = normalizedAppStyles.indexOf(`${prelude} {`);
  expect(start).toBeGreaterThan(-1);
  return normalizedAppStyles.slice(start, normalizedAppStyles.indexOf("\n}\n", start));
}

function deckCardView(deckPanel: HTMLElement) {
  return within(deckPanel).getByRole("group", { name: "Deck card view" });
}

function deckList(deckPanel: HTMLElement) {
  return within(deckPanel).getByRole("region", { name: "Deck list" });
}

function deckListRow(deckPanel: HTMLElement, cardName: string): HTMLElement {
  const row = within(deckList(deckPanel)).getByRole("button", { name: `View details for ${cardName}` }).closest("li");
  expect(row).toBeTruthy();
  return row as HTMLElement;
}

// A heading reads "Instants · 3" (#788); its group is named by the type alone.
function deckListGroupNames(deckPanel: HTMLElement) {
  return within(deckList(deckPanel))
    .getAllByRole("heading")
    .map((heading) => heading.textContent?.split(" · ")[0]);
}

function chartRows(deckPanel: HTMLElement, chart: string) {
  return within(within(deckPanel).getByRole("list", { name: chart }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);
}

function leaveWarns(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

// The season workspace with week 1 open (#914). A test holds, refuses or answers the season's next read, locks week 1,
// and holds the deck's detail; another page's Weekly Add save makes this page load the week again, and a new lock or a
// failed read before makes it read the season.
function changingSeasonWorkspace() {
  const season: { answer: "active" | "archived" | "error"; held: Promise<void> | null } = {
    answer: "active",
    held: null
  };
  const week = { locked: false };
  const deckDetail: { held: Promise<void> | null } = { held: null };
  // Every season and deck-detail answer sent so far, so a test can wait until the page has them.
  const seasonAnswers: Promise<unknown>[] = [];
  const deckDetailAnswers: Promise<unknown>[] = [];
  const baseFetch = seasonFetch();
  const answerSeason = async (input: RequestInfo | URL, init?: RequestInit) => {
    await season.held;
    if (season.answer === "error") {
      return jsonResponse({ detail: { code: "internal_error", message: "Try again." } }, { status: 500 });
    }
    const body = (await (await baseFetch(input, init)).json()) as { season: Record<string, unknown> };
    return jsonResponse({ season: { ...body.season, status: season.answer } });
  };
  const answerDeckDetail = async (input: RequestInfo | URL, init?: RequestInit) => {
    await deckDetail.held;
    return baseFetch(input, init);
  };
  // Waits for every answer sent that isn't held, then for the page to take them in.
  const settled = () =>
    act(async () => {
      await Promise.allSettled([...(season.held ? [] : seasonAnswers), ...(deckDetail.held ? [] : deckDetailAnswers)]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = requestUrl(input);
    if (pathname.endsWith("/seasons/season-1")) {
      const answer = answerSeason(input, init);
      seasonAnswers.push(answer);
      return answer;
    }
    if (pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-1")) {
      const answer = answerDeckDetail(input, init);
      deckDetailAnswers.push(answer);
      return answer;
    }
    if (pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
      const lockedWeek = { submitted_cards: 0, week_number: 1 };
      return jsonResponse({
        submission: {
          allowance: {
            allowance_cards: 6,
            bye_cards: 0,
            eligible: true,
            locked_weeks: week.locked ? [lockedWeek] : [],
            open_weeks: week.locked
              ? []
              : [{ ...lockedWeek, closes_at: "2026-06-09T04:00:00Z", closes_with: "round_end", eligible: true }],
            remaining_cards: 6,
            season_card_cap: 84,
            season_remaining_cards: 84,
            season_submitted_cards: 0,
            submitted_cards: 0,
            week_number: 1
          },
          items: [],
          version: null,
          week_number: 1
        }
      });
    }
    return baseFetch(input, init);
  }) as unknown as typeof fetch;
  const otherPage = new BroadcastChannel("psl");
  onTestFinished(() => otherPage.close());
  const seasonReads = () => fetchCalls((pathname) => pathname.endsWith("/seasons/season-1")).length;
  const announcePoolChange = (deckIds: string[]) =>
    otherPage.postMessage({ deckIds, from: "other-page", seasonId: "season-1", type: "season-pool-changed" });
  return {
    deckDetail,
    season,
    settled,
    // Week 1 locks, as archiving does, and the page reads the season again, which answers `answer`. Unless the
    // read is held, this waits until the page has the answer. The save that locked it may change `changedDeckIds`.
    async lockWeekAndReadSeason(answer: "active" | "archived" | "error", changedDeckIds: string[] = []) {
      const readsBefore = seasonReads();
      season.answer = answer;
      week.locked = true;
      announcePoolChange(changedDeckIds);
      await waitFor(() => expect(seasonReads()).toBe(readsBefore + 1));
      await settled();
    }
  };
}

describe("Active deck workspace", () => {
  it("heads the deck with its name, count against the minimum, and unsaved state", async () => {
    globalThis.fetch = profileFetch("owned-bolt") as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Burn");

    expect(within(deckPanel).getByRole("heading", { name: "Burn" })).toBeTruthy();
    // Safari drops list semantics from an unstyled list unless the role is explicit; jsdom does not.
    expect(deckStatus(deckPanel).getAttribute("role")).toBe("list");
    expect(within(deckStatus(deckPanel)).getByText(deckCount("0 of 60 cards"))).toBeTruthy();
    expect(within(deckStatus(deckPanel)).queryByText("Unsaved changes")).toBeNull();

    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);

    const status = deckStatus(deckPanel);
    expect(within(status).getByText(deckCount("1 of 60 cards"))).toBeTruthy();
    expect(within(status).getByText("Unsaved changes")).toBeTruthy();
    expect(within(status).queryByText("Ownership warning")).toBeNull();
    expect(status.textContent).not.toMatch(/legal/i);

    const actions = within(deckPanel).getByRole("group", { name: "Deck actions" });
    expect(within(actions).queryByRole("button", { name: "Export to Profile" })).toBeNull();
    await user.click(within(actions).getByRole("button", { name: "Discard Deck" }));
    await confirmStep(user, "Discard Deck");

    expect(within(deckStatus(deckPanel)).getByText(deckCount("0 of 60 cards"))).toBeTruthy();
    expect(within(deckStatus(deckPanel)).queryByText("Unsaved changes")).toBeNull();
  });

  it("starts the deck's context row with ‹ Decks and ends it with Discard and Save deck (#674)", async () => {
    globalThis.fetch = profileFetch("owned-bolt") as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await createDeckFromHome(user, "Burn");

    const actions = within(deckPanel).getByRole("group", { name: "Deck actions" });
    const buttons = within(actions).getAllByRole("button");
    expect(buttons[0]?.getAttribute("aria-label")).toBe("Back to Decks");
    expect(buttons.slice(-2).map((button) => button.getAttribute("aria-label"))).toEqual(["Discard Deck", "Save Deck"]);

    await user.click(within(actions).getByRole("button", { name: "Back to Decks" }));

    expect(await screen.findByRole("button", { name: /^Burn.*cards/ })).toBeTruthy();
  });

  // The server checks the saved Vault, so a Vault that failed to load here changes nothing (#495).
  it.each(["empty", "error"] as const)("shows the server's ownership warning when the Vault load is %s", async (vault) => {
    globalThis.fetch = profileFetch(vault) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Control");
    await addSearchCardToDeck(user, searchPanel, deckPanel, COUNTERSPELL_CARD);

    expect(within(deckStatus(deckPanel)).getByText(deckCount("1 of 60 cards"))).toBeTruthy();
    expect(await within(deckStatus(deckPanel)).findByText("Ownership warning")).toBeTruthy();
  });

  it("surfaces the season copy-limit warning and keeps Export to Profile with the deck actions", async () => {
    globalThis.fetch = seasonFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");

    expect(within(deckPanel).getByRole("heading", { name: "Copy Limit Deck" })).toBeTruthy();
    const status = deckStatus(deckPanel);
    expect(within(status).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
    expect(await within(status).findByText("Copy-limit warning")).toBeTruthy();
    expect(within(status).queryByText("Ownership warning")).toBeNull();
    expect(status.textContent).not.toMatch(/legal/i);

    const actions = within(deckPanel).getByRole("group", { name: "Deck actions" });
    expect(within(actions).getByRole("button", { name: "Export to Profile" })).toBeTruthy();
  });

  // An archived season is frozen (#914): its decks open, export and go to the Profile, but never change.
  it.each([
    ["active", true],
    ["archived", false]
  ] as const)("offers changes to an %s season's decks: %s; exports either way (#914)", async (status, canChange) => {
    globalThis.fetch = seasonFetch({ status }) as unknown as typeof fetch;
    const user = userEvent.setup();
    const shows = (scope: HTMLElement, name: string) => within(scope).queryByRole("button", { name }) !== null;

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openPaneModule(user, "right", "Decks");
    const deckBox = await screen.findByRole("article", { name: "Copy Limit Deck deck" });
    // The season loads beside the decks, and says whether they can change.
    await waitFor(() => expect(shows(document.body, "New season deck")).toBe(canChange));
    expect(
      ["Rename", "Change cover of", "Copy", "Delete"].map((action) => shows(deckBox, `${action} Copy Limit Deck`))
    ).toEqual([canChange, canChange, canChange, canChange]);
    expect(shows(deckBox, "Export Copy Limit Deck")).toBe(true);

    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    const actions = within(deckPanel).getByRole("group", { name: "Deck actions" });
    expect(
      ["Rename deck", "Change cover", "Copy deck", "Delete deck", "Discard Deck", "Save Deck"].map((name) =>
        shows(actions, name)
      )
    ).toEqual([canChange, canChange, canChange, canChange, canChange, canChange]);
    expect([shows(actions, "Export"), shows(actions, "Export to Profile")]).toEqual([true, true]);
    // Its cards stay as saved: no card leaves the deck.
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));
    await within(deckPanel).findByRole("button", { name: "View details for Lightning Bolt" });
    expect(shows(deckListRow(deckPanel, "Lightning Bolt"), "Delete Lightning Bolt")).toBe(canChange);
  });

  // Not knowing yet is not knowing it isn't archived (#914): until the season answers, its decks open and export only.
  it.each([
    ["active", true],
    ["archived", false]
  ] as const)("keeps a season's decks unchanged until the season answers %s: %s (#914)", async (status, canChange) => {
    const baseFetch = seasonFetch({ status });
    let answerSeason: () => void = () => undefined;
    const seasonAnswered = new Promise<void>((resolve) => {
      answerSeason = resolve;
    });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (requestUrl(input).pathname.endsWith("/seasons/season-1")) {
        await seasonAnswered;
      }
      return baseFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    const shows = (name: string) => screen.queryByRole("button", { name }) !== null;

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openPaneModule(user, "right", "Decks");
    await screen.findByRole("article", { name: "Copy Limit Deck deck" });
    expect([shows("New season deck"), shows("Rename Copy Limit Deck"), shows("Export Copy Limit Deck")]).toEqual([
      false,
      false,
      true
    ]);

    await act(async () => answerSeason());
    await waitFor(() => expect(shows("New season deck")).toBe(canChange));
    expect([shows("Rename Copy Limit Deck"), shows("Export Copy Limit Deck")]).toEqual([canChange, true]);
  });

  it("keeps a season's decks unchanged when the season fails to load, and still opens and exports them (#914)", async () => {
    const baseFetch = seasonFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/seasons/season-1")
        ? jsonResponse({ detail: { code: "internal_error", message: "Try again." } }, { status: 500 })
        : baseFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();
    const shows = (scope: HTMLElement, name: string) => within(scope).queryByRole("button", { name }) !== null;

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    const actions = within(deckPanel).getByRole("group", { name: "Deck actions" });

    expect(["Rename deck", "Save Deck", "Export", "Export to Profile"].map((name) => shows(actions, name))).toEqual([
      false,
      false,
      true,
      true
    ]);
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));
    await within(deckPanel).findByRole("button", { name: "View details for Lightning Bolt" });
    expect(shows(deckListRow(deckPanel, "Lightning Bolt"), "Delete Lightning Bolt")).toBe(false);
  });

  it("drops an unsaved deck and a typed new deck once a later read finds the season archived (#914)", async () => {
    const page = changingSeasonWorkspace();
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));
    await user.click(
      await within(deckListRow(deckPanel, "Lightning Bolt")).findByRole("button", { name: "Delete Lightning Bolt" })
    );
    await confirmStep(user, "Delete card");
    expect(await within(deckPanel).findByText("Unsaved changes")).toBeTruthy();
    await user.click(within(deckPanel).getByRole("button", { name: /^Back to (Season )?decks$/i }));
    await user.click(screen.getByRole("button", { name: "New season deck" }));
    await user.type(screen.getByLabelText("Deck name"), "Sligh");

    await page.lockWeekAndReadSeason("archived");

    await waitFor(() => expect(screen.queryByLabelText("Deck name")).toBeNull());
    const reopened = await openDeckFromHome(user, "Copy Limit Deck");
    expect(within(deckStatus(reopened)).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
    expect(within(reopened).queryByText("Unsaved changes")).toBeNull();
    expect(within(reopened).queryByRole("button", { name: "Save Deck" })).toBeNull();
  });

  // A later read that is out or fails leaves the season unknown (#914): its decks stop changing, and keep the draft.
  it.each([
    ["active", true],
    ["archived", false]
  ] as const)(
    "keeps an unsaved deck while a later season read is out or failed, then follows the next answer, %s (#914)",
    async (answer, keepsDraft) => {
      const page = changingSeasonWorkspace();
      const user = userEvent.setup();
      const shows = (scope: HTMLElement, name: string) => within(scope).queryByRole("button", { name }) !== null;

      renderSeasonVaultRoute();
      await screen.findByRole("group", { name: "Workspace panes" });
      const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
      await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));
      await user.click(
        await within(deckListRow(deckPanel, "Lightning Bolt")).findByRole("button", { name: "Delete Lightning Bolt" })
      );
      await confirmStep(user, "Delete card");
      expect(await within(deckPanel).findByText("Unsaved changes")).toBeTruthy();
      const draftKept = () => {
        expect(within(deckStatus(deckPanel)).getByText(deckCount("0 of 40 cards"))).toBeTruthy();
        expect(within(deckPanel).getByText("Unsaved changes")).toBeTruthy();
        expect(leaveWarns()).toBe(true);
      };

      // The read is out: Save and the deck's other changes go, the draft stays.
      let answerRead: () => void = () => undefined;
      page.season.held = new Promise<void>((resolve) => {
        answerRead = resolve;
      });
      await page.lockWeekAndReadSeason("error");
      await waitFor(() =>
        expect(["Save Deck", "Discard Deck", "Rename deck"].map((name) => shows(deckPanel, name))).toEqual([
          false,
          false,
          false
        ])
      );
      draftKept();

      // It fails: still unknown, so still no changes, and the draft stays.
      answerRead();
      page.season.held = null;
      await page.settled();
      expect(shows(deckPanel, "Save Deck")).toBe(false);
      draftKept();

      // The next Weekly Add answer reads the season again, and the page follows that answer.
      await page.lockWeekAndReadSeason(answer);
      await waitFor(() => expect(shows(deckPanel, "Save Deck")).toBe(keepsDraft));
      if (keepsDraft) {
        draftKept();
      } else {
        expect(within(deckStatus(deckPanel)).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
        expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
      }
      expect(leaveWarns()).toBe(keepsDraft);
      expect(shows(deckPanel, "Export to Profile")).toBe(true);
    }
  );

  // A removal step left open while the season turned out archived changes nothing when confirmed (#914).
  it.each([
    ["one card's", "Delete card"],
    ["the selected cards'", "Delete 3 cards"]
  ] as const)("refuses %s removal confirmed after a later read finds the season archived (#914)", async (_, step) => {
    const page = changingSeasonWorkspace();
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));
    await within(deckPanel).findByRole("button", { name: "View details for Lightning Bolt" });
    const boltRow = within(deckListRow(deckPanel, "Lightning Bolt"));
    if (step === "Delete card") {
      await user.click(boltRow.getByRole("button", { name: "Delete Lightning Bolt" }));
    } else {
      await user.click(boltRow.getByRole("checkbox", { name: "Select Lightning Bolt" }));
      await user.click(within(deckPanel).getByRole("button", { name: "Delete selected deck cards" }));
    }
    const stepDialog = await findStepDialog(step);

    await page.lockWeekAndReadSeason("archived");
    await confirmStep(user, step);

    expect(await within(stepDialog).findByText("Decks can't change once the season is archived.")).toBeTruthy();
    await user.click(within(stepDialog).getByRole("button", { name: "Cancel" }));
    expect(within(deckStatus(deckPanel)).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
    expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
    expect(leaveWarns()).toBe(false);
    expect(within(deckPanel).getByRole("button", { name: "Export to Profile" })).toBeTruthy();
  });

  // A deck change confirmed while a later season read is out waits for its answer (#914): the step says why and sends
  // nothing, and a typed name stays. A new deck and a rename are named once the read is out; the rest were open before.
  it.each(["Create deck", "Rename deck", "Change cover", "Copy Deck", "Delete deck", "Save Deck"] as const)(
    "refuses %s while a later season read is out (#914)",
    async (step) => {
      const page = changingSeasonWorkspace();
      const user = userEvent.setup();
      const deckWrites = () =>
        fetchCalls(
          (pathname, init) =>
            Boolean(init?.method) && pathname.includes("/seasons/season-1/decks") && !pathname.endsWith("/ownership-check")
        ).length;
      let answerRead: () => void = () => undefined;
      onTestFinished(() => answerRead());
      const holdSeasonRead = async () => {
        page.season.held = new Promise<void>((resolve) => {
          answerRead = resolve;
        });
        await page.lockWeekAndReadSeason("active");
      };

      renderSeasonVaultRoute();
      await screen.findByRole("group", { name: "Workspace panes" });
      await openPaneModule(user, "right", "Decks");
      if (step === "Create deck" || step === "Rename deck") {
        if (step === "Create deck") {
          await user.click(await screen.findByRole("button", { name: "New season deck" }));
        } else {
          await user.click(await screen.findByRole("button", { name: "Rename Copy Limit Deck" }));
          await user.clear(screen.getByLabelText("Deck name"));
        }
        await user.type(screen.getByLabelText("Deck name"), "Sligh");
        await holdSeasonRead();
        await user.click(screen.getByRole("button", { name: "Save" }));
      } else if (step === "Change cover") {
        await user.click(await screen.findByRole("button", { name: "Change cover of Copy Limit Deck" }));
        const gallery = screen.getByRole("dialog", { name: "Change cover" });
        await user.click(await within(gallery).findByRole("button", { name: /^Use Lightning Bolt .* as the cover$/ }));
        await findStepDialog(step);
        await holdSeasonRead();
      } else {
        const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
        if (step === "Save Deck") {
          await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));
          await user.click(
            await within(deckListRow(deckPanel, "Lightning Bolt")).findByRole("button", { name: "Delete Lightning Bolt" })
          );
          await confirmStep(user, "Delete card");
          await user.click(await within(deckPanel).findByRole("button", { name: "Save Deck" }));
        } else {
          await user.click(within(deckPanel).getByLabelText("More deck actions"));
          await user.click(within(deckPanel).getByRole("button", { name: step === "Copy Deck" ? "Copy deck" : step }));
        }
        await findStepDialog(step);
        await holdSeasonRead();
      }

      const stepDialog = await findStepDialog(step);
      await confirmStep(user, step);

      expect(await within(stepDialog).findByText("Decks can change once the season loads.")).toBeTruthy();
      expect(deckWrites()).toBe(0);
      await user.click(within(stepDialog).getByRole("button", { name: "Cancel" }));
      if (step === "Create deck" || step === "Rename deck") {
        expect((screen.getByLabelText("Deck name") as HTMLInputElement).value).toBe("Sligh");
      }
    }
  );

  it("renames a season deck in place from its header through the confirm step, and tells other windows (#466)", async () => {
    const seasonResponses = seasonFetch();
    let isRenamed = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = requestUrl(input).pathname;
      if (init?.method === "PATCH" && pathname.endsWith("/seasons/season-1/decks/season-deck-1")) {
        isRenamed = true;
        return jsonResponse({ deck: { ...SEASON_DECK_SUMMARY, name: "Bolt Tribal" } });
      }
      // The deck list the rename settles its name on (AID-414).
      if (isRenamed && !init?.method && pathname.endsWith("/seasons/season-1/decks/user-1")) {
        return jsonResponse({ decks: [{ ...SEASON_DECK_SUMMARY, name: "Bolt Tribal" }] });
      }
      return seasonResponses(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const otherPage = new BroadcastChannel("psl");
    const heard = vi.fn();
    otherPage.onmessage = (event: MessageEvent) => heard(event.data);
    onTestFinished(() => otherPage.close());
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    await user.click(within(deckPanel).getByRole("button", { name: "Rename deck" }));
    const field = within(deckPanel).getByLabelText("Deck name");
    await user.clear(field);
    await user.type(field, "Bolt Tribal{Enter}");
    await confirmStep(user, "Rename deck");

    expect(await screen.findByText("Deck renamed to Bolt Tribal.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/decks/season-deck-1",
      expect.objectContaining({ body: JSON.stringify({ name: "Bolt Tribal" }), method: "PATCH" })
    );
    const renamedPanel = screen.getByRole("region", { name: "Bolt Tribal" });
    expect(within(renamedPanel).getByRole("heading", { name: "Bolt Tribal" })).toBeTruthy();
    // The deck keeps its cards and status.
    expect(within(deckStatus(renamedPanel)).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
    await waitFor(() =>
      expect(heard).toHaveBeenCalledWith(
        expect.objectContaining({ deckId: "season-deck-1", name: "Bolt Tribal", seasonId: "season-1", type: "deck-renamed" })
      )
    );
  });

  it("numbers the mobile panes as source then deck and keeps their names and touch-sized actions", async () => {
    globalThis.fetch = profileFetch("owned-bolt") as unknown as typeof fetch;

    renderVaultRoute();
    const switcher = await screen.findByRole("group", { name: "Workspace panes" });
    const [sourceButton, deckButton] = within(switcher).getAllByRole("button");

    // Each pane is named for what it shows, on phones as on desktop: an empty one for its home (#682).
    expect(sourceButton?.getAttribute("aria-label")).toBe("Left home workspace");
    expect(deckButton?.getAttribute("aria-label")).toBe("Right home workspace");
    expect(sourceButton?.textContent).toBe("1Left home");
    expect(deckButton?.textContent).toBe("2Right home");
    for (const step of switcher.querySelectorAll(".psl-vault-mobile-pane-step")) {
      expect(step.getAttribute("aria-hidden")).toBe("true");
    }
    // The context rows' buttons are the shared 36px button on phones too: no phone rule resizes them (#784).
    expect(cssAtRuleBlock("@media screen and (max-width: 1050px)")).not.toContain(".psl-vault-context-row .button");
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div class="psl-vault-context-row"><button class="button" id="context-action">Import</button></div>'
    );
    expect(cascadedValue(document.getElementById("context-action")!, "min-block-size")).toBe("var(--control-size)");
  });

  it("numbers the mobile steps from the open panes when the deck sits on the left", async () => {
    globalThis.fetch = profileFetch("owned-bolt") as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    const switcher = await screen.findByRole("group", { name: "Workspace panes" });
    await createDeckFromHome(user, "Burn", "left");
    await openSourceFromHome(user, "Card Search", "right");

    const [sourceButton, deckButton] = within(switcher).getAllByRole("button");
    expect(sourceButton?.getAttribute("aria-label")).toBe("Card search workspace");
    expect(sourceButton?.textContent).toBe("1Card search");
    expect(sourceButton?.getAttribute("aria-controls")).toBe("deck-builder-workspace-pane");
    expect(deckButton?.getAttribute("aria-label")).toBe("Decks workspace");
    expect(deckButton?.textContent).toBe("2Decks");
    expect(deckButton?.getAttribute("aria-controls")).toBe("vault-workspace-pane");

    await user.click(sourceButton as HTMLElement);
    expect(workspacePane("right").className).toContain("psl-vault-mobile-pane-active");
    await user.click(deckButton as HTMLElement);
    expect(workspacePane("left").className).toContain("psl-vault-mobile-pane-active");
  });

  it.each([
    { workspace: "profile", source: "Vault" },
    { workspace: "season", source: "Season pool" }
  ])("labels the empty left pane as home while the right pane shows the $workspace source", async ({ workspace, source }) => {
    const isSeason = workspace === "season";
    globalThis.fetch = (isSeason ? seasonFetch() : profileFetch("owned-bolt")) as unknown as typeof fetch;
    const user = userEvent.setup();

    if (isSeason) {
      renderSeasonVaultRoute();
    } else {
      renderVaultRoute();
    }
    const switcher = await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: new RegExp(`^open right ${source}$`, "i") }));

    const buttons = within(switcher).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Left home workspace",
      `${source} workspace`
    ]);
    expect(buttons.map((button) => button.textContent)).toEqual(["1Left home", `2${source}`]);
  });

  it("checks the open deck again once a Vault save changes what the user owns", async () => {
    let isCounterspellSaved = false;
    let checksAfterSave = 0;
    const baseFetch = profileFetch("empty");
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = requestUrl(input);
      if (pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        isCounterspellSaved = true;
      }
      if (pathname.endsWith("/profile/me/decks/ownership-check") && isCounterspellSaved) {
        checksAfterSave += 1;
        return jsonResponse(ownershipCheckBody([]));
      }
      return baseFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Control");
    await addSearchCardToDeck(user, searchPanel, deckPanel, COUNTERSPELL_CARD);
    expect(await within(deckStatus(deckPanel)).findByText("Ownership warning")).toBeTruthy();

    await user.click(within(deckPanel).getByRole("tab", { name: "Vault" }));
    const vaultPanel = screen.getByRole("region", { name: "Vault" });
    await addSearchCardToVault(user, searchPanel, vaultPanel, COUNTERSPELL_CARD);
    const saveVault = screen.getByRole("button", { name: "Save Vault" });
    await waitFor(() => {
      expect(saveVault).toHaveProperty("disabled", false);
    });
    await user.click(saveVault);
    await confirmStep(user, "Save Vault");
    // The save alone sends the deck's draft to be checked again.
    await waitFor(() => {
      expect(checksAfterSave).toBe(1);
    });

    await user.click(within(vaultPanel).getByRole("tab", { name: "Decks" }));
    const reopenedDeckPanel = await openDeckFromHome(user, "Control");
    await waitFor(() => {
      expect(within(deckStatus(reopenedDeckPanel)).queryByText("Ownership warning")).toBeNull();
    });
    expect(within(deckStatus(reopenedDeckPanel)).queryByText("Checking ownership")).toBeNull();
  });

  it("keeps every header toolbar button compact, including at 768px", () => {
    expect(normalizedAppStyles).toMatch(
      /\n\.psl-active-deck-controls \.button\.psl-vault-toolbar-button \{\n {2}width: auto;/
    );
  });

  it("lists the deck by type with quantity, mana cost and the copy-limit warning without dirtying it", async () => {
    globalThis.fetch = seasonFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    await within(deckPanel).findByRole("article", { name: "Lightning Bolt" });

    const gridButton = within(deckCardView(deckPanel)).getByRole("button", { name: "Grid view" });
    expect(gridButton.getAttribute("aria-pressed")).toBe("true");
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));

    expect(within(deckPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    const row = deckListRow(deckPanel, "Lightning Bolt");
    expect(within(deckList(deckPanel)).getByRole("region", { name: "Instants" }).contains(row)).toBe(true);
    expect(within(row).getByText("3")).toBeTruthy();
    expect(within(row).getByLabelText(/^Mana cost/)).toBeTruthy();
    // A warning is its icon only (AID-698): the title and hidden text name it. Safari needs the explicit list role.
    expect((await within(row).findByTitle("Copy limit warning")).querySelector(".is-sr-only")?.textContent).toBe(
      "Copy limit warning"
    );
    expect(row.textContent).toContain("Copy limit warning");
    expect(within(row).queryByTitle("Ownership warning")).toBeNull();
    expect(row.closest("ul")?.getAttribute("role")).toBe("list");
    expect(within(deckStatus(deckPanel)).queryByText("Unsaved changes")).toBeNull();

    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "Grid view" }));

    expect(within(deckPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    const status = deckStatus(deckPanel);
    expect(within(status).getByText(deckCount("3 of 40 cards"))).toBeTruthy();
    expect(within(status).queryByText("Unsaved changes")).toBeNull();
  });

  it("keeps card details, drag-out, bulk delete and row delete working in the list", async () => {
    globalThis.fetch = profileFetch("owned-bolt") as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Burn");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD, 2);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);
    await addSearchCardToDeck(user, searchPanel, deckPanel, COUNTERSPELL_CARD);
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));

    expect(deckListGroupNames(deckPanel)).toEqual(["Creatures", "Instants"]);
    // The test Vault owns Lightning Bolt only.
    expect(await within(deckListRow(deckPanel, "Counterspell")).findByTitle("Ownership warning")).toBeTruthy();
    expect(within(deckListRow(deckPanel, "Lightning Bolt")).queryByTitle("Ownership warning")).toBeNull();

    await user.click(within(deckListRow(deckPanel, "Serra Angel")).getByRole("button", { name: "View details for Serra Angel" }));
    expect(await screen.findByRole("dialog", { name: "Serra Angel details" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Serra Angel details" })).toBeNull();

    // Rows drag only by their handle.
    const boltRow = deckListRow(deckPanel, "Lightning Bolt");
    expect(boltRow.getAttribute("draggable")).toBeNull();
    const handle = boltRow.querySelector(".psl-active-deck-list-drag-handle") as HTMLElement;
    expect(handle.getAttribute("draggable")).toBe("true");
    const drag = dragEventInit();
    fireEvent.dragStart(handle, drag);
    fireEvent.mouseDown(handle, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(searchPanel, { clientX: 80, clientY: 80 });
    fireEvent.dragEnd(handle, drag);
    await confirmStep(user, "Remove card");
    await waitFor(() => {
      expect(within(deckStatus(deckPanel)).getByText(deckCount("3 of 60 cards"))).toBeTruthy();
    });

    // The 14px box sits on its 24px target with no label around it, so the row keeps the mockup's height (#684, #788).
    const counterspellBox = within(deckListRow(deckPanel, "Counterspell")).getByRole("checkbox", {
      name: "Select Counterspell"
    });
    expect(counterspellBox.parentElement?.tagName).toBe("LI");
    await user.click(counterspellBox);
    expect(counterspellBox).toHaveProperty("checked", true);
    await user.click(within(deckPanel).getByRole("button", { name: "Delete selected deck cards" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "Delete selected deck cards" })).getByRole("button", { name: "Delete card" })
    );
    await waitFor(() => {
      expect(within(deckList(deckPanel)).queryByRole("button", { name: "View details for Counterspell" })).toBeNull();
    });
    expect(within(deckListRow(deckPanel, "Lightning Bolt")).getByText("1")).toBeTruthy();

    await user.click(within(deckListRow(deckPanel, "Serra Angel")).getByRole("button", { name: "Delete Serra Angel" }));
    expect(within(await findStepDialog("Delete card")).getByText("Remove Serra Angel from Burn?")).toBeTruthy();
    await confirmStep(user, "Delete card");
    expect(await screen.findByText("1 card removed from Burn. Save Deck to keep this.")).toBeTruthy();

    expect(deckListGroupNames(deckPanel)).toEqual(["Instants"]);
    expect(within(deckStatus(deckPanel)).getByText(deckCount("1 of 60 cards"))).toBeTruthy();
  }, 15000);

  it("keeps each row on one line: the name gives way, never Delete or the cost (#788)", () => {
    expect(normalizedAppStyles).toMatch(
      /\n\.psl-active-deck-list-row \.psl-card-modal-mana-cost,\n\.psl-active-deck-list-row > \.psl-icon-action \{\n {2}flex: none;/
    );
    expect(normalizedAppStyles).toMatch(/\n\.psl-active-deck-list-row \{\n(?: {2}[^\n]*\n)* {2}flex-wrap: nowrap;/);
    expect(normalizedAppStyles).toMatch(/\n\.psl-active-deck-list-name \{\n {2}flex: 1 1 0;/);
  });

  it("charts the whole draft by color, mana value and type, live and regardless of the deck filter", async () => {
    globalThis.fetch = profileFetch("owned-bolt") as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Burn");
    expect(within(deckPanel).queryByText("Deck composition")).toBeNull();

    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD, 2);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);

    expect(within(deckPanel).getByText("Deck composition")).toBeTruthy();
    // Only the deck's colors, each a pip and its count (#788).
    expect(chartRows(deckPanel, "Colors")).toEqual(["White: 1", "Red: 2"]);
    expect(chartRows(deckPanel, "Mana value curve")).toEqual([
      "0: 0",
      "1: 2",
      "2: 0",
      "3: 0",
      "4: 0",
      "5: 1",
      "6: 0",
      "7+: 0"
    ]);
    expect(chartRows(deckPanel, "Card types")).toEqual(["Creatures: 1", "Instants: 2"]);
    // The counts carry the values; the bars are decoration.
    for (const bar of deckPanel.querySelectorAll(".psl-deck-analytics-bar")) {
      expect(bar.getAttribute("aria-hidden")).toBe("true");
    }

    await addSearchCardToDeck(user, searchPanel, deckPanel, COUNTERSPELL_CARD);
    expect(chartRows(deckPanel, "Colors")).toContain("Blue: 1");
    expect(chartRows(deckPanel, "Card types")).toEqual(["Creatures: 1", "Instants: 3"]);

    await user.type(within(deckPanel).getByLabelText("Deck search"), "Serra");
    await waitFor(() => {
      expect(within(deckPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    });
    expect(chartRows(deckPanel, "Card types")).toEqual(["Creatures: 1", "Instants: 3"]);

    const actions = within(deckPanel).getByRole("group", { name: "Deck actions" });
    await user.click(within(actions).getByRole("button", { name: "Discard Deck" }));
    await confirmStep(user, "Discard Deck");
    expect(within(deckPanel).queryByText("Deck composition")).toBeNull();
  }, 15000);

  it("charts a saved deck without marking it unsaved", async () => {
    globalThis.fetch = seasonFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    await within(deckPanel).findByRole("article", { name: "Lightning Bolt" });

    expect(chartRows(deckPanel, "Colors")).toContain("Red: 3");
    expect(chartRows(deckPanel, "Mana value curve")).toContain("1: 3");
    expect(chartRows(deckPanel, "Card types")).toEqual(["Instants: 3"]);
    expect(within(deckStatus(deckPanel)).queryByText("Unsaved changes")).toBeNull();
  });

  it("charts a deck loaded from the deck API by mana value, and again after it saves", async () => {
    // The deck API sends mana values as decimal strings. The Plains stays off the curve.
    const savedCards = [
      { ...PROFILE_VAULT_LIGHTNING_BOLT_CARD, cardId: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id, selectedCardId: "selected-1" },
      { ...PROFILE_VAULT_SERRA_ANGEL_CARD, cardId: PROFILE_VAULT_SERRA_ANGEL_CARD.id, manaValue: "5.0", selectedCardId: "selected-2" },
      {
        cardId: "plains-fdn-272",
        collectorNumber: "272",
        manaCost: "",
        manaValue: "0",
        name: "Plains",
        rarity: "common",
        selectedCardId: "selected-3",
        setCode: "fdn",
        setName: "Foundations",
        typeLine: "Basic Land — Plains"
      }
    ];
    const savedCounterspell = {
      cardId: "counterspell-mh2-267",
      collectorNumber: "267",
      manaCost: "{U}{U}",
      manaValue: "2",
      name: "Counterspell",
      rarity: "uncommon",
      selectedCardId: "selected-4",
      setCode: "mh2",
      setName: "Modern Horizons 2",
      typeLine: "Instant"
    };
    const listedDeck = (profileDeckEnvelope({ cardCount: savedCards.length }) as { deck: unknown }).deck;
    const baseFetch = profileFetch("owned-bolt");
    const save = holdSave(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = requestUrl(input);
      if (!init?.method && pathname.endsWith("/profile/me/decks")) {
        return jsonResponse(profileDeckListEnvelope([listedDeck]));
      }
      if (!init?.method && pathname.endsWith("/profile/me/decks/deck-1")) {
        return jsonResponse(profileDeckDetailEnvelope({ cards: savedCards }));
      }
      return baseFetch(input, init);
    }, "/profile/me/decks/deck-1/cards");
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await openDeckFromHome(user, "Deck 1");
    await within(deckPanel).findByRole("article", { name: "Serra Angel" });

    expect(chartRows(deckPanel, "Mana value curve")).toEqual(["0: 0", "1: 1", "2: 0", "3: 0", "4: 0", "5: 1", "6: 0", "7+: 0"]);

    await addSearchCardToDeck(user, searchPanel, deckPanel, COUNTERSPELL_CARD);
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");
    await waitFor(() => expect(save.answer).toBeDefined());
    await act(async () =>
      save.answer?.(jsonResponse(profileDeckDetailEnvelope({ cards: [...savedCards, savedCounterspell] })))
    );

    await within(deckPanel).findByRole("button", { name: "Save Deck" });
    expect(within(deckStatus(deckPanel)).queryByText("Unsaved changes")).toBeNull();
    expect(chartRows(deckPanel, "Mana value curve")).toEqual(["0: 0", "1: 1", "2: 1", "3: 0", "4: 0", "5: 1", "6: 0", "7+: 0"]);
  });

  // The owner's decision in #674: no match information in the deck editor, played or not.
  it("shows no match information in a season deck, played or not (#674)", async () => {
    globalThis.fetch = seasonFetch({
      matches: [
        seasonDeckMatch("match-week-1", 1, "Rival", true, [2, 1]),
        seasonDeckMatch("match-week-2", 2, "Other", false, [1, 2])
      ],
      stats: {
        matches_played: 2,
        match_wins: 1,
        match_losses: 1,
        game_wins: 3,
        game_losses: 3,
        match_win_rate: "50%",
        game_win_rate: "50%",
        last_played_at: "2026-07-11T20:00:00Z"
      }
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    expect(await within(deckPanel).findByText(deckCount("3 of 40 cards"))).toBeTruthy();

    expect(within(deckPanel).queryByRole("region", { name: "Matches with this deck" })).toBeNull();
    expect(within(deckPanel).queryByText("match win rate")).toBeNull();
    expect(within(deckPanel).queryByText("1-1 record")).toBeNull();
    expect(within(deckPanel).queryByText("This deck hasn't been played yet.")).toBeNull();
    expect(within(deckPanel).queryAllByRole("link")).toEqual([]);
  });

  it("shows the error when a season deck's detail fails to load", async () => {
    const baseFetch = seasonFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-1")
        ? jsonResponse({ error: { code: "server_error", message: "Deck unavailable." } }, { status: 500 })
        : baseFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");

    expect(await within(deckPanel).findByText("The request could not be completed. Please try again.")).toBeTruthy();
  });

  it("flows whole type groups into 1, 2 or 3 columns by deck pane width", () => {
    expect(normalizedAppStyles).toMatch(/\n\.psl-active-deck-list \{\n(?: {2}[^\n]*\n)* {2}container-type: inline-size;/);
    expect(normalizedAppStyles).toMatch(/\n\.psl-active-deck-list-group \{\n(?: {2}[^\n]*\n)* {2}break-inside: avoid;/);
    expect(cssAtRuleBlock("@container (min-width: 34rem)")).toMatch(/\.psl-active-deck-list-columns \{\n {4}columns: 2;/);
    expect(cssAtRuleBlock("@container (min-width: 54rem)")).toMatch(/\.psl-active-deck-list-columns \{\n {4}columns: 3;/);
  });
});

describe("Workspace pane collapse", () => {
  // Each pane's edge bar names its module (#682).
  const workspaces = [
    { workspace: "profile", source: "Vault", deck: "Burn", deckModule: "Decks" },
    { workspace: "season", source: "Season pool", deck: "Copy Limit Deck", deckModule: "Season decks" }
  ] as const;

  async function renderWorkspace(workspace: "profile" | "season") {
    globalThis.fetch = (workspace === "season" ? seasonFetch() : profileFetch("owned-bolt")) as unknown as typeof fetch;
    const user = userEvent.setup();
    if (workspace === "season") {
      renderSeasonVaultRoute();
    } else {
      renderVaultRoute();
    }
    const switcher = await screen.findByRole("group", { name: "Workspace panes" });
    const leftPane = workspacePane("left");
    const rightPane = workspacePane("right");
    return { leftPane, rightPane, switcher, user, workspaceGrid: leftPane.parentElement as HTMLElement };
  }

  it.each(workspaces)(
    "collapses the left pane to a $source edge bar and restores it unchanged ($workspace)",
    async ({ workspace, source }) => {
      const { leftPane, rightPane, switcher, user, workspaceGrid } = await renderWorkspace(workspace);
      await user.click(screen.getByRole("button", { name: new RegExp(`^open left ${source}$`, "i") }));
      const sourcePanel = screen.getByRole("region", { name: source });
      const searchInput = within(sourcePanel).getByLabelText("Card search", { selector: "input" }) as HTMLInputElement;
      await user.type(searchInput, "Bolt");

      const toggle = within(leftPane).getByRole("button", { name: "Collapse left pane" });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(toggle.getAttribute("aria-controls")).toBe("vault-workspace-pane");
      await user.click(toggle);

      expect(leftPane.className).toContain("psl-vault-pane-collapsed");
      expect(rightPane.className).not.toContain("psl-vault-pane-collapsed");
      expect(workspaceGrid.className).toContain("psl-vault-deck-workspace-left-collapsed");
      // The same control becomes the edge bar, so keyboard focus stays on it.
      expect(within(leftPane).getByRole("button", { name: `Expand left pane: ${source}` })).toBe(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(toggle.getAttribute("aria-controls")).toBe("vault-workspace-pane");
      expect(toggle.textContent).toBe(source);
      expect(document.activeElement).toBe(toggle);
      expect(screen.queryByRole("button", { name: "Collapse right pane" })).toBeNull();

      // The small-screen switcher keeps choosing panes while the desktop layout has one collapsed.
      await user.click(within(switcher).getByRole("button", { name: "Right home workspace" }));
      expect(rightPane.className).toContain("psl-vault-mobile-pane-active");
      await user.click(within(switcher).getByRole("button", { name: `${source} workspace` }));
      expect(leftPane.className).toContain("psl-vault-mobile-pane-active");

      await user.click(toggle);
      expect(leftPane.className).not.toContain("psl-vault-pane-collapsed");
      expect(workspaceGrid.className).toBe("psl-vault-deck-workspace");
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByRole("region", { name: source })).toBe(sourcePanel);
      expect(searchInput.value).toBe("Bolt");
      expect(within(rightPane).getByRole("button", { name: "Collapse right pane" })).toBeTruthy();
    }
  );

  it.each(workspaces)(
    "collapses the right pane to a $deckModule edge bar and keeps the active deck ($workspace)",
    async ({ workspace, deck, deckModule }) => {
      const { leftPane, rightPane, user, workspaceGrid } = await renderWorkspace(workspace);
      const deckPanel = workspace === "season" ? await openDeckFromHome(user, deck) : await createDeckFromHome(user, deck);

      const toggle = within(rightPane).getByRole("button", { name: "Collapse right pane" });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(toggle.getAttribute("aria-controls")).toBe("deck-builder-workspace-pane");
      await user.click(toggle);

      expect(rightPane.className).toContain("psl-vault-pane-collapsed");
      expect(leftPane.className).not.toContain("psl-vault-pane-collapsed");
      expect(workspaceGrid.className).toContain("psl-vault-deck-workspace-right-collapsed");
      expect(within(rightPane).getByRole("button", { name: `Expand right pane: ${deckModule}` })).toBe(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(toggle.textContent).toBe(deckModule);
      expect(screen.queryByRole("button", { name: "Collapse left pane" })).toBeNull();

      await user.click(toggle);
      expect(rightPane.className).not.toContain("psl-vault-pane-collapsed");
      expect(workspaceGrid.className).toBe("psl-vault-deck-workspace");
      expect(screen.getByRole("region", { name: deck })).toBe(deckPanel);
      expect(within(deckPanel).getByRole("heading", { name: deck })).toBeTruthy();
      expect(within(leftPane).getByRole("button", { name: "Collapse left pane" })).toBeTruthy();
    }
  );

  it("collapses panes on desktop layouts only, leaving the small-screen switcher in charge", () => {
    expect(normalizedAppStyles).toContain(".psl-vault-pane-toggle {\n  display: none;\n}");
    const desktop = cssAtRuleBlock("@media screen and (min-width: 1051px)");
    expect(desktop).toMatch(/\.psl-vault-pane-toggle \{\n(?: {4}[^\n]*\n)* {4}display: inline-flex;/);
    expect(desktop).toContain(".psl-vault-deck-workspace-left-collapsed {\n    grid-template-columns: auto minmax(0, 1fr);");
    expect(desktop).toContain(".psl-vault-deck-workspace-right-collapsed {\n    grid-template-columns: minmax(0, 1fr) auto;");
    expect(desktop).toContain(".psl-vault-pane-collapsed > :not(.psl-vault-pane-toggle) {\n    display: none;");
    expect(cssAtRuleBlock("@media screen and (max-width: 1050px)")).not.toContain("collapsed");
  });
});

const CARD_RECORD = {
  matches_played: 2,
  match_wins: 1,
  match_losses: 1,
  game_wins: 2,
  game_losses: 3,
  match_win_rate: "50%",
  game_win_rate: "40%",
  last_played_at: "2026-07-11T20:00:00Z"
};

function seasonCardUsageFetch(pool?: () => Promise<Response | null>) {
  const baseFetch = seasonFetch();
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = requestUrl(input);
    if (pathname.endsWith("/seasons/season-1/card-usage")) {
      return jsonResponse({
        decks: [{ id: "season-deck-1", name: "Copy Limit Deck", copy_count: 3 }],
        record: CARD_RECORD
      });
    }
    if (pool && pathname.endsWith("/seasons/season-1/card-pools/user-1")) {
      const response = await pool();
      if (response) {
        return response;
      }
    }
    return baseFetch(input, init);
  });
}

describe("Card pop-up usage", () => {
  it("counts the unsaved Vault draft, lists owned printings and opens a profile deck from its tag", async () => {
    const baseFetch = profileFetch("owned-bolt");
    const burn = (profileDeckEnvelope({ deckId: "deck-1", name: "Burn", cardCount: 2 }) as { deck: unknown }).deck;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = requestUrl(input);
      if (pathname.endsWith("/profile/me/decks/card-usage")) {
        return jsonResponse({ decks: [{ id: "deck-1", name: "Burn", copy_count: 2 }] });
      }
      if (pathname.endsWith("/profile/me/decks/deck-1") && !init?.method) {
        const bolt = {
          cardId: "lightning-bolt-m10-146",
          collectorNumber: "146",
          manaCost: "{R}",
          manaValue: "1",
          name: "Lightning Bolt",
          rarity: "common",
          setCode: "M10",
          setName: "Magic 2010",
          typeLine: "Instant"
        };
        return jsonResponse(
          profileDeckDetailEnvelope({
            cards: [
              { ...bolt, selectedCardId: "selected-1" },
              { ...bolt, selectedCardId: "selected-2" }
            ],
            name: "Burn"
          })
        );
      }
      if (pathname.endsWith("/profile/me/decks") && !init?.method) {
        return jsonResponse(profileDeckListEnvelope([burn]));
      }
      return baseFetch(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });
    // Unsaved: a fourth copy of the saved printing, and another printing.
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    // The helper expects one tile per name, so the second printing is dragged in here.
    const promoTile = await findNamedCardTile(searchPanel, PROMO_LIGHTNING_BOLT_CARD);
    await user.click(within(promoTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(promoTile, vaultPanel);
    await waitFor(() => {
      expect(within(vaultPanel).getAllByRole("article", { name: "Lightning Bolt" })).toHaveLength(2);
    });
    const tile = await findNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(tile).getByRole("button", { name: "View details for Lightning Bolt" }));

    const dialog = screen.getByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(dialog).getByText("You own 4")).toBeTruthy();
    expect(within(within(dialog).getByRole("group", { name: "Printings you own" })).getAllByRole("button")).toHaveLength(2);
    const tag = await within(dialog).findByRole("button", { name: "Open Burn, 2 copies" });
    await waitFor(() => {
      expect(tag).toHaveProperty("disabled", false);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/profile/me/decks/card-usage?name=Lightning+Bolt",
      expect.objectContaining({ credentials: "include" })
    );

    await user.click(tag);

    expect(screen.queryByRole("dialog", { name: "Lightning Bolt details" })).toBeNull();
    const deckPanel = await screen.findByRole("region", { name: "Burn" });
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("2 of 60 cards"))).toBeTruthy();
    // The Vault pane stays open next to the deck.
    expect(screen.getByRole("region", { name: "Vault" })).toBe(vaultPanel);
  });

  it("counts the Season Pool, shows the card record and opens the season deck from its tag", async () => {
    const fetchMock = seasonCardUsageFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    const poolCard = await within(poolPanel).findByRole("article", { name: "Lightning Bolt" });
    await user.click(within(poolCard).getByRole("button", { name: "View details for Lightning Bolt" }));

    const dialog = screen.getByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(dialog).getByText("You own 3")).toBeTruthy();
    const tag = await within(dialog).findByRole("button", { name: "Open Copy Limit Deck, 3 copies" });
    const cardUse = within(dialog).getByRole("group", { name: "Card use" });
    expect(within(cardUse).getByRole("heading", { name: "Card record" })).toBeTruthy();
    expect(within(cardUse).getByText("1-1 record")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-usage?name=Lightning+Bolt",
      expect.objectContaining({ credentials: "include" })
    );
    await waitFor(() => {
      expect(tag).toHaveProperty("disabled", false);
    });

    await user.click(tag);

    expect(screen.queryByRole("dialog", { name: "Lightning Bolt details" })).toBeNull();
    const deckPanel = await screen.findByRole("region", { name: "Copy Limit Deck" });
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("3 of 40 cards"))).toBeTruthy();
    expect(screen.getByRole("region", { name: "Season pool" })).toBe(poolPanel);
    // Small screens show only the active pane, so the new Deck pane becomes it.
    expect(workspacePane("right").className).toContain("psl-vault-mobile-pane-active");
    expect(screen.getByRole("button", { name: "Season decks workspace" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("opens a Vault card in the in-page pop-up with the Vault's usage, never in a window (#523)", async () => {
    globalThis.fetch = profileFetch("owned-bolt") as unknown as typeof fetch;
    // The browser would open a window; the card still opens in-page.
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    const tile = await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });
    await user.click(within(tile).getByRole("button", { name: "View details for Lightning Bolt" }));

    expect(window.open).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Lightning Bolt details" });
    expect(await within(dialog).findByText(/You own/)).toBeTruthy();
    expect(within(dialog).getByRole("group", { name: "Card use" })).toBeTruthy();
    expect(within(dialog).queryByText(/blocked the window/)).toBeNull();
  });

  it("opens a Season Pool card in the in-page pop-up with the season's deck tags, never in a window (#523)", async () => {
    globalThis.fetch = seasonCardUsageFetch() as unknown as typeof fetch;
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    const poolCard = await within(poolPanel).findByRole("article", { name: "Lightning Bolt" });
    await user.click(within(poolCard).getByRole("button", { name: "View details for Lightning Bolt" }));

    expect(window.open).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Lightning Bolt details" });
    expect(await within(dialog).findByText(/You own/)).toBeTruthy();
    expect(await within(dialog).findByRole("button", { name: "Open Copy Limit Deck, 3 copies" })).toBeTruthy();
    expect(within(dialog).queryByText(/blocked the window/)).toBeNull();
  });

  it("brings an already-open Deck pane on the left into view on small screens", async () => {
    globalThis.fetch = seasonCardUsageFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck", "left");
    await within(deckPanel).findAllByRole("button", { name: "View details for Lightning Bolt" });
    await user.click(screen.getByRole("button", { name: "Open right Season pool" }));
    // On a phone, the player has switched to the Season Pool.
    await user.click(screen.getByRole("button", { name: "Season pool workspace" }));
    const leftPane = workspacePane("left");
    expect(leftPane.className).not.toContain("psl-vault-mobile-pane-active");
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    const poolCard = await within(poolPanel).findByRole("article", { name: "Lightning Bolt" });
    await user.click(within(poolCard).getByRole("button", { name: "View details for Lightning Bolt" }));
    const tag = await screen.findByRole("button", { name: "Open Copy Limit Deck, 3 copies" });
    await waitFor(() => {
      expect(tag).toHaveProperty("disabled", false);
    });

    await user.click(tag);

    expect(leftPane.className).toContain("psl-vault-mobile-pane-active");
    expect(screen.getByRole("button", { name: "Season decks workspace" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("region", { name: "Copy Limit Deck" })).toBe(deckPanel);
  });

  it.each([
    // The Vault pane's safe load error.
    { vault: "error" as const, ownedLine: "The request could not be completed. Please try again." },
    { vault: "empty" as const, ownedLine: "You own 0" }
  ])("shows how the Vault load ended in the pop-up's owned line ($vault)", async ({ vault, ownedLine }) => {
    globalThis.fetch = profileFetch(vault) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel, COUNTERSPELL_CARD.query ?? "");
    await user.click(
      await within(searchPanel).findByRole("button", { name: `View details for ${COUNTERSPELL_CARD.name}` })
    );

    const dialog = screen.getByRole("dialog", { name: `${COUNTERSPELL_CARD.name} details` });
    const printing = within(dialog).getByRole("group", { name: "Card printing" });
    expect(await within(printing).findByText(ownedLine)).toBeTruthy();
    expect(within(printing).queryByText("Loading your Vault…")).toBeNull();
    if (vault === "error") {
      // A failed load is never shown as owning none.
      expect(within(printing).queryByText(/You own/)).toBeNull();
    }
  });

  it("starts the Season Pool load from the pop-up and shows loading, not 0, until it lands", async () => {
    let poolFails = true;
    let releasePool: () => void = () => undefined;
    const fetchMock = seasonCardUsageFetch(async () => {
      if (poolFails) {
        return jsonResponse({ error: { code: "server_error", message: "Pool unavailable." } }, { status: 500 });
      }
      await new Promise<void>((resolve) => {
        releasePool = resolve;
      });
      return null;
    });
    const poolLoads = () =>
      fetchMock.mock.calls.filter(([input]) => requestUrl(input).pathname.endsWith("/card-pools/user-1")).length;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    // The pool fails to load, so the deck opens without a Season Pool.
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    const [details] = await within(deckPanel).findAllByRole("button", { name: "View details for Lightning Bolt" });
    poolFails = false;
    const loadsBeforePopUp = poolLoads();
    await user.click(details as HTMLElement);

    const dialog = screen.getByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(dialog).getByText("Loading your Season Pool…")).toBeTruthy();
    expect(within(dialog).queryByText(/You own/)).toBeNull();
    await waitFor(() => {
      expect(poolLoads()).toBe(loadsBeforePopUp + 1);
    });

    releasePool();

    expect(await within(dialog).findByText("You own 3")).toBeTruthy();
  });
});

describe("Season Pool ownership", () => {

  // A Season Pool holding 3 stored Lightning Bolt and the included Plains, then one stored copy of each extra card.
  function includedPlainsPoolFetch(extraCards: { name: string; type_line: string }[] = []) {
    const plains = {
      ...SEASON_BOLT_SUMMARY,
      id: "plains-fdn-272",
      name: "Plains",
      collector_number: "272",
      mana_cost: null,
      cmc: "0",
      colors: [],
      type_line: "Basic Land — Plains",
      image_uris: { normal: "https://cards.example.test/plains-fdn-272.jpg" }
    };
    const boltEntry = {
      id: "season-entry-lightning-bolt",
      season_id: "season-1",
      owner_user_id: "user-1",
      card: SEASON_BOLT_SUMMARY,
      finish: "nonfoil",
      quantity: 3,
      updated_at: "2026-06-05T12:00:00Z"
    };
    const includedPlains = {
      ...boltEntry,
      id: "included-plains-fdn-272",
      card: plains,
      quantity: 1,
      included_basic_land: true
    };
    return seasonCardUsageFetch(async () =>
      jsonResponse({
        pool: {
          season_id: "season-1",
          owner: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
          items: [
            boltEntry,
            includedPlains,
            ...extraCards.map((card, index) => ({
              ...boltEntry,
              id: `season-entry-extra-${index + 1}`,
              card: { ...SEASON_BOLT_SUMMARY, ...card, id: `extra-card-${index + 1}`, mana_cost: null, cmc: "0", colors: [] },
              quantity: 1
            }))
          ],
          pagination: { limit: 100, offset: 0, has_more: false }
        }
      })
    );
  }

  async function openIncludedPlainsPool(
    user: ReturnType<typeof userEvent.setup>,
    extraCards: { name: string; type_line: string }[] = []
  ) {
    globalThis.fetch = includedPlainsPoolFetch(extraCards) as unknown as typeof fetch;
    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    await within(poolPanel).findByRole("article", { name: "Plains" });
    return poolPanel;
  }

  // Selects a tile, then presses its + the given number of times.
  async function selectTileCopies(
    user: ReturnType<typeof userEvent.setup>,
    panel: HTMLElement,
    cardName: string,
    presses: number
  ) {
    const tile = within(panel).getByRole("article", { name: cardName });
    await user.click(within(tile).getByRole("checkbox", { name: `Select ${cardName}` }));
    await user.hover(tile);
    for (let press = 0; press < presses; press += 1) {
      fireEvent.click(within(tile).getByRole("button", { name: `Add one ${cardName}` }));
    }
    return tile;
  }

  it("tags the included Plains and lets a season deck play it several times", async () => {
    globalThis.fetch = includedPlainsPoolFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    const plainsTile = await within(poolPanel).findByRole("article", { name: "Plains" });
    expect(within(plainsTile).getByText("Included")).toBeTruthy();
    // On a tile the tag sits over the card image, like the copy count.
    expect(normalizedAppStyles).toContain(".psl-vault-search-card-frame > .psl-included-tag {\n  position: absolute;");
    expect(within(poolPanel).getByRole("article", { name: "Lightning Bolt" }).textContent).not.toContain("Included");
    // A Season Pool's bar shows its range alone (#788).
    expect(within(poolPanel).getByText(resultsCount("1–2 of 2"))).toBeTruthy();

    // The deck already plays 3 Lightning Bolt over its copy limit of 2.
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    await addVaultCardToDeck(user, poolPanel, deckPanel, { name: "Plains", query: "Plains" }, 3);

    expect(await within(deckStatus(deckPanel)).findByText(deckCount("6 of 40 cards"))).toBeTruthy();
    expect(within(deckStatus(deckPanel)).queryByText("Ownership warning")).toBeNull();
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));
    const plainsRow = deckListRow(deckPanel, "Plains");
    expect(within(plainsRow).getByText("3")).toBeTruthy();
    expect(within(plainsRow).queryByTitle("Ownership warning")).toBeNull();
    expect(plainsRow.textContent).not.toContain("Copy limit");
  });

  it("drags as many included Plains as + selects into a season deck and keeps the Plains in the pool", async () => {
    const user = userEvent.setup();
    const poolPanel = await openIncludedPlainsPool(user);
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    const plainsTile = await selectTileCopies(user, poolPanel, "Plains", 5);
    expect(within(plainsTile).getByLabelText("6 selected Plains cards").textContent).toBe("6");

    dragSelectedTileToTarget(plainsTile, deckPanel);

    // The deck already plays 3 Lightning Bolt.
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("9 of 40 cards"))).toBeTruthy();
    expect(within(deckStatus(deckPanel)).queryByText("Ownership warning")).toBeNull();
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));
    const plainsRow = deckListRow(deckPanel, "Plains");
    expect(within(plainsRow).getByText("6")).toBeTruthy();
    expect(within(plainsRow).queryByTitle("Ownership warning")).toBeNull();
    expect(plainsRow.textContent).not.toContain("Copy limit");
    // The included copy stays in the pool, unselected, still one copy.
    const keptPlains = within(poolPanel).getByRole("article", { name: "Plains" });
    expect(within(keptPlains).getByText("Included")).toBeTruthy();
    expect(within(keptPlains).getByRole("checkbox", { name: "Select Plains" })).toHaveProperty("checked", false);
    expect(within(keptPlains).queryByLabelText(/Plains stack/)).toBeNull();
  });

  // #469: a hidden land leaves the deck builder's source, so it can't be dragged; the deck keeps the lands it plays.
  // The lands the player entered stay (#797).
  it("hides the included basic lands from the Season Pool source with Hide lands and keeps the deck's lands", async () => {
    onTestFinished(() => window.localStorage.clear());
    const user = userEvent.setup();
    const poolPanel = await openIncludedPlainsPool(user, [
      { name: "Forest", type_line: "Basic Land — Forest" },
      { name: "Evolving Wilds", type_line: "Land" },
      { name: "Dryad Arbor", type_line: "Land Creature — Forest Dryad" },
      { name: "Search for Azcanta", type_line: "Legendary Enchantment // Legendary Land" }
    ]);
    const shownCards = () =>
      within(poolPanel)
        .queryAllByRole("article")
        .map((article) => article.getAttribute("aria-label"))
        .sort();
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    await addVaultCardToDeck(user, poolPanel, deckPanel, { name: "Plains", query: "Plains" });
    // Clear all comes with filter chips only (#788); an emptied search lists every card again.
    await searchPaneCards(user, poolPanel);
    expect(within(poolPanel).getByText(resultsCount("1–6 of 6"))).toBeTruthy();

    await user.click(within(poolPanel).getByRole("checkbox", { name: "Hide lands" }));

    expect(shownCards()).toEqual(["Dryad Arbor", "Evolving Wilds", "Forest", "Lightning Bolt", "Search for Azcanta"]);
    expect(within(poolPanel).getByText(resultsCount("1–5 of 5 · lands hidden"))).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: "Plains" })).toBeTruthy();
    expect(window.localStorage.getItem("psl.seasonPool.hideLands")).toBe("true");

    await searchPaneCards(user, poolPanel, "land");
    expect(shownCards()).toEqual(["Dryad Arbor", "Evolving Wilds", "Forest", "Search for Azcanta"]);
  });

  it("stops + at 20 copies of the included Plains, in the grid and the table", async () => {
    const user = userEvent.setup();
    const poolPanel = await openIncludedPlainsPool(user);
    const plainsTile = await selectTileCopies(user, poolPanel, "Plains", 24);
    expect(within(plainsTile).getByLabelText("20 selected Plains cards").textContent).toBe("20");
    // A new selection re-checks every selected count against its limit.
    await user.click(within(poolPanel).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    expect(within(plainsTile).getByLabelText("20 selected Plains cards").textContent).toBe("20");

    const viewGroup = within(poolPanel).getByRole("group", { name: "Season Pool card view" });
    await user.click(within(viewGroup).getByRole("button", { name: "Table view" }));
    const table = within(poolPanel).getByRole("table", { name: "Season Pool cards" });
    const addOne = within(table).getByRole("button", { name: "Add one Plains" });
    expect(within(table).getByLabelText("20 selected Plains cards")).toBeTruthy();
    expect(addOne).toHaveProperty("disabled", true);
    await user.click(within(table).getByRole("button", { name: "Remove one Plains" }));
    expect(within(table).getByLabelText("19 selected Plains cards")).toBeTruthy();
    await user.click(addOne);
    expect(within(table).getByLabelText("20 selected Plains cards")).toBeTruthy();
    expect(addOne).toHaveProperty("disabled", true);
  });

  it("keeps the included Plains in the Season Pool when its drag ends outside a drop target", async () => {
    const user = userEvent.setup();
    const poolPanel = await openIncludedPlainsPool(user);
    const plainsTile = await selectTileCopies(user, poolPanel, "Plains", 2);

    // An HTML drag that ends on no target, then a pointer drag released away from every target.
    const drag = dragEventInit();
    fireEvent.dragStart(plainsTile, drag);
    fireEvent.dragEnd(plainsTile, drag);
    fireEvent.mouseDown(plainsTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(poolPanel, { clientX: 80, clientY: 80 });

    // Nothing changes: the Plains stays included and keeps its selected copies.
    const keptPlains = within(poolPanel).getByRole("article", { name: "Plains" });
    expect(within(keptPlains).getByText("Included")).toBeTruthy();
    expect(within(keptPlains).getByLabelText("3 selected Plains cards").textContent).toBe("3");
  });

  it.each([
    { view: "Grid view", drag: "HTML" },
    { view: "Grid view", drag: "pointer" },
    { view: "Table view", drag: "HTML" },
    { view: "Table view", drag: "pointer" }
  ])("keeps a Season Pool card in the pool when its $drag drag in $view ends outside a season deck", async ({ view, drag }) => {
    const user = userEvent.setup();
    const poolPanel = await openIncludedPlainsPool(user);
    // The deck plays all 3 pooled Lightning Bolt.
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("3 of 40 cards"))).toBeTruthy();
    const viewGroup = within(poolPanel).getByRole("group", { name: "Season Pool card view" });
    await user.click(within(viewGroup).getByRole("button", { name: view }));
    const checkbox = within(poolPanel).getByRole("checkbox", { name: "Select Lightning Bolt" });
    const source = checkbox.closest<HTMLElement>(view === "Table view" ? "tr" : "article") as HTMLElement;
    await user.click(checkbox);

    if (drag === "HTML") {
      const dragInit = dragEventInit();
      fireEvent.dragStart(source, dragInit);
      fireEvent.dragEnd(source, dragInit);
    } else {
      fireEvent.mouseDown(source, { clientX: 10, clientY: 10 });
      fireEvent.mouseUp(poolPanel, { clientX: 80, clientY: 80 });
    }

    // The card stays in the pool, with its copies.
    expect(within(poolPanel).getByText(resultsCount("1–2 of 2"))).toBeTruthy();
    expect(within(source).getByLabelText("1 selected Lightning Bolt card")).toBeTruthy();
    expect(within(deckStatus(deckPanel)).queryByText("Ownership warning")).toBeNull();

    // A drop on the season deck still adds the card and leaves the pool as it is.
    dragSelectedTileToTarget(source, deckPanel);
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("4 of 40 cards"))).toBeTruthy();
    expect(within(poolPanel).getByText(resultsCount("1–2 of 2"))).toBeTruthy();
  });

  it.each(["HTML", "pointer"])(
    "still takes a profile Vault card dragged out by a %s drag away as an unsaved change",
    async (drag) => {
      globalThis.fetch = profileFetch("owned-bolt") as unknown as typeof fetch;
      const user = userEvent.setup();
      renderVaultRoute();
      await screen.findByRole("group", { name: "Workspace panes" });
      const vaultPanel = await openSourceFromHome(user, "Vault");
      const boltTile = await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });
      // 2 personal copies and 1 held by a season.
      expect(within(boltTile).getByLabelText("3 cards in Lightning Bolt stack")).toBeTruthy();
      expect(within(vaultPanel).getByRole("button", { name: "Save Vault" })).toHaveProperty("disabled", true);

      if (drag === "HTML") {
        const dragInit = dragEventInit();
        fireEvent.dragStart(boltTile, dragInit);
        fireEvent.dragEnd(boltTile, dragInit);
      } else {
        fireEvent.mouseDown(boltTile, { clientX: 10, clientY: 10 });
        fireEvent.mouseUp(document.body, { clientX: 80, clientY: 80 });
      }
      await confirmStep(user, "Remove card");

      const keptBolt = within(vaultPanel).getByRole("article", { name: "Lightning Bolt" });
      expect(within(keptBolt).getByLabelText("2 cards in Lightning Bolt stack")).toBeTruthy();
      expect(within(vaultPanel).getByRole("button", { name: "Save Vault" })).toHaveProperty("disabled", false);
    }
  );

  it("still stops a stored Season Pool card at its own copies", async () => {
    const user = userEvent.setup();
    const poolPanel = await openIncludedPlainsPool(user);
    const boltTile = await selectTileCopies(user, poolPanel, "Lightning Bolt", 4);

    expect(within(boltTile).getByLabelText("3 selected Lightning Bolt cards").textContent).toBe("3");
  });

  it("still stops a profile Vault card at its owned copies", async () => {
    globalThis.fetch = profileFetch("owned-bolt") as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });

    // 2 personal copies and 1 held by a season.
    const boltTile = await selectTileCopies(user, vaultPanel, "Lightning Bolt", 4);

    expect(within(boltTile).getByLabelText("3 selected Lightning Bolt cards").textContent).toBe("3");
  });
  // Every finish counting toward ownership, and snow basics keeping both warnings, are the
  // server's rules now (#495): backend/tests/test_connected_areas.py checks them.
});

describe("Edits made while a save runs", () => {
  // The server's copy of one Lightning Bolt: it names its selected card, which a draft card does not.
  const SAVED_BOLT = {
    ...PROFILE_VAULT_LIGHTNING_BOLT_CARD,
    cardId: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id,
    selectedCardId: "selected-1"
  };

  it.each([{ addedDuringSave: true }, { addedDuringSave: false }])(
    "takes the saved Vault and keeps cards added while it saved (added during the save: $addedDuringSave)",
    async ({ addedDuringSave }) => {
      const save = holdSave(profileFetch("owned-bolt"), "/profile/me/vault");
      const user = userEvent.setup();
      renderVaultRoute();
      await screen.findByRole("group", { name: "Workspace panes" });
      const searchPanel = await openSourceFromHome(user, "Card Search");
      const vaultPanel = await openSourceFromHome(user, "Vault", "right");
      await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });
      await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
      await user.click(within(vaultPanel).getByRole("button", { name: "Save Vault" }));
      await confirmStep(user, "Save Vault");
      await waitFor(() => expect(save.answer).toBeDefined());

      if (addedDuringSave) {
        await addSearchCardToVault(user, searchPanel, vaultPanel, SERRA_ANGEL_CARD);
      }
      // The server saved the 3 personal Lightning Bolt it was sent, beside the 1 a season holds.
      await act(async () => save.answer?.(jsonResponse(profileVaultEnvelope({ personalQuantity: 3, version: "vault-v2" }))));

      const saveButton = await within(vaultPanel).findByRole("button", { name: "Save Vault" });
      expect(within(vaultPanel).getByLabelText("4 cards in Lightning Bolt stack")).toBeTruthy();
      expect(within(vaultPanel).queryByRole("article", { name: "Serra Angel" }) !== null).toBe(addedDuringSave);
      expect(saveButton).toHaveProperty("disabled", !addedDuringSave);

      if (addedDuringSave) {
        // The next save is made against the version the server acknowledged and still carries the kept card.
        await user.click(saveButton);
        await confirmStep(user, "Save Vault");
        await waitFor(() =>
          expect(globalThis.fetch).toHaveBeenCalledWith(
            "/api/v1/profile/me/vault",
            expect.objectContaining({
              body: JSON.stringify({
                items: [
                  { card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id, finish: "nonfoil", personal_quantity: 3 },
                  { card_printing_id: PROFILE_VAULT_SERRA_ANGEL_CARD.id, finish: "nonfoil", personal_quantity: 1 }
                ],
                vault_version: "vault-v2"
              }),
              method: "PUT"
            })
          )
        );
      }
    }
  );

  it.each([{ addedDuringSave: true }, { addedDuringSave: false }])(
    "takes the saved profile deck and keeps cards added while it saved (added during the save: $addedDuringSave)",
    async ({ addedDuringSave }) => {
      const save = holdSave(profileFetch("owned-bolt"), "/profile/me/decks/deck-1/cards");
      const user = userEvent.setup();
      renderVaultRoute();
      await screen.findByRole("group", { name: "Workspace panes" });
      const searchPanel = await openSourceFromHome(user, "Card Search");
      const deckPanel = await createDeckFromHome(user, "Burn");
      await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
      await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
      await confirmStep(user, "Save Deck");
      await waitFor(() => expect(save.answer).toBeDefined());

      if (addedDuringSave) {
        await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);
      }
      // A draft kept by mistake would still read as unsaved against the server's selected card.
      await act(async () => save.answer?.(jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_BOLT], name: "Burn" }))));

      await within(deckPanel).findByRole("button", { name: "Save Deck" });
      const status = deckStatus(deckPanel);
      expect(within(status).getByText(deckCount(addedDuringSave ? "2 of 60 cards" : "1 of 60 cards"))).toBeTruthy();
      expect(within(status).queryByText("Unsaved changes") !== null).toBe(addedDuringSave);

      // The next save sends the version the first one answered with, whether cards were added during it or after.
      if (!addedDuringSave) {
        await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);
      }
      await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
      await confirmStep(user, "Save Deck");
      await waitFor(() =>
        expect(sentDeckVersions("/profile/me/decks/deck-1/cards")).toEqual(["profile-version-0", "profile-version-1"])
      );
    }
  );

  // A save that lands after a read found the season archived is the deck now (#914): the reset to the cards saved
  // before it is no edit to keep. When a Weekly Add changed the deck meanwhile, the answer may be old, so the deck
  // loads again: this server's detail holds 3 cards. On an active season a card added while it saved still stays.
  it.each([
    ["archived", [], "4 of 40 cards", false],
    ["archived", ["season-deck-1"], "3 of 40 cards", false],
    ["active", [], "5 of 40 cards", true]
  ] as const)(
    "takes a season deck's save answered after a later read finds the season %s, deck changed: %j (#914)",
    async (answer, changedDeckIds, shownCount, keepsEdit) => {
      const page = changingSeasonWorkspace();
      const save = holdSave(globalThis.fetch, "/seasons/season-1/decks/season-deck-1/cards");
      const user = userEvent.setup();
      renderSeasonVaultRoute();
      await screen.findByRole("group", { name: "Workspace panes" });
      await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
      const poolPanel = screen.getByRole("region", { name: "Season pool" });
      await within(poolPanel).findByRole("article", { name: "Lightning Bolt" });
      const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
      expect(await within(deckStatus(deckPanel)).findByText(deckCount("3 of 40 cards"))).toBeTruthy();
      const addPooledBolt = async () => {
        await user.click(within(poolPanel).getByRole("checkbox", { name: "Select Lightning Bolt" }));
        dragSelectedTileToTarget(within(poolPanel).getByRole("article", { name: "Lightning Bolt" }), deckPanel);
      };
      await addPooledBolt();
      expect(await within(deckStatus(deckPanel)).findByText(deckCount("4 of 40 cards"))).toBeTruthy();
      await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
      await confirmStep(user, "Save Deck");
      await waitFor(() => expect(save.answer).toBeDefined());
      if (keepsEdit) {
        await addPooledBolt();
        expect(await within(deckStatus(deckPanel)).findByText(deckCount("5 of 40 cards"))).toBeTruthy();
      }

      await page.lockWeekAndReadSeason(answer, [...changedDeckIds]);
      await act(async () => save.answer?.(jsonResponse(seasonDeckDetail(4))));
      await page.settled();

      await waitFor(() => expect(within(deckStatus(deckPanel)).getByText(deckCount(shownCount))).toBeTruthy());
      expect(within(deckStatus(deckPanel)).queryByText("Unsaved changes") !== null).toBe(keepsEdit);
      expect(leaveWarns()).toBe(keepsEdit);
      expect(within(deckPanel).getByRole("button", { name: "Export to Profile" })).toBeTruthy();
    }
  );

  it("takes the saved season deck and keeps a card added while it saved", async () => {
    const save = holdSave(seasonFetch(), "/seasons/season-1/decks/season-deck-1/cards");
    const user = userEvent.setup();
    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    await within(poolPanel).findByRole("article", { name: "Lightning Bolt" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("3 of 40 cards"))).toBeTruthy();
    const addPooledBolt = async () => {
      await user.click(within(poolPanel).getByRole("checkbox", { name: "Select Lightning Bolt" }));
      dragSelectedTileToTarget(within(poolPanel).getByRole("article", { name: "Lightning Bolt" }), deckPanel);
    };

    await addPooledBolt();
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("4 of 40 cards"))).toBeTruthy();
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");
    await waitFor(() => expect(save.answer).toBeDefined());
    await addPooledBolt();
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("5 of 40 cards"))).toBeTruthy();
    await act(async () => save.answer?.(jsonResponse(seasonDeckDetail(4))));

    await within(deckPanel).findByRole("button", { name: "Save Deck" });
    expect(within(deckStatus(deckPanel)).getByText(deckCount("5 of 40 cards"))).toBeTruthy();
    expect(within(deckStatus(deckPanel)).getByText("Unsaved changes")).toBeTruthy();

    // Discard goes back to the deck the server acknowledged, not to the one from before the save.
    await user.click(within(deckPanel).getByRole("button", { name: "Discard Deck" }));
    await confirmStep(user, "Discard Deck");
    expect(within(deckStatus(deckPanel)).getByText(deckCount("4 of 40 cards"))).toBeTruthy();
    expect(within(deckStatus(deckPanel)).queryByText("Unsaved changes")).toBeNull();

    await addPooledBolt();
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");
    await waitFor(() =>
      expect(sentDeckVersions("/seasons/season-1/decks/season-deck-1/cards")).toEqual([
        "season-version-3",
        "season-version-4"
      ])
    );
  });

  // Drops a Lightning Bolt on Deck 1's Deck home tile, which loads the deck and its saved Serra Angel first
  // (#440), then opens the deck and starts its save, which waits.
  async function saveDeckAfterTileDrop() {
    const save = holdSave(
      profileDeckOnServerFetch(async () => jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_SERRA] }))),
      "/profile/me/decks/deck-1/cards"
    );
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    await dropBoltOnDeckTile(user, searchPanel);
    const deckPanel = await openDeckFromHome(user, "Deck 1");
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("2 of 60 cards"))).toBeTruthy();
    expect(within(deckStatus(deckPanel)).getByText("Unsaved changes")).toBeTruthy();
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");
    await waitFor(() => expect(save.answer).toBeDefined());
    return { deckPanel, save, searchPanel, user };
  }

  it("takes the saved copy of a deck that took a drop on its tile, when nothing changed during the save", async () => {
    const { deckPanel, save } = await saveDeckAfterTileDrop();

    // The server's copy is what the save sent.
    await act(async () => save.answer?.(jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_SERRA, SAVED_BOLT] }))));

    await within(deckPanel).findByRole("button", { name: "Save Deck" });
    expect(within(deckStatus(deckPanel)).getByText(deckCount("2 of 60 cards"))).toBeTruthy();
    expect(within(deckStatus(deckPanel)).queryByText("Unsaved changes")).toBeNull();
  });

  it("keeps a card added while a deck that took a drop on its tile saved, and Discard goes back to the saved copy", async () => {
    const { deckPanel, save, searchPanel, user } = await saveDeckAfterTileDrop();
    await addSearchCardToDeck(user, searchPanel, deckPanel, COUNTERSPELL_CARD);

    await act(async () => save.answer?.(jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_SERRA, SAVED_BOLT] }))));

    await within(deckPanel).findByRole("button", { name: "Save Deck" });
    expect(within(deckPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: "Counterspell" })).toBeTruthy();
    expect(within(deckStatus(deckPanel)).getByText("Unsaved changes")).toBeTruthy();

    // The saved Serra Angel and Lightning Bolt survive Discard; only the card added during the save goes.
    await user.click(within(deckPanel).getByRole("button", { name: "Discard Deck" }));
    await confirmStep(user, "Discard Deck");
    expect(within(deckStatus(deckPanel)).getByText(deckCount("2 of 60 cards"))).toBeTruthy();
    expect(within(deckPanel).queryByRole("article", { name: "Counterspell" })).toBeNull();
    expect(within(deckStatus(deckPanel)).queryByText("Unsaved changes")).toBeNull();
  });

  it("keeps a removal made while a deck that took a drop on its tile saved, even when the deck is reopened meanwhile", async () => {
    const { deckPanel, save, user } = await saveDeckAfterTileDrop();
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));
    await user.click(within(deckListRow(deckPanel, "Serra Angel")).getByRole("button", { name: "Delete Serra Angel" }));
    await confirmStep(user, "Delete card");
    // Any load landing now would bring back the Serra Angel the server still holds.
    const reopenedPanel = await openDeckFromHome(user, "Deck 1");
    await waitFor(() => expect(within(reopenedPanel).queryByText("Loading deck.")).toBeNull());

    await act(async () => save.answer?.(jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_SERRA, SAVED_BOLT] }))));

    await within(reopenedPanel).findByRole("button", { name: "Save Deck" });
    expect(within(deckStatus(reopenedPanel)).getByText(deckCount("1 of 60 cards"))).toBeTruthy();
    expect(within(reopenedPanel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    expect(within(deckStatus(reopenedPanel)).getByText("Unsaved changes")).toBeTruthy();

    // The Serra Angel the save stored comes back on Discard, after the confirm step (#361).
    await user.click(within(reopenedPanel).getByRole("button", { name: "Discard Deck" }));
    const discardDialog = await findStepDialog("Discard Deck");
    expect(within(discardDialog).getByText("Discard your unsaved changes to Deck 1?")).toBeTruthy();
    expect(within(discardDialog).getByRole("button", { name: "Discard Deck" }).className).toContain("is-danger");
    await user.click(within(discardDialog).getByRole("button", { name: "Cancel" }));
    expect(within(deckStatus(reopenedPanel)).getByText("Unsaved changes")).toBeTruthy();
    await user.click(within(reopenedPanel).getByRole("button", { name: "Discard Deck" }));
    await confirmStep(user, "Discard Deck");
    expect(await screen.findByText("Deck changes discarded.")).toBeTruthy();
    expect(within(deckStatus(reopenedPanel)).getByText(deckCount("2 of 60 cards"))).toBeTruthy();
    expect(within(deckStatus(reopenedPanel)).queryByText("Unsaved changes")).toBeNull();
  });
});

describe("Drops on a deck before it loads", () => {
  const SAVE_PATH = "/profile/me/decks/deck-1/cards";
  const SENT_SAVED_SERRA = { card_printing_id: PROFILE_VAULT_SERRA_ANGEL_CARD.id, selected_card_id: "selected-serra-1" };
  const SENT_DROPPED_BOLT = { card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id };
  const deckLoads = () =>
    fetchCalls((pathname, init) => !init?.method && pathname.endsWith("/profile/me/decks/deck-1")).length;

  it("loads a deck that took a drop on its tile before it opened, and saves its saved cards with the dropped one", async () => {
    holdSave(
      profileDeckOnServerFetch(async () => jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_SERRA] }))),
      SAVE_PATH
    );
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    await dropBoltOnDeckTile(user, searchPanel);

    const deckPanel = await openDeckFromHome(user, "Deck 1");
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("2 of 60 cards"))).toBeTruthy();
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");

    await waitFor(() => expect(sentDeckCards(SAVE_PATH)).toEqual([SENT_SAVED_SERRA, SENT_DROPPED_BOLT]));
    expect(within(deckPanel).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
  });

  it("keeps Save off while the open deck first loads, and adds a card dropped meanwhile on top of its saved cards", async () => {
    let answerLoad: ((response: Response) => void) | undefined;
    holdSave(
      profileDeckOnServerFetch(
        () =>
          new Promise<Response>((resolve) => {
            answerLoad = resolve;
          })
      ),
      SAVE_PATH
    );
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    const deckPanel = await openDeckFromHome(user, "Deck 1");
    await waitFor(() => expect(answerLoad).toBeDefined());

    const boltTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(boltTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(boltTile, deckPanel);
    expect(within(deckPanel).getByRole("button", { name: "Save Deck" })).toHaveProperty("disabled", true);
    expect(within(deckStatus(deckPanel)).queryByText("Unsaved changes")).toBeNull();

    await act(async () => answerLoad?.(jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_SERRA] }))));

    expect(await within(deckStatus(deckPanel)).findByText(deckCount("2 of 60 cards"))).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    // The drop waited for the load already out instead of sending another.
    expect(deckLoads()).toBe(1);
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");
    await waitFor(() => expect(sentDeckCards(SAVE_PATH)).toEqual([SENT_SAVED_SERRA, SENT_DROPPED_BOLT]));
  });

  it("drops the cards a tile drop queued when that deck's load fails, so the deck keeps only its saved cards", async () => {
    holdSave(
      profileDeckOnServerFetch(async () =>
        deckLoads() === 1
          ? jsonResponse({ error: { code: "server_error", message: "Deck unavailable." } }, { status: 500 })
          : jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_SERRA] }))
      ),
      SAVE_PATH
    );
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    await dropBoltOnDeckTile(user, searchPanel);

    expect(await screen.findByText("The request could not be completed. Please try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Deck 1.*1 \/ 60 cards/ })).toBeTruthy();

    // Opening the deck loads it again, now without the dropped card: nothing to save.
    const deckPanel = await openDeckFromHome(user, "Deck 1");
    expect(await within(deckPanel).findByRole("article", { name: "Serra Angel" })).toBeTruthy();
    expect(within(deckStatus(deckPanel)).getByText(deckCount("1 of 60 cards"))).toBeTruthy();
    expect(within(deckPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(within(deckPanel).getByRole("button", { name: "Save Deck" })).toHaveProperty("disabled", true);
    expect(sentDeckCards(SAVE_PATH)).toBeUndefined();
  });

  it("loads a season deck that took a drop on its tile before it opened, and saves its saved cards with the dropped one", async () => {
    const seasonSavePath = "/seasons/season-1/decks/season-deck-1/cards";
    holdSave(seasonFetch(), seasonSavePath);
    const user = userEvent.setup();
    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    const boltTile = await within(poolPanel).findByRole("article", { name: "Lightning Bolt" });
    await user.click(screen.getByRole("button", { name: "Open right Season decks" }));
    const deckTile = await screen.findByRole("article", { name: "Copy Limit Deck deck" });
    await user.click(within(boltTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(boltTile, deckTile);

    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("4 of 40 cards"))).toBeTruthy();
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    await confirmStep(user, "Save Deck");

    const savedBolt = (copy: number) => ({ card_printing_id: SEASON_BOLT_SUMMARY.id, selected_card_id: `selected-bolt-${copy}` });
    await waitFor(() =>
      expect(sentDeckCards(seasonSavePath)).toEqual([
        savedBolt(1),
        savedBolt(2),
        savedBolt(3),
        { card_printing_id: SEASON_BOLT_SUMMARY.id }
      ])
    );
  });

  // The drop waits for the deck's detail; a read finding the season archived first lets it go (#914).
  it("loads only a season deck's saved cards when the season turns out archived before its detail answers (#914)", async () => {
    const page = changingSeasonWorkspace();
    let answerDetail: () => void = () => undefined;
    page.deckDetail.held = new Promise<void>((resolve) => {
      answerDetail = resolve;
    });
    const user = userEvent.setup();
    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    const boltTile = await within(poolPanel).findByRole("article", { name: "Lightning Bolt" });
    await user.click(screen.getByRole("button", { name: "Open right Season decks" }));
    const deckTile = await screen.findByRole("article", { name: "Copy Limit Deck deck" });
    await user.click(within(boltTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(boltTile, deckTile);

    await page.lockWeekAndReadSeason("archived");
    answerDetail();
    page.deckDetail.held = null;
    await page.settled();

    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    expect(await within(deckStatus(deckPanel)).findByText(deckCount("3 of 40 cards"))).toBeTruthy();
    expect(within(deckPanel).queryByText("Unsaved changes")).toBeNull();
    expect(leaveWarns()).toBe(false);
  });
});

// The server's save replaces the whole deck, so an answer missing cards must never become the deck here (#427).
describe("A deck answered incompletely", () => {
  const SAVE_PATH = "/profile/me/decks/deck-1/cards";

  function withoutGroups(envelope: unknown): Response {
    const { deck } = envelope as { deck: Record<string, unknown> };
    return jsonResponse({ deck: { ...deck, groups: undefined } });
  }

  it("shows the load failure and saves nothing, then opens the deck when it is tried again", async () => {
    let isComplete = false;
    const detail = profileDeckDetailEnvelope({ cards: [SAVED_SERRA] });
    holdSave(
      profileDeckOnServerFetch(async () => (isComplete ? jsonResponse(detail) : withoutGroups(detail))),
      SAVE_PATH
    );
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await openDeckFromHome(user, "Deck 1");

    expect(await within(deckPanel).findByText("We could not load this deck.")).toBeTruthy();
    expect(within(deckPanel).getByRole("button", { name: "Save Deck" })).toHaveProperty("disabled", true);

    // A card dropped on it loads it again, and that answer is as incomplete: still nothing to save.
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    const boltTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(boltTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(boltTile, deckPanel);
    await waitFor(() =>
      expect(fetchCalls((pathname, init) => !init?.method && pathname.endsWith("/profile/me/decks/deck-1"))).toHaveLength(2)
    );
    expect(await within(deckPanel).findByText("We could not load this deck.")).toBeTruthy();
    expect(within(deckPanel).getByRole("button", { name: "Save Deck" })).toHaveProperty("disabled", true);
    expect(sentDeckCards(SAVE_PATH)).toBeUndefined();

    isComplete = true;
    const reopenedPanel = await openDeckFromHome(user, "Deck 1");
    expect(await within(reopenedPanel).findByRole("article", { name: "Serra Angel" })).toBeTruthy();
    expect(within(reopenedPanel).queryByText("We could not load this deck.")).toBeNull();
    expect(sentDeckCards(SAVE_PATH)).toBeUndefined();
  });

  it("keeps the unsaved changes when the answer to their save lacks its groups, so the next save sends them all", async () => {
    const save = holdSave(
      profileDeckOnServerFetch(async () => jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_SERRA] }))),
      SAVE_PATH
    );
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await openDeckFromHome(user, "Deck 1");
    await within(deckPanel).findByRole("article", { name: "Serra Angel" });
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(deckPanel).getByRole("button", { name: "Save Deck" }));
    const saveStep = await findStepDialog("Save Deck");
    await user.click(within(saveStep).getByRole("button", { name: "Save Deck" }));
    await waitFor(() => expect(save.answer).toBeDefined());

    await act(async () => save.answer?.(withoutGroups(profileDeckDetailEnvelope({ cards: [SAVED_SERRA] }))));

    // The step stays open with the failure, over the deck as it was.
    expect(await within(saveStep).findByText("We could not save this deck.")).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: "Serra Angel", hidden: true })).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: "Lightning Bolt", hidden: true })).toBeTruthy();
    expect(within(deckPanel).getByText("Unsaved changes")).toBeTruthy();

    await user.click(within(saveStep).getByRole("button", { name: "Save Deck" }));
    const saves = () => fetchCalls((pathname, init) => init?.method === "PUT" && pathname.endsWith(SAVE_PATH));
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(JSON.parse(String(saves()[1]![1]?.body))).toEqual({
      cards: [
        { card_printing_id: PROFILE_VAULT_SERRA_ANGEL_CARD.id, selected_card_id: "selected-serra-1" },
        { card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id }
      ],
      version: "profile-version-1"
    });
  });
});

// A deck's spinner and its load's failure belong to that deck: a loaded deck opened meanwhile shows neither (#797).
describe("Each deck's own load", () => {
  const LOAD_FAILURE = "The request could not be completed. Please try again.";
  const NO_ACCESS = "You do not have access to that PSL area.";
  const SAVED_BOLT = {
    ...PROFILE_VAULT_LIGHTNING_BOLT_CARD,
    cardId: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id,
    selectedCardId: "selected-bolt-1"
  };

  // Deck 1 (Serra Angel) and Deck 2 (Lightning Bolt); each detail load waits for the test to answer it.
  function holdTwoDeckLoads() {
    const listedDecks = [
      (profileDeckEnvelope({ cardCount: 1 }) as { deck: unknown }).deck,
      (profileDeckEnvelope({ cardCount: 1, deckId: "deck-2", name: "Deck 2", position: 1 }) as { deck: unknown }).deck
    ];
    const heldLoads: Record<string, Array<(response: Response) => void>> = {};
    const baseFetch = profileFetch("owned-bolt");
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = requestUrl(input);
      if (!init?.method && pathname.endsWith("/profile/me/decks")) {
        return jsonResponse(profileDeckListEnvelope(listedDecks));
      }
      const deckId = /\/profile\/me\/decks\/(deck-\d+)$/.exec(pathname)?.[1];
      if (deckId && init?.method === "PATCH") {
        const { name } = JSON.parse(String(init.body)) as { name: string };
        const position = deckId === "deck-1" ? 0 : 1;
        const renamed = profileDeckEnvelope({ cardCount: 1, deckId, name, position });
        listedDecks[position] = (renamed as { deck: unknown }).deck;
        return jsonResponse(renamed);
      }
      if (deckId && !init?.method) {
        return new Promise<Response>((resolve) => {
          heldLoads[deckId] = [...(heldLoads[deckId] ?? []), resolve];
        });
      }
      return baseFetch(input, init);
    }) as unknown as typeof fetch;
    return (deckId: string) => heldLoads[deckId] ?? [];
  }

  // Deck 2 loaded, then Deck 1 opened with its load still out.
  async function openLoadedDeckThenLoadingDeck(user: ReturnType<typeof userEvent.setup>) {
    const loadsOf = holdTwoDeckLoads();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openDeckFromHome(user, "Deck 2");
    await waitFor(() => expect(loadsOf("deck-2")).toHaveLength(1));
    await act(async () =>
      loadsOf("deck-2")[0]!(jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_BOLT], deckId: "deck-2", name: "Deck 2" })))
    );
    expect(
      await within(screen.getByRole("region", { name: "Deck 2" })).findByRole("article", { name: "Lightning Bolt" })
    ).toBeTruthy();
    await switchDeck(user, "Deck 1");
    await waitFor(() => expect(loadsOf("deck-1")).toHaveLength(1));
    return loadsOf;
  }

  async function switchDeck(user: ReturnType<typeof userEvent.setup>, name: string) {
    await user.selectOptions(within(workspacePane("right")).getByRole("combobox", { name: "Open deck" }), name);
    return screen.findByRole("region", { name });
  }

  it("shows no other deck's spinner on a loaded deck while that deck still loads", async () => {
    const user = userEvent.setup();
    await openLoadedDeckThenLoadingDeck(user);
    expect(within(screen.getByRole("region", { name: "Deck 1" })).getByText("Loading deck.")).toBeTruthy();

    const deckTwo = await switchDeck(user, "Deck 2");
    expect(within(deckTwo).queryByText("Loading deck.")).toBeNull();
    expect(within(deckTwo).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
  });

  it.each([
    ["fails while the loaded deck shows", true],
    ["failed before the loaded deck opened", false]
  ])("shows a deck's load failure on that deck only, when its load %s", async (_case, failsLate) => {
    const user = userEvent.setup();
    const loadsOf = await openLoadedDeckThenLoadingDeck(user);
    const failDeckOne = () =>
      act(async () =>
        loadsOf("deck-1")[0]!(jsonResponse({ error: { code: "server_error", message: "Deck unavailable." } }, { status: 500 }))
      );
    if (!failsLate) {
      await failDeckOne();
      expect(await within(screen.getByRole("region", { name: "Deck 1" })).findByText(LOAD_FAILURE)).toBeTruthy();
    }

    const deckTwo = await switchDeck(user, "Deck 2");
    if (failsLate) {
      await failDeckOne();
    }
    expect(within(deckTwo).queryByText(LOAD_FAILURE)).toBeNull();
    expect(within(deckTwo).queryByText("Loading deck.")).toBeNull();
    expect(within(deckTwo).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
  });

  // Neither deck cached: a later failure of another deck never takes a deck's own failure away (#797).
  it("keeps a deck's load failure when another deck's load fails later, until the deck loads again", async () => {
    const user = userEvent.setup();
    const loadsOf = holdTwoDeckLoads();
    const fail = (deckId: string, status: number) =>
      act(async () => loadsOf(deckId)[0]!(jsonResponse({ error: { code: "failed", message: "" } }, { status })));
    const deckTwo = () => screen.getByRole("region", { name: "Deck 2" });
    const right = () => within(workspacePane("right"));
    const backToLibrary = () => user.click(right().getByRole("button", { name: "Back to Decks" }));
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openDeckFromHome(user, "Deck 1");
    await waitFor(() => expect(loadsOf("deck-1")).toHaveLength(1));
    await switchDeck(user, "Deck 2");
    await waitFor(() => expect(loadsOf("deck-2")).toHaveLength(1));

    // Each failure has its own message, so a swap between the two decks would show.
    await fail("deck-2", 500);
    expect(await within(deckTwo()).findByText(LOAD_FAILURE)).toBeTruthy();
    await fail("deck-1", 403);
    expect(within(deckTwo()).getByText(LOAD_FAILURE)).toBeTruthy();
    expect(within(deckTwo()).queryByText(NO_ACCESS)).toBeNull();

    // The library shows the newest failure. Once Deck 1 loads, Deck 2's is the one left.
    await backToLibrary();
    expect(right().getByText(NO_ACCESS)).toBeTruthy();
    expect(right().queryByText(LOAD_FAILURE)).toBeNull();
    await openDeckFromHome(user, "Deck 1");
    await waitFor(() => expect(loadsOf("deck-1")).toHaveLength(2));
    await act(async () =>
      loadsOf("deck-1")[1]!(jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_BOLT], deckId: "deck-1", name: "Deck 1" })))
    );
    expect(await right().findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(right().queryByText(NO_ACCESS)).toBeNull();
    await backToLibrary();
    expect(right().getByText(LOAD_FAILURE)).toBeTruthy();

    // Opening Deck 2 again loads it again, and that load clears its failure.
    await openDeckFromHome(user, "Deck 2");
    await waitFor(() => expect(loadsOf("deck-2")).toHaveLength(2));
    await act(async () =>
      loadsOf("deck-2")[1]!(jsonResponse(profileDeckDetailEnvelope({ cards: [SAVED_BOLT], deckId: "deck-2", name: "Deck 2" })))
    );
    expect(await within(deckTwo()).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckTwo()).queryByText(LOAD_FAILURE)).toBeNull();
  });

  // Without its warning, a deck whose cards never loaded reads as an empty deck.
  it("keeps a deck's load failure through a rename, and drops it with the deck", async () => {
    const user = userEvent.setup();
    const loadsOf = holdTwoDeckLoads();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckOne = await openDeckFromHome(user, "Deck 1");
    await waitFor(() => expect(loadsOf("deck-1")).toHaveLength(1));
    await act(async () => loadsOf("deck-1")[0]!(jsonResponse({ error: { code: "failed", message: "" } }, { status: 500 })));
    expect(await within(deckOne).findByText(LOAD_FAILURE)).toBeTruthy();

    await user.click(within(deckOne).getByRole("button", { name: "Rename deck" }));
    await user.clear(within(deckOne).getByLabelText("Deck name"));
    await user.type(within(deckOne).getByLabelText("Deck name"), "Burn");
    await user.click(within(deckOne).getByRole("button", { name: "Save name" }));
    await confirmStep(user, "Rename deck");
    expect(await screen.findByText("Deck renamed to Burn.")).toBeTruthy();
    const renamed = within(screen.getByRole("region", { name: "Burn" }));
    expect(renamed.getByText(LOAD_FAILURE)).toBeTruthy();

    await user.click(renamed.getByRole("button", { name: "Delete deck" }));
    await confirmStep(user, "Delete deck");
    expect(await screen.findByText("Deck deleted.")).toBeTruthy();
    expect(within(workspacePane("right")).queryByText(LOAD_FAILURE)).toBeNull();
  });

  // Nothing could clear it again: a deleted deck can't be loaded or deleted.
  it("shows no failure for a deck deleted while it loaded, and keeps another deck's", async () => {
    const user = userEvent.setup();
    const loadsOf = holdTwoDeckLoads();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openDeckFromHome(user, "Deck 2");
    await waitFor(() => expect(loadsOf("deck-2")).toHaveLength(1));
    await act(async () => loadsOf("deck-2")[0]!(jsonResponse({ error: { code: "failed", message: "" } }, { status: 403 })));
    const deckOne = await switchDeck(user, "Deck 1");
    await waitFor(() => expect(loadsOf("deck-1")).toHaveLength(1));
    await user.click(within(deckOne).getByRole("button", { name: "Delete deck" }));
    await confirmStep(user, "Delete deck");
    expect(await screen.findByText("Deck deleted.")).toBeTruthy();

    await act(async () => loadsOf("deck-1")[0]!(jsonResponse({ error: { code: "failed", message: "" } }, { status: 500 })));
    const right = within(workspacePane("right"));
    expect(right.queryByText(LOAD_FAILURE)).toBeNull();
    expect(right.getByText(NO_ACCESS)).toBeTruthy();
  });
});

describe("Ownership tags from the server's check (#495)", () => {
  const BOLT_ID = "lightning-bolt-m10-146";
  const COUNTERSPELL_ID = "counterspell-mh2-267";
  const CHECK_PATH = "/profile/me/decks/ownership-check";

  type HeldCheck = { draft: Map<string, number>; answer: (response: Response) => void };

  // The test Vault is empty; the server's answer, not the browser, decides what is owned.
  function checkFetch(answer: (draft: Map<string, number>) => Response | null, held: HeldCheck[] = []) {
    const baseFetch = vaultRouteFetch();
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (requestUrl(input).pathname.endsWith(CHECK_PATH)) {
        const draft = ownershipCheckDraft(init);
        return (
          answer(draft) ??
          new Promise<Response>((resolve) => {
            held.push({ draft, answer: resolve });
          })
        );
      }
      return baseFetch(input, init);
    });
  }

  async function openBuilder(user: ReturnType<typeof userEvent.setup>) {
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Control");
    return { deckPanel, searchPanel };
  }

  it("shows the server's answer for the draft after an edit", async () => {
    const fetchMock = checkFetch(boltOwnedCheck);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const { deckPanel, searchPanel } = await openBuilder(user);

    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD, 2);
    await addSearchCardToDeck(user, searchPanel, deckPanel, COUNTERSPELL_CARD);
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));

    await waitFor(() => {
      expect(within(deckListRow(deckPanel, "Counterspell")).getByTitle("Ownership warning")).toBeTruthy();
    });
    expect(within(deckListRow(deckPanel, "Lightning Bolt")).queryByTitle("Ownership warning")).toBeNull();
    expect(within(deckStatus(deckPanel)).getByText("Ownership warning")).toBeTruthy();
    const checks = fetchMock.mock.calls.filter(([input]) => requestUrl(input).pathname.endsWith(CHECK_PATH));
    expect(ownershipCheckDraft(checks.at(-1)?.[1])).toEqual(
      new Map([
        [BOLT_ID, 2],
        [COUNTERSPELL_ID, 1]
      ])
    );
  });

  it("shows that a check is out, then the answer", async () => {
    const held: HeldCheck[] = [];
    globalThis.fetch = checkFetch(() => null, held) as unknown as typeof fetch;
    const user = userEvent.setup();
    const { deckPanel, searchPanel } = await openBuilder(user);
    await waitFor(() => expect(held).toHaveLength(1));
    held[0]?.answer(boltOwnedCheck(held[0].draft));

    await addSearchCardToDeck(user, searchPanel, deckPanel, COUNTERSPELL_CARD);

    expect(await within(deckStatus(deckPanel)).findByText("Checking ownership")).toBeTruthy();
    expect(within(deckStatus(deckPanel)).queryByText("Ownership warning")).toBeNull();
    await waitFor(() => expect(held).toHaveLength(2));
    held[1]?.answer(boltOwnedCheck(held[1].draft));
    expect(await within(deckStatus(deckPanel)).findByText("Ownership warning")).toBeTruthy();
    expect(within(deckStatus(deckPanel)).queryByText("Checking ownership")).toBeNull();
  });

  it("shows a failed check instead of ownership tags", async () => {
    globalThis.fetch = checkFetch(() =>
      jsonResponse({ error: { code: "server_error", message: "Check unavailable." } }, { status: 500 })
    ) as unknown as typeof fetch;
    const user = userEvent.setup();
    const { deckPanel, searchPanel } = await openBuilder(user);

    await addSearchCardToDeck(user, searchPanel, deckPanel, COUNTERSPELL_CARD);

    expect(await within(deckStatus(deckPanel)).findByText("Ownership check failed")).toBeTruthy();
    expect(within(deckStatus(deckPanel)).queryByText("Ownership warning")).toBeNull();
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));
    expect(within(deckListRow(deckPanel, "Counterspell")).queryByTitle("Ownership warning")).toBeNull();
  });

  it("never lets an older answer replace a newer draft's answer", async () => {
    const held: HeldCheck[] = [];
    // Answers only the draft that holds Lightning Bolt; holds the others.
    globalThis.fetch = checkFetch(
      (draft) => (draft.has(BOLT_ID) ? jsonResponse(ownershipCheckBody([])) : null),
      held
    ) as unknown as typeof fetch;
    const user = userEvent.setup();
    const { deckPanel, searchPanel } = await openBuilder(user);

    await addSearchCardToDeck(user, searchPanel, deckPanel, COUNTERSPELL_CARD);
    await waitFor(() => expect(held.some((check) => check.draft.has(COUNTERSPELL_ID))).toBe(true));
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    await waitFor(() => expect(within(deckStatus(deckPanel)).queryByText("Checking ownership")).toBeNull());

    // The Counterspell-only draft's answer lands last.
    for (const check of held) {
      check.answer(
        jsonResponse(
          ownershipCheckBody([ownershipCheckGroup(COUNTERSPELL_ID, "Counterspell", { total: 1, uncovered: 1 })])
        )
      );
    }

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(within(deckStatus(deckPanel)).queryByText("Ownership warning")).toBeNull();
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));
    expect(within(deckListRow(deckPanel, "Counterspell")).queryByTitle("Ownership warning")).toBeNull();
  });

  it("takes a season deck's copy-limit and ownership tags from the season check", async () => {
    const baseFetch = seasonFetch();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/seasons/season-1/decks/ownership-check")
        ? jsonResponse(
            ownershipCheckBody([
              ownershipCheckGroup(BOLT_ID, "Lightning Bolt", { total: 3, uncovered: 1, allowed: 2, excess: 1 })
            ])
          )
        : baseFetch(input, init)
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    await user.click(within(deckCardView(deckPanel)).getByRole("button", { name: "List view" }));

    await waitFor(() => {
      expect(within(deckListRow(deckPanel, "Lightning Bolt")).getByTitle("Ownership warning")).toBeTruthy();
    });
    expect(within(deckListRow(deckPanel, "Lightning Bolt")).getByTitle("Copy limit warning")).toBeTruthy();
    expect(within(deckStatus(deckPanel)).getByText("Ownership warning")).toBeTruthy();
    expect(within(deckStatus(deckPanel)).getByText("Copy-limit warning")).toBeTruthy();
    const check = fetchMock.mock.calls.find(([input]) =>
      requestUrl(input).pathname.endsWith("/seasons/season-1/decks/ownership-check")
    );
    expect(ownershipCheckDraft(check?.[1])).toEqual(new Map([[BOLT_ID, 3]]));
  });
});

describe("Export buttons (#274)", () => {
  // Serves every export download; jsdom has no object URLs and does not follow links.
  function withDownloads(baseFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
    URL.createObjectURL = vi.fn(() => "blob:psl-export");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/download")
        ? new Response("file", { headers: { "Content-Disposition": 'attachment; filename="export.csv"' } })
        : baseFetch(input, init)
    );
  }

  function downloadPaths(fetchMock: ReturnType<typeof vi.fn>): string[] {
    return fetchMock.mock.calls.map(([input]) => String(input)).filter((path) => path.includes("/download"));
  }

  it("exports the Vault and an open profile deck, saying what unsaved changes leave out", async () => {
    const fetchMock = withDownloads(profileFetch("owned-bolt"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    const deckPanel = await createDeckFromHome(user, "Burn");

    await user.click(within(vaultPanel).getByRole("button", { name: "Export" }));
    const vaultDialog = screen.getByRole("dialog", { name: "Export Vault" });
    await user.click(within(vaultDialog).getByRole("button", { name: "Download CSV" }));
    expect(await within(vaultDialog).findByRole("status")).toHaveProperty("textContent", "Downloaded export.csv.");
    await user.click(within(vaultDialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Export Vault" })).toBeNull();

    await addVaultCardToDeck(user, vaultPanel, deckPanel, PROFILE_VAULT_LIGHTNING_BOLT_CARD);
    const actions = within(deckPanel).getByRole("group", { name: "Deck actions" });
    await user.click(within(actions).getByRole("button", { name: "Export" }));
    const deckDialog = screen.getByRole("dialog", { name: "Export Burn" });
    expect(
      within(deckDialog).getByText("Your unsaved changes to Burn are not included. Save first to include them.")
    ).toBeTruthy();
    await user.click(within(deckDialog).getByRole("button", { name: "Download Moxfield" }));
    await within(deckDialog).findByRole("status");

    const paths = downloadPaths(fetchMock);
    expect(paths[0]).toBe("/api/v1/profile/me/vault/download?format=csv");
    expect(paths[1]).toMatch(/^\/api\/v1\/profile\/me\/decks\/[^/]+\/download\?format=moxfield$/);
  });

  it("exports the Season Pool and an open season deck from their own paths", async () => {
    const fetchMock = withDownloads(seasonFetch());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    await within(poolPanel).findByRole("article", { name: "Lightning Bolt" });

    await user.click(within(poolPanel).getByRole("button", { name: "Export" }));
    const poolDialog = screen.getByRole("dialog", { name: "Export Season Pool" });
    expect(within(poolDialog).queryByRole("button", { name: /^Copy / })).toBeNull();
    await user.click(within(poolDialog).getByRole("button", { name: "Download Archidekt" }));
    await within(poolDialog).findByRole("status");
    await user.click(within(poolDialog).getByRole("button", { name: "Close" }));

    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    const actions = within(deckPanel).getByRole("group", { name: "Deck actions" });
    expect(within(actions).getByRole("button", { name: "Export to Profile" })).toBeTruthy();
    await user.click(within(actions).getByRole("button", { name: "Export" }));
    const deckDialog = screen.getByRole("dialog", { name: "Export Copy Limit Deck" });
    expect(within(deckDialog).getByRole("button", { name: "Copy Archidekt" })).toBeTruthy();
    await user.click(within(deckDialog).getByRole("button", { name: "Download Excel" }));
    await within(deckDialog).findByRole("status");

    expect(downloadPaths(fetchMock)).toEqual([
      "/api/v1/seasons/season-1/card-pool/download?format=archidekt",
      "/api/v1/seasons/season-1/decks/season-deck-1/download?format=xlsx"
    ]);
  });
});
