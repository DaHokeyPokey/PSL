import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  jsonResponse,
  normalizedAppStyles,
  openPaneModule,
  profileDeckDetailEnvelope,
  originalFetch,
  profileDeckListEnvelope,
  profileVaultEnvelope,
  renderVaultRoute,
  requestUrl,
  resultsCount,
  verifiedUserResponse
} from "./vault-test-support";
import { cascadedValue, DESKTOP_VIEWPORT, PHONE_VIEWPORT } from "../cssCascade";

function deckListItem({
  cardCount,
  colorIdentity,
  id,
  name,
  position,
  updatedAt
}: {
  cardCount: number;
  colorIdentity?: string[];
  id: string;
  name: string;
  position: number;
  updatedAt: string;
}) {
  return {
    id,
    name,
    minimum_legal_card_count: 60,
    card_count: cardCount,
    position,
    created_at: "2026-06-01T12:00:00Z",
    updated_at: updatedAt,
    ...(colorIdentity ? { color_identity: colorIdentity } : {})
  };
}

// Persisted position order is deliberately not alphabetical, not by count, and not by date,
// so every sort field produces a different visible order than the default.
const DECK_LIST = [
  deckListItem({ cardCount: 60, id: "deck-burn", name: "Burn", position: 0, updatedAt: "2026-06-01T12:00:00Z" }),
  deckListItem({ cardCount: 40, id: "deck-angels", name: "Angels", position: 1, updatedAt: "2026-06-10T12:00:00Z" }),
  deckListItem({ cardCount: 75, id: "deck-control", name: "control deck", position: 2, updatedAt: "2026-06-05T12:00:00Z" })
];

function deckLibraryFetch(deckList: unknown[] = DECK_LIST) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/auth/me")) {
      return verifiedUserResponse();
    }
    if (url.pathname.endsWith("/profile/me/vault")) {
      return jsonResponse(profileVaultEnvelope());
    }
    if (url.pathname.endsWith("/profile/me/decks") && !init?.method) {
      return jsonResponse(profileDeckListEnvelope(deckList));
    }
    const detailMatch = url.pathname.match(/\/profile\/me\/decks\/([^/]+)$/);
    if (detailMatch && !init?.method) {
      const deck = (deckList as Array<{ id: string; name: string }>).find((candidate) => candidate.id === detailMatch[1]);
      return jsonResponse(profileDeckDetailEnvelope({ deckId: detailMatch[1], name: deck?.name ?? detailMatch[1] }));
    }
    return jsonResponse({ detail: `Unhandled ${init?.method ?? "GET"} ${url.pathname}` }, { status: 500 });
  });
}

function deckWriteRequests(fetchMock: ReturnType<typeof deckLibraryFetch>): string[] {
  return fetchMock.mock.calls
    .map(([input, init]) => `${init?.method ?? "GET"} ${requestUrl(input).pathname}`)
    .filter((entry) => entry.includes("/decks") && !entry.startsWith("GET "));
}

async function openDeckLibrary(fetchMock: ReturnType<typeof deckLibraryFetch>, firstDeckName = "Burn") {
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const user = userEvent.setup();
  renderVaultRoute();
  await screen.findByRole("group", { name: "Workspace panes" });
  await openPaneModule(user, "right", "Decks");
  const library = await screen.findByRole("region", { name: "Decks" });
  await within(library).findByRole("button", { name: new RegExp(`^${firstDeckName}.*cards`) });
  return { library, user };
}

function visibleDeckNames(library: HTMLElement): string[] {
  return within(library)
    .queryAllByRole("article")
    .map((article) => article.getAttribute("aria-label")?.replace(/ deck$/, "") ?? "");
}

describe("Deck Library search and sort controls", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("renders the controls and preserves persisted deck order by default", async () => {
    const fetchMock = deckLibraryFetch();
    const { library } = await openDeckLibrary(fetchMock);

    const toolbar = within(library).getByRole("toolbar", { name: "Deck library toolbar" });
    expect((within(toolbar).getByRole("searchbox", { name: "Search decks" }) as HTMLInputElement).value).toBe("");
    expect((within(toolbar).getByRole("combobox", { name: "Sort decks" }) as HTMLSelectElement).value).toBe("position");
    expect(within(toolbar).queryByRole("button", { name: "Clear deck search" })).toBeNull();
    expect(visibleDeckNames(library)).toEqual(["Burn", "Angels", "control deck"]);
    expect(deckWriteRequests(fetchMock)).toEqual([]);
  });

  it("filters decks by name case-insensitively on the client and can clear the query", async () => {
    const fetchMock = deckLibraryFetch();
    const { library, user } = await openDeckLibrary(fetchMock);
    const requestCountBeforeTyping = fetchMock.mock.calls.length;

    await user.type(within(library).getByRole("searchbox", { name: "Search decks" }), "ANG");

    expect(visibleDeckNames(library)).toEqual(["Angels"]);
    expect(within(library).getByRole("button", { name: /^New (season )?deck$/i })).toBeTruthy();
    expect(fetchMock.mock.calls.length).toBe(requestCountBeforeTyping);

    await user.click(within(library).getByRole("button", { name: "Clear deck search" }));

    expect((within(library).getByRole("searchbox", { name: "Search decks" }) as HTMLInputElement).value).toBe("");
    expect(visibleDeckNames(library)).toEqual(["Burn", "Angels", "control deck"]);
    expect(deckWriteRequests(fetchMock)).toEqual([]);
  });

  it("keeps the clear action visible for a whitespace-only query without filtering", async () => {
    const fetchMock = deckLibraryFetch();
    const { library, user } = await openDeckLibrary(fetchMock);

    await user.type(within(library).getByRole("searchbox", { name: "Search decks" }), "   ");

    expect(within(library).getByRole("button", { name: "Clear deck search" })).toBeTruthy();
    expect(visibleDeckNames(library)).toEqual(["Burn", "Angels", "control deck"]);
    expect(within(library).queryByText("No decks match your search.")).toBeNull();

    await user.click(within(library).getByRole("button", { name: "Clear deck search" }));

    expect((within(library).getByRole("searchbox", { name: "Search decks" }) as HTMLInputElement).value).toBe("");
    expect(within(library).queryByRole("button", { name: "Clear deck search" })).toBeNull();
  });

  it("shows a zero-match state distinct from having no decks while keeping Create deck visible", async () => {
    const fetchMock = deckLibraryFetch();
    const { library, user } = await openDeckLibrary(fetchMock);

    await user.type(within(library).getByRole("searchbox", { name: "Search decks" }), "zzz");

    expect(within(library).queryAllByRole("article")).toHaveLength(0);
    const noMatchMessage = within(library).getByText("No decks match your search.");
    expect(noMatchMessage.parentElement?.className).toContain("psl-deck-home-grid");
    expect(within(library).getByRole("button", { name: /^New (season )?deck$/i })).toBeTruthy();
    // The deck count follows the filters (#256); the no-match message, absent with no decks, keeps the states apart.
    expect(within(library).getByText(resultsCount("0 decks"))).toBeTruthy();
    expect(within(library).queryByText("Loading decks.")).toBeNull();
  });

  it("announces the zero-match message through an always-mounted status region in grid and table views", async () => {
    const fetchMock = deckLibraryFetch();
    const { library, user } = await openDeckLibrary(fetchMock);
    const search = within(library).getByRole("searchbox", { name: "Search decks" });

    // The live region must exist before the message appears, or screen readers skip the announcement.
    expect(within(library).getByRole("status").textContent).toBe("");
    await user.type(search, "zzz");
    expect(within(library).getByRole("status").textContent).toBe("No decks match your search.");

    await user.click(within(library).getByRole("button", { name: "Clear deck search" }));
    await user.click(within(library).getByRole("button", { name: "Table view" }));
    expect(within(library).getByRole("status").textContent).toBe("");
    await user.type(search, "zzz");
    expect(within(library).getByRole("status").textContent).toBe("No decks match your search.");
  });

  it("groups the sort select with its direction toggle so they always wrap together", async () => {
    const fetchMock = deckLibraryFetch();
    const { library } = await openDeckLibrary(fetchMock);

    const sortGroup = within(library).getByRole("combobox", { name: "Sort decks" }).closest(".psl-deck-library-sort-group");
    expect(sortGroup).not.toBeNull();
    expect(within(sortGroup as HTMLElement).getByRole("button", { name: /^Sort direction/ })).toBeTruthy();
    expect(normalizedAppStyles).toContain(".psl-vault-page .psl-deck-library-sort-group {\n  display: inline-flex;\n  flex-wrap: nowrap;");
  });

  it("keeps toolbar buttons at intrinsic width so they never take a full toolbar row", () => {
    // The shared Vault toolbar button is width: 100% (and again on narrow screens); inside the
    // Deck Library toolbar that stretched the direction button onto its own row in CI (#86 e2e).
    expect(normalizedAppStyles).toContain(
      ".psl-vault-page .psl-deck-library-controls .button.psl-vault-toolbar-button {\n  width: auto;"
    );
  });

  it("sorts by name, card count, and last updated with a direction toggle and never reorders decks", async () => {
    const fetchMock = deckLibraryFetch();
    const { library, user } = await openDeckLibrary(fetchMock);
    const sortSelect = within(library).getByRole("combobox", { name: "Sort decks" });

    expect((within(library).getByRole("button", { name: "Sort direction: ascending" }) as HTMLButtonElement).disabled).toBe(true);

    await user.selectOptions(sortSelect, "name");
    expect(visibleDeckNames(library)).toEqual(["Angels", "Burn", "control deck"]);
    // The Sort field itself says how the library is sorted; the "Sorted by" line is gone (#674).
    expect((sortSelect as HTMLSelectElement).value).toBe("name");
    expect(within(library).queryByText(/^Sorted by/)).toBeNull();

    await user.click(within(library).getByRole("button", { name: "Sort direction: ascending" }));
    expect(visibleDeckNames(library)).toEqual(["control deck", "Burn", "Angels"]);
    expect(within(library).getByRole("button", { name: "Sort direction: descending" })).toBeTruthy();

    await user.selectOptions(sortSelect, "cardCount");
    expect(visibleDeckNames(library)).toEqual(["control deck", "Burn", "Angels"]);
    await user.click(within(library).getByRole("button", { name: "Sort direction: descending" }));
    expect(visibleDeckNames(library)).toEqual(["Angels", "Burn", "control deck"]);

    await user.selectOptions(sortSelect, "updatedAt");
    expect(visibleDeckNames(library)).toEqual(["Burn", "control deck", "Angels"]);

    await user.selectOptions(sortSelect, "position");
    expect(visibleDeckNames(library)).toEqual(["Burn", "Angels", "control deck"]);
    expect((within(library).getByRole("button", { name: /^Sort direction/ }) as HTMLButtonElement).disabled).toBe(true);

    expect(deckWriteRequests(fetchMock)).toEqual([]);
    expect(fetchMock.mock.calls.some(([input]) => requestUrl(input).pathname.includes("/reorder"))).toBe(false);
  });
});

// Persisted order mixes identities so exact matching, composition, and order restoration are all observable.
// Colors are deliberately sent out of WUBRG order and in mixed case to exercise normalization.
const COLOR_DECK_LIST = [
  deckListItem({ cardCount: 60, colorIdentity: ["r", "W"], id: "deck-boros", name: "Boros Aggro", position: 0, updatedAt: "2026-06-01T12:00:00Z" }),
  deckListItem({ cardCount: 60, colorIdentity: ["W"], id: "deck-white-weenie", name: "White Weenie", position: 1, updatedAt: "2026-06-02T12:00:00Z" }),
  deckListItem({ cardCount: 60, colorIdentity: ["U", "W"], id: "deck-azorius", name: "Azorius Fliers", position: 2, updatedAt: "2026-06-03T12:00:00Z" }),
  deckListItem({ cardCount: 40, colorIdentity: [], id: "deck-artifacts", name: "Artifact Pile", position: 3, updatedAt: "2026-06-04T12:00:00Z" }),
  deckListItem({ cardCount: 60, colorIdentity: ["B", "U", "W"], id: "deck-esper", name: "Esper Control", position: 4, updatedAt: "2026-06-05T12:00:00Z" }),
  deckListItem({ cardCount: 60, colorIdentity: ["W"], id: "deck-mono-white", name: "Mono White", position: 5, updatedAt: "2026-06-06T12:00:00Z" }),
  deckListItem({ cardCount: 60, colorIdentity: ["R"], id: "deck-mono-red", name: "Mono Red Burn", position: 6, updatedAt: "2026-06-07T12:00:00Z" })
];
const ALL_COLOR_DECKS = [
  "Boros Aggro",
  "White Weenie",
  "Azorius Fliers",
  "Artifact Pile",
  "Esper Control",
  "Mono White",
  "Mono Red Burn"
];

function colorPip(library: HTMLElement, colorName: string): HTMLButtonElement {
  const group = within(library).getByRole("group", { name: "Filter decks by color identity" });
  return within(group).getByRole("button", { name: `Filter ${colorName} decks` }) as HTMLButtonElement;
}

describe("Deck Library color-identity filter", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("renders unpressed W/U/B/R/G/C pips and shows every deck with no selection", async () => {
    const fetchMock = deckLibraryFetch(COLOR_DECK_LIST);
    const { library } = await openDeckLibrary(fetchMock, "Boros Aggro");

    for (const colorName of ["white", "blue", "black", "red", "green", "colorless"]) {
      expect(colorPip(library, colorName).getAttribute("aria-pressed")).toBe("false");
    }
    expect(within(library).queryByRole("button", { name: "Clear color filter" })).toBeNull();
    expect(visibleDeckNames(library)).toEqual(ALL_COLOR_DECKS);
  });

  it("matches exact mono-color and multicolor identities, not decks that merely contain a color", async () => {
    const fetchMock = deckLibraryFetch(COLOR_DECK_LIST);
    const { library, user } = await openDeckLibrary(fetchMock, "Boros Aggro");

    await user.click(colorPip(library, "white"));
    expect(colorPip(library, "white").getAttribute("aria-pressed")).toBe("true");
    expect(visibleDeckNames(library)).toEqual(["White Weenie", "Mono White"]);

    await user.click(colorPip(library, "blue"));
    expect(visibleDeckNames(library)).toEqual(["Azorius Fliers"]);

    await user.click(colorPip(library, "black"));
    expect(visibleDeckNames(library)).toEqual(["Esper Control"]);

    await user.click(colorPip(library, "blue"));
    await user.click(colorPip(library, "black"));
    await user.click(colorPip(library, "red"));
    expect(visibleDeckNames(library)).toEqual(["Boros Aggro"]);
  });

  it("selects colorless decks with C and keeps C mutually exclusive with colored pips", async () => {
    const fetchMock = deckLibraryFetch(COLOR_DECK_LIST);
    const { library, user } = await openDeckLibrary(fetchMock, "Boros Aggro");

    await user.click(colorPip(library, "colorless"));
    expect(visibleDeckNames(library)).toEqual(["Artifact Pile"]);

    await user.click(colorPip(library, "red"));
    expect(colorPip(library, "colorless").getAttribute("aria-pressed")).toBe("false");
    expect(colorPip(library, "red").getAttribute("aria-pressed")).toBe("true");
    expect(visibleDeckNames(library)).toEqual(["Mono Red Burn"]);

    await user.click(colorPip(library, "white"));
    await user.click(colorPip(library, "colorless"));
    expect(colorPip(library, "red").getAttribute("aria-pressed")).toBe("false");
    expect(colorPip(library, "white").getAttribute("aria-pressed")).toBe("false");
    expect(colorPip(library, "colorless").getAttribute("aria-pressed")).toBe("true");
    expect(visibleDeckNames(library)).toEqual(["Artifact Pile"]);

    await user.click(colorPip(library, "colorless"));
    expect(colorPip(library, "colorless").getAttribute("aria-pressed")).toBe("false");
    expect(visibleDeckNames(library)).toEqual(ALL_COLOR_DECKS);
  });

  it("resets through one clear action and restores persisted order without any request", async () => {
    const fetchMock = deckLibraryFetch(COLOR_DECK_LIST);
    const { library, user } = await openDeckLibrary(fetchMock, "Boros Aggro");
    const requestCountBeforeFiltering = fetchMock.mock.calls.length;

    await user.click(colorPip(library, "white"));
    await user.click(colorPip(library, "red"));
    await user.click(within(library).getByRole("button", { name: "Clear color filter" }));

    expect(colorPip(library, "white").getAttribute("aria-pressed")).toBe("false");
    expect(colorPip(library, "red").getAttribute("aria-pressed")).toBe("false");
    expect(within(library).queryByRole("button", { name: "Clear color filter" })).toBeNull();
    expect(visibleDeckNames(library)).toEqual(ALL_COLOR_DECKS);
    expect(within(library).getByText(resultsCount("7 decks"))).toBeTruthy();
    expect(fetchMock.mock.calls.length).toBe(requestCountBeforeFiltering);
    expect(deckWriteRequests(fetchMock)).toEqual([]);
  });

  it("composes with deck-name search and visual sorting", async () => {
    const fetchMock = deckLibraryFetch(COLOR_DECK_LIST);
    const { library, user } = await openDeckLibrary(fetchMock, "Boros Aggro");

    await user.click(colorPip(library, "white"));
    await user.selectOptions(within(library).getByRole("combobox", { name: "Sort decks" }), "name");
    expect(visibleDeckNames(library)).toEqual(["Mono White", "White Weenie"]);

    await user.click(within(library).getByRole("button", { name: "Sort direction: ascending" }));
    expect(visibleDeckNames(library)).toEqual(["White Weenie", "Mono White"]);

    await user.type(within(library).getByRole("searchbox", { name: "Search decks" }), "mono");
    expect(visibleDeckNames(library)).toEqual(["Mono White"]);

    await user.click(colorPip(library, "white"));
    expect(visibleDeckNames(library)).toEqual(["Mono White", "Mono Red Burn"]);
    expect(deckWriteRequests(fetchMock)).toEqual([]);
  });

  it("shows a distinct zero-match message for colors while keeping Create deck visible", async () => {
    const fetchMock = deckLibraryFetch(COLOR_DECK_LIST);
    const { library, user } = await openDeckLibrary(fetchMock, "Boros Aggro");

    await user.click(colorPip(library, "green"));

    expect(visibleDeckNames(library)).toEqual([]);
    const message = within(library).getByText("No decks match the selected colors.");
    expect(message.parentElement?.className).toContain("psl-deck-home-grid");
    expect(within(library).getByRole("button", { name: /^New (season )?deck$/i })).toBeTruthy();
  });

  it("uses neutral empty-state copy when search matches but the color filter removes every result", async () => {
    const fetchMock = deckLibraryFetch(COLOR_DECK_LIST);
    const { library, user } = await openDeckLibrary(fetchMock, "Boros Aggro");

    await user.type(within(library).getByRole("searchbox", { name: "Search decks" }), "Mono");
    expect(visibleDeckNames(library)).toEqual(["Mono White", "Mono Red Burn"]);

    await user.click(colorPip(library, "blue"));

    expect(visibleDeckNames(library)).toEqual([]);
    expect(within(library).getByText("No decks match your search and color filters.")).toBeTruthy();
    expect(within(library).queryByText("No decks match your search.")).toBeNull();
    expect(within(library).queryByText("No decks match the selected colors.")).toBeNull();

    await user.click(within(library).getByRole("button", { name: "Clear color filter" }));
    expect(visibleDeckNames(library)).toEqual(["Mono White", "Mono Red Burn"]);
  });

  it("toggles pips from the keyboard and exposes the pressed state", async () => {
    const fetchMock = deckLibraryFetch(COLOR_DECK_LIST);
    const { library, user } = await openDeckLibrary(fetchMock, "Boros Aggro");

    colorPip(library, "red").focus();
    await user.keyboard("{Enter}");
    expect(colorPip(library, "red").getAttribute("aria-pressed")).toBe("true");
    expect(visibleDeckNames(library)).toEqual(["Mono Red Burn"]);

    await user.keyboard(" ");
    expect(colorPip(library, "red").getAttribute("aria-pressed")).toBe("false");
    expect(visibleDeckNames(library)).toEqual(ALL_COLOR_DECKS);
  });
});

const DENSITY_STORAGE_KEY = "psl.deckLibrary.density";

function densityButton(library: HTMLElement, label: "Small density" | "Large density"): HTMLButtonElement {
  const group = within(library).getByRole("group", { name: "Deck library density" });
  return within(group).getByRole("button", { name: label }) as HTMLButtonElement;
}

function deckGridClassName(library: HTMLElement): string {
  return library.querySelector(".psl-deck-home-grid")?.className ?? "";
}

describe("Deck Library density", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("defaults to Large and switches to Small without requests, reordering, or losing deck details and actions", async () => {
    const fetchMock = deckLibraryFetch(COLOR_DECK_LIST);
    const { library, user } = await openDeckLibrary(fetchMock, "Boros Aggro");
    const requestCountBeforeSwitch = fetchMock.mock.calls.length;

    expect(densityButton(library, "Large density").getAttribute("aria-pressed")).toBe("true");
    expect(deckGridClassName(library)).toContain("psl-deck-home-grid-density-large");

    await user.click(densityButton(library, "Small density"));

    expect(densityButton(library, "Small density").getAttribute("aria-pressed")).toBe("true");
    expect(deckGridClassName(library)).toContain("psl-deck-home-grid-density-small");
    expect(visibleDeckNames(library)).toEqual(ALL_COLOR_DECKS);
    for (const deckName of ALL_COLOR_DECKS) {
      expect(within(library).getByRole("button", { name: new RegExp(`^${deckName}.*cards`) })).toBeTruthy();
      expect(within(library).getByRole("button", { name: `Copy ${deckName}` })).toBeTruthy();
      expect(within(library).getByRole("button", { name: `Delete ${deckName}` })).toBeTruthy();
    }
    expect(within(library).getByText("Colorless identity")).toBeTruthy();
    expect(fetchMock.mock.calls.length).toBe(requestCountBeforeSwitch);
    expect(deckWriteRequests(fetchMock)).toEqual([]);
    expect(window.localStorage.getItem(DENSITY_STORAGE_KEY)).toBe("small");
  });

  it("restores a saved Small density on a fresh load", async () => {
    window.localStorage.setItem(DENSITY_STORAGE_KEY, "small");
    const { library } = await openDeckLibrary(deckLibraryFetch(COLOR_DECK_LIST), "Boros Aggro");

    expect(densityButton(library, "Small density").getAttribute("aria-pressed")).toBe("true");
    expect(deckGridClassName(library)).toContain("psl-deck-home-grid-density-small");
  });

  it("falls back to Large for an unknown saved value", async () => {
    window.localStorage.setItem(DENSITY_STORAGE_KEY, "huge");
    const { library } = await openDeckLibrary(deckLibraryFetch(COLOR_DECK_LIST), "Boros Aggro");

    expect(densityButton(library, "Large density").getAttribute("aria-pressed")).toBe("true");
    expect(deckGridClassName(library)).toContain("psl-deck-home-grid-density-large");
  });

  it("falls back to Large, still switches, and keeps the choice across opening a deck when storage is unavailable", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    const { library, user } = await openDeckLibrary(deckLibraryFetch(COLOR_DECK_LIST), "Boros Aggro");

    expect(densityButton(library, "Large density").getAttribute("aria-pressed")).toBe("true");
    await user.click(densityButton(library, "Small density"));
    expect(densityButton(library, "Small density").getAttribute("aria-pressed")).toBe("true");
    expect(deckGridClassName(library)).toContain("psl-deck-home-grid-density-small");

    await user.click(within(library).getByRole("button", { name: /^Boros Aggro.*cards/ }));
    expect(await screen.findByRole("region", { name: "Boros Aggro" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Back to (Season )?decks$/i }));
    const libraryAfterReturn = await screen.findByRole("region", { name: "Decks" });
    expect(densityButton(libraryAfterReturn, "Small density").getAttribute("aria-pressed")).toBe("true");
    expect(deckGridClassName(libraryAfterReturn)).toContain("psl-deck-home-grid-density-small");
  });

  // Density only sizes the boxes, so table mode hides it and five tabs fit beside the tools (AID-705).
  it("hides the density control in table mode", async () => {
    const { library, user } = await openDeckLibrary(deckLibraryFetch(COLOR_DECK_LIST), "Boros Aggro");
    const viewGroup = within(library).getByRole("group", { name: "Deck library view" });

    await user.click(within(viewGroup).getByRole("button", { name: "Table view" }));
    expect(within(library).queryByRole("group", { name: "Deck library density" })).toBeNull();

    await user.click(within(viewGroup).getByRole("button", { name: "Grid view" }));
    expect(densityButton(library, "Small density").disabled).toBe(false);
  });

  it("shrinks the pane-relative deck-box minimum and wraps actions for Small density", () => {
    expect(normalizedAppStyles).toContain(
      ".psl-deck-home-grid.psl-deck-home-grid-density-small {\n  --psl-deck-home-card-min: 7.25rem;"
    );
    document.body.innerHTML =
      '<div class="psl-deck-home-grid psl-deck-home-grid-density-small"><div class="psl-deck-home-card-actions"></div></div>';
    const actions = document.querySelector(".psl-deck-home-card-actions") as HTMLElement;
    for (const viewport of [DESKTOP_VIEWPORT, PHONE_VIEWPORT]) {
      expect(cascadedValue(actions, "display", [], viewport)).toBe("flex");
      expect(cascadedValue(actions, "flex-wrap", [], viewport)).toBe("wrap");
    }
    // Five identity pips must fit the narrower Small box (review on PR #151).
    expect(normalizedAppStyles).toContain(
      ".psl-deck-home-grid-density-small .psl-deck-box-card {\n  min-height: 0;\n  padding-inline: 0.45rem;"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-deck-home-grid-density-small .psl-deck-box-card-identity {\n  flex-wrap: wrap;\n  max-width: 100%;"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-deck-home-grid-density-small .psl-deck-box-card-identity-pip {\n  --psl-mana-token-box-size: 1.1rem;"
    );
  });
});
