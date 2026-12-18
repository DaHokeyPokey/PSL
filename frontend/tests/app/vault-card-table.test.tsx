import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep } from "../confirmStep";

import {
  PROFILE_VAULT_LIGHTNING_BOLT_CARD,
  PROFILE_VAULT_SERRA_ANGEL_CARD,
  TRANSFORM_SEARCH_CARD,
  createDeckFromHome,
  dimmingSelectorsFor,
  dragSelectedTileToTarget,
  jsonResponse,
  normalizedAppStyles,
  openSourceFromHome,
  paneContent,
  profileVaultCardFixture,
  profileVaultEnvelope,
  renderVaultRoute,
  requestUrl,
  searchCardFixture,
  searchPaneCards,
  submitPaneSearch,
  vaultRouteFetch
} from "./vault-test-support";

const TRANSFORM_CARD_NAME = TRANSFORM_SEARCH_CARD.name;

function tableVaultEnvelope() {
  const envelope = profileVaultEnvelope({
    items: [
      { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 2, seasonFloorQuantity: 1 },
      { card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 1, seasonFloorQuantity: 0 },
      { card: profileVaultCardFixture(TRANSFORM_SEARCH_CARD), personalQuantity: 1, seasonFloorQuantity: 0 }
    ]
  }) as { vault: { items: Array<{ card: { image_uris: unknown } }> } };
  // The transform entry carries both faces so inspect can show the back face from the table.
  (envelope.vault.items[2] as { card: { image_uris: unknown } }).card.image_uris = TRANSFORM_SEARCH_CARD.image_uris;
  return envelope;
}

function tableVaultFetch() {
  const routeFetch = vaultRouteFetch();
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (requestUrl(input).pathname.endsWith("/profile/me/vault") && !init?.method) {
      return jsonResponse(tableVaultEnvelope());
    }
    return routeFetch(input, init);
  });
}

async function openLoadedVault(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("group", { name: "Workspace panes" });
  const vaultPanel = await openSourceFromHome(user, "Vault");
  await searchPaneCards(user, vaultPanel);
  await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });
  return vaultPanel;
}

function tableRow(table: HTMLElement, cardName: string): HTMLElement {
  return within(table).getByRole("button", { name: `View details for ${cardName}` }).closest("tr") as HTMLElement;
}

describe("Vault card table view", () => {
  it("switches profile Vault cards to a table with the required columns without searching again", async () => {
    const fetchMock = tableVaultFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    const vaultPanel = await openLoadedVault(user);

    const viewGroup = within(vaultPanel).getByRole("group", { name: "Vault card view" });
    expect(within(viewGroup).getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")).toBe("true");
    const rangeText = paneContent(vaultPanel).querySelector(".psl-vault-source-range")?.textContent;
    const requestCount = fetchMock.mock.calls.length;
    const densityButtons = () =>
      within(within(vaultPanel).getByRole("group", { name: "Library density" })).getAllByRole(
        "button"
      ) as HTMLButtonElement[];
    expect(densityButtons().map((button) => button.disabled)).toEqual([false, false]);

    await user.click(within(viewGroup).getByRole("button", { name: "Table view" }));
    // Density only sizes grid tiles, so table view hides it (AID-705).
    expect(within(vaultPanel).queryByRole("group", { name: "Library density" })).toBeNull();

    const table = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    // The mockup's nine columns (#788); the Columns chooser keeps Mana value, Type and Release date.
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Select",
      "Card",
      "Cost",
      "Set",
      "Rarity",
      "Finish",
      "Qty",
      "Selected",
      "Actions"
    ]);
    // Card thumbnails keep a portrait card shape instead of the Deck Library's landscape art crop, before the name.
    expect(normalizedAppStyles).toMatch(/\.psl-vault-card-table-art \{\n {2}width: 1\.25rem;\n {2}height: 1\.75rem;/);
    const boltCells = within(tableRow(table, "Lightning Bolt")).getAllByRole("cell");
    expect(boltCells[1]?.querySelector(".psl-vault-card-table-art")).toBeTruthy();
    expect(within(boltCells[2] as HTMLElement).getByLabelText("Mana cost R")).toBeTruthy();
    expect(within(boltCells[2] as HTMLElement).getByRole("img", { name: "red mana" }).className).toBe("ms ms-cost ms-r");
    expect(boltCells.slice(3, 7).map((cell) => cell.textContent)).toEqual(["M10 146", "Common", "Nonfoil", "3"]);
    expect(within(vaultPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(requestCount);
    expect(paneContent(vaultPanel).querySelector(".psl-vault-source-range")?.textContent).toBe(rangeText);

    await user.click(within(viewGroup).getByRole("button", { name: "Grid view" }));
    expect(await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(vaultPanel).queryByRole("table", { name: "Vault cards" })).toBeNull();
    expect(densityButtons().map((button) => button.disabled)).toEqual([false, false]);

    await searchPaneCards(user, vaultPanel, "Serra");
    await user.click(within(viewGroup).getByRole("button", { name: "Table view" }));
    const filteredTable = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    expect(within(filteredTable).getByRole("button", { name: "View details for Serra Angel" })).toBeTruthy();
    expect(within(filteredTable).queryByRole("button", { name: "View details for Lightning Bolt" })).toBeNull();

    const searchPanel = await openSourceFromHome(user, "Card Search", "right");
    expect(within(searchPanel).queryByRole("group", { name: /card view/i })).toBeNull();
  });

  it("shows Scryfall's set image and the set name with the code in a tooltip, or the name alone without an image", async () => {
    const instantFixture = (id: string, name: string, setCode: string, setName: string) =>
      profileVaultCardFixture(
        searchCardFixture({
          colors: ["R"],
          collectorNumber: "7",
          id,
          manaCost: "{R}",
          manaValue: "1",
          name,
          rarity: "rare",
          setCode,
          setName,
          typeLine: "Instant"
        })
      );
    const promoCard = instantFixture("shock-slp-7", "Shock", "slp", "Secret Lair Promo");
    const unknownSetCard = instantFixture("burst-pxyz-7", "Burst Lightning", "pxyz", "Unknown Promos");
    const envelope = profileVaultEnvelope({
      items: [
        { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 1, seasonFloorQuantity: 0 },
        { card: promoCard, personalQuantity: 1, seasonFloorQuantity: 0 },
        { card: unknownSetCard, personalQuantity: 1, seasonFloorQuantity: 0 }
      ]
    }) as { vault: { items: Array<{ card: { set: Record<string, unknown> } }> } };
    // Lightning Bolt and Shock come with Scryfall set images; the unknown promo set has none.
    for (const [index, code] of [[0, "m10"], [1, "slp"]] as const) {
      (envelope.vault.items[index] as { card: { set: Record<string, unknown> } }).card.set.icon_svg_uri =
        `https://svgs.scryfall.io/sets/${code}.svg`;
    }
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault") && !init?.method
        ? jsonResponse(envelope)
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    const vaultPanel = await openLoadedVault(user);
    await user.click(
      within(within(vaultPanel).getByRole("group", { name: "Vault card view" })).getByRole("button", {
        name: "Table view"
      })
    );
    const table = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    // The cell reads "M10 146" (#788); its title names the set.
    const setCell = (code: string) =>
      [...table.querySelectorAll("td[title]")].find((cell) => cell.textContent?.startsWith(`${code} `)) as HTMLElement;

    for (const code of ["M10", "SLP"]) {
      const symbol = setCell(code).firstElementChild;
      expect(symbol?.tagName).toBe("IMG");
      expect(symbol?.getAttribute("src")).toBe(`https://svgs.scryfall.io/sets/${code.toLowerCase()}.svg`);
      expect(symbol?.getAttribute("alt")).toBe("");
      expect(symbol?.getAttribute("aria-hidden")).toBe("true");
      expect(symbol?.className).toBe("psl-set-symbol-image");
    }
    // No image leaves the plain text.
    expect(setCell("PXYZ").firstElementChild).toBeNull();
    // Symbols are decorative, so each cell reads its code and number; the title names the set.
    expect(["M10", "SLP", "PXYZ"].map((code) => setCell(code).getAttribute("title"))).toEqual([
      "Magic 2010",
      "Secret Lair Promo",
      "Unknown Promos"
    ]);
  });

  it("keeps selection, inspect, and profile delete working across views", async () => {
    globalThis.fetch = tableVaultFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    const vaultPanel = await openLoadedVault(user);
    const boltTile = within(vaultPanel).getByRole("article", { name: "Lightning Bolt" });
    await user.click(within(boltTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));

    const viewGroup = within(vaultPanel).getByRole("group", { name: "Vault card view" });
    await user.click(within(viewGroup).getByRole("button", { name: "Table view" }));
    const table = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    expect(within(table).getByRole("checkbox", { name: "Select Lightning Bolt" })).toHaveProperty("checked", true);
    // The 14px box sits on its 24px target with no label around it, so the row keeps the mockup's height (#684, #788).
    const serraBox = within(table).getByRole("checkbox", { name: "Select Serra Angel" });
    expect(serraBox.parentElement?.tagName).toBe("TD");
    await user.click(serraBox);
    expect(serraBox).toHaveProperty("checked", true);

    const transformArt = tableRow(table, TRANSFORM_CARD_NAME).querySelector("img");
    expect(transformArt?.getAttribute("src")).toBe("https://cards.scryfall.io/normal/front/aang.jpg");
    const detailsButton = within(table).getByRole("button", { name: `View details for ${TRANSFORM_CARD_NAME}` });
    // fireEvent.click leaves focus where it was, like Safari's button click.
    fireEvent.click(detailsButton);
    const dialog = screen.getByRole("dialog", { name: "Aang, at the Crossroads/Aang, Destined Savior details" });
    await user.click(within(dialog).getByRole("button", { name: /close/i }));
    expect(document.activeElement).toBe(detailsButton);

    await user.click(within(table).getByRole("button", { name: `Delete ${TRANSFORM_CARD_NAME}` }));
    await confirmStep(user, "Delete card");
    await waitFor(() => {
      expect(within(table).queryByRole("button", { name: `View details for ${TRANSFORM_CARD_NAME}` })).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Save Vault" })).toHaveProperty("disabled", false);

    await user.click(within(viewGroup).getByRole("button", { name: "Grid view" }));
    const serraTile = await within(vaultPanel).findByRole("article", { name: "Serra Angel" });
    expect(within(serraTile).getByRole("checkbox", { name: "Select Serra Angel" })).toHaveProperty("checked", true);
  });

  it("picks selected copies in the table, keeps them across views, and drags that many into a deck", async () => {
    globalThis.fetch = tableVaultFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    const vaultPanel = await openLoadedVault(user);
    const deckPanel = await createDeckFromHome(user, "Copies Deck");
    const viewGroup = within(vaultPanel).getByRole("group", { name: "Vault card view" });
    await user.click(within(viewGroup).getByRole("button", { name: "Table view" }));

    const table = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    expect(within(table).queryByRole("button", { name: "Add one Lightning Bolt" })).toBeNull();
    await user.click(within(table).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    expect(within(table).getByLabelText("1 selected Lightning Bolt card").textContent).toBe("1");
    const addOne = within(table).getByRole("button", { name: "Add one Lightning Bolt" });
    await user.click(addOne);
    await user.click(addOne);
    expect(within(table).getByLabelText("3 selected Lightning Bolt cards").textContent).toBe("3");
    // Lightning Bolt has 3 owned copies, so the count stops there.
    expect(addOne).toHaveProperty("disabled", true);
    expect(within(tableRow(table, "Lightning Bolt")).getAllByRole("cell")[6]?.textContent).toBe("3");

    await user.click(within(viewGroup).getByRole("button", { name: "Grid view" }));
    const boltTile = await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });
    expect(within(boltTile).getByLabelText("3 selected Lightning Bolt cards")).toBeTruthy();
    await user.click(within(viewGroup).getByRole("button", { name: "Table view" }));
    const returnedTable = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    expect(within(returnedTable).getByLabelText("3 selected Lightning Bolt cards")).toBeTruthy();

    dragSelectedTileToTarget(tableRow(returnedTable, "Lightning Bolt"), deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("×3");
    });
  });

  it("drags a table row into a deck", async () => {
    globalThis.fetch = tableVaultFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    const vaultPanel = await openLoadedVault(user);
    const deckPanel = await createDeckFromHome(user, "Table Deck");

    await user.click(
      within(within(vaultPanel).getByRole("group", { name: "Vault card view" })).getByRole("button", {
        name: "Table view"
      })
    );
    const table = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    // Unselected, so only the row's own drag start can put the card in the drag.
    dragSelectedTileToTarget(tableRow(table, "Lightning Bolt"), deckPanel);

    await waitFor(() => {
      expect(within(deckPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    });
  });
});

const VAULT_COLUMNS_STORAGE_KEY = "psl.vaultCards.columns";

function openTableView(user: ReturnType<typeof userEvent.setup>, vaultPanel: HTMLElement) {
  return user.click(
    within(within(vaultPanel).getByRole("group", { name: "Vault card view" })).getByRole("button", {
      name: "Table view"
    })
  );
}

function tableCardNames(table: HTMLElement): string[] {
  return within(table)
    .getAllByRole("button", { name: /^View details for / })
    .map((button) => button.textContent ?? "");
}

function sortedHeaders(table: HTMLElement): string[] {
  return within(table)
    .getAllByRole("columnheader")
    .filter((header) => header.hasAttribute("aria-sort"))
    .map((header) => `${header.textContent} ${header.getAttribute("aria-sort")}`);
}

describe("Vault card table sorting, columns, and unowned cards", () => {
  afterEach(() => {
    window.localStorage.removeItem(VAULT_COLUMNS_STORAGE_KEY);
  });

  it("sorts from headers in both directions with aria-sort, in step with Order by, and shows release dates and rarity badges", async () => {
    const envelope = tableVaultEnvelope() as unknown as {
      vault: { items: Array<{ card: { set: Record<string, unknown> } }> };
    };
    // Lightning Bolt (M10), Serra Angel (DMU), and Aang (TLA), oldest set first.
    ["2009-07-17", "2022-09-09", "2025-11-21"].forEach((releasedAt, index) => {
      (envelope.vault.items[index] as { card: { set: Record<string, unknown> } }).card.set.released_at = releasedAt;
    });
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault") && !init?.method
        ? jsonResponse(envelope)
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    const vaultPanel = await openLoadedVault(user);
    await openTableView(user, vaultPanel);
    // Mana value, Type and Release date start hidden (#788).
    await user.click(within(vaultPanel).getByText("Columns"));
    const chooser = within(vaultPanel).getByRole("group", { name: "Show columns" });
    for (const name of ["Mana value", "Type", "Release date"]) {
      await user.click(within(chooser).getByRole("checkbox", { name }));
    }
    const table = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    const orderSelect = within(vaultPanel).getByLabelText("Order source cards") as HTMLSelectElement;
    const clickHeader = (name: string) =>
      user.click(within(within(table).getByRole("columnheader", { name })).getByRole("button", { name }));
    const bolt = "Lightning Bolt";
    const serra = "Serra Angel";
    const aang = TRANSFORM_CARD_NAME;

    // The default card-number order has no column.
    expect(sortedHeaders(table)).toEqual([]);
    for (const name of ["Select", "Cost", "Type", "Selected", "Actions"]) {
      expect(within(within(table).getByRole("columnheader", { name })).queryByRole("button", { name })).toBeNull();
    }
    // A Type cell starts with a decorative card-type icon.
    const typeCell = (name: string) => within(tableRow(table, name)).getAllByRole("cell")[4];
    expect(typeCell(bolt)?.textContent).toBe("Instant");
    expect(typeCell(bolt)?.firstElementChild?.className).toBe("ms ms-instant psl-card-type-icon");
    expect(typeCell(bolt)?.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(typeCell(serra)?.firstElementChild?.className).toBe("ms ms-creature psl-card-type-icon");

    await clickHeader("Card");
    expect(sortedHeaders(table)).toEqual(["Card ascending"]);
    expect(orderSelect.value).toBe("name_asc");
    expect(tableCardNames(table)).toEqual([aang, bolt, serra]);
    await clickHeader("Card");
    expect(sortedHeaders(table)).toEqual(["Card descending"]);
    expect(orderSelect.value).toBe("name_desc");
    expect(tableCardNames(table)).toEqual([serra, bolt, aang]);

    // A new header starts ascending.
    await clickHeader("Release date");
    expect(sortedHeaders(table)).toEqual(["Release date ascending"]);
    expect(tableCardNames(table)).toEqual([bolt, serra, aang]);
    await clickHeader("Release date");
    expect(tableCardNames(table)).toEqual([aang, serra, bolt]);

    await clickHeader("Set");
    expect(orderSelect.value).toBe("set_asc");
    expect(tableCardNames(table)).toEqual([aang, serra, bolt]);

    // Equal quantities fall back to the name.
    await clickHeader("Qty");
    expect(orderSelect.value).toBe("quantity_asc");
    expect(tableCardNames(table)).toEqual([aang, serra, bolt]);
    await clickHeader("Qty");
    expect(tableCardNames(table)).toEqual([bolt, serra, aang]);

    await clickHeader("Mana value");
    expect(tableCardNames(table)).toEqual([bolt, aang, serra]);
    await clickHeader("Rarity");
    expect(tableCardNames(table)).toEqual([bolt, serra, aang]);

    // The Order by select moves the header state too.
    await user.selectOptions(orderSelect, "released_desc");
    expect(sortedHeaders(table)).toEqual(["Release date descending"]);
    await user.selectOptions(orderSelect, "collector_number_asc");
    expect(sortedHeaders(table)).toEqual([]);

    const boltRow = tableRow(table, bolt);
    // A set's release date is a calendar date: the same day in every timezone.
    const releaseDate = within(boltRow).getByText("Fri, Jul 17, 2009");
    expect(releaseDate.tagName).toBe("TIME");
    expect(releaseDate.getAttribute("datetime")).toBe("2009-07-17");
    // The rarity filter's colored dot, then the name (#788).
    const rarityCell = (row: HTMLElement) => row.querySelector(".psl-rarity-swatch")?.parentElement;
    expect(boltRow.querySelector(".psl-rarity-swatch.psl-rarity-common")?.getAttribute("aria-hidden")).toBe("true");
    expect(rarityCell(boltRow)?.textContent).toBe("Common");
    expect(tableRow(table, aang).querySelector(".psl-rarity-swatch.psl-rarity-mythic")).toBeTruthy();
    expect(rarityCell(tableRow(table, aang))?.textContent).toBe("Mythic");
  });

  it("hides optional columns from the column chooser and remembers the choice", async () => {
    globalThis.fetch = tableVaultFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    const vaultPanel = await openLoadedVault(user);
    await openTableView(user, vaultPanel);

    await user.click(within(vaultPanel).getByText("Columns"));
    const chooser = within(vaultPanel).getByRole("group", { name: "Show columns" });
    // Select, Card, and Actions always show; Mana value, Type and Release date start hidden (#788).
    const boxes = within(chooser).getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((box) => [box.parentElement?.textContent?.trim(), box.checked])).toEqual([
      ["Art", true],
      ["Cost", true],
      ["Mana value", false],
      ["Type", false],
      ["Set", true],
      ["Release date", false],
      ["Rarity", true],
      ["Finish", true],
      ["Qty", true],
      ["Selected", true]
    ]);

    // Art is the Card column's thumbnail, so hiding it drops the picture, not a column.
    await user.click(within(chooser).getByRole("checkbox", { name: "Art" }));
    await user.click(within(chooser).getByRole("checkbox", { name: "Release date" }));
    const hiddenHeaders = [
      "Select",
      "Card",
      "Cost",
      "Set",
      "Release date",
      "Rarity",
      "Finish",
      "Qty",
      "Selected",
      "Actions"
    ];
    const table = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(hiddenHeaders);
    expect(within(tableRow(table, "Lightning Bolt")).getAllByRole("cell")).toHaveLength(10);
    expect(table.querySelector(".psl-vault-card-table-art")).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(VAULT_COLUMNS_STORAGE_KEY) ?? "null")).toEqual([
      "manaValue",
      "type",
      "art"
    ]);
    // The Deck Library keeps its own choice.
    expect(window.localStorage.getItem("psl.deckLibrary.columns")).toBeNull();

    const viewGroup = within(vaultPanel).getByRole("group", { name: "Vault card view" });
    await user.click(within(viewGroup).getByRole("button", { name: "Grid view" }));
    await user.click(within(viewGroup).getByRole("button", { name: "Table view" }));
    const returnedTable = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    expect(within(returnedTable).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(
      hiddenHeaders
    );
  });

  it("shows the chosen set's unowned cards dimmed at quantity 0, never selected, dragged, or deleted", async () => {
    const fetchMock = tableVaultFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const setCardRequests = () =>
      fetchMock.mock.calls
        .map(([input]) => requestUrl(input))
        .filter((url) => url.pathname.endsWith("/cards/search") && url.searchParams.has("sets"));

    renderVaultRoute();
    const vaultPanel = await openLoadedVault(user);
    const deckPanel = await createDeckFromHome(user, "Unowned Deck");
    const unownedToggle = within(vaultPanel).getByRole("checkbox", { name: "Show unowned cards" });
    expect(unownedToggle).toHaveProperty("checked", false);
    // Hide lands is for Season Pool lists only (#469).
    expect(within(vaultPanel).queryByRole("checkbox", { name: "Hide lands" })).toBeNull();

    // With no set chosen, the Vault asks for one instead of loading every card.
    await user.click(unownedToggle);
    expect(within(vaultPanel).getByText("Choose a set and search to show its unowned cards.")).toBeTruthy();
    expect(setCardRequests()).toHaveLength(0);

    // The set filter now offers every set, not only owned ones.
    await user.click(within(paneContent(vaultPanel)).getByRole("button", { name: "Set" }));
    expect(screen.getByRole("checkbox", { name: "Modern Horizons 2 (MH2)" })).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "Magic 2010 (M10)" }));
    await submitPaneSearch(user, vaultPanel);
    await openTableView(user, vaultPanel);

    const table = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    await within(table).findByRole("button", { name: "View details for Ornithopter" });
    expect(tableCardNames(table)).toEqual(["Lightning Bolt", "Ornithopter"]);
    expect(setCardRequests().map((url) => [url.searchParams.get("sets"), url.searchParams.get("limit")])).toEqual([
      ["m10", "200"]
    ]);
    expect(paneContent(vaultPanel).querySelector(".psl-vault-results-count")?.textContent).toBe(
      "1 / 2 owned · 1 printing · 3 copies"
    );

    const unownedRow = tableRow(table, "Ornithopter");
    expect(unownedRow.className).toContain("psl-vault-card-table-row-unowned");
    expect(tableRow(table, "Lightning Bolt").className).not.toContain("psl-vault-card-table-row-unowned");
    // Only the thumbnail dims, so the name's inspect button and the other cells keep the theme's contrast.
    expect(dimmingSelectorsFor(".psl-vault-card-table-row-unowned")).toEqual([
      ".psl-vault-card-table-row-unowned .psl-vault-card-table-art"
    ]);
    expect(unownedRow.querySelector(".psl-vault-card-table-art")).toBeTruthy();
    expect(unownedRow.getAttribute("draggable")).not.toBe("true");
    expect(within(unownedRow).getByRole("checkbox", { name: "Select Ornithopter" })).toHaveProperty("disabled", true);
    // An unowned printing has no Vault row, so no finish.
    expect(within(unownedRow).getAllByRole("cell")[5]?.textContent).toBe("—");
    expect(within(unownedRow).getAllByRole("cell")[6]?.textContent).toBe("0");
    expect(within(unownedRow).queryByRole("button", { name: "Delete Ornithopter" })).toBeNull();

    // Dragging the unowned row adds nothing to the deck.
    dragSelectedTileToTarget(unownedRow, deckPanel);
    expect(within(deckPanel).queryByRole("article", { name: "Ornithopter" })).toBeNull();

    // Select all takes the owned cards only.
    await user.click(within(table).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(vaultPanel).getByRole("button", { name: "Select all source cards" }));
    expect(within(unownedRow).getByRole("checkbox", { name: "Select Ornithopter" })).toHaveProperty("checked", false);

    // The unowned card still opens its pop-up.
    await user.click(within(table).getByRole("button", { name: "View details for Ornithopter" }));
    expect(screen.getByRole("dialog", { name: "Ornithopter details" })).toBeTruthy();
    await user.click(within(screen.getByRole("dialog", { name: "Ornithopter details" })).getByRole("button", { name: /close/i }));

    // Turning the toggle off returns to owned cards only.
    await user.click(within(vaultPanel).getByRole("checkbox", { name: "Show unowned cards" }));
    expect(tableCardNames(within(vaultPanel).getByRole("table", { name: "Vault cards" }))).toEqual(["Lightning Bolt"]);
    expect(paneContent(vaultPanel).querySelector(".psl-vault-results-count")?.textContent).toBe("1 printing · 3 copies");
  });
});
