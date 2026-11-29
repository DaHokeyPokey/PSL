import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  PROFILE_VAULT_LIGHTNING_BOLT_CARD,
  PROFILE_VAULT_SERRA_ANGEL_CARD,
  TRANSFORM_SEARCH_CARD,
  createDeckFromHome,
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
    const densityButtons = within(
      within(vaultPanel).getByRole("group", { name: "Library density" })
    ).getAllByRole("button") as HTMLButtonElement[];
    expect(densityButtons.map((button) => button.disabled)).toEqual([false, false]);

    await user.click(within(viewGroup).getByRole("button", { name: "Table view" }));
    // Density only sizes grid tiles, so table view disables it.
    expect(densityButtons.map((button) => button.disabled)).toEqual([true, true]);

    const table = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Select",
      "Art",
      "Name",
      "Mana cost",
      "Mana value",
      "Type",
      "Set",
      "Rarity",
      "Quantity",
      "Selected",
      "Actions"
    ]);
    // Card thumbnails keep a portrait card shape instead of the Deck Library's landscape art crop.
    expect(normalizedAppStyles).toMatch(/\.psl-vault-card-table-art \{\n {2}width: 1\.6rem;\n {2}height: 2\.25rem;/);
    const boltCells = within(tableRow(table, "Lightning Bolt")).getAllByRole("cell");
    expect(within(boltCells[3] as HTMLElement).getByLabelText("Mana cost R")).toBeTruthy();
    expect(within(boltCells[3] as HTMLElement).getByRole("img", { name: "red mana" }).className).toBe("ms ms-cost ms-r");
    expect(boltCells.slice(4, 9).map((cell) => cell.textContent)).toEqual(["1", "Instant", "Magic 2010", "Common", "3"]);
    // A decorative card-type icon sits before the type text.
    expect(boltCells[5]?.firstElementChild?.className).toBe("ms ms-instant psl-card-type-icon");
    expect(boltCells[5]?.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    const serraTypeCell = within(tableRow(table, "Serra Angel")).getAllByRole("cell")[5];
    expect(serraTypeCell?.firstElementChild?.className).toBe("ms ms-creature psl-card-type-icon");
    expect(within(vaultPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(requestCount);
    expect(paneContent(vaultPanel).querySelector(".psl-vault-source-range")?.textContent).toBe(rangeText);

    await user.click(within(viewGroup).getByRole("button", { name: "Grid view" }));
    expect(await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(vaultPanel).queryByRole("table", { name: "Vault cards" })).toBeNull();
    expect(densityButtons.map((button) => button.disabled)).toEqual([false, false]);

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
    const setCell = (code: string) => table.querySelector(`td[title="${code}"]`) as HTMLElement;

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
    // Symbols are decorative, so each cell's accessible name is just the set name.
    for (const setName of ["Magic 2010", "Secret Lair Promo", "Unknown Promos"]) {
      expect(within(table).getByRole("cell", { name: setName })).toBeTruthy();
    }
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
    await user.click(within(table).getByRole("checkbox", { name: "Select Serra Angel" }));

    const transformArt = tableRow(table, TRANSFORM_CARD_NAME).querySelector("img");
    expect(transformArt?.getAttribute("src")).toBe("https://cards.scryfall.io/normal/front/aang.jpg");
    const detailsButton = within(table).getByRole("button", { name: `View details for ${TRANSFORM_CARD_NAME}` });
    // fireEvent.click leaves focus where it was, like Safari's button click.
    fireEvent.click(detailsButton);
    const dialog = screen.getByRole("dialog", { name: "Aang, at the Crossroads/Aang, Destined Savior details" });
    await user.click(within(dialog).getByRole("button", { name: /close/i }));
    expect(document.activeElement).toBe(detailsButton);

    await user.click(within(table).getByRole("button", { name: `Delete ${TRANSFORM_CARD_NAME}` }));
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
    expect(within(table).getByLabelText("1 selected Lightning Bolt card").textContent).toBe("x1");
    const addOne = within(table).getByRole("button", { name: "Add one Lightning Bolt" });
    await user.click(addOne);
    await user.click(addOne);
    expect(within(table).getByLabelText("3 selected Lightning Bolt cards").textContent).toBe("x3");
    // Lightning Bolt has 3 owned copies, so the count stops there.
    expect(addOne).toHaveProperty("disabled", true);
    expect(within(tableRow(table, "Lightning Bolt")).getAllByRole("cell")[8]?.textContent).toBe("3");

    await user.click(within(viewGroup).getByRole("button", { name: "Grid view" }));
    const boltTile = await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });
    expect(within(boltTile).getByLabelText("3 selected Lightning Bolt cards")).toBeTruthy();
    await user.click(within(viewGroup).getByRole("button", { name: "Table view" }));
    const returnedTable = within(vaultPanel).getByRole("table", { name: "Vault cards" });
    expect(within(returnedTable).getByLabelText("3 selected Lightning Bolt cards")).toBeTruthy();

    dragSelectedTileToTarget(tableRow(returnedTable, "Lightning Bolt"), deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");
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
