import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  jsonResponse,
  normalizedAppStyles,
  openPaneModule,
  originalFetch,
  profileDeckListEnvelope,
  profileVaultEnvelope,
  renderVaultRoute,
  requestUrl,
  verifiedUserResponse
} from "./vault-test-support";

function deckListItem({
  cardCount,
  id,
  name,
  position,
  updatedAt
}: {
  cardCount: number;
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
    updated_at: updatedAt
  };
}

// Persisted position order is deliberately not alphabetical, not by count, and not by date,
// so every sort field produces a different visible order than the default.
const DECK_LIST = [
  deckListItem({ cardCount: 60, id: "deck-burn", name: "Burn", position: 0, updatedAt: "2026-06-01T12:00:00Z" }),
  deckListItem({ cardCount: 40, id: "deck-angels", name: "Angels", position: 1, updatedAt: "2026-06-10T12:00:00Z" }),
  deckListItem({ cardCount: 75, id: "deck-control", name: "control deck", position: 2, updatedAt: "2026-06-05T12:00:00Z" })
];

function deckLibraryFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/auth/me")) {
      return verifiedUserResponse();
    }
    if (url.pathname.endsWith("/profile/me/vault")) {
      return jsonResponse(profileVaultEnvelope());
    }
    if (url.pathname.endsWith("/profile/me/decks") && !init?.method) {
      return jsonResponse(profileDeckListEnvelope(DECK_LIST));
    }
    return jsonResponse({ detail: `Unhandled ${init?.method ?? "GET"} ${url.pathname}` }, { status: 500 });
  });
}

function deckWriteRequests(fetchMock: ReturnType<typeof deckLibraryFetch>): string[] {
  return fetchMock.mock.calls
    .map(([input, init]) => `${init?.method ?? "GET"} ${requestUrl(input).pathname}`)
    .filter((entry) => entry.includes("/decks") && !entry.startsWith("GET "));
}

async function openDeckLibrary(fetchMock: ReturnType<typeof deckLibraryFetch>) {
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const user = userEvent.setup();
  renderVaultRoute();
  await screen.findByRole("group", { name: "Workspace panes" });
  await openPaneModule(user, "right", "Decks");
  const library = await screen.findByRole("region", { name: "Decks" });
  await within(library).findByRole("button", { name: /^Burn.*cards/ });
  return { library, user };
}

function visibleDeckNames(library: HTMLElement): string[] {
  return within(library)
    .getAllByRole("article")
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
    expect(within(library).getByRole("button", { name: "Create deck" })).toBeTruthy();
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
    expect(within(library).getByRole("button", { name: "Create deck" })).toBeTruthy();
    expect(within(library).getByText("3 decks")).toBeTruthy();
    expect(within(library).queryByText("Loading decks.")).toBeNull();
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
    expect(within(library).getByText("Sorted by deck name, ascending")).toBeTruthy();

    await user.click(within(library).getByRole("button", { name: "Sort direction: ascending" }));
    expect(visibleDeckNames(library)).toEqual(["control deck", "Burn", "Angels"]);
    expect(within(library).getByText("Sorted by deck name, descending")).toBeTruthy();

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
