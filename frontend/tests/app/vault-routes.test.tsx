import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;

type SearchCardFixture = {
  id: string;
  name: string;
  set: {
    id: string;
    code: string;
    name: string;
    released_at: string | null;
  };
  collector_number: string;
  rarity: string;
  mana_cost: string;
  cmc: string;
  type_line: string;
  oracle_text: string | null;
  power: string | null;
  toughness: string | null;
  colors: string[];
  color_identity: string[];
  keywords: string[];
  layout: string | null;
  image_uris: Record<string, unknown>;
  finishes: string[];
};

const SEARCH_SETS = [
  searchSetFixture("m10", "Magic 2010"),
  searchSetFixture("dmu", "Dominaria United"),
  searchSetFixture("mh2", "Modern Horizons 2"),
  searchSetFixture("tla", "Avatar: The Last Airbender"),
  searchSetFixture("tle", "Avatar: The Last Airbender Eternal"),
  searchSetFixture("eoe", "Edge of Eternities"),
  searchSetFixture("eos", "Edge of Eternities: Stellar Sights")
];

const BASE_SEARCH_CARDS: SearchCardFixture[] = [
  searchCardFixture({
    colors: ["R"],
    collectorNumber: "146",
    id: "lightning-bolt-m10-146",
    manaCost: "{R}",
    manaValue: "1",
    name: "Lightning Bolt",
    rarity: "common",
    setCode: "m10",
    setName: "Magic 2010",
    typeLine: "Instant"
  }),
  searchCardFixture({
    colors: ["W"],
    collectorNumber: "32",
    id: "serra-angel-dmu-32",
    manaCost: "{3}{W}{W}",
    manaValue: "5",
    name: "Serra Angel",
    rarity: "uncommon",
    setCode: "dmu",
    setName: "Dominaria United",
    typeLine: "Creature - Angel"
  }),
  searchCardFixture({
    colors: ["U"],
    collectorNumber: "267",
    id: "counterspell-mh2-267",
    manaCost: "{U}{U}",
    manaValue: "2",
    name: "Counterspell",
    rarity: "uncommon",
    setCode: "mh2",
    setName: "Modern Horizons 2",
    typeLine: "Instant"
  })
];

const TRANSFORM_SEARCH_CARD: SearchCardFixture = {
  id: "card-transform-1",
  name: "Aang, at the Crossroads // Aang, Destined Savior",
  set: {
    id: "set-tla",
    code: "tla",
    name: "Avatar: The Last Airbender",
    released_at: null
  },
  collector_number: "1",
  rarity: "mythic",
  mana_cost: "{2}{G}{W}{U}",
  cmc: "5",
  type_line: "Legendary Creature - Human Avatar Ally",
  oracle_text: "Flying\nHarmony \u2014 Front face text. (Front reminder.)\nWaterbend {8}: Transform Aang.",
  power: "4",
  toughness: "4",
  colors: ["G", "W", "U"],
  color_identity: ["G", "W", "U"],
  keywords: ["Flying", "Transform", "Earthbend"],
  layout: "transform",
  image_uris: {
    normal: "https://cards.scryfall.io/normal/front/aang.jpg",
    faces: [
      {
        normal: "https://cards.scryfall.io/normal/front/aang.jpg",
        name: "Aang, at the Crossroads",
        mana_cost: "{2}{G}{W}{U}",
        type_line: "Legendary Creature - Human Avatar Ally",
        oracle_text: "Flying\nHarmony \u2014 Front face text. (Front reminder.)\nWaterbend {8}: Transform Aang.",
        power: "4",
        toughness: "4",
        colors: ["G", "W", "U"],
        color_identity: ["G", "W", "U"],
        keywords: ["Flying", "Transform", "Earthbend"]
      },
      {
        normal: "https://cards.scryfall.io/normal/back/aang.jpg",
        name: "Aang, Destined Savior",
        mana_cost: "",
        type_line: "Legendary Creature - Avatar",
        oracle_text: "Flying\nRenew \u2014 Back face text. (Back reminder.)",
        power: "5",
        toughness: "5",
        colors: ["W", "U"],
        color_identity: ["G", "W", "U"],
        keywords: ["Flying"]
      }
    ]
  },
  finishes: ["nonfoil"]
};

const SEARCH_CARDS: SearchCardFixture[] = [
  ...BASE_SEARCH_CARDS,
  ...generatedSearchCards("tla", "Avatar: The Last Airbender", "TLA Fixture Card", "Avatar Aang"),
  ...generatedSearchCards("tle", "Avatar: The Last Airbender Eternal", "TLE Fixture Card"),
  ...generatedSearchCards("eoe", "Edge of Eternities", "EOE Fixture Card"),
  ...generatedSearchCards("eos", "Edge of Eternities: Stellar Sights", "EOS Fixture Card")
];

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: "Planeswalker",
      email_verified: true,
      disabled: false,
      roles: ["member"],
      permissions: [],
      titles: []
    }
  });
}

function searchSetFixture(code: string, name: string) {
  return {
    id: `set-${code}`,
    code,
    name,
    set_type: "expansion",
    released_at: null,
    card_count: null,
    icon_svg_uri: null
  };
}

function searchCardFixture({
  colors,
  collectorNumber,
  id,
  manaCost,
  manaValue,
  name,
  rarity,
  setCode,
  setName,
  typeLine
}: {
  colors: string[];
  collectorNumber: string;
  id: string;
  manaCost: string;
  manaValue: string;
  name: string;
  rarity: string;
  setCode: string;
  setName: string;
  typeLine: string;
}): SearchCardFixture {
  return {
    id,
    name,
    set: {
      id: `set-${setCode}`,
      code: setCode,
      name: setName,
      released_at: null
    },
    collector_number: collectorNumber,
    rarity,
    mana_cost: manaCost,
    cmc: manaValue,
    type_line: typeLine,
    oracle_text: null,
    power: null,
    toughness: null,
    colors,
    color_identity: colors,
    keywords: [],
    layout: "normal",
    image_uris: {
      normal: `https://cards.example.test/${encodeURIComponent(id)}.jpg`,
      small: `https://cards.example.test/${encodeURIComponent(id)}-small.jpg`
    },
    finishes: ["nonfoil", "foil"]
  };
}

function generatedSearchCards(
  setCode: string,
  setName: string,
  namePrefix: string,
  firstName?: string
): SearchCardFixture[] {
  return Array.from({ length: 75 }, (_, index) => {
    const cardNumber = String(index + 1).padStart(3, "0");
    const name = index === 0 && firstName ? firstName : `${namePrefix} ${cardNumber}`;
    return searchCardFixture({
      colors: ["G"],
      collectorNumber: cardNumber,
      id: `${setCode}-fixture-${cardNumber}`,
      manaCost: "{2}{G}",
      manaValue: "3",
      name,
      rarity: "rare",
      setCode,
      setName,
      typeLine: "Creature"
    });
  });
}

function vaultRouteFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/cards/sets/search")) {
      return setSearchResponse(url);
    }
    if (url.pathname.endsWith("/cards/search")) {
      return cardSearchResponse(url);
    }
    return verifiedUserResponse();
  });
}

function vaultTransformRouteFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/cards/sets/search")) {
      return setSearchResponse(url);
    }
    if (url.pathname.endsWith("/cards/search")) {
      return jsonResponse({
        items: [TRANSFORM_SEARCH_CARD],
        pagination: {
          limit: 25,
          offset: 0,
          has_more: false,
          total_count: 1
        }
      });
    }
    return verifiedUserResponse();
  });
}

function requestUrl(input: RequestInfo | URL): URL {
  const rawUrl =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  return new URL(rawUrl, "http://localhost");
}

function setSearchResponse(url: URL): Response {
  const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  const limit = Number(url.searchParams.get("limit") ?? "25");
  const offset = Number(url.searchParams.get("offset") ?? "0");
  const filteredSets = SEARCH_SETS.filter((set) =>
    [set.name, set.code].some((value) => value.toLowerCase().includes(query))
  );
  const items = filteredSets.slice(offset, offset + limit);

  return jsonResponse({
    items,
    pagination: {
      limit,
      offset,
      has_more: offset + limit < filteredSets.length,
      total_count: filteredSets.length
    }
  });
}

function cardSearchResponse(url: URL): Response {
  const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  const setCodes = splitParam(url.searchParams.get("sets")).map((setCode) => setCode.toLowerCase());
  const colors = splitParam(url.searchParams.get("colors")).map((color) => color.toUpperCase());
  const rarities = splitParam(url.searchParams.get("rarity")).map((rarity) => rarity.toLowerCase());
  const manaValues = splitParam(url.searchParams.get("mana_value"));
  const order = url.searchParams.get("order") ?? "name_asc";
  const limit = Number(url.searchParams.get("limit") ?? "25");
  const offset = Number(url.searchParams.get("offset") ?? "0");
  const filteredCards = SEARCH_CARDS.filter((card) => cardMatchesSearch(card, {
    colors,
    manaValues,
    query,
    rarities,
    setCodes
  }));
  const orderedCards = orderSearchCards(filteredCards, order);
  const items = orderedCards.slice(offset, offset + limit);

  return jsonResponse({
    items,
    pagination: {
      limit,
      offset,
      has_more: offset + limit < orderedCards.length,
      total_count: orderedCards.length
    }
  });
}

function splitParam(value: string | null): string[] {
  return value ? value.split(",").filter((item) => item.trim().length > 0) : [];
}

function cardMatchesSearch(
  card: SearchCardFixture,
  filters: {
    colors: string[];
    manaValues: string[];
    query: string;
    rarities: string[];
    setCodes: string[];
  }
): boolean {
  const queryMatches =
    !filters.query ||
    [card.name, card.set.code, card.set.name, card.type_line, card.rarity].some((value) =>
      value.toLowerCase().includes(filters.query)
    );
  const setMatches =
    filters.setCodes.length === 0 || filters.setCodes.includes(card.set.code.toLowerCase());
  const colorMatches =
    filters.colors.length === 0 || filters.colors.some((color) => card.colors.includes(color));
  const rarityMatches =
    filters.rarities.length === 0 || filters.rarities.includes(card.rarity.toLowerCase());
  const manaMatches =
    filters.manaValues.length === 0 ||
    filters.manaValues.some((manaValue) =>
      manaValue === "10+"
        ? Number(card.cmc) >= 10
        : card.cmc === manaValue
    );

  return queryMatches && setMatches && colorMatches && rarityMatches && manaMatches;
}

function orderSearchCards(cards: SearchCardFixture[], order: string): SearchCardFixture[] {
  return [...cards].sort((firstCard, secondCard) => {
    switch (order) {
      case "name_desc":
        return secondCard.name.localeCompare(firstCard.name);
      case "collector_number_asc":
        return firstCard.collector_number.localeCompare(secondCard.collector_number, undefined, {
          numeric: true
        });
      case "collector_number_desc":
        return secondCard.collector_number.localeCompare(firstCard.collector_number, undefined, {
          numeric: true
        });
      case "mana_asc":
        return Number(firstCard.cmc) - Number(secondCard.cmc) || firstCard.name.localeCompare(secondCard.name);
      case "mana_desc":
        return Number(secondCard.cmc) - Number(firstCard.cmc) || firstCard.name.localeCompare(secondCard.name);
      case "rarity_asc":
        return rarityRank(firstCard.rarity) - rarityRank(secondCard.rarity) || firstCard.name.localeCompare(secondCard.name);
      case "rarity_desc":
        return rarityRank(secondCard.rarity) - rarityRank(firstCard.rarity) || firstCard.name.localeCompare(secondCard.name);
      case "name_asc":
      default:
        return firstCard.name.localeCompare(secondCard.name);
    }
  });
}

function rarityRank(rarity: string): number {
  return ["common", "uncommon", "rare", "mythic"].indexOf(rarity);
}

function renderVaultRoute() {
  return render(
    <MemoryRouter initialEntries={["/vault"]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("Vault / Deck Builder route", () => {
  it("renders the full-width vault and deck workspace outside the profile page", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });
    const mainNavigation = screen.getByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("link", { name: "Home" }).querySelector(".ms-r")).toBeTruthy();
    expect(within(mainNavigation).getByRole("heading", { name: "Vault / Deck Builder" }).className).toContain(
      "psl-navbar-page-title"
    );
    expect(screen.queryByRole("link", { name: "PSL" })).toBeNull();
    expect(document.querySelector(".psl-vault-page .psl-mana-row")).toBeNull();
    expect(screen.getByLabelText("Card search")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mana" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rarity" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Total mana" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reset" })).toBeTruthy();
    expect(screen.getByLabelText("Cards per page")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Vault source pages" })).toBeTruthy();
    expect(screen.getByLabelText("Order source cards")).toBeTruthy();
    expect(screen.getByText("Search to show cards.")).toBeTruthy();
    expect(screen.getByLabelText("Deck search")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deck set" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deck mana" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deck rarity" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deck total mana" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Search" }).className).toContain("psl-source-side-tab");
    expect(screen.getByRole("tab", { name: "Vault" })).toBeTruthy();
    expect(screen.getByRole("tabpanel", { name: "Search" }).parentElement?.className).toContain(
      "psl-vault-source-content"
    );
    expect(within(screen.getByRole("tabpanel", { name: "Search" })).queryByRole("heading", { name: "Search" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Deck 1" }).className).toContain("psl-deck-side-tab");
    expect(screen.getByRole("tab", { name: "Deck 2" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Create deck" })).toBeTruthy();
    expect(screen.getByRole("tabpanel", { name: "Deck 1" }).parentElement?.className).toContain(
      "psl-deck-builder-content"
    );
    expect(screen.getByText("2 owned / 4 needed")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Profile sections" })).toBeNull();
  });

  it("lets players manage ownership details and deck tabs locally", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    await user.click(screen.getByRole("button", { name: "Search" }));
    const searchPanel = screen.getByRole("tabpanel", { name: "Search" });
    const counterspellImage = await within(searchPanel).findByRole("img", { name: "Counterspell" });
    expect(counterspellImage.getAttribute("src")).toContain("counterspell");

    await user.click(screen.getByRole("tab", { name: "Vault" }));
    const vaultPanel = screen.getByRole("tabpanel", { name: "Vault" });
    const lightningCard = within(vaultPanel).getByText("Lightning Bolt").closest("article");
    expect(lightningCard).toBeTruthy();
    await user.selectOptions(
      within(lightningCard as HTMLElement).getByLabelText("Lightning Bolt condition"),
      "Perfect"
    );
    expect(screen.getByDisplayValue("Perfect")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Deck 1" }));
    expect(screen.getByText("2 owned / 4 needed")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Deck 2" }));
    expect(screen.getByText("Not owned")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Create deck" }));
    expect(screen.getByRole("dialog", { name: "Create Deck" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "New Empty Deck" }));
    expect(screen.getByRole("tab", { name: "Deck 4" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Deck 4" })).toBeTruthy();
    expect(screen.getByText("Empty deck")).toBeTruthy();
  });

  it("keeps Search and Vault source filters separate when switching tabs", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    let sourcePanel = screen.getByRole("tabpanel", { name: "Search" });
    expect(within(sourcePanel).queryByRole("img", { name: "Counterspell" })).toBeNull();
    await user.type(screen.getByLabelText("Card search"), "Counterspell");
    await user.click(screen.getByRole("button", { name: "Mana" }));
    await user.click(screen.getByRole("checkbox", { name: "U" }));
    expect(within(sourcePanel).queryByRole("img", { name: "Counterspell" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await within(sourcePanel).findByRole("img", { name: "Counterspell" })).toBeTruthy();
    expect(within(sourcePanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Vault" }));
    sourcePanel = screen.getByRole("tabpanel", { name: "Vault" });
    expect((screen.getByLabelText("Card search") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Mana" }).textContent).toContain("Any");
    expect(within(sourcePanel).getByText("Lightning Bolt")).toBeTruthy();
    expect(within(sourcePanel).getByText("Serra Angel")).toBeTruthy();

    await user.type(screen.getByLabelText("Card search"), "Serra");
    await user.click(screen.getByRole("button", { name: "Mana" }));
    await user.click(screen.getByRole("checkbox", { name: "W" }));
    expect(within(sourcePanel).queryByText("Lightning Bolt")).toBeNull();
    expect(within(sourcePanel).getByText("Serra Angel")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Search" }));
    sourcePanel = screen.getByRole("tabpanel", { name: "Search" });
    expect((screen.getByLabelText("Card search") as HTMLInputElement).value).toBe("Counterspell");
    expect(screen.getByRole("button", { name: "Mana" }).textContent).toContain("1");
    expect(within(sourcePanel).getByRole("img", { name: "Counterspell" })).toBeTruthy();
    expect(within(sourcePanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Vault" }));
    sourcePanel = screen.getByRole("tabpanel", { name: "Vault" });
    expect((screen.getByLabelText("Card search") as HTMLInputElement).value).toBe("Serra");
    expect(screen.getByRole("button", { name: "Mana" }).textContent).toContain("1");
    expect(within(sourcePanel).queryByText("Lightning Bolt")).toBeNull();
    expect(within(sourcePanel).getByText("Serra Angel")).toBeTruthy();
  });

  it("uses the left source reset control without touching deck filters", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = screen.getByRole("tabpanel", { name: "Search" });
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

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = screen.getByRole("tabpanel", { name: "Search" });
    const pageSizeSelect = screen.getByLabelText("Cards per page") as HTMLSelectElement;
    const pageSelect = screen.getByLabelText("Vault source page") as HTMLSelectElement;
    const orderSelect = screen.getByLabelText("Order source cards") as HTMLSelectElement;

    expect(pageSizeSelect.value).toBe("25");
    expect(pageSelect.value).toBe("1");
    expect(screen.getByText("0 out of 0 cards")).toBeTruthy();
    expect(within(searchPanel).queryAllByRole("article")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Search" }));

    await waitFor(() => {
      expect(screen.getByText("1-25 out of 303 cards")).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "First source page" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Next source page" })).toHaveProperty("disabled", false);
    expect(orderSelect.value).toBe("name_asc");
    expect(within(searchPanel).getAllByRole("img")).toHaveLength(25);

    await user.selectOptions(pageSizeSelect, "200");

    await waitFor(() => {
      expect(screen.getByText("1-200 out of 303 cards")).toBeTruthy();
    });
    expect(within(searchPanel).getAllByRole("img")).toHaveLength(200);

    await user.click(screen.getByRole("button", { name: "Next source page" }));

    await waitFor(() => {
      expect(screen.getByText("201-303 out of 303 cards")).toBeTruthy();
    });
    expect(within(searchPanel).getAllByRole("img")).toHaveLength(103);

    await user.selectOptions(orderSelect, "mana_desc");

    await waitFor(() => {
      expect(screen.getByText("1-200 out of 303 cards")).toBeTruthy();
    });
    expect(within(searchPanel).getAllByRole("img")[0].getAttribute("alt")).toBe("Serra Angel");
  });

  it("lets players flip transform cards and open styled card details from Vault Search", async () => {
    globalThis.fetch = vaultTransformRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    await user.click(screen.getByRole("button", { name: "Search" }));
    const searchPanel = screen.getByRole("tabpanel", { name: "Search" });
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
    expect(tileFlipButton.querySelector(".psl-vault-transform-symbol")?.className).toContain("ms-tap");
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
        .querySelector(".psl-vault-transform-symbol")?.className
    ).toContain("ms-untap");

    await user.click(cardButton);
    const dialog = screen.getByRole("dialog", {
      name: "Aang, at the Crossroads/Aang, Destined Savior details"
    });
    expect(dialog.className).toContain("psl-vault-card-modal");
    expect(within(dialog).getByText("Avatar: The Last Airbender (TLA) #1")).toBeTruthy();
    expect(within(dialog).getByText("4 / 4").className).toContain("psl-card-modal-power");
    expect(dialog.querySelector(".psl-card-modal-oracle")?.textContent).toContain(
      "Waterbend 8: Transform Aang."
    );
    expect(dialog.querySelector(".psl-card-modal-oracle")?.textContent).not.toContain("{8}");
    expect(dialog.querySelector(".psl-card-modal-mana-cost")?.textContent).toBe("2GWU");
    expect(within(dialog).getByText("Mythic").className).toContain("psl-rarity-tag-mythic");
    expect(within(dialog).getByText("Transform")).toBeTruthy();

    const modalImage = within(dialog).getByRole("img", { name: cardName });
    expect(modalImage.getAttribute("src")).toBe("https://cards.scryfall.io/normal/front/aang.jpg");
    const modalFlipButton = within(dialog).getByRole("button", { name: `Show back of ${cardName}` });
    expect(modalFlipButton.querySelector(".psl-vault-transform-symbol")?.className).toContain("ms-tap");
    await user.click(modalFlipButton);
    expect(modalImage.getAttribute("src")).toBe("https://cards.scryfall.io/normal/back/aang.jpg");
    expect(within(dialog).getByText("5 / 5").className).toContain("psl-card-modal-power");
    expect(within(dialog).queryByText("4 / 4")).toBeNull();
    expect(dialog.querySelector(".psl-card-modal-mana-cost")).toBeNull();
    expect(
      within(dialog)
        .getByRole("button", { name: `Show front of ${cardName}` })
        .querySelector(".psl-vault-transform-symbol")?.className
    ).toContain("ms-untap");

    await user.click(within(dialog).getByRole("button", { name: "Close card details" }));
    expect(screen.queryByRole("dialog", { name: "Aang, at the Crossroads/Aang, Destined Savior details" })).toBeNull();
  });

  it("filters the active deck cards independently from the source pane", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const deckPanel = screen.getByRole("tabpanel", { name: "Deck 1" });
    expect(within(deckPanel).getByText("Lightning Bolt")).toBeTruthy();
    expect(within(deckPanel).getByText("Serra Angel")).toBeTruthy();

    await user.type(screen.getByLabelText("Deck search"), "Serra");
    expect(within(deckPanel).queryByText("Lightning Bolt")).toBeNull();
    expect(within(deckPanel).getByText("Serra Angel")).toBeTruthy();

    await user.clear(screen.getByLabelText("Deck search"));
    await user.click(screen.getByRole("button", { name: "Deck mana" }));
    await user.click(screen.getByRole("checkbox", { name: "R" }));
    expect(within(deckPanel).getByText("Lightning Bolt")).toBeTruthy();
    expect(within(deckPanel).queryByText("Serra Angel")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Clear selected" }));
    expect(within(deckPanel).getByText("Lightning Bolt")).toBeTruthy();
    expect(within(deckPanel).getByText("Serra Angel")).toBeTruthy();
  });

  it("adapts right-side deck filter choices to the active deck", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    let deckPanel = screen.getByRole("tabpanel", { name: "Deck 1" });
    expect(within(deckPanel).getByText("Lightning Bolt")).toBeTruthy();
    expect(within(deckPanel).getByText("Serra Angel")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Deck set" }));
    expect(screen.getByRole("checkbox", { name: "Magic 2010 (M10)" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Dominaria United (DMU)" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Modern Horizons 2 (MH2)" })).toBeNull();

    await user.click(screen.getByRole("checkbox", { name: "Magic 2010 (M10)" }));
    expect(within(deckPanel).getByText("Lightning Bolt")).toBeTruthy();
    expect(within(deckPanel).queryByText("Serra Angel")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Deck mana" }));
    expect(screen.getByRole("checkbox", { name: "R" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "W" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "U" })).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Deck 2" }));
    deckPanel = screen.getByRole("tabpanel", { name: "Deck 2" });
    await waitFor(() => {
      expect(within(deckPanel).getByText("Counterspell")).toBeTruthy();
    });

    await user.click(screen.getByRole("button", { name: "Deck mana" }));
    expect(screen.getByRole("checkbox", { name: "U" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "R" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "W" })).toBeNull();
  });

  it("filters search cards by set, mana, rarity, and total mana", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = screen.getByRole("tabpanel", { name: "Search" });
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

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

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

    const searchPanel = screen.getByRole("tabpanel", { name: "Search" });
    expect(await within(searchPanel).findByRole("img", { name: "EOE Fixture Card 001" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("img", { name: "Avatar Aang" })).toBeNull();
  });
});
