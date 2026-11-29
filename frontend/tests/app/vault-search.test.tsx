import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  vaultRouteFetch,
  vaultTransformRouteFetch,
  renderVaultRoute,
  BASE_LIGHTNING_BOLT_CARD,
  SERRA_ANGEL_CARD,
  COUNTERSPELL_CARD,
  openSourceFromHome,
  paneContent,
  submitPaneSearch,
  addSearchCardToVault,
  createDeckFromHome,
  requestUrl,

} from "./vault-test-support";

function cardSearchRequests(fetchMock: ReturnType<typeof vaultRouteFetch>): URL[] {
  return fetchMock.mock.calls
    .map(([input]) => requestUrl(input))
    .filter((url) => url.pathname.endsWith("/cards/search"));
}

describe("Vault search and filters", () => {
  it("sends no card search while editing the query or filters until Search is pressed", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");

    await user.type(screen.getByLabelText("Card search"), "Serra");
    await user.click(screen.getByRole("button", { name: "Mana" }));
    await user.click(screen.getByRole("checkbox", { name: "W" }));
    await user.click(screen.getByRole("button", { name: "Rarity" }));
    await user.click(screen.getByRole("checkbox", { name: "Uncommon" }));
    await user.click(screen.getByRole("button", { name: "Total mana" }));
    await user.click(screen.getByRole("checkbox", { name: "5" }));

    expect(cardSearchRequests(fetchMock)).toHaveLength(0);
    expect(within(searchPanel).getByText("Search to show cards.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await within(searchPanel).findByRole("img", { name: "Serra Angel" })).toBeTruthy();
    const requests = cardSearchRequests(fetchMock);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.searchParams.get("q")).toBe("Serra");
    expect(requests[0]?.searchParams.get("colors")).toBe("W");
    expect(requests[0]?.searchParams.get("rarity")).toBe("uncommon");
    expect(requests[0]?.searchParams.get("mana_value")).toBe("5");
  });

  it("keeps the pre-search empty state distinct from a zero-match search", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");

    expect(within(searchPanel).getByText("Search to show cards.")).toBeTruthy();
    expect(within(searchPanel).queryByText("No cards match this search.")).toBeNull();

    await user.type(screen.getByLabelText("Card search"), "no such card anywhere");
    await user.click(screen.getByRole("button", { name: "Search" }));

    expect(await within(searchPanel).findByText("No cards match this search.")).toBeTruthy();
    expect(within(searchPanel).queryByText("Search to show cards.")).toBeNull();
    expect(screen.getByText("0 out of 0 cards")).toBeTruthy();
  });

  it("pages, orders, and resizes with the submitted filters, not unsubmitted edits", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openSourceFromHome(user, "Card Search");

    // "Edge" matches the two Edge of Eternities fixture sets: 150 cards, all rare.
    const searchInput = screen.getByLabelText("Card search");
    await user.type(searchInput, "Edge");
    await user.click(screen.getByRole("button", { name: "Rarity" }));
    await user.click(screen.getByRole("checkbox", { name: "Rare" }));
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => {
      expect(screen.getByText("1-25 out of 150 cards")).toBeTruthy();
    });

    // Unsubmitted edits to both the text query and a checkbox filter.
    await user.clear(searchInput);
    await user.type(searchInput, "Serra");
    await user.click(screen.getByRole("button", { name: "Rarity" }));
    await user.click(screen.getByRole("checkbox", { name: "Uncommon" }));
    expect(cardSearchRequests(fetchMock)).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Next source page" }));
    await waitFor(() => {
      expect(screen.getByText("26-50 out of 150 cards")).toBeTruthy();
    });
    await user.selectOptions(screen.getByLabelText("Order source cards"), "name_desc");
    await waitFor(() => {
      expect(cardSearchRequests(fetchMock)).toHaveLength(3);
    });
    await user.selectOptions(screen.getByLabelText("Cards per page"), "50");
    await waitFor(() => {
      expect(screen.getByText("1-50 out of 150 cards")).toBeTruthy();
    });

    const requests = cardSearchRequests(fetchMock);
    expect(requests).toHaveLength(4);
    expect(requests.map((url) => url.searchParams.get("q"))).toEqual(["Edge", "Edge", "Edge", "Edge"]);
    expect(requests.map((url) => url.searchParams.get("rarity"))).toEqual(["rare", "rare", "rare", "rare"]);
    expect(requests[1]?.searchParams.get("offset")).toBe("25");
    expect(requests[2]?.searchParams.get("order")).toBe("name_desc");
    expect(requests[3]?.searchParams.get("limit")).toBe("50");
    expect((searchInput as HTMLInputElement).value).toBe("Serra");
  });

  it("keeps Card Search and Vault source filters separate when switching source choices", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    let sourcePanel = await openSourceFromHome(user, "Card Search");
    const rightVaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, sourcePanel, rightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await addSearchCardToVault(user, sourcePanel, rightVaultPanel, SERRA_ANGEL_CARD);
    await user.click(screen.getByRole("button", { name: "Right home" }));

    sourcePanel = screen.getByRole("region", { name: "Card Search" });
    expect(within(sourcePanel).queryByRole("img", { name: COUNTERSPELL_CARD.name })).toBeNull();
    await user.clear(within(paneContent(sourcePanel)).getByLabelText("Card search"));
    await user.type(within(paneContent(sourcePanel)).getByLabelText("Card search"), "Counterspell");
    await user.click(within(paneContent(sourcePanel)).getByRole("button", { name: "Mana" }));
    await user.click(within(paneContent(sourcePanel)).getByRole("checkbox", { name: "U" }));
    expect(within(sourcePanel).queryByRole("img", { name: COUNTERSPELL_CARD.name })).toBeNull();
    await submitPaneSearch(user, sourcePanel);
    expect(await within(sourcePanel).findByRole("img", { name: COUNTERSPELL_CARD.name })).toBeTruthy();
    expect(within(sourcePanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Left home" }));
    sourcePanel = await openSourceFromHome(user, "Vault");
    expect((within(paneContent(sourcePanel)).getByLabelText("Card search") as HTMLInputElement).value).toBe("");
    expect(within(paneContent(sourcePanel)).getByRole("button", { name: "Mana" }).textContent).toContain("Any");
    expect(within(sourcePanel).getByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(within(sourcePanel).getByRole("img", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();

    await user.type(within(paneContent(sourcePanel)).getByLabelText("Card search"), "Serra");
    await user.click(within(paneContent(sourcePanel)).getByRole("button", { name: "Mana" }));
    await user.click(within(paneContent(sourcePanel)).getByRole("checkbox", { name: "W" }));
    expect(within(sourcePanel).getByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(within(sourcePanel).getByRole("img", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();

    await submitPaneSearch(user, sourcePanel);
    expect(within(sourcePanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
    expect(within(sourcePanel).getByRole("img", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Left home" }));
    sourcePanel = await openSourceFromHome(user, "Card Search");
    expect((within(paneContent(sourcePanel)).getByLabelText("Card search") as HTMLInputElement).value).toBe(
      "Counterspell"
    );
    expect(within(paneContent(sourcePanel)).getByRole("button", { name: "Mana" }).textContent).toContain("1");
    expect(within(sourcePanel).getByRole("img", { name: COUNTERSPELL_CARD.name })).toBeTruthy();
    expect(within(sourcePanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Left home" }));
    sourcePanel = await openSourceFromHome(user, "Vault");
    expect((within(paneContent(sourcePanel)).getByLabelText("Card search") as HTMLInputElement).value).toBe("Serra");
    expect(within(paneContent(sourcePanel)).getByRole("button", { name: "Mana" }).textContent).toContain("1");
    expect(within(sourcePanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
    expect(within(sourcePanel).getByRole("img", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();
  }, 20000);

  it("uses the shared source controls and scroll area for Vault results", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await addSearchCardToVault(user, searchPanel, vaultPanel, SERRA_ANGEL_CARD);
    await user.click(screen.getByRole("button", { name: "Left home" }));
    const pageSizeSelect = screen.getByLabelText("Cards per page") as HTMLSelectElement;
    const pageSelect = screen.getByLabelText("Vault source page") as HTMLSelectElement;
    const orderSelect = screen.getByLabelText("Order source cards") as HTMLSelectElement;

    expect(pageSizeSelect.value).toBe("25");
    expect(pageSelect.value).toBe("1");
    expect(screen.getByRole("navigation", { name: "Vault source pages" })).toBeTruthy();
    expect(vaultPanel.querySelector(".psl-vault-card-scroll-area-vault")).toBeTruthy();
    expect(vaultPanel.querySelector(".psl-vault-search-card-grid")).toBeTruthy();
    expect(within(vaultPanel).getByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(within(vaultPanel).getByRole("img", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();
    expect(within(vaultPanel).getByText("1-2 out of 2 cards")).toBeTruthy();
    expect(within(vaultPanel).getByText("2 total cards")).toBeTruthy();
    expect(screen.getByRole("button", { name: "First source page" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Next source page" })).toHaveProperty("disabled", true);

    await user.selectOptions(orderSelect, "mana_desc");
    const vaultImages = within(vaultPanel).getAllByRole("img");
    expect(vaultImages[0].getAttribute("alt")).toBe("Serra Angel");
    expect(vaultImages[1].getAttribute("alt")).toBe("Lightning Bolt");
  });

  it("changes source card density without changing page-size semantics", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    await user.click(within(searchPanel).getByRole("button", { name: "Search" }));
    await waitFor(() => {
      expect(within(searchPanel).getAllByRole("img")).toHaveLength(25);
    });

    const pageSizeSelect = within(searchPanel).getByLabelText("Cards per page") as HTMLSelectElement;
    expect(within(searchPanel).getByRole("heading", { name: "Card Search" })).toBeTruthy();
    expect(within(searchPanel).getByRole("toolbar", { name: "Library toolbar" })).toBeTruthy();
    const densityGroup = within(searchPanel).getByRole("group", { name: "Library density" });
    const smallButton = within(densityGroup).getByRole("button", { name: "Small density" });
    const largeButton = within(densityGroup).getByRole("button", { name: "Large density" });
    const cardScrollArea = searchPanel.querySelector(".psl-vault-card-scroll-area-search");

    expect(largeButton.getAttribute("aria-pressed")).toBe("true");
    expect(cardScrollArea?.className).toContain("psl-vault-card-density-large");
    expect(pageSizeSelect.value).toBe("25");

    await user.click(smallButton);

    expect(smallButton.getAttribute("aria-pressed")).toBe("true");
    expect(largeButton.getAttribute("aria-pressed")).toBe("false");
    expect(cardScrollArea?.className).toContain("psl-vault-card-density-small");
    expect(pageSizeSelect.value).toBe("25");
  });

  it("uses the left source reset control without touching deck filters", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const resetButton = screen.getByRole("button", { name: "Reset" }) as HTMLButtonElement;
    expect(resetButton.disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "Set" }));
    expect(screen.getByLabelText("Search sets")).toBeTruthy();
    await user.type(screen.getByLabelText("Search sets"), "Magic");
    expect(resetButton.disabled).toBe(false);
    await user.click(resetButton);
    expect(screen.queryByLabelText("Search sets")).toBeNull();

    await user.type(screen.getByLabelText("Card search"), "Counterspell");
    await user.click(screen.getByRole("button", { name: "Mana" }));
    await user.click(screen.getByRole("checkbox", { name: "U" }));
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await within(searchPanel).findByRole("img", { name: "Counterspell" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    expect(resetButton.disabled).toBe(false);

    await createDeckFromHome(user, "Reset Deck");
    await user.type(screen.getByLabelText("Deck search"), "Serra");
    await user.click(resetButton);

    expect((screen.getByLabelText("Card search") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Mana" }).textContent).toContain("Any");
    expect(within(searchPanel).getByText("Search to show cards.")).toBeTruthy();
    expect(within(searchPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    expect(within(searchPanel).queryByRole("img", { name: "Serra Angel" })).toBeNull();
    expect(within(searchPanel).queryByRole("img", { name: "Counterspell" })).toBeNull();
    expect((screen.getByLabelText("Deck search") as HTMLInputElement).value).toBe("Serra");
  });

  it("shows source display, pagination, and order controls from backend results", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const pageSizeSelect = screen.getByLabelText("Cards per page") as HTMLSelectElement;
    const pageSelect = screen.getByLabelText("Vault source page") as HTMLSelectElement;
    const orderSelect = screen.getByLabelText("Order source cards") as HTMLSelectElement;

    expect(pageSizeSelect.value).toBe("25");
    expect(pageSelect.value).toBe("1");
    expect(screen.getByText("0 out of 0 cards")).toBeTruthy();
    expect(within(searchPanel).queryAllByRole("article")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Search" }));

    await waitFor(() => {
      expect(screen.getByText("1-25 out of 305 cards")).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "First source page" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Next source page" })).toHaveProperty("disabled", false);
    expect(orderSelect.value).toBe("collector_number_asc");
    expect(within(searchPanel).getAllByRole("img")).toHaveLength(25);

    await user.selectOptions(pageSizeSelect, "200");

    await waitFor(() => {
      expect(screen.getByText("1-200 out of 305 cards")).toBeTruthy();
    });
    expect(within(searchPanel).getAllByRole("img")).toHaveLength(200);

    await user.click(screen.getByRole("button", { name: "Next source page" }));

    await waitFor(() => {
      expect(screen.getByText("201-305 out of 305 cards")).toBeTruthy();
    });
    expect(within(searchPanel).getAllByRole("img")).toHaveLength(105);

    await user.selectOptions(orderSelect, "mana_desc");

    await waitFor(() => {
      expect(screen.getByText("1-200 out of 305 cards")).toBeTruthy();
    });
    expect(within(searchPanel).getAllByRole("img")[0].getAttribute("alt")).toBe("Serra Angel");
  });

  it("lets players flip transform cards and open styled card details from Vault Search", async () => {
    globalThis.fetch = vaultTransformRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await user.click(screen.getByRole("button", { name: "Search" }));
    const cardName = "Aang, at the Crossroads // Aang, Destined Savior";
    const frontImage = await within(searchPanel).findByRole("img", { name: cardName });
    expect(frontImage.getAttribute("src")).toBe("https://cards.scryfall.io/normal/front/aang.jpg");

    const cardButton = within(searchPanel).getByRole("button", {
      name: `View details for ${cardName}`
    });
    expect(cardButton.className).toContain("psl-vault-search-card-button");

    const tileFlipButton = within(searchPanel).getByRole("button", {
      name: `Show back of ${cardName}`
    });
    expect(tileFlipButton.className).toContain("psl-profile-edit-button");
    expect(tileFlipButton.className).toContain("psl-vault-transform-button");
    expect(tileFlipButton.querySelector(".psl-vault-transform-symbol .ms-tap")).toBeTruthy();
    expect(tileFlipButton.closest(".psl-vault-search-card-tile")?.className).toContain(
      "psl-vault-search-card-tile-flippable"
    );
    await user.click(tileFlipButton);

    expect(within(searchPanel).getByRole("img", { name: cardName }).getAttribute("src")).toBe(
      "https://cards.scryfall.io/normal/back/aang.jpg"
    );
    expect(screen.queryByRole("dialog", { name: "Aang, at the Crossroads/Aang, Destined Savior details" })).toBeNull();
    expect(
      within(searchPanel)
        .getByRole("button", { name: `Show front of ${cardName}` })
        .querySelector(".psl-vault-transform-symbol .ms-untap")
    ).toBeTruthy();

    await user.click(cardButton);
    const dialog = screen.getByRole("dialog", {
      name: "Aang, at the Crossroads/Aang, Destined Savior details"
    });
    expect(dialog.className).toContain("psl-vault-card-modal");
    expect(within(dialog).getByText("Avatar: The Last Airbender (TLA) #1")).toBeTruthy();
    expect(within(dialog).getByText("4 / 4").className).toContain("psl-card-modal-power");
    const oracle = dialog.querySelector(".psl-card-modal-oracle") as HTMLElement;
    // Mana symbols draw as Mana font glyphs, so the rules text keeps only the words around them.
    expect(oracle.textContent).toContain("Waterbend : Transform Aang.");
    expect(oracle.textContent).not.toContain("{8}");
    expect(within(oracle).getByRole("img", { name: "8 mana" }).className).toBe("ms ms-cost ms-8");
    expect(
      [...dialog.querySelectorAll(".psl-card-modal-mana-cost .ms-cost")].map((symbol) => symbol.className)
    ).toEqual(["ms ms-cost ms-2", "ms ms-cost ms-g", "ms ms-cost ms-w", "ms ms-cost ms-u"]);
    expect(within(dialog).getByText("Mythic").className).toContain("psl-rarity-tag-mythic");
    expect(within(dialog).getByText("Transform")).toBeTruthy();

    const modalImage = within(dialog).getByRole("img", { name: cardName });
    expect(modalImage.getAttribute("src")).toBe("https://cards.scryfall.io/normal/front/aang.jpg");
    const modalFlipButton = within(dialog).getByRole("button", { name: `Show back of ${cardName}` });
    expect(modalFlipButton.querySelector(".psl-vault-transform-symbol .ms-tap")).toBeTruthy();
    await user.click(modalFlipButton);
    expect(modalImage.getAttribute("src")).toBe("https://cards.scryfall.io/normal/back/aang.jpg");
    expect(within(dialog).getByText("5 / 5").className).toContain("psl-card-modal-power");
    expect(within(dialog).queryByText("4 / 4")).toBeNull();
    expect(dialog.querySelector(".psl-card-modal-mana-cost")).toBeNull();
    expect(
      within(dialog)
        .getByRole("button", { name: `Show front of ${cardName}` })
        .querySelector(".psl-vault-transform-symbol .ms-untap")
    ).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Close card details" }));
    expect(screen.queryByRole("dialog", { name: "Aang, at the Crossroads/Aang, Destined Savior details" })).toBeNull();
  });

  it("filters search cards by set, mana, rarity, and total mana", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    expect(within(searchPanel).getByText("Search to show cards.")).toBeTruthy();
    expect(within(searchPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    expect(within(searchPanel).queryByRole("img", { name: "Serra Angel" })).toBeNull();
    expect(within(searchPanel).queryByRole("img", { name: "Counterspell" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Set" }));
    await user.type(screen.getByLabelText("Search sets"), "Magic");
    await user.click(await screen.findByRole("checkbox", { name: "Magic 2010 (M10)" }));
    expect(within(searchPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await within(searchPanel).findByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("img", { name: "Serra Angel" })).toBeNull();
    expect(within(searchPanel).queryByRole("img", { name: "Counterspell" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Reset" }));

    await user.click(screen.getByRole("button", { name: "Mana" }));
    await user.click(screen.getByRole("checkbox", { name: "U" }));
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(within(searchPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    expect(within(searchPanel).queryByRole("img", { name: "Serra Angel" })).toBeNull();
    expect(await within(searchPanel).findByRole("img", { name: "Counterspell" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reset" }));

    await user.click(screen.getByRole("button", { name: "Rarity" }));
    await user.click(screen.getByRole("checkbox", { name: "Uncommon" }));
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(within(searchPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    expect(await within(searchPanel).findByRole("img", { name: "Serra Angel" })).toBeTruthy();
    expect(within(searchPanel).getByRole("img", { name: "Counterspell" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reset" }));

    await user.click(screen.getByRole("button", { name: "Total mana" }));
    await user.click(screen.getByRole("checkbox", { name: "5" }));
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(within(searchPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    expect(await within(searchPanel).findByRole("img", { name: "Serra Angel" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("img", { name: "Counterspell" })).toBeNull();
  });

  it("loads Avatar and Edge set codes into the Search set filter", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    await openSourceFromHome(user, "Card Search");
    await user.click(screen.getByRole("button", { name: "Set" }));
    const setSearch = screen.getByLabelText("Search sets");

    await user.type(setSearch, "tla");
    expect(await screen.findByRole("checkbox", { name: "Avatar: The Last Airbender (TLA)" })).toBeTruthy();

    await user.clear(setSearch);
    await user.type(setSearch, "tle");
    expect(await screen.findByRole("checkbox", { name: "Avatar: The Last Airbender Eternal (TLE)" })).toBeTruthy();

    await user.clear(setSearch);
    await user.type(setSearch, "eo");
    expect(await screen.findByRole("checkbox", { name: "Edge of Eternities" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Expand Edge of Eternities sets" }));
    expect(screen.getByRole("checkbox", { name: "Edge of Eternities (EOE)" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Edge of Eternities: Stellar Sights (EOS)" })).toBeTruthy();

    await user.click(screen.getByRole("checkbox", { name: "Edge of Eternities (EOE)" }));
    await user.click(screen.getByRole("button", { name: "Search" }));

    const searchPanel = screen.getByRole("region", { name: "Card Search" });
    expect(await within(searchPanel).findByRole("img", { name: "EOE Fixture Card 001" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("img", { name: "Avatar Aang" })).toBeNull();
  });
});
