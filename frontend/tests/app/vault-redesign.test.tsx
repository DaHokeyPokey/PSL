import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  addSearchCardToDeck,
  BASE_LIGHTNING_BOLT_CARD,
  createDeckFromHome,
  dragEventInit,
  dragSelectedTileToTarget,
  findNamedCardTile,
  generatedSearchCards,
  jsonResponse,
  normalizedAppStyles,
  openDeckFromHome,
  paneDropTarget,
  profileVaultCardFixture,
  profileVaultEnvelope,
  renderVaultRoute,
  requestUrl,
  searchPaneCards,
  vaultRouteFetch
} from "./vault-test-support";

type User = ReturnType<typeof userEvent.setup>;

function pane(side: "left" | "right"): HTMLElement {
  return document.getElementById(side === "left" ? "vault-workspace-pane" : "deck-builder-workspace-pane") as HTMLElement;
}

function tabs(side: "left" | "right"): HTMLElement[] {
  return within(within(pane(side)).getByRole("tablist", { name: "Modules" })).getAllByRole("tab");
}

async function openTile(user: User, side: "left" | "right", label: string) {
  await user.click(screen.getByRole("button", { name: `Open ${side} ${label}` }));
}

async function renderPanes(user: User, left: string, right: string) {
  globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
  renderVaultRoute();
  await screen.findByRole("group", { name: "Workspace panes" });
  await openTile(user, "left", left);
  await openTile(user, "right", right);
}

describe("Vault / Deck Builder panes (#674, #682)", () => {
  it("names each pane for the module it shows, on desktop and phones, and an empty pane for its home", async () => {
    const user = userEvent.setup();
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    renderVaultRoute();
    const switcher = await screen.findByRole("group", { name: "Workspace panes" });

    expect(pane("left").getAttribute("aria-label")).toBe("Left home");
    expect(pane("right").getAttribute("aria-label")).toBe("Right home");
    expect(screen.queryByRole("region", { name: "Left pane" })).toBeNull();
    expect(screen.queryByText("Left pane")).toBeNull();

    await openTile(user, "left", "Card search");
    await openTile(user, "right", "Decks");

    expect(screen.getByRole("region", { name: "Card search" })).toBe(pane("left"));
    expect(screen.getByRole("region", { name: "Decks" })).toBe(pane("right"));
    expect(within(switcher).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "1Card search",
      "2Decks"
    ]);
    expect(within(switcher).getByRole("button", { name: "Card search workspace" })).toBeTruthy();
  });

  it("shows every module as a tab, dims the one the other pane shows, and switches modules with them", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Vault");

    const leftTabs = tabs("left");
    expect(leftTabs.map((tab) => tab.textContent)).toEqual(["Card search", "Vault", "Decks"]);
    expect(leftTabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(leftTabs.map((tab) => (tab as HTMLButtonElement).disabled)).toEqual([false, true, false]);
    expect(leftTabs[1]?.className).toContain("is-dimmed");
    // The tabs replace the switch buttons and the pane's home button.
    expect(screen.queryByRole("button", { name: "Left home" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Right home" })).toBeNull();

    await user.click(leftTabs[2] as HTMLElement);
    expect(pane("left").getAttribute("aria-label")).toBe("Decks");
    expect(tabs("right").map((tab) => (tab as HTMLButtonElement).disabled)).toEqual([false, false, true]);
  });

  it("adds cards dropped on the Vault tab to the Vault and opens it there, as the Vault tile did", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");

    await searchPaneCards(user, pane("left"), "Lightning");
    const tile = await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(tile, within(pane("right")).getByRole("tab", { name: "Vault" }));

    expect(pane("right").getAttribute("aria-label")).toBe("Vault");
    expect(await within(pane("right")).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(pane("right")).getByText("Unsaved changes")).toBeTruthy();
    // Only the workspace's own Vault tab takes cards: Card search and Decks tabs do not.
    expect(within(pane("right")).getByRole("tab", { name: "Decks" }).className).not.toContain("drop");
  });

  // An open deck's tabs sit inside the deck, but a card let go on its Vault tab goes to the Vault only (#682).
  it("adds cards let go on an open deck's Vault tab to the Vault only, and cards let go on the deck to the deck", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Burn");
    await searchPaneCards(user, pane("left"), "Lightning");
    const selectBolt = async () => {
      const tile = await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
      await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
      return tile;
    };

    // A pointer drag, let go on the tab.
    fireEvent.mouseDown(await selectBolt(), { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(within(pane("right")).getByRole("tab", { name: "Vault" }), { clientX: 80, clientY: 80 });
    await waitFor(() => expect(pane("right").getAttribute("aria-label")).toBe("Vault"));
    expect(await within(pane("right")).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(await openDeckFromHome(user, "Burn")).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();

    // A browser drag, dropped on the tab.
    dragSelectedTileToTarget(await selectBolt(), within(pane("right")).getByRole("tab", { name: "Vault" }));
    expect(pane("right").getAttribute("aria-label")).toBe("Vault");
    expect(within(await openDeckFromHome(user, "Burn")).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();

    // On the deck itself, both still add to the deck.
    fireEvent.mouseDown(await selectBolt(), { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(within(pane("right")).getByRole("toolbar", { name: "Library toolbar" }), { clientX: 80, clientY: 80 });
    expect(await within(screen.getByRole("region", { name: "Burn" })).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    dragSelectedTileToTarget(await selectBolt(), pane("right"));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Burn" })).getByText("2 of 60 cards")).toBeTruthy());
  });

  // An open deck Burn beside Card search, Lightning Bolt selected there, and a Vault that never loads.
  async function selectBoltBesideDeckWithUnloadedVault(user: User) {
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault") ? new Promise<Response>(() => undefined) : routeFetch(input, init)
    ) as unknown as typeof fetch;
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openTile(user, "left", "Card search");
    await openTile(user, "right", "Decks");
    await createDeckFromHome(user, "Burn");
    await searchPaneCards(user, pane("left"), "Lightning");
    const tile = await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    return { tile, vaultTab: within(pane("right")).getByRole("tab", { name: "Vault" }) };
  }

  // With the Vault not loaded, its tab refuses the cards, and the deck around it doesn't take them either (#627, #682).
  it("adds nothing when cards let go on an open deck's Vault tab are refused by an unloaded Vault", async () => {
    const user = userEvent.setup();
    const { tile, vaultTab } = await selectBoltBesideDeckWithUnloadedVault(user);

    fireEvent.mouseDown(tile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(vaultTab, { clientX: 80, clientY: 80 });
    dragSelectedTileToTarget(tile, vaultTab);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const deck = screen.getByRole("region", { name: "Burn" });
    expect(within(deck).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(within(deck).getByText("0 of 60 cards")).toBeTruthy();
    expect(within(deck).queryByText("Unsaved changes")).toBeNull();
  });

  // Over its Vault tab a card is not the deck's, so the deck it crossed stops looking like the drop target, also while
  // the tab refuses the card and after the refused drop (#682).
  it("stops marking the deck as the drop target over its Vault tab, also when the tab refuses the card", async () => {
    const user = userEvent.setup();
    const { tile, vaultTab } = await selectBoltBesideDeckWithUnloadedVault(user);
    const drag = dragEventInit();
    const deckTarget = paneDropTarget(pane("right"));

    fireEvent.dragStart(tile, drag);
    fireEvent.dragEnter(deckTarget, drag);
    fireEvent.dragOver(deckTarget, drag);
    expect(deckTarget.className).toContain("psl-deck-drop-target-active");

    fireEvent.dragEnter(vaultTab, drag);
    fireEvent.dragOver(vaultTab, drag);
    expect(document.querySelector(".psl-deck-drop-target-active")).toBeNull();
    fireEvent.drop(vaultTab, drag);
    expect(document.querySelector(".psl-deck-drop-target-active")).toBeNull();
    fireEvent.dragEnd(tile, drag);
  });

  // Clear all is a new look at the whole Vault, so it starts again on the first page, as Search does.
  it("goes back to the Vault's first page when Clear all drops its filters", async () => {
    const user = userEvent.setup();
    const routeFetch = vaultRouteFetch();
    const items = [
      ...generatedSearchCards("eoe", "Edge of Eternities", "EOE Fixture Card"),
      ...generatedSearchCards("tle", "Avatar: The Last Airbender Eternal", "TLE Fixture Card")
    ].map((card) => ({ card: profileVaultCardFixture(card), personalQuantity: 1, seasonFloorQuantity: 0 }));
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault")
        ? jsonResponse(profileVaultEnvelope({ items }))
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openTile(user, "left", "Vault");
    const vault = pane("left");
    await user.selectOptions(await within(vault).findByLabelText("Cards per page"), "25");
    expect(await within(vault).findByText("1-25 out of 150 cards")).toBeTruthy();

    await user.click(within(vault).getByRole("button", { name: "Set" }));
    await user.click(within(vault).getByRole("checkbox", { name: "Edge of Eternities (EOE)" }));
    await user.click(within(vault).getByRole("button", { name: "Search" }));
    expect(await within(vault).findByText("1-25 out of 75 cards")).toBeTruthy();
    await user.click(within(vault).getByRole("button", { name: "Last source page" }));
    expect(await within(vault).findByText("51-75 out of 75 cards")).toBeTruthy();

    await user.click(within(vault).getByRole("button", { name: "Clear all" }));
    expect(await within(vault).findByText("1-25 out of 150 cards")).toBeTruthy();
  });

  it("keeps one filter row, the filter chips with Clear all, one results bar and a selection bar", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    const left = pane("left");

    const searchField = within(left).getByLabelText("Card search", { selector: "input" }).closest(".psl-vault-search-field") as HTMLElement;
    expect(within(searchField).getByRole("button", { name: "Search" })).toBeTruthy();
    const filterRow = searchField.parentElement as HTMLElement;
    expect(filterRow.className).toContain("psl-vault-filter-row");
    expect(
      within(filterRow)
        .getAllByRole("button", { expanded: false })
        .map((button) => button.getAttribute("aria-label"))
    ).toEqual(["Set", "Colors", "Rarity", "Mana value"]);
    expect(within(left).queryByRole("group", { name: "Active filters" })).toBeNull();

    await user.click(within(left).getByRole("button", { name: "Colors" }));
    await user.click(within(left).getByRole("checkbox", { name: "W" }));
    await user.click(within(left).getByRole("checkbox", { name: "U" }));
    const chips = within(left).getByRole("group", { name: "Active filters" });
    expect(within(chips).getByRole("button", { name: "Remove filter: White or blue" })).toBeTruthy();
    await user.click(within(chips).getByRole("button", { name: "Remove filter: White or blue" }));
    expect(within(left).queryByRole("group", { name: "Active filters" })).toBeNull();

    // A set chip keeps the set's name while the set search hides it from the list.
    await user.click(within(left).getByRole("button", { name: "Set" }));
    await user.click(await within(left).findByRole("checkbox", { name: "Magic 2010 (M10)" }));
    await user.type(within(left).getByLabelText("Search sets"), "Dominaria");
    await waitFor(() => expect(within(left).queryByRole("checkbox", { name: "Magic 2010 (M10)" })).toBeNull());
    const setChips = within(left).getByRole("group", { name: "Active filters" });
    expect(within(setChips).getByRole("button", { name: "Remove filter: Set: Magic 2010" })).toBeTruthy();
    await user.click(within(setChips).getByRole("button", { name: "Remove filter: Set: Magic 2010" }));
    expect(within(left).queryByRole("button", { name: "Remove filter: Set: Magic 2010" })).toBeNull();

    // Count, then Sort, Show and the pager, in one bar.
    const order = within(left).getByLabelText("Order source cards");
    const bar = order.closest(".psl-vault-results-bar") as HTMLElement;
    const parts = [
      bar.querySelector(".psl-vault-source-range"),
      order,
      within(bar).getByLabelText("Cards per page"),
      within(bar).getByRole("navigation", { name: "Vault source pages" })
    ];
    for (const [index, part] of parts.slice(1).entries()) {
      expect((parts[index] as Node).compareDocumentPosition(part as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(within(bar).getByText("Sort")).toBeTruthy();
    expect(within(bar).getByText("Show")).toBeTruthy();

    expect(within(left).queryByRole("group", { name: "Selection" })).toBeNull();
    await searchPaneCards(user, left, "Lightning");
    const tile = await findNamedCardTile(left, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    const selection = within(left).getByRole("group", { name: "Selection" });
    expect(selection.textContent).toContain("1 selected");
    expect(selection.textContent).toContain("1 copy");
    expect(within(selection).getByRole("button", { name: "Select all source cards" }).textContent).toBe("Select all");
    expect(within(selection).getByRole("button", { name: "Select none source cards" }).textContent).toBe("Select none");
    expect(selection.textContent).toContain("Drag onto a deck or the Vault tab");
  });

  it("shows a selected card's checkbox and its − N + stepper without hovering", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await searchPaneCards(user, pane("left"), "Lightning");
    const tile = await findNamedCardTile(pane("left"), BASE_LIGHTNING_BOLT_CARD);
    expect(tile.className).toContain("psl-vault-search-card-tile-actions-visible");

    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.unhover(tile);
    await user.click(within(tile).getByRole("button", { name: "Add one Lightning Bolt" }));

    expect(within(tile).getByLabelText("2 selected Lightning Bolt cards").textContent).toBe("2");
    expect(within(tile).getByRole("button", { name: "Remove one Lightning Bolt" })).toBeTruthy();
    expect(tile.querySelector(".psl-vault-search-card-frame > .psl-deck-card-stack-count")?.textContent).toBe("x2");
    expect(within(pane("left")).getByRole("group", { name: "Selection" }).textContent).toContain("2 copies");
  });

  it("puts the Vault's actions in one row and its Columns chooser beside the view toggle", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Vault", "Decks");
    const left = pane("left");

    const actions = within(left).getByRole("group", { name: "Vault actions" });
    expect(within(actions).getByRole("checkbox", { name: "Show unowned cards" })).toBeTruthy();
    expect(within(actions).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Import",
      "Export",
      "Save Vault"
    ]);
    expect(left.querySelector(".psl-vault-pane-head summary")).toBeNull();

    await user.click(within(left).getByRole("button", { name: "Table view" }));
    const head = left.querySelector(".psl-vault-pane-head") as HTMLElement;
    expect(within(head).getByText("Columns")).toBeTruthy();
    expect(left.querySelectorAll("summary")).toHaveLength(1);
  });

  it("opens a deck with ‹ Decks, a name that switches decks, rename, the ⋯ menu, Discard, Save deck and a status row", async () => {
    const user = userEvent.setup();
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await createDeckFromHome(user, "Burn", "right", "40");
    await user.click(screen.getByRole("button", { name: "Back to Decks" }));
    await createDeckFromHome(user, "Control", "right", "40");
    const deckPanel = screen.getByRole("region", { name: "Control" });

    const switcher = within(deckPanel).getByRole("combobox", { name: "Open deck" }) as HTMLSelectElement;
    expect([...switcher.options].map((option) => option.textContent)).toEqual(["Burn", "Control"]);
    expect(within(deckPanel).getByRole("button", { name: "Rename deck" })).toBeTruthy();
    expect(within(deckPanel).getByRole("button", { name: "Discard Deck" }).textContent).toBe("Discard");
    expect(within(deckPanel).getByRole("button", { name: "Save Deck" }).textContent).toBe("Save deck");
    const menu = deckPanel.querySelector(".psl-active-deck-menu") as HTMLElement;
    expect(menu.querySelector("summary")?.getAttribute("aria-label")).toBe("More deck actions");
    expect(
      [...menu.querySelectorAll(".psl-active-deck-menu-item")].map((item) => item.textContent)
    ).toEqual(["Change cover", "Export", "Copy deck", "Delete deck"]);
    // Escape closes the menu from any of its items, and focus goes back to ⋯.
    const summary = menu.querySelector("summary") as HTMLElement;
    await user.click(summary);
    expect((menu as HTMLDetailsElement).open).toBe(true);
    (menu.querySelectorAll(".psl-active-deck-menu-item")[1] as HTMLElement).focus();
    await user.keyboard("{Escape}");
    expect((menu as HTMLDetailsElement).open).toBe(false);
    expect(document.activeElement).toBe(summary);

    const status = within(deckPanel).getByRole("list", { name: "Deck status" });
    expect(within(status).getByText("0 of 40 cards")).toBeTruthy();
    expect(within(status).getByText("40 short")).toBeTruthy();
    expect(deckPanel.querySelector(".psl-active-deck-meter")).toBeTruthy();
    expect(screen.queryByText("Matches with this deck")).toBeNull();

    await user.selectOptions(switcher, "Burn");
    expect(await screen.findByRole("region", { name: "Burn" })).toBeTruthy();
  });

  // Each deck keeps its own unsaved draft while the deck name switches between decks (#674).
  it("keeps a deck's unsaved cards when switching to another deck and back", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await createDeckFromHome(user, "Alpha");
    await createDeckFromHome(user, "Bravo");
    const openDeck = async (name: string) => {
      await user.selectOptions(within(pane("right")).getByRole("combobox", { name: "Open deck" }), name);
      return screen.findByRole("region", { name });
    };

    const alpha = await openDeck("Alpha");
    await addSearchCardToDeck(user, pane("left"), alpha, BASE_LIGHTNING_BOLT_CARD);
    expect(within(alpha).getByText("Unsaved changes")).toBeTruthy();

    const bravo = await openDeck("Bravo");
    expect(within(bravo).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(within(bravo).queryByText("Unsaved changes")).toBeNull();

    const alphaAgain = await openDeck("Alpha");
    expect(within(alphaAgain).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(alphaAgain).getByText("Unsaved changes")).toBeTruthy();
    expect(within(alphaAgain).getByText("1 of 60 cards")).toBeTruthy();
  });

  it("gives each deck box rename, cover, export, copy and delete, a + New deck tile, and no match sorts", async () => {
    const user = userEvent.setup();
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await createDeckFromHome(user, "Burn", "right", "40");
    await user.click(screen.getByRole("button", { name: "Back to Decks" }));
    const library = pane("right");

    expect(within(library).getByRole("button", { name: "New deck" }).textContent).toBe("New deck");
    const box = within(library).getByRole("article", { name: "Burn deck" });
    expect(
      within(box)
        .getAllByRole("button")
        .slice(1)
        .map((button) => button.getAttribute("aria-label"))
    ).toEqual(["Rename Burn", "Change cover of Burn", "Export Burn", "Copy Burn", "Delete Burn"]);
    expect(box.textContent).not.toMatch(/\d+-\d+ ·/);
    const sort = within(library).getByRole("combobox", { name: "Sort decks" }) as HTMLSelectElement;
    expect([...sort.options].map((option) => option.textContent)).toEqual([
      "Library order",
      "Deck name",
      "Card count",
      "Last updated"
    ]);
    expect(within(library).queryByText(/^Sorted by/)).toBeNull();
    expect(within(library).getByText("1 deck")).toBeTruthy();
    expect(within(library).getByText("Drop cards on a deck to add them")).toBeTruthy();

    await user.click(within(box).getByRole("button", { name: "Export Burn" }));
    expect(await screen.findByRole("dialog", { name: /Export/ })).toBeTruthy();
  });

  it("keeps tile and toolbar icons from shrinking, the search field at least 150px wide, and the tabs in one row", () => {
    expect(normalizedAppStyles).toContain(".psl-vault-icon {\n  flex-shrink: 0;\n  width: var(--psl-vault-icon-size, 1rem);");
    expect(normalizedAppStyles).toContain(".psl-vault-page svg.lucide,\n.psl-season-vault-strip svg.lucide {\n  flex-shrink: 0;");
    expect(normalizedAppStyles).toContain(".psl-vault-filter-row > .psl-vault-search-field {\n  flex: 1 1 12rem;\n  min-width: 150px;");
    expect(normalizedAppStyles).toMatch(/\.psl-vault-pane-tabs \{[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;/);
  });
});

describe("Vault / Deck Builder empty states stay (#674)", () => {
  it("still tells Card search to search first", async () => {
    const user = userEvent.setup();
    await renderPanes(user, "Card search", "Decks");
    await waitFor(() => expect(within(pane("left")).getByText("Search to show cards.")).toBeTruthy());
  });
});
