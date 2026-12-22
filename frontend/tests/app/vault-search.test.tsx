import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { browserCascadedValue } from "../cssCascade";
import {
  vaultRouteFetch,
  vaultTransformRouteFetch,
  renderVaultRoute,
  renderSeasonVaultRoute,
  BASE_LIGHTNING_BOLT_CARD,
  BASE_SEARCH_CARDS,
  PROFILE_VAULT_LIGHTNING_BOLT_CARD,
  PROFILE_VAULT_SERRA_ANGEL_CARD,
  SEARCH_CARDS,
  SERRA_ANGEL_CARD,
  COUNTERSPELL_CARD,
  cardSearchResponse,
  jsonResponse,
  openSourceFromHome,
  paneContent,
  profileVaultCardFixture,
  profileVaultEnvelope,
  searchPaneCards,
  submitPaneSearch,
  addSearchCardToVault,
  createDeckFromHome,
  dimmingSelectorsFor,
  dragSelectedTileToTarget,
  generatedSearchCards,
  requestUrl,
  resultsCount,
  searchSetFixture,
  verifiedUserResponse,
  type SearchCardFixture,
  workspacePane,
} from "./vault-test-support";

function cardSearchRequests(fetchMock: ReturnType<typeof vaultRouteFetch>): URL[] {
  return fetchMock.mock.calls
    .map(([input]) => requestUrl(input))
    .filter((url) => url.pathname.endsWith("/cards/search"));
}

// Holds every Card Search after the first, so a test can answer them in any order.
function holdLaterCardSearches(): Array<() => void> {
  const routeFetch = vaultRouteFetch();
  const releases: Array<() => void> = [];
  let searches = 0;
  globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (requestUrl(input).pathname.endsWith("/cards/search") && ++searches > 1) {
      return new Promise<Response>((resolve) => {
        releases.push(() => resolve(routeFetch(input, init)));
      });
    }
    return routeFetch(input, init);
  }) as unknown as typeof fetch;
  return releases;
}

async function answerCardSearch(release: (() => void) | undefined) {
  await act(async () => {
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// Searches, then asks for page 2 and page 3 before either answers.
async function requestSearchPagesTwoAndThree(user: ReturnType<typeof userEvent.setup>) {
  renderVaultRoute();
  await screen.findByRole("group", { name: "Workspace panes" });
  await openSourceFromHome(user, "Card Search");
  await user.click(screen.getByRole("button", { name: "Search" }));
  await waitFor(() => {
    expect(screen.getByText(resultsCount("1–100 of 305"))).toBeTruthy();
  });
  const pageSelect = screen.getByLabelText("Vault source page");
  await user.selectOptions(pageSelect, "2");
  await user.selectOptions(pageSelect, "3");
}

describe("Vault search and filters", () => {
  it("sends no card search while editing the query or filters until Search is pressed", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");

    await user.type(screen.getByLabelText("Card search", { selector: "input" }), "Serra");
    await user.click(screen.getByRole("button", { name: "Colors" }));
    await user.click(screen.getByRole("checkbox", { name: "W" }));
    await user.click(screen.getByRole("button", { name: "Rarity" }));
    await user.click(screen.getByRole("checkbox", { name: "Uncommon" }));
    await user.click(screen.getByRole("button", { name: "Mana value" }));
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

    await user.type(screen.getByLabelText("Card search", { selector: "input" }), "no such card anywhere");
    await user.click(screen.getByRole("button", { name: "Search" }));

    expect(await within(searchPanel).findByText("No cards match this search.")).toBeTruthy();
    expect(within(searchPanel).queryByText("Search to show cards.")).toBeNull();
    expect(screen.getByText(resultsCount("0 of 0"))).toBeTruthy();
  });

  it("pages, orders, and resizes with the submitted filters, not unsubmitted edits", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await openSourceFromHome(user, "Card Search");

    // "Edge" matches the two Edge of Eternities fixture sets: 150 cards, all rare.
    const searchInput = screen.getByLabelText("Card search", { selector: "input" });
    await user.type(searchInput, "Edge");
    await user.click(screen.getByRole("button", { name: "Rarity" }));
    await user.click(screen.getByRole("checkbox", { name: "Rare" }));
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => {
      expect(screen.getByText(resultsCount("1–100 of 150"))).toBeTruthy();
    });

    // Unsubmitted edits to both the text query and a checkbox filter.
    await user.clear(searchInput);
    await user.type(searchInput, "Serra");
    await user.click(screen.getByRole("button", { name: "Rarity" }));
    await user.click(screen.getByRole("checkbox", { name: "Uncommon" }));
    expect(cardSearchRequests(fetchMock)).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Next source page" }));
    await waitFor(() => {
      expect(screen.getByText(resultsCount("101–150 of 150"))).toBeTruthy();
    });
    await user.selectOptions(screen.getByLabelText("Order source cards"), "name_desc");
    await waitFor(() => {
      expect(cardSearchRequests(fetchMock)).toHaveLength(3);
    });
    await user.selectOptions(screen.getByLabelText("Cards per page"), "50");
    await waitFor(() => {
      expect(screen.getByText(resultsCount("1–50 of 150"))).toBeTruthy();
    });

    const requests = cardSearchRequests(fetchMock);
    expect(requests).toHaveLength(4);
    expect(requests.map((url) => url.searchParams.get("q"))).toEqual(["Edge", "Edge", "Edge", "Edge"]);
    expect(requests.map((url) => url.searchParams.get("rarity"))).toEqual(["rare", "rare", "rare", "rare"]);
    expect(requests[1]?.searchParams.get("offset")).toBe("100");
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
    // The tabs replace the pane's home button (#674): the right pane switches to Decks.
    await user.click(within(workspacePane("right")).getByRole("tab", { name: "Decks" }));

    sourcePanel = screen.getByRole("region", { name: "Card search" });
    expect(within(sourcePanel).queryByRole("img", { name: COUNTERSPELL_CARD.name })).toBeNull();
    await user.clear(within(paneContent(sourcePanel)).getByLabelText("Card search", { selector: "input" }));
    await user.type(within(paneContent(sourcePanel)).getByLabelText("Card search", { selector: "input" }), "Counterspell");
    await user.click(within(paneContent(sourcePanel)).getByRole("button", { name: "Colors" }));
    await user.click(within(paneContent(sourcePanel)).getByRole("checkbox", { name: "U" }));
    expect(within(sourcePanel).queryByRole("img", { name: COUNTERSPELL_CARD.name })).toBeNull();
    await submitPaneSearch(user, sourcePanel);
    expect(await within(sourcePanel).findByRole("img", { name: COUNTERSPELL_CARD.name })).toBeTruthy();
    expect(within(sourcePanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();

    sourcePanel = await openSourceFromHome(user, "Vault");
    expect((within(paneContent(sourcePanel)).getByLabelText("Card search", { selector: "input" }) as HTMLInputElement).value).toBe("");
    expect(colorPips(within(paneContent(sourcePanel)).getByRole("button", { name: "Colors" }))).toEqual([]);
    expect(within(sourcePanel).getByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(within(sourcePanel).getByRole("img", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();

    await user.type(within(paneContent(sourcePanel)).getByLabelText("Card search", { selector: "input" }), "Serra");
    await user.click(within(paneContent(sourcePanel)).getByRole("button", { name: "Colors" }));
    await user.click(within(paneContent(sourcePanel)).getByRole("checkbox", { name: "W" }));
    expect(within(sourcePanel).getByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(within(sourcePanel).getByRole("img", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();

    await submitPaneSearch(user, sourcePanel);
    expect(within(sourcePanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
    expect(within(sourcePanel).getByRole("img", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();

    sourcePanel = await openSourceFromHome(user, "Card Search");
    expect((within(paneContent(sourcePanel)).getByLabelText("Card search", { selector: "input" }) as HTMLInputElement).value).toBe(
      "Counterspell"
    );
    expect(colorPips(within(paneContent(sourcePanel)).getByRole("button", { name: "Colors" }))).toEqual(["ms-u"]);
    expect(within(sourcePanel).getByRole("img", { name: COUNTERSPELL_CARD.name })).toBeTruthy();
    expect(within(sourcePanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();

    sourcePanel = await openSourceFromHome(user, "Vault");
    expect((within(paneContent(sourcePanel)).getByLabelText("Card search", { selector: "input" }) as HTMLInputElement).value).toBe("Serra");
    expect(colorPips(within(paneContent(sourcePanel)).getByRole("button", { name: "Colors" }))).toEqual(["ms-w"]);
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
    // The tabs replace the pane's home button (#674): the left pane switches to Decks.
    await user.click(within(workspacePane("left")).getByRole("tab", { name: "Decks" }));
    const pageSizeSelect = screen.getByLabelText("Cards per page") as HTMLSelectElement;
    const pageSelect = screen.getByLabelText("Vault source page") as HTMLSelectElement;
    const orderSelect = screen.getByLabelText("Order source cards") as HTMLSelectElement;

    expect(pageSizeSelect.value).toBe("100");
    expect(pageSelect.value).toBe("1");
    expect(screen.getByRole("navigation", { name: "Vault source pages" })).toBeTruthy();
    expect(vaultPanel.querySelector(".psl-vault-card-scroll-area-vault")).toBeTruthy();
    expect(vaultPanel.querySelector(".psl-vault-search-card-grid")).toBeTruthy();
    expect(within(vaultPanel).getByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(within(vaultPanel).getByRole("img", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();
    // A Vault counts printings and copies only; the page box shows the page (#788).
    expect(within(vaultPanel).getByText(resultsCount("2 printings · 2 copies"))).toBeTruthy();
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
      expect(within(searchPanel).getAllByRole("img")).toHaveLength(100);
    });

    const pageSizeSelect = within(searchPanel).getByLabelText("Cards per page") as HTMLSelectElement;
    // The tab row names the module, with the view toggles at its right end (#674).
    expect(within(searchPanel).getByRole("tab", { name: "Card search" }).getAttribute("aria-selected")).toBe("true");
    expect(
      within(searchPanel).getByRole("toolbar", { name: "Library toolbar" }).closest(".psl-vault-pane-head")
    ).toBeTruthy();
    const densityGroup = within(searchPanel).getByRole("group", { name: "Library density" });
    const smallButton = within(densityGroup).getByRole("button", { name: "Small density" });
    const largeButton = within(densityGroup).getByRole("button", { name: "Large density" });
    const cardScrollArea = searchPanel.querySelector(".psl-vault-card-scroll-area-search");

    expect(largeButton.getAttribute("aria-pressed")).toBe("true");
    expect(cardScrollArea?.className).toContain("psl-vault-card-density-large");
    expect(pageSizeSelect.value).toBe("100");

    await user.click(smallButton);

    expect(smallButton.getAttribute("aria-pressed")).toBe("true");
    expect(largeButton.getAttribute("aria-pressed")).toBe("false");
    expect(cardScrollArea?.className).toContain("psl-vault-card-density-small");
    expect(pageSizeSelect.value).toBe("100");
  });

  it("uses the left source reset control without touching deck filters", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    // Clear all (today's Reset) shows with the filter chips, only while a filter is on (#674).
    const clearAll = () => within(searchPanel).queryByRole("button", { name: "Clear all" }) as HTMLButtonElement | null;
    expect(clearAll()).toBeNull();

    await user.click(screen.getByRole("button", { name: "Set" }));
    expect(screen.getByLabelText("Search sets")).toBeTruthy();
    await user.type(screen.getByLabelText("Search sets"), "Magic");
    // Typed text is no filter chip, so Clear all waits for one (#788).
    expect(clearAll()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Set" }));

    await user.type(screen.getByLabelText("Card search", { selector: "input" }), "Counterspell");
    await user.click(screen.getByRole("button", { name: "Colors" }));
    await user.click(screen.getByRole("checkbox", { name: "U" }));
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await within(searchPanel).findByRole("img", { name: "Counterspell" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    expect(clearAll()?.disabled).toBe(false);

    await createDeckFromHome(user, "Reset Deck");
    await user.type(screen.getByLabelText("Deck search"), "Serra");
    await user.click(clearAll() as HTMLButtonElement);

    expect((screen.getByLabelText("Card search", { selector: "input" }) as HTMLInputElement).value).toBe("");
    expect(colorPips(screen.getByRole("button", { name: "Colors" }))).toEqual([]);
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

    expect(pageSizeSelect.value).toBe("100");
    expect(pageSelect.value).toBe("1");
    expect(screen.getByText(resultsCount("0 of 0"))).toBeTruthy();
    expect(within(searchPanel).queryAllByRole("article")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Search" }));

    await waitFor(() => {
      expect(screen.getByText(resultsCount("1–100 of 305"))).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "First source page" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Next source page" })).toHaveProperty("disabled", false);
    expect(orderSelect.value).toBe("collector_number_asc");
    expect(within(searchPanel).getAllByRole("img")).toHaveLength(100);

    await user.selectOptions(pageSizeSelect, "200");

    await waitFor(() => {
      expect(screen.getByText(resultsCount("1–200 of 305"))).toBeTruthy();
    });
    expect(within(searchPanel).getAllByRole("img")).toHaveLength(200);

    await user.click(screen.getByRole("button", { name: "Next source page" }));

    await waitFor(() => {
      expect(screen.getByText(resultsCount("201–305 of 305"))).toBeTruthy();
    });
    expect(within(searchPanel).getAllByRole("img")).toHaveLength(105);

    await user.selectOptions(orderSelect, "mana_desc");

    await waitFor(() => {
      expect(screen.getByText(resultsCount("1–200 of 305"))).toBeTruthy();
    });
    expect(within(searchPanel).getAllByRole("img")[0].getAttribute("alt")).toBe("Serra Angel");
  });

  it("keeps searching until the latest Card Search page answers", async () => {
    const heldSearches = holdLaterCardSearches();
    const user = userEvent.setup();
    await requestSearchPagesTwoAndThree(user);
    await waitFor(() => expect(heldSearches).toHaveLength(2));

    // Page 2 answers first; page 3 is still out.
    await answerCardSearch(heldSearches[0]);
    expect(screen.getByRole("button", { name: "Searching" })).toBeTruthy();
    expect(screen.getByText(resultsCount("1–100 of 305"))).toBeTruthy();

    await answerCardSearch(heldSearches[1]);
    expect(await screen.findByText(resultsCount("201–300 of 305"))).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search" })).toBeTruthy();
  });

  it("shows the latest Card Search page when an older page answers last", async () => {
    const heldSearches = holdLaterCardSearches();
    const user = userEvent.setup();
    await requestSearchPagesTwoAndThree(user);
    await waitFor(() => expect(heldSearches).toHaveLength(2));

    await answerCardSearch(heldSearches[1]);
    expect(await screen.findByText(resultsCount("201–300 of 305"))).toBeTruthy();
    await answerCardSearch(heldSearches[0]);

    expect(screen.getByText(resultsCount("201–300 of 305"))).toBeTruthy();
    expect(screen.queryByText(resultsCount("101–200 of 305"))).toBeNull();
  });

  it("keeps Card Search cleared when a search still running at Reset answers", async () => {
    const heldSearches = holdLaterCardSearches();
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    await user.type(screen.getByLabelText("Card search", { selector: "input" }), "Serra");
    // A filter chip brings Clear all (#788).
    await user.click(screen.getByRole("button", { name: "Colors" }));
    await user.click(screen.getByRole("checkbox", { name: "W" }));
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await within(searchPanel).findByRole("img", { name: "Serra Angel" })).toBeTruthy();

    // The next search is still out when the player presses Clear all.
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(heldSearches).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Clear all" }));
    expect(within(searchPanel).getByText("Search to show cards.")).toBeTruthy();

    await answerCardSearch(heldSearches[0]);

    expect(within(searchPanel).getByText("Search to show cards.")).toBeTruthy();
    expect(within(searchPanel).queryByRole("img", { name: "Serra Angel" })).toBeNull();
    expect(screen.getByRole("button", { name: "Search" })).toBeTruthy();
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
    expect(tileFlipButton.querySelector("svg.lucide-refresh-ccw[aria-hidden='true']")).toBeTruthy();
    expect(tileFlipButton.querySelector("svg")?.getAttribute("width")).toBe("13");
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
        .querySelector("svg.lucide-refresh-ccw[aria-hidden='true']")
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
    expect(modalFlipButton.querySelector("svg.lucide-refresh-ccw[aria-hidden='true']")).toBeTruthy();
    expect(modalFlipButton.querySelector("svg")?.getAttribute("width")).toBe("17");
    await user.click(modalFlipButton);
    expect(modalImage.getAttribute("src")).toBe("https://cards.scryfall.io/normal/back/aang.jpg");
    expect(within(dialog).getByText("5 / 5").className).toContain("psl-card-modal-power");
    expect(within(dialog).queryByText("4 / 4")).toBeNull();
    expect(dialog.querySelector(".psl-card-modal-mana-cost")).toBeNull();
    expect(
      within(dialog)
        .getByRole("button", { name: `Show front of ${cardName}` })
        .querySelector("svg.lucide-refresh-ccw[aria-hidden='true']")
    ).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Close card details" }));
    expect(screen.queryByRole("dialog", { name: "Aang, at the Crossroads/Aang, Destined Savior details" })).toBeNull();
  });

  it("draws a tile's flip symbol light on its dark button in both themes, and gold while the back shows (#836)", async () => {
    globalThis.fetch = vaultTransformRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    await user.click(screen.getByRole("button", { name: "Search" }));
    const flipButton = await within(searchPanel).findByRole("button", { name: /^Show back of Aang/ });
    const colorsByTheme = () =>
      ["dark", "light"].map((theme) => {
        document.documentElement.setAttribute("data-psl-theme", theme);
        return browserCascadedValue(flipButton, "color");
      });

    try {
      const front = colorsByTheme();
      await user.click(flipButton);
      expect(flipButton.getAttribute("aria-pressed")).toBe("true");
      expect({ front, back: colorsByTheme() }).toEqual({
        front: ["#f4e6c8", "#f4e6c8"],
        back: ["#ffdf96", "#ffdf96"]
      });
    } finally {
      document.documentElement.removeAttribute("data-psl-theme");
    }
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
    await user.click(screen.getByRole("button", { name: "Clear all" }));

    await user.click(screen.getByRole("button", { name: "Colors" }));
    await user.click(screen.getByRole("checkbox", { name: "U" }));
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(within(searchPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    expect(within(searchPanel).queryByRole("img", { name: "Serra Angel" })).toBeNull();
    expect(await within(searchPanel).findByRole("img", { name: "Counterspell" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear all" }));

    await user.click(screen.getByRole("button", { name: "Rarity" }));
    await user.click(screen.getByRole("checkbox", { name: "Uncommon" }));
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(within(searchPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    expect(await within(searchPanel).findByRole("img", { name: "Serra Angel" })).toBeTruthy();
    expect(within(searchPanel).getByRole("img", { name: "Counterspell" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear all" }));

    await user.click(screen.getByRole("button", { name: "Mana value" }));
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

    const searchPanel = screen.getByRole("region", { name: "Card search" });
    expect(await within(searchPanel).findByRole("img", { name: "EOE Fixture Card 001" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("img", { name: "Avatar Aang" })).toBeNull();
  });

  it("groups the Search set filter under Scryfall parent sets and selects a whole group", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await screen.findByRole("group", { name: "Workspace panes" });

    await openSourceFromHome(user, "Card Search");
    await user.click(screen.getByRole("button", { name: "Set" }));
    await user.type(screen.getByLabelText("Search sets"), "avatar");
    await user.click(await screen.findByRole("button", { name: "Expand Avatar: The Last Airbender sets" }));
    await user.click(screen.getByRole("checkbox", { name: "Avatar: The Last Airbender" }));

    const parentSet = screen.getByRole("checkbox", { name: "Avatar: The Last Airbender (TLA)" }) as HTMLInputElement;
    const childSet = screen.getByRole("checkbox", { name: "Avatar: The Last Airbender Eternal (TLE)" }) as HTMLInputElement;
    expect(parentSet.checked).toBe(true);
    expect(childSet.checked).toBe(true);
  });

  it("expands one of two same-named Scryfall groups in the Search set filter", async () => {
    const routeFetch = vaultRouteFetch();
    const sets = [
      searchSetFixture("ma1", "Masters One", "mas", "Masters"),
      searchSetFixture("ma2", "Masters Two", "mas", "Masters"),
      searchSetFixture("mb1", "Masters Three", "mbs", "Masters"),
      searchSetFixture("mb2", "Masters Four", "mbs", "Masters")
    ];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/cards/sets/search")
        ? jsonResponse({ items: sets, pagination: { limit: 100, offset: 0, has_more: false } })
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    const consoleError = vi.spyOn(console, "error");
    const user = userEvent.setup();

    try {
      renderVaultRoute();
      await screen.findByRole("group", { name: "Workspace panes" });
      await openSourceFromHome(user, "Card Search");
      await user.click(screen.getByRole("button", { name: "Set" }));
      const expandButtons = await screen.findAllByRole("button", { name: "Expand Masters sets" });
      expect(expandButtons).toHaveLength(2);

      await user.click(expandButtons[0]);

      expect(screen.getAllByRole("button", { name: "Collapse Masters sets" })).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: "Expand Masters sets" })).toHaveLength(1);
      expect(screen.getByRole("checkbox", { name: "Masters One (MA1)" })).toBeTruthy();
      expect(screen.queryByRole("checkbox", { name: "Masters Three (MB1)" })).toBeNull();
      expect(consoleError.mock.calls.some(([message]) => String(message).includes("same key"))).toBe(false);
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("Enter in the card search box", () => {
  it("runs the Card Search catalogue search like clicking Search", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");

    await user.type(screen.getByLabelText("Card search", { selector: "input" }), "Serra{Enter}");

    expect(await within(searchPanel).findByRole("img", { name: "Serra Angel" })).toBeTruthy();
    const requests = cardSearchRequests(fetchMock);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.searchParams.get("q")).toBe("Serra");
  });

  it("applies the typed query to the Vault list", async () => {
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault") && !init?.method
        ? jsonResponse(
            profileVaultEnvelope({
              items: [
                { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 1, seasonFloorQuantity: 0 },
                { card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 1, seasonFloorQuantity: 0 }
              ]
            })
          )
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    expect(await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();

    await user.type(within(paneContent(vaultPanel)).getByLabelText("Card search", { selector: "input" }), "Serra{Enter}");

    expect(within(vaultPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    expect(within(vaultPanel).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
  });

  it("does nothing while a catalogue search is running and Search is disabled", async () => {
    let releaseSearch = () => {};
    const searchGate = new Promise<void>((resolve) => {
      releaseSearch = resolve;
    });
    const routeFetch = vaultRouteFetch();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (requestUrl(input).pathname.endsWith("/cards/search")) {
        await searchGate;
      }
      return routeFetch(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const searchInput = screen.getByLabelText("Card search", { selector: "input" });
    await user.type(searchInput, "Serra");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(screen.getByRole("button", { name: "Searching" })).toHaveProperty("disabled", true);

    await user.type(searchInput, "{Enter}");

    expect(cardSearchRequests(fetchMock)).toHaveLength(1);
    releaseSearch();
    expect(await within(searchPanel).findByRole("img", { name: "Serra Angel" })).toBeTruthy();
    expect(cardSearchRequests(fetchMock)).toHaveLength(1);
  });

  it("leaves the Deck pane's search, which has no Search button, to its live filter", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Enter Deck");
    expect(within(paneContent(deckPanel)).queryByRole("button", { name: "Search" })).toBeNull();

    await user.type(screen.getByLabelText("Deck search"), "Serra{Enter}");

    expect((screen.getByLabelText("Deck search") as HTMLInputElement).value).toBe("Serra");
    expect(cardSearchRequests(fetchMock)).toHaveLength(0);
    expect(within(searchPanel).getByText("Search to show cards.")).toBeTruthy();
  });

  it("ignores Enter while an IME composition is in progress", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    const searchInput = screen.getByLabelText("Card search", { selector: "input" });
    await user.type(searchInput, "Serra");

    // The IME needs this Enter to commit the composed text, so it keeps its default action.
    expect(fireEvent.keyDown(searchInput, { key: "Enter", isComposing: true })).toBe(true);

    expect(cardSearchRequests(fetchMock)).toHaveLength(0);
    expect(within(searchPanel).getByText("Search to show cards.")).toBeTruthy();
  });
});

const RELEASE_DATES: Record<string, string> = { dmu: "2022-09-09", eoe: "2025-08-01", m10: "2009-07-17" };

// 26 one-copy EOE cards plus Lightning Bolt (4 copies) and Serra Angel (2), so a page of 25 splits them.
function sortableVaultEnvelope() {
  const eoeCards = SEARCH_CARDS.filter((card) => card.set.code === "eoe").slice(0, 26);
  const envelope = profileVaultEnvelope({
    items: [
      ...eoeCards.map((card) => ({ card: profileVaultCardFixture(card), personalQuantity: 1, seasonFloorQuantity: 0 })),
      { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 3, seasonFloorQuantity: 1 },
      { card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 2, seasonFloorQuantity: 0 }
    ]
  }) as { vault: { items: Array<{ card: { set: { code: string; released_at: string | null } } }> } };
  for (const item of envelope.vault.items) {
    item.card.set.released_at = RELEASE_DATES[item.card.set.code] ?? null;
  }
  return envelope;
}

function eoeNames(numbers: number[]): string[] {
  return numbers.map((number) => `EOE Fixture Card ${String(number).padStart(3, "0")}`);
}

function articleNames(panel: HTMLElement): string[] {
  return within(panel)
    .getAllByRole("article")
    .map((article) => article.getAttribute("aria-label") ?? "");
}

// The Colors field shows the picked colors as pips (#788).
function colorPips(trigger: HTMLElement): string[] {
  return [...trigger.querySelectorAll(".psl-filter-field-pip > i")].map((icon) => icon.classList[1] ?? "");
}

// The results bar's count: a Vault's printings and copies, a Season Pool's range (#788).
function sourceTotal(panel: HTMLElement): string | null | undefined {
  return paneContent(panel).querySelector(".psl-vault-results-count")?.textContent;
}

describe("Vault ordering, totals, and unowned cards", () => {
  it("orders the Vault by set, release date, and owned quantity across pages and totals the filtered list", async () => {
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault") && !init?.method
        ? jsonResponse(sortableVaultEnvelope())
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    await within(vaultPanel).findByRole("article", { name: "EOE Fixture Card 001" });
    const orderSelect = within(vaultPanel).getByLabelText("Order source cards") as HTMLSelectElement;
    expect(within(orderSelect).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Name A-Z",
      "Name Z-A",
      "Card # low",
      "Card # high",
      "Mana low",
      "Mana high",
      "Rarity low",
      "Rarity high",
      "Set A-Z",
      "Set Z-A",
      "Release oldest",
      "Release newest",
      "Owned fewest",
      "Owned most"
    ]);
    expect(within(vaultPanel).getAllByRole("article")).toHaveLength(28);
    expect(sourceTotal(vaultPanel)).toBe("28 printings · 32 copies");
    await user.selectOptions(within(vaultPanel).getByLabelText("Cards per page"), "25");
    expect(within(vaultPanel).getAllByRole("article")).toHaveLength(25);

    const expectedPages: Array<[string, string[], string[]]> = [
      // Set name, then card number.
      ["set_asc", ["Serra Angel", ...eoeNames([1, 2])], [...eoeNames([25, 26]), "Lightning Bolt"]],
      ["set_desc", ["Lightning Bolt", ...eoeNames([26, 25])], [...eoeNames([2, 1]), "Serra Angel"]],
      ["released_asc", ["Lightning Bolt", "Serra Angel", ...eoeNames([1])], eoeNames([24, 25, 26])],
      ["released_desc", eoeNames([26, 25, 24]), [...eoeNames([1]), "Serra Angel", "Lightning Bolt"]],
      // Equal quantities fall back to the name.
      ["quantity_asc", eoeNames([1, 2, 3]), [...eoeNames([26]), "Serra Angel", "Lightning Bolt"]],
      ["quantity_desc", ["Lightning Bolt", "Serra Angel", ...eoeNames([26])], eoeNames([3, 2, 1])]
    ];
    for (const [order, firstPageStart, secondPage] of expectedPages) {
      await user.selectOptions(orderSelect, order);
      expect(articleNames(vaultPanel).slice(0, firstPageStart.length)).toEqual(firstPageStart);
      await user.click(within(vaultPanel).getByRole("button", { name: "Next source page" }));
      expect(articleNames(vaultPanel)).toEqual(secondPage);
    }

    // Card Search keeps the orders the card search API takes.
    const searchPanel = await openSourceFromHome(user, "Card Search", "right");
    expect(
      within(within(searchPanel).getByLabelText("Order source cards")).queryByRole("option", { name: "Set A-Z" })
    ).toBeNull();

    await searchPaneCards(user, vaultPanel, "Lightning");
    expect(sourceTotal(vaultPanel)).toBe("1 printing · 4 copies");
  }, 20000);

  it("drags a card selected on another page before the unowned toggle into the deck with the rest", async () => {
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault") && !init?.method
        ? jsonResponse(sortableVaultEnvelope())
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    const deckPanel = await createDeckFromHome(user, "Selection Deck");
    await within(vaultPanel).findByRole("article", { name: "EOE Fixture Card 001" });
    await user.selectOptions(within(vaultPanel).getByLabelText("Cards per page"), "25");
    expect(within(vaultPanel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    await user.click(within(vaultPanel).getByRole("button", { name: "Next source page" }));
    await user.click(within(vaultPanel).getByRole("checkbox", { name: "Select Serra Angel" }));

    // The toggle returns to page 1 and keeps Serra Angel selected on page 2.
    await user.click(within(vaultPanel).getByRole("checkbox", { name: "Show unowned cards" }));
    await user.click(within(vaultPanel).getByRole("checkbox", { name: "Select EOE Fixture Card 001" }));
    dragSelectedTileToTarget(within(vaultPanel).getByRole("article", { name: "EOE Fixture Card 001" }), deckPanel);

    await within(deckPanel).findByRole("article", { name: "EOE Fixture Card 001" });
    expect(within(deckPanel).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
  }, 20000);

  it("drags a selected card that the late unowned catalogue pushed off the page into the deck with the rest", async () => {
    const eoeCards = SEARCH_CARDS.filter((card) => card.set.code === "eoe");
    // EOE 001 and EOE 030: together on page 1, until the catalogue's unowned 002-029 land between them.
    const vaultEnvelope = profileVaultEnvelope({
      items: [eoeCards[0], eoeCards[29]].map((card) => ({
        card: profileVaultCardFixture(card as SearchCardFixture),
        personalQuantity: 1,
        seasonFloorQuantity: 0
      }))
    });
    let releaseCatalogue = () => {};
    const catalogueGate = new Promise<void>((resolve) => {
      releaseCatalogue = resolve;
    });
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && !init?.method) {
        return jsonResponse(vaultEnvelope);
      }
      if (url.pathname.endsWith("/cards/search")) {
        await catalogueGate;
      }
      return routeFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    const deckPanel = await createDeckFromHome(user, "Catalogue Deck");
    await within(vaultPanel).findByRole("article", { name: "EOE Fixture Card 030" });
    await user.selectOptions(within(vaultPanel).getByLabelText("Cards per page"), "25");
    await user.click(within(paneContent(vaultPanel)).getByRole("button", { name: "Set" }));
    await user.click(screen.getByRole("checkbox", { name: "Edge of Eternities (EOE)" }));
    await submitPaneSearch(user, vaultPanel);
    await user.click(within(vaultPanel).getByRole("checkbox", { name: "Show unowned cards" }));
    expect(within(vaultPanel).getByText("Loading unowned cards.")).toBeTruthy();
    await user.click(within(vaultPanel).getByRole("checkbox", { name: "Select EOE Fixture Card 001" }));
    await user.click(within(vaultPanel).getByRole("checkbox", { name: "Select EOE Fixture Card 030" }));

    releaseCatalogue();
    await waitFor(() => {
      expect(sourceTotal(vaultPanel)).toBe("2 / 75 owned · 2 printings · 2 copies");
    });
    expect(within(vaultPanel).queryByRole("article", { name: "EOE Fixture Card 030" })).toBeNull();
    dragSelectedTileToTarget(within(vaultPanel).getByRole("article", { name: "EOE Fixture Card 001" }), deckPanel);

    await within(deckPanel).findByRole("article", { name: "EOE Fixture Card 001" });
    expect(within(deckPanel).getByRole("article", { name: "EOE Fixture Card 030" })).toBeTruthy();
  }, 20000);

  it("shows the season's unowned printings in a read-only Season Pool and counts each pool printing once", async () => {
    const fetchMock = unownedSeasonFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const setCardRequests = () =>
      fetchMock.mock.calls
        .map(([input]) => requestUrl(input))
        .filter((url) => url.pathname.endsWith("/cards/search"));

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    expect(await within(poolPanel).findAllByRole("article", { name: "Lightning Bolt" })).toHaveLength(2);
    // A Season Pool's bar shows its range alone, the mockup's "1–100 of 286" (#788): a row per printing and finish.
    expect(sourceTotal(poolPanel)).toBe("1–2 of 2");

    await user.click(within(poolPanel).getByRole("checkbox", { name: "Show unowned cards" }));
    // The season's set plus its additional sets: 2 + 75 + 75 + 75 printings, paged 200 at a time.
    await waitFor(() => {
      expect(sourceTotal(poolPanel)).toBe("1–100 of 228");
    });
    expect(
      setCardRequests().map((url) => [url.searchParams.get("sets"), url.searchParams.get("offset")])
    ).toEqual([
      ["eoe,m10,tla,tle", "0"],
      ["eoe,m10,tla,tle", "200"]
    ]);
    expect(within(poolPanel).getByText(resultsCount("1–100 of 228"))).toBeTruthy();

    await searchPaneCards(user, poolPanel, "Ornithopter");
    expect(sourceTotal(poolPanel)).toBe("1 of 1");
    const unownedTile = within(poolPanel).getByRole("article", { name: "Ornithopter" });
    expect(unownedTile.className).toContain("psl-vault-card-unowned");
    // Only the art dims, so the tile's text and buttons keep the theme's contrast.
    expect(dimmingSelectorsFor(".psl-vault-card-unowned")).toEqual([
      ".psl-vault-card-unowned img.psl-vault-search-card-image"
    ]);
    expect(unownedTile.querySelector("img.psl-vault-search-card-image")).toBeTruthy();
    expect(unownedTile.getAttribute("draggable")).toBeNull();
    expect(within(unownedTile).getByRole("checkbox", { name: "Select Ornithopter" })).toHaveProperty("disabled", true);
    expect(within(unownedTile).getByLabelText("Ornithopter not owned").textContent).toBe("×0");
    // Rarity, then set and number, under an unowned card too, as under an owned one (#788 item 17); no stepper.
    const unownedMeta = unownedTile.querySelector(".psl-vault-card-meta") as HTMLElement | null;
    expect([...(unownedMeta?.children ?? [])].map((part) => part.textContent)).toEqual(["Uncommon", "M10 221"]);
    expect(unownedTile.querySelector(".psl-vault-card-stepper")).toBeNull();
    expect(within(unownedTile).getByRole("button", { name: "View details for Ornithopter" })).toBeTruthy();
    await user.hover(unownedTile);
    expect(within(unownedTile).queryByRole("button", { name: "Delete Ornithopter" })).toBeNull();
    expect(within(poolPanel).queryByRole("button", { name: "Save Vault" })).toBeNull();

    await user.click(within(poolPanel).getByRole("checkbox", { name: "Show unowned cards" }));
    expect(within(poolPanel).queryByRole("article", { name: "Ornithopter" })).toBeNull();
    expect(within(poolPanel).getByText("No Season Pool cards match this search.")).toBeTruthy();
  }, 20000);

  it("offers the season's sets in the Season Pool set filter while unowned cards show", async () => {
    globalThis.fetch = unownedSeasonFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    await within(poolPanel).findAllByRole("article", { name: "Lightning Bolt" });
    const setFilterButton = within(paneContent(poolPanel)).getByRole("button", { name: "Set" });
    // The menu closes 120 ms after the pointer leaves it, and a trigger click cancels that pending close,
    // so the test always opens and closes it with the trigger instead of checking whether it is still open.

    // Off: only the owned set.
    await user.click(setFilterButton);
    expect(screen.getByRole("checkbox", { name: "Magic 2010 (M10)" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Edge of Eternities (EOE)" })).toBeNull();
    await user.click(setFilterButton);
    expect(setFilterButton.getAttribute("aria-expanded")).toBe("false");

    await user.click(within(poolPanel).getByRole("checkbox", { name: "Show unowned cards" }));
    await waitFor(() => {
      expect(sourceTotal(poolPanel)).toBe("1–100 of 228");
    });

    // On: every season set, including EOE, where nothing is owned.
    await user.click(setFilterButton);
    expect(screen.getByRole("checkbox", { name: "Magic 2010 (M10)" })).toBeTruthy();
    const eoeOption = screen.getByRole("checkbox", { name: "Edge of Eternities (EOE)" });
    await user.click(eoeOption);
    expect(eoeOption).toHaveProperty("checked", true);
    // The filter applies in the same update as Search; the season's unowned cards are already loaded.
    await submitPaneSearch(user, poolPanel);

    expect(sourceTotal(poolPanel)).toBe("1–75 of 75");
    expect(within(poolPanel).getByText(resultsCount("1–75 of 75"))).toBeTruthy();
    const firstTile = within(poolPanel).getByRole("article", { name: "EOE Fixture Card 001" });
    expect(firstTile.className).toContain("psl-vault-card-unowned");
    expect(within(poolPanel).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
  }, 20000);
});

// Seven generated sets of 75: 525 printings, so a 500-card page leaves 25 for page 2.
function bigVaultEnvelope() {
  const cards = ["s01", "s02", "s03", "s04", "s05", "s06", "s07"].flatMap((code) =>
    generatedSearchCards(code, `Fixture Set ${code}`, `Fixture ${code} Card`)
  );
  return profileVaultEnvelope({
    items: cards.map((card) => ({ card: profileVaultCardFixture(card), personalQuantity: 1, seasonFloorQuantity: 0 }))
  });
}

function pageSizeValue(panel: HTMLElement, label: string): string {
  return (within(panel).getByLabelText(label) as HTMLSelectElement).value;
}

describe("Cards per page", () => {
  it("starts Card Search, the Vault and the deck view at 100 cards per page", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const searchPanel = await openSourceFromHome(user, "Card Search");
    expect(pageSizeValue(searchPanel, "Cards per page")).toBe("100");
    await user.click(within(searchPanel).getByRole("button", { name: "Search" }));
    expect(await within(searchPanel).findByText(resultsCount("1–100 of 305"))).toBeTruthy();
    expect(within(searchPanel).getAllByRole("img")).toHaveLength(100);
    expect(cardSearchRequests(fetchMock)[0]?.searchParams.get("limit")).toBe("100");

    const deckPanel = await createDeckFromHome(user, "Page Size Deck");
    expect(pageSizeValue(deckPanel, "Deck cards per page")).toBe("100");

    const vaultPanel = await openSourceFromHome(user, "Vault");
    expect(pageSizeValue(vaultPanel, "Cards per page")).toBe("100");
  }, 20000);

  it("starts the Season Pool at 100 cards per page", async () => {
    globalThis.fetch = unownedSeasonFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    const poolPanel = screen.getByRole("region", { name: "Season pool" });
    await within(poolPanel).findAllByRole("article", { name: "Lightning Bolt" });

    expect(pageSizeValue(poolPanel, "Cards per page")).toBe("100");
  });

  it("offers 25 to 500 cards per page and shows up to 500 Vault cards a page", async () => {
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input).pathname.endsWith("/profile/me/vault") && !init?.method
        ? jsonResponse(bigVaultEnvelope())
        : routeFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    await within(vaultPanel).findByRole("article", { name: "Fixture s01 Card 001" });
    const pageSizeSelect = within(vaultPanel).getByLabelText("Cards per page") as HTMLSelectElement;
    expect(Array.from(pageSizeSelect.options, (option) => option.value)).toEqual(["25", "50", "100", "200", "500"]);

    // A Vault's bar counts printings and copies; the page box and the tiles show the page (#788).
    const pageSelect = within(vaultPanel).getByLabelText("Vault source page") as HTMLSelectElement;
    await user.selectOptions(pageSizeSelect, "500");
    await waitFor(() => expect(within(vaultPanel).getAllByRole("article")).toHaveLength(500));
    expect(pageSelect.value).toBe("1");

    await user.click(within(vaultPanel).getByRole("button", { name: "Next source page" }));
    await waitFor(() => expect(within(vaultPanel).getAllByRole("article")).toHaveLength(25));
    expect(pageSelect.value).toBe("2");
  }, 30000);
});

// A season on M10 plus TLA, TLE, and EOE, whose pool holds one M10 Lightning Bolt printing in two finishes.
function unownedSeasonFetch() {
  const boltCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/seasons/season-1")) {
      return jsonResponse(unownedSeasonEnvelope());
    }
    if (url.pathname.endsWith("/seasons/season-1/card-pools/user-1")) {
      // Pool entries are per finish: one printing, two entries.
      return jsonResponse({
        pool: {
          season_id: "season-1",
          owner: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
          items: [
            { finish: "nonfoil", id: "season-entry-bolt-nonfoil", quantity: 2 },
            { finish: "foil", id: "season-entry-bolt-foil", quantity: 1 }
          ].map((entry) => ({
            ...entry,
            card: boltCard,
            owner_user_id: "user-1",
            season_id: "season-1",
            updated_at: "2026-06-05T12:00:00Z"
          })),
          pagination: { limit: 100, offset: 0, has_more: false }
        }
      });
    }
    if (url.pathname.endsWith("/cards/search")) {
      return cardSearchResponse(url);
    }
    return verifiedUserResponse();
  });
}

function unownedSeasonEnvelope() {
  return {
    season: {
      id: "season-1",
      name: "Unowned Season",
      status: "active",
      selected_set: { id: "set-m10", code: "m10", name: "Magic 2010" },
      selected_set_id: "set-m10",
      secondary_selected_set: null,
      secondary_selected_set_id: null,
      additional_selected_sets: [
        { id: "set-tla", code: "tla", name: "Avatar: The Last Airbender" },
        { id: "set-tle", code: "tle", name: "Avatar: The Last Airbender Eternal" },
        { id: "set-eoe", code: "eoe", name: "Edge of Eternities" }
      ],
      additional_selected_set_ids: ["set-tla", "set-tle", "set-eoe"],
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
  };
}
